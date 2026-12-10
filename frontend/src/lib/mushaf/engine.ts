/**
 * Pure domain logic for the Fathaker V2 Mushaf Reader & Advanced Digital Khatt V2 fitting engine.
 *
 * Key invariants:
 * - Zero dependency on legacy 1405H page mappings.
 * - Zero whitespace-splitting for Mutashabihat highlighting (strictly canonical QuranToken identities).
 * - Never exposes QPC V2 page-font glyph codes as semantic Unicode copy text.
 * - Never activates unsafe `shr1`/`shr2`/`shrr` GPOS shrinking in stock HarfBuzz (WebView 91 safe!).
 */

import type {
  CanonicalReadingPosition,
  LineFitMetric,
  MutashabihatSpan,
  ReaderAyahMeta,
  ReaderLine,
  ReaderNavigation,
  ReaderPageData,
  ReaderToken,
} from "./types";

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function toArabicDigits(value: number | string): string {
  return String(value).replace(/\d/g, (d) => ARABIC_DIGITS[Number(d)]);
}

/**
 * Convert canonical verse key ("2:23") <-> legacy compatibility key ("S2V23").
 */
export function toLegacyVersePk(verseKey: string): string | null {
  const m = verseKey.match(/^(\d+):(\d+)$/);
  if (!m) return null;
  return `S${m[1]}V${m[2]}`;
}

export function normalizeVerseKey(input: string): string | null {
  const trimmed = input.trim();
  const canonical = trimmed.match(/^(\d{1,3}):(\d{1,3})$/);
  if (canonical) return `${Number(canonical[1])}:${Number(canonical[2])}`;
  const legacy = trimmed.match(/^S(\d{1,3})V(\d{1,3})$/i);
  if (legacy) return `${Number(legacy[1])}:${Number(legacy[2])}`;
  return null;
}

/**
 * Extract all canonical tokens on a page in strict canonical global_token_index order.
 */
export function getPageTokens(pageData: ReaderPageData): ReaderToken[] {
  const out: ReaderToken[] = [];
  for (const line of pageData.lines) {
    if (line.t === "ayah") {
      for (const tok of line.tokens) {
        out.push(tok);
      }
    }
  }
  return out;
}

/**
 * Assemble authentic semantic Unicode (`qpc_hafs`) for a selected ayah on the page.
 * NEVER reads QPC V2 glyph codes (`tok.q`). Excludes ayah-end ornaments by default.
 */
export function extractCanonicalUnicodeAyah(
  pageData: ReaderPageData,
  verseKey: string,
  options: { includeEndMarker?: boolean } = {},
): string {
  const tokens = getPageTokens(pageData).filter(
    (t) => t.vk === verseKey && (options.includeEndMarker || t.k === "w"),
  );
  return tokens.map((t) => t.h).join(" ");
}

/**
 * Assemble authentic semantic Unicode (`qpc_hafs`) for any verified contiguous range
 * of canonical tokens (`startGlobalIndex..endGlobalIndex`), excluding end markers.
 */
export function extractCanonicalUnicodeRange(
  pageData: ReaderPageData,
  startGlobalIndex: number,
  endGlobalIndex: number,
): { text: string; tokens: ReaderToken[] } {
  const lo = Math.min(startGlobalIndex, endGlobalIndex);
  const hi = Math.max(startGlobalIndex, endGlobalIndex);
  const selected = getPageTokens(pageData).filter(
    (t) => t.k === "w" && t.g >= lo && t.g <= hi,
  );
  return {
    text: selected.map((t) => t.h).join(" "),
    tokens: selected,
  };
}

/**
 * Resolve all canonical Mutashabihat spans covering a specific canonical token.
 * Strictly ignores end markers (`token.k !== "w"`) and derives hits exclusively from
 * canonical word positions (`wordFrom <= token.w <= wordTo`).
 */
export function getTokenMutashabihatSpans(
  pageData: ReaderPageData,
  token: ReaderToken,
): MutashabihatSpan[] {
  if (token.k !== "w") return [];
  const spans = pageData.mutashabihat[token.vk];
  if (!spans || spans.length === 0) return [];
  return spans.filter((s) => token.w >= s.wordFrom && token.w <= s.wordTo);
}

/**
 * Retrieve all distinct Mutashabihat spans on a canonical ayah.
 */
export function getAyahMutashabihatSpans(
  pageData: ReaderPageData,
  verseKey: string,
): MutashabihatSpan[] {
  return pageData.mutashabihat[verseKey] ?? [];
}

/**
 * Format codepoints of a token script string for technical inspection (e.g. QPC V2 research mode).
 */
export function formatCodePoints(text: string | undefined): string {
  if (!text) return "—";
  return [...text]
    .map((ch) => `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`)
    .join(" ");
}

/**
 * Strict page-font verification for private QPC V2 research renderer:
 * rejects mismatched page fonts rather than silently rendering gibberish glyphs.
 */
export function assertQpcPageFontMatches(
  requestedPage: number,
  loadedFontPage: number | null | undefined,
): void {
  if (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > 604) {
    throw new Error(`Invalid QPC V2 page number: ${requestedPage}`);
  }
  if (loadedFontPage !== requestedPage) {
    throw new Error(
      `QPC V2 page font mismatch rejected: page ${requestedPage} cannot render with page font ${String(loadedFontPage)}.`,
    );
  }
}

/**
 * Group page lines into Surah-scoped canonical Ayahs for Flexible Unicode responsive flow.
 * Preserves decorative Surah headings and Basmallah banners without treating them as ayahs.
 */
export interface FlexibleAyahBlock {
  ayah: ReaderAyahMeta;
  tokens: ReaderToken[];
  showSurahHeader: boolean;
  surahHeaderLigature: string | null;
  showBasmallah: boolean;
}

export function buildFlexibleBlocksFromPage(
  pageData: ReaderPageData,
  navigation?: ReaderNavigation | null,
): FlexibleAyahBlock[] {
  const tokensByVk = new Map<string, ReaderToken[]>();
  const surahHeadingShown = new Set<number>();
  const basmallahShownForSurah = new Set<number>();

  let lastSurahHeading: number | null = null;
  for (const line of pageData.lines) {
    if (line.t === "surah_name") {
      surahHeadingShown.add(line.surahNumber);
      lastSurahHeading = line.surahNumber;
    } else if (line.t === "basmallah" && lastSurahHeading !== null) {
      basmallahShownForSurah.add(lastSurahHeading);
    } else if (line.t === "ayah") {
      for (const tok of line.tokens) {
        const list = tokensByVk.get(tok.vk) ?? [];
        list.push(tok);
        tokensByVk.set(tok.vk, list);
      }
    }
  }

  const emittedSurahHeader = new Set<number>();
  const surahLigByNum = new Map<number, string | null>();
  for (const s of pageData.surahs) {
    surahLigByNum.set(s.number, s.headerLigature);
  }
  if (navigation) {
    for (const s of navigation.surahs) {
      if (!surahLigByNum.has(s.number)) {
        surahLigByNum.set(s.number, s.headerLigature);
      }
    }
  }

  return pageData.ayahs.map((ayah) => {
    const isSurahStart =
      ayah.numberInSurah === 1 &&
      ayah.startsOnPage &&
      !emittedSurahHeader.has(ayah.surahNumber);
    if (isSurahStart) emittedSurahHeader.add(ayah.surahNumber);
    const showSurahHeader = isSurahStart && surahHeadingShown.has(ayah.surahNumber);
    const showBasmallah =
      showSurahHeader &&
      ayah.surahNumber !== 1 &&
      ayah.surahNumber !== 9 &&
      basmallahShownForSurah.has(ayah.surahNumber);

    return {
      ayah,
      tokens: tokensByVk.get(ayah.verseKey) ?? [],
      showSurahHeader,
      surahHeaderLigature: surahLigByNum.get(ayah.surahNumber) ?? null,
      showBasmallah,
    };
  });
}

/**
 * Resolve any canonical navigation destination (page, surah, ayah, division, sajda) to a target position.
 */
export function resolveCanonicalDestination(
  nav: ReaderNavigation,
  target:
    | { kind: "page"; page: number }
    | { kind: "surah"; surahNumber: number }
    | { kind: "ayah"; verseKey: string }
    | { kind: "division"; divisionType: "juz" | "hizb" | "rub" | "manzil" | "ruku"; number: number }
    | { kind: "sajda"; number: number },
): { page: number; verseKey: string | null } | null {
  if (target.kind === "page") {
    const p = Math.max(1, Math.min(nav.totalPages, Math.floor(target.page)));
    const pMeta = nav.pages[p - 1];
    return { page: p, verseKey: pMeta?.firstVerseKey ?? null };
  }
  if (target.kind === "surah") {
    const s = nav.surahs.find((x) => x.number === target.surahNumber);
    if (!s) return null;
    return { page: s.startPage, verseKey: `${s.number}:1` };
  }
  if (target.kind === "ayah") {
    const vk = normalizeVerseKey(target.verseKey);
    if (!vk) return null;
    const p = nav.ayahToPage[vk];
    if (!p) return null;
    return { page: p, verseKey: vk };
  }
  if (target.kind === "sajda") {
    const sj = nav.sajdas.find((x) => x.number === target.number);
    if (!sj) return null;
    return { page: sj.page, verseKey: sj.verseKey };
  }
  const list = nav[target.divisionType];
  const div = list?.find((x) => x.number === target.number);
  if (!div) return null;
  return { page: div.page, verseKey: div.firstVerseKey };
}

/**
 * Parse existing Fathaker URL hash contracts (`#page=N&ayah=S2V23` or `#page=50&ayah=2:282&token=2:282:5&mode=flexible`).
 * Existing numeric page-only positions map directly to the same numeric page under 1421H per owner decision.
 */
export function parseReaderHash(
  hash: string,
  nav?: ReaderNavigation | null,
): Partial<CanonicalReadingPosition> {
  const clean = hash.replace(/^#/, "").trim();
  if (!clean) return {};
  const params = new URLSearchParams(clean);
  const out: Partial<CanonicalReadingPosition> = {};

  const modeRaw = params.get("mode");
  if (modeRaw === "printed" || modeRaw === "flexible") {
    out.mode = modeRaw;
  }

  const tokenRaw = params.get("token");
  if (tokenRaw && /^\d+:\d+:\d+$/.test(tokenRaw)) {
    out.tokenLocation = tokenRaw;
    const [s, a] = tokenRaw.split(":");
    out.verseKey = `${Number(s)}:${Number(a)}`;
  }

  const ayahRaw = params.get("ayah");
  if (ayahRaw) {
    const vk = normalizeVerseKey(ayahRaw);
    if (vk) out.verseKey = vk;
  }

  const pageRaw = params.get("page") ?? clean.match(/^page[-=]?(\d+)/)?.[1] ?? null;
  if (pageRaw && /^\d+$/.test(pageRaw)) {
    const maxPages = nav?.totalPages ?? 604;
    out.page = Math.max(1, Math.min(maxPages, Number(pageRaw)));
  } else if (out.verseKey && nav?.ayahToPage[out.verseKey]) {
    out.page = nav.ayahToPage[out.verseKey];
  }

  return out;
}

export function formatReaderHash(pos: CanonicalReadingPosition): string {
  const params = new URLSearchParams();
  params.set("page", String(pos.page));
  if (pos.verseKey) {
    params.set("ayah", pos.verseKey);
  }
  if (pos.tokenLocation) {
    params.set("token", pos.tokenLocation);
  }
  if (pos.mode === "flexible") {
    params.set("mode", "flexible");
  }
  return `#${params.toString()}`;
}

/**
 * Advanced Digital Khatt V2 adaptive OpenType line-fitting algorithm.
 *
 * Verified production rules (from Desktop Chromium & Android API 31 WebView 91 qualification):
 * - NEVER activates `shr1`, `shr2`, or `shrr` (causes intra-word glyph collisions in stock HarfBuzz).
 * - Uses safe `jalt` (54 SingleSubst calligraphic swash expansions) on loose justified lines when
 *   expansion improves ink fill without exceeding the container measure.
 * - Uses uniform proportional font-size scale-fit on dense lines to prevent horizontal overflow
 *   and glyph collisions on narrow mobile viewports (320px–360px).
 * - Preserves exact fixed line boundaries and zero highlight geometry drift.
 */
export function fitDigitalKhattLine(
  rowEl: HTMLElement,
  lineNumber: number,
  isCentered: boolean,
  options: { enableJalt?: boolean; minGapPxPerWord?: number } = {},
): LineFitMetric {
  const enableJalt = options.enableJalt ?? true;
  const minGapPerWord = options.minGapPxPerWord ?? 3.0;
  const targetW = rowEl.clientWidth;
  const children = rowEl.children;
  const wordCount = children.length;

  rowEl.style.fontFeatureSettings = "normal";
  rowEl.style.fontSize = "";

  if (!targetW || wordCount <= 1 || isCentered) {
    return {
      lineNumber,
      chosen: isCentered ? "centered" : "normal",
      baseFill: 1,
      finalFill: 1,
      baseAvgGapPx: 0,
      avgGapPx: 0,
      overflowPx: Math.max(0, Math.round(rowEl.scrollWidth - targetW)),
    };
  }

  const measureChildrenInk = (): number => {
    let sum = 0;
    for (let i = 0; i < children.length; i++) {
      sum += children[i].getBoundingClientRect().width;
    }
    return sum;
  };

  const baseInk = measureChildrenInk();
  const baseGap = Math.max(0, (targetW - baseInk) / (wordCount - 1));
  const baseFill = baseInk / targetW;
  const minTotalGap = minGapPerWord * (wordCount - 1);

  if (!enableJalt) {
    if (baseInk + minTotalGap > targetW) {
      const curFs = parseFloat(getComputedStyle(rowEl).fontSize) || 18;
      const scale = Math.max(0.68, Math.min(0.99, (targetW - minTotalGap) / baseInk));
      const scaledFs = +(curFs * scale).toFixed(2);
      rowEl.style.fontSize = `${scaledFs}px`;
      const scaledInk = measureChildrenInk();
      return {
        lineNumber,
        chosen: "scale-fit",
        baseFill: +baseFill.toFixed(3),
        finalFill: +(scaledInk / targetW).toFixed(3),
        baseAvgGapPx: +baseGap.toFixed(1),
        avgGapPx: +Math.max(0, (targetW - scaledInk) / (wordCount - 1)).toFixed(1),
        overflowPx: Math.max(0, Math.round(rowEl.scrollWidth - targetW)),
        scaledFontPx: scaledFs,
      };
    }
    return {
      lineNumber,
      chosen: "basic",
      baseFill: +baseFill.toFixed(3),
      finalFill: +baseFill.toFixed(3),
      baseAvgGapPx: +baseGap.toFixed(1),
      avgGapPx: +baseGap.toFixed(1),
      overflowPx: Math.max(0, Math.round(rowEl.scrollWidth - targetW)),
    };
  }

  let chosen: LineFitMetric["chosen"] = "normal";
  let chosenInk = baseInk;
  let scaledFontPx: number | undefined;

  if (baseInk + minTotalGap > targetW) {
    // Dense line: proportional font-size scale-fit (NEVER shr1/shrr!)
    const curFs = parseFloat(getComputedStyle(rowEl).fontSize) || 18;
    const scale = Math.max(0.68, Math.min(0.99, (targetW - minTotalGap) / baseInk));
    scaledFontPx = +(curFs * scale).toFixed(2);
    rowEl.style.fontSize = `${scaledFontPx}px`;
    chosenInk = measureChildrenInk();
    // Second safety pass if rounding still caused 1-2px overflow
    if (rowEl.scrollWidth > targetW + 0.5) {
      const retryScale = (targetW - minTotalGap * 0.5) / Math.max(chosenInk, rowEl.scrollWidth);
      scaledFontPx = +(scaledFontPx * Math.max(0.85, Math.min(0.99, retryScale))).toFixed(2);
      rowEl.style.fontSize = `${scaledFontPx}px`;
      chosenInk = measureChildrenInk();
    }
    chosen = "scale-fit";
  } else if (baseFill < 0.89) {
    // Loose line: evaluate safe `jalt` (calligraphic swash expansion, zero collision risk)
    rowEl.style.fontFeatureSettings = '"jalt" 1';
    const jaltInk = measureChildrenInk();
    if (jaltInk + minTotalGap <= targetW && jaltInk > baseInk + 0.5) {
      chosen = "jalt";
      chosenInk = jaltInk;
    } else {
      rowEl.style.fontFeatureSettings = "normal";
    }
  }

  const finalGap = Math.max(0, (targetW - chosenInk) / (wordCount - 1));
  return {
    lineNumber,
    chosen,
    baseFill: +baseFill.toFixed(3),
    finalFill: +(chosenInk / targetW).toFixed(3),
    baseAvgGapPx: +baseGap.toFixed(1),
    avgGapPx: +finalGap.toFixed(1),
    overflowPx: Math.max(0, Math.round(rowEl.scrollWidth - targetW)),
    scaledFontPx,
  };
}
