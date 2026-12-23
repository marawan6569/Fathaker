/**
 * Durable state of the live radio service, in the product's existing IndexedDB database.
 *
 * `personal` holds what belongs to the user and must never be lost: one record per undelivered event,
 * the stations this installation has ever liked, and its random identity. `meta` holds what the server
 * can send again: the last valid live catalog, the counters, and the retry times.
 *
 * Every change that belongs together happens in one transaction. An event leaves the queue in the same
 * transaction that stores the counters which now include it, so a displayed count never jumps.
 */
import type { RadioEventsResult, RadioLiveCatalog } from "../contracts.v2.generated";
import { idbReq, idbTxDone, openV2Database } from "./db.ts";

export interface RadioEvent {
  eventId: string;
  type: "view" | "like";
  stationId: number;
  /** Likes only. Views carry no identity. */
  installationId?: string;
  queuedAt: number;
  /** When a delivery that may have reached the server was first tried. */
  attemptedAt?: number;
}
export type Counters = Record<number, { views: number; likes: number }>;
export interface StoredCatalog {
  data: RadioLiveCatalog;
  /** Null when the stored counters are older than the catalog, so that the next refresh gets all of it. */
  revision: string | null;
  checkedAt: number;
}
export interface RadioState {
  catalog: StoredCatalog | null;
  /** The last counters the server reported. */
  counters: Counters;
  /** Events not yet known to be in `counters`. */
  pending: Counters;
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

export const EMPTY_RADIO_STATE: RadioState = { catalog: null, counters: {}, pending: {}, queued: 0 };
export const MAX_BATCH = 50;
/**
 * A view whose delivery was tried but never confirmed is dropped after this time. The server keeps its
 * receipts for at least 180 days (`prune_radio_receipts`). After that it could count the view twice.
 * A view that was never tried is kept for as long as it takes.
 */
export const UNCONFIRMED_VIEW_DAYS = 150;

const FAVORITES = "favoriteStations";
const LIKED = "radioLikedStations";
const INSTALLATION = "radioInstallationId";
const CATALOG = "radioLiveCatalog";
const COUNTERS = "radioCounters";
const retryKey = (lane: Lane) => `radioRetry:${lane}`;
const eventKey = (e: RadioEvent) => `radioEvent:${String(e.queuedAt).padStart(15, "0")}:${e.eventId}`;
const allEvents = () => IDBKeyRange.bound("radioEvent:", "radioEvent:\uffff");

/** Random version 4 UUID. `crypto.randomUUID` is missing in older WebViews. */
export function randomId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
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

export function queueView(dbName: string, stationId: number, now = Date.now()): Promise<void> {
  const event: RadioEvent = { eventId: randomId(), type: "view", stationId, queuedAt: now };
  return inTransaction(dbName, "readwrite", async (personal) => {
    await idbReq(personal.put(event, eventKey(event)));
  });
}

/**
 * Toggle local favorite membership. The first time this installation adds a station, one like is queued
 * in the same transaction. Removing a favorite changes nothing else.
 *
 * Favorites that existed before this feature count as liked already: their history is unknown, and V1
 * reported its likes at once. `likedInV1` says that the V1 list on this origin holds the station.
 */
export function toggleFavorite(
  dbName: string,
  stationId: number,
  { recordLike, likedInV1 = false, now = Date.now() }: { recordLike: boolean; likedInV1?: boolean; now?: number },
): Promise<number[]> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    const stored = await idbReq(personal.get(FAVORITES));
    const favorites: number[] = Array.isArray(stored) ? stored : [];
    const adding = !favorites.includes(stationId);
    const next = adding ? [...favorites, stationId] : favorites.filter((id) => id !== stationId);
    await idbReq(personal.put(next, FAVORITES));
    if (!recordLike) return next;

    const liked: number[] = (await idbReq(personal.get(LIKED))) ?? favorites;
    if (adding && !liked.includes(stationId)) {
      if (!likedInV1) {
        const installationId: string = (await idbReq(personal.get(INSTALLATION))) ?? randomId();
        await idbReq(personal.put(installationId, INSTALLATION));
        const event: RadioEvent = { eventId: randomId(), type: "like", stationId, installationId, queuedAt: now };
        await idbReq(personal.put(event, eventKey(event)));
      }
      await idbReq(personal.put([...liked, stationId], LIKED));
    } else {
      await idbReq(personal.put(liked, LIKED));
    }
    return next;
  });
}

export function loadRadioState(dbName: string): Promise<RadioState> {
  return inTransaction(dbName, "readonly", async (personal, meta) => {
    const events: RadioEvent[] = await idbReq(personal.getAll(allEvents()));
    const pending: Counters = {};
    for (const { stationId, type } of events) {
      const count = (pending[stationId] ??= { views: 0, likes: 0 });
      count[type === "view" ? "views" : "likes"] += 1;
    }
    return {
      catalog: (await idbReq(meta.get(CATALOG))) ?? null,
      counters: (await idbReq(meta.get(COUNTERS))) ?? {},
      pending,
      queued: events.length,
    };
  });
}

/** The oldest events, marked as tried before they are sent. */
export function takeBatch(
  dbName: string,
  { limit = MAX_BATCH, offline = false, now = Date.now() } = {},
): Promise<RadioEvent[]> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    const tooOld = now - UNCONFIRMED_VIEW_DAYS * 86_400_000;
    let events: RadioEvent[] = await idbReq(personal.getAll(allEvents(), MAX_BATCH));
    const lost = events.filter((e) => e.type === "view" && e.attemptedAt !== undefined && e.attemptedAt < tooOld);
    if (lost.length) {
      for (const e of lost) await idbReq(personal.delete(eventKey(e)));
      events = await idbReq(personal.getAll(allEvents(), MAX_BATCH));
    }
    const batch = events.slice(0, limit);
    if (!offline) {
      for (const e of batch) {
        if (e.attemptedAt !== undefined) continue;
        e.attemptedAt = now;
        await idbReq(personal.put(e, eventKey(e)));
      }
    }
    return batch;
  });
}

/** The server said that it counted nothing, so these events are as good as never sent. */
export function markUntried(dbName: string, batch: RadioEvent[]): Promise<void> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    for (const e of batch) {
      const { attemptedAt: _, ...event } = e;
      if (await idbReq(personal.count(eventKey(e)))) await idbReq(personal.put(event, eventKey(e)));
    }
  });
}

export function dropEvent(dbName: string, event: RadioEvent): Promise<void> {
  return inTransaction(dbName, "readwrite", async (personal) => {
    await idbReq(personal.delete(eventKey(event)));
  });
}

/** Every event of the batch has its final result: remove them and adopt the counters that include them. */
export function settleBatch(dbName: string, batch: RadioEvent[], result: RadioEventsResult): Promise<void> {
  return inTransaction(dbName, "readwrite", async (personal, meta) => {
    for (const e of batch) await idbReq(personal.delete(eventKey(e)));
    const counters: Counters = (await idbReq(meta.get(COUNTERS))) ?? {};
    for (const s of result.stations) counters[s.id] = { views: s.viewsCount, likes: s.likesCount };
    await idbReq(meta.put(counters, COUNTERS));
  });
}

/**
 * Replace the live catalog. A station with an unconfirmed delivery keeps its previous counters: the new
 * ones may already include events that are still added as pending.
 */
export function saveCatalog(dbName: string, data: RadioLiveCatalog, now = Date.now()): Promise<void> {
  return inTransaction(dbName, "readwrite", async (personal, meta) => {
    const events: RadioEvent[] = await idbReq(personal.getAll(allEvents()));
    const unconfirmed = new Set(events.filter((e) => e.attemptedAt !== undefined).map((e) => e.stationId));
    const old: Counters = (await idbReq(meta.get(COUNTERS))) ?? {};
    const counters: Counters = {};
    for (const s of data.stations) {
      if (!unconfirmed.has(s.id)) counters[s.id] = { views: s.viewsCount, likes: s.likesCount };
      else if (old[s.id]) counters[s.id] = old[s.id];
    }
    await idbReq(meta.put(counters, COUNTERS));
    const stored: StoredCatalog = { data, revision: unconfirmed.size ? null : data.revision, checkedAt: now };
    await idbReq(meta.put(stored, CATALOG));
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
