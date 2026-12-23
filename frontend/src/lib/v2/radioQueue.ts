/**
 * Durable state of the live radio service, in the product's existing IndexedDB database.
 *
 * `personal` holds what belongs to the user: favorites, the stations ever liked on this device, and the
 * increments that the server has not confirmed yet. `meta` holds what the server can send again: the last
 * valid live catalog, the counters, and the retry times.
 *
 * Every change that belongs together happens in one transaction. Increments leave `radioPending` in the
 * transaction that stores the counters which now include them, so a displayed count never jumps.
 */
import type { RadioEventsResult, RadioLiveCatalog } from "../contracts.v2.generated";
import { idbReq, idbTxDone, openV2Database, type InstallerLeaseLock } from "./db.ts";

/** Not yet confirmed: openings per station, and stations liked for the first time. */
export interface Pending {
  views: Record<number, number>;
  likes: number[];
}
export type Counters = Record<number, { views: number; likes: number }>;
export interface StoredCatalog {
  data: RadioLiveCatalog;
  checkedAt: number;
}
export interface RadioState {
  catalog: StoredCatalog | null;
  /** The last counters the server reported. */
  counters: Counters;
  pending: Pending;
  /** All pending views and likes together. */
  queued: number;
}
export type Lane = "events" | "catalog";
export interface Retry {
  failures: number;
  until: number;
  /**
   * `server`: it asked for this pause, so a returning connection does not shorten it. `network`: there
   * was no answer, so nothing else is worth sending either. `answer`: this kind of request failed.
   */
  cause: "server" | "network" | "answer";
}

export const EMPTY_RADIO_STATE: RadioState = { catalog: null, counters: {}, pending: { views: {}, likes: [] }, queued: 0 };
/** Limits of one request, as in `backend/radio/live_api.py`. */
export const MAX_ENTRIES = 50;
export const MAX_VIEWS = 100;
/** Nobody opens one station this often. A larger number is damaged data and would be sent for hours. */
const MAX_PENDING_VIEWS = 10_000;

export const SYNC_LEASE = "radioSyncLease";
const FAVORITES = "favoriteStations";
const LIKED = "radioLikedStations";
const V1_LEFT = "radioV1Favorites";
const PENDING = "radioPending";
const CATALOG = "radioLiveCatalog";
const COUNTERS = "radioCounters";
const retryKey = (lane: Lane) => `radioRetry:${lane}`;

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const idList = (value: unknown): number[] => (Array.isArray(value) ? [...new Set(value.filter(isId))] : []);

/** Only what can be sent. A damaged entry is left out, and so disappears with the next change. */
export function cleanPending(stored: unknown): Pending {
  const { views, likes } = (stored ?? {}) as Partial<Pending>;
  const clean: Pending = { views: {}, likes: idList(likes) };
  if (views && typeof views === "object") {
    for (const [key, count] of Object.entries(views)) {
      const id = Number(key);
      if (String(id) === key && isId(id) && isId(count)) clean.views[id] = Math.min(count, MAX_PENDING_VIEWS);
    }
  }
  return clean;
}

/** Run `work` in one transaction. It may only await requests of that transaction. */
async function inTransaction<T>(
  dbName: string,
  mode: IDBTransactionMode,
  work: (personal: IDBObjectStore, meta: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction(["personal", "meta"], mode, { durability: "strict" });
    const done = idbTxDone(tx);
    try {
      const result = await work(tx.objectStore("personal"), tx.objectStore("meta"));
      await done;
      return result;
    } catch (err) {
      done.catch(() => {});
      try {
        tx.abort();
      } catch {
        /* Already finished or aborted. */
      }
      throw err;
    }
  } finally {
    db.close();
  }
}

const readPending = async (personal: IDBObjectStore) => cleanPending(await idbReq(personal.get(PENDING)));

export function queueView(dbName: string, stationId: number): Promise<void> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    const pending = await readPending(personal);
    pending.views[stationId] = (pending.views[stationId] ?? 0) + 1;
    await idbReq(personal.put(pending, PENDING));
  });
}

/**
 * Favorites, and the stations that ever were one on this device. Both are created at the first call.
 *
 * Whatever is a favorite then counts as liked already: V1 reported its likes at once, and no history is
 * invented for the rest. V1 favorites are stored as slugs. `idOf` finds the station of a slug. A slug it
 * does not know, such as that of a disabled station, waits in `V1_LEFT` and is resolved once, later.
 */
async function readFavorites(personal: IDBObjectStore, v1Slugs: string[], idOf: (slug: string) => number | undefined) {
  const stored = await idbReq(personal.get(FAVORITES));
  const storedLiked = await idbReq(personal.get(LIKED));
  const first = !Array.isArray(stored);
  const waiting: string[] = first ? v1Slugs : ((await idbReq(personal.get(V1_LEFT))) ?? []);
  const found = idList(waiting.map(idOf));
  const favorites = [...new Set([...idList(stored), ...found])];
  const liked = Array.isArray(storedLiked) ? [...idList(storedLiked), ...found] : [...favorites, ...idList(v1Slugs.map(idOf))];
  const left = waiting.filter((slug) => idOf(slug) === undefined);
  return { before: idList(stored), favorites, liked: [...new Set(liked)], left, changed: first || !Array.isArray(storedLiked) || found.length > 0 };
}
type Favorites = { favorites: number[]; liked: number[]; left: string[] };
async function writeFavorites(personal: IDBObjectStore, { favorites, liked, left }: Favorites): Promise<void> {
  await idbReq(personal.put(favorites, FAVORITES));
  await idbReq(personal.put(liked, LIKED));
  if (left.length) await idbReq(personal.put(left, V1_LEFT));
  else await idbReq(personal.delete(V1_LEFT));
}

export function loadFavorites(dbName: string, v1Slugs: string[], idOf: (slug: string) => number | undefined): Promise<number[]> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    const state = await readFavorites(personal, v1Slugs, idOf);
    if (state.changed) await writeFavorites(personal, state);
    return state.favorites;
  });
}

/**
 * Toggle favorite membership. The first time ever that a station is added on this device, one like is
 * queued. Removing it changes only the favorites. `recordLike` is false in a build without live radio.
 */
export function toggleFavorite(
  dbName: string,
  stationId: number,
  { recordLike, v1Slugs = [], idOf = () => undefined }: { recordLike: boolean; v1Slugs?: string[]; idOf?: (slug: string) => number | undefined },
): Promise<number[]> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    const state = await readFavorites(personal, v1Slugs, idOf);
    const others = state.favorites.filter((id) => id !== stationId);
    // What was stored, and so shown, decides the direction. Not a V1 favorite found just now.
    if (state.before.includes(stationId)) {
      state.favorites = others;
    } else {
      state.favorites = [...others, stationId];
      if (!state.liked.includes(stationId)) {
        state.liked.push(stationId);
        if (recordLike) {
          const pending = await readPending(personal);
          await idbReq(personal.put({ ...pending, likes: idList([...pending.likes, stationId]) }, PENDING));
        }
      }
    }
    await writeFavorites(personal, state);
    return state.favorites;
  });
}

export function loadRadioState(dbName: string): Promise<RadioState> {
  return inTransaction(dbName, "readonly", async (personal, meta) => {
    const pending = await readPending(personal);
    return {
      catalog: (await idbReq(meta.get(CATALOG))) ?? null,
      counters: (await idbReq(meta.get(COUNTERS))) ?? {},
      pending,
      queued: Object.values(pending.views).reduce((sum, n) => sum + n, pending.likes.length),
    };
  });
}

/** The next increments to send, at most `limit` entries. They stay pending until `settleBatch`. */
export function takeBatch(pending: Pending, limit = MAX_ENTRIES): Pending {
  const views = Object.entries(pending.views).slice(0, limit);
  return {
    views: Object.fromEntries(views.map(([id, count]) => [id, Math.min(count, MAX_VIEWS)])),
    likes: pending.likes.slice(0, limit - views.length),
  };
}

/**
 * Subtract exactly what was sent, and adopt the counters that include it. What the user did while the
 * request was on its way stays pending. `null` as the result drops increments the server can never count.
 *
 * With `leaseOwner`, nothing happens if another tab has taken over the lease in the meantime: it sends the
 * same increments, and subtracting them twice could remove newer ones.
 */
export function settleBatch(dbName: string, sent: Pending, result: RadioEventsResult | null, leaseOwner?: string): Promise<void> {
  return inTransaction(dbName, "readwrite", async (personal, meta) => {
    if (leaseOwner && ((await idbReq(meta.get(SYNC_LEASE))) as InstallerLeaseLock | undefined)?.ownerId !== leaseOwner) return;
    const pending = await readPending(personal);
    for (const [key, count] of Object.entries(sent.views)) {
      const id = Number(key);
      const left = (pending.views[id] ?? 0) - count;
      if (left > 0) pending.views[id] = left;
      else delete pending.views[id];
    }
    pending.likes = pending.likes.filter((id) => !sent.likes.includes(id));
    await idbReq(personal.put(pending, PENDING));
    if (!result) return;
    const counters: Counters = (await idbReq(meta.get(COUNTERS))) ?? {};
    for (const s of result.stations) counters[s.id] = { views: s.viewsCount, likes: s.likesCount };
    await idbReq(meta.put(counters, COUNTERS));
  });
}

/**
 * Development builds of Phase 6E.1 stored one record per event and a random installation identity. Add the
 * valid events to `radioPending` once and remove the records. Safe to call at any time.
 */
export function migrateEventRecords(dbName: string): Promise<void> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    const range = IDBKeyRange.bound("radioEvent:", "radioEvent:\uffff");
    await idbReq(personal.delete("radioInstallationId"));
    if (!(await idbReq(personal.count(range)))) return;
    const pending = await readPending(personal);
    for (const event of await idbReq(personal.getAll(range))) {
      if (!isId(event?.stationId)) continue;
      if (event.type === "view") pending.views[event.stationId] = (pending.views[event.stationId] ?? 0) + 1;
      if (event.type === "like") pending.likes.push(event.stationId);
    }
    await idbReq(personal.put(cleanPending(pending), PENDING));
    await idbReq(personal.delete(range));
  });
}

export function saveCatalog(dbName: string, data: RadioLiveCatalog, now = Date.now()): Promise<void> {
  return inTransaction(dbName, "readwrite", async (_, meta) => {
    const counters: Counters = {};
    for (const s of data.stations) counters[s.id] = { views: s.viewsCount, likes: s.likesCount };
    await idbReq(meta.put(counters, COUNTERS));
    await idbReq(meta.put({ data, checkedAt: now } satisfies StoredCatalog, CATALOG));
  });
}

/** The server confirmed that the stored catalog is current. */
export function touchCatalog(dbName: string, now = Date.now()): Promise<void> {
  return inTransaction(dbName, "readwrite", async (_, meta) => {
    const stored: StoredCatalog | undefined = await idbReq(meta.get(CATALOG));
    if (stored) await idbReq(meta.put({ ...stored, checkedAt: now }, CATALOG));
  });
}

export function getRetry(dbName: string, lane: Lane): Promise<Retry | null> {
  return inTransaction(dbName, "readonly", async (_, meta) => (await idbReq(meta.get(retryKey(lane)))) ?? null);
}

export function setRetry(dbName: string, lane: Lane, retry: Retry | null): Promise<void> {
  return inTransaction(dbName, "readwrite", async (_, meta) => {
    if (retry) await idbReq(meta.put(retry, retryKey(lane)));
    else await idbReq(meta.delete(retryKey(lane)));
  });
}
