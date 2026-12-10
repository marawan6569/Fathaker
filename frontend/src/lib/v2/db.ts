/**
 * Schema-V2 Versioned IndexedDB + Cache Storage Persistence Layer.
 *
 * Storage architecture:
 * - IndexedDB (`fathaker-library-v2` by default; isolated dbName supported for preview/tests):
 *   - `packs`: content-addressed immutable JSON packs keyed by `packSha256` (reused across releases!)
 *   - `releases`: installed release manifests & verification state keyed by `releaseId`
 *   - `indexes`: prepared derived local indexes (ayahToPage, surahPageBounds, reverse Mutashabihat) keyed by `releaseId`
 *   - `meta`: atomic logical activation pointer (`activeReleaseId`, `previousReleaseId`, `installStatus`, `clientLeases`)
 *   - `personal`: user-owned data strictly isolated from replaceable Quran datasets
 *     (`paused`, `favorites`, `bookmarks`, `readingPosition`, `audioPreferences`, `theme`)
 * - Cache Storage (`fathaker-v2-assets` by default):
 *   - Immutable content-addressed font binaries verified by SHA-256 (stored ONCE; NOT duplicated in IndexedDB)
 *
 * Recoverability across IndexedDB & Cache Storage:
 * - Because IndexedDB and Cache Storage do not share a single cross-API atomic transaction,
 *   the installer stages all packs into `packs` + fonts into Cache Storage + prepared indexes into `indexes`,
 *   verifies every required pack and every required Cache Storage asset, and ONLY THEN flips
 *   `meta.activeReleaseId` in a single strict-durability IndexedDB transaction.
 * - On startup or recovery, `reconcileStorageState()` verifies that `activeReleaseId` still has
 *   every required pack in IndexedDB, its prepared index, and every required font in Cache Storage.
 */

import type {
  ManifestV2,
  MushafLayoutPackV2,
  MutashabihatPackV2,
  QuranCorePackV2,
} from "../contracts.v2.generated";
import type { AnyJsonPackV2 } from "./integrity";

export const DEFAULT_V2_DB_NAME = "fathaker-library-v2";
export const DEFAULT_V2_ASSET_CACHE = "fathaker-v2-assets";
const DB_VERSION = 1;

export interface StoredPackRecord {
  packSha256: string;
  packId: string;
  decodedSha256: string;
  decodedBytes: number;
  data: AnyJsonPackV2;
  storedAt: number;
}

export interface StoredReleaseRecord {
  releaseId: string;
  manifest: ManifestV2;
  manifestSha256: string;
  status: "staged" | "verified" | "active" | "previous";
  stagedAt: number;
  activatedAt: number | null;
}

export interface PreparedReleaseIndexes {
  releaseId: string;
  /** 1-based ayah index -> 1421H start page number (array length = ayahCount + 1) */
  ayahStartPage: number[];
  /** 1-based ayah index -> 1421H end page number */
  ayahEndPage: number[];
  /** Surah number -> [startPage, endPage] */
  surahPageBounds: Record<number, [number, number]>;
  /** 1-based ayah index -> array of phrase IDs occurring on that ayah */
  ayahToPhraseIds: Record<number, number[]>;
  /** 1-based ayah index -> array of quarantined diagnostic entries */
  ayahToQuarantined: Record<number, MutashabihatPackV2["quarantined"]>;
  /** Page number (1..604) -> array of 1-based ayah indices present on that page */
  pageToAyahIndices: Record<number, number[]>;
  preparedAt: number;
}

export interface ClientLease {
  tabId: string;
  releaseId: string;
  updatedAt: number;
}

export interface UserPersonalData {
  paused?: boolean;
  favorites?: string[];
  bookmarks?: Array<{ verseKey: string; page: number; label?: string; savedAt: number }>;
  readingPosition?: { page: number; verseKey?: string | null; mode: "printed" | "flexible"; updatedAt: number };
  audioPreferences?: { reciterId?: string; volume?: number; autoAdvance?: boolean };
  theme?: "light" | "dark" | "system";
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
  });
}

export function openV2Database(dbName: string = DEFAULT_V2_DB_NAME): Promise<IDBDatabase> {
  const req = indexedDB.open(dbName, DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains("packs")) db.createObjectStore("packs", { keyPath: "packSha256" });
    if (!db.objectStoreNames.contains("releases")) db.createObjectStore("releases", { keyPath: "releaseId" });
    if (!db.objectStoreNames.contains("indexes")) db.createObjectStore("indexes", { keyPath: "releaseId" });
    if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    if (!db.objectStoreNames.contains("personal")) db.createObjectStore("personal");
  };
  return idbReq(req);
}

export async function getMeta<T>(key: string, dbName: string = DEFAULT_V2_DB_NAME): Promise<T | undefined> {
  const db = await openV2Database(dbName);
  try {
    return await idbReq<T | undefined>(db.transaction("meta", "readonly").objectStore("meta").get(key));
  } finally {
    db.close();
  }
}

export async function setMeta(key: string, value: unknown, dbName: string = DEFAULT_V2_DB_NAME): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("meta", "readwrite", { durability: "strict" });
    tx.objectStore("meta").put(value, key);
    await idbTxDone(tx);
  } finally {
    db.close();
  }
}

export async function getPersonal<T>(key: string, dbName: string = DEFAULT_V2_DB_NAME): Promise<T | undefined> {
  const db = await openV2Database(dbName);
  try {
    return await idbReq<T | undefined>(db.transaction("personal", "readonly").objectStore("personal").get(key));
  } finally {
    db.close();
  }
}

export async function setPersonal(key: string, value: unknown, dbName: string = DEFAULT_V2_DB_NAME): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("personal", "readwrite", { durability: "strict" });
    tx.objectStore("personal").put(value, key);
    await idbTxDone(tx);
  } finally {
    db.close();
  }
}

export async function getAllPersonal(dbName: string = DEFAULT_V2_DB_NAME): Promise<Record<string, unknown>> {
  const db = await openV2Database(dbName);
  try {
    const store = db.transaction("personal", "readonly").objectStore("personal");
    const keys = await idbReq<IDBValidKey[]>(store.getAllKeys());
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      out[String(k)] = await idbReq(store.get(k));
    }
    return out;
  } finally {
    db.close();
  }
}

export async function hasPack(packSha256: string, dbName: string = DEFAULT_V2_DB_NAME): Promise<boolean> {
  const db = await openV2Database(dbName);
  try {
    const key = await idbReq(db.transaction("packs", "readonly").objectStore("packs").getKey(packSha256));
    return key !== undefined;
  } finally {
    db.close();
  }
}

export async function getPack<T extends AnyJsonPackV2 = AnyJsonPackV2>(
  packSha256: string,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<StoredPackRecord & { data: T } | undefined> {
  const db = await openV2Database(dbName);
  try {
    return (await idbReq(db.transaction("packs", "readonly").objectStore("packs").get(packSha256))) as
      | (StoredPackRecord & { data: T })
      | undefined;
  } finally {
    db.close();
  }
}

export async function putPack(record: StoredPackRecord, dbName: string = DEFAULT_V2_DB_NAME): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("packs", "readwrite", { durability: "strict" });
    tx.objectStore("packs").put(record);
    await idbTxDone(tx);
  } finally {
    db.close();
  }
}

export async function getRelease(
  releaseId: string,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<StoredReleaseRecord | undefined> {
  const db = await openV2Database(dbName);
  try {
    return await idbReq<StoredReleaseRecord | undefined>(
      db.transaction("releases", "readonly").objectStore("releases").get(releaseId),
    );
  } finally {
    db.close();
  }
}

export async function listReleases(dbName: string = DEFAULT_V2_DB_NAME): Promise<StoredReleaseRecord[]> {
  const db = await openV2Database(dbName);
  try {
    return await idbReq<StoredReleaseRecord[]>(
      db.transaction("releases", "readonly").objectStore("releases").getAll(),
    );
  } finally {
    db.close();
  }
}

export async function putRelease(record: StoredReleaseRecord, dbName: string = DEFAULT_V2_DB_NAME): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("releases", "readwrite", { durability: "strict" });
    tx.objectStore("releases").put(record);
    await idbTxDone(tx);
  } finally {
    db.close();
  }
}

export async function getPreparedIndexes(
  releaseId: string,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<PreparedReleaseIndexes | undefined> {
  const db = await openV2Database(dbName);
  try {
    return await idbReq<PreparedReleaseIndexes | undefined>(
      db.transaction("indexes", "readonly").objectStore("indexes").get(releaseId),
    );
  } finally {
    db.close();
  }
}

export async function putPreparedIndexes(
  indexes: PreparedReleaseIndexes,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("indexes", "readwrite", { durability: "strict" });
    tx.objectStore("indexes").put(indexes);
    await idbTxDone(tx);
  } finally {
    db.close();
  }
}

/**
 * Deterministically build derived local indexes for a verified release from its compact packs.
 * Fast (~15-30 ms for full 6,236 ayahs / 604 pages / 814 Mutashabihat phrases).
 */
export function buildPreparedReleaseIndexes(
  releaseId: string,
  core: QuranCorePackV2,
  layout: MushafLayoutPackV2,
  mutashabihat: MutashabihatPackV2,
): PreparedReleaseIndexes {
  const ayahCount = core.ayahs.length;
  const ayahStartPage = new Array<number>(ayahCount + 1).fill(0);
  const ayahEndPage = new Array<number>(ayahCount + 1).fill(0);
  const surahPageBounds: Record<number, [number, number]> = {};
  const pageToAyahIndices: Record<number, number[]> = {};

  // Build token -> 1-based ayah index lookup array (length = tokenCount + 1)
  const tokenToAyah = new Uint16Array(core.corpus.tokenCount + 1);
  for (let i = 0; i < ayahCount; i++) {
    const a = core.ayahs[i];
    const ayahIdx = i + 1;
    const firstG = a[3];
    const lastG = a[4];
    for (let g = firstG; g <= lastG; g++) {
      tokenToAyah[g] = ayahIdx;
    }
  }

  for (const pageTuple of layout.pages) {
    const pageNum = pageTuple[0];
    const firstG = pageTuple[1];
    const lastG = pageTuple[2];
    const seenOnPage: number[] = [];
    let prevAyah = 0;
    if (firstG !== null && lastG !== null) {
      for (let g = firstG; g <= lastG; g++) {
        const ayahIdx = tokenToAyah[g];
        if (ayahIdx && ayahIdx !== prevAyah) {
          seenOnPage.push(ayahIdx);
          prevAyah = ayahIdx;
          if (ayahStartPage[ayahIdx] === 0) ayahStartPage[ayahIdx] = pageNum;
          ayahEndPage[ayahIdx] = pageNum;
          const sNum = core.ayahs[ayahIdx - 1][0];
          const sb = surahPageBounds[sNum];
          if (!sb) surahPageBounds[sNum] = [pageNum, pageNum];
          else sb[1] = pageNum;
        }
      }
    }
    pageToAyahIndices[pageNum] = seenOnPage;
  }

  // Reverse Mutashabihat index: ayahIdx -> phraseIds[]
  const ayahToPhraseIds: Record<number, number[]> = {};
  for (const phrase of mutashabihat.phrases) {
    for (const occ of phrase.occs) {
      const ayahIdx = occ[1];
      let arr = ayahToPhraseIds[ayahIdx];
      if (!arr) {
        arr = [];
        ayahToPhraseIds[ayahIdx] = arr;
      }
      if (!arr.includes(phrase.id)) {
        arr.push(phrase.id);
      }
    }
  }

  const ayahToQuarantined: Record<number, MutashabihatPackV2["quarantined"]> = {};
  for (const q of mutashabihat.quarantined) {
    const ayahIdx = q[0];
    let arr = ayahToQuarantined[ayahIdx];
    if (!arr) {
      arr = [];
      ayahToQuarantined[ayahIdx] = arr;
    }
    arr.push(q);
  }

  return {
    releaseId,
    ayahStartPage,
    ayahEndPage,
    surahPageBounds,
    ayahToPhraseIds,
    ayahToQuarantined,
    pageToAyahIndices,
    preparedAt: Date.now(),
  };
}

/**
 * Atomically flip the active release pointer in a single strict-durability IndexedDB transaction.
 * Protects against concurrent activation races (even without Web Locks) and honors persisted pause state.
 */
export async function commitActiveRelease(
  releaseId: string,
  expectedCurrentActiveId: string | undefined,
  signal: AbortSignal,
  options: { dbName?: string; preservePrevious?: boolean; ignorePaused?: boolean } = {},
): Promise<{ previousReleaseId: string | undefined; activeReleaseId: string }> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const preservePrevious = options.preservePrevious ?? true;
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction(["meta", "releases", "personal"], "readwrite", { durability: "strict" });
    const done = idbTxDone(tx);
    const metaStore = tx.objectStore("meta");
    const relStore = tx.objectStore("releases");
    const personalStore = tx.objectStore("personal");

    let resolvedPrev: string | undefined = undefined;
    const pausedReq = personalStore.get("paused");
    const curReq = metaStore.get("activeReleaseId");
    const targetRelReq = relStore.get(releaseId);

    targetRelReq.onsuccess = () => {
      if ((!options.ignorePaused && pausedReq.result) || signal.aborted) {
        tx.abort();
        return;
      }
      const currentActive = curReq.result as string | undefined;
      if (currentActive !== expectedCurrentActiveId && currentActive !== releaseId) {
        tx.abort();
        return;
      }
      const targetRel = targetRelReq.result as StoredReleaseRecord | undefined;
      if (!targetRel) {
        tx.abort();
        return;
      }
      const now = Date.now();
      if (currentActive && currentActive !== releaseId && preservePrevious) {
        resolvedPrev = currentActive;
        metaStore.put(currentActive, "previousReleaseId");
        const prevRelReq = relStore.get(currentActive);
        prevRelReq.onsuccess = () => {
          const prevRec = prevRelReq.result as StoredReleaseRecord | undefined;
          if (prevRec) {
            relStore.put({ ...prevRec, status: "previous" });
          }
        };
      }
      relStore.put({ ...targetRel, status: "active", activatedAt: now });
      metaStore.put(releaseId, "activeReleaseId");
      metaStore.put(now, "lastActivatedAt");
    };

    await done;
    return { previousReleaseId: resolvedPrev, activeReleaseId: releaseId };
  } finally {
    db.close();
  }
}

export async function cacheAssetBytes(
  cacheName: string,
  assetUrl: string,
  bytes: Uint8Array,
  mediaType: string,
): Promise<void> {
  const cache = await caches.open(cacheName);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const response = new Response(copy, {
    status: 200,
    headers: {
      "Content-Type": mediaType,
      "Content-Length": String(copy.byteLength),
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
  await cache.put(assetUrl, response);
}

export async function hasCachedAsset(
  cacheName: string,
  assetUrl: string,
  expectedBytes?: number,
): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  const cache = await caches.open(cacheName);
  const matched = await cache.match(assetUrl);
  if (!matched || !matched.ok) return false;
  if (expectedBytes !== undefined) {
    const buf = await matched.arrayBuffer();
    if (buf.byteLength !== expectedBytes) return false;
  }
  return true;
}

export interface StorageReconciliationResult {
  activeReleaseId: string | null;
  previousReleaseId: string | null;
  isComplete: boolean;
  missingPackIds: string[];
  missingFontAssetIds: string[];
  missingIndexes: boolean;
  manifest: ManifestV2 | null;
}

/**
 * Reconcile persisted IndexedDB + Cache Storage state for a release.
 * Detects storage eviction, partial writes after abrupt termination, or missing fonts.
 */
export async function verifyPersistedRelease(
  releaseId: string,
  options: {
    dbName?: string;
    assetCacheName?: string;
    contentBaseUrl?: string;
    checkAssetCache?: boolean;
  } = {},
): Promise<StorageReconciliationResult> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const cacheName = options.assetCacheName ?? DEFAULT_V2_ASSET_CACHE;
  const baseUrl = (options.contentBaseUrl ?? "/content-v2").replace(/\/+$/, "");
  const checkCache = options.checkAssetCache ?? typeof caches !== "undefined";

  const rec = await getRelease(releaseId, dbName);
  const prevId = (await getMeta<string>("previousReleaseId", dbName)) ?? null;
  if (!rec) {
    return {
      activeReleaseId: null,
      previousReleaseId: prevId,
      isComplete: false,
      missingPackIds: ["manifest"],
      missingFontAssetIds: [],
      missingIndexes: true,
      manifest: null,
    };
  }

  const missingPackIds: string[] = [];
  const missingFontAssetIds: string[] = [];

  for (const pack of rec.manifest.packs) {
    if (!pack.required) continue;
    if (pack.kind === "indexeddb-json") {
      const present = await hasPack(pack.packSha256, dbName);
      if (!present) missingPackIds.push(pack.id);
    } else if (pack.kind === "cache-assets" && checkCache) {
      for (const art of pack.artifacts) {
        const assetUrl = `${baseUrl}/${art.path}`;
        const present = await hasCachedAsset(cacheName, assetUrl, art.decodedBytes);
        if (!present) missingFontAssetIds.push(art.id);
      }
    }
  }

  const idx = await getPreparedIndexes(releaseId, dbName);
  const missingIndexes = !idx;
  const isComplete =
    missingPackIds.length === 0 && missingFontAssetIds.length === 0 && !missingIndexes;

  return {
    activeReleaseId: releaseId,
    previousReleaseId: prevId,
    isComplete,
    missingPackIds,
    missingFontAssetIds,
    missingIndexes,
    manifest: rec.manifest,
  };
}

export async function reconcileActiveStorage(options: {
  dbName?: string;
  assetCacheName?: string;
  contentBaseUrl?: string;
  checkAssetCache?: boolean;
} = {}): Promise<StorageReconciliationResult> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const activeId = await getMeta<string>("activeReleaseId", dbName);
  const prevId = (await getMeta<string>("previousReleaseId", dbName)) ?? null;
  if (!activeId) {
    return {
      activeReleaseId: null,
      previousReleaseId: prevId,
      isComplete: false,
      missingPackIds: [],
      missingFontAssetIds: [],
      missingIndexes: true,
      manifest: null,
    };
  }
  return verifyPersistedRelease(activeId, options);
}

/**
 * Register a client tab lease so garbage collection never deletes packs pinned by an open reader/worker tab.
 */
export async function updateClientLease(
  tabId: string,
  releaseId: string | null,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<void> {
  const now = Date.now();
  const existing = (await getMeta<Record<string, ClientLease>>("clientLeases", dbName)) ?? {};
  // Prune stale leases older than 10 minutes
  const cleaned: Record<string, ClientLease> = {};
  for (const [k, lease] of Object.entries(existing)) {
    if (now - lease.updatedAt < 10 * 60 * 1000 && k !== tabId) {
      cleaned[k] = lease;
    }
  }
  if (releaseId) {
    cleaned[tabId] = { tabId, releaseId, updatedAt: now };
  }
  await setMeta("clientLeases", cleaned, dbName);
}

/**
 * Safely garbage-collect unreferenced packs, old releases, and orphaned font cache entries.
 * NEVER touches `personal` store or packs referenced by activeReleaseId, previousReleaseId, or active tab leases.
 */
export async function gcUnreferencedPacks(options: {
  dbName?: string;
  assetCacheName?: string;
  contentBaseUrl?: string;
} = {}): Promise<{ deletedPacks: number; deletedReleases: number; deletedAssets: number }> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const cacheName = options.assetCacheName ?? DEFAULT_V2_ASSET_CACHE;
  const baseUrl = (options.contentBaseUrl ?? "/content-v2").replace(/\/+$/, "");

  const activeId = await getMeta<string>("activeReleaseId", dbName);
  const prevId = await getMeta<string>("previousReleaseId", dbName);
  const leases = (await getMeta<Record<string, ClientLease>>("clientLeases", dbName)) ?? {};

  const protectedReleaseIds = new Set<string>();
  if (activeId) protectedReleaseIds.add(activeId);
  if (prevId) protectedReleaseIds.add(prevId);
  const now = Date.now();
  for (const lease of Object.values(leases)) {
    if (now - lease.updatedAt < 10 * 60 * 1000) {
      protectedReleaseIds.add(lease.releaseId);
    }
  }

  const allReleases = await listReleases(dbName);
  const referencedPackShas = new Set<string>();
  const referencedAssetUrls = new Set<string>();

  for (const rel of allReleases) {
    if (!protectedReleaseIds.has(rel.releaseId)) continue;
    for (const pack of rel.manifest.packs) {
      if (pack.kind === "indexeddb-json") {
        referencedPackShas.add(pack.packSha256);
      } else if (pack.kind === "cache-assets") {
        for (const art of pack.artifacts) {
          referencedAssetUrls.add(`${baseUrl}/${art.path}`);
        }
      }
    }
  }

  let deletedPacks = 0;
  let deletedReleases = 0;
  let deletedAssets = 0;

  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction(["packs", "releases", "indexes"], "readwrite", { durability: "strict" });
    const packStore = tx.objectStore("packs");
    const relStore = tx.objectStore("releases");
    const idxStore = tx.objectStore("indexes");

    const packKeys = await idbReq<IDBValidKey[]>(packStore.getAllKeys());
    for (const k of packKeys) {
      const sha = String(k);
      if (!referencedPackShas.has(sha)) {
        packStore.delete(sha);
        deletedPacks += 1;
      }
    }
    for (const rel of allReleases) {
      if (!protectedReleaseIds.has(rel.releaseId)) {
        relStore.delete(rel.releaseId);
        idxStore.delete(rel.releaseId);
        deletedReleases += 1;
      }
    }
    await idbTxDone(tx);
  } finally {
    db.close();
  }

  if (typeof caches !== "undefined") {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    for (const req of keys) {
      const pathname = new URL(req.url).pathname;
      if (!referencedAssetUrls.has(pathname)) {
        await cache.delete(req);
        deletedAssets += 1;
      }
    }
  }

  return { deletedPacks, deletedReleases, deletedAssets };
}
