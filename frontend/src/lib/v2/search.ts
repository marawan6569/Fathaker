/**
 * Schema-V2 Offline Canonical Quran Search Engine.
 *
 * Parity & Architecture:
 * - Preserves `norm-v1` as recommended default, supports explicit opt-in `norm-v2`,
 *   and supports `legacy_compat` matching (contains/prefix/suffix) for 100% legacy oracle compatibility.
 * - Matches Python `backend/quran_core/services/search.py` normalization rules character-for-character.
 * - Filters by Surah, canonical ayah range, NEW 1421H Mushaf page (derived from `mushaf-layout-1421h`,
 *   zero 1405H legacy pages!), Quran divisions (juz, hizb, rub, manzil, ruku, sajda), and Mutashabihat phrase.
 * - Respects Mutashabihat visibility fail-closed: public-eligible empty pack returns 0 phrase matches;
 *   approved or authorized private-preview packs return exact phrase occurrences.
 * - Preserves canonical result ordering (`numberInCorpus` ascending 1..6236).
 */

import type {
  MutashabihatPackV2,
  QuranCorePackV2,
  QuranScriptPackV2,
  QuranSearchPackV2,
} from "../contracts.v2.generated";
import type { PreparedReleaseIndexes } from "./db";

export type SearchProfileMode = "uthmani_folded" | "uthmani_no_tashkeel" | "legacy_compat";
export type MatchMode = "contains" | "prefix" | "suffix" | "exact";
export type LegacyMatchMode = "contains" | "prefix" | "suffix";

export interface SearchQueryV2 {
  text?: string;
  profileMode?: SearchProfileMode;
  /** Explicit algorithm version (defaults to "norm-v1"; "norm-v2" is opt-in experimental). */
  algorithmVersion?: string;
  /** Complete-ayah match semantics across all profiles (defaults to "contains"). */
  matchMode?: MatchMode;
  /** Backward-compatible alias for `matchMode`. */
  legacyMatchMode?: LegacyMatchMode;
  surah?: number;
  /** Canonical 1421H Mushaf page filter (1..604). */
  page1421h?: number;
  /** Canonical numberInCorpus inclusive range [from, to]. */
  ayahRange?: [number, number];
  juz?: number;
  hizb?: number;
  rub?: number;
  manzil?: number;
  ruku?: number;
  sajdaOnly?: boolean;
  phraseId?: number;
  /** Pagination offset into matched results (default: 0). */
  offset?: number;
  limit?: number;
}

export interface SearchHitV2 {
  numberInCorpus: number;
  verseKey: string;
  legacyVersePk: string;
  surahNumber: number;
  surahNameArabic: string;
  numberInSurah: number;
  page1421h: number;
  juz: number;
  hizb: number;
  rub: number;
  manzil: number;
  ruku: number;
  sajdaNumber: number | null;
  displayText: string;
  /** Optional legacy plain text strictly for highlight alignment in legacy_compat mode. */
  legacyPlainText?: string;
}

export interface SearchResultV2 {
  releaseId: string;
  algorithmVersion: string;
  profileMode: SearchProfileMode;
  matchMode: MatchMode;
  total: number;
  offset: number;
  hits: SearchHitV2[];
  allNumberInCorpus: number[];
  elapsedMs: number;
  mutashabihatStatus: MutashabihatPackV2["datasetStatus"];
}

export interface SearchDatasetV2 {
  releaseId: string;
  core: QuranCorePackV2;
  hafs: QuranScriptPackV2;
  search: QuranSearchPackV2;
  mutashabihat: MutashabihatPackV2;
  indexes: PreparedReleaseIndexes;
}

const QURAN_ORNAMENT_AND_FORMAT_CHARS = new Set([
  "\u06dd", // ۝
  "\u06de", // ۞
  "\u06e9", // ۩
  "\u0640", // ـ
  "\u034f", // CGJ
  "\u200c", // ZWNJ
  "\u200d", // ZWJ
  "\u200e", // LRM
  "\u200f", // RLM
  "\u06d6",
  "\u06d7",
  "\u06d8",
  "\u06d9",
  "\u06da",
  "\u06db",
  "\u06dc",
  "\u06e5",
  "\u06e6",
]);

const NFD_HAMZA_COMPOSE_PAIRS: ReadonlyArray<[string, string]> = [
  ["\u0627\u0654", "\u0623"],
  ["\u0627\u0655", "\u0625"],
  ["\u0648\u0654", "\u0624"],
  ["\u064a\u0654", "\u0626"],
  ["\u0649\u0654", "\u0626"],
];

const FOLD_MAP_V1: Record<string, string> = {
  "\u0622": "\u0627",
  "\u0623": "\u0627",
  "\u0625": "\u0627",
  "\u0671": "\u0627",
  "\u0672": "\u0627",
  "\u0673": "\u0627",
  "\u0649": "\u064a",
  "\u0629": "\u0647",
  "\u0624": "\u0648",
  "\u0626": "\u064a",
};

const COMBINING_MN_RE = /\p{Mn}/u;

export function normalizeUthmaniNoTashkeel(text: string): string {
  let s = text;
  for (const [src, dst] of NFD_HAMZA_COMPOSE_PAIRS) {
    if (s.includes(src)) s = s.split(src).join(dst);
  }
  let out = "";
  for (const ch of s) {
    if (QURAN_ORNAMENT_AND_FORMAT_CHARS.has(ch)) continue;
    if (COMBINING_MN_RE.test(ch)) continue;
    out += ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

export function normalizeUthmaniFolded(text: string, algorithmVersion: string = "norm-v1"): string {
  const plain = normalizeUthmaniNoTashkeel(text);
  let out = "";
  for (const ch of plain) {
    if (algorithmVersion === "norm-v2" && ch === "\u0621") continue;
    out += FOLD_MAP_V1[ch] ?? ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

function matchesCompleteAyah(haystack: string, needle: string, mode: MatchMode): boolean {
  if (mode === "prefix") return haystack.startsWith(needle);
  if (mode === "suffix") return haystack.endsWith(needle);
  if (mode === "exact") return haystack === needle;
  return haystack.includes(needle);
}

export interface HighlightPartV2 {
  text: string;
  kind: "" | "exact" | "normalized";
}

/**
 * Highlight matched spans in canonical `displayText` without mutating a single character.
 * Always aligns highlights to complete display words so Uthmani Arabic cursive shaping
 * is never broken mid-word. Guarantees `parts.map(p => p.text).join("") === displayText`.
 */
export function highlightV2DisplayText(
  displayText: string,
  queryText: string,
  options: {
    profileMode?: SearchProfileMode;
    algorithmVersion?: string;
    matchMode?: MatchMode;
    legacyPlainText?: string;
  } = {},
): HighlightPartV2[] {
  const rawQuery = queryText.trim();
  if (!rawQuery || !displayText) {
    return [{ text: displayText, kind: "" }];
  }

  const profileMode = options.profileMode ?? "uthmani_folded";
  const algo = options.algorithmVersion ?? "norm-v1";
  const matchMode = options.matchMode ?? "contains";

  const words = [...displayText.matchAll(/\S+/gu)].map((m) => ({
    text: m[0],
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
  if (words.length === 0) return [{ text: displayText, kind: "" }];

  const normalizeForHighlight = (s: string): string => {
    if (profileMode === "uthmani_no_tashkeel") {
      return normalizeUthmaniNoTashkeel(s);
    }
    return normalizeUthmaniFolded(s, algo);
  };

  const findMatchedWordSpans = (
    wordNorms: string[],
    needleNorm: string,
  ): Array<{ startWord: number; endWord: number }> => {
    if (!needleNorm) return [];
    // Build joined string + word index map for each character position
    let joined = "";
    const charWordIndex: number[] = [];
    for (let wi = 0; wi < wordNorms.length; wi++) {
      if (wi > 0) {
        joined += " ";
        charWordIndex.push(-1);
      }
      const w = wordNorms[wi];
      for (let ci = 0; ci < w.length; ci++) {
        joined += w[ci];
        charWordIndex.push(wi);
      }
    }

    const normMatches: Array<[number, number]> = [];
    if (matchMode === "exact") {
      if (joined === needleNorm) {
        normMatches.push([0, joined.length]);
      }
    } else if (matchMode === "prefix") {
      if (joined.startsWith(needleNorm)) {
        normMatches.push([0, needleNorm.length]);
      }
    } else if (matchMode === "suffix") {
      if (joined.endsWith(needleNorm)) {
        normMatches.push([joined.length - needleNorm.length, joined.length]);
      }
    } else {
      let from = 0;
      while (from <= joined.length - needleNorm.length) {
        const idx = joined.indexOf(needleNorm, from);
        if (idx === -1) break;
        normMatches.push([idx, idx + needleNorm.length]);
        from = idx + Math.max(1, needleNorm.length);
      }
    }

    const spans: Array<{ startWord: number; endWord: number }> = [];
    for (const [mStart, mEnd] of normMatches) {
      let startWord = -1;
      let endWord = -1;
      for (let pos = mStart; pos < mEnd; pos++) {
        const wi = charWordIndex[pos];
        if (wi >= 0) {
          if (startWord === -1) startWord = wi;
          endWord = wi;
        }
      }
      if (startWord !== -1 && endWord !== -1) {
        spans.push({ startWord, endWord });
      }
    }
    return spans;
  };

  const normalizedNeedle = normalizeForHighlight(rawQuery);
  const wordNorms = words.map((w) => normalizeForHighlight(w.text));
  let wordSpans = findMatchedWordSpans(wordNorms, normalizedNeedle);

  // Fallback for legacy_compat Imla'i spellings (e.g., "الصلاة" vs Uthmani "ٱلصَّلَوٰةَ"):
  // when word counts match between legacy plain text and canonical display text, project matched word positions.
  if (
    wordSpans.length === 0 &&
    profileMode === "legacy_compat" &&
    options.legacyPlainText
  ) {
    const legacyWords = options.legacyPlainText.trim().split(/\s+/u).filter(Boolean);
    if (legacyWords.length === words.length) {
      const legacyNeedle = rawQuery.replace(/\p{Mn}/gu, "").replace(/\s+/gu, " ").trim();
      wordSpans = findMatchedWordSpans(legacyWords, legacyNeedle);
      if (wordSpans.length === 0) {
        wordSpans = findMatchedWordSpans(
          legacyWords.map((w) => normalizeUthmaniFolded(w, "norm-v1")),
          normalizeUthmaniFolded(rawQuery, "norm-v1"),
        );
      }
    }
  }

  if (wordSpans.length === 0) {
    return [{ text: displayText, kind: "" }];
  }

  // Merge overlapping/adjacent display-offset ranges
  const ranges: Array<{ start: number; end: number }> = [];
  for (const sp of wordSpans) {
    const start = words[sp.startWord].start;
    const end = words[sp.endWord].end;
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const kind: "exact" | "normalized" = matchMode === "exact" ? "exact" : "normalized";
  const parts: HighlightPartV2[] = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) {
      parts.push({ text: displayText.slice(cursor, r.start), kind: "" });
    }
    parts.push({ text: displayText.slice(r.start, r.end), kind });
    cursor = r.end;
  }
  if (cursor < displayText.length) {
    parts.push({ text: displayText.slice(cursor), kind: "" });
  }
  return parts;
}

export function searchV2Corpus(dataset: SearchDatasetV2, query: SearchQueryV2): SearchResultV2 {
  const t0 = performance.now();
  const { core, hafs, search, mutashabihat, indexes } = dataset;

  const profileMode: SearchProfileMode = query.profileMode ?? "uthmani_folded";
  const algo = query.algorithmVersion ?? search.defaultAlgorithm ?? "norm-v1";
  const matchMode: MatchMode = query.matchMode ?? query.legacyMatchMode ?? "contains";
  const rawText = (query.text ?? "").trim();
  const offset = Math.max(0, Math.floor(query.offset ?? 0));

  const hasStructuralFilter = Boolean(
    query.surah !== undefined ||
      query.page1421h !== undefined ||
      query.ayahRange !== undefined ||
      query.juz !== undefined ||
      query.hizb !== undefined ||
      query.rub !== undefined ||
      query.manzil !== undefined ||
      query.ruku !== undefined ||
      query.sajdaOnly ||
      query.phraseId !== undefined,
  );

  if (!rawText && !hasStructuralFilter) {
    return {
      releaseId: dataset.releaseId,
      algorithmVersion: algo,
      profileMode,
      matchMode,
      total: 0,
      offset,
      hits: [],
      allNumberInCorpus: [],
      elapsedMs: +(performance.now() - t0).toFixed(2),
      mutashabihatStatus: mutashabihat.datasetStatus,
    };
  }

  // Optional 1421H page filter set
  let pageAyahSet: Set<number> | null = null;
  if (query.page1421h !== undefined) {
    const arr = indexes.pageToAyahIndices[query.page1421h] ?? [];
    pageAyahSet = new Set(arr);
  }

  // Optional Mutashabihat phrase filter set (fails closed when pack has 0 approved phrases)
  let phraseAyahSet: Set<number> | null = null;
  if (query.phraseId !== undefined) {
    const ph = mutashabihat.phrases.find((p) => p.id === query.phraseId);
    phraseAyahSet = new Set(ph ? ph.occs.map((o) => o[1]) : []);
  }

  let rangeMin = 0;
  let rangeMax = 0;
  if (query.ayahRange !== undefined) {
    rangeMin = Math.min(query.ayahRange[0], query.ayahRange[1]);
    rangeMax = Math.max(query.ayahRange[0], query.ayahRange[1]);
  }

  let normalizedNeedle = "";
  let foldedArray: string[] | undefined;
  if (rawText) {
    if (profileMode === "uthmani_no_tashkeel") {
      normalizedNeedle = normalizeUthmaniNoTashkeel(rawText);
    } else if (profileMode === "uthmani_folded") {
      normalizedNeedle = normalizeUthmaniFolded(rawText, algo);
      foldedArray =
        search.uthmaniFoldedByAlgorithm[algo] ?? search.uthmaniFoldedByAlgorithm[search.defaultAlgorithm];
    }
  }

  const surahNameByNum = new Map(core.surahs.map((s) => [s.n, s.nameArabic]));
  const matchedIndices: number[] = [];

  for (let i = 0; i < core.ayahs.length; i++) {
    const ayahIdx = i + 1;
    const tup = core.ayahs[i];
    const [sNum, , , , , juz, hizb, rub, manzil, ruku, sajdaNum] = tup;

    if (query.surah !== undefined && sNum !== query.surah) continue;
    if (pageAyahSet !== null && !pageAyahSet.has(ayahIdx)) continue;
    if (query.ayahRange !== undefined && (ayahIdx < rangeMin || ayahIdx > rangeMax)) continue;
    if (query.juz !== undefined && juz !== query.juz) continue;
    if (query.hizb !== undefined && hizb !== query.hizb) continue;
    if (query.rub !== undefined && rub !== query.rub) continue;
    if (query.manzil !== undefined && manzil !== query.manzil) continue;
    if (query.ruku !== undefined && ruku !== query.ruku) continue;
    if (query.sajdaOnly && sajdaNum === null) continue;
    if (phraseAyahSet !== null && !phraseAyahSet.has(ayahIdx)) continue;

    if (rawText) {
      if (profileMode === "legacy_compat") {
        if (!search.legacyCompat) continue;
        const disp = search.legacyCompat.display[i] ?? "";
        const plain = search.legacyCompat.plain[i] ?? "";
        if (!matchesCompleteAyah(disp, rawText, matchMode) && !matchesCompleteAyah(plain, rawText, matchMode)) {
          continue;
        }
      } else if (profileMode === "uthmani_no_tashkeel") {
        if (!normalizedNeedle) continue;
        const hay = search.uthmaniNoTashkeel[i] ?? "";
        if (!matchesCompleteAyah(hay, normalizedNeedle, matchMode)) continue;
      } else {
        if (!normalizedNeedle || !foldedArray) continue;
        const hay = foldedArray[i] ?? "";
        if (!matchesCompleteAyah(hay, normalizedNeedle, matchMode)) continue;
      }
    }

    matchedIndices.push(ayahIdx);
  }

  const limit = query.limit ?? 50;
  const startIdx = Math.min(offset, matchedIndices.length);
  const endIdx = Math.min(startIdx + limit, matchedIndices.length);
  const hits: SearchHitV2[] = [];

  for (let k = startIdx; k < endIdx; k++) {
    const ayahIdx = matchedIndices[k];
    const tup = core.ayahs[ayahIdx - 1];
    const [sNum, numInSurah, semanticWords, firstG, , juz, hizb, rub, manzil, ruku, sajdaNum] = tup;
    const words: string[] = [];
    for (let w = 0; w < semanticWords; w++) {
      words.push(hafs.tokens[firstG + w - 1]);
    }
    hits.push({
      numberInCorpus: ayahIdx,
      verseKey: `${sNum}:${numInSurah}`,
      legacyVersePk: `S${sNum}V${numInSurah}`,
      surahNumber: sNum,
      surahNameArabic: surahNameByNum.get(sNum) ?? "",
      numberInSurah: numInSurah,
      page1421h: indexes.ayahStartPage[ayahIdx] || 1,
      juz,
      hizb,
      rub,
      manzil,
      ruku,
      sajdaNumber: sajdaNum,
      displayText: words.join(" "),
      ...(profileMode === "legacy_compat" && search.legacyCompat
        ? { legacyPlainText: search.legacyCompat.plain[ayahIdx - 1] ?? "" }
        : {}),
    });
  }

  return {
    releaseId: dataset.releaseId,
    algorithmVersion: algo,
    profileMode,
    matchMode,
    total: matchedIndices.length,
    offset: startIdx,
    hits,
    allNumberInCorpus: matchedIndices,
    elapsedMs: +(performance.now() - t0).toFixed(2),
    mutashabihatStatus: mutashabihat.datasetStatus,
  };
}
