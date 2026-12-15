/**
 * Explicit font-loading and rendering-readiness manager for the Mushaf Reader.
 *
 * Guarantees:
 * - Never silently falls back to an incompatible system Arabic font.
 * - Reports explicit readiness states (`idle`, `loading`, `ready`, `error`) with timing.
 * - Loads QPC V2 page-specific fonts strictly on demand with page-number verification,
 *   never downloading the complete 604-font collection automatically.
 */

import { assertQpcPageFontMatches } from "./engine";
import type { FontReadinessState, MushafFontAssetUrls } from "./types";

export const FONT_FAMILIES = {
  digitalKhattV2: "Fathaker-DigitalKhattV2",
  uthmanicHafsV22: "Fathaker-UthmanicHafsV22",
  surahHeader: "Fathaker-SurahHeader",
  juzHeader: "Fathaker-JuzHeader",
} as const;

export function qpcPageFontFamily(pageNumber: number): string {
  return `Fathaker-QPC-V2-P${pageNumber}`;
}

export class MushafFontManager {
  private loaded = new Map<string, { loadMs: number; pageBoundPage?: number }>();
  private inFlight = new Map<string, Promise<FontReadinessState>>();
  private failed = new Map<string, string>();
  private assetCacheName: string | null = null;

  setAssetCacheName(name: string | null): void {
    this.assetCacheName = name;
  }

  private async tryReadCachedFont(url: string): Promise<ArrayBuffer | null> {
    if (!this.assetCacheName || typeof caches === "undefined") return null;
    try {
      const cache = await caches.open(this.assetCacheName);
      const pathname = new URL(url, typeof location !== "undefined" ? location.href : "https://localhost").pathname;
      const match = (await cache.match(pathname)) ?? (await cache.match(url));
      if (!match || !match.ok) return null;
      return await match.arrayBuffer();
    } catch {
      return null;
    }
  }

  async ensureFont(
    family: string,
    url: string,
    format: "opentype" | "woff2",
    options: { pageBoundPage?: number; timeoutMs?: number } = {},
  ): Promise<FontReadinessState> {
    if (typeof window === "undefined" || typeof FontFace === "undefined") {
      return {
        status: "ready",
        family,
        errorMessage: null,
        loadMs: 0,
        pageBoundPage: options.pageBoundPage ?? null,
      };
    }

    const cached = this.loaded.get(family);
    if (cached) {
      if (options.pageBoundPage !== undefined) {
        assertQpcPageFontMatches(options.pageBoundPage, cached.pageBoundPage);
      }
      return {
        status: "ready",
        family,
        errorMessage: null,
        loadMs: cached.loadMs,
        pageBoundPage: cached.pageBoundPage ?? null,
      };
    }

    const existingPromise = this.inFlight.get(family);
    if (existingPromise) return existingPromise;

    const promise = (async (): Promise<FontReadinessState> => {
      const t0 = performance.now();
      try {
        if (!url) {
          throw new Error(`Missing font asset URL for ${family}.`);
        }
        // Prefer verified bytes already stored in Cache Storage so Capacitor Android/iOS
        // load offline fonts (including OTA-updated font hashes) even without a Service Worker.
        const cachedBytes = await this.tryReadCachedFont(url);
        const face = cachedBytes
          ? new FontFace(family, cachedBytes, { display: "block" })
          : new FontFace(family, `url("${url}") format("${format}")`, {
              display: "block",
            });
        const timeoutMs = options.timeoutMs ?? 15000;
        const loadedFace = await Promise.race([
          face.load(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Timed out loading font ${family} (${timeoutMs}ms)`)), timeoutMs),
          ),
        ]);
        document.fonts.add(loadedFace);
        await document.fonts.ready;
        const loadMs = +(performance.now() - t0).toFixed(2);
        this.loaded.set(family, { loadMs, pageBoundPage: options.pageBoundPage });
        this.failed.delete(family);
        return {
          status: "ready",
          family,
          errorMessage: null,
          loadMs,
          pageBoundPage: options.pageBoundPage ?? null,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.failed.set(family, msg);
        return {
          status: "error",
          family,
          errorMessage: msg,
          loadMs: +(performance.now() - t0).toFixed(2),
          pageBoundPage: null,
        };
      } finally {
        this.inFlight.delete(family);
      }
    })();

    this.inFlight.set(family, promise);
    return promise;
  }

  async ensureDigitalKhatt(urls: MushafFontAssetUrls): Promise<FontReadinessState> {
    const format = urls.digitalKhattV2.endsWith(".woff2") ? "woff2" : "opentype";
    return this.ensureFont(FONT_FAMILIES.digitalKhattV2, urls.digitalKhattV2, format);
  }

  async ensureUthmanicHafs(urls: MushafFontAssetUrls): Promise<FontReadinessState> {
    return this.ensureFont(FONT_FAMILIES.uthmanicHafsV22, urls.uthmanicHafsV22, "woff2");
  }

  async ensureHeaders(urls: MushafFontAssetUrls): Promise<{
    surahHeader: FontReadinessState;
    juzHeader: FontReadinessState;
  }> {
    const [surahHeader, juzHeader] = await Promise.all([
      this.ensureFont(FONT_FAMILIES.surahHeader, urls.surahHeader, "woff2"),
      this.ensureFont(FONT_FAMILIES.juzHeader, urls.juzHeader, "woff2"),
    ]);
    return { surahHeader, juzHeader };
  }

  async ensureQpcV2PageFont(
    urls: MushafFontAssetUrls,
    pageNumber: number,
  ): Promise<FontReadinessState> {
    if (!urls.qpcV2PageFontUrl) {
      return {
        status: "error",
        family: null,
        errorMessage: "QPC V2 private research page font provider is not configured.",
        loadMs: 0,
        pageBoundPage: null,
      };
    }
    const url = urls.qpcV2PageFontUrl(pageNumber);
    // Guard against mismatched page URLs (e.g. requesting p50 but given p51.woff2)
    const match = url.match(/p(\d+)\.woff2(?:\?.*)?$/i);
    if (match && Number(match[1]) !== pageNumber) {
      return {
        status: "error",
        family: null,
        errorMessage: `Rejected mismatched QPC V2 font URL (${url}) for page ${pageNumber}.`,
        loadMs: 0,
        pageBoundPage: null,
      };
    }
    const family = qpcPageFontFamily(pageNumber);
    const state = await this.ensureFont(family, url, "woff2", { pageBoundPage: pageNumber });
    if (state.status === "ready") {
      assertQpcPageFontMatches(pageNumber, state.pageBoundPage);
    }
    return state;
  }

  getLoadedState(family: string): FontReadinessState | null {
    const cached = this.loaded.get(family);
    if (!cached) return null;
    return {
      status: "ready",
      family,
      errorMessage: null,
      loadMs: cached.loadMs,
      pageBoundPage: cached.pageBoundPage ?? null,
    };
  }

  isLoaded(family: string): boolean {
    return this.loaded.has(family);
  }

  resetForTesting(): void {
    this.loaded.clear();
    this.inFlight.clear();
    this.failed.clear();
  }
}

export const defaultFontManager = new MushafFontManager();
