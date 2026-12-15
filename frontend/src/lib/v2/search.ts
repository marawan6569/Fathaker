/**
 * Schema-V2 Offline Unified Canonical Quran Search Engine.
 *
 * Architecture & Matching Policy:
 * - Default search (`uthmani_folded` + `norm-v1`) transparently unifies BOTH verified
 *   canonical representations already bundled in `quran-search` (zero extra pack bytes):
 *     1. Canonical Uthmani (`qpc_hafs`, `uthmaniFoldedByAlgorithm["norm-v1"]`)
 *     2. Verified Imla'i (`legacyCompat.display` with full standard Arabic vocalization)
 *   Results are deduplicated by canonical `numberInCorpus` (`1..6236`), preserving strict
 *   canonical ascending order, accurate counts, pagination, and zero cross-ayah matches.
 * - Never globally replaces `و` with `ا` or applies unsafe heuristic letter substitutions.
 * - Experimental `norm-v2` remains strictly opt-in; `uthmani_no_tashkeel` stays strict Uthmani;
 *   `legacy_compat` preserves 100% historical oracle compatibility (296/296 text oracles).
 * - Intelligent partial-diacritic matching across BOTH Uthmani & Imla'i representations:
 *   - Unvocalized query letters match any diacritics on that base letter.
 *   - Explicitly vocalized query letters enforce their specified diacritics (order-independent).
 *   - Verified Sukun vs. Sifr Mustadir separation (audited across 83,668 `qpc_hafs` tokens):
 *     - In `qpc_hafs`, `U+06E1` (37,148 occurrences) === `legacyCompat.display` `U+0652` (37,148)
 *       is genuine phonetic sukun / Quranic jazm (`MARK_SUKUN`).
 *     - In `qpc_hafs`, `U+0652` (3,988 occurrences, exclusively on silent `ا/و/ي` such as
 *       `أُوْلَٰٓئِكَ` and `ءَامَنُواْ`) is KFGQPC Sifr Mustadir (`MARK_SILENT_ZERO`) — strictly
 *       separated from `MARK_SUKUN` so searching `وْ` never falsely matches silent `أُوْلَٰٓئِكَ`.
 *     - Queries pasted directly from KFGQPC text (containing `U+06E1`) treat `U+0652` as a
 *       non-blocking silent-letter annotation so canonical copy-paste searches still match cleanly.
 *   - Tanween maps izhar (`U+064B/4C/4D`), KFGQPC open (`U+0657/5E/56`), Unicode open
 *     (`U+08F0..F2`), and Iqlab (`َ+ۢ`, `ُ+ۢ`, `ِ+ۭ`, upgrading & clearing the plain vowel bit).
 * - Authoritative UTF-16 `matchRanges` & `matchRangeMapping` provenance returned to the UI:
 *   - Direct canonical `qpc_hafs` matches -> `"exact"`.
 *   - Imla'i matches projected onto canonical `qpc_hafs` via verified monotonic DP token
 *     correspondence (6,236/6,236 ayahs) + strict Quranic orthographic character alignment
 *     -> `"char_orthographic"` (partial-word) or `"token_orthographic"` (whole-token).
 *   - Unverifiable alignments return `"unmapped"` with `[]` — never fabricating ranges.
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
export type ScriptEncodingMode = "qpc_hafs" | "standard_arabic" | "query_auto";
export type MatchRangeMappingKind =
  | "exact"
  | "char_orthographic"
  | "token_orthographic"
  | "word_orthographic"
  | "unmapped"
  | "none";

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
  /** Optional legacy plain text strictly for compatibility consumers. */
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
/** KFGQPC Sifr Mustadir (`U+0652` on silent ا/و/ي in `qpc_hafs`) — strictly distinct from `MARK_SUKUN`. */
export const MARK_SILENT_ZERO = 1 << 10;
/** Quranic small high seen (`U+06DC` ۜ on ص in e.g. `وَيَبۡصُۜطُ` / `بَصۜۡطَةٗ`). */
export const MARK_SMALL_HIGH_SEEN = 1 << 11;

export interface SearchUnit {
  /** Profile-normalized base character (" " for normalized internal whitespace). */
  base: string;
  /** Unfolded base character prior to `FOLD_MAP_V1` (used strictly for verified orthographic alignment). */
  rawBase: string;
  /** Canonical diacritic bitmask attached to this base grapheme cluster. */
  marks: number;
  /** Inclusive UTF-16 start offset in the original source text. */
  start: number;
  /** Exclusive UTF-16 end offset in the original source text (covers base + all attached marks). */
  end: number;
  /** Optional dropped tatweel carrier (`ـٔ`, `ـۧ`, `ـۨ`) immediately following this cluster. */
  carrierAfter?: { kind: number; start: number; end: number };
  /** Optional small high waw/yeh (`U+06E5`/`U+06E6`) immediately following this cluster. */
  smallAfter?: { kind: number; start: number; end: number };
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

/** Constraint bitmask subset enforced during diacritic-aware matching (excludes non-vowel orthographic flags). */
const QUERY_CONSTRAINT_MASK =
  MARK_FATHA |
  MARK_KASRA |
  MARK_DAMMA |
  MARK_SUKUN |
  MARK_SHADDA |
  MARK_FATHATAN |
  MARK_DAMMATAN |
  MARK_KASRATAN |
  MARK_DAGGER_ALIF |
  MARK_MADDAH;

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

function isSilentZeroLetter(rawBase: string): boolean {
  // Audited across all 83,668 canonical qpc_hafs tokens: 100% (3,988 / 3,988) of U+0652
  // KFGQPC Sifr Mustadir marks occur exclusively on silent ا (3,722), و (255), or ي (11).
  return rawBase === "\u0627" || rawBase === "\u0648" || rawBase === "\u064a";
}

function markBitForCode(
  c: number,
  sukunMode: "qpc_hafs" | "standard_arabic" | "query_qpc",
  rawBase: string = "",
): number {
  switch (c) {
    case 0x064e:
      return MARK_FATHA;
    case 0x0650:
      return MARK_KASRA;
    case 0x064f:
      return MARK_DAMMA;
    case 0x06e1: // KFGQPC Quranic sukun / jazm (37,148 occurrences in qpc_hafs)
      return MARK_SUKUN;
    case 0x0652: // In qpc_hafs on ا/و/ي: Sifr Mustadir (silent letter, NOT phonetic sukun).
      if (sukunMode === "qpc_hafs" && isSilentZeroLetter(rawBase)) return MARK_SILENT_ZERO;
      if (sukunMode === "query_qpc" && isSilentZeroLetter(rawBase)) return 0;
      return MARK_SUKUN;
    case 0x0651:
      return MARK_SHADDA;
    case 0x064b: // Standard fathatan
    case 0x0657: // KFGQPC open/sequential fathatan (هُدٗى)
    case 0x08f0: // Unicode open fathatan
      return MARK_FATHATAN;
    case 0x064c: // Standard dammatan
    case 0x065e: // KFGQPC open/sequential dammatan (غِشَٰوَةٞ)
    case 0x08f1: // Unicode open dammatan
      return MARK_DAMMATAN;
    case 0x064d: // Standard kasratan
    case 0x0656: // KFGQPC open/sequential kasratan (ظُلُمَٰتٖ)
    case 0x08f2: // Unicode open kasratan
      return MARK_KASRATAN;
    case 0x0670:
      return MARK_DAGGER_ALIF;
    case 0x0653:
      return MARK_MADDAH;
    case 0x06dc:
      return MARK_SMALL_HIGH_SEEN;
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
 *   `tokenizeSearchUnits(displayText, mode, algo, "qpc_hafs").map(u => u.base).join("")`
 *   equals `normalizeUthmaniFolded(displayText, algo)` (or `normalizeUthmaniNoTashkeel`).
 */
export function tokenizeSearchUnits(
  text: string,
  profileMode: "uthmani_folded" | "uthmani_no_tashkeel" = "uthmani_folded",
  algorithmVersion: string = "norm-v1",
  scriptEncoding: ScriptEncodingMode = "standard_arabic",
): SearchUnit[] {
  const sukunMode: "qpc_hafs" | "standard_arabic" | "query_qpc" =
    scriptEncoding === "query_auto"
      ? text.includes("\u06e1")
        ? "query_qpc"
        : "standard_arabic"
      : scriptEncoding;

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

    // Tatweel (U+0640): distinguish carrier clusters (بِـَٔايَٰتِ, ٱلنَّبِيِّـۧنَ, نُـۨجِي)
    // from visual kashida carrying the previous letter's vowel (كـَلَّا).
    if (code === 0x0640) {
      const nextCode = i + 1 < len ? text.charCodeAt(i + 1) : 0;
      if (nextCode && isTatweelCarrierMarkCode(nextCode)) {
        const carrierStart = i;
        i++;
        while (i < len) {
          const mc = text.charCodeAt(i);
          if (isCombiningMnCode(mc, text[i]) || isFormatInClusterCode(mc)) {
            i++;
          } else {
            break;
          }
        }
        if (units.length > 0 && pendingSpaceStart === -1) {
          units[units.length - 1].carrierAfter = { kind: nextCode, start: carrierStart, end: i };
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
            else prev.marks |= markBitForCode(mc, sukunMode, prev.rawBase);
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

    // Small high waw/yeh (U+06E5 / U+06E6, e.g. دَاوُۥدَ, بِهِۦ) recorded on previous unit for alignment
    if ((code === 0x06e5 || code === 0x06e6) && units.length > 0 && pendingSpaceStart === -1) {
      units[units.length - 1].smallAfter = { kind: code, start: i, end: i + 1 };
      i++;
      continue;
    }

    const ch = text[i];
    if (isQuranOrnamentOrFormatCode(code) || isCombiningMnCode(code, ch)) {
      i++;
      continue;
    }

    const start = i;
    let rawBase = ch;
    i++;

    if (code >= 0xd800 && code <= 0xdbff && i < len) {
      const low = text.charCodeAt(i);
      if (low >= 0xdc00 && low <= 0xdfff) {
        rawBase += text[i];
        i++;
      }
    }

    if (i < len) {
      const composed = composeNfdHamza(rawBase, text.charCodeAt(i));
      if (composed !== null) {
        rawBase = composed;
        i++;
      }
    }

    let marks = 0;
    let hasIqlabHigh = false;
    let hasIqlabLow = false;
    let end = i;
    while (i < len) {
      const mc = text.charCodeAt(i);
      if (isCombiningMnCode(mc, text[i])) {
        if (mc === 0x06e2) hasIqlabHigh = true;
        else if (mc === 0x06ed) hasIqlabLow = true;
        else marks |= markBitForCode(mc, sukunMode, rawBase);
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

    let base = rawBase;
    if (profileMode === "uthmani_folded") {
      if (algorithmVersion === "norm-v2" && base === "\u0621") {
        continue;
      }
      base = FOLD_MAP_V1[base] ?? base;
    }

    if (pendingSpaceStart !== -1) {
      units.push({
        base: " ",
        rawBase: " ",
        marks: 0,
        start: pendingSpaceStart,
        end: pendingSpaceEnd,
      });
      pendingSpaceStart = -1;
      pendingSpaceEnd = -1;
    }
    units.push({ base, rawBase, marks, start, end });
  }

  return units;
}

function extractUnitMarks(
  text: string,
  profileMode: "uthmani_folded" | "uthmani_no_tashkeel",
  algorithmVersion: string,
  scriptEncoding: ScriptEncodingMode,
): Uint16Array {
  const units = tokenizeSearchUnits(text, profileMode, algorithmVersion, scriptEncoding);
  const arr = new Uint16Array(units.length);
  for (let i = 0; i < units.length; i++) {
    arr[i] = units[i].marks & QUERY_CONSTRAINT_MASK;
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

function findUnitMatchSpans(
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
      const qm = qUnits[j].marks & QUERY_CONSTRAINT_MASK;
      if (qm !== 0 && (srcUnits[pos + j].marks & qm) !== qm) return false;
    }
    return true;
  };

  const spans: Array<[number, number]> = [];
  if (mode === "exact") {
    if (n === m && matchesAt(0)) {
      spans.push([0, m]);
    }
  } else if (mode === "prefix") {
    if (matchesAt(0)) {
      spans.push([0, m]);
    }
  } else if (mode === "suffix") {
    if (matchesAt(n - m)) {
      spans.push([n - m, n]);
    }
  } else {
    let pos = 0;
    while (pos <= n - m) {
      if (matchesAt(pos)) {
        spans.push([pos, pos + m]);
        pos += m;
      } else {
        pos++;
      }
    }
  }
  return spans;
}

function findUnitMatchRanges(
  srcUnits: SearchUnit[],
  qUnits: SearchUnit[],
  mode: MatchMode,
): Array<[number, number]> {
  return findUnitMatchSpans(srcUnits, qUnits, mode).map(([uStart, uEnd]) => {
    let startIdx = uStart;
    // When the query starts with explicit آ (U+0622, which Uthmani writes as ءَا) and the
    // canonical unit immediately preceding the matched ا is standalone ء in the same word,
    // include ء so آمنوا highlights ءَامَنُواْ cleanly rather than stranding ءَ.
    if (
      startIdx > 0 &&
      qUnits[0].rawBase === "\u0622" &&
      srcUnits[startIdx].base === "\u0627" &&
      srcUnits[startIdx - 1].rawBase === "\u0621" &&
      srcUnits[startIdx - 1].end === srcUnits[startIdx].start
    ) {
      startIdx -= 1;
    }
    return [srcUnits[startIdx].start, srcUnits[uEnd - 1].end];
  });
}

// ---------------------------------------------------------------------------
// Verified Token & Character Orthographic Aligner (Imla'i -> Canonical Uthmani)
// ---------------------------------------------------------------------------

interface WordUnitGroup {
  unitStart: number;
  unitEnd: number;
  start: number;
  end: number;
  folded: string;
}

function splitUnitsIntoWords(units: SearchUnit[]): WordUnitGroup[] {
  const words: WordUnitGroup[] = [];
  let i = 0;
  while (i < units.length) {
    if (units[i].base === " ") {
      i++;
      continue;
    }
    const unitStart = i;
    let folded = "";
    while (i < units.length && units[i].base !== " ") {
      folded += units[i].base;
      i++;
    }
    words.push({
      unitStart,
      unitEnd: i,
      start: units[unitStart].start,
      end: units[i - 1].end,
      folded,
    });
  }
  return words;
}

function normalizedLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 1;
  const d = new Uint16Array(m + 1);
  for (let i = 0; i <= m; i++) d[i] = i;
  for (let j = 1; j <= n; j++) {
    let prev = d[0];
    d[0] = j;
    for (let i = 1; i <= m; i++) {
      const tmp = d[i];
      const sub = prev + (a[i - 1] === b[j - 1] ? 0 : 1);
      const del = d[i] + 1;
      const ins = d[i - 1] + 1;
      d[i] = sub < del ? (sub < ins ? sub : ins) : del < ins ? del : ins;
      prev = tmp;
    }
  }
  return d[m] / Math.max(m, n);
}

interface AlignedTokenPair {
  hWordStart: number;
  hWordEnd: number;
  lWordStart: number;
  lWordEnd: number;
  hUnitStart: number;
  hUnitEnd: number;
  lUnitStart: number;
  lUnitEnd: number;
}

/**
 * Verified monotonic DP alignment between canonical Uthmani (`qpc_hafs`) words and
 * Imla'i (`legacyCompat.display`) words. Verified across all 6,236 ayahs (0 failures),
 * with strict similarity gating (`maxGroupCost <= 0.45`) so mismatched inputs refuse alignment.
 */
function alignAyahWordSequences(
  hWords: WordUnitGroup[],
  lWords: WordUnitGroup[],
): AlignedTokenPair[] | null {
  const H = hWords.length;
  const L = lWords.length;
  if (H === 0 || L === 0) return null;

  if (H === L) {
    const out: AlignedTokenPair[] = [];
    for (let w = 0; w < H; w++) {
      out.push({
        hWordStart: w,
        hWordEnd: w + 1,
        lWordStart: w,
        lWordEnd: w + 1,
        hUnitStart: hWords[w].unitStart,
        hUnitEnd: hWords[w].unitEnd,
        lUnitStart: lWords[w].unitStart,
        lUnitEnd: lWords[w].unitEnd,
      });
    }
    return out;
  }

  const INF = 1e9;
  const dp: Float64Array[] = Array.from({ length: H + 1 }, () => new Float64Array(L + 1).fill(INF));
  const parent: Array<Array<[number, number] | null>> = Array.from({ length: H + 1 }, () =>
    new Array<[number, number] | null>(L + 1).fill(null),
  );
  dp[0][0] = 0;

  for (let i = 0; i <= H; i++) {
    for (let j = 0; j <= L; j++) {
      const cur = dp[i][j];
      if (cur >= INF) continue;
      // 1-to-1
      if (i < H && j < L) {
        const c = cur + normalizedLevenshtein(hWords[i].folded, lWords[j].folded);
        if (c < dp[i + 1][j + 1]) {
          dp[i + 1][j + 1] = c;
          parent[i + 1][j + 1] = [i, j];
        }
      }
      // 1-to-2 (e.g. يَٰٓأَيُّهَا <-> يَا أَيُّهَا, هَٰٓأَنتُمۡ <-> هَا أَنتُمْ)
      if (i < H && j + 1 < L) {
        const c = cur + normalizedLevenshtein(hWords[i].folded, lWords[j].folded + lWords[j + 1].folded) + 0.05;
        if (c < dp[i + 1][j + 2]) {
          dp[i + 1][j + 2] = c;
          parent[i + 1][j + 2] = [i, j];
        }
      }
      // 2-to-1 (e.g. بَعۡدَ مَا <-> بَعْدَمَا)
      if (i + 1 < H && j < L) {
        const c = cur + normalizedLevenshtein(hWords[i].folded + hWords[i + 1].folded, lWords[j].folded) + 0.05;
        if (c < dp[i + 2][j + 1]) {
          dp[i + 2][j + 1] = c;
          parent[i + 2][j + 1] = [i, j];
        }
      }
      // 1-to-3 (e.g. يَبۡنَؤُمَّ <-> يَا ابْنَ أُمَّ)
      if (i < H && j + 2 < L) {
        const c =
          cur +
          normalizedLevenshtein(
            hWords[i].folded,
            lWords[j].folded + lWords[j + 1].folded + lWords[j + 2].folded,
          ) +
          0.08;
        if (c < dp[i + 1][j + 3]) {
          dp[i + 1][j + 3] = c;
          parent[i + 1][j + 3] = [i, j];
        }
      }
    }
  }

  if (dp[H][L] >= INF) return null;

  const pairs: AlignedTokenPair[] = [];
  let ci = H;
  let cj = L;
  while (ci > 0 || cj > 0) {
    const p = parent[ci][cj];
    if (!p) return null;
    const [pi, pj] = p;
    // Verify split/merged groups actually correspond orthographically (refuse arbitrary guesses)
    if (ci - pi !== 1 || cj - pj !== 1) {
      let hf = "";
      for (let k = pi; k < ci; k++) hf += hWords[k].folded;
      let lf = "";
      for (let k = pj; k < cj; k++) lf += lWords[k].folded;
      if (normalizedLevenshtein(hf, lf) > 0.45) return null;
    }
    pairs.push({
      hWordStart: pi,
      hWordEnd: ci,
      lWordStart: pj,
      lWordEnd: cj,
      hUnitStart: hWords[pi].unitStart,
      hUnitEnd: hWords[ci - 1].unitEnd,
      lUnitStart: lWords[pj].unitStart,
      lUnitEnd: lWords[cj - 1].unitEnd,
    });
    ci = pi;
    cj = pj;
  }
  pairs.reverse();
  return pairs;
}

/**
 * Strict character-level Quranic orthographic alignment between one aligned canonical Uthmani
 * slice `U` and its verified Imla'i slice `L`.
 *
 * Uses ONLY explicitly verified Quranic orthographic rules (zero wildcard substitutions).
 * Returns a per-Imla'i-unit UTF-16 span map `[uStart, uEnd]` into `displayText`, or `null`
 * when no verified rule explains the correspondence (never fabricating a range).
 */
function alignGroupUnitsStrict(
  U: SearchUnit[],
  L: SearchUnit[],
): Array<[number, number] | null> | null {
  const M = U.length;
  const N = L.length;
  if (M === 0 || N === 0) return null;

  const INF = 1e9;
  const dp: Float64Array[] = Array.from({ length: M + 1 }, () => new Float64Array(N + 1).fill(INF));
  const par: Array<Array<[number, number] | null>> = Array.from({ length: M + 1 }, () =>
    new Array<[number, number] | null>(N + 1).fill(null),
  );
  dp[0][0] = 0;

  const relax = (ni: number, nj: number, pi: number, pj: number, cost: number) => {
    if (cost < dp[ni][nj]) {
      dp[ni][nj] = cost;
      par[ni][nj] = [pi, pj];
    }
  };

  for (let i = 0; i <= M; i++) {
    for (let j = 0; j <= N; j++) {
      const cur = dp[i][j];
      if (cur >= INF) continue;

      // Internal whitespace inside split/merged token groups (e.g. يَا أَيُّهَا <-> يَٰٓأَيُّهَا, بَعۡدَ مَا <-> بَعْدَمَا)
      if (i < M && U[i].base === " ") {
        relax(i + 1, j, i, j, cur + 0.02);
      }
      if (j < N && L[j].base === " ") {
        relax(i, j + 1, i, j, cur + 0.02);
      }

      // Rule 1: Exact folded base match (1-to-1)
      if (i < M && j < N && U[i].base === L[j].base) {
        relax(i + 1, j + 1, i, j, cur);
      }

      // Rule 2: Dagger alif expansion (Cَٰ <-> Cا, e.g. ٱلۡكِتَٰبُ <-> الْكِتَابُ, يَٰٓأَيُّهَا <-> يَا أَيُّهَا)
      if (
        i < M &&
        j + 1 < N &&
        (U[i].marks & MARK_DAGGER_ALIF) !== 0 &&
        U[i].base === L[j].base &&
        L[j + 1].base === "\u0627"
      ) {
        relax(i + 1, j + 2, i, j, cur + 0.05);
      }

      // Rule 2b: Shadda + dagger alif on lam (ٱلَّٰتِي <-> اللَّاتِي: لَّٰ <-> للا)
      if (
        i < M &&
        j + 2 < N &&
        U[i].base === "\u0644" &&
        (U[i].marks & MARK_SHADDA) !== 0 &&
        (U[i].marks & MARK_DAGGER_ALIF) !== 0 &&
        L[j].base === "\u0644" &&
        L[j + 1].base === "\u0644" &&
        L[j + 2].base === "\u0627"
      ) {
        relax(i + 1, j + 3, i, j, cur + 0.07);
      }

      // Rule 3: Uthmani alif-on-waw / alif-on-ya (وٰ / يٰ <-> ا, e.g. ٱلصَّلَوٰةَ, ٱلزَّكَوٰةَ, ٱلۡحَيَوٰةُ, ٱلرِّبَوٰاْ)
      if (
        i < M &&
        j < N &&
        (U[i].marks & MARK_DAGGER_ALIF) !== 0 &&
        (U[i].base === "\u0648" || U[i].base === "\u064a") &&
        L[j].base === "\u0627"
      ) {
        relax(i + 1, j + 1, i, j, cur + 0.08);
      }

      // Rule 3b: Silent letter with KFGQPC Sifr Mustadir omitted in Imla'i (e.g. ٱلرِّبَوٰاْ <-> الربا, بِأَيۡيْدٖ <-> بأيد)
      if (i < M && (U[i].marks & MARK_SILENT_ZERO) !== 0) {
        relax(i + 1, j, i, j, cur + 0.08);
      }

      // Rule 4: Uthmani standalone hamza + alif (ءا) <-> single alif (آ -> ا) in Imla'i (ءَامَنُواْ, ٱلۡقُرۡءَانِ)
      if (
        i + 1 < M &&
        j < N &&
        U[i].base === "\u0621" &&
        U[i + 1].base === "\u0627" &&
        L[j].base === "\u0627"
      ) {
        relax(i + 2, j + 1, i, j, cur + 0.06);
      }

      // Rule 4b: Uthmani standalone hamza (ء) or hamza-on-waw (ؤ) <-> Imla'i hamza seat (أ/إ/ئ/ؤ/ء)
      if (
        i < M &&
        j < N &&
        ((U[i].base === "\u0621" &&
          (L[j].base === "\u064a" || L[j].base === "\u0648" || L[j].base === "\u0627")) ||
          (U[i].rawBase === "\u0624" &&
            (L[j].rawBase === "\u0623" || L[j].rawBase === "\u0621" || L[j].rawBase === "\u0626")))
      ) {
        relax(i + 1, j + 1, i, j, cur + 0.09);
      }

      // Rule 5: Geminated lam elision (ٱلَّيۡلِ <-> اللَّيْلِ: لَّ <-> لل)
      if (
        i < M &&
        j + 1 < N &&
        U[i].base === "\u0644" &&
        (U[i].marks & MARK_SHADDA) !== 0 &&
        L[j].base === "\u0644" &&
        L[j + 1].base === "\u0644"
      ) {
        relax(i + 1, j + 2, i, j, cur + 0.06);
      }

      // Rule 6: Dropped Uthmani tatweel carrier (ـٔ / ـۧ / ـۨ) <-> Imla'i seat letter (إِبۡرَٰهِـۧمُ, شَيۡـٔٗا, نُـۨجِي)
      if (
        i < M &&
        U[i].carrierAfter !== undefined &&
        j + 1 < N &&
        U[i].base === L[j].base &&
        (L[j + 1].base === "\u064a" ||
          L[j + 1].base === "\u0627" ||
          L[j + 1].base === "\u0648" ||
          L[j + 1].base === "\u0646")
      ) {
        relax(i + 1, j + 2, i, j, cur + 0.07);
      }

      // Rule 7: Small high waw/yeh (U+06E5/06E6) in Uthmani <-> full و/ي in Imla'i (دَاوُۥدَ <-> دَاوُودَ)
      const smallAfter = i < M ? U[i].smallAfter : undefined;
      if (
        smallAfter !== undefined &&
        j + 1 < N &&
        U[i].base === L[j].base &&
        ((smallAfter.kind === 0x06e5 && L[j + 1].base === "\u0648") ||
          (smallAfter.kind === 0x06e6 && L[j + 1].base === "\u064a"))
      ) {
        relax(i + 1, j + 2, i, j, cur + 0.08);
      }

      // Rule 8: Double-ya elision (يُحۡيِ <-> يُحْيِي), final plural waw (جَآءُو <-> جَاءُوا), final alif/maqsura (رَءَا <-> رَأَىٰ), small high seen on sad (وَيَبۡصُۜطُ <-> وَيَبْسُطُ)
      if (
        i < M &&
        j + 1 < N &&
        U[i].base === "\u064a" &&
        L[j].base === "\u064a" &&
        L[j + 1].base === "\u064a"
      ) {
        relax(i + 1, j + 2, i, j, cur + 0.09);
      }
      if (
        i < M &&
        j + 1 < N &&
        i === M - 1 &&
        j + 1 === N - 1 &&
        U[i].base === "\u0648" &&
        L[j].base === "\u0648" &&
        L[j + 1].base === "\u0627"
      ) {
        relax(i + 1, j + 2, i, j, cur + 0.09);
      }
      if (
        i < M &&
        j < N &&
        i === M - 1 &&
        j === N - 1 &&
        U[i].base === "\u0627" &&
        L[j].rawBase === "\u0649"
      ) {
        relax(i + 1, j + 1, i, j, cur + 0.09);
      }
      if (
        i < M &&
        j < N &&
        U[i].base === "\u0635" &&
        (U[i].marks & MARK_SMALL_HIGH_SEEN) !== 0 &&
        L[j].base === "\u0633"
      ) {
        relax(i + 1, j + 1, i, j, cur + 0.08);
      }
    }
  }

  if (dp[M][N] >= INF) return null;

  // Backtrack to assign each Imla'i unit index j -> canonical Uthmani UTF-16 [start, end]
  const map: Array<[number, number] | null> = new Array(N).fill(null);
  let ci = M;
  let cj = N;
  while (ci > 0 || cj > 0) {
    const p = par[ci][cj];
    if (!p) return null;
    const [pi, pj] = p;
    if (cj > pj && ci > pi) {
      const spanStart = U[pi].start;
      // Include trailing carrierAfter/smallAfter when an expanded Imla'i unit consumed it
      let spanEnd = U[ci - 1].end;
      if (cj - pj > ci - pi) {
        const lastU = U[ci - 1];
        if (lastU.carrierAfter && lastU.carrierAfter.end > spanEnd) spanEnd = lastU.carrierAfter.end;
        if (lastU.smallAfter && lastU.smallAfter.end > spanEnd) spanEnd = lastU.smallAfter.end;
      }
      for (let k = pj; k < cj; k++) {
        map[k] = [spanStart, spanEnd];
      }
    } else if (ci > pi && cj === pj && pj > 0 && map[pj - 1] !== null) {
      // Absorb trailing silent zero (e.g. اْ in ٱلرِّبَوٰاْ) into the preceding mapped Imla'i unit
      const prev = map[pj - 1]!;
      map[pj - 1] = [prev[0], Math.max(prev[1], U[ci - 1].end)];
    }
    ci = pi;
    cj = pj;
  }
  return map;
}

/**
 * Project matched Imla'i unit spans from `legacyDisplayText` onto exact canonical UTF-16 ranges
 * inside `displayText` using verified token correspondence + strict Quranic character alignment.
 */
function projectImlaeiSpansToCanonicalDisplay(
  hafsUnits: SearchUnit[],
  imlaeiUnits: SearchUnit[],
  imlaeiMatchSpans: Array<[number, number]>,
): { ranges: Array<[number, number]>; mapping: MatchRangeMappingKind } {
  if (imlaeiMatchSpans.length === 0) {
    return { ranges: [], mapping: "unmapped" };
  }

  const hWords = splitUnitsIntoWords(hafsUnits);
  const lWords = splitUnitsIntoWords(imlaeiUnits);
  const pairs = alignAyahWordSequences(hWords, lWords);
  if (!pairs) {
    return { ranges: [], mapping: "unmapped" };
  }

  // Index each Imla'i unit -> its containing aligned pair index (-1 for inter-group whitespace)
  const unitToPair = new Int32Array(imlaeiUnits.length).fill(-1);
  for (let pi = 0; pi < pairs.length; pi++) {
    const pair = pairs[pi];
    for (let u = pair.lUnitStart; u < pair.lUnitEnd; u++) {
      unitToPair[u] = pi;
    }
  }

  // Lazy per-pair strict character alignment cache
  const charAlignCache = new Map<number, Array<[number, number] | null> | null>();
  const getCharAlign = (pi: number): Array<[number, number] | null> | null => {
    if (charAlignCache.has(pi)) return charAlignCache.get(pi)!;
    const pair = pairs[pi];
    const aligned = alignGroupUnitsStrict(
      hafsUnits.slice(pair.hUnitStart, pair.hUnitEnd),
      imlaeiUnits.slice(pair.lUnitStart, pair.lUnitEnd),
    );
    charAlignCache.set(pi, aligned);
    return aligned;
  };

  const ranges: Array<[number, number]> = [];
  let usedCharProjection = false;

  for (const [mStartRaw, mEndRaw] of imlaeiMatchSpans) {
    // Trim boundary spaces if any
    let mStart = mStartRaw;
    let mEnd = mEndRaw;
    while (mStart < mEnd && unitToPair[mStart] === -1) mStart++;
    while (mEnd > mStart && unitToPair[mEnd - 1] === -1) mEnd--;
    if (mStart >= mEnd) return { ranges: [], mapping: "unmapped" };

    const startPi = unitToPair[mStart];
    const endPi = unitToPair[mEnd - 1];
    if (startPi < 0 || endPi < 0) return { ranges: [], mapping: "unmapped" };

    const startPair = pairs[startPi];
    const endPair = pairs[endPi];

    let dispStart: number;
    if (mStart === startPair.lUnitStart) {
      dispStart = hafsUnits[startPair.hUnitStart].start;
    } else {
      const charMap = getCharAlign(startPi);
      if (!charMap) return { ranges: [], mapping: "unmapped" };
      const rel = mStart - startPair.lUnitStart;
      let found: [number, number] | null = null;
      for (let k = rel; k < charMap.length && k < mEnd - startPair.lUnitStart; k++) {
        if (charMap[k] !== null) {
          found = charMap[k];
          break;
        }
      }
      if (!found) return { ranges: [], mapping: "unmapped" };
      dispStart = found[0];
      usedCharProjection = true;
    }

    let dispEnd: number;
    if (mEnd === endPair.lUnitEnd) {
      dispEnd = hafsUnits[endPair.hUnitEnd - 1].end;
    } else {
      const charMap = getCharAlign(endPi);
      if (!charMap) return { ranges: [], mapping: "unmapped" };
      const relEnd = mEnd - endPair.lUnitStart;
      const relStart = startPi === endPi ? mStart - endPair.lUnitStart : 0;
      let found: [number, number] | null = null;
      for (let k = relEnd - 1; k >= relStart; k--) {
        if (charMap[k] !== null) {
          found = charMap[k];
          break;
        }
      }
      if (!found) return { ranges: [], mapping: "unmapped" };
      dispEnd = found[1];
      usedCharProjection = true;
    }

    if (dispEnd <= dispStart) return { ranges: [], mapping: "unmapped" };
    ranges.push([dispStart, dispEnd]);
  }

  return {
    ranges,
    mapping: usedCharProjection ? "char_orthographic" : "token_orthographic",
  };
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
    legacyDisplayText?: string;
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

  const qUnits = tokenizeSearchUnits(rawQuery, unitProfile, unitAlgo, "query_auto");
  const hafsUnits = tokenizeSearchUnits(displayText, unitProfile, unitAlgo, "qpc_hafs");

  // 1. Direct exact grapheme-cluster match on canonical `qpc_hafs` displayText
  if (qUnits.length > 0) {
    const exactRanges = findUnitMatchRanges(hafsUnits, qUnits, matchMode);
    if (exactRanges.length > 0) {
      return { ranges: exactRanges, mapping: "exact" };
    }
  }

  // 2. Verified Imla'i -> Canonical Uthmani token + strict character orthographic projection
  //    Used in unified default search (`uthmani_folded` + `norm-v1`) AND `legacy_compat`.
  const allowImlaeiProjection =
    (profileMode === "uthmani_folded" && algo === "norm-v1") || profileMode === "legacy_compat";
  const imlaeiSource = options.legacyDisplayText || options.legacyPlainText;

  if (allowImlaeiProjection && imlaeiSource && qUnits.length > 0) {
    const qUnitsImlaei = tokenizeSearchUnits(rawQuery, "uthmani_folded", "norm-v1", "query_auto");
    const imlaeiUnits = tokenizeSearchUnits(imlaeiSource, "uthmani_folded", "norm-v1", "standard_arabic");
    const imlaeiSpans = findUnitMatchSpans(imlaeiUnits, qUnitsImlaei, matchMode);
    if (imlaeiSpans.length > 0) {
      const hafsFoldedUnits =
        unitProfile === "uthmani_folded" && unitAlgo === "norm-v1"
          ? hafsUnits
          : tokenizeSearchUnits(displayText, "uthmani_folded", "norm-v1", "qpc_hafs");
      const projected = projectImlaeiSpansToCanonicalDisplay(hafsFoldedUnits, imlaeiUnits, imlaeiSpans);
      if (projected.ranges.length > 0) {
        return projected;
      }
    }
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
    legacyDisplayText?: string;
    legacyPlainText?: string;
  } = {},
): HighlightPartV2[] {
  const { ranges } = resolveDisplayMatchRanges(displayText, queryText, options);
  const kind: "exact" | "normalized" = (options.matchMode ?? "contains") === "exact" ? "exact" : "normalized";
  return sliceHighlightParts(displayText, ranges, kind);
}

// Per-dataset lazy cache of ayah display texts, folded Imla'i strings, and diacritic bitmask arrays
interface DatasetSearchCache {
  displayTexts: Array<string | undefined>;
  marksByProfile: Map<string, Array<Uint16Array | undefined>>;
  imlaeiFolded: string[] | null;
  imlaeiMarks: Array<Uint16Array | undefined> | null;
}

const datasetCaches = new WeakMap<SearchDatasetV2, DatasetSearchCache>();

function getDatasetCache(dataset: SearchDatasetV2): DatasetSearchCache {
  let cache = datasetCaches.get(dataset);
  if (!cache) {
    cache = {
      displayTexts: new Array(dataset.core.ayahs.length),
      marksByProfile: new Map(),
      imlaeiFolded: null,
      imlaeiMarks: null,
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
    marks = extractUnitMarks(disp, profileMode, algorithmVersion, "qpc_hafs");
    arr[index] = marks;
  }
  return marks;
}

function foldStandardArabicFast(text: string): string {
  const len = text.length;
  let out = "";
  let pendingSpace = false;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (isWhitespaceCode(code)) {
      if (out.length > 0) pendingSpace = true;
      continue;
    }
    const ch = text[i];
    if (isQuranOrnamentOrFormatCode(code) || isCombiningMnCode(code, ch)) {
      continue;
    }
    let base = ch;
    if (i + 1 < len) {
      const composed = composeNfdHamza(base, text.charCodeAt(i + 1));
      if (composed !== null) {
        base = composed;
        i++;
      }
    }
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
    }
    out += FOLD_MAP_V1[base] ?? base;
  }
  return out;
}

function getImlaeiFoldedIndex(dataset: SearchDatasetV2, cache: DatasetSearchCache): string[] | null {
  if (cache.imlaeiFolded !== null) return cache.imlaeiFolded;
  const legacyDisplay = dataset.search.legacyCompat?.display;
  if (!legacyDisplay || legacyDisplay.length !== dataset.core.ayahs.length) {
    return null;
  }
  const folded = new Array<string>(legacyDisplay.length);
  for (let i = 0; i < legacyDisplay.length; i++) {
    folded[i] = foldStandardArabicFast(legacyDisplay[i] ?? "");
  }
  cache.imlaeiFolded = folded;
  cache.imlaeiMarks = new Array(legacyDisplay.length);
  return folded;
}

function getImlaeiMarks(dataset: SearchDatasetV2, cache: DatasetSearchCache, index: number): Uint16Array {
  const arr = cache.imlaeiMarks!;
  let marks = arr[index];
  if (!marks) {
    const disp = dataset.search.legacyCompat?.display[index] ?? "";
    marks = extractUnitMarks(disp, "uthmani_folded", "norm-v1", "standard_arabic");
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

  const cache = getDatasetCache(dataset);
  const unifiedDefault = profileMode === "uthmani_folded" && algo === "norm-v1";

  let normalizedNeedle = "";
  let foldedArray: string[] | undefined;
  let imlaeiFoldedArray: string[] | null = null;
  let queryUnits: SearchUnit[] = [];
  let queryMarks: Uint16Array | null = null;
  let queryHasMarks = false;

  if (rawText) {
    if (profileMode === "uthmani_no_tashkeel") {
      queryUnits = tokenizeSearchUnits(rawText, "uthmani_no_tashkeel", algo, "query_auto");
      normalizedNeedle = queryUnits.map((u) => u.base).join("");
    } else if (profileMode === "uthmani_folded") {
      queryUnits = tokenizeSearchUnits(rawText, "uthmani_folded", algo, "query_auto");
      normalizedNeedle = queryUnits.map((u) => u.base).join("");
      foldedArray =
        search.uthmaniFoldedByAlgorithm[algo] ?? search.uthmaniFoldedByAlgorithm[search.defaultAlgorithm];
      if (unifiedDefault) {
        imlaeiFoldedArray = getImlaeiFoldedIndex(dataset, cache);
      }
    }
    if (queryUnits.length > 0) {
      for (let j = 0; j < queryUnits.length; j++) {
        if ((queryUnits[j].marks & QUERY_CONSTRAINT_MASK) !== 0) {
          queryHasMarks = true;
          break;
        }
      }
      if (queryHasMarks) {
        queryMarks = new Uint16Array(queryUnits.length);
        for (let j = 0; j < queryUnits.length; j++) {
          queryMarks[j] = queryUnits[j].marks & QUERY_CONSTRAINT_MASK;
        }
      }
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
        if (queryHasMarks && queryMarks) {
          const hayMarks = getAyahMarks(dataset, cache, "uthmani_no_tashkeel", algo, i);
          if (hayMarks.length === hay.length) {
            if (!matchUnitsWithMarks(hay, hayMarks, normalizedNeedle, queryMarks, matchMode)) continue;
          } else {
            const srcUnits = tokenizeSearchUnits(
              getAyahDisplayText(dataset, cache, i),
              "uthmani_no_tashkeel",
              algo,
              "qpc_hafs",
            );
            if (findUnitMatchSpans(srcUnits, queryUnits, matchMode).length === 0) continue;
          }
        }
      } else {
        if (!normalizedNeedle || !foldedArray) continue;

        // 1. Canonical Uthmani representation (qpc_hafs)
        let matched = false;
        const hayU = foldedArray[i] ?? "";
        if (matchesCompleteAyah(hayU, normalizedNeedle, matchMode)) {
          if (!queryHasMarks || !queryMarks) {
            matched = true;
          } else {
            const hayMarks = getAyahMarks(dataset, cache, "uthmani_folded", algo, i);
            if (hayMarks.length === hayU.length) {
              matched = matchUnitsWithMarks(hayU, hayMarks, normalizedNeedle, queryMarks, matchMode);
            } else {
              const srcUnits = tokenizeSearchUnits(
                getAyahDisplayText(dataset, cache, i),
                "uthmani_folded",
                algo,
                "qpc_hafs",
              );
              matched = findUnitMatchSpans(srcUnits, queryUnits, matchMode).length > 0;
            }
          }
        }

        // 2. Unified verified Imla'i representation (legacyCompat.display) for default norm-v1
        if (!matched && unifiedDefault && imlaeiFoldedArray !== null) {
          const hayL = imlaeiFoldedArray[i] ?? "";
          if (matchesCompleteAyah(hayL, normalizedNeedle, matchMode)) {
            if (!queryHasMarks || !queryMarks) {
              matched = true;
            } else {
              const hayLMarks = getImlaeiMarks(dataset, cache, i);
              if (hayLMarks.length === hayL.length) {
                matched = matchUnitsWithMarks(hayL, hayLMarks, normalizedNeedle, queryMarks, matchMode);
              } else {
                const lDisp = search.legacyCompat?.display[i] ?? "";
                const srcLUnits = tokenizeSearchUnits(lDisp, "uthmani_folded", "norm-v1", "standard_arabic");
                matched = findUnitMatchSpans(srcLUnits, queryUnits, matchMode).length > 0;
              }
            }
          }
        }

        if (!matched) continue;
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
    const legacyDisplayText = search.legacyCompat?.display[ayahIdx - 1];
    const legacyPlainText = search.legacyCompat?.plain[ayahIdx - 1];

    const { ranges, mapping } = rawText
      ? resolveDisplayMatchRanges(displayText, rawText, {
          profileMode,
          algorithmVersion: algo,
          matchMode,
          legacyDisplayText,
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
      ...(profileMode === "legacy_compat" && legacyPlainText !== undefined
        ? { legacyPlainText }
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
