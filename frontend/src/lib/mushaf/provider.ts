/**
 * Abstract MushafDataProvider implementations:
 * 1. `createHttpPreviewProvider`: private local development provider fetching static JSON chunks
 *    with in-memory page caching and zero per-token network requests.
 * 2. `createMemoryFixtureProvider`: zero-network preloaded fixture provider for unit/component tests.
 */

import type {
  MushafDataProvider,
  MushafFontAssetUrls,
  MutashabihatPhraseDetail,
  MutashabihatPhrasesBundle,
  ReaderManifest,
  ReaderNavigation,
  ReaderPageData,
} from "./types";

export interface HttpPreviewProviderOptions {
  /** Base URL for the reader contract directory (e.g. "/__mushaf-preview-data"). */
  dataBaseUrl: string;
  /** Font asset URLs (served locally in private preview; never committed to Git). */
  fontUrls: MushafFontAssetUrls;
  /** Optional custom fetch implementation (useful for tests). */
  fetchImpl?: typeof fetch;
}

export function createHttpPreviewProvider(
  options: HttpPreviewProviderOptions,
): MushafDataProvider {
  const base = options.dataBaseUrl.replace(/\/+$/, "");
  const fetcher = options.fetchImpl ?? fetch;

  let manifestPromise: Promise<ReaderManifest> | null = null;
  let navigationPromise: Promise<ReaderNavigation> | null = null;
  let phrasesPromise: Promise<MutashabihatPhrasesBundle> | null = null;
  const pageCache = new Map<number, Promise<ReaderPageData>>();

  async function fetchJson<T>(url: string): Promise<T> {
    const res = await fetcher(url, { credentials: "same-origin" });
    if (!res.ok) {
      throw new Error(`Reader data fetch failed (${res.status}) for ${url}`);
    }
    return (await res.json()) as T;
  }

  return {
    kind: "private-http-preview",

    getManifest(): Promise<ReaderManifest> {
      if (!manifestPromise) {
        manifestPromise = fetchJson<ReaderManifest>(`${base}/manifest.json`);
      }
      return manifestPromise;
    },

    getNavigation(): Promise<ReaderNavigation> {
      if (!navigationPromise) {
        navigationPromise = fetchJson<ReaderNavigation>(`${base}/navigation.json`);
      }
      return navigationPromise;
    },

    getPage(pageNumber: number): Promise<ReaderPageData> {
      const p = Math.max(1, Math.min(604, Math.floor(pageNumber)));
      let cached = pageCache.get(p);
      if (!cached) {
        cached = fetchJson<ReaderPageData>(`${base}/pages/p${p}.json`);
        pageCache.set(p, cached);
      }
      return cached;
    },

    async getMutashabihatPhrase(phraseId: number): Promise<MutashabihatPhraseDetail | null> {
      if (!phrasesPromise) {
        phrasesPromise = fetchJson<MutashabihatPhrasesBundle>(
          `${base}/mutashabihat_phrases.json`,
        );
      }
      const bundle = await phrasesPromise;
      return bundle.phrases[String(phraseId)] ?? null;
    },

    getFontAssetUrls(): MushafFontAssetUrls {
      return options.fontUrls;
    },
  };
}

export interface MemoryFixtureInput {
  manifest: ReaderManifest;
  navigation: ReaderNavigation;
  pages: Record<number, ReaderPageData>;
  mutashabihatPhrases?: MutashabihatPhrasesBundle;
  fontUrls?: MushafFontAssetUrls;
}

/**
 * Zero-network in-memory fixture provider proving the reader components operate cleanly
 * on preloaded data without any backend API or per-token network calls.
 */
export function createMemoryFixtureProvider(
  fixture: MemoryFixtureInput,
): MushafDataProvider {
  const defaultFonts: MushafFontAssetUrls = fixture.fontUrls ?? {
    digitalKhattV2: "",
    uthmanicHafsV22: "",
    surahHeader: "",
    juzHeader: "",
  };

  return {
    kind: "memory-fixture",

    async getManifest(): Promise<ReaderManifest> {
      return fixture.manifest;
    },

    async getNavigation(): Promise<ReaderNavigation> {
      return fixture.navigation;
    },

    async getPage(pageNumber: number): Promise<ReaderPageData> {
      const page = fixture.pages[pageNumber];
      if (!page) {
        throw new Error(`Fixture page ${pageNumber} not present in memory provider.`);
      }
      return page;
    },

    async getMutashabihatPhrase(phraseId: number): Promise<MutashabihatPhraseDetail | null> {
      return fixture.mutashabihatPhrases?.phrases[String(phraseId)] ?? null;
    },

    getFontAssetUrls(): MushafFontAssetUrls {
      return defaultFonts;
    },
  };
}
