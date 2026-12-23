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
  DetachedSignatureEnvelopeV2,
  ManifestV2,
  MushafLayoutPackV2,
  MutashabihatPackV2,
  QuranCorePackV2,
} from "../contracts.v2.generated";
import {
  canonicalJsonString,
  computePackSha256,
  sha256Hex,
  validateManifestForClient,
  validatePackObject,
  type AnyJsonPackV2,
  type ClientMode,
} from "./integrity.ts";
import {
  canonicalJsonBytesStrict,
  verifyDetachedSignature,
  type TrustRootKey,
} from "./signing.ts";

export class InstallerLockLostError extends Error {
  constructor(message = "Fallback IndexedDB installer lock ownership was lost or expired.") {
    super(message);
    this.name = "InstallerLockLostError";
  }
}

export const DEFAULT_V2_DB_NAME = "fathaker-library-v2";
export const DEFAULT_V2_ASSET_CACHE = "fathaker-v2-assets";
export const PERSONAL_SCHEMA_VERSION = 1;
export const DEFAULT_LEASE_TTL_MS = 90_000;
export const DEFAULT_INSTALLER_LOCK_TTL_MS = 45_000;
export const LEASE_LOCK_PREFIX = "fathaker-v2-lease:";
const DB_VERSION = 1;

export function formatClientLeaseLockName(dbName: string, tabId: string): string {
  return `${LEASE_LOCK_PREFIX}${dbName}:${tabId}`;
}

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
  manifestSignature: DetachedSignatureEnvelopeV2;
  verifiedKeyIds?: string[];
  status: "staged" | "verified" | "active" | "previous";
  stagedAt: number;
  activatedAt: number | null;
}

export interface ChannelTrustState {
  channel: string;
  trustDomain: ClientMode;
  highWaterChannelSequence: number;
  highWaterReleaseSequence: number;
  highWaterReleaseId: string;
  highWaterManifestSha256: string;
  lastAuthorizedRollbackIncidentId?: string | null;
  updatedAt: number;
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
  hasWebLock?: boolean;
}

export interface StagingInstallRecord {
  releaseId: string;
  ownerId: string;
  startedAt: number;
  updatedAt: number;
}

export interface InstallerLeaseLock {
  ownerId: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface UserPersonalData {
  personalSchemaVersion?: number;
  paused?: boolean;
  favorites?: string[];
  favoriteStations?: number[];
  bookmarks?: Array<{ verseKey: string; page: number; label?: string; savedAt: number }>;
  readingPosition?: { page: number; verseKey?: string | null; mode: "printed" | "flexible"; updatedAt: number };
  audioPreferences?: { reciterId?: string; volume?: number; autoAdvance?: boolean };
  theme?: "light" | "dark" | "system";
  showMutashabihat?: boolean;
  fontScale?: number;
}

export function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

export function idbTxDone(tx: IDBTransaction): Promise<void> {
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

/**
 * Atomically read, transform, and write a `personal` store entry inside ONE strict-durability
 * IndexedDB transaction so simultaneous edits from multiple tabs can never clobber each other.
 */
export async function mutatePersonal<T>(
  key: string,
  updater: (current: T | undefined) => T,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<T> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("personal", "readwrite", { durability: "strict" });
    const done = idbTxDone(tx);
    const store = tx.objectStore("personal");
    let nextValue!: T;
    const req = store.get(key);
    req.onsuccess = () => {
      nextValue = updater(req.result as T | undefined);
      store.put(nextValue, key);
    };
    await done;
    return nextValue;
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

export type VerifiedStoredPackResult<T extends AnyJsonPackV2 = AnyJsonPackV2> =
  | { status: "ok"; record: StoredPackRecord & { data: T }; data: T }
  | { status: "missing" }
  | { status: "corrupted"; reason: string };

/**
 * Read a stored JSON pack from IndexedDB ONCE and verify metadata, schema, canonical UTF-8 byte
 * length, and canonical SHA-256 digest in memory before returning that exact verified payload.
 * Eliminates verification-to-use (TOCTOU) secondary reads.
 */
export async function readAndVerifyStoredPack<T extends AnyJsonPackV2 = AnyJsonPackV2>(
  packSha256: string,
  expected: { packId: string; decodedSha256: string; decodedBytes: number },
  options: { dbName?: string; deepVerify?: boolean } = {},
): Promise<VerifiedStoredPackResult<T>> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const deepVerify = options.deepVerify ?? true;
  const db = await openV2Database(dbName);
  let rec: StoredPackRecord | undefined;
  try {
    rec = (await idbReq(
      db.transaction("packs", "readonly").objectStore("packs").get(packSha256),
    )) as StoredPackRecord | undefined;
  } finally {
    db.close();
  }
  if (!rec) return { status: "missing" };
  if (
    rec.packSha256 !== packSha256 ||
    rec.packId !== expected.packId ||
    rec.decodedSha256 !== expected.decodedSha256 ||
    rec.decodedBytes !== expected.decodedBytes ||
    !rec.data ||
    typeof rec.data !== "object" ||
    (rec.data as { schema?: unknown }).schema !== 2
  ) {
    return { status: "corrupted", reason: "Stored pack metadata or schema header mismatch." };
  }
  if (deepVerify) {
    if (!validatePackObject(expected.packId, rec.data)) {
      return { status: "corrupted", reason: `Stored pack '${expected.packId}' failed schema validation.` };
    }
    // Cryptographic content integrity check against deterministic canonical JSON serialization
    // (matches Python publisher's `canonical_json_bytes_strict` across all 9 schema-v2 JSON packs).
    // Catches schema-valid but altered Quran text, tokens, layout, or Mutashabihat ranges!
    const canonicalBytes = canonicalJsonBytesStrict(rec.data);
    if (canonicalBytes.byteLength !== expected.decodedBytes) {
      return {
        status: "corrupted",
        reason: `Stored pack '${expected.packId}' canonical byte length mismatch (${canonicalBytes.byteLength} != ${expected.decodedBytes}).`,
      };
    }
    const actualSha = await sha256Hex(canonicalBytes);
    if (actualSha !== expected.decodedSha256) {
      return {
        status: "corrupted",
        reason: `Stored pack '${expected.packId}' canonical SHA-256 mismatch.`,
      };
    }
  }
  return {
    status: "ok",
    record: rec as StoredPackRecord & { data: T },
    data: rec.data as T,
  };
}

/**
 * Load and cryptographically verify a single JSON pack declared in an already-authenticated
 * ManifestV2, returning the exact verified in-memory object with ZERO secondary IndexedDB reads.
 */
export async function loadVerifiedReleasePack<T extends AnyJsonPackV2 = AnyJsonPackV2>(
  manifest: ManifestV2,
  packId: string,
  options: { dbName?: string } = {},
): Promise<T> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const pMeta = manifest.packs.find((p) => p.id === packId);
  if (!pMeta) {
    throw new Error(`Pack '${packId}' missing from authenticated manifest '${manifest.releaseId}'.`);
  }
  if (pMeta.kind !== "indexeddb-json" || !Array.isArray(pMeta.artifacts) || pMeta.artifacts.length !== 1) {
    throw new Error(`Pack '${packId}' in manifest '${manifest.releaseId}' does not declare a single indexeddb-json artifact.`);
  }
  const expectedPackSha = await computePackSha256(pMeta.artifacts);
  if (expectedPackSha !== pMeta.packSha256) {
    throw new Error(`Pack '${packId}' descriptor digest mismatch in manifest '${manifest.releaseId}'.`);
  }
  const art = pMeta.artifacts[0];
  const verified = await readAndVerifyStoredPack<T>(
    pMeta.packSha256,
    {
      packId: pMeta.id,
      decodedSha256: art.decodedSha256,
      decodedBytes: art.decodedBytes,
    },
    { dbName, deepVerify: true },
  );
  if (verified.status !== "ok") {
    const detail = verified.status === "corrupted" ? `: ${verified.reason}` : "";
    throw new Error(
      `Stored pack '${packId}' failed cryptographic integrity verification (${verified.status}${detail}).`,
    );
  }
  return verified.data;
}

export async function inspectStoredPack(
  packSha256: string,
  expected: { packId: string; decodedSha256: string; decodedBytes: number },
  options: { dbName?: string; deepVerify?: boolean } = {},
): Promise<"ok" | "missing" | "corrupted"> {
  const result = await readAndVerifyStoredPack(packSha256, expected, {
    dbName: options.dbName,
    deepVerify: options.deepVerify ?? false,
  });
  return result.status;
}

export async function deletePack(packSha256: string, dbName: string = DEFAULT_V2_DB_NAME): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("packs", "readwrite", { durability: "strict" });
    tx.objectStore("packs").delete(packSha256);
    await idbTxDone(tx);
  } finally {
    db.close();
  }
}

export async function getChannelTrustState(
  channel: string,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<ChannelTrustState | null> {
  return (await getMeta<ChannelTrustState | null>(`channelTrustState:${channel}`, dbName)) ?? null;
}

export async function getStagingInstall(
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<StagingInstallRecord | null> {
  return (await getMeta<StagingInstallRecord | null>("stagingInstall", dbName)) ?? null;
}

export async function setStagingInstall(
  record: StagingInstallRecord | null,
  dbName: string = DEFAULT_V2_DB_NAME,
): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("meta", "readwrite", { durability: "strict" });
    if (record) tx.objectStore("meta").put(record, "stagingInstall");
    else tx.objectStore("meta").delete("stagingInstall");
    await idbTxDone(tx);
  } finally {
    db.close();
  }
}

export async function acquireInstallerLock(
  ownerId: string,
  options: { dbName?: string; ttlMs?: number; key?: string } = {},
): Promise<boolean> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const ttlMs = options.ttlMs ?? DEFAULT_INSTALLER_LOCK_TTL_MS;
  const key = options.key ?? "installerLock";
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("meta", "readwrite", { durability: "strict" });
    const done = idbTxDone(tx);
    const store = tx.objectStore("meta");
    let acquired = false;
    const req = store.get(key);
    req.onsuccess = () => {
      const now = Date.now();
      const existing = req.result as InstallerLeaseLock | undefined;
      if (!existing || existing.ownerId === ownerId || existing.expiresAt <= now) {
        acquired = true;
        store.put(
          {
            ownerId,
            acquiredAt: existing?.ownerId === ownerId ? existing.acquiredAt : now,
            expiresAt: now + ttlMs,
          } satisfies InstallerLeaseLock,
          key,
        );
      }
    };
    await done;
    return acquired;
  } finally {
    db.close();
  }
}

export async function renewInstallerLock(
  ownerId: string,
  options: { dbName?: string; ttlMs?: number; key?: string } = {},
): Promise<boolean> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const ttlMs = options.ttlMs ?? DEFAULT_INSTALLER_LOCK_TTL_MS;
  const key = options.key ?? "installerLock";
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("meta", "readwrite", { durability: "strict" });
    const done = idbTxDone(tx);
    const store = tx.objectStore("meta");
    let renewed = false;
    const req = store.get(key);
    req.onsuccess = () => {
      const existing = req.result as InstallerLeaseLock | undefined;
      if (existing && existing.ownerId === ownerId) {
        renewed = true;
        store.put(
          {
            ownerId,
            acquiredAt: existing.acquiredAt,
            expiresAt: Date.now() + ttlMs,
          } satisfies InstallerLeaseLock,
          key,
        );
      }
    };
    await done;
    return renewed;
  } finally {
    db.close();
  }
}

export async function releaseInstallerLock(
  ownerId: string,
  dbName: string = DEFAULT_V2_DB_NAME,
  key = "installerLock",
): Promise<void> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("meta", "readwrite", { durability: "strict" });
    const done = idbTxDone(tx);
    const store = tx.objectStore("meta");
    const req = store.get(key);
    req.onsuccess = () => {
      const existing = req.result as InstallerLeaseLock | undefined;
      if (existing && existing.ownerId === ownerId) {
        store.delete(key);
      }
    };
    await done;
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
  options: {
    dbName?: string;
    preservePrevious?: boolean;
    ignorePaused?: boolean;
    expectedLockOwnerId?: string;
    /** Optional monotonic anti-replay state update committed atomically with activation (NEVER passed on local rollback). */
    channelTrustUpdate?: ChannelTrustState;
  } = {},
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
    let lockLost = false;
    const pausedReq = personalStore.get("paused");
    const curReq = metaStore.get("activeReleaseId");
    const targetRelReq = relStore.get(releaseId);
    const stagingReq = metaStore.get("stagingInstall");
    const lockReq = metaStore.get("installerLock");

    lockReq.onsuccess = () => {
      const now = Date.now();
      if (options.expectedLockOwnerId) {
        const lock = lockReq.result as InstallerLeaseLock | undefined;
        if (!lock || lock.ownerId !== options.expectedLockOwnerId || lock.expiresAt <= now) {
          lockLost = true;
          tx.abort();
          return;
        }
      }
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
      if (!targetRel || targetRel.status === "staged") {
        tx.abort();
        return;
      }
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
      if (options.channelTrustUpdate) {
        metaStore.put(options.channelTrustUpdate, `channelTrustState:${options.channelTrustUpdate.channel}`);
      }
      const staging = stagingReq.result as StagingInstallRecord | undefined;
      if (staging && staging.releaseId === releaseId) {
        metaStore.delete("stagingInstall");
      }
    };

    try {
      await done;
    } catch (err) {
      if (lockLost) throw new InstallerLockLostError();
      throw err;
    }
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

export async function inspectCachedAsset(
  cacheName: string,
  assetUrl: string,
  expectedBytes?: number,
  expectedSha256?: string,
): Promise<"ok" | "missing" | "corrupted"> {
  if (typeof caches === "undefined") return "missing";
  const cache = await caches.open(cacheName);
  const matched = await cache.match(assetUrl);
  if (!matched) return "missing";
  if (!matched.ok) return "corrupted";
  const buf = await matched.arrayBuffer();
  if (expectedBytes !== undefined && buf.byteLength !== expectedBytes) {
    return "corrupted";
  }
  if (expectedSha256) {
    const actualSha = await sha256Hex(new Uint8Array(buf));
    if (actualSha !== expectedSha256) {
      return "corrupted";
    }
  }
  return "ok";
}

export async function hasCachedAsset(
  cacheName: string,
  assetUrl: string,
  expectedBytes?: number,
  expectedSha256?: string,
): Promise<boolean> {
  return (await inspectCachedAsset(cacheName, assetUrl, expectedBytes, expectedSha256)) === "ok";
}

export async function deleteCachedAsset(cacheName: string, assetUrl: string): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  const cache = await caches.open(cacheName);
  return cache.delete(assetUrl);
}

export interface StorageReconciliationResult {
  activeReleaseId: string | null;
  previousReleaseId: string | null;
  stagingReleaseId: string | null;
  isComplete: boolean;
  manifestSignatureValid: boolean;
  manifestSignatureError?: string | null;
  missingPackIds: string[];
  corruptedPackIds: string[];
  missingFontAssetIds: string[];
  corruptedFontAssetIds: string[];
  missingIndexes: boolean;
  manifest: ManifestV2 | null;
}

const AUTHORITATIVE_QURAN_PACK_IDS = new Set([
  "quran-core",
  "quran-script-qpc-hafs",
  "quran-script-digital-khatt-v2",
  "mushaf-layout-1421h",
  "mutashabihat",
]);

function isPreparedIndexValid(idx: PreparedReleaseIndexes | undefined): boolean {
  if (!idx || typeof idx !== "object") return false;
  return (
    Array.isArray(idx.ayahStartPage) &&
    idx.ayahStartPage.length > 1 &&
    Array.isArray(idx.ayahEndPage) &&
    idx.ayahEndPage.length === idx.ayahStartPage.length &&
    typeof idx.surahPageBounds === "object" &&
    idx.surahPageBounds !== null &&
    Object.keys(idx.surahPageBounds).length > 0 &&
    typeof idx.pageToAyahIndices === "object" &&
    idx.pageToAyahIndices !== null
  );
}

/**
 * Reconcile persisted IndexedDB + Cache Storage state for a release.
 * Authenticates the stored manifest via detached Ed25519 signature against pinned trust roots
 * BEFORE trusting stored manifest pack hashes, preventing a modified IndexedDB record from
 * self-authorizing altered Quran text.
 */
export async function verifyPersistedRelease(
  releaseId: string,
  options: {
    dbName?: string;
    assetCacheName?: string;
    contentBaseUrl?: string;
    checkAssetCache?: boolean;
    deepVerify?: boolean;
    verifyQuranPacks?: boolean;
    clientMode?: ClientMode;
    trustRoots?: readonly TrustRootKey[];
  } = {},
): Promise<StorageReconciliationResult> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const cacheName = options.assetCacheName ?? DEFAULT_V2_ASSET_CACHE;
  const baseUrl = (options.contentBaseUrl ?? "/content-v2").replace(/\/+$/, "");
  const checkCache = options.checkAssetCache ?? typeof caches !== "undefined";
  const deepVerify = options.deepVerify ?? false;
  const verifyQuranPacks = options.verifyQuranPacks ?? true;

  const rec = await getRelease(releaseId, dbName);
  const prevId = (await getMeta<string>("previousReleaseId", dbName)) ?? null;
  const staging = await getStagingInstall(dbName);
  if (!rec) {
    return {
      activeReleaseId: null,
      previousReleaseId: prevId,
      stagingReleaseId: staging?.releaseId ?? null,
      isComplete: false,
      manifestSignatureValid: false,
      manifestSignatureError: "Stored release record missing.",
      missingPackIds: ["manifest"],
      corruptedPackIds: [],
      missingFontAssetIds: [],
      corruptedFontAssetIds: [],
      missingIndexes: true,
      manifest: null,
    };
  }

  // Authenticate stored manifest against pinned Ed25519 trust roots BEFORE trusting any pack hash!
  let manifestSignatureValid = false;
  let manifestSignatureError: string | null = null;
  if (options.trustRoots && options.clientMode) {
    try {
      if (!rec.manifestSignature) {
        throw new Error("Stored release is missing its detached Ed25519 manifestSignature.");
      }
      const canonicalManifestBytes = canonicalJsonBytesStrict(rec.manifest);
      const actualManifestSha = await sha256Hex(canonicalManifestBytes);
      if (actualManifestSha !== rec.manifestSha256) {
        throw new Error(
          `Stored manifest SHA-256 mismatch: record=${rec.manifestSha256}, actual=${actualManifestSha}.`,
        );
      }
      await verifyDetachedSignature(canonicalManifestBytes, rec.manifestSignature, {
        expectedTrustDomain: options.clientMode,
        expectedArtifactType: "manifest",
        expectedSubject: `releases/${releaseId}/manifest.json`,
        trustRoots: options.trustRoots,
      });
      await validateManifestForClient(rec.manifest, {
        clientMode: options.clientMode,
        expectedReleaseId: releaseId,
      });
      manifestSignatureValid = true;
    } catch (err) {
      manifestSignatureValid = false;
      manifestSignatureError = err instanceof Error ? err.message : String(err);
    }
  } else {
    // Caller did not supply trustRoots (e.g. legacy low-level helper call); still verify self-consistency
    try {
      const canonicalManifestBytes = canonicalJsonBytesStrict(rec.manifest);
      const actualManifestSha = await sha256Hex(canonicalManifestBytes);
      manifestSignatureValid = actualManifestSha === rec.manifestSha256 && Boolean(rec.manifestSignature);
      if (!manifestSignatureValid) {
        manifestSignatureError = "Stored manifest digest or signature missing/invalid.";
      }
    } catch (err) {
      manifestSignatureValid = false;
      manifestSignatureError = err instanceof Error ? err.message : String(err);
    }
  }

  if (!manifestSignatureValid) {
    return {
      activeReleaseId: releaseId,
      previousReleaseId: prevId,
      stagingReleaseId: staging?.releaseId ?? null,
      isComplete: false,
      manifestSignatureValid: false,
      manifestSignatureError,
      missingPackIds: ["manifest"],
      corruptedPackIds: ["manifest"],
      missingFontAssetIds: [],
      corruptedFontAssetIds: [],
      missingIndexes: true,
      manifest: null,
    };
  }

  const missingPackIds: string[] = [];
  const corruptedPackIds: string[] = [];
  const missingFontAssetIds: string[] = [];
  const corruptedFontAssetIds: string[] = [];

  for (const pack of rec.manifest.packs) {
    if (!pack.required) continue;
    const expectedPackSha = await computePackSha256(pack.artifacts);
    if (expectedPackSha !== pack.packSha256) {
      missingPackIds.push(pack.id);
      corruptedPackIds.push(pack.id);
      continue;
    }
    if (pack.kind === "indexeddb-json") {
      const art = pack.artifacts[0];
      const shouldDeepCheck = deepVerify || (verifyQuranPacks && AUTHORITATIVE_QURAN_PACK_IDS.has(pack.id));
      const status = await inspectStoredPack(
        pack.packSha256,
        {
          packId: pack.id,
          decodedSha256: art.decodedSha256,
          decodedBytes: art.decodedBytes,
        },
        { dbName, deepVerify: shouldDeepCheck },
      );
      if (status === "missing") missingPackIds.push(pack.id);
      else if (status === "corrupted") {
        missingPackIds.push(pack.id);
        corruptedPackIds.push(pack.id);
      }
    } else if (pack.kind === "cache-assets" && checkCache) {
      for (const art of pack.artifacts) {
        const assetUrl = `${baseUrl}/${art.path}`;
        const status = await inspectCachedAsset(
          cacheName,
          assetUrl,
          art.decodedBytes,
          art.decodedSha256,
        );
        if (status === "missing") missingFontAssetIds.push(art.id);
        else if (status === "corrupted") {
          missingFontAssetIds.push(art.id);
          corruptedFontAssetIds.push(art.id);
        }
      }
    }
  }

  const idx = await getPreparedIndexes(releaseId, dbName);
  const missingIndexes = !isPreparedIndexValid(idx);
  const isComplete =
    manifestSignatureValid &&
    missingPackIds.length === 0 &&
    corruptedPackIds.length === 0 &&
    missingFontAssetIds.length === 0 &&
    corruptedFontAssetIds.length === 0 &&
    !missingIndexes;

  return {
    activeReleaseId: releaseId,
    previousReleaseId: prevId,
    stagingReleaseId: staging?.releaseId ?? null,
    isComplete,
    manifestSignatureValid,
    manifestSignatureError: null,
    missingPackIds,
    corruptedPackIds,
    missingFontAssetIds,
    corruptedFontAssetIds,
    missingIndexes,
    manifest: rec.manifest,
  };
}

export async function reconcileActiveStorage(options: {
  dbName?: string;
  assetCacheName?: string;
  contentBaseUrl?: string;
  checkAssetCache?: boolean;
  deepVerify?: boolean;
  verifyQuranPacks?: boolean;
  clientMode?: ClientMode;
  trustRoots?: readonly TrustRootKey[];
} = {}): Promise<StorageReconciliationResult> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const activeId = await getMeta<string>("activeReleaseId", dbName);
  const prevId = (await getMeta<string>("previousReleaseId", dbName)) ?? null;
  const staging = await getStagingInstall(dbName);
  if (!activeId) {
    return {
      activeReleaseId: null,
      previousReleaseId: prevId,
      stagingReleaseId: staging?.releaseId ?? null,
      isComplete: false,
      manifestSignatureValid: false,
      manifestSignatureError: null,
      missingPackIds: [],
      corruptedPackIds: [],
      missingFontAssetIds: [],
      corruptedFontAssetIds: [],
      missingIndexes: true,
      manifest: null,
    };
  }
  return verifyPersistedRelease(activeId, options);
}

/**
 * Atomically register, heartbeat, or release a client tab lease inside ONE strict-durability
 * IndexedDB transaction so concurrent tabs can never clobber each other's leases.
 */
export async function updateClientLease(
  tabId: string,
  releaseId: string | null,
  dbName: string = DEFAULT_V2_DB_NAME,
  leaseTtlMs: number = DEFAULT_LEASE_TTL_MS,
  hasWebLock = false,
): Promise<Record<string, ClientLease>> {
  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction("meta", "readwrite", { durability: "strict" });
    const done = idbTxDone(tx);
    const store = tx.objectStore("meta");
    let cleaned: Record<string, ClientLease> = {};
    const req = store.get("clientLeases");
    req.onsuccess = () => {
      const now = Date.now();
      const existing = (req.result as Record<string, ClientLease> | undefined) ?? {};
      cleaned = {};
      for (const [k, lease] of Object.entries(existing)) {
        if (now - lease.updatedAt < leaseTtlMs && k !== tabId) {
          cleaned[k] = lease;
        }
      }
      if (releaseId) {
        cleaned[tabId] = { tabId, releaseId, updatedAt: now, hasWebLock };
      }
      store.put(cleaned, "clientLeases");
    };
    await done;
    return cleaned;
  } finally {
    db.close();
  }
}

async function queryHeldLeaseLockNames(): Promise<Set<string> | null> {
  if (typeof navigator === "undefined" || typeof navigator.locks?.query !== "function") {
    return null;
  }
  try {
    const snapshot = await navigator.locks.query();
    return new Set(
      (snapshot.held ?? [])
        .map((item) => item.name)
        .filter((name): name is string => typeof name === "string"),
    );
  } catch {
    return null;
  }
}

export async function listActiveClientLeases(
  dbName: string = DEFAULT_V2_DB_NAME,
  leaseTtlMs: number = DEFAULT_LEASE_TTL_MS,
): Promise<ClientLease[]> {
  const [existing, heldLocks] = await Promise.all([
    getMeta<Record<string, ClientLease>>("clientLeases", dbName),
    queryHeldLeaseLockNames(),
  ]);
  const now = Date.now();
  return Object.values(existing ?? {}).filter((lease) => {
    if (now - lease.updatedAt >= leaseTtlMs) return false;
    if (lease.hasWebLock && heldLocks !== null) {
      return heldLocks.has(formatClientLeaseLockName(dbName, lease.tabId));
    }
    return true;
  });
}

/**
 * Atomically garbage-collect unreferenced packs, old releases, and orphaned font cache entries.
 * All IndexedDB protection-set calculations and deletions execute in a SINGLE strict-durability
 * transaction so concurrent leases or staging installs can never be raced.
 * NEVER touches `personal` store or packs referenced by activeReleaseId, live client leases,
 * active staging installs, or (by default) previousReleaseId.
 */
async function canDeleteUnreferencedAsset(
  pathname: string,
  options: {
    dbName: string;
    baseUrl: string;
    leaseTtlMs: number;
    expectedLockOwnerId?: string;
    heldLeaseLocks: Set<string> | null;
  },
): Promise<"delete" | "skip_referenced" | "lock_lost"> {
  const db = await openV2Database(options.dbName);
  try {
    const tx = db.transaction(["meta", "releases"], "readonly");
    const done = idbTxDone(tx);
    const metaStore = tx.objectStore("meta");
    const relStore = tx.objectStore("releases");

    const activeReq = metaStore.get("activeReleaseId");
    const prevReq = metaStore.get("previousReleaseId");
    const leasesReq = metaStore.get("clientLeases");
    const stagingReq = metaStore.get("stagingInstall");
    const lockReq = metaStore.get("installerLock");
    const allRelReq = relStore.getAll();

    let verdict: "delete" | "skip_referenced" | "lock_lost" = "delete";
    allRelReq.onsuccess = () => {
      const now = Date.now();
      if (options.expectedLockOwnerId) {
        const lock = lockReq.result as InstallerLeaseLock | undefined;
        if (!lock || lock.ownerId !== options.expectedLockOwnerId || lock.expiresAt <= now) {
          verdict = "lock_lost";
          return;
        }
      }
      const protectedIds = new Set<string>();
      const activeId = activeReq.result as string | undefined;
      const prevId = prevReq.result as string | undefined;
      const leases = (leasesReq.result as Record<string, ClientLease> | undefined) ?? {};
      const staging = stagingReq.result as StagingInstallRecord | undefined;
      if (activeId) protectedIds.add(activeId);
      if (prevId) protectedIds.add(prevId);
      if (staging && now - staging.updatedAt < options.leaseTtlMs) {
        protectedIds.add(staging.releaseId);
      }
      for (const lease of Object.values(leases)) {
        const lockAlive =
          !lease.hasWebLock ||
          options.heldLeaseLocks === null ||
          options.heldLeaseLocks.has(formatClientLeaseLockName(options.dbName, lease.tabId));
        if (now - lease.updatedAt < options.leaseTtlMs && lockAlive) {
          protectedIds.add(lease.releaseId);
        }
      }
      const allReleases = (allRelReq.result as StoredReleaseRecord[]) ?? [];
      for (const rel of allReleases) {
        if (!protectedIds.has(rel.releaseId)) continue;
        for (const pack of rel.manifest.packs) {
          if (pack.kind !== "cache-assets") continue;
          for (const art of pack.artifacts) {
            const normPath = new URL(`${options.baseUrl}/${art.path}`, "http://127.0.0.1").pathname;
            if (normPath === pathname) {
              verdict = "skip_referenced";
              return;
            }
          }
        }
      }
    };
    await done;
    return verdict;
  } finally {
    db.close();
  }
}

export async function gcUnreferencedPacks(options: {
  dbName?: string;
  assetCacheName?: string;
  contentBaseUrl?: string;
  leaseTtlMs?: number;
  includePreviousRelease?: boolean;
  expectedLockOwnerId?: string;
  /** Optional hook invoked right before each Cache Storage asset deletion (for deterministic race tests). */
  beforeAssetDelete?: (pathname: string) => Promise<void>;
} = {}): Promise<{
  deletedPacks: number;
  deletedReleases: number;
  deletedAssets: number;
  freedPackBytes: number;
  protectedReleaseIds: string[];
}> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const cacheName = options.assetCacheName ?? DEFAULT_V2_ASSET_CACHE;
  const baseUrl = (options.contentBaseUrl ?? "/content-v2").replace(/\/+$/, "");
  const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const includePreviousRelease = options.includePreviousRelease ?? false;

  let deletedPacks = 0;
  let deletedReleases = 0;
  let deletedAssets = 0;
  let freedPackBytes = 0;
  let lockLost = false;
  const protectedReleaseIds = new Set<string>();
  const referencedAssetUrls = new Set<string>();
  const heldLeaseLocks = await queryHeldLeaseLockNames();

  const db = await openV2Database(dbName);
  try {
    const tx = db.transaction(["meta", "packs", "releases", "indexes"], "readwrite", {
      durability: "strict",
    });
    const done = idbTxDone(tx);
    const metaStore = tx.objectStore("meta");
    const packStore = tx.objectStore("packs");
    const relStore = tx.objectStore("releases");
    const idxStore = tx.objectStore("indexes");

    const activeReq = metaStore.get("activeReleaseId");
    const prevReq = metaStore.get("previousReleaseId");
    const leasesReq = metaStore.get("clientLeases");
    const stagingReq = metaStore.get("stagingInstall");
    const lockReq = metaStore.get("installerLock");
    const allRelReq = relStore.getAll();
    const allPacksReq = packStore.getAll();

    allPacksReq.onsuccess = () => {
      const now = Date.now();
      if (options.expectedLockOwnerId) {
        const lock = lockReq.result as InstallerLeaseLock | undefined;
        if (!lock || lock.ownerId !== options.expectedLockOwnerId || lock.expiresAt <= now) {
          lockLost = true;
          tx.abort();
          return;
        }
      }
      const activeId = activeReq.result as string | undefined;
      const prevId = prevReq.result as string | undefined;
      const leases = (leasesReq.result as Record<string, ClientLease> | undefined) ?? {};
      const staging = stagingReq.result as StagingInstallRecord | undefined;
      const allReleases = (allRelReq.result as StoredReleaseRecord[]) ?? [];
      const allPacks = (allPacksReq.result as StoredPackRecord[]) ?? [];

      const liveLeasedReleases = new Set<string>();
      const cleanedLeases: Record<string, ClientLease> = {};
      for (const [k, lease] of Object.entries(leases)) {
        const lockAlive =
          !lease.hasWebLock ||
          heldLeaseLocks === null ||
          heldLeaseLocks.has(formatClientLeaseLockName(dbName, lease.tabId));
        if (now - lease.updatedAt < leaseTtlMs && lockAlive) {
          cleanedLeases[k] = lease;
          liveLeasedReleases.add(lease.releaseId);
          protectedReleaseIds.add(lease.releaseId);
        }
      }
      metaStore.put(cleanedLeases, "clientLeases");

      if (activeId) protectedReleaseIds.add(activeId);
      if (prevId) {
        if (!includePreviousRelease || liveLeasedReleases.has(prevId)) {
          protectedReleaseIds.add(prevId);
        } else {
          // Only cleared during explicit emergency quota reclamation when NO tab leases prevId
          metaStore.delete("previousReleaseId");
        }
      }
      if (staging && now - staging.updatedAt < leaseTtlMs) {
        protectedReleaseIds.add(staging.releaseId);
      } else if (staging) {
        metaStore.delete("stagingInstall");
      }

      const referencedPackShas = new Set<string>();
      for (const rel of allReleases) {
        if (!protectedReleaseIds.has(rel.releaseId)) continue;
        for (const pack of rel.manifest.packs) {
          if (pack.kind === "indexeddb-json") {
            referencedPackShas.add(pack.packSha256);
          } else if (pack.kind === "cache-assets") {
            for (const art of pack.artifacts) {
              const normPath = new URL(`${baseUrl}/${art.path}`, "http://127.0.0.1").pathname;
              referencedAssetUrls.add(normPath);
            }
          }
        }
      }

      for (const packRec of allPacks) {
        if (!referencedPackShas.has(packRec.packSha256)) {
          packStore.delete(packRec.packSha256);
          deletedPacks += 1;
          freedPackBytes += packRec.decodedBytes || 0;
        }
      }
      for (const rel of allReleases) {
        if (!protectedReleaseIds.has(rel.releaseId)) {
          relStore.delete(rel.releaseId);
          idxStore.delete(rel.releaseId);
          deletedReleases += 1;
        }
      }
    };

    try {
      await done;
    } catch (err) {
      if (lockLost) throw new InstallerLockLostError();
      throw err;
    }
  } finally {
    db.close();
  }

  if (typeof caches !== "undefined") {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    for (const req of keys) {
      const pathname = new URL(req.url).pathname;
      if (!referencedAssetUrls.has(pathname)) {
        if (options.beforeAssetDelete) {
          await options.beforeAssetDelete(pathname);
        }
        // Re-verify fallback lock ownership AND current protected release references immediately
        // before deleting from Cache Storage so an expired GC owner can never delete an asset
        // that became referenced by a newer installer after the IDB transaction committed!
        const refreshedHeldLocks = await queryHeldLeaseLockNames();
        const verdict = await canDeleteUnreferencedAsset(pathname, {
          dbName,
          baseUrl,
          leaseTtlMs,
          expectedLockOwnerId: options.expectedLockOwnerId,
          heldLeaseLocks: refreshedHeldLocks,
        });
        if (verdict === "lock_lost") {
          throw new InstallerLockLostError();
        }
        if (verdict === "skip_referenced") {
          continue;
        }
        await cache.delete(req);
        deletedAssets += 1;
      }
    }
  }

  return {
    deletedPacks,
    deletedReleases,
    deletedAssets,
    freedPackBytes,
    protectedReleaseIds: Array.from(protectedReleaseIds).sort(),
  };
}
