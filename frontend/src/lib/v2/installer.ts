/**
 * Schema-V2 Resilient Offline Library Installer, Update Engine, and Cross-Tab Coordinator.
 *
 * Implements the complete 17-state lifecycle:
 * - not_installed, checking_manifest, resolving_release, checking_existing_packs,
 *   downloading_packs, verifying_integrity, preparing_indexes, verifying_assets,
 *   ready_to_activate, atomically_activated, ready_offline, paused, interrupted,
 *   insufficient_storage, verification_failed, incompatible_release, update_available.
 *
 * Guarantees:
 * - Never marks `ready_offline` until compatible app shell, required packs, prepared indexes,
 *   and required font assets in Cache Storage are ALL verified.
 * - Zero fixed 15-second installation timeout; tolerates slow/throttled connections and delayed SW claim.
 * - Reuses already-verified content-addressed packs across resumed installations and release updates.
 * - Preserves active release throughout staging/update failures and preserves user-owned `personal` data.
 * - Supports safe rollback to `previousReleaseId` (verifying rollback target completeness first).
 * - Uses Web Locks when available with safe BroadcastChannel + IDB strict-transaction fallback.
 */

import type {
  ChannelPointerV2,
  DetachedSignatureEnvelopeV2,
  ManifestV2,
  MushafLayoutPackV2,
  MutashabihatPackV2,
  QuranCorePackV2,
} from "../contracts.v2.generated";
import {
  acquireInstallerLock,
  buildPreparedReleaseIndexes,
  cacheAssetBytes,
  commitActiveRelease,
  DEFAULT_INSTALLER_LOCK_TTL_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_V2_ASSET_CACHE,
  DEFAULT_V2_DB_NAME,
  deleteCachedAsset,
  deletePack,
  gcUnreferencedPacks,
  getChannelTrustState,
  getMeta,
  getPersonal,
  getRelease,
  getStagingInstall,
  inspectCachedAsset,
  inspectStoredPack,
  InstallerLockLostError,
  loadVerifiedReleasePack,
  putPack,
  putPreparedIndexes,
  putRelease,
  reconcileActiveStorage,
  releaseInstallerLock,
  renewInstallerLock,
  setPersonal,
  setStagingInstall,
  verifyPersistedRelease,
  type ChannelTrustState,
} from "./db.ts";
import {
  decodeAndValidateJsonPack,
  deriveDetachedSignaturePath,
  IntegrityVerificationError,
  ManifestValidationError,
  resolveSafeContentUrl,
  sha256Hex,
  SignatureVerificationError,
  validateChannelPointer,
  validateManifestForClient,
  verifyDecodedArtifactBytes,
  type ClientMode,
  type ManifestArtifactV2,
  type ManifestPackV2,
} from "./integrity.ts";
import {
  verifyDetachedSignature,
  type Ed25519Engine,
  type TrustRootKey,
} from "./signing.ts";
import { getPinnedTrustRoots } from "./trustRoots.ts";

export type InstallLifecycleState =
  | "not_installed"
  | "checking_manifest"
  | "resolving_release"
  | "checking_existing_packs"
  | "downloading_packs"
  | "verifying_integrity"
  | "preparing_indexes"
  | "verifying_assets"
  | "ready_to_activate"
  | "atomically_activated"
  | "ready_offline"
  | "paused"
  | "interrupted"
  | "insufficient_storage"
  | "verification_failed"
  | "incompatible_release"
  | "update_available";

export interface PackTransferRecord {
  packId: string;
  artifactId: string;
  path: string;
  kind: ManifestPackV2["kind"];
  decodedBytes: number;
  status: "reused" | "downloaded" | "pending" | "failed";
  decodedSha256: string;
}

export interface StorageEstimateSnapshot {
  usageBytes: number;
  quotaBytes: number;
  availableBytes: number;
  persisted: boolean | null;
}

export interface RepairSummary {
  repairedPacks: string[];
  repairedFonts: string[];
  rebuiltIndexesOffline: boolean;
  repairedShell: boolean;
  rolledBackOfflineTo: string | null;
}

export interface InstallerSnapshot {
  state: InstallLifecycleState;
  readyOffline: boolean;
  messageArabic: string;
  activeReleaseId: string | null;
  previousReleaseId: string | null;
  stagingReleaseId: string | null;
  targetReleaseId: string | null;
  availableUpdateReleaseId: string | null;
  publicationMode: string | null;
  mutashabihatStatus: string | null;
  downloadedBytes: number;
  totalToDownloadBytes: number | null;
  reusedBytes: number;
  totalReleaseBytes: number;
  progressPercent: number | null;
  packsTotal: number;
  packsVerified: number;
  packsReused: number;
  packsDownloaded: number;
  packTransfers: PackTransferRecord[];
  shellVerified: boolean;
  shellUpdateWaiting: boolean;
  canRollbackOffline: boolean;
  storageEstimate: StorageEstimateSnapshot | null;
  lastRepairSummary: RepairSummary | null;
  lastError: string | null;
  timingsMs: {
    manifestMs?: number;
    downloadMs?: number;
    verifyMs?: number;
    indexMs?: number;
    activateMs?: number;
    totalMs?: number;
  };
  updatedAt: number;
}

export interface V2InstallerConfig {
  clientMode: ClientMode;
  contentBaseUrl: string;
  channelPath?: string;
  manifestPath?: string;
  dbName?: string;
  assetCacheName?: string;
  lockName?: string;
  broadcastChannelName?: string;
  requireServiceWorkerShell?: boolean;
  /** True only when `contentBaseUrl` serves signed core content bundled inside a native app package (no network needed). */
  bundledLocalContent?: boolean;
  serviceWorkerUrl?: string;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  leaseTtlMs?: number;
  installerLockTtlMs?: number;
  quotaHeadroomBytes?: number;
  quotaHeadroomRatio?: number;
  /** Pinned Ed25519 trust roots; defaults to compile-time pinned keys for `clientMode`. */
  trustRoots?: readonly TrustRootKey[];
  /** Optional Ed25519 engine selector ("auto" | "webcrypto" | "noble") for compatibility testing. */
  cryptoEngine?: Ed25519Engine;
  fetchImpl?: typeof fetch;
  checkShellReady?: () => Promise<boolean>;
  repairShell?: (signal: AbortSignal) => Promise<boolean>;
}

const DEFAULT_FETCH_OPTS: RequestInit = {
  cache: "no-store",
  credentials: "omit",
  redirect: "error",
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithBoundedRetry(
  fetcher: typeof fetch,
  url: string,
  signal: AbortSignal,
  maxRetries: number,
  retryBaseDelayMs: number,
): Promise<Response> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= maxRetries) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      const response = await fetcher(url, { ...DEFAULT_FETCH_OPTS, signal });
      if (!response.ok) {
        const err = new Error(`HTTP ${response.status} for ${url}`);
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          throw err;
        }
        throw err;
      }
      return response;
    } catch (err) {
      if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        throw err;
      }
      lastError = err;
      if (attempt >= maxRetries) break;
      await sleep(retryBaseDelayMs * Math.pow(2, attempt), signal);
      attempt += 1;
    }
  }
  throw lastError;
}

async function readStreamBounded(
  response: Response,
  expectedBytes: number,
  signal: AbortSignal,
  onChunkBytes: (delta: number) => void,
): Promise<Uint8Array> {
  if (!response.body) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > expectedBytes) {
      throw new IntegrityVerificationError(
        "LENGTH_MISMATCH",
        `Received ${ab.byteLength} bytes exceeding expected ${expectedBytes} bytes.`,
      );
    }
    const u8 = new Uint8Array(ab);
    onChunkBytes(u8.byteLength);
    return u8;
  }
  const reader = response.body.getReader();
  const out = new Uint8Array(expectedBytes);
  let offset = 0;
  try {
    while (true) {
      if (signal.aborted) {
        await reader.cancel().catch(() => {});
        throw new DOMException("Aborted", "AbortError");
      }
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > expectedBytes) {
        await reader.cancel().catch(() => {});
        throw new IntegrityVerificationError(
          "LENGTH_MISMATCH",
          `Artifact exceeded declared byte length (${expectedBytes} B).`,
        );
      }
      out.set(value, offset);
      offset += value.byteLength;
      onChunkBytes(value.byteLength);
    }
  } finally {
    reader.releaseLock();
  }
  return offset === expectedBytes ? out : out.subarray(0, offset);
}

export class V2OfflineInstaller {
  private readonly cfg: Required<
    Pick<
      V2InstallerConfig,
      | "clientMode"
      | "contentBaseUrl"
      | "dbName"
      | "assetCacheName"
      | "lockName"
      | "broadcastChannelName"
      | "requireServiceWorkerShell"
      | "bundledLocalContent"
      | "serviceWorkerUrl"
      | "maxRetries"
      | "retryBaseDelayMs"
      | "leaseTtlMs"
      | "installerLockTtlMs"
      | "quotaHeadroomBytes"
      | "quotaHeadroomRatio"
    >
  > &
    Pick<
      V2InstallerConfig,
      "channelPath" | "manifestPath" | "fetchImpl" | "checkShellReady" | "repairShell" | "cryptoEngine"
    > & {
      trustRoots: readonly TrustRootKey[];
    };

  private readonly ownerId = `inst-${Math.random().toString(36).slice(2, 10)}`;
  private activeFallbackLockOwnerId: string | undefined = undefined;
  private snapshot: InstallerSnapshot;
  private listeners = new Set<(snap: InstallerSnapshot) => void>();
  private activeTask: AbortController | null = null;
  private activeTaskPromise: Promise<InstallerSnapshot> | null = null;
  private pendingRerun = false;
  private bc: BroadcastChannel | null = null;

  constructor(config: V2InstallerConfig) {
    this.cfg = {
      clientMode: config.clientMode,
      contentBaseUrl: config.contentBaseUrl.replace(/\/+$/, ""),
      channelPath: config.channelPath ?? "channels/private-dev.json",
      manifestPath: config.manifestPath,
      dbName: config.dbName ?? DEFAULT_V2_DB_NAME,
      assetCacheName: config.assetCacheName ?? DEFAULT_V2_ASSET_CACHE,
      lockName: config.lockName ?? "fathaker-v2-content-install",
      broadcastChannelName: config.broadcastChannelName ?? "fathaker-v2-library",
      requireServiceWorkerShell: config.requireServiceWorkerShell ?? true,
      bundledLocalContent: config.bundledLocalContent ?? false,
      serviceWorkerUrl: config.serviceWorkerUrl ?? "/sw-v2.js",
      maxRetries: config.maxRetries ?? 2,
      retryBaseDelayMs: config.retryBaseDelayMs ?? 300,
      leaseTtlMs: config.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS,
      installerLockTtlMs: config.installerLockTtlMs ?? DEFAULT_INSTALLER_LOCK_TTL_MS,
      quotaHeadroomBytes: config.quotaHeadroomBytes ?? 1024 * 1024,
      quotaHeadroomRatio: config.quotaHeadroomRatio ?? 1.15,
      trustRoots: config.trustRoots ?? getPinnedTrustRoots(config.clientMode),
      cryptoEngine: config.cryptoEngine,
      fetchImpl: config.fetchImpl,
      checkShellReady: config.checkShellReady,
      repairShell: config.repairShell,
    };

    this.snapshot = {
      state: "not_installed",
      readyOffline: false,
      messageArabic: "جارٍ فحص مكتبة المصحف دون اتصال",
      activeReleaseId: null,
      previousReleaseId: null,
      stagingReleaseId: null,
      targetReleaseId: null,
      availableUpdateReleaseId: null,
      publicationMode: null,
      mutashabihatStatus: null,
      downloadedBytes: 0,
      totalToDownloadBytes: null,
      reusedBytes: 0,
      totalReleaseBytes: 0,
      progressPercent: null,
      packsTotal: 0,
      packsVerified: 0,
      packsReused: 0,
      packsDownloaded: 0,
      packTransfers: [],
      shellVerified: false,
      shellUpdateWaiting: false,
      canRollbackOffline: false,
      storageEstimate: null,
      lastRepairSummary: null,
      lastError: null,
      timingsMs: {},
      updatedAt: Date.now(),
    };
  }

  getSnapshot(): InstallerSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: InstallerSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<InstallerSnapshot>): void {
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      updatedAt: Date.now(),
    };
    for (const fn of this.listeners) {
      fn(this.snapshot);
    }
  }

  private getFetcher(): typeof fetch {
    return this.cfg.fetchImpl ?? fetch;
  }

  observeTabs(): () => void {
    if (typeof BroadcastChannel === "undefined") return () => {};
    this.bc = new BroadcastChannel(this.cfg.broadcastChannelName);
    this.bc.onmessage = async ({ data }) => {
      if (data?.kind === "pause") {
        this.activeTask?.abort();
        await this.reconcile();
        this.emit({ state: "paused", messageArabic: "تم إيقاف تنزيل المكتبة مؤقتًا" });
      } else if (data?.kind === "resume") {
        if (!this.activeTask) void this.installOrUpdate();
      } else if (data?.kind === "activated" || data?.kind === "rolled_back") {
        await this.reconcile();
      }
    };
    return () => {
      this.bc?.close();
      this.bc = null;
    };
  }

  private async queryServiceWorker(op: "check" | "verify" | "repair"): Promise<boolean> {
    if ((op === "check" || op === "verify") && this.cfg.checkShellReady) return this.cfg.checkShellReady();
    if (op === "repair" && this.cfg.repairShell) return this.cfg.repairShell(new AbortController().signal);
    if (!this.cfg.requireServiceWorkerShell) return true;
    if (typeof navigator === "undefined" || !navigator.serviceWorker) return false;
    const worker = navigator.serviceWorker.controller;
    if (!worker) return false;
    return new Promise<boolean>((resolve) => {
      const channel = new MessageChannel();
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(ok);
      };
      // Generous 60s wait for slow devices — never a brittle 15s install failure!
      const timer = setTimeout(() => finish(false), 60000);
      channel.port1.onmessage = (e) => finish(e.data === true);
      worker.postMessage(op, [channel.port2]);
    });
  }

  private async readStorageEstimate(): Promise<StorageEstimateSnapshot | null> {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
    try {
      const est = await navigator.storage.estimate();
      const usageBytes = est.usage ?? 0;
      const quotaBytes = est.quota ?? 0;
      let persisted: boolean | null = null;
      if (typeof navigator.storage.persisted === "function") {
        persisted = await navigator.storage.persisted().catch(() => null);
      }
      return {
        usageBytes,
        quotaBytes,
        availableBytes: Math.max(0, quotaBytes - usageBytes),
        persisted,
      };
    } catch {
      return null;
    }
  }

  private async runWithInstallerLock<T>(
    signal: AbortSignal,
    useWebLocks: boolean,
    fn: () => Promise<T>,
  ): Promise<T> {
    const canWebLock =
      useWebLocks &&
      typeof navigator !== "undefined" &&
      typeof navigator.locks?.request === "function";
    if (canWebLock) {
      return navigator.locks.request(this.cfg.lockName, { signal }, fn);
    }

    // Fallback cross-tab coordination using atomic IndexedDB lease lock
    const waitDeadline = Date.now() + Math.max(this.cfg.installerLockTtlMs * 2, 15_000);
    let acquired = false;
    while (!acquired) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      acquired = await acquireInstallerLock(this.ownerId, {
        dbName: this.cfg.dbName,
        ttlMs: this.cfg.installerLockTtlMs,
      });
      if (!acquired) {
        if (Date.now() > waitDeadline) {
          throw new Error("تعذر تنسيق التثبيت مع التبويب الآخر.");
        }
        await sleep(150, signal);
      }
    }

    const renewMs = Math.max(1000, Math.floor(this.cfg.installerLockTtlMs / 3));
    let ownershipLost = false;
    const timer = setInterval(() => {
      void renewInstallerLock(this.ownerId, {
        dbName: this.cfg.dbName,
        ttlMs: this.cfg.installerLockTtlMs,
      })
        .then((ok) => {
          if (!ok) ownershipLost = true;
        })
        .catch(() => {});
    }, renewMs);
    this.activeFallbackLockOwnerId = this.ownerId;
    try {
      const result = await fn();
      if (ownershipLost) {
        throw new InstallerLockLostError();
      }
      return result;
    } finally {
      clearInterval(timer);
      this.activeFallbackLockOwnerId = undefined;
      await releaseInstallerLock(this.ownerId, this.cfg.dbName).catch(() => {});
    }
  }

  private async ensureServiceWorkerShell(signal: AbortSignal): Promise<boolean> {
    if (this.cfg.repairShell) {
      return this.cfg.repairShell(signal);
    }
    if (!this.cfg.requireServiceWorkerShell) return true;
    if (typeof navigator === "undefined" || !navigator.serviceWorker) return false;
    const reg = await navigator.serviceWorker.register(this.cfg.serviceWorkerUrl, {
      updateViaCache: "none",
    });
    const observeWaiting = () => {
      if (reg.waiting && navigator.serviceWorker.controller) {
        this.emit({ shellUpdateWaiting: true });
      }
    };
    observeWaiting();
    reg.onupdatefound = () => {
      reg.installing?.addEventListener("statechange", observeWaiting);
    };
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve, reject) => {
        const events = new AbortController();
        const opts = { signal: events.signal };
        const finish = (err?: Error) => {
          events.abort();
          if (err) reject(err);
          else resolve();
        };
        const watch = () => {
          if (signal.aborted) return finish(new DOMException("Aborted", "AbortError"));
          if (navigator.serviceWorker.controller) return finish();
          const worker = reg.active ?? reg.waiting ?? reg.installing;
          if (!worker || worker.state === "redundant") {
            return finish(new Error("تعذر تثبيت ملفات التطبيق للاستخدام دون اتصال."));
          }
          if (worker.state === "activated") worker.postMessage("claim");
          worker.addEventListener("statechange", watch, opts);
        };
        signal.addEventListener("abort", watch, opts);
        navigator.serviceWorker.addEventListener("controllerchange", watch, opts);
        watch();
      });
    }
    if (await this.queryServiceWorker("check")) return true;
    return this.queryServiceWorker("repair");
  }

  private async tryRebuildIndexesOffline(releaseId: string, manifest: ManifestV2): Promise<boolean> {
    try {
      const [core, layout, mut] = await Promise.all([
        loadVerifiedReleasePack<QuranCorePackV2>(manifest, "quran-core", { dbName: this.cfg.dbName }),
        loadVerifiedReleasePack<MushafLayoutPackV2>(manifest, "mushaf-layout-1421h", { dbName: this.cfg.dbName }),
        loadVerifiedReleasePack<MutashabihatPackV2>(manifest, "mutashabihat", { dbName: this.cfg.dbName }),
      ]);
      const prepared = buildPreparedReleaseIndexes(releaseId, core, layout, mut);
      await putPreparedIndexes(prepared, this.cfg.dbName);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Reconcile actual persisted IndexedDB + Cache Storage + Service Worker shell state.
   * Automatically rebuilds missing derived indexes offline if all source packs are intact.
   */
  async reconcile(options: { deepVerify?: boolean } = {}): Promise<InstallerSnapshot> {
    let rec = await reconcileActiveStorage({
      dbName: this.cfg.dbName,
      assetCacheName: this.cfg.assetCacheName,
      contentBaseUrl: this.cfg.contentBaseUrl,
      checkAssetCache: typeof caches !== "undefined",
      deepVerify: options.deepVerify ?? false,
      verifyQuranPacks: true,
      clientMode: this.cfg.clientMode,
      trustRoots: this.cfg.trustRoots,
    });

    // Zero-network self-healing: if packs + fonts are 100% intact and only derived indexes were lost, rebuild locally!
    let rebuiltIndexesOffline = false;
    if (
      rec.activeReleaseId &&
      rec.manifestSignatureValid &&
      rec.manifest &&
      rec.missingIndexes &&
      rec.missingPackIds.length === 0 &&
      rec.corruptedPackIds.length === 0 &&
      rec.missingFontAssetIds.length === 0 &&
      rec.corruptedFontAssetIds.length === 0
    ) {
      rebuiltIndexesOffline = await this.tryRebuildIndexesOffline(rec.activeReleaseId, rec.manifest).catch(
        () => false,
      );
      if (rebuiltIndexesOffline) {
        rec = await reconcileActiveStorage({
          dbName: this.cfg.dbName,
          assetCacheName: this.cfg.assetCacheName,
          contentBaseUrl: this.cfg.contentBaseUrl,
          checkAssetCache: typeof caches !== "undefined",
          deepVerify: options.deepVerify ?? false,
          verifyQuranPacks: true,
          clientMode: this.cfg.clientMode,
          trustRoots: this.cfg.trustRoots,
        });
      }
    }

    const shellOk = this.cfg.requireServiceWorkerShell
      ? await this.queryServiceWorker(options.deepVerify ? "verify" : "check")
      : true;
    const isPaused = Boolean(await getPersonal<boolean>("paused", this.cfg.dbName));
    const storageEstimate = await this.readStorageEstimate();

    let canRollbackOffline = false;
    if (rec.previousReleaseId && rec.previousReleaseId !== rec.activeReleaseId) {
      const prevCheck = await verifyPersistedRelease(rec.previousReleaseId, {
        dbName: this.cfg.dbName,
        assetCacheName: this.cfg.assetCacheName,
        contentBaseUrl: this.cfg.contentBaseUrl,
        checkAssetCache: typeof caches !== "undefined",
        verifyQuranPacks: true,
        clientMode: this.cfg.clientMode,
        trustRoots: this.cfg.trustRoots,
      });
      canRollbackOffline = prevCheck.isComplete;
    }

    const readyOffline = rec.isComplete && shellOk && !!rec.activeReleaseId;
    const totalReleaseBytes = rec.manifest
      ? rec.manifest.packs.reduce((acc, p) => acc + p.totalDecodedBytes, 0)
      : 0;

    let state: InstallLifecycleState;
    let msg: string;
    if (readyOffline) {
      state = "ready_offline";
      msg = "المصحف والمكتبة جاهزان بالكامل دون اتصال";
    } else if (isPaused) {
      state = "paused";
      msg = "تم إيقاف تنزيل المكتبة مؤقتًا";
    } else if (rec.activeReleaseId) {
      state =
        rec.corruptedPackIds.length > 0 || rec.corruptedFontAssetIds.length > 0
          ? "verification_failed"
          : "interrupted";
      msg =
        rec.corruptedPackIds.length > 0 || rec.corruptedFontAssetIds.length > 0
          ? "تم رصد تلف في بعض ملفات المكتبة وتحتاج إلى إصلاح"
          : "بعض ملفات المكتبة مفقودة وتحتاج إلى استعادة";
    } else if (rec.stagingReleaseId) {
      state = "interrupted";
      msg = "انقطع التثبيت السابق · سيتم استئنافه مع إعادة استخدام الحزم المكتملة";
    } else {
      state = "not_installed";
      msg = "المكتبة غير مثبّتة بعد للاستخدام دون اتصال";
    }

    this.emit({
      state,
      readyOffline,
      messageArabic: msg,
      activeReleaseId: rec.activeReleaseId,
      previousReleaseId: rec.previousReleaseId,
      stagingReleaseId: rec.stagingReleaseId,
      publicationMode: rec.manifest?.publicationMode ?? null,
      mutashabihatStatus: rec.manifest?.mutashabihatStatus ?? null,
      totalReleaseBytes,
      packsTotal: rec.manifest?.packs.length ?? 0,
      packsVerified: readyOffline ? (rec.manifest?.packs.length ?? 0) : 0,
      progressPercent: readyOffline ? 100 : null,
      shellVerified: shellOk,
      canRollbackOffline,
      storageEstimate,
      ...(rebuiltIndexesOffline
        ? {
            lastRepairSummary: {
              repairedPacks: [],
              repairedFonts: [],
              rebuiltIndexesOffline: true,
              repairedShell: false,
              rolledBackOfflineTo: null,
            },
          }
        : {}),
    });
    return this.snapshot;
  }

  async pause(): Promise<void> {
    this.activeTask?.abort();
    await setPersonal("paused", true, this.cfg.dbName);
    this.bc?.postMessage({ kind: "pause" });
    this.emit({ state: "paused", messageArabic: "تم إيقاف تنزيل المكتبة مؤقتًا" });
  }

  async resume(): Promise<InstallerSnapshot> {
    await setPersonal("paused", false, this.cfg.dbName);
    this.bc?.postMessage({ kind: "resume" });
    if (this.activeTask) {
      this.pendingRerun = true;
      return this.snapshot;
    }
    return this.installOrUpdate();
  }

  private async fetchDetachedSignatureEnvelope(
    fetcher: typeof fetch,
    sigRelPath: string,
    signal: AbortSignal,
  ): Promise<DetachedSignatureEnvelopeV2> {
    const sigUrl = resolveSafeContentUrl(this.cfg.contentBaseUrl, sigRelPath);
    let sigRes: Response;
    try {
      sigRes = await fetchWithBoundedRetry(
        fetcher,
        sigUrl,
        signal,
        this.cfg.maxRetries,
        this.cfg.retryBaseDelayMs,
      );
    } catch (err) {
      throw new SignatureVerificationError(
        "MISSING_SIGNATURE",
        `Required detached Ed25519 signature '${sigRelPath}' unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      const sigText = new TextDecoder("utf-8", { fatal: true }).decode(
        new Uint8Array(await sigRes.arrayBuffer()),
      );
      return JSON.parse(sigText) as DetachedSignatureEnvelopeV2;
    } catch {
      throw new SignatureVerificationError(
        "MALFORMED_ENVELOPE",
        `Detached signature file '${sigRelPath}' is not valid UTF-8 JSON.`,
      );
    }
  }

  private async fetchAndValidateManifest(
    signal: AbortSignal,
    overrideManifestPath?: string,
    overrideChannelPath?: string,
    options: { allowRepairActiveReleaseId?: string | null } = {},
  ): Promise<{
    manifest: ManifestV2;
    manifestSha256: string;
    manifestSignature: DetachedSignatureEnvelopeV2;
    verifiedKeyIds: string[];
    channel: ChannelPointerV2 | null;
    channelTrustUpdate?: ChannelTrustState;
  }> {
    const fetcher = this.getFetcher();
    // A per-call channel override wins over a configured direct manifest.
    let manifestRelPath =
      overrideManifestPath ?? (overrideChannelPath ? undefined : this.cfg.manifestPath);
    let manifestSigRelPath: string | null = null;
    let expectedManifestSha: string | null = null;
    let expectedReleaseId: string | undefined = undefined;
    let verifiedChannel: ChannelPointerV2 | null = null;
    let priorTrustState: ChannelTrustState | null = null;

    if (!manifestRelPath) {
      const chPath = overrideChannelPath ?? this.cfg.channelPath ?? "channels/public.json";
      const chSigPath = deriveDetachedSignaturePath(chPath);
      const expectedChName = chPath.replace(/^channels\//, "").replace(/\.json$/, "");

      const chUrl = resolveSafeContentUrl(this.cfg.contentBaseUrl, chPath);
      const [chRes, chSigEnvelope] = await Promise.all([
        fetchWithBoundedRetry(fetcher, chUrl, signal, this.cfg.maxRetries, this.cfg.retryBaseDelayMs),
        this.fetchDetachedSignatureEnvelope(fetcher, chSigPath, signal),
      ]);
      const chRawBytes = new Uint8Array(await chRes.arrayBuffer());

      // Parse only to read channelSequence for key-retirement window checks; NEVER trust before verifying!
      let chParsed: unknown;
      try {
        chParsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(chRawBytes));
      } catch {
        throw new ManifestValidationError("INVALID_SCHEMA", "Channel pointer is not valid UTF-8 JSON.");
      }
      const declaredSeq =
        chParsed && typeof chParsed === "object" && typeof (chParsed as { channelSequence?: unknown }).channelSequence === "number"
          ? ((chParsed as { channelSequence: number }).channelSequence)
          : undefined;

      // 1. Cryptographically authenticate detached Ed25519 signature of channel BEFORE trusting metadata!
      await verifyDetachedSignature(chRawBytes, chSigEnvelope, {
        expectedTrustDomain: this.cfg.clientMode,
        expectedArtifactType: "channel",
        expectedSubject: chPath,
        trustRoots: this.cfg.trustRoots,
        channelSequence: declaredSeq,
        engine: this.cfg.cryptoEngine,
      });

      // 2. Validate strict channel schema, trust-domain binding, and manifest path binding
      const channel = validateChannelPointer(chParsed, {
        clientMode: this.cfg.clientMode,
        expectedChannel: expectedChName,
      });

      // 3. Enforce monotonic anti-replay & authorized rollback policy against stored ChannelTrustState!
      priorTrustState = await getChannelTrustState(channel.channel, this.cfg.dbName);
      if (priorTrustState) {
        if (priorTrustState.trustDomain !== this.cfg.clientMode) {
          throw new ManifestValidationError(
            "TRUST_DOMAIN_MISMATCH",
            `Stored trust state domain '${priorTrustState.trustDomain}' mismatches clientMode '${this.cfg.clientMode}'.`,
          );
        }
        if (channel.channelSequence < priorTrustState.highWaterChannelSequence) {
          throw new ManifestValidationError(
            "REPLAY_DETECTED",
            `Rejected replayed channel '${channel.channel}': sequence ${channel.channelSequence} < trusted high-water mark ${priorTrustState.highWaterChannelSequence}.`,
          );
        }
        if (
          channel.channelSequence === priorTrustState.highWaterChannelSequence &&
          (channel.activeReleaseId !== priorTrustState.highWaterReleaseId ||
            channel.manifestSha256 !== priorTrustState.highWaterManifestSha256)
        ) {
          throw new ManifestValidationError(
            "MANIFEST_SUBSTITUTION",
            `Rejected substituted channel metadata at sequence ${channel.channelSequence}: release/manifest digest changed without advancing sequence.`,
          );
        }
      }

      verifiedChannel = channel;
      manifestRelPath = channel.manifestPath;
      manifestSigRelPath = channel.manifestSignaturePath;
      expectedManifestSha = channel.manifestSha256;
      expectedReleaseId = channel.activeReleaseId;
    } else {
      manifestSigRelPath = deriveDetachedSignaturePath(manifestRelPath);
      const mMatch = /^releases\/([a-zA-Z0-9._-]+)\/manifest\.json$/.exec(manifestRelPath);
      if (mMatch) expectedReleaseId = mMatch[1];
    }

    // 4. Fetch manifest + its detached Ed25519 signature envelope
    const manifestUrl = resolveSafeContentUrl(this.cfg.contentBaseUrl, manifestRelPath);
    const [mRes, manifestSigEnvelope] = await Promise.all([
      fetchWithBoundedRetry(fetcher, manifestUrl, signal, this.cfg.maxRetries, this.cfg.retryBaseDelayMs),
      this.fetchDetachedSignatureEnvelope(fetcher, manifestSigRelPath, signal),
    ]);
    const rawBytes = new Uint8Array(await mRes.arrayBuffer());
    const actualSha = await sha256Hex(rawBytes);
    if (expectedManifestSha && actualSha !== expectedManifestSha) {
      throw new IntegrityVerificationError(
        "HASH_MISMATCH",
        `Manifest SHA-256 mismatch against signed channel pointer: expected ${expectedManifestSha}, got ${actualSha}.`,
      );
    }

    // 5. Cryptographically authenticate detached Ed25519 signature of manifest BEFORE trusting metadata!
    const sigVerification = await verifyDetachedSignature(rawBytes, manifestSigEnvelope, {
      expectedTrustDomain: this.cfg.clientMode,
      expectedArtifactType: "manifest",
      expectedSubject: manifestRelPath,
      trustRoots: this.cfg.trustRoots,
      channelSequence: verifiedChannel?.channelSequence,
      // Repairing the active release re-fetches a manifest that was already accepted.
      requireSequenceForKeyWindow:
        !verifiedChannel &&
        !(expectedReleaseId && options.allowRepairActiveReleaseId === expectedReleaseId),
      engine: this.cfg.cryptoEngine,
    });

    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
    } catch {
      throw new ManifestValidationError("INVALID_SCHEMA", "Release manifest is not valid UTF-8 JSON.");
    }
    const manifest = await validateManifestForClient(parsed, {
      clientMode: this.cfg.clientMode,
      expectedReleaseId,
    });

    // 6. Enforce manifest-level releaseSequence anti-downgrade & authorized emergency rollback check!
    const effectiveChName =
      verifiedChannel?.channel ??
      (this.cfg.channelPath ?? "channels/public.json").replace(/^channels\//, "").replace(/\.json$/, "");
    if (!priorTrustState) {
      priorTrustState = await getChannelTrustState(effectiveChName, this.cfg.dbName);
    }

    // Also reject substituting a different manifest under an already-installed VALID signed releaseId!
    // (If the stored release record itself was locally tampered/corrupted, online repair is allowed to overwrite it
    // with the freshly Ed25519-authenticated manifest from the server.)
    const existingRel = await getRelease(manifest.releaseId, this.cfg.dbName);
    if (existingRel && existingRel.manifestSha256 && existingRel.manifestSha256 !== actualSha) {
      let existingWasValidlySigned = false;
      if (existingRel.manifestSignature) {
        try {
          const existingBytes = new TextEncoder().encode(
            JSON.stringify(existingRel.manifest),
          );
          void existingBytes;
          const existingCheck = await verifyPersistedRelease(manifest.releaseId, {
            dbName: this.cfg.dbName,
            checkAssetCache: false,
            deepVerify: false,
            verifyQuranPacks: false,
            clientMode: this.cfg.clientMode,
            trustRoots: this.cfg.trustRoots,
          });
          existingWasValidlySigned = existingCheck.manifestSignatureValid;
        } catch {
          existingWasValidlySigned = false;
        }
      }
      if (existingWasValidlySigned) {
        throw new ManifestValidationError(
          "MANIFEST_SUBSTITUTION",
          `Refusing to substitute a different manifest under existing signed releaseId '${manifest.releaseId}'.`,
        );
      }
    }

    let channelTrustUpdate: ChannelTrustState | undefined = undefined;
    if (verifiedChannel) {
      if (priorTrustState && manifest.releaseSequence < priorTrustState.highWaterReleaseSequence) {
        const rbAuth = verifiedChannel.rollbackAuthorization;
        const isAuthorizedRollback =
          verifiedChannel.channelSequence > priorTrustState.highWaterChannelSequence &&
          rbAuth?.authorized === true &&
          rbAuth.toReleaseId === manifest.releaseId;
        if (!isAuthorizedRollback) {
          throw new ManifestValidationError(
            "UNAUTHORIZED_DOWNGRADE",
            `Rejected unauthorized downgrade to release '${manifest.releaseId}' (releaseSequence=${manifest.releaseSequence} < high-water ${priorTrustState.highWaterReleaseSequence}) without publisher rollbackAuthorization at a strictly higher channelSequence.`,
          );
        }
      }
      const nextHighWaterChSeq = Math.max(
        priorTrustState?.highWaterChannelSequence ?? 0,
        verifiedChannel.channelSequence,
      );
      const nextHighWaterRelSeq = verifiedChannel.rollbackAuthorization?.authorized
        ? Math.max(priorTrustState?.highWaterReleaseSequence ?? 0, manifest.releaseSequence)
        : Math.max(priorTrustState?.highWaterReleaseSequence ?? 0, manifest.releaseSequence);
      channelTrustUpdate = {
        channel: verifiedChannel.channel,
        trustDomain: this.cfg.clientMode,
        highWaterChannelSequence: nextHighWaterChSeq,
        highWaterReleaseSequence: nextHighWaterRelSeq,
        highWaterReleaseId: verifiedChannel.activeReleaseId,
        highWaterManifestSha256: actualSha,
        lastAuthorizedRollbackIncidentId:
          verifiedChannel.rollbackAuthorization?.incidentId ??
          priorTrustState?.lastAuthorizedRollbackIncidentId ??
          null,
        updatedAt: Date.now(),
      };
    } else if (priorTrustState && manifest.releaseSequence < priorTrustState.highWaterReleaseSequence) {
      // Direct manifestPath fetch (e.g. surgical repair of an explicitly active release after local rollback)
      if (options.allowRepairActiveReleaseId !== manifest.releaseId) {
        throw new ManifestValidationError(
          "UNAUTHORIZED_DOWNGRADE",
          `Rejected direct downgrade to release '${manifest.releaseId}' (releaseSequence=${manifest.releaseSequence} < high-water ${priorTrustState.highWaterReleaseSequence}).`,
        );
      }
    }

    return {
      manifest,
      manifestSha256: actualSha,
      manifestSignature: manifestSigEnvelope,
      verifiedKeyIds: sigVerification.verifiedKeyIds,
      channel: verifiedChannel,
      channelTrustUpdate,
    };
  }

  async checkForUpdate(options: { manifestPath?: string; channelPath?: string } = {}): Promise<{
    hasUpdate: boolean;
    targetReleaseId: string;
    reusedPackCount: number;
    missingPackCount: number;
    missingBytes: number;
    reusedBytes: number;
  }> {
    const ac = new AbortController();
    this.emit({ state: "checking_manifest", messageArabic: "جارٍ التحقق من توفر إصدار جديد للمكتبة..." });
    const { manifest } = await this.fetchAndValidateManifest(ac.signal, options.manifestPath, options.channelPath);
    const activeId = await getMeta<string>("activeReleaseId", this.cfg.dbName);
    let reusedCount = 0;
    let missingCount = 0;
    let reusedBytes = 0;
    let missingBytes = 0;
    for (const pack of manifest.packs) {
      if (!pack.required) continue;
      const present = await this.isPackPersisted(pack);
      if (present) {
        reusedCount += 1;
        reusedBytes += pack.totalDecodedBytes;
      } else {
        missingCount += 1;
        missingBytes += pack.totalDecodedBytes;
      }
    }
    const hasUpdate = activeId !== manifest.releaseId;
    if (hasUpdate) {
      this.emit({
        state: "update_available",
        availableUpdateReleaseId: manifest.releaseId,
        messageArabic: `يتوفر تحديث جديد للمكتبة (${manifest.releaseId})`,
      });
    }
    return {
      hasUpdate,
      targetReleaseId: manifest.releaseId,
      reusedPackCount: reusedCount,
      missingPackCount: missingCount,
      missingBytes,
      reusedBytes,
    };
  }

  private async isPackPersisted(pack: ManifestPackV2, deepVerify = false): Promise<boolean> {
    if (pack.kind === "indexeddb-json") {
      const art = pack.artifacts[0];
      const status = await inspectStoredPack(
        pack.packSha256,
        {
          packId: pack.id,
          decodedSha256: art.decodedSha256,
          decodedBytes: art.decodedBytes,
        },
        { dbName: this.cfg.dbName, deepVerify },
      );
      if (status === "corrupted") {
        await deletePack(pack.packSha256, this.cfg.dbName).catch(() => {});
        return false;
      }
      return status === "ok";
    }
    if (typeof caches === "undefined") return false;
    for (const art of pack.artifacts) {
      const url = resolveSafeContentUrl(this.cfg.contentBaseUrl, art.path);
      const status = await inspectCachedAsset(
        this.cfg.assetCacheName,
        url,
        art.decodedBytes,
        art.decodedSha256,
      );
      if (status === "corrupted") {
        await deleteCachedAsset(this.cfg.assetCacheName, url).catch(() => {});
        return false;
      }
      if (status !== "ok") return false;
    }
    return true;
  }

  /**
   * Ensure sufficient storage quota before downloading `missingBytes`, reclaiming unreferenced
   * packs via reference-aware GC before reporting `insufficient_storage`.
   */
  private async ensureStorageQuotaForDownload(
    missingBytes: number,
    hasActiveRelease: boolean,
  ): Promise<void> {
    if (missingBytes <= 0 || typeof navigator === "undefined" || !navigator.storage?.estimate) {
      return;
    }
    const checkEst = async () => {
      const est = await navigator.storage.estimate();
      if (est.quota === undefined || est.usage === undefined) return { ok: true, available: Infinity };
      const available = Math.max(0, est.quota - est.usage);
      const comfortable = Math.ceil(missingBytes * this.cfg.quotaHeadroomRatio) + this.cfg.quotaHeadroomBytes;
      return { ok: available >= missingBytes, comfortableOk: available >= comfortable, available };
    };

    let status = await checkEst();
    if (status.comfortableOk) return;

    // Step 1: Reclaim unreferenced / expired releases (NEVER touches active, previous, live leases, or personal!)
    await gcUnreferencedPacks({
      dbName: this.cfg.dbName,
      assetCacheName: this.cfg.assetCacheName,
      contentBaseUrl: this.cfg.contentBaseUrl,
      leaseTtlMs: this.cfg.leaseTtlMs,
      includePreviousRelease: false,
      expectedLockOwnerId: this.activeFallbackLockOwnerId,
    }).catch((err) => {
      if (err instanceof InstallerLockLostError) throw err;
    });

    status = await checkEst();
    if (status.ok) return;

    // Step 2: Under real quota shortage during an update, reclaim unleased previousReleaseId if present
    if (hasActiveRelease) {
      await gcUnreferencedPacks({
        dbName: this.cfg.dbName,
        assetCacheName: this.cfg.assetCacheName,
        contentBaseUrl: this.cfg.contentBaseUrl,
        leaseTtlMs: this.cfg.leaseTtlMs,
        includePreviousRelease: true,
        expectedLockOwnerId: this.activeFallbackLockOwnerId,
      }).catch((err) => {
        if (err instanceof InstallerLockLostError) throw err;
      });
      status = await checkEst();
      if (status.ok) return;
    }

    throw new DOMException(
      `Insufficient storage quota for offline Quran library (need ${missingBytes} B, available ${status.available} B).`,
      "QuotaExceededError",
    );
  }

  /**
   * Run resilient automatic installation or atomic release update.
   */
  async installOrUpdate(
    options: {
      manifestPath?: string;
      channelPath?: string;
      bypassSaveDataCheck?: boolean;
      useWebLocks?: boolean;
      deepVerify?: boolean;
    } = {},
  ): Promise<InstallerSnapshot> {
    if (this.activeTaskPromise) {
      const hasExplicitTarget = Boolean(
        options.manifestPath || options.channelPath || options.deepVerify,
      );
      if (!hasExplicitTarget) {
        return this.activeTaskPromise;
      }
      await this.activeTaskPromise.catch(() => {});
    }
    const taskPromise = this.runInstallOrUpdate(options);
    this.activeTaskPromise = taskPromise;
    try {
      return await taskPromise;
    } finally {
      if (this.activeTaskPromise === taskPromise) {
        this.activeTaskPromise = null;
      }
    }
  }

  private async runInstallOrUpdate(
    options: {
      manifestPath?: string;
      channelPath?: string;
      bypassSaveDataCheck?: boolean;
      useWebLocks?: boolean;
      deepVerify?: boolean;
    } = {},
  ): Promise<InstallerSnapshot> {
    const controller = (this.activeTask = new AbortController());
    const tTotal0 = performance.now();
    const timings: InstallerSnapshot["timingsMs"] = {};

    const run = async (): Promise<void> => {
      const pausedPref = Boolean(await getPersonal<boolean>("paused", this.cfg.dbName));
      if (pausedPref) {
        this.emit({ state: "paused", messageArabic: "تم إيقاف تنزيل المكتبة مؤقتًا" });
        return;
      }

      const connection =
        typeof navigator !== "undefined"
          ? (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
          : undefined;
      if (
        !this.cfg.bundledLocalContent &&
        !options.bypassSaveDataCheck &&
        typeof navigator !== "undefined" &&
        (!navigator.onLine || connection?.saveData)
      ) {
        await this.reconcile();
        if (!this.snapshot.readyOffline) {
          this.emit({
            state: "interrupted",
            messageArabic: connection?.saveData
              ? "وضع توفير البيانات مفعّل · يمكنك استئناف التنزيل يدويًا"
              : "لا يوجد اتصال بالشبكة · سيتم استئناف التثبيت عند عودة الاتصال",
          });
        }
        return;
      }

      // Stage 1: Check & cryptographically authenticate detached Ed25519 channel & manifest signatures
      this.emit({
        state: "checking_manifest",
        lastError: null,
        messageArabic: "جارٍ التحقق التشفيري من توقيع بيان الإصدار والتوافق...",
      });
      const tMan0 = performance.now();
      const currentActiveId = await getMeta<string>("activeReleaseId", this.cfg.dbName);
      const {
        manifest,
        manifestSha256,
        manifestSignature,
        verifiedKeyIds,
        channelTrustUpdate,
      } = await this.fetchAndValidateManifest(
        controller.signal,
        options.manifestPath,
        options.channelPath,
        { allowRepairActiveReleaseId: options.deepVerify ? currentActiveId ?? null : null },
      );
      timings.manifestMs = +(performance.now() - tMan0).toFixed(2);

      this.emit({
        state: "resolving_release",
        targetReleaseId: manifest.releaseId,
        publicationMode: manifest.publicationMode,
        mutashabihatStatus: manifest.mutashabihatStatus,
        packsTotal: manifest.packs.filter((p) => p.required).length,
        packsVerified: 0,
        packsReused: 0,
        packsDownloaded: 0,
        downloadedBytes: 0,
        reusedBytes: 0,
        totalReleaseBytes: manifest.packs.reduce((a, p) => a + p.totalDecodedBytes, 0),
        messageArabic: `جارٍ مطابقة الحزم المتاحة للإصدار ${manifest.releaseId}...`,
      });

      const existingStaging = await getStagingInstall(this.cfg.dbName);
      // Automatically enforce cryptographic content-hash verification when resuming an interrupted install!
      const effectiveDeepVerify = Boolean(options.deepVerify || existingStaging);

      // Stage 2: Check existing verified content-addressed packs & per-font artifacts (self-healing corrupted ones!)
      this.emit({
        state: "checking_existing_packs",
        messageArabic: "جارٍ فحص الحزم المحفوظة مسبقًا لإعادة استخدامها...",
      });

      const requiredPacks = manifest.packs.filter((p) => p.required);
      const missingPacks: ManifestPackV2[] = [];
      const missingFontArtifactsByPack = new Map<string, ManifestArtifactV2[]>();
      const transfers: PackTransferRecord[] = [];
      let reusedBytes = 0;
      let missingBytes = 0;
      let packsReused = 0;
      const repairedPacks: string[] = [];
      const repairedFonts: string[] = [];

      for (const pack of requiredPacks) {
        if (pack.kind === "indexeddb-json") {
          const art = pack.artifacts[0];
          const status = await inspectStoredPack(
            pack.packSha256,
            {
              packId: pack.id,
              decodedSha256: art.decodedSha256,
              decodedBytes: art.decodedBytes,
            },
            { dbName: this.cfg.dbName, deepVerify: effectiveDeepVerify },
          );
          if (status === "ok") {
            packsReused += 1;
            reusedBytes += pack.totalDecodedBytes;
            transfers.push({
              packId: pack.id,
              artifactId: art.id,
              path: art.path,
              kind: pack.kind,
              decodedBytes: art.decodedBytes,
              status: "reused",
              decodedSha256: art.decodedSha256,
            });
          } else {
            if (status === "corrupted") {
              await deletePack(pack.packSha256, this.cfg.dbName).catch(() => {});
              repairedPacks.push(pack.id);
            }
            missingPacks.push(pack);
            missingBytes += pack.totalDecodedBytes;
            transfers.push({
              packId: pack.id,
              artifactId: art.id,
              path: art.path,
              kind: pack.kind,
              decodedBytes: art.decodedBytes,
              status: "pending",
              decodedSha256: art.decodedSha256,
            });
          }
        } else if (pack.kind === "cache-assets") {
          const missingArts: ManifestArtifactV2[] = [];
          for (const art of pack.artifacts) {
            const url = resolveSafeContentUrl(this.cfg.contentBaseUrl, art.path);
            const status =
              typeof caches !== "undefined"
                ? await inspectCachedAsset(
                    this.cfg.assetCacheName,
                    url,
                    art.decodedBytes,
                    art.decodedSha256,
                  )
                : "missing";
            if (status === "ok") {
              reusedBytes += art.decodedBytes;
              transfers.push({
                packId: pack.id,
                artifactId: art.id,
                path: art.path,
                kind: pack.kind,
                decodedBytes: art.decodedBytes,
                status: "reused",
                decodedSha256: art.decodedSha256,
              });
            } else {
              if (status === "corrupted") {
                await deleteCachedAsset(this.cfg.assetCacheName, url).catch(() => {});
                repairedFonts.push(art.id);
              }
              missingArts.push(art);
              missingBytes += art.decodedBytes;
              transfers.push({
                packId: pack.id,
                artifactId: art.id,
                path: art.path,
                kind: pack.kind,
                decodedBytes: art.decodedBytes,
                status: "pending",
                decodedSha256: art.decodedSha256,
              });
            }
          }
          if (missingArts.length === 0) {
            packsReused += 1;
          } else {
            missingPacks.push(pack);
            missingFontArtifactsByPack.set(pack.id, missingArts);
          }
        }
      }

      // Fast path: already active, complete, signature-authenticated, and shell verified
      if (currentActiveId === manifest.releaseId && missingPacks.length === 0) {
        let existingCheck = await verifyPersistedRelease(manifest.releaseId, {
          dbName: this.cfg.dbName,
          assetCacheName: this.cfg.assetCacheName,
          contentBaseUrl: this.cfg.contentBaseUrl,
          deepVerify: options.deepVerify ?? false,
          verifyQuranPacks: true,
          clientMode: this.cfg.clientMode,
          trustRoots: this.cfg.trustRoots,
        });
        if (existingCheck.manifestSignatureValid && existingCheck.missingIndexes && existingCheck.missingPackIds.length === 0) {
          await this.tryRebuildIndexesOffline(manifest.releaseId, manifest).catch(() => {});
          existingCheck = await verifyPersistedRelease(manifest.releaseId, {
            dbName: this.cfg.dbName,
            assetCacheName: this.cfg.assetCacheName,
            contentBaseUrl: this.cfg.contentBaseUrl,
            deepVerify: options.deepVerify ?? false,
            verifyQuranPacks: true,
            clientMode: this.cfg.clientMode,
            trustRoots: this.cfg.trustRoots,
          });
        }
        const shellReady = await this.ensureServiceWorkerShell(controller.signal);
        if (existingCheck.isComplete && shellReady) {
          const storageEstimate = await this.readStorageEstimate();
          this.emit({
            state: "ready_offline",
            readyOffline: true,
            activeReleaseId: manifest.releaseId,
            stagingReleaseId: null,
            packsVerified: requiredPacks.length,
            packsReused,
            packsDownloaded: 0,
            reusedBytes,
            downloadedBytes: 0,
            totalToDownloadBytes: 0,
            progressPercent: 100,
            packTransfers: transfers,
            shellVerified: true,
            storageEstimate,
            timingsMs: { ...timings, totalMs: +(performance.now() - tTotal0).toFixed(2) },
            messageArabic: "المصحف والمكتبة جاهزان بالكامل دون اتصال",
          });
          return;
        }
      }

      // Check & reclaim storage quota before downloading missing bytes
      await this.ensureStorageQuotaForDownload(missingBytes, Boolean(currentActiveId));

      // Record staging marker & staged release metadata (does NOT change activeReleaseId yet!)
      const stageStartedAt = Date.now();
      await setStagingInstall(
        {
          releaseId: manifest.releaseId,
          ownerId: this.ownerId,
          startedAt: stageStartedAt,
          updatedAt: stageStartedAt,
        },
        this.cfg.dbName,
      );
      if (currentActiveId !== manifest.releaseId) {
        await putRelease(
          {
            releaseId: manifest.releaseId,
            manifest,
            manifestSha256,
            manifestSignature,
            verifiedKeyIds,
            status: "staged",
            stagedAt: stageStartedAt,
            activatedAt: null,
          },
          this.cfg.dbName,
        );
      } else {
        // Refresh authenticated manifest & signature record during surgical repair (keeps existing status)
        const curRec = await getRelease(manifest.releaseId, this.cfg.dbName);
        if (!curRec || !curRec.manifestSignature || curRec.manifestSha256 !== manifestSha256) {
          await putRelease(
            {
              releaseId: manifest.releaseId,
              manifest,
              manifestSha256,
              manifestSignature,
              verifiedKeyIds,
              status: curRec?.status ?? "verified",
              stagedAt: curRec?.stagedAt ?? stageStartedAt,
              activatedAt: curRec?.activatedAt ?? null,
            },
            this.cfg.dbName,
          );
        }
      }

      // Stage 3: Download & cryptographically verify missing packs / fonts
      let downloadedBytes = 0;
      let packsDownloaded = 0;
      let downloadMsAccum = 0;
      let verifyMsAccum = 0;

      if (missingPacks.length > 0) {
        this.emit({
          state: "downloading_packs",
          stagingReleaseId: manifest.releaseId,
          downloadedBytes: 0,
          totalToDownloadBytes: missingBytes,
          reusedBytes,
          packsReused,
          packsVerified: packsReused,
          progressPercent: 0,
          packTransfers: [...transfers],
          messageArabic: currentActiveId
            ? `جارٍ تنزيل الحزم المحدّثة (${missingPacks.length} من ${requiredPacks.length})...`
            : `جارٍ تنزيل مكتبة المصحف دون اتصال (0٪)...`,
        });

        const fetcher = this.getFetcher();
        for (const pack of missingPacks) {
          if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
          if (await getPersonal<boolean>("paused", this.cfg.dbName)) {
            throw new DOMException("Paused", "AbortError");
          }

          if (pack.kind === "indexeddb-json") {
            const art = pack.artifacts[0];
            const url = resolveSafeContentUrl(this.cfg.contentBaseUrl, art.path);
            const tDl0 = performance.now();
            const res = await fetchWithBoundedRetry(
              fetcher,
              url,
              controller.signal,
              this.cfg.maxRetries,
              this.cfg.retryBaseDelayMs,
            );
            const rawBytes = await readStreamBounded(res, art.decodedBytes, controller.signal, (delta) => {
              downloadedBytes += delta;
              const pct = missingBytes > 0 ? Math.min(100, Math.floor((downloadedBytes * 100) / missingBytes)) : 100;
              this.emit({
                state: "downloading_packs",
                downloadedBytes,
                totalToDownloadBytes: missingBytes,
                progressPercent: pct,
                messageArabic: currentActiveId
                  ? `جارٍ تحديث المكتبة (${pct}٪)`
                  : `جارٍ تنزيل مكتبة المصحف (${pct}٪)`,
              });
            });
            downloadMsAccum += performance.now() - tDl0;

            this.emit({
              state: "verifying_integrity",
              messageArabic: `جارٍ التحقق التشفيري من الحزمة ${pack.id}...`,
            });
            const tVer0 = performance.now();
            await verifyDecodedArtifactBytes(rawBytes, art);
            const parsedPack = decodeAndValidateJsonPack(pack.id, rawBytes);
            verifyMsAccum += performance.now() - tVer0;

            await putPack(
              {
                packSha256: pack.packSha256,
                packId: pack.id,
                decodedSha256: art.decodedSha256,
                decodedBytes: art.decodedBytes,
                data: parsedPack,
                storedAt: Date.now(),
              },
              this.cfg.dbName,
            );
            const tr = transfers.find((x) => x.packId === pack.id && x.artifactId === art.id);
            if (tr) tr.status = "downloaded";
          } else if (pack.kind === "cache-assets") {
            const artsToFetch = missingFontArtifactsByPack.get(pack.id) ?? pack.artifacts;
            for (const art of artsToFetch) {
              const url = resolveSafeContentUrl(this.cfg.contentBaseUrl, art.path);
              const tDl0 = performance.now();
              const res = await fetchWithBoundedRetry(
                fetcher,
                url,
                controller.signal,
                this.cfg.maxRetries,
                this.cfg.retryBaseDelayMs,
              );
              const rawBytes = await readStreamBounded(res, art.decodedBytes, controller.signal, (delta) => {
                downloadedBytes += delta;
                const pct = missingBytes > 0 ? Math.min(100, Math.floor((downloadedBytes * 100) / missingBytes)) : 100;
                this.emit({
                  state: "downloading_packs",
                  downloadedBytes,
                  totalToDownloadBytes: missingBytes,
                  progressPercent: pct,
                  messageArabic: `جارٍ تنزيل خطوط المصحف (${pct}٪)`,
                });
              });
              downloadMsAccum += performance.now() - tDl0;

              this.emit({
                state: "verifying_integrity",
                messageArabic: `جارٍ التحقق من سلامة الخط ${art.id}...`,
              });
              const tVer0 = performance.now();
              await verifyDecodedArtifactBytes(rawBytes, art);
              verifyMsAccum += performance.now() - tVer0;

              if (typeof caches !== "undefined") {
                await cacheAssetBytes(this.cfg.assetCacheName, url, rawBytes, art.mediaType);
              }
              const tr = transfers.find((x) => x.packId === pack.id && x.artifactId === art.id);
              if (tr) tr.status = "downloaded";
            }
          }
          packsDownloaded += 1;
          // Refresh staging heartbeat so reference-aware GC protects in-flight packs
          await setStagingInstall(
            {
              releaseId: manifest.releaseId,
              ownerId: this.ownerId,
              startedAt: stageStartedAt,
              updatedAt: Date.now(),
            },
            this.cfg.dbName,
          ).catch(() => {});
          this.emit({
            packsDownloaded,
            packsVerified: packsReused + packsDownloaded,
            packTransfers: [...transfers],
          });
        }
      }
      timings.downloadMs = +downloadMsAccum.toFixed(2);
      timings.verifyMs = +verifyMsAccum.toFixed(2);

      // Stage 4: Prepare deterministic local indexes from verified single-read packs
      this.emit({
        state: "preparing_indexes",
        messageArabic: "جارٍ تجهيز الفهارس المحلية للبحث والتصفح...",
      });
      const tIdx0 = performance.now();
      let coreData: QuranCorePackV2;
      let layoutData: MushafLayoutPackV2;
      let mutData: MutashabihatPackV2;
      try {
        [coreData, layoutData, mutData] = await Promise.all([
          loadVerifiedReleasePack<QuranCorePackV2>(manifest, "quran-core", { dbName: this.cfg.dbName }),
          loadVerifiedReleasePack<MushafLayoutPackV2>(manifest, "mushaf-layout-1421h", { dbName: this.cfg.dbName }),
          loadVerifiedReleasePack<MutashabihatPackV2>(manifest, "mutashabihat", { dbName: this.cfg.dbName }),
        ]);
      } catch (err) {
        throw new IntegrityVerificationError(
          "PACK_SCHEMA_INVALID",
          err instanceof Error ? err.message : "Required core/layout/mutashabihat packs failed verification during index preparation.",
        );
      }
      const prepared = buildPreparedReleaseIndexes(
        manifest.releaseId,
        coreData,
        layoutData,
        mutData,
      );
      await putPreparedIndexes(prepared, this.cfg.dbName);
      timings.indexMs = +(performance.now() - tIdx0).toFixed(2);

      // Stage 5: Verify all required assets (IndexedDB packs + Cache Storage fonts SHA-256 + SW shell)
      this.emit({
        state: "verifying_assets",
        messageArabic: "جارٍ التأكد من اكتمال الخطوط وملفات التطبيق دون اتصال...",
      });
      const shellReady = await this.ensureServiceWorkerShell(controller.signal);
      if (!shellReady) {
        throw new Error("تعذر تأكيد ملفات غلاف التطبيق للاستخدام دون اتصال.");
      }

      const persistedCheck = await verifyPersistedRelease(manifest.releaseId, {
        dbName: this.cfg.dbName,
        assetCacheName: this.cfg.assetCacheName,
        contentBaseUrl: this.cfg.contentBaseUrl,
        checkAssetCache: typeof caches !== "undefined",
        deepVerify: options.deepVerify ?? false,
        verifyQuranPacks: true,
        clientMode: this.cfg.clientMode,
        trustRoots: this.cfg.trustRoots,
      });
      if (!persistedCheck.isComplete) {
        throw new IntegrityVerificationError(
          "HASH_MISMATCH",
          `Staged release '${manifest.releaseId}' failed final verification: sigValid=${persistedCheck.manifestSignatureValid} missing packs=[${persistedCheck.missingPackIds.join(",")}] fonts=[${persistedCheck.missingFontAssetIds.join(",")}]`,
        );
      }

      await putRelease(
        {
          releaseId: manifest.releaseId,
          manifest,
          manifestSha256,
          manifestSignature,
          verifiedKeyIds,
          status: "verified",
          stagedAt: stageStartedAt,
          activatedAt: null,
        },
        this.cfg.dbName,
      );

      this.emit({
        state: "ready_to_activate",
        messageArabic: "اكتمل التحقق التشفيري · جارٍ تفعيل الإصدار الجديد ذريًا...",
      });

      // Stage 6: Atomic activation pointer flip (advances anti-replay high-water mark atomically!)
      const tAct0 = performance.now();
      const activated = await commitActiveRelease(manifest.releaseId, currentActiveId, controller.signal, {
        dbName: this.cfg.dbName,
        preservePrevious: true,
        expectedLockOwnerId: this.activeFallbackLockOwnerId,
        channelTrustUpdate,
      });
      timings.activateMs = +(performance.now() - tAct0).toFixed(2);

      this.emit({
        state: "atomically_activated",
        activeReleaseId: activated.activeReleaseId,
        previousReleaseId: activated.previousReleaseId ?? this.snapshot.previousReleaseId,
        stagingReleaseId: null,
        availableUpdateReleaseId: null,
        messageArabic: "تم تفعيل إصدار المكتبة بنجاح",
      });

      // Reference-aware atomic GC (preserves activeReleaseId, previousReleaseId, and active tab leases; fenced!)
      await gcUnreferencedPacks({
        dbName: this.cfg.dbName,
        assetCacheName: this.cfg.assetCacheName,
        contentBaseUrl: this.cfg.contentBaseUrl,
        leaseTtlMs: this.cfg.leaseTtlMs,
        expectedLockOwnerId: this.activeFallbackLockOwnerId,
      }).catch((err) => {
        if (err instanceof InstallerLockLostError) throw err;
      });

      // Best-effort persistent storage request after verified offline install
      if (typeof navigator !== "undefined" && typeof navigator.storage?.persist === "function") {
        await navigator.storage.persist().catch(() => false);
      }
      const storageEstimate = await this.readStorageEstimate();
      const prevIdNow = (await getMeta<string>("previousReleaseId", this.cfg.dbName)) ?? null;

      timings.totalMs = +(performance.now() - tTotal0).toFixed(2);
      this.emit({
        state: "ready_offline",
        readyOffline: true,
        activeReleaseId: activated.activeReleaseId,
        previousReleaseId: prevIdNow,
        stagingReleaseId: null,
        canRollbackOffline: Boolean(prevIdNow && prevIdNow !== activated.activeReleaseId),
        downloadedBytes,
        totalToDownloadBytes: missingBytes,
        reusedBytes,
        progressPercent: 100,
        packsVerified: requiredPacks.length,
        packsReused,
        packsDownloaded,
        packTransfers: transfers,
        shellVerified: true,
        storageEstimate,
        ...(repairedPacks.length > 0 || repairedFonts.length > 0
          ? {
              lastRepairSummary: {
                repairedPacks,
                repairedFonts,
                rebuiltIndexesOffline: false,
                repairedShell: false,
                rolledBackOfflineTo: null,
              },
            }
          : {}),
        timingsMs: timings,
        messageArabic: "المصحف والمكتبة جاهزان بالكامل دون اتصال",
      });
      this.bc?.postMessage({ kind: "activated", releaseId: activated.activeReleaseId });
    };

    try {
      await this.runWithInstallerLock(controller.signal, options.useWebLocks ?? true, run);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.reconcile().catch(() => {});
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        this.emit({ state: "paused", lastError: null, messageArabic: "تم إيقاف تنزيل المكتبة مؤقتًا" });
      } else if (err instanceof DOMException && err.name === "QuotaExceededError") {
        this.emit({
          state: "insufficient_storage",
          lastError: msg,
          messageArabic: "مساحة التخزين غير كافية · حرّر مساحة ثم أعد المحاولة",
        });
      } else if (
        err instanceof ManifestValidationError &&
        (err.code === "INCOMPATIBLE_SCHEMA" || err.code === "PRIVATE_MANIFEST_REJECTED")
      ) {
        this.emit({
          state: "incompatible_release",
          lastError: msg,
          messageArabic:
            err.code === "PRIVATE_MANIFEST_REJECTED"
              ? "تم رفض بيان تطويري خاص في بيئة الإنتاج"
              : "إصدار البيانات غير متوافق مع إصدار التطبيق الحالي",
        });
      } else if (
        err instanceof SignatureVerificationError ||
        err instanceof ManifestValidationError ||
        err instanceof IntegrityVerificationError
      ) {
        this.emit({
          state: "verification_failed",
          lastError: msg,
          messageArabic:
            err instanceof SignatureVerificationError
              ? "فشل التحقق التشفيري من توقيع الإصدار · تم رفض التحديث والاحتفاظ بالإصدار الموثوق"
              : "فشل التحقق من سلامة حزم المكتبة · تم الاحتفاظ بالإصدار السابق إن وُجد",
        });
      } else {
        // If a complete library is ALREADY verified & ready offline, a failed background update check
        // while offline must NOT degrade the UI out of `ready_offline`!
        if (this.snapshot.readyOffline && this.snapshot.activeReleaseId) {
          this.emit({
            state: "ready_offline",
            readyOffline: true,
            lastError: msg,
            messageArabic: "المصحف والمكتبة جاهزان بالكامل دون اتصال",
          });
        } else {
          this.emit({
            state: "interrupted",
            lastError: msg,
            messageArabic: "انقطع تنزيل المكتبة · يمكنك الاستئناف دون إعادة تنزيل الحزم المكتملة",
          });
        }
      }
    } finally {
      this.activeTask = null;
      if (this.pendingRerun) {
        this.pendingRerun = false;
        void this.installOrUpdate(options);
      }
    }
    return this.snapshot;
  }

  /**
   * Deep integrity verification & surgical self-healing for missing or corrupted packs,
   * fonts, derived indexes, or Service Worker app-shell assets.
   */
  async verifyAndRepair(
    options: {
      manifestPath?: string;
      channelPath?: string;
      allowOfflineRollback?: boolean;
      useWebLocks?: boolean;
    } = {},
  ): Promise<{
    ok: boolean;
    repaired: boolean;
    summary: RepairSummary;
    snapshot: InstallerSnapshot;
  }> {
    const summary: RepairSummary = {
      repairedPacks: [],
      repairedFonts: [],
      rebuiltIndexesOffline: false,
      repairedShell: false,
      rolledBackOfflineTo: null,
    };

    const before = await reconcileActiveStorage({
      dbName: this.cfg.dbName,
      assetCacheName: this.cfg.assetCacheName,
      contentBaseUrl: this.cfg.contentBaseUrl,
      checkAssetCache: typeof caches !== "undefined",
      deepVerify: true,
      verifyQuranPacks: true,
      clientMode: this.cfg.clientMode,
      trustRoots: this.cfg.trustRoots,
    });

    // Zero-network local index rebuild if only derived indexes are missing/corrupted
    if (
      before.activeReleaseId &&
      before.manifestSignatureValid &&
      before.manifest &&
      before.missingIndexes &&
      before.missingPackIds.length === 0 &&
      before.corruptedPackIds.length === 0 &&
      before.missingFontAssetIds.length === 0 &&
      before.corruptedFontAssetIds.length === 0
    ) {
      summary.rebuiltIndexesOffline = await this.tryRebuildIndexesOffline(
        before.activeReleaseId,
        before.manifest,
      ).catch(() => false);
    }

    const shellVerified = this.cfg.requireServiceWorkerShell
      ? await this.queryServiceWorker("verify")
      : true;

    const afterLocal = await this.reconcile({ deepVerify: true });
    if (afterLocal.readyOffline && shellVerified) {
      this.emit({ lastRepairSummary: summary });
      return {
        ok: true,
        repaired: summary.rebuiltIndexesOffline,
        summary,
        snapshot: this.snapshot,
      };
    }

    // If offline and active release is damaged while previous release is intact, optionally roll back offline
    const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
    if (isOffline && !this.cfg.bundledLocalContent) {
      if (options.allowOfflineRollback && afterLocal.canRollbackOffline) {
        const rb = await this.rollbackToPreviousRelease({ useWebLocks: options.useWebLocks });
        if (rb.ok && rb.activeReleaseId) {
          summary.rolledBackOfflineTo = rb.activeReleaseId;
          this.emit({ lastRepairSummary: summary });
          return { ok: true, repaired: true, summary, snapshot: this.snapshot };
        }
      }
      return { ok: false, repaired: summary.rebuiltIndexesOffline, summary, snapshot: afterLocal };
    }
    // Even with bundled local content, honor explicit offline rollback before falling back to local re-verification
    if (isOffline && this.cfg.bundledLocalContent && options.allowOfflineRollback && afterLocal.canRollbackOffline) {
      const rb = await this.rollbackToPreviousRelease({ useWebLocks: options.useWebLocks });
      if (rb.ok && rb.activeReleaseId) {
        summary.rolledBackOfflineTo = rb.activeReleaseId;
        this.emit({ lastRepairSummary: summary });
        return { ok: true, repaired: true, summary, snapshot: this.snapshot };
      }
    }

    // Online surgical repair: delete corrupted shell/packs/fonts and re-fetch ONLY what is missing/corrupted
    if (!shellVerified && this.cfg.requireServiceWorkerShell) {
      summary.repairedShell = await this.queryServiceWorker("repair");
    }
    const manifestPath =
      options.manifestPath ??
      (before.activeReleaseId ? `releases/${before.activeReleaseId}/manifest.json` : undefined);
    const snap = await this.installOrUpdate({
      manifestPath,
      channelPath: options.channelPath,
      bypassSaveDataCheck: true,
      useWebLocks: options.useWebLocks,
      deepVerify: true,
    });
    summary.repairedPacks = Array.from(
      new Set([
        ...before.missingPackIds,
        ...before.corruptedPackIds,
        ...(snap.lastRepairSummary?.repairedPacks ?? []),
      ]),
    );
    summary.repairedFonts = Array.from(
      new Set([
        ...before.missingFontAssetIds,
        ...before.corruptedFontAssetIds,
        ...(snap.lastRepairSummary?.repairedFonts ?? []),
      ]),
    );
    this.emit({ lastRepairSummary: summary });
    return {
      ok: snap.readyOffline,
      repaired:
        summary.rebuiltIndexesOffline ||
        summary.repairedShell ||
        summary.repairedPacks.length > 0 ||
        summary.repairedFonts.length > 0 ||
        snap.packsDownloaded > 0,
      summary,
      snapshot: this.snapshot,
    };
  }

  /**
   * Safely roll back to `previousReleaseId` under the installer lock after deep-verifying
   * that the rollback target's packs, indexes, and font SHA-256s are 100% intact.
   * Works completely offline and never corrupts the active release on failure.
   */
  async rollbackToPreviousRelease(
    options: { useWebLocks?: boolean } = {},
  ): Promise<{
    ok: boolean;
    activeReleaseId: string | null;
    rolledBackFrom: string | null;
    durationMs: number;
    error?: string;
  }> {
    const t0 = performance.now();
    this.activeTask?.abort();
    const ac = new AbortController();

    return this.runWithInstallerLock(ac.signal, options.useWebLocks ?? true, async () => {
      const currentActiveId = (await getMeta<string>("activeReleaseId", this.cfg.dbName)) ?? null;
      const prevId = (await getMeta<string>("previousReleaseId", this.cfg.dbName)) ?? null;
      if (!prevId || prevId === currentActiveId) {
        return {
          ok: false,
          activeReleaseId: currentActiveId,
          rolledBackFrom: null,
          durationMs: +(performance.now() - t0).toFixed(2),
          error: "لا يوجد إصدار سابق محفوظ للرجوع إليه.",
        };
      }

      const check = await verifyPersistedRelease(prevId, {
        dbName: this.cfg.dbName,
        assetCacheName: this.cfg.assetCacheName,
        contentBaseUrl: this.cfg.contentBaseUrl,
        checkAssetCache: typeof caches !== "undefined",
        deepVerify: true,
        verifyQuranPacks: true,
        clientMode: this.cfg.clientMode,
        trustRoots: this.cfg.trustRoots,
      });
      if (!check.isComplete) {
        return {
          ok: false,
          activeReleaseId: currentActiveId,
          rolledBackFrom: null,
          durationMs: +(performance.now() - t0).toFixed(2),
          error: !check.manifestSignatureValid
            ? `تعذر الرجوع إلى الإصدار ${prevId} لفشل التحقق التشفيري من توقيع بيانه.`
            : `تعذر الرجوع إلى الإصدار ${prevId} لأن بعض حزمه غير مكتملة (${check.missingPackIds.join(",")} ${check.missingFontAssetIds.join(",")}).`,
        };
      }

      // Explicitly omit `channelTrustUpdate` so local rollback NEVER lowers the network high-water mark!
      await commitActiveRelease(prevId, currentActiveId ?? undefined, ac.signal, {
        dbName: this.cfg.dbName,
        preservePrevious: true,
        ignorePaused: true,
        expectedLockOwnerId: this.activeFallbackLockOwnerId,
      });
      await this.reconcile();
      this.bc?.postMessage({ kind: "rolled_back", releaseId: prevId });
      return {
        ok: true,
        activeReleaseId: prevId,
        rolledBackFrom: currentActiveId,
        durationMs: +(performance.now() - t0).toFixed(2),
      };
    });
  }
}
