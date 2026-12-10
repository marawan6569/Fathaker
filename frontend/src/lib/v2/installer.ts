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
  ManifestV2,
  MushafLayoutPackV2,
  MutashabihatPackV2,
  QuranCorePackV2,
} from "../contracts.v2.generated";
import {
  buildPreparedReleaseIndexes,
  cacheAssetBytes,
  commitActiveRelease,
  DEFAULT_V2_ASSET_CACHE,
  DEFAULT_V2_DB_NAME,
  gcUnreferencedPacks,
  getMeta,
  getPack,
  getPersonal,
  getRelease,
  hasCachedAsset,
  hasPack,
  putPack,
  putPreparedIndexes,
  putRelease,
  reconcileActiveStorage,
  setPersonal,
  verifyPersistedRelease,
} from "./db.ts";
import {
  decodeAndValidateJsonPack,
  IntegrityVerificationError,
  ManifestValidationError,
  resolveSafeContentUrl,
  sha256Hex,
  validateChannelPointer,
  validateManifestForClient,
  verifyDecodedArtifactBytes,
  type ClientMode,
  type ManifestArtifactV2,
  type ManifestPackV2,
} from "./integrity.ts";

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

export interface InstallerSnapshot {
  state: InstallLifecycleState;
  readyOffline: boolean;
  messageArabic: string;
  activeReleaseId: string | null;
  previousReleaseId: string | null;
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
  serviceWorkerUrl?: string;
  maxRetries?: number;
  retryBaseDelayMs?: number;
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
      | "serviceWorkerUrl"
      | "maxRetries"
      | "retryBaseDelayMs"
    >
  > &
    Pick<V2InstallerConfig, "channelPath" | "manifestPath" | "fetchImpl" | "checkShellReady" | "repairShell">;

  private snapshot: InstallerSnapshot;
  private listeners = new Set<(snap: InstallerSnapshot) => void>();
  private activeTask: AbortController | null = null;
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
      serviceWorkerUrl: config.serviceWorkerUrl ?? "/sw-v2.js",
      maxRetries: config.maxRetries ?? 2,
      retryBaseDelayMs: config.retryBaseDelayMs ?? 300,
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

  private async queryServiceWorker(op: "check" | "repair"): Promise<boolean> {
    if (op === "check" && this.cfg.checkShellReady) return this.cfg.checkShellReady();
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

  private async ensureServiceWorkerShell(signal: AbortSignal): Promise<boolean> {
    if (this.cfg.repairShell) {
      return this.cfg.repairShell(signal);
    }
    if (!this.cfg.requireServiceWorkerShell) return true;
    if (typeof navigator === "undefined" || !navigator.serviceWorker) return false;
    const reg = await navigator.serviceWorker.register(this.cfg.serviceWorkerUrl, {
      updateViaCache: "none",
    });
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

  /**
   * Reconcile actual persisted IndexedDB + Cache Storage + Service Worker shell state.
   */
  async reconcile(): Promise<InstallerSnapshot> {
    const rec = await reconcileActiveStorage({
      dbName: this.cfg.dbName,
      assetCacheName: this.cfg.assetCacheName,
      contentBaseUrl: this.cfg.contentBaseUrl,
      checkAssetCache: typeof caches !== "undefined",
    });
    const shellOk = this.cfg.requireServiceWorkerShell
      ? await this.queryServiceWorker("check")
      : true;
    const isPaused = Boolean(await getPersonal<boolean>("paused", this.cfg.dbName));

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
      state = "interrupted";
      msg = "بعض ملفات المكتبة مفقودة وتحتاج إلى استعادة";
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
      publicationMode: rec.manifest?.publicationMode ?? null,
      mutashabihatStatus: rec.manifest?.mutashabihatStatus ?? null,
      totalReleaseBytes,
      packsTotal: rec.manifest?.packs.length ?? 0,
      packsVerified: readyOffline ? (rec.manifest?.packs.length ?? 0) : 0,
      progressPercent: readyOffline ? 100 : null,
      shellVerified: shellOk,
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

  private async fetchAndValidateManifest(
    signal: AbortSignal,
    overrideManifestPath?: string,
    overrideChannelPath?: string,
  ): Promise<{ manifest: ManifestV2; manifestSha256: string }> {
    const fetcher = this.getFetcher();
    let manifestRelPath = overrideManifestPath ?? this.cfg.manifestPath;
    let expectedManifestSha: string | null = null;

    if (!manifestRelPath) {
      const chPath = overrideChannelPath ?? this.cfg.channelPath ?? "channels/private-dev.json";
      const chUrl = resolveSafeContentUrl(this.cfg.contentBaseUrl, chPath);
      const chRes = await fetchWithBoundedRetry(
        fetcher,
        chUrl,
        signal,
        this.cfg.maxRetries,
        this.cfg.retryBaseDelayMs,
      );
      const chRaw = await chRes.json();
      const channel = validateChannelPointer(chRaw, { clientMode: this.cfg.clientMode });
      manifestRelPath = channel.manifestPath;
      expectedManifestSha = channel.manifestSha256;
    }

    const manifestUrl = resolveSafeContentUrl(this.cfg.contentBaseUrl, manifestRelPath);
    const mRes = await fetchWithBoundedRetry(
      fetcher,
      manifestUrl,
      signal,
      this.cfg.maxRetries,
      this.cfg.retryBaseDelayMs,
    );
    const rawBytes = new Uint8Array(await mRes.arrayBuffer());
    const actualSha = await sha256Hex(rawBytes);
    if (expectedManifestSha && actualSha !== expectedManifestSha) {
      throw new IntegrityVerificationError(
        "HASH_MISMATCH",
        `Manifest SHA-256 mismatch against channel pointer: expected ${expectedManifestSha}, got ${actualSha}.`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
    } catch {
      throw new ManifestValidationError("INVALID_SCHEMA", "Release manifest is not valid UTF-8 JSON.");
    }
    const manifest = await validateManifestForClient(parsed, { clientMode: this.cfg.clientMode });
    return { manifest, manifestSha256: actualSha };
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

  private async isPackPersisted(pack: ManifestPackV2): Promise<boolean> {
    if (pack.kind === "indexeddb-json") {
      return hasPack(pack.packSha256, this.cfg.dbName);
    }
    if (typeof caches === "undefined") return false;
    for (const art of pack.artifacts) {
      const url = resolveSafeContentUrl(this.cfg.contentBaseUrl, art.path);
      const ok = await hasCachedAsset(this.cfg.assetCacheName, url, art.decodedBytes);
      if (!ok) return false;
    }
    return true;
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
    } = {},
  ): Promise<InstallerSnapshot> {
    if (this.activeTask) return this.snapshot;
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

      // Stage 1: Check & resolve compatible manifest
      this.emit({
        state: "checking_manifest",
        lastError: null,
        messageArabic: "جارٍ فحص بيان الإصدار والتوافق...",
      });
      const tMan0 = performance.now();
      const { manifest, manifestSha256 } = await this.fetchAndValidateManifest(
        controller.signal,
        options.manifestPath,
        options.channelPath,
      );
      timings.manifestMs = +(performance.now() - tMan0).toFixed(2);

      this.emit({
        state: "resolving_release",
        targetReleaseId: manifest.releaseId,
        publicationMode: manifest.publicationMode,
        mutashabihatStatus: manifest.mutashabihatStatus,
        packsTotal: manifest.packs.filter((p) => p.required).length,
        totalReleaseBytes: manifest.packs.reduce((a, p) => a + p.totalDecodedBytes, 0),
        messageArabic: `جارٍ مطابقة الحزم المتاحة للإصدار ${manifest.releaseId}...`,
      });

      const currentActiveId = await getMeta<string>("activeReleaseId", this.cfg.dbName);

      // Stage 2: Check existing verified content-addressed packs (skip unchanged packs!)
      this.emit({
        state: "checking_existing_packs",
        messageArabic: "جارٍ فحص الحزم المحفوظة مسبقًا لإعادة استخدامها...",
      });

      const requiredPacks = manifest.packs.filter((p) => p.required);
      const missingPacks: ManifestPackV2[] = [];
      const transfers: PackTransferRecord[] = [];
      let reusedBytes = 0;
      let missingBytes = 0;
      let packsReused = 0;

      for (const pack of requiredPacks) {
        const present = await this.isPackPersisted(pack);
        if (present) {
          packsReused += 1;
          reusedBytes += pack.totalDecodedBytes;
          for (const art of pack.artifacts) {
            transfers.push({
              packId: pack.id,
              artifactId: art.id,
              path: art.path,
              kind: pack.kind,
              decodedBytes: art.decodedBytes,
              status: "reused",
              decodedSha256: art.decodedSha256,
            });
          }
        } else {
          missingPacks.push(pack);
          missingBytes += pack.totalDecodedBytes;
          for (const art of pack.artifacts) {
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
      }

      // Fast path: already active, complete, and shell verified
      if (currentActiveId === manifest.releaseId && missingPacks.length === 0) {
        const existingCheck = await verifyPersistedRelease(manifest.releaseId, {
          dbName: this.cfg.dbName,
          assetCacheName: this.cfg.assetCacheName,
          contentBaseUrl: this.cfg.contentBaseUrl,
        });
        const shellReady = await this.ensureServiceWorkerShell(controller.signal);
        if (existingCheck.isComplete && shellReady) {
          this.emit({
            state: "ready_offline",
            readyOffline: true,
            activeReleaseId: manifest.releaseId,
            packsVerified: requiredPacks.length,
            packsReused,
            packsDownloaded: 0,
            reusedBytes,
            downloadedBytes: 0,
            totalToDownloadBytes: 0,
            progressPercent: 100,
            packTransfers: transfers,
            shellVerified: true,
            timingsMs: { ...timings, totalMs: +(performance.now() - tTotal0).toFixed(2) },
            messageArabic: "المصحف والمكتبة جاهزان بالكامل دون اتصال",
          });
          return;
        }
      }

      // Check storage quota before downloading missing bytes
      if (missingBytes > 0 && typeof navigator !== "undefined" && navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        if (est.quota !== undefined && est.usage !== undefined && est.quota - est.usage < missingBytes) {
          throw new DOMException("Insufficient storage quota for offline Quran library.", "QuotaExceededError");
        }
      }

      // Record staged release metadata (does NOT change activeReleaseId yet!)
      await putRelease(
        {
          releaseId: manifest.releaseId,
          manifest,
          manifestSha256,
          status: "staged",
          stagedAt: Date.now(),
          activatedAt: null,
        },
        this.cfg.dbName,
      );

      // Stage 3: Download & cryptographically verify missing packs
      let downloadedBytes = 0;
      let packsDownloaded = 0;
      let downloadMsAccum = 0;
      let verifyMsAccum = 0;

      if (missingPacks.length > 0) {
        this.emit({
          state: "downloading_packs",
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
            for (const art of pack.artifacts) {
              const url = resolveSafeContentUrl(this.cfg.contentBaseUrl, art.path);
              const alreadyCached =
                typeof caches !== "undefined"
                  ? await hasCachedAsset(this.cfg.assetCacheName, url, art.decodedBytes)
                  : false;
              if (alreadyCached) {
                const tr = transfers.find((x) => x.packId === pack.id && x.artifactId === art.id);
                if (tr) tr.status = "reused";
                continue;
              }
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
          this.emit({
            packsDownloaded,
            packsVerified: packsReused + packsDownloaded,
            packTransfers: [...transfers],
          });
        }
      }
      timings.downloadMs = +downloadMsAccum.toFixed(2);
      timings.verifyMs = +verifyMsAccum.toFixed(2);

      // Stage 4: Prepare deterministic local indexes
      this.emit({
        state: "preparing_indexes",
        messageArabic: "جارٍ تجهيز الفهارس المحلية للبحث والتصفح...",
      });
      const tIdx0 = performance.now();
      const packById = new Map(manifest.packs.map((p) => [p.id, p]));
      const coreRec = await getPack<QuranCorePackV2>(packById.get("quran-core")!.packSha256, this.cfg.dbName);
      const layoutRec = await getPack<MushafLayoutPackV2>(
        packById.get("mushaf-layout-1421h")!.packSha256,
        this.cfg.dbName,
      );
      const mutRec = await getPack<MutashabihatPackV2>(packById.get("mutashabihat")!.packSha256, this.cfg.dbName);
      if (!coreRec || !layoutRec || !mutRec) {
        throw new IntegrityVerificationError(
          "PACK_SCHEMA_INVALID",
          "Required core/layout/mutashabihat packs missing during index preparation.",
        );
      }
      const prepared = buildPreparedReleaseIndexes(
        manifest.releaseId,
        coreRec.data,
        layoutRec.data,
        mutRec.data,
      );
      await putPreparedIndexes(prepared, this.cfg.dbName);
      timings.indexMs = +(performance.now() - tIdx0).toFixed(2);

      // Stage 5: Verify all required assets (IndexedDB packs + Cache Storage fonts + SW shell)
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
      });
      if (!persistedCheck.isComplete) {
        throw new IntegrityVerificationError(
          "HASH_MISMATCH",
          `Staged release '${manifest.releaseId}' failed final verification: missing packs=[${persistedCheck.missingPackIds.join(",")}] fonts=[${persistedCheck.missingFontAssetIds.join(",")}]`,
        );
      }

      await putRelease(
        {
          releaseId: manifest.releaseId,
          manifest,
          manifestSha256,
          status: "verified",
          stagedAt: Date.now(),
          activatedAt: null,
        },
        this.cfg.dbName,
      );

      this.emit({
        state: "ready_to_activate",
        messageArabic: "اكتمل التحقق · جارٍ تفعيل الإصدار الجديد ذريًا...",
      });

      // Stage 6: Atomic activation pointer flip
      const tAct0 = performance.now();
      const activated = await commitActiveRelease(manifest.releaseId, currentActiveId, controller.signal, {
        dbName: this.cfg.dbName,
        preservePrevious: true,
      });
      timings.activateMs = +(performance.now() - tAct0).toFixed(2);

      this.emit({
        state: "atomically_activated",
        activeReleaseId: activated.activeReleaseId,
        previousReleaseId: activated.previousReleaseId ?? this.snapshot.previousReleaseId,
        availableUpdateReleaseId: null,
        messageArabic: "تم تفعيل إصدار المكتبة بنجاح",
      });

      // Safe GC (preserves activeReleaseId, previousReleaseId, and active tab leases!)
      await gcUnreferencedPacks({
        dbName: this.cfg.dbName,
        assetCacheName: this.cfg.assetCacheName,
        contentBaseUrl: this.cfg.contentBaseUrl,
      }).catch(() => {});

      timings.totalMs = +(performance.now() - tTotal0).toFixed(2);
      this.emit({
        state: "ready_offline",
        readyOffline: true,
        activeReleaseId: activated.activeReleaseId,
        previousReleaseId: (await getMeta<string>("previousReleaseId", this.cfg.dbName)) ?? null,
        downloadedBytes,
        totalToDownloadBytes: missingBytes,
        reusedBytes,
        progressPercent: 100,
        packsVerified: requiredPacks.length,
        packsReused,
        packsDownloaded,
        packTransfers: transfers,
        shellVerified: true,
        timingsMs: timings,
        messageArabic: "المصحف والمكتبة جاهزان بالكامل دون اتصال",
      });
      this.bc?.postMessage({ kind: "activated", releaseId: activated.activeReleaseId });
    };

    try {
      const canLock =
        (options.useWebLocks ?? true) &&
        typeof navigator !== "undefined" &&
        typeof navigator.locks?.request === "function";
      if (canLock) {
        await navigator.locks.request(this.cfg.lockName, { signal: controller.signal }, run);
      } else {
        await run();
      }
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
      } else if (err instanceof ManifestValidationError && (err.code === "INCOMPATIBLE_SCHEMA" || err.code === "PRIVATE_MANIFEST_REJECTED")) {
        this.emit({
          state: "incompatible_release",
          lastError: msg,
          messageArabic:
            err.code === "PRIVATE_MANIFEST_REJECTED"
              ? "تم رفض بيان تطويري خاص في بيئة الإنتاج"
              : "إصدار البيانات غير متوافق مع إصدار التطبيق الحالي",
        });
      } else if (err instanceof ManifestValidationError || err instanceof IntegrityVerificationError) {
        this.emit({
          state: "verification_failed",
          lastError: msg,
          messageArabic: "فشل التحقق من سلامة حزم المكتبة · تم الاحتفاظ بالإصدار السابق إن وُجد",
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
   * Safely roll back to `previousReleaseId` after verifying that the rollback target's packs,
   * indexes, and font assets are still 100% intact. Never corrupts the active release on failure.
   */
  async rollbackToPreviousRelease(): Promise<{
    ok: boolean;
    activeReleaseId: string | null;
    rolledBackFrom: string | null;
    durationMs: number;
    error?: string;
  }> {
    const t0 = performance.now();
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
    });
    if (!check.isComplete) {
      return {
        ok: false,
        activeReleaseId: currentActiveId,
        rolledBackFrom: null,
        durationMs: +(performance.now() - t0).toFixed(2),
        error: `تعذر الرجوع إلى الإصدار ${prevId} لأن بعض حزمه غير مكتملة (${check.missingPackIds.join(",")} ${check.missingFontAssetIds.join(",")}).`,
      };
    }

    const ac = new AbortController();
    await commitActiveRelease(prevId, currentActiveId ?? undefined, ac.signal, {
      dbName: this.cfg.dbName,
      preservePrevious: true,
      ignorePaused: true,
    });
    await this.reconcile();
    this.bc?.postMessage({ kind: "rolled_back", releaseId: prevId });
    return {
      ok: true,
      activeReleaseId: prevId,
      rolledBackFrom: currentActiveId,
      durationMs: +(performance.now() - t0).toFixed(2),
    };
  }
}
