/**
 * Shared Schema-V2 Product Runtime for Fathaker V2 (Phase 6A).
 *
 * Single source of truth for:
 * - Build-time public/private isolation & schema-v2 configuration
 * - Unified V2OfflineInstaller lifecycle & reactive Svelte stores
 * - Single shared ExtendedOfflineMushafProvider (zero duplicate corpus decoding)
 * - Canonical user-owned personal data (favorite ayahs, bookmarks, reading position)
 * - Legacy media/audio adapter preserving all 18,708 ayah audio links & 163 station assets
 */

import { get, writable } from "svelte/store";
import type {
  ManifestV2,
  RadioCatalogPackV2,
  SourceAttributionPackV2,
} from "../contracts.v2.generated";
import type {
  CanonicalReadingPosition,
  ReaderAyahMeta,
  ReaderNavigation,
  ReadingMode,
} from "../mushaf/types";
import { permit, track } from "../analytics";
import { digits } from "../reader";
import type { Track } from "../audio";
import { play } from "../playback";
import { android } from "../platform";
import {
  acquireInstallerLock,
  commitActiveRelease,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_V2_ASSET_CACHE,
  DEFAULT_V2_DB_NAME,
  gcUnreferencedPacks,
  getChannelTrustState,
  getPersonal,
  listActiveClientLeases,
  mutatePersonal,
  PERSONAL_SCHEMA_VERSION,
  releaseInstallerLock,
  setPersonal,
} from "./db.ts";
import {
  V2OfflineInstaller,
  type InstallerSnapshot,
} from "./installer.ts";
import type { ClientMode } from "./integrity.ts";
import { EMPTY_RADIO_STATE, loadFavorites, loadRadioState, queueView, toggleFavorite, type RadioState } from "./radioQueue.ts";
import { RadioSync, type SyncReason } from "./radioSync.ts";
import {
  createOfflineMushafDataProvider,
  type ExtendedOfflineMushafProvider,
} from "./mushafProvider.ts";
import { defaultFontManager } from "../mushaf/fonts";

declare const __FATHAKER_CONTENT_SCHEMA__: string;
declare const __FATHAKER_CLIENT_MODE__: string;
declare const __FATHAKER_V2_CHANNEL__: string;
declare const __FATHAKER_V2_MANIFEST__: string;
declare const __FATHAKER_V2_CONTENT_BASE__: string;
declare const __FATHAKER_V2_BUNDLED_CONTENT__: boolean | undefined;
declare const __FATHAKER_V2_DB_NAME__: string;
declare const __FATHAKER_V2_ASSET_CACHE__: string;
declare const __FATHAKER_RADIO_API_BASE__: string | undefined;

export const CONTENT_SCHEMA: "v1" | "v2" =
  typeof __FATHAKER_CONTENT_SCHEMA__ !== "undefined" && __FATHAKER_CONTENT_SCHEMA__ === "v2"
    ? "v2"
    : "v1";

export const IS_V2_PRODUCT = CONTENT_SCHEMA === "v2";

export const CLIENT_MODE: ClientMode =
  typeof __FATHAKER_CLIENT_MODE__ !== "undefined" &&
  __FATHAKER_CLIENT_MODE__ === "private_development"
    ? "private_development"
    : "production";

export const IS_PRIVATE_PREVIEW = CLIENT_MODE === "private_development";

export const V2_CHANNEL_PATH =
  typeof __FATHAKER_V2_CHANNEL__ !== "undefined"
    ? __FATHAKER_V2_CHANNEL__
    : "channels/public.json";

/**
 * Set only by a build given a direct release manifest instead of a channel pointer.
 * V2_CHANNEL_PATH then names the mode's default channel, whose stored high-water mark still
 * blocks a downgrade when an earlier build installed through that channel.
 */
export const V2_MANIFEST_PATH =
  typeof __FATHAKER_V2_MANIFEST__ !== "undefined" ? __FATHAKER_V2_MANIFEST__ : "";

export const V2_CONTENT_BASE =
  typeof __FATHAKER_V2_CONTENT_BASE__ !== "undefined"
    ? __FATHAKER_V2_CONTENT_BASE__
    : "/content-v2";

export const V2_BUNDLED_CONTENT =
  typeof __FATHAKER_V2_BUNDLED_CONTENT__ !== "undefined" &&
  __FATHAKER_V2_BUNDLED_CONTENT__ === true;

export const V2_DB_NAME =
  typeof __FATHAKER_V2_DB_NAME__ !== "undefined"
    ? __FATHAKER_V2_DB_NAME__
    : DEFAULT_V2_DB_NAME;

export const V2_ASSET_CACHE =
  typeof __FATHAKER_V2_ASSET_CACHE__ !== "undefined"
    ? __FATHAKER_V2_ASSET_CACHE__
    : DEFAULT_V2_ASSET_CACHE;

const RADIO_API_BASE = typeof __FATHAKER_RADIO_API_BASE__ !== "undefined" ? __FATHAKER_RADIO_API_BASE__ : "";
/** Empty when this build has no live radio. The packaged app has no Django behind its own origin. */
const radioApi = () => (RADIO_API_BASE.startsWith("/") && android() ? "" : RADIO_API_BASE);

export interface StationMediaEntry {
  url?: string;
  description?: string;
  thumb?: string;
  artwork?: string;
}

export interface LocalMediaCatalog {
  revision: string | null;
  navigation?: Record<number, string>;
  audio: Record<number, string>;
  /** Optional explicit canonical corpus-number (1..6236) -> audio ID list map. */
  verseAudio?: Record<string, number[]>;
  stations: Record<number, StationMediaEntry>;
}

export const EMPTY_MEDIA: LocalMediaCatalog = {
  revision: null,
  navigation: {},
  audio: {},
  stations: {},
};

export interface V2Bookmark {
  verseKey: string;
  page: number;
  surahName?: string;
  label?: string;
  savedAt: number;
}

export interface V2ReadingPosition {
  page: number;
  verseKey: string | null;
  mode: ReadingMode;
  updatedAt: number;
}

export interface V2PersonalState {
  loaded: boolean;
  personalSchemaVersion: number;
  favoriteAyahs: string[];
  favoriteStations: number[];
  bookmarks: V2Bookmark[];
  readingPosition: V2ReadingPosition | null;
  theme: "light" | "dark" | "system";
  showMutashabihat: boolean;
  fontScale: number;
}

const INITIAL_INSTALL_SNAPSHOT: InstallerSnapshot = {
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
  updatedAt: 0,
};

export const v2InstallState = writable<InstallerSnapshot>(INITIAL_INSTALL_SNAPSHOT);
export const v2Provider = writable<ExtendedOfflineMushafProvider | null>(null);
export const v2PinnedReleaseId = writable<string | null>(null);
export const v2PendingReleaseId = writable<string | null>(null);
export const v2Manifest = writable<ManifestV2 | null>(null);
export const v2Navigation = writable<ReaderNavigation | null>(null);
export const v2RadioCatalog = writable<RadioCatalogPackV2 | null>(null);
export const v2Attribution = writable<SourceAttributionPackV2 | null>(null);
export const v2Media = writable<LocalMediaCatalog>(EMPTY_MEDIA);
/**
 * Live catalog, server counters and what is still to be delivered. Null until it was read: before that it
 * is not known which station an address belongs to. Always empty in a build without live radio.
 */
export const v2RadioState = writable<RadioState | null>(null);
export const v2Personal = writable<V2PersonalState>({
  loaded: false,
  personalSchemaVersion: PERSONAL_SCHEMA_VERSION,
  favoriteAyahs: [],
  favoriteStations: [],
  bookmarks: [],
  readingPosition: null,
  theme: "system",
  showMutashabihat: false,
  fontScale: 100,
});

let installerInstance: V2OfflineInstaller | null = null;
let hydratingReleaseId: string | null = null;
let mediaLoaded = false;
let adoptNextActivation = false;
let personalChannel: BroadcastChannel | null = null;

function notifyPersonalUpdated(): void {
  try {
    personalChannel?.postMessage({ kind: "personal_updated" });
  } catch {
    /* Cross-tab sync is best-effort. */
  }
}

export function getV2Installer(): V2OfflineInstaller {
  if (!installerInstance) {
    defaultFontManager.setAssetCacheName(V2_ASSET_CACHE);
    const isNativeBundled =
      V2_BUNDLED_CONTENT && Boolean(android()) && V2_CONTENT_BASE.startsWith("/");
    installerInstance = new V2OfflineInstaller({
      clientMode: CLIENT_MODE,
      contentBaseUrl: V2_CONTENT_BASE,
      channelPath: V2_CHANNEL_PATH,
      manifestPath: V2_MANIFEST_PATH || undefined,
      dbName: V2_DB_NAME,
      assetCacheName: V2_ASSET_CACHE,
      lockName: `${V2_DB_NAME}-install`,
      broadcastChannelName: `${V2_DB_NAME}-tabs`,
      serviceWorkerUrl: "/sw.js",
      requireServiceWorkerShell:
        typeof window !== "undefined" && !import.meta.env.DEV && !android(),
      bundledLocalContent: isNativeBundled,
    });
    installerInstance.subscribe((snap) => {
      v2InstallState.set(snap);
      if (!snap.activeReleaseId) return;
      const pinned = get(v2PinnedReleaseId);
      if (!pinned) {
        void hydrateV2Provider(snap.activeReleaseId, false);
      } else if (snap.activeReleaseId === pinned) {
        v2PendingReleaseId.set(null);
      } else if (adoptNextActivation) {
        adoptNextActivation = false;
        v2PendingReleaseId.set(null);
        void hydrateV2Provider(snap.activeReleaseId, true);
      } else {
        // Keep this open tab safely pinned to its leased immutable release until reload or explicit switch!
        v2PendingReleaseId.set(snap.activeReleaseId);
      }
    });
  }
  return installerInstance;
}

export async function loadLocalMedia(): Promise<LocalMediaCatalog> {
  if (mediaLoaded) return get(v2Media);
  if (typeof fetch === "undefined") return EMPTY_MEDIA;
  try {
    const res = await fetch("/local-media/catalog.json", {
      credentials: "omit",
      redirect: "error",
    });
    if (res.ok) {
      const data = (await res.json()) as LocalMediaCatalog;
      mediaLoaded = true;
      v2Media.set(data);
      return data;
    }
  } catch {
    /* Reading and search remain fully functional offline without optional media. */
  }
  return get(v2Media);
}

export async function loadV2PersonalData(): Promise<V2PersonalState> {
  if (typeof indexedDB === "undefined") return get(v2Personal);
  try {
    const [schemaVer, favs, favStations, bms, pos, savedTheme, showMut, scale] = await Promise.all([
      getPersonal<number>("personalSchemaVersion", V2_DB_NAME),
      getPersonal<string[]>("favorites", V2_DB_NAME),
      getPersonal<number[]>("favoriteStations", V2_DB_NAME),
      getPersonal<V2Bookmark[]>("bookmarks", V2_DB_NAME),
      getPersonal<V2ReadingPosition>("readingPosition", V2_DB_NAME),
      getPersonal<"light" | "dark" | "system">("theme", V2_DB_NAME),
      getPersonal<boolean>("showMutashabihat", V2_DB_NAME),
      getPersonal<number>("fontScale", V2_DB_NAME),
    ]);
    if (schemaVer === undefined) {
      await setPersonal("personalSchemaVersion", PERSONAL_SCHEMA_VERSION, V2_DB_NAME).catch(() => {});
    }
    let readingPosition: V2ReadingPosition | null = pos ?? null;
    // Non-destructive one-time read-only fallback for production `fathaker-reading-page` ONLY when unset (`pos === undefined`).
    // Explicitly cleared (`pos === null`) or updated positions are NEVER resurrected by localStorage!
    if (pos === undefined && typeof localStorage !== "undefined") {
      const legacyPage = Number(localStorage.getItem("fathaker-reading-page"));
      if (Number.isInteger(legacyPage) && legacyPage >= 1 && legacyPage <= 604) {
        readingPosition = {
          page: legacyPage,
          verseKey: null,
          mode: "printed",
          updatedAt: Date.now(),
        };
        await mutatePersonal<V2ReadingPosition | null>(
          "readingPosition",
          (existing) => (existing !== undefined ? existing : readingPosition),
          V2_DB_NAME,
        ).catch(() => {});
      }
    }
    const rawTheme =
      savedTheme !== undefined
        ? savedTheme
        : typeof localStorage !== "undefined"
          ? localStorage.getItem("fathaker-theme")
          : null;
    const theme: "light" | "dark" | "system" =
      rawTheme === "light" || rawTheme === "dark" || rawTheme === "system" ? rawTheme : "system";
    const validScale = [85, 100, 115, 130, 150].includes(Number(scale)) ? Number(scale) : 100;
    const next: V2PersonalState = {
      loaded: true,
      personalSchemaVersion: schemaVer ?? PERSONAL_SCHEMA_VERSION,
      favoriteAyahs: Array.isArray(favs) ? favs : [],
      favoriteStations: Array.isArray(favStations) ? favStations : [],
      bookmarks: Array.isArray(bms) ? bms : [],
      readingPosition,
      theme,
      showMutashabihat: Boolean(showMut),
      fontScale: validScale,
    };
    v2Personal.set(next);
    return next;
  } catch {
    return get(v2Personal);
  }
}

export async function setV2Theme(value: string): Promise<void> {
  const normalized: "light" | "dark" | "system" =
    value === "light" || value === "dark" || value === "system" ? value : "system";
  await mutatePersonal<"light" | "dark" | "system">("theme", () => normalized, V2_DB_NAME).catch(
    () => {},
  );
  v2Personal.update((cur) => ({ ...cur, loaded: true, theme: normalized }));
  notifyPersonalUpdated();
}

export async function getV2Theme(): Promise<string | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  return getPersonal<string>("theme", V2_DB_NAME).catch(() => undefined);
}

/** The V1 list on this origin, which holds slugs. */
function v1FavoriteSlugs(): string[] {
  try {
    const slugs: unknown = JSON.parse(localStorage.getItem("fathaker_liked_radios") ?? "[]");
    return Array.isArray(slugs) ? slugs.filter((slug) => typeof slug === "string") : [];
  } catch {
    return [];
  }
}
/**
 * The station a V1 slug meant. The signed catalog comes first: it also knows stations that are disabled
 * now, and is not misled by a new station that took over an old address.
 */
function stationOfSlug(stations: Array<{ id: number; slug: string }>) {
  const ids = new Map([...stations, ...(get(v2RadioCatalog)?.stations ?? [])].map((s) => [s.slug, s.id]));
  return (slug: string) => ids.get(slug);
}

export async function loadV2FavoriteStations(stations: Array<{ id: number; slug: string }>): Promise<number[]> {
  const ids = await loadFavorites(V2_DB_NAME, v1FavoriteSlugs(), stationOfSlug(stations)).catch(() => []);
  v2Personal.update((cur) => ({ ...cur, loaded: true, favoriteStations: ids }));
  return ids;
}

export async function toggleV2FavoriteStation(id: number): Promise<number[]> {
  const nextIds = await toggleFavorite(V2_DB_NAME, id, {
    recordLike: Boolean(radioApi()),
    v1Slugs: v1FavoriteSlugs(),
    idOf: stationOfSlug([]),
  });
  v2Personal.update((cur) => ({ ...cur, loaded: true, favoriteStations: nextIds }));
  radioChanged();
  radioSync?.soon();
  return nextIds;
}

let radioSync: RadioSync | null = null;
let radioLoads = 0;
let radioShown = 0;

async function loadRadio(): Promise<void> {
  // Off means the signed catalog. What an earlier build stored is neither shown nor touched.
  if (!radioApi() || typeof indexedDB === "undefined") return v2RadioState.set(EMPTY_RADIO_STATE);
  const load = ++radioLoads;
  try {
    const state = await loadRadioState(V2_DB_NAME);
    if (load < radioShown) return; // a later read was faster
    radioShown = load;
    v2RadioState.set(state);
  } catch {
    // Keep what is shown. The signed catalog works without any of this.
    v2RadioState.update((state) => state ?? EMPTY_RADIO_STATE);
  }
}

function radioChanged(): void {
  void loadRadio();
  notifyPersonalUpdated();
}

/** Resolves when the attempt is over, whatever its result. */
export async function syncV2Radio(reason: SyncReason): Promise<void> {
  await radioSync?.request(reason);
  await loadRadio();
}

/**
 * Count one opening of a station page. Kept in the database until the server has confirmed it.
 * Without live radio nothing is recorded, because nothing would ever deliver it.
 */
export async function recordV2StationView(stationId: number): Promise<void> {
  if (!radioApi() || typeof indexedDB === "undefined") return;
  const doc = document as Document & { prerendering?: boolean };
  // The browser may render a page ahead of time that the user then never opens.
  if (doc.prerendering) {
    await new Promise((resolve) => doc.addEventListener("prerenderingchange", resolve, { once: true }));
  }
  try {
    await queueView(V2_DB_NAME, stationId);
  } catch (err) {
    // No storage, or the station's number is full. The page works, and what was stored before is unchanged.
    console.warn("This view was not recorded.", err);
    return;
  }
  radioChanged();
  radioSync?.soon();
}

export async function toggleFavoriteAyah(verseKey: string): Promise<boolean> {
  const since = permit();
  let added = false;
  const nextFavs = await mutatePersonal<string[]>(
    "favorites",
    (existing) => {
      const list = Array.isArray(existing) ? existing : [];
      if (list.includes(verseKey)) {
        added = false;
        return list.filter((k) => k !== verseKey);
      }
      added = true;
      return [...list, verseKey];
    },
    V2_DB_NAME,
  );
  v2Personal.update((cur) => ({ ...cur, loaded: true, favoriteAyahs: nextFavs }));
  notifyPersonalUpdated();
  track("ayah_favorite", { change: added ? "added" : "removed" }, { permit: since });
  return added;
}

export async function saveV2Bookmark(
  pos: CanonicalReadingPosition,
  surahName?: string,
): Promise<V2Bookmark> {
  const since = permit();
  const entry: V2Bookmark = {
    verseKey: pos.verseKey || `page:${pos.page}`,
    page: pos.page,
    surahName,
    savedAt: Date.now(),
  };
  const nextBms = await mutatePersonal<V2Bookmark[]>(
    "bookmarks",
    (existing) => {
      const list = Array.isArray(existing) ? existing : [];
      return [entry, ...list.filter((b) => b.verseKey !== entry.verseKey)].slice(0, 60);
    },
    V2_DB_NAME,
  );
  v2Personal.update((cur) => ({ ...cur, loaded: true, bookmarks: nextBms }));
  notifyPersonalUpdated();
  track("bookmark", { change: "added" }, { permit: since });
  return entry;
}

export async function removeV2Bookmark(verseKey: string): Promise<void> {
  const since = permit();
  const nextBms = await mutatePersonal<V2Bookmark[]>(
    "bookmarks",
    (existing) => (Array.isArray(existing) ? existing.filter((b) => b.verseKey !== verseKey) : []),
    V2_DB_NAME,
  );
  v2Personal.update((cur) => ({ ...cur, loaded: true, bookmarks: nextBms }));
  notifyPersonalUpdated();
  track("bookmark", { change: "removed" }, { permit: since });
}

export async function setV2ReaderPreference(
  key: "showMutashabihat" | "fontScale",
  value: boolean | number,
): Promise<void> {
  await mutatePersonal<boolean | number>(key, () => value, V2_DB_NAME);
  v2Personal.update((cur) => ({ ...cur, loaded: true, [key]: value }));
  notifyPersonalUpdated();
}

export async function updateV2ReadingPosition(
  pos: CanonicalReadingPosition,
): Promise<void> {
  const nextPos: V2ReadingPosition = {
    page: pos.page,
    verseKey: pos.verseKey ?? null,
    mode: pos.mode,
    updatedAt: Date.now(),
  };
  await mutatePersonal<V2ReadingPosition | null>("readingPosition", () => nextPos, V2_DB_NAME);
  v2Personal.update((cur) => ({ ...cur, loaded: true, readingPosition: nextPos }));
  notifyPersonalUpdated();
  try {
    localStorage.setItem("fathaker-reading-page", String(pos.page));
  } catch {
    /* IndexedDB is authoritative. */
  }
}

export async function clearV2ReadingPosition(): Promise<void> {
  await mutatePersonal<V2ReadingPosition | null>("readingPosition", () => null, V2_DB_NAME);
  v2Personal.update((cur) => ({ ...cur, loaded: true, readingPosition: null }));
  notifyPersonalUpdated();
}

export async function hydrateV2Provider(
  releaseId: string,
  forceReload = false,
): Promise<ExtendedOfflineMushafProvider | null> {
  const existing = get(v2Provider);
  if (
    existing &&
    !forceReload &&
    (await existing.getPinnedReleaseId().catch(() => null)) === releaseId
  ) {
    v2PinnedReleaseId.set(releaseId);
    return existing;
  }
  if (hydratingReleaseId === releaseId && !forceReload) {
    return existing;
  }
  hydratingReleaseId = releaseId;
  try {
    const next = createOfflineMushafDataProvider({
      dbName: V2_DB_NAME,
      contentBaseUrl: V2_CONTENT_BASE,
      releaseId,
      clientMode: CLIENT_MODE,
    });
    const [, nav, manifest, radio, attr] = await Promise.all([
      next.getManifest(),
      next.getNavigation(),
      next.getRawManifestV2(),
      next.getRadioCatalog(),
      next.getSourceAttribution(),
      loadLocalMedia(),
    ]);
    v2Navigation.set(nav);
    v2Manifest.set(manifest);
    v2RadioCatalog.set(radio);
    v2Attribution.set(attr);
    v2Provider.set(next);
    v2PinnedReleaseId.set(releaseId);
    if (get(v2PendingReleaseId) === releaseId) {
      v2PendingReleaseId.set(null);
    }
    // Dispose old provider lease ONLY AFTER the new provider has acquired its own lease!
    if (existing) {
      await existing.dispose().catch(() => {});
    }
    // Warm core offline fonts in the background so Search, Mutashabihat, and Mushaf
    // render canonical Uthmanic Hafs and Digital Khatt V2 immediately without flicker.
    const fontUrls = next.getFontAssetUrls();
    void defaultFontManager.ensureUthmanicHafs(fontUrls).catch(() => {});
    void defaultFontManager.ensureDigitalKhatt(fontUrls).catch(() => {});
    void defaultFontManager.ensureHeaders(fontUrls).catch(() => {});
    return next;
  } catch {
    return null;
  } finally {
    if (hydratingReleaseId === releaseId) {
      hydratingReleaseId = null;
    }
  }
}

export async function adoptActiveV2Release(): Promise<ExtendedOfflineMushafProvider | null> {
  const snap = await getV2Installer().reconcile();
  if (!snap.activeReleaseId) return null;
  v2PendingReleaseId.set(null);
  return hydrateV2Provider(snap.activeReleaseId, true);
}

export async function rollbackV2(): Promise<{
  ok: boolean;
  activeReleaseId: string | null;
  rolledBackFrom: string | null;
  durationMs: number;
  error?: string;
}> {
  adoptNextActivation = true;
  try {
    const res = await getV2Installer().rollbackToPreviousRelease();
    if (res.ok && res.activeReleaseId) {
      await hydrateV2Provider(res.activeReleaseId, true);
    }
    return res;
  } finally {
    adoptNextActivation = false;
  }
}

export async function verifyAndRepairV2(options: {
  manifestPath?: string;
  channelPath?: string;
  allowOfflineRollback?: boolean;
} = {}) {
  adoptNextActivation = true;
  try {
    const res = await getV2Installer().verifyAndRepair(options);
    if (res.snapshot.activeReleaseId) {
      await hydrateV2Provider(res.snapshot.activeReleaseId, true);
    }
    return res;
  } finally {
    adoptNextActivation = false;
  }
}

export async function runV2GarbageCollection(options: {
  leaseTtlMs?: number;
  includePreviousRelease?: boolean;
} = {}) {
  return gcUnreferencedPacks({
    dbName: V2_DB_NAME,
    assetCacheName: V2_ASSET_CACHE,
    contentBaseUrl: V2_CONTENT_BASE,
    leaseTtlMs: options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS,
    includePreviousRelease: options.includePreviousRelease ?? false,
  });
}

export function observeV2Tabs(): () => void {
  if (typeof window === "undefined") return () => {};
  const installer = getV2Installer();
  void loadV2PersonalData();
  void loadLocalMedia();
  void loadRadio();
  const stopTabs = installer.observeTabs();
  if (radioApi()) {
    radioSync = new RadioSync({ api: radioApi(), dbName: V2_DB_NAME, onChange: radioChanged });
    void radioSync.request("start");
  }
  const online = () => void radioSync?.request("online");
  const visible = () => {
    if (!document.hidden) void radioSync?.request("visible");
  };
  window.addEventListener("online", online);
  document.addEventListener("visibilitychange", visible);

  if (typeof BroadcastChannel !== "undefined") {
    personalChannel = new BroadcastChannel(`${V2_DB_NAME}-personal`);
    personalChannel.onmessage = ({ data }) => {
      if (data?.kind === "personal_updated") {
        void loadV2PersonalData();
        void loadRadio();
      }
    };
  }

  // Expose controlled diagnostic hook for automated qualification in private dev builds only
  if (IS_PRIVATE_PREVIEW) {
    (window as unknown as Record<string, unknown>).__FATHAKER_V2_PRODUCT__ = {
      installer,
      getProvider: () => get(v2Provider),
      getInstallState: () => get(v2InstallState),
      getPinnedReleaseId: () => get(v2PinnedReleaseId),
      getPendingReleaseId: () => get(v2PendingReleaseId),
      getPersonal: () => get(v2Personal),
      loadPersonalData: () => loadV2PersonalData(),
      toggleFavoriteAyah: (vk: string) => toggleFavoriteAyah(vk),
      saveBookmark: (pos: CanonicalReadingPosition, surahName?: string) => saveV2Bookmark(pos, surahName),
      removeBookmark: (vk: string) => removeV2Bookmark(vk),
      loadFavoriteStations: (stations: Array<{ id: number; slug: string }>) => loadV2FavoriteStations(stations),
      toggleFavoriteStation: (id: number) => toggleV2FavoriteStation(id),
      getRadioState: () => get(v2RadioState) ?? EMPTY_RADIO_STATE,
      syncRadio: (reason: SyncReason) => syncV2Radio(reason),
      setReaderPreference: (key: "showMutashabihat" | "fontScale", value: boolean | number) =>
        setV2ReaderPreference(key, value),
      clearReadingPosition: () => clearV2ReadingPosition(),
      adoptActiveRelease: () => adoptActiveV2Release(),
      hydrateProvider: (releaseId: string, forceReload = true) => hydrateV2Provider(releaseId, forceReload),
      rollback: () => rollbackV2(),
      verifyAndRepair: (opts?: Parameters<typeof verifyAndRepairV2>[0]) => verifyAndRepairV2(opts),
      runGc: (
        opts?: Parameters<typeof runV2GarbageCollection>[0] & {
          expectedLockOwnerId?: string;
          beforeAssetDelete?: (pathname: string) => Promise<void>;
        },
      ) =>
        gcUnreferencedPacks({
          dbName: V2_DB_NAME,
          assetCacheName: V2_ASSET_CACHE,
          contentBaseUrl: V2_CONTENT_BASE,
          leaseTtlMs: opts?.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS,
          includePreviousRelease: opts?.includePreviousRelease ?? false,
          expectedLockOwnerId: opts?.expectedLockOwnerId,
          beforeAssetDelete: opts?.beforeAssetDelete,
        }),
      acquireFallbackLock: (ownerId: string, ttlMs?: number) =>
        acquireInstallerLock(ownerId, { dbName: V2_DB_NAME, ttlMs }),
      releaseFallbackLock: (ownerId: string) => releaseInstallerLock(ownerId, V2_DB_NAME),
      commitActiveReleaseFenced: (
        releaseId: string,
        expectedCurrentActiveId: string | undefined,
        expectedLockOwnerId: string,
      ) =>
        commitActiveRelease(releaseId, expectedCurrentActiveId, new AbortController().signal, {
          dbName: V2_DB_NAME,
          preservePrevious: true,
          ignorePaused: true,
          expectedLockOwnerId,
        }),
      listClientLeases: (ttlMs?: number) => listActiveClientLeases(V2_DB_NAME, ttlMs),
      getChannelTrustState: (channel = V2_CHANNEL_PATH.replace(/^channels\//, "").replace(/\.json$/, "")) =>
        getChannelTrustState(channel, V2_DB_NAME),
      dbName: V2_DB_NAME,
      assetCacheName: V2_ASSET_CACHE,
      clientMode: CLIENT_MODE,
    };
  }
  return () => {
    stopTabs();
    radioSync?.stop();
    radioSync = null;
    window.removeEventListener("online", online);
    document.removeEventListener("visibilitychange", visible);
    personalChannel?.close();
    personalChannel = null;
  };
}

export async function refreshV2(): Promise<void> {
  if (typeof window === "undefined") return;
  const installer = getV2Installer();
  await loadV2PersonalData();
  void loadLocalMedia();
  const current = await installer.reconcile();
  if (current.activeReleaseId && !get(v2PinnedReleaseId)) {
    await hydrateV2Provider(current.activeReleaseId, false);
  }
  if (navigator.onLine || !current.readyOffline || (V2_BUNDLED_CONTENT && Boolean(android()))) {
    const snap = await installer.installOrUpdate();
    if (snap.activeReleaseId && !get(v2PinnedReleaseId)) {
      await hydrateV2Provider(snap.activeReleaseId, false);
    }
  }
}

export async function pauseV2(): Promise<void> {
  await getV2Installer().pause();
}

export async function resumeV2(): Promise<void> {
  adoptNextActivation = true;
  try {
    const snap = await getV2Installer().resume();
    if (snap.activeReleaseId) {
      await hydrateV2Provider(snap.activeReleaseId, true);
    }
  } finally {
    adoptNextActivation = false;
  }
}

/**
 * Resolve the primary legacy audio URL for a canonical ayah (`numberInCorpus`: 1..6236).
 * Preserves all 18,708 legacy audio associations without modifying canonical Quran packs.
 */
export function resolveAyahAudioUrl(
  numberInCorpus: number,
  media: LocalMediaCatalog = get(v2Media),
): string | undefined {
  if (!Number.isInteger(numberInCorpus) || numberInCorpus < 1 || numberInCorpus > 6236) {
    return undefined;
  }
  const explicitIds = media.verseAudio?.[String(numberInCorpus)];
  if (explicitIds && explicitIds.length > 0) {
    for (const id of explicitIds) {
      if (media.audio[id]) return media.audio[id];
    }
  }
  // Canonical 1:3 legacy audio association ordering (verified across all 6,236 ayahs = 18,708 links)
  const primaryId = (numberInCorpus - 1) * 3 + 1;
  return media.audio[primaryId] ?? media.audio[primaryId + 1] ?? media.audio[primaryId + 2];
}

/**
 * Play a canonical ayah (and optionally queue subsequent ayahs in the same surah/page)
 * using the existing unified persistent AudioPlayer (`playback.ts`).
 */
export function playCanonicalAyah(
  ayah: Pick<ReaderAyahMeta, "verseKey" | "surahNumber" | "surahName" | "numberInSurah" | "numberInCorpus">,
  queue?: Array<
    Pick<ReaderAyahMeta, "verseKey" | "surahNumber" | "surahName" | "numberInSurah" | "numberInCorpus">
  >,
): void {
  const media = get(v2Media);
  const items = queue && queue.length > 0 ? queue : [ayah];
  const tracks: Track[] = items.map((item) => ({
    key: `verse-v2-${item.verseKey}`,
    mode: "recording",
    title: `${item.surahName} · آية ${digits(item.numberInSurah)}`,
    url: resolveAyahAudioUrl(item.numberInCorpus, media),
  }));
  play(tracks);
}

/**
 * Play an entire Surah starting from its first ayah through the persistent AudioPlayer.
 */
export async function playCanonicalSurah(surahNumber: number): Promise<void> {
  const nav = get(v2Navigation);
  const media = get(v2Media);
  if (!nav) return;
  const surah = nav.surahs.find((s) => s.number === surahNumber);
  if (!surah) return;

  // Compute starting corpus number deterministically from canonical Surah verse counts
  let startCorpus = 1;
  for (const s of nav.surahs) {
    if (s.number === surahNumber) break;
    startCorpus += s.versesCount;
  }

  const tracks: Track[] = [];
  for (let i = 0; i < surah.versesCount; i++) {
    const ayahNum = i + 1;
    const corpusNum = startCorpus + i;
    tracks.push({
      key: `verse-v2-${surahNumber}:${ayahNum}`,
      mode: "recording",
      title: `${surah.nameArabic} · آية ${digits(ayahNum)}`,
      url: resolveAyahAudioUrl(corpusNum, media),
    });
  }
  play(tracks);
}
