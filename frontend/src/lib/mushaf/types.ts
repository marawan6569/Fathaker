/**
 * Reusable typed Reader Data Contract & component interfaces for Fathaker V2 Phase 4.
 * Designed for provider-agnostic consumption (local private preview in Phase 4;
 * immutable offline IndexedDB + Cache Storage provider in Phase 5).
 */

export type ReadingMode = "printed" | "flexible";
export type PrintedRendererKind = "digital_khatt_v2" | "qpc_v2_research";

/**
 * Surah heading presentation variants for owner visual comparison.
 * - "current_default": Existing Phase 4 default (CC BY 4.0 Surah Name Header Font in simple pill + UI fallback for Surah 1).
 * - "madani_cartouche_font": CC BY 4.0 Surah Name Header Font (62.7 KB) inside restrained 1421H Madani geometric cartouche + UthmanicHafs calligraphy for Surah 1.
 * - "madani_cartouche_svg": CC BY 4.0 Surah Name Header SVG (113 files) inside same 1421H Madani cartouche + UthmanicHafs calligraphy for Surah 1.
 * - "simple_svg": CC BY 4.0 Surah Name Header SVG in simple flat box (isolates SVG vs Font without frame).
 * Note: QCF_SurahHeader_COLOR-Regular remains permanently excluded.
 */
export type SurahHeaderStyle =
  | "current_default"
  | "madani_cartouche_font"
  | "madani_cartouche_svg"
  | "simple_svg";
export type VisibilityMode = "public_eligible" | "private_preview";

export interface ReaderRenderProfileMeta {
  code: string;
  version: string;
  displayName: string;
  readingMode: "printed_fixed_page" | "flexible_reflow";
  renderingEngine:
    | "dk_opentype_jalt_basm"
    | "flexible_unicode_flow"
    | "qpc_v2_page_font_research";
  algorithmVersion: string;
  scriptCode: string;
  scriptVersion: string;
  encodingKind: "unicode" | "page_font_glyph" | "pua_glyph";
  layoutVersion: string | null;
  fontPackCode: string;
  fontPackVersion: string;
  isPrivateResearchOnly: boolean;
  distributionEligible: boolean;
  profileSha256: string;
  rendererConfig: Record<string, unknown>;
}

export interface ReaderManifest {
  contractSchema: string;
  corpusCode: string;
  editionCode: string;
  editionNameArabic: string;
  editionNameEnglish: string;
  layoutVersion: string;
  layoutContentSha256: string;
  totalPages: number;
  totalLines: number;
  coveredTokens: number;
  visibility: VisibilityMode;
  containsPrivatePreviewData: boolean;
  includesQpcV2Research: boolean;
  excludedAssets: string[];
  surah1HeaderFallback: string;
  renderProfiles: ReaderRenderProfileMeta[];
  navigationSha256: string;
  mutashabihatSha256: string;
  attribution: Record<string, unknown>;
}

export interface SurahNavItem {
  number: number;
  nameArabic: string;
  nameSimple: string;
  nameTransliterated: string;
  revelationPlace: "makkah" | "madinah";
  versesCount: number;
  bismillahPre: boolean;
  startPage: number;
  endPage: number;
  headerLigature: string | null;
}

export interface DivisionNavItem {
  number: number;
  surahRelativeNumber: number | null;
  firstVerseKey: string;
  firstLegacyVersePk: string | null;
  lastVerseKey: string;
  surahNumber: number;
  surahName: string;
  versesCount: number;
  page: number;
  juzLigature: string | null;
}

export interface SajdaNavItem {
  number: number;
  sajdaType: string;
  verseKey: string;
  legacyVersePk: string | null;
  surahNumber: number;
  surahName: string;
  numberInSurah: number;
  page: number;
}

export interface PageNavItem {
  page: number;
  lines: number;
  juz: number | null;
  hizb: number | null;
  rub: number | null;
  firstVerseKey: string | null;
  lastVerseKey: string | null;
  surahs: number[];
  juzLigature: string | null;
}

export interface ReaderNavigation {
  editionCode: string;
  layoutVersion: string;
  totalPages: number;
  surahs: SurahNavItem[];
  juz: DivisionNavItem[];
  hizb: DivisionNavItem[];
  rub: DivisionNavItem[];
  manzil: DivisionNavItem[];
  ruku: DivisionNavItem[];
  sajdas: SajdaNavItem[];
  pages: PageNavItem[];
  ayahToPage: Record<string, number>;
}

export interface ReaderToken {
  /** Global canonical QuranToken index (1..83668 for Hafs). */
  g: number;
  /** Canonical token location ("surah:ayah:pos", e.g. "2:23:15"). */
  loc: string;
  /** Canonical ayah verse_key ("surah:ayah", e.g. "2:23"). */
  vk: string;
  /** Surah number (1..114). */
  s: number;
  /** Ayah number in surah. */
  a: number;
  /** Position in ayah (1..semantic_words_count for words; semantic_words_count+1 for end marker). */
  w: number;
  /** Token kind: "w" = semantic word, "e" = ayah-end marker ornament. */
  k: "w" | "e";
  /** Authoritative QPC Hafs Unicode string (canonical copy text). */
  h: string;
  /** Authoritative Digital Khatt V2 Unicode string (byte-faithful NFD hamza preserved). */
  d: string;
  /** Optional QPC V2 page-font-bound glyph string (private research comparison ONLY; never copied or searched). */
  q?: string;
}

export interface ReaderSurahHeadingLine {
  n: number;
  t: "surah_name";
  c: boolean;
  surahNumber: number;
  surahName: string;
  headerLigature: string | null;
}

export interface ReaderBasmallahLine {
  n: number;
  t: "basmallah";
  c: boolean;
  text: string;
}

export interface ReaderAyahLine {
  n: number;
  t: "ayah";
  c: boolean;
  tokens: ReaderToken[];
}

export type ReaderLine =
  | ReaderSurahHeadingLine
  | ReaderBasmallahLine
  | ReaderAyahLine;

export interface ReaderAyahMeta {
  verseKey: string;
  legacyVersePk: string | null;
  surahNumber: number;
  surahName: string;
  numberInSurah: number;
  numberInCorpus: number;
  semanticWordsCount: number;
  juz: number;
  hizb: number;
  rub: number;
  manzil: number;
  ruku: number;
  sajdaNumber: number | null;
  sajdaType: string;
  startsOnPage: boolean;
  endsOnPage: boolean;
}

export interface MutashabihatSpan {
  phraseId: number;
  phrasePublicId: string;
  occurrenceId: string;
  wordFrom: number;
  wordTo: number;
  startGlobalIndex: number | null;
  endGlobalIndex: number | null;
  reviewStatus: string;
  approvalSource: string;
  matchKind: string;
  isApproved: boolean;
  belongsToBlockedSourcePhrase: boolean;
}

export interface QuarantinedMutashabihat {
  phraseId: number;
  wordFrom: number;
  wordTo: number;
  reviewStatus: string;
  matchKind: string;
  isExactDuplicate: boolean;
  anomalyFlags: string[];
}

export interface ReaderPageData {
  page: number;
  lineCount: number;
  isOpeningPage: boolean;
  juz: number | null;
  hizb: number | null;
  rub: number | null;
  juzLigature: string | null;
  surahs: { number: number; nameArabic: string; headerLigature: string | null }[];
  ayahs: ReaderAyahMeta[];
  lines: ReaderLine[];
  mutashabihat: Record<string, MutashabihatSpan[]>;
  quarantinedMutashabihat: Record<string, QuarantinedMutashabihat[]>;
}

export interface MutashabihatPhraseOccurrence {
  occurrenceId: string;
  verseKey: string;
  legacyVersePk: string | null;
  surahNumber: number;
  surahName: string;
  numberInSurah: number;
  page: number;
  wordFrom: number;
  wordTo: number;
  startGlobalIndex: number | null;
  endGlobalIndex: number | null;
  reviewStatus: string;
  approvalSource: string;
  matchKind: string;
  isSourceAyah: boolean;
  beforeText?: string;
  matchText?: string;
  afterText?: string;
}

export interface MutashabihatPhraseDetail {
  phraseId: number;
  phrasePublicId: string;
  sourceVerseKey: string;
  sourcePage: number;
  sourceWordFrom: number;
  sourceWordTo: number;
  sourceRangeValid: boolean;
  sourceHighlightBlocked: boolean;
  sourceText: string | null;
  sourceInExportedOccurrences: boolean;
  reviewStatus: string;
  approvalSource: string;
  isApproved: boolean;
  occurrencesCount: number;
  surahsCount: number;
  ayahsCount: number;
  occurrences: MutashabihatPhraseOccurrence[];
}

export interface MutashabihatPhrasesBundle {
  visibility: VisibilityMode;
  containsPrivatePreviewData: boolean;
  phraseCount: number;
  phrases: Record<string, MutashabihatPhraseDetail>;
}

export interface CanonicalReadingPosition {
  page: number;
  verseKey?: string | null;
  tokenLocation?: string | null;
  globalTokenIndex?: number | null;
  mode: ReadingMode;
}

export interface FontReadinessState {
  status: "idle" | "loading" | "ready" | "error";
  family: string | null;
  errorMessage: string | null;
  loadMs: number | null;
  pageBoundPage?: number | null;
}

export interface LineFitMetric {
  lineNumber: number;
  chosen: "centered" | "normal" | "jalt" | "scale-fit" | "basic";
  baseFill: number;
  finalFill: number;
  baseAvgGapPx: number;
  avgGapPx: number;
  overflowPx: number;
  scaledFontPx?: number;
}

export interface MushafFontAssetUrls {
  digitalKhattV2: string;
  uthmanicHafsV22: string;
  surahHeader: string;
  juzHeader: string;
  surahHeaderSvgUrl?: (surahNumber: number) => string | null;
  qpcV2PageFontUrl?: (pageNumber: number) => string;
}

/**
 * Abstract data provider interface consumed by all Mushaf reader components.
 * Phase 4 implements HTTP preview & in-memory fixture providers;
 * Phase 5 implements the immutable offline IndexedDB + Cache Storage provider.
 */
export interface MushafDataProvider {
  readonly kind: "private-http-preview" | "memory-fixture" | "offline-indexeddb";
  getManifest(): Promise<ReaderManifest>;
  getNavigation(): Promise<ReaderNavigation>;
  getPage(pageNumber: number): Promise<ReaderPageData>;
  getMutashabihatPhrase(phraseId: number): Promise<MutashabihatPhraseDetail | null>;
  getFontAssetUrls(): MushafFontAssetUrls;
}

/**
 * Optional integration callbacks for Phase 6 product shell integration
 * (audio playback, bookmarks, favorites, URL history) without duplicating stores.
 */
export interface ReaderIntegrationAdapters {
  onPositionChange?: (pos: CanonicalReadingPosition) => void;
  onPlayAyah?: (ayah: ReaderAyahMeta) => void;
  onSaveBookmark?: (pos: CanonicalReadingPosition) => void;
  onToggleFavorite?: (ayah: ReaderAyahMeta) => void;
}
