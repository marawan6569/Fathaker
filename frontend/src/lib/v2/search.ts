/**
 * Schema-V2 Offline Canonical Quran Search Engine.
 *
 * Architecture & Matching Policy:
 * - Preserves `norm-v1` as recommended default, supports explicit opt-in `norm-v2`,
 *   supports `uthmani_no_tashkeel`, and preserves `legacy_compat` for 100% historical
 *   oracle compatibility (296/296 canonical text oracles).
 * - Intelligent partial-diacritic matching on canonical Quranic text (`qpc_hafs`):
 *   - An unvocalized query letter matches that normalized base letter regardless of diacritics.
 *   - An explicitly vocalized query letter enforces its specified diacritic(s) while leaving
 *     unspecified diacritics unconstrained (order-independent per grapheme cluster).
 *   - Source-backed Quranic diacritic equivalences:
 *     - Sukun: standard Arabic sukun (U+0652) <-> KFGQPC Quranic sukun/jazm (U+06E1).
 *     - Tanween: standard (U+064B/4C/4D) <-> KFGQPC open tanween (U+0657/5E/56)
 *       <-> Unicode open tanween (U+08F0/F1/F2) <-> Iqlab tanween
 *       (fatha+U+06E2, damma+U+06E2, kasra+U+06ED).
 *     - Explicit shadda (U+0651), dagger alif (U+0670), and maddah (U+0653) are enforced when
 *       entered and unconstrained when omitted.
 *     - Non-vowel Quranic waqf/recitation marks (U+06D6..U+06DC, U+06DF, U+06E0, U+06E4, U+06EA,
 *       U+06EC) and format controls (CGJ U+034F, ZWNJ, ZWJ) never block vowel matching and
 *       remain bound to their base grapheme cluster during range extraction.
 * - Returns authoritative UTF-16 `[start, end)` `matchRanges` against `hit.displayText`
 *   so the UI highlights exact matched substrings without breaking Arabic shaping or splitting
 *   combining marks from their base letters.
 * - Preserves canonical result ordering (`numberInCorpus` ascending 1..6236) and zero cross-ayah matches.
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
export type MatchRangeMappingKind = "exact" | "word_orthographic" | "unmapped" | "none";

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
  /** Authoritative UTF-16 `[start, end)` match ranges inside `displayText`. */
  matchRanges: Array<[number, number]>;
  /** Provenance of `matchRanges` so exceptional orthographic divergences are never fabricated. */
  matchRangeMapping: MatchRangeMappingKind;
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

/** Canonical diacritic constraint bitmask flags (combining-mark-order independent). */
export const MARK_FATHA = 1 << 0;
export const MARK_KASRA = 1 << 1;
export const MARK_DAMMA = 1 << 2;
export const MARK_SUKUN = 1 << 3;
export const MARK_SHADDA = 1 << 4;
export const MARK_FATHATAN = 1 << 5;
export const MARK_DAMMATAN = 1 << 6;
export const MARK_KASRATAN = 1 << 7;
export const MARK_DAGGER_ALIF = 1 << 8;
export const MARK_MADDAH = 1 << 9;

export interface SearchUnit {
  /** Profile-normalized base character (" " for normalized internal whitespace). */
  base: string;
  /** Canonical diacritic bitmask attached to this base grapheme cluster. */
  marks: number;
  /** Inclusive UTF-16 start offset in the original source text. */
  start: number;
  /** Exclusive UTF-16 end offset in the original source text (covers base + all attached marks). */
  end: number;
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

function isWhitespaceCode(c: number): boolean {
  return (
    c === 0x20 ||
    c === 0x09 ||
    c === 0x0a ||
    c === 0x0d ||
    c === 0x0b ||
    c === 0x0c ||
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

function isCombiningMnCode(c: number, ch: string): boolean {
  // Fast path covering all Arabic & Extended-Arabic combining marks (zero regex in hot path)
  if (
    (c >= 0x064b && c <= 0x065f) ||
    c === 0x0670 ||
    (c >= 0x06d6 && c <= 0x06dc) ||
    (c >= 0x06df && c <= 0x06e4) ||
    c === 0x06e7 ||
    c === 0x06e8 ||
    (c >= 0x06ea && c <= 0x06ed) ||
    (c >= 0x0610 && c <= 0x061a) ||
    (c >= 0x08d3 && c <= 0x08e1) ||
    (c >= 0x08e3 && c <= 0x08ff)
  ) {
    return true;
  }
  if (c < 0x0300 || (c >= 0x0621 && c <= 0x064a) || c === 0x0671) {
    return false;
  }
  return COMBINING_MN_RE.test(ch);
}

function isFormatInClusterCode(c: number): boolean {
  return c === 0x034f || c === 0x200c || c === 0x200d;
}

function isTatweelCarrierMarkCode(c: number): boolean {
  // ـٔ (hamza above), ـٕ (hamza below), ـۧ (small high yeh), ـۨ (small high noon)
  return c === 0x0654 || c === 0x0655 || c === 0x06e7 || c === 0x06e8;
}

function isQuranOrnamentOrFormatCode(c: number): boolean {
  return (
    c === 0x06dd ||
    c === 0x06de ||
    c === 0x06e9 ||
    c === 0x0640 ||
    c === 0x034f ||
    c === 0x200c ||
    c === 0x200d ||
    c === 0x200e ||
    c === 0x200f ||
    (c >= 0x06d6 && c <= 0x06dc) ||
    c === 0x06e5 ||
    c === 0x06e6
  );
}

function markBitForCode(c: number): number {
  switch (c) {
    case 0x064e:
      return MARK_FATHA;
    case 0x0650:
      return MARK_KASRA;
    case 0x064f:
      return MARK_DAMMA;
    case 0x0652: // Standard Arabic sukun (also KFGQPC sifr mustadir on silent ا/و/ي)
    case 0x06e1: // KFGQPC Quranic sukun / jazm (37,148 occurrences in qpc_hafs)
      return MARK_SUKUN;
    case 0x0651:
      return MARK_SHADDA;
    case 0x064b: // Standard fathatan
    case 0x0657: // KFGQPC Hafs open/sequential fathatan (idgham/ikhfa, e.g. هُدٗى)
    case 0x08f0: // Unicode open fathatan
      return MARK_FATHATAN;
    case 0x064c: // Standard dammatan
    case 0x065e: // KFGQPC Hafs open/sequential dammatan (idgham/ikhfa, e.g. غِشَٰوَةٞ)
    case 0x08f1: // Unicode open dammatan
      return MARK_DAMMATAN;
    case 0x064d: // Standard kasratan
    case 0x0656: // KFGQPC Hafs open/sequential kasratan (idgham/ikhfa, e.g. ظُلُمَٰتٖ)
    case 0x08f2: // Unicode open kasratan
      return MARK_KASRATAN;
    case 0x0670:
      return MARK_DAGGER_ALIF;
    case 0x0653:
      return MARK_MADDAH;
    default:
      return 0;
  }
}

function composeNfdHamza(base: string, nextCode: number): string | null {
  if (nextCode === 0x0654) {
    if (base === "\u0627") return "\u0623";
    if (base === "\u0648") return "\u0624";
    if (base === "\u064a" || base === "\u0649") return "\u0626";
  } else if (nextCode === 0x0655) {
    if (base === "\u0627") return "\u0625";
  }
  return null;
}

function applyIqlabUpgrade(marks: number, hasIqlabHigh: boolean, hasIqlabLow: boolean): number {
  let out = marks;
  if (hasIqlabHigh) {
    if (out & MARK_FATHA) {
      out = (out & ~MARK_FATHA) | MARK_FATHATAN;
    } else if (out & MARK_DAMMA) {
      out = (out & ~MARK_DAMMA) | MARK_DAMMATAN;
    }
  }
  if (hasIqlabLow && out & MARK_KASRA) {
    out = (out & ~MARK_KASRA) | MARK_KASRATAN;
  }
  return out;
}

/**
 * Segment `text` into profile-normalized base units with order-independent diacritic bitmasks
 * and exact UTF-16 `[start, end)` source spans covering each base letter + all attached marks.
 *
 * Invariant verified across all 6,236 canonical `qpc_hafs` ayahs (0 diffs):
 *   `tokenizeSearchUnits(displayText, mode, algo).map(u => u.base).join("")`
 *   equals `normalizeUthmaniFolded(displayText, algo)` (or `normalizeUthmaniNoTashkeel`).
 */
export function tokenizeSearchUnits(
  text: string,
  profileMode: "uthmani_folded" | "uthmani_no_tashkeel" = "uthmani_folded",
  algorithmVersion: string = "norm-v1",
): SearchUnit[] {
  const units: SearchUnit[] = [];
  const len = text.length;
  let i = 0;
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;

  while (i < len) {
    const code = text.charCodeAt(i);
    if (isWhitespaceCode(code)) {
      if (units.length > 0) {
        if (pendingSpaceStart === -1) pendingSpaceStart = i;
        pendingSpaceEnd = i + 1;
      }
      i++;
      continue;
    }

    // Tatweel (U+0640): distinguish carrier hamza/yeh/noon clusters (بِـَٔايَٰتِ, ٱلنَّبِيِّـۧنَ)
    // from visual kashida carrying the previous letter's vowel (كـَلَّا).
    if (code === 0x0640) {
      const nextCode = i + 1 < len ? text.charCodeAt(i + 1) : 0;
      if (nextCode && isTatweelCarrierMarkCode(nextCode)) {
        i++;
        while (i < len) {
          const mc = text.charCodeAt(i);
          if (isCombiningMnCode(mc, text[i]) || isFormatInClusterCode(mc)) {
            i++;
          } else {
            break;
          }
        }
        continue;
      }
      if (
        units.length > 0 &&
        pendingSpaceStart === -1 &&
        nextCode &&
        isCombiningMnCode(nextCode, text[i + 1])
      ) {
        const prev = units[units.length - 1];
        i++;
        let hasIqlabHigh = false;
        let hasIqlabLow = false;
        while (i < len) {
          const mc = text.charCodeAt(i);
          if (isCombiningMnCode(mc, text[i])) {
            if (mc === 0x06e2) hasIqlabHigh = true;
            else if (mc === 0x06ed) hasIqlabLow = true;
            else prev.marks |= markBitForCode(mc);
            i++;
          } else if (isFormatInClusterCode(mc)) {
            i++;
          } else {
            break;
          }
        }
        prev.marks = applyIqlabUpgrade(prev.marks, hasIqlabHigh, hasIqlabLow);
        prev.end = i;
        continue;
      }
      i++;
      continue;
    }

    const ch = text[i];
    if (isQuranOrnamentOrFormatCode(code) || isCombiningMnCode(code, ch)) {
      i++;
      continue;
    }

    const start = i;
    let base = ch;
    i++;

    // Handle UTF-16 surrogate pairs cleanly if present
    if (code >= 0xd800 && code <= 0xdbff && i < len) {
      const low = text.charCodeAt(i);
      if (low >= 0xdc00 && low <= 0xdfff) {
        base += text[i];
        i++;
      }
    }

    // Optional NFD hamza composition right after base
    if (i < len) {
      const composed = composeNfdHamza(base, text.charCodeAt(i));
      if (composed !== null) {
        base = composed;
        i++;
      }
    }

    // Collect every combining mark (and embedded CGJ/ZWJ/ZWNJ) belonging to this base grapheme
    let marks = 0;
    let hasIqlabHigh = false;
    let hasIqlabLow = false;
    let end = i;
    while (i < len) {
      const mc = text.charCodeAt(i);
      if (isCombiningMnCode(mc, text[i])) {
        if (mc === 0x06e2) hasIqlabHigh = true;
        else if (mc === 0x06ed) hasIqlabLow = true;
        else marks |= markBitForCode(mc);
        i++;
        end = i;
      } else if (isFormatInClusterCode(mc)) {
        i++;
        end = i;
      } else {
        break;
      }
    }
    marks = applyIqlabUpgrade(marks, hasIqlabHigh, hasIqlabLow);

    if (profileMode === "uthmani_folded") {
      if (algorithmVersion === "norm-v2" && base === "\u0621") {
        // Standalone hamza omitted in experimental norm-v2
        continue;
      }
      base = FOLD_MAP_V1[base] ?? base;
    }

    if (pendingSpaceStart !== -1) {
      units.push({ base: " ", marks: 0, start: pendingSpaceStart, end: pendingSpaceEnd });
      pendingSpaceStart = -1;
      pendingSpaceEnd = -1;
    }
    units.push({ base, marks, start, end });
  }

  return units;
}

/**
 * Compact marks-only extraction aligned 1-to-1 with normalized base characters.
 * Used for sub-millisecond diacritic filtering across thousands of candidate ayahs.
 */
function extractUnitMarks(
  text: string,
  profileMode: "uthmani_folded" | "uthmani_no_tashkeel",
  algorithmVersion: string,
): Uint16Array {
  const units = tokenizeSearchUnits(text, profileMode, algorithmVersion);
  const arr = new Uint16Array(units.length);
  for (let i = 0; i < units.length; i++) {
    arr[i] = units[i].marks;
  }
  return arr;
}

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

function matchUnitsWithMarks(
  haystack: string,
  hayMarks: Uint16Array,
  qBase: string,
  qMarks: Uint16Array,
  mode: MatchMode,
): boolean {
  const m = qBase.length;
  const n = haystack.length;
  if (m === 0 || m > n || hayMarks.length !== n) return false;

  const marksMatchAt = (pos: number): boolean => {
    for (let j = 0; j < m; j++) {
      const qm = qMarks[j];
      if (qm !== 0 && (hayMarks[pos + j] & qm) !== qm) return false;
    }
    return true;
  };

  if (mode === "exact") {
    return n === m && haystack === qBase && marksMatchAt(0);
  }
  if (mode === "prefix") {
    return haystack.startsWith(qBase) && marksMatchAt(0);
  }
  if (mode === "suffix") {
    return haystack.endsWith(qBase) && marksMatchAt(n - m);
  }

  let from = 0;
  while (from <= n - m) {
    const idx = haystack.indexOf(qBase, from);
    if (idx === -1) return false;
    if (marksMatchAt(idx)) return true;
    from = idx + 1;
  }
  return false;
}

function findUnitMatchRanges(
  srcUnits: SearchUnit[],
  qUnits: SearchUnit[],
  mode: MatchMode,
): Array<[number, number]> {
  const m = qUnits.length;
  const n = srcUnits.length;
  if (m === 0 || m > n) return [];

  const matchesAt = (pos: number): boolean => {
    for (let j = 0; j < m; j++) {
      if (srcUnits[pos + j].base !== qUnits[j].base) return false;
      const qm = qUnits[j].marks;
      if (qm !== 0 && (srcUnits[pos + j].marks & qm) !== qm) return false;
    }
    return true;
  };

  const ranges: Array<[number, number]> = [];
  if (mode === "exact") {
    if (n === m && matchesAt(0)) {
      ranges.push([srcUnits[0].start, srcUnits[m - 1].end]);
    }
  } else if (mode === "prefix") {
    if (matchesAt(0)) {
      ranges.push([srcUnits[0].start, srcUnits[m - 1].end]);
    }
  } else if (mode === "suffix") {
    if (matchesAt(n - m)) {
      ranges.push([srcUnits[n - m].start, srcUnits[n - 1].end]);
    }
  } else {
    let pos = 0;
    while (pos <= n - m) {
      if (matchesAt(pos)) {
        ranges.push([srcUnits[pos].start, srcUnits[pos + m - 1].end]);
        pos += m;
      } else {
        pos++;
      }
    }
  }
  return ranges;
}

/**
 * Project whole-word Imla'i matches onto canonical Uthmani display words ONLY when the query
 * aligns to complete word boundaries and the word counts match 1-to-1 (e.g. "الصلاة" -> "ٱلصَّلَوٰةَ").
 * Never used as a fallback for partial-word substring matches.
 */
function findLegacyOrthographicWordRanges(
  displayText: string,
  legacyPlainText: string,
  rawQuery: string,
  matchMode: MatchMode,
): Array<[number, number]> {
  const displayWords = [...displayText.matchAll(/\S+/gu)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
  const legacyWords = legacyPlainText.trim().split(/\s+/u).filter(Boolean);
  if (displayWords.length === 0 || displayWords.length !== legacyWords.length) {
    return [];
  }

  const runWordAligned = (wordsNorm: string[], needleNorm: string): Array<[number, number]> => {
    if (!needleNorm) return [];
    let joined = "";
    const charWordIndex: number[] = [];
    const wordStartChar: number[] = [];
    const wordEndChar: number[] = [];
    for (let wi = 0; wi < wordsNorm.length; wi++) {
      if (wi > 0) {
        joined += " ";
        charWordIndex.push(-1);
      }
      wordStartChar.push(joined.length);
      const w = wordsNorm[wi];
      for (let ci = 0; ci < w.length; ci++) {
        joined += w[ci];
        charWordIndex.push(wi);
      }
      wordEndChar.push(joined.length);
    }

    const normMatches: Array<[number, number]> = [];
    if (matchMode === "exact") {
      if (joined === needleNorm) normMatches.push([0, joined.length]);
    } else if (matchMode === "prefix") {
      if (joined.startsWith(needleNorm)) normMatches.push([0, needleNorm.length]);
    } else if (matchMode === "suffix") {
      if (joined.endsWith(needleNorm)) normMatches.push([joined.length - needleNorm.length, joined.length]);
    } else {
      let from = 0;
      while (from <= joined.length - needleNorm.length) {
        const idx = joined.indexOf(needleNorm, from);
        if (idx === -1) break;
        normMatches.push([idx, idx + needleNorm.length]);
        from = idx + Math.max(1, needleNorm.length);
      }
    }

    const ranges: Array<[number, number]> = [];
    for (const [mStart, mEnd] of normMatches) {
      const startWord = charWordIndex[mStart];
      const endWord = charWordIndex[mEnd - 1];
      if (startWord < 0 || endWord < 0) continue;
      // Require exact whole-word boundaries in legacyPlainText so partial-word matches never over-highlight!
      if (mStart !== wordStartChar[startWord] || mEnd !== wordEndChar[endWord]) {
        continue;
      }
      ranges.push([displayWords[startWord].start, displayWords[endWord].end]);
    }
    return ranges;
  };

  const plainNeedle = rawQuery.replace(/\p{Mn}/gu, "").replace(/\s+/gu, " ").trim();
  const direct = runWordAligned(legacyWords, plainNeedle);
  if (direct.length > 0) return direct;

  return runWordAligned(
    legacyWords.map((w) => normalizeUthmaniFolded(w, "norm-v1")),
    normalizeUthmaniFolded(rawQuery, "norm-v1"),
  );
}

/**
 * Resolve authoritative UTF-16 `[start, end)` highlight ranges inside canonical `displayText`.
 */
export function resolveDisplayMatchRanges(
  displayText: string,
  queryText: string,
  options: {
    profileMode?: SearchProfileMode;
    algorithmVersion?: string;
    matchMode?: MatchMode;
    legacyPlainText?: string;
  } = {},
): { ranges: Array<[number, number]>; mapping: MatchRangeMappingKind } {
  const rawQuery = queryText.trim();
  if (!rawQuery || !displayText) {
    return { ranges: [], mapping: "none" };
  }

  const profileMode = options.profileMode ?? "uthmani_folded";
  const algo = options.algorithmVersion ?? "norm-v1";
  const matchMode = options.matchMode ?? "contains";

  const unitProfile: "uthmani_folded" | "uthmani_no_tashkeel" =
    profileMode === "uthmani_no_tashkeel" ? "uthmani_no_tashkeel" : "uthmani_folded";
  const unitAlgo = profileMode === "legacy_compat" ? "norm-v1" : algo;

  const qUnits = tokenizeSearchUnits(rawQuery, unitProfile, unitAlgo);
  if (qUnits.length > 0) {
    const srcUnits = tokenizeSearchUnits(displayText, unitProfile, unitAlgo);
    const exactRanges = findUnitMatchRanges(srcUnits, qUnits, matchMode);
    if (exactRanges.length > 0) {
      return { ranges: exactRanges, mapping: "exact" };
    }
  }

  // In legacy_compat, an Imla'i spelling (e.g. "الصلاة" vs Uthmani "ٱلصَّلَوٰةَ") may not map
  // character-for-character. Only project when complete word boundaries align 1-to-1;
  // otherwise return unmapped rather than fabricating an inaccurate range.
  if (profileMode === "legacy_compat" && options.legacyPlainText) {
    const wordRanges = findLegacyOrthographicWordRanges(
      displayText,
      options.legacyPlainText,
      rawQuery,
      matchMode,
    );
    if (wordRanges.length > 0) {
      return { ranges: wordRanges, mapping: "word_orthographic" };
    }
    return { ranges: [], mapping: "unmapped" };
  }

  return { ranges: [], mapping: "unmapped" };
}

export interface HighlightPartV2 {
  text: string;
  kind: "" | "exact" | "normalized";
}

/**
 * Slice canonical `displayText` using authoritative `[start, end)` ranges returned by the search engine.
 * Guarantees `parts.map(p => p.text).join("") === displayText` and never mutates any character.
 */
export function sliceHighlightParts(
  displayText: string,
  matchRanges: ReadonlyArray<[number, number]>,
  kind: "exact" | "normalized" = "normalized",
): HighlightPartV2[] {
  if (!displayText || matchRanges.length === 0) {
    return [{ text: displayText, kind: "" }];
  }

  const parts: HighlightPartV2[] = [];
  let cursor = 0;
  for (const [rawStart, rawEnd] of matchRanges) {
    const start = Math.max(cursor, Math.min(rawStart, displayText.length));
    const end = Math.max(start, Math.min(rawEnd, displayText.length));
    if (end <= start) continue;
    if (start > cursor) {
      parts.push({ text: displayText.slice(cursor, start), kind: "" });
    }
    parts.push({ text: displayText.slice(start, end), kind });
    cursor = end;
  }
  if (cursor < displayText.length) {
    parts.push({ text: displayText.slice(cursor), kind: "" });
  }
  return parts.length > 0 ? parts : [{ text: displayText, kind: "" }];
}

/**
 * Compute exact grapheme-cluster highlight parts for `displayText` without mutating a single character.
 * Guarantees `parts.map(p => p.text).join("") === displayText` and never detaches combining marks.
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
  const { ranges } = resolveDisplayMatchRanges(displayText, queryText, options);
  const kind: "exact" | "normalized" = (options.matchMode ?? "contains") === "exact" ? "exact" : "normalized";
  return sliceHighlightParts(displayText, ranges, kind);
}

// Per-dataset lazy cache of ayah display texts + diacritic bitmask arrays for fast vocalized search
interface DatasetSearchCache {
  displayTexts: Array<string | undefined>;
  marksByProfile: Map<string, Array<Uint16Array | undefined>>;
}

const datasetCaches = new WeakMap<SearchDatasetV2, DatasetSearchCache>();

function getDatasetCache(dataset: SearchDatasetV2): DatasetSearchCache {
  let cache = datasetCaches.get(dataset);
  if (!cache) {
    cache = {
      displayTexts: new Array(dataset.core.ayahs.length),
      marksByProfile: new Map(),
    };
    datasetCaches.set(dataset, cache);
  }
  return cache;
}

function getAyahDisplayText(dataset: SearchDatasetV2, cache: DatasetSearchCache, index: number): string {
  const existing = cache.displayTexts[index];
  if (existing !== undefined) return existing;
  const [, , semanticWords, firstG] = dataset.core.ayahs[index];
  const tokens = dataset.hafs.tokens;
  let joined = "";
  for (let w = 0; w < semanticWords; w++) {
    if (w > 0) joined += " ";
    joined += tokens[firstG + w - 1];
  }
  cache.displayTexts[index] = joined;
  return joined;
}

function getAyahMarks(
  dataset: SearchDatasetV2,
  cache: DatasetSearchCache,
  profileMode: "uthmani_folded" | "uthmani_no_tashkeel",
  algorithmVersion: string,
  index: number,
): Uint16Array {
  const key = `${profileMode}:${algorithmVersion}`;
  let arr = cache.marksByProfile.get(key);
  if (!arr) {
    arr = new Array(dataset.core.ayahs.length);
    cache.marksByProfile.set(key, arr);
  }
  let marks = arr[index];
  if (!marks) {
    const disp = getAyahDisplayText(dataset, cache, index);
    marks = extractUnitMarks(disp, profileMode, algorithmVersion);
    arr[index] = marks;
  }
  return marks;
}

export function searchV2Corpus(dataset: SearchDatasetV2, query: SearchQueryV2): SearchResultV2 {
  const t0 = performance.now();
  const { core, search, mutashabihat, indexes } = dataset;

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

  let pageAyahSet: Set<number> | null = null;
  if (query.page1421h !== undefined) {
    const arr = indexes.pageToAyahIndices[query.page1421h] ?? [];
    pageAyahSet = new Set(arr);
  }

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
  let queryUnits: SearchUnit[] = [];
  let queryMarks: Uint16Array | null = null;
  let queryHasMarks = false;

  if (rawText) {
    if (profileMode === "uthmani_no_tashkeel") {
      queryUnits = tokenizeSearchUnits(rawText, "uthmani_no_tashkeel", algo);
      normalizedNeedle = queryUnits.map((u) => u.base).join("");
    } else if (profileMode === "uthmani_folded") {
      queryUnits = tokenizeSearchUnits(rawText, "uthmani_folded", algo);
      normalizedNeedle = queryUnits.map((u) => u.base).join("");
      foldedArray =
        search.uthmaniFoldedByAlgorithm[algo] ?? search.uthmaniFoldedByAlgorithm[search.defaultAlgorithm];
    }
    if (queryUnits.length > 0) {
      for (let j = 0; j < queryUnits.length; j++) {
        if (queryUnits[j].marks !== 0) {
          queryHasMarks = true;
          break;
        }
      }
      if (queryHasMarks) {
        queryMarks = new Uint16Array(queryUnits.length);
        for (let j = 0; j < queryUnits.length; j++) {
          queryMarks[j] = queryUnits[j].marks;
        }
      }
    }
  }

  const cache = getDatasetCache(dataset);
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
        if (queryHasMarks && queryMarks) {
          const hayMarks = getAyahMarks(dataset, cache, "uthmani_no_tashkeel", algo, i);
          if (hayMarks.length === hay.length) {
            if (!matchUnitsWithMarks(hay, hayMarks, normalizedNeedle, queryMarks, matchMode)) continue;
          } else {
            const srcUnits = tokenizeSearchUnits(getAyahDisplayText(dataset, cache, i), "uthmani_no_tashkeel", algo);
            if (findUnitMatchRanges(srcUnits, queryUnits, matchMode).length === 0) continue;
          }
        }
      } else {
        if (!normalizedNeedle || !foldedArray) continue;
        const hay = foldedArray[i] ?? "";
        if (!matchesCompleteAyah(hay, normalizedNeedle, matchMode)) continue;
        if (queryHasMarks && queryMarks) {
          const hayMarks = getAyahMarks(dataset, cache, "uthmani_folded", algo, i);
          if (hayMarks.length === hay.length) {
            if (!matchUnitsWithMarks(hay, hayMarks, normalizedNeedle, queryMarks, matchMode)) continue;
          } else {
            const srcUnits = tokenizeSearchUnits(getAyahDisplayText(dataset, cache, i), "uthmani_folded", algo);
            if (findUnitMatchRanges(srcUnits, queryUnits, matchMode).length === 0) continue;
          }
        }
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
    const [sNum, numInSurah, , , , juz, hizb, rub, manzil, ruku, sajdaNum] = tup;
    const displayText = getAyahDisplayText(dataset, cache, ayahIdx - 1);
    const legacyPlainText =
      profileMode === "legacy_compat" && search.legacyCompat
        ? search.legacyCompat.plain[ayahIdx - 1] ?? ""
        : undefined;

    const { ranges, mapping } = rawText
      ? resolveDisplayMatchRanges(displayText, rawText, {
          profileMode,
          algorithmVersion: algo,
          matchMode,
          legacyPlainText,
        })
      : { ranges: [] as Array<[number, number]>, mapping: "none" as MatchRangeMappingKind };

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
      displayText,
      matchRanges: ranges,
      matchRangeMapping: mapping,
      ...(legacyPlainText !== undefined ? { legacyPlainText } : {}),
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
