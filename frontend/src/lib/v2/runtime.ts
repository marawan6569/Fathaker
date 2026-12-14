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
import { digits } from "../reader";
import type { Track } from "../audio";
import { play } from "../playback";
import { android } from "../platform";
import {
  DEFAULT_V2_ASSET_CACHE,
  DEFAULT_V2_DB_NAME,
  getPersonal,
  setPersonal,
} from "./db.ts";
import {
  V2OfflineInstaller,
  type InstallerSnapshot,
} from "./installer.ts";
import type { ClientMode } from "./integrity.ts";
import {
  createOfflineMushafDataProvider,
  type ExtendedOfflineMushafProvider,
} from "./mushafProvider.ts";
import { defaultFontManager } from "../mushaf/fonts";

declare const __FATHAKER_CONTENT_SCHEMA__: string;
declare const __FATHAKER_CLIENT_MODE__: string;
declare const __FATHAKER_V2_CHANNEL__: string;
declare const __FATHAKER_V2_CONTENT_BASE__: string;
declare const __FATHAKER_V2_DB_NAME__: string;
declare const __FATHAKER_V2_ASSET_CACHE__: string;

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

export const V2_CONTENT_BASE =
  typeof __FATHAKER_V2_CONTENT_BASE__ !== "undefined"
    ? __FATHAKER_V2_CONTENT_BASE__
    : "/content-v2";

export const V2_DB_NAME =
  typeof __FATHAKER_V2_DB_NAME__ !== "undefined"
    ? __FATHAKER_V2_DB_NAME__
    : DEFAULT_V2_DB_NAME;

export const V2_ASSET_CACHE =
  typeof __FATHAKER_V2_ASSET_CACHE__ !== "undefined"
    ? __FATHAKER_V2_ASSET_CACHE__
    : DEFAULT_V2_ASSET_CACHE;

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
  favoriteAyahs: string[];
  bookmarks: V2Bookmark[];
  readingPosition: V2ReadingPosition | null;
  showMutashabihat: boolean;
  fontScale: number;
}

const INITIAL_INSTALL_SNAPSHOT: InstallerSnapshot = {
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
  updatedAt: 0,
};

export const v2InstallState = writable<InstallerSnapshot>(INITIAL_INSTALL_SNAPSHOT);
export const v2Provider = writable<ExtendedOfflineMushafProvider | null>(null);
export const v2Manifest = writable<ManifestV2 | null>(null);
export const v2Navigation = writable<ReaderNavigation | null>(null);
export const v2RadioCatalog = writable<RadioCatalogPackV2 | null>(null);
export const v2Attribution = writable<SourceAttributionPackV2 | null>(null);
export const v2Media = writable<LocalMediaCatalog>(EMPTY_MEDIA);
export const v2Personal = writable<V2PersonalState>({
  loaded: false,
  favoriteAyahs: [],
  bookmarks: [],
  readingPosition: null,
  showMutashabihat: false,
  fontScale: 100,
});

let installerInstance: V2OfflineInstaller | null = null;
let hydratingReleaseId: string | null = null;
let mediaLoaded = false;

export function getV2Installer(): V2OfflineInstaller {
  if (!installerInstance) {
    installerInstance = new V2OfflineInstaller({
      clientMode: CLIENT_MODE,
      contentBaseUrl: V2_CONTENT_BASE,
      channelPath: V2_CHANNEL_PATH,
      dbName: V2_DB_NAME,
      assetCacheName: V2_ASSET_CACHE,
      lockName: `${V2_DB_NAME}-install`,
      broadcastChannelName: `${V2_DB_NAME}-tabs`,
      serviceWorkerUrl: "/sw.js",
      requireServiceWorkerShell:
        typeof window !== "undefined" && !import.meta.env.DEV && !android(),
    });
    installerInstance.subscribe((snap) => {
      v2InstallState.set(snap);
      if (snap.activeReleaseId) {
        void hydrateV2Provider(snap.activeReleaseId, false);
      }
    });
  }
  return installerInstance;
}

export async function loadLocalMedia(): Promise<LocalMediaCatalog> {
  if (mediaLoaded) return get(v2Media);
  if (typeof fetch === "undefined") return EMPTY_MEDIA;
  try {
    const res = await fetch("/local-media/catalog.json", { credentials: "omit" });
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
    const [favs, bms, pos, showMut, scale] = await Promise.all([
      getPersonal<string[]>("favorites", V2_DB_NAME),
      getPersonal<V2Bookmark[]>("bookmarks", V2_DB_NAME),
      getPersonal<V2ReadingPosition>("readingPosition", V2_DB_NAME),
      getPersonal<boolean>("showMutashabihat", V2_DB_NAME),
      getPersonal<number>("fontScale", V2_DB_NAME),
    ]);
    let readingPosition = pos ?? null;
    // Non-destructive read-only fallback to legacy localStorage page if v2 position is unset (full migration is Phase 6B)
    if (!readingPosition && typeof localStorage !== "undefined") {
      const legacyPage = Number(localStorage.getItem("fathaker-reading-page"));
      if (Number.isInteger(legacyPage) && legacyPage >= 1 && legacyPage <= 604) {
        readingPosition = {
          page: legacyPage,
          verseKey: null,
          mode: "printed",
          updatedAt: Date.now(),
        };
      }
    }
    const validScale = [85, 100, 115, 130, 150].includes(Number(scale)) ? Number(scale) : 100;
    const next: V2PersonalState = {
      loaded: true,
      favoriteAyahs: Array.isArray(favs) ? favs : [],
      bookmarks: Array.isArray(bms) ? bms : [],
      readingPosition,
      showMutashabihat: Boolean(showMut),
      fontScale: validScale,
    };
    v2Personal.set(next);
    return next;
  } catch {
    return get(v2Personal);
  }
}

export async function toggleFavoriteAyah(verseKey: string): Promise<boolean> {
  const cur = get(v2Personal);
  const exists = cur.favoriteAyahs.includes(verseKey);
  const nextFavs = exists
    ? cur.favoriteAyahs.filter((k) => k !== verseKey)
    : [...cur.favoriteAyahs, verseKey];
  v2Personal.set({ ...cur, loaded: true, favoriteAyahs: nextFavs });
  await setPersonal("favorites", nextFavs, V2_DB_NAME);
  return !exists;
}

export async function saveV2Bookmark(
  pos: CanonicalReadingPosition,
  surahName?: string,
): Promise<V2Bookmark> {
  const cur = get(v2Personal);
  const entry: V2Bookmark = {
    verseKey: pos.verseKey || `page:${pos.page}`,
    page: pos.page,
    surahName,
    savedAt: Date.now(),
  };
  const nextBms = [
    entry,
    ...cur.bookmarks.filter((b) => b.verseKey !== entry.verseKey),
  ].slice(0, 60);
  v2Personal.set({ ...cur, loaded: true, bookmarks: nextBms });
  await setPersonal("bookmarks", nextBms, V2_DB_NAME);
  return entry;
}

export async function removeV2Bookmark(verseKey: string): Promise<void> {
  const cur = get(v2Personal);
  const nextBms = cur.bookmarks.filter((b) => b.verseKey !== verseKey);
  v2Personal.set({ ...cur, loaded: true, bookmarks: nextBms });
  await setPersonal("bookmarks", nextBms, V2_DB_NAME);
}

export async function setV2ReaderPreference(
  key: "showMutashabihat" | "fontScale",
  value: boolean | number,
): Promise<void> {
  const cur = get(v2Personal);
  const next = { ...cur, loaded: true, [key]: value };
  v2Personal.set(next);
  await setPersonal(key, value, V2_DB_NAME);
}

export async function updateV2ReadingPosition(
  pos: CanonicalReadingPosition,
): Promise<void> {
  const cur = get(v2Personal);
  const nextPos: V2ReadingPosition = {
    page: pos.page,
    verseKey: pos.verseKey ?? null,
    mode: pos.mode,
    updatedAt: Date.now(),
  };
  v2Personal.set({ ...cur, loaded: true, readingPosition: nextPos });
  await setPersonal("readingPosition", nextPos, V2_DB_NAME);
  try {
    localStorage.setItem("fathaker-reading-page", String(pos.page));
  } catch {
    /* IndexedDB is authoritative. */
  }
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
    return existing;
  }
  if (hydratingReleaseId === releaseId && !forceReload) {
    return existing;
  }
  hydratingReleaseId = releaseId;
  try {
    if (existing) {
      await existing.dispose().catch(() => {});
    }
    const next = createOfflineMushafDataProvider({
      dbName: V2_DB_NAME,
      contentBaseUrl: V2_CONTENT_BASE,
      releaseId,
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

export function observeV2Tabs(): () => void {
  if (typeof window === "undefined") return () => {};
  const installer = getV2Installer();
  void loadV2PersonalData();
  void loadLocalMedia();
  const stopTabs = installer.observeTabs();

  // Expose controlled diagnostic hook for automated qualification in private dev builds only
  if (IS_PRIVATE_PREVIEW) {
    (window as unknown as Record<string, unknown>).__FATHAKER_V2_PRODUCT__ = {
      installer,
      getProvider: () => get(v2Provider),
      getInstallState: () => get(v2InstallState),
      getPersonal: () => get(v2Personal),
      dbName: V2_DB_NAME,
      assetCacheName: V2_ASSET_CACHE,
      clientMode: CLIENT_MODE,
    };
  }
  return stopTabs;
}

export async function refreshV2(): Promise<void> {
  if (typeof window === "undefined") return;
  const installer = getV2Installer();
  await loadV2PersonalData();
  void loadLocalMedia();
  const current = await installer.reconcile();
  if (current.activeReleaseId) {
    await hydrateV2Provider(current.activeReleaseId, false);
  }
  if (navigator.onLine || !current.readyOffline) {
    const snap = await installer.installOrUpdate();
    if (snap.activeReleaseId) {
      await hydrateV2Provider(snap.activeReleaseId, false);
    }
  }
}

export async function pauseV2(): Promise<void> {
  await getV2Installer().pause();
}

export async function resumeV2(): Promise<void> {
  const snap = await getV2Installer().resume();
  if (snap.activeReleaseId) {
    await hydrateV2Provider(snap.activeReleaseId, false);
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
