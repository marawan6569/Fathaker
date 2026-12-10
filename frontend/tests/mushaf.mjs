import test from "node:test";
import assert from "node:assert/strict";
import {
  assertQpcPageFontMatches,
  buildFlexibleBlocksFromPage,
  extractCanonicalUnicodeAyah,
  extractCanonicalUnicodeRange,
  formatCodePoints,
  formatReaderHash,
  getAyahMutashabihatSpans,
  getTokenMutashabihatSpans,
  normalizeVerseKey,
  parseReaderHash,
  resolveCanonicalDestination,
  toArabicDigits,
  toLegacyVersePk,
} from "../src/lib/mushaf/engine.ts";
import { createMemoryFixtureProvider } from "../src/lib/mushaf/provider.ts";

const SAMPLE_NAV = {
  editionCode: "madani-1421h-15lines",
  layoutVersion: "qul-1703837716-2023-12-29",
  totalPages: 604,
  surahs: [
    {
      number: 1,
      nameArabic: "الفاتحة",
      nameSimple: "Al-Fatihah",
      nameTransliterated: "Al-Fatihah",
      revelationPlace: "makkah",
      versesCount: 7,
      bismillahPre: false,
      startPage: 1,
      endPage: 1,
      headerLigature: null,
    },
    {
      number: 2,
      nameArabic: "البقرة",
      nameSimple: "Al-Baqarah",
      nameTransliterated: "Al-Baqarah",
      revelationPlace: "madinah",
      versesCount: 286,
      bismillahPre: true,
      startPage: 2,
      endPage: 49,
      headerLigature: "surah002",
    },
    {
      number: 9,
      nameArabic: "التوبة",
      nameSimple: "At-Tawbah",
      nameTransliterated: "At-Tawbah",
      revelationPlace: "madinah",
      versesCount: 129,
      bismillahPre: false,
      startPage: 187,
      endPage: 207,
      headerLigature: "surah009",
    },
  ],
  juz: [
    {
      number: 1,
      surahRelativeNumber: null,
      firstVerseKey: "1:1",
      firstLegacyVersePk: "S1V1",
      lastVerseKey: "2:141",
      surahNumber: 1,
      surahName: "الفاتحة",
      versesCount: 148,
      page: 1,
      juzLigature: "juz001",
    },
  ],
  hizb: [
    {
      number: 1,
      surahRelativeNumber: null,
      firstVerseKey: "1:1",
      firstLegacyVersePk: "S1V1",
      lastVerseKey: "2:74",
      surahNumber: 1,
      surahName: "الفاتحة",
      versesCount: 81,
      page: 1,
      juzLigature: null,
    },
  ],
  rub: [
    {
      number: 106,
      surahRelativeNumber: null,
      firstVerseKey: "15:49",
      firstLegacyVersePk: "S15V49",
      lastVerseKey: "15:99",
      surahNumber: 15,
      surahName: "الحجر",
      versesCount: 51,
      page: 264,
      juzLigature: null,
    },
  ],
  manzil: [
    {
      number: 1,
      surahRelativeNumber: null,
      firstVerseKey: "1:1",
      firstLegacyVersePk: "S1V1",
      lastVerseKey: "4:176",
      surahNumber: 1,
      surahName: "الفاتحة",
      versesCount: 669,
      page: 1,
      juzLigature: null,
    },
  ],
  ruku: [
    {
      number: 1,
      surahRelativeNumber: 1,
      firstVerseKey: "1:1",
      firstLegacyVersePk: "S1V1",
      lastVerseKey: "1:7",
      surahNumber: 1,
      surahName: "الفاتحة",
      versesCount: 7,
      page: 1,
      juzLigature: null,
    },
  ],
  sajdas: [
    {
      number: 1,
      sajdaType: "recommended",
      verseKey: "7:206",
      legacyVersePk: "S7V206",
      surahNumber: 7,
      surahName: "الأعراف",
      numberInSurah: 206,
      page: 176,
    },
  ],
  pages: [
    {
      page: 1,
      lines: 8,
      juz: 1,
      hizb: 1,
      rub: 1,
      firstVerseKey: "1:1",
      lastVerseKey: "1:7",
      surahs: [1],
      juzLigature: "juz001",
    },
    {
      page: 2,
      lines: 8,
      juz: 1,
      hizb: 1,
      rub: 1,
      firstVerseKey: "2:1",
      lastVerseKey: "2:5",
      surahs: [2],
      juzLigature: "juz001",
    },
  ],
  ayahToPage: {
    "1:1": 1,
    "2:1": 2,
    "15:49": 264,
    "64:4": 556,
  },
};

const SAMPLE_PAGE_556 = {
  page: 556,
  lineCount: 15,
  isOpeningPage: false,
  juz: 28,
  hizb: 56,
  rub: 222,
  juzLigature: "juz028",
  surahs: [{ number: 64, nameArabic: "التغابن", headerLigature: "surah064" }],
  ayahs: [
    {
      verseKey: "64:4",
      legacyVersePk: "S64V4",
      surahNumber: 64,
      surahName: "التغابن",
      numberInSurah: 4,
      numberInCorpus: 5203,
      semanticWordsCount: 12,
      juz: 28,
      hizb: 56,
      rub: 222,
      manzil: 7,
      ruku: 490,
      sajdaNumber: null,
      sajdaType: "",
      startsOnPage: true,
      endsOnPage: true,
    },
  ],
  lines: [
    {
      n: 1,
      t: "ayah",
      c: false,
      tokens: [
        { g: 70001, loc: "64:4:1", vk: "64:4", s: 64, a: 4, w: 1, k: "w", h: "يَعْلَمُ", d: "يَعْلَمُ", q: "\uFC41" },
        { g: 70002, loc: "64:4:2", vk: "64:4", s: 64, a: 4, w: 2, k: "w", h: "مَا", d: "مَا", q: "\uFC42" },
        { g: 70003, loc: "64:4:3", vk: "64:4", s: 64, a: 4, w: 3, k: "w", h: "فِى", d: "فِي", q: "\uFC43" },
        { g: 70004, loc: "64:4:4", vk: "64:4", s: 64, a: 4, w: 4, k: "w", h: "ٱلسَّمَـٰوَٰتِ", d: "ٱلسَّمَٰوَٰتِ", q: "\uFC44" },
        { g: 70005, loc: "64:4:5", vk: "64:4", s: 64, a: 4, w: 5, k: "e", h: "٤", d: "۝٤", q: "\uFC45" },
      ],
    },
  ],
  mutashabihat: {
    "64:4": [
      {
        phraseId: 10,
        phrasePublicId: "hafs-asim-kufi:qul-2024-08-02:phrase:10",
        occurrenceId: "occ-10",
        wordFrom: 1,
        wordTo: 4,
        startGlobalIndex: 70001,
        endGlobalIndex: 70004,
        reviewStatus: "staged",
        approvalSource: "unverified",
        matchKind: "exact_uthmani",
        isApproved: false,
        belongsToBlockedSourcePhrase: false,
      },
      {
        phraseId: 20,
        phrasePublicId: "hafs-asim-kufi:qul-2024-08-02:phrase:20",
        occurrenceId: "occ-20",
        wordFrom: 2,
        wordTo: 4,
        startGlobalIndex: 70002,
        endGlobalIndex: 70004,
        reviewStatus: "staged",
        approvalSource: "unverified",
        matchKind: "exact_uthmani",
        isApproved: false,
        belongsToBlockedSourcePhrase: false,
      },
    ],
  },
  quarantinedMutashabihat: {},
};

test("canonical Unicode extraction uses qpc_hafs and excludes end markers and QPC V2 glyph codes", () => {
  const full = extractCanonicalUnicodeAyah(SAMPLE_PAGE_556, "64:4");
  assert.equal(full, "يَعْلَمُ مَا فِى ٱلسَّمَـٰوَٰتِ");
  assert.ok(!full.includes("\uFC41"));
  assert.ok(!full.includes("٤"));

  const sub = extractCanonicalUnicodeRange(SAMPLE_PAGE_556, 70002, 70005);
  assert.equal(sub.tokens.length, 3); // end marker #70005 excluded!
  assert.equal(sub.text, "مَا فِى ٱلسَّمَـٰوَٰتِ");
});

test("canonical token Mutashabihat lookup preserves overlapping phrases and excludes end markers", () => {
  const lineTokens = SAMPLE_PAGE_556.lines[0].tokens;
  const word2Spans = getTokenMutashabihatSpans(SAMPLE_PAGE_556, lineTokens[1]);
  assert.deepEqual(
    word2Spans.map((s) => s.phraseId),
    [10, 20],
  );
  // End marker token NEVER receives Mutashabihat highlights
  const endMarkerSpans = getTokenMutashabihatSpans(SAMPLE_PAGE_556, lineTokens[4]);
  assert.equal(endMarkerSpans.length, 0);
  assert.equal(getAyahMutashabihatSpans(SAMPLE_PAGE_556, "64:4").length, 2);
});

test("QPC V2 page font validation strictly rejects mismatched page fonts", () => {
  assert.doesNotThrow(() => assertQpcPageFontMatches(50, 50));
  assert.throws(() => assertQpcPageFontMatches(50, 51));
  assert.throws(() => assertQpcPageFontMatches(50, null));
  assert.throws(() => assertQpcPageFontMatches(0, 0));
  assert.equal(formatCodePoints("\uFC41"), "U+FC41");
});

test("canonical navigation, hash parsing, Rub 106 boundary, and mode preservation", () => {
  assert.equal(toArabicDigits(604), "٦٠٤");
  assert.equal(toLegacyVersePk("15:49"), "S15V49");
  assert.equal(normalizeVerseKey("S15V49"), "15:49");
  assert.equal(normalizeVerseKey("15:49"), "15:49");

  const rub106 = resolveCanonicalDestination(SAMPLE_NAV, {
    kind: "division",
    divisionType: "rub",
    number: 106,
  });
  assert.deepEqual(rub106, { page: 264, verseKey: "15:49" });

  const sj1 = resolveCanonicalDestination(SAMPLE_NAV, { kind: "sajda", number: 1 });
  assert.deepEqual(sj1, { page: 176, verseKey: "7:206" });

  const parsedLegacy = parseReaderHash("#page=2&ayah=S2V1", SAMPLE_NAV);
  assert.deepEqual(parsedLegacy, { page: 2, verseKey: "2:1" });

  const hash = formatReaderHash({
    page: 556,
    verseKey: "64:4",
    tokenLocation: "64:4:2",
    mode: "flexible",
  });
  assert.equal(hash, "#page=556&ayah=64%3A4&token=64%3A4%3A2&mode=flexible");
  assert.deepEqual(parseReaderHash(hash, SAMPLE_NAV), {
    page: 556,
    verseKey: "64:4",
    tokenLocation: "64:4:2",
    mode: "flexible",
  });
});

test("flexible blocks preserve Al-Fatiha / At-Tawbah Basmallah rules and fixture provider operates with zero network calls", async () => {
  const page2 = {
    page: 2,
    lineCount: 8,
    isOpeningPage: true,
    juz: 1,
    hizb: 1,
    rub: 1,
    juzLigature: "juz001",
    surahs: [{ number: 2, nameArabic: "البقرة", headerLigature: "surah002" }],
    ayahs: [
      {
        verseKey: "2:1",
        legacyVersePk: "S2V1",
        surahNumber: 2,
        surahName: "البقرة",
        numberInSurah: 1,
        numberInCorpus: 8,
        semanticWordsCount: 1,
        juz: 1,
        hizb: 1,
        rub: 1,
        manzil: 1,
        ruku: 2,
        sajdaNumber: null,
        sajdaType: "",
        startsOnPage: true,
        endsOnPage: true,
      },
    ],
    lines: [
      { n: 1, t: "surah_name", c: true, surahNumber: 2, surahName: "البقرة", headerLigature: "surah002" },
      { n: 2, t: "basmallah", c: true, text: "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ" },
      {
        n: 3,
        t: "ayah",
        c: true,
        tokens: [
          { g: 37, loc: "2:1:1", vk: "2:1", s: 2, a: 1, w: 1, k: "w", h: "الٓمٓ", d: "الٓمٓ" },
          { g: 38, loc: "2:1:2", vk: "2:1", s: 2, a: 1, w: 2, k: "e", h: "١", d: "۝١" },
        ],
      },
    ],
    mutashabihat: {},
    quarantinedMutashabihat: {},
  };

  const blocks = buildFlexibleBlocksFromPage(page2, SAMPLE_NAV);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].showSurahHeader, true);
  assert.equal(blocks[0].showBasmallah, true);

  const provider = createMemoryFixtureProvider({
    manifest: {
      contractSchema: "fathaker-reader-contract-v1",
      corpusCode: "hafs-asim-kufi",
      editionCode: "madani-1421h-15lines",
      editionNameArabic: "مصحف المدينة",
      editionNameEnglish: "Madani 1421H",
      layoutVersion: "v1",
      layoutContentSha256: "0".repeat(64),
      totalPages: 604,
      totalLines: 9046,
      coveredTokens: 83668,
      visibility: "public_eligible",
      containsPrivatePreviewData: false,
      includesQpcV2Research: false,
      excludedAssets: ["QCF_SurahHeader_COLOR-Regular"],
      surah1HeaderFallback: "styled_unicode_banner",
      renderProfiles: [],
      navigationSha256: "1".repeat(64),
      mutashabihatSha256: "2".repeat(64),
      attribution: {},
    },
    navigation: SAMPLE_NAV,
    pages: { 2: page2, 556: SAMPLE_PAGE_556 },
  });

  const fetched = await provider.getPage(556);
  assert.equal(fetched.page, 556);
  assert.equal(await provider.getMutashabihatPhrase(999), null);
});
