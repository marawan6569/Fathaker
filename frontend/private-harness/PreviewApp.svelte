<script lang="ts">
  import "../src/lib/mushaf/mushaf.css";
  import MushafReader from "../src/lib/mushaf/components/MushafReader.svelte";
  import { createHttpPreviewProvider, createMemoryFixtureProvider } from "../src/lib/mushaf/provider";
  import type {
    MushafDataProvider,
    PrintedRendererKind,
    ReadingMode,
    SurahHeaderStyle,
  } from "../src/lib/mushaf/types";

  const params = new URLSearchParams(
    typeof window !== "undefined" ? window.location.search : "",
  );
  const initialPage = Math.max(1, Math.min(604, Number(params.get("page")) || 1));
  const initialMode: ReadingMode =
    params.get("mode") === "flexible" ? "flexible" : "printed";
  const initialRenderer: PrintedRendererKind =
    params.get("renderer") === "qpc_v2_research" ? "qpc_v2_research" : "digital_khatt_v2";
  const VALID_HEADER_STYLES: SurahHeaderStyle[] = [
    "current_default",
    "madani_cartouche_font",
    "madani_cartouche_svg",
    "simple_svg",
  ];
  const paramHeaderStyle = params.get("headerStyle") as SurahHeaderStyle | null;
  let surahHeaderStyle = $state<SurahHeaderStyle>(
    paramHeaderStyle && VALID_HEADER_STYLES.includes(paramHeaderStyle)
      ? paramHeaderStyle
      : "current_default",
  );
  const initialVerseKey = params.get("ayah") || null;
  const initialDark = params.get("theme") === "dark";
  const fixtureMode = params.get("fixture") === "memory";
  const simulateFontError = params.get("simulateFontError") || "";
  const simulateQpcMismatch = params.get("simulateQpcMismatch") === "1";

  function buildInlineFixtureProvider(): MushafDataProvider {
    return createMemoryFixtureProvider({
      manifest: {
        contractSchema: "fathaker-reader-contract-v1",
        corpusCode: "hafs-asim-kufi",
        editionCode: "madani-1421h-15lines",
        editionNameArabic: "مصحف المدينة النبوية (١٤٢١هـ — عينة اختبارية دون شبكة)",
        editionNameEnglish: "Madani 1421H (Zero-Network Fixture)",
        layoutVersion: "fixture-v1",
        layoutContentSha256: "0".repeat(64),
        totalPages: 1,
        totalLines: 2,
        coveredTokens: 5,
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
      navigation: {
        editionCode: "madani-1421h-15lines",
        layoutVersion: "fixture-v1",
        totalPages: 1,
        surahs: [
          {
            number: 1,
            nameArabic: "الفاتحة",
            nameSimple: "Al-Fatihah",
            nameTransliterated: "Al-Fatihah",
            revelationPlace: "makkah",
            versesCount: 1,
            bismillahPre: false,
            startPage: 1,
            endPage: 1,
            headerLigature: null,
          },
        ],
        juz: [
          {
            number: 1,
            surahRelativeNumber: null,
            firstVerseKey: "1:1",
            firstLegacyVersePk: "S1V1",
            lastVerseKey: "1:1",
            surahNumber: 1,
            surahName: "الفاتحة",
            versesCount: 1,
            page: 1,
            juzLigature: "juz001",
          },
        ],
        hizb: [],
        rub: [],
        manzil: [],
        ruku: [],
        sajdas: [],
        pages: [
          {
            page: 1,
            lines: 2,
            juz: 1,
            hizb: 1,
            rub: 1,
            firstVerseKey: "1:1",
            lastVerseKey: "1:1",
            surahs: [1],
            juzLigature: "juz001",
          },
        ],
        ayahToPage: { "1:1": 1 },
      },
      pages: {
        1: {
          page: 1,
          lineCount: 2,
          isOpeningPage: true,
          juz: 1,
          hizb: 1,
          rub: 1,
          juzLigature: "juz001",
          surahs: [{ number: 1, nameArabic: "الفاتحة", headerLigature: null }],
          ayahs: [
            {
              verseKey: "1:1",
              legacyVersePk: "S1V1",
              surahNumber: 1,
              surahName: "الفاتحة",
              numberInSurah: 1,
              numberInCorpus: 1,
              semanticWordsCount: 4,
              juz: 1,
              hizb: 1,
              rub: 1,
              manzil: 1,
              ruku: 1,
              sajdaNumber: null,
              sajdaType: "",
              startsOnPage: true,
              endsOnPage: true,
            },
          ],
          lines: [
            {
              n: 1,
              t: "surah_name",
              c: true,
              surahNumber: 1,
              surahName: "الفاتحة",
              headerLigature: null,
            },
            {
              n: 2,
              t: "ayah",
              c: true,
              tokens: [
                { g: 1, loc: "1:1:1", vk: "1:1", s: 1, a: 1, w: 1, k: "w", h: "بِسْمِ", d: "بِسْمِ" },
                { g: 2, loc: "1:1:2", vk: "1:1", s: 1, a: 1, w: 2, k: "w", h: "ٱللَّهِ", d: "ٱللَّهِ" },
                { g: 3, loc: "1:1:3", vk: "1:1", s: 1, a: 1, w: 3, k: "w", h: "ٱلرَّحْمَـٰنِ", d: "ٱلرَّحْمَٰنِ" },
                { g: 4, loc: "1:1:4", vk: "1:1", s: 1, a: 1, w: 4, k: "w", h: "ٱلرَّحِيمِ", d: "ٱلرَّحِيمِ" },
                { g: 5, loc: "1:1:5", vk: "1:1", s: 1, a: 1, w: 5, k: "e", h: "١", d: "۝١" },
              ],
            },
          ],
          mutashabihat: {},
          quarantinedMutashabihat: {},
        },
      },
      fontUrls: {
        digitalKhattV2: "/__mushaf-fonts/DigitalKhattV2.otf",
        uthmanicHafsV22: "/__mushaf-fonts/UthmanicHafs_V22.woff2",
        surahHeader: "/__mushaf-fonts/header-surah-name.woff2",
        juzHeader: "/__mushaf-fonts/header-juz.woff2",
      },
    });
  }

  const provider: MushafDataProvider = fixtureMode
    ? buildInlineFixtureProvider()
    : createHttpPreviewProvider({
        dataBaseUrl: "/__mushaf-data",
        fontUrls: {
          digitalKhattV2:
            simulateFontError === "dk"
              ? "/__mushaf-fonts/MISSING_FONT_SIMULATION.otf"
              : "/__mushaf-fonts/DigitalKhattV2.otf",
          uthmanicHafsV22: "/__mushaf-fonts/UthmanicHafs_V22.woff2",
          surahHeader: "/__mushaf-fonts/header-surah-name.woff2",
          juzHeader: "/__mushaf-fonts/header-juz.woff2",
          surahHeaderSvgUrl: (surahNum) =>
            surahNum >= 2
              ? `/__mushaf-fonts/surah-name-svg/surah-${String(surahNum).padStart(3, "0")}.svg`
              : null,
          qpcV2PageFontUrl: (pageNum) =>
            simulateQpcMismatch
              ? `/__mushaf-fonts/qpc-v2/p${pageNum === 1 ? 2 : pageNum - 1}.woff2`
              : `/__mushaf-fonts/qpc-v2/p${pageNum}.woff2`,
        },
      });

  let adapterEventLog = $state("");
</script>

<header class="preview-shell-header">
  <div class="preview-shell-inner">
    <div class="preview-shell-brand">
      <img class="logo-light" src="/brand/logo-light.svg" alt="فذكر" width="110" height="42" />
      <img class="logo-dark" src="/brand/logo-dark.svg" alt="فذكر" width="110" height="42" />
      <div class="preview-shell-titles">
        <span class="preview-pill">معاينة تطويرية خاصة · المرحلة الرابعة</span>
        <h1>المصحف الشريف الجديد (طبعة المدينة ١٤٢١هـ — ١٥ سطراً)</h1>
      </div>
    </div>
    <div class="preview-shell-links">
      <label class="preview-header-style-control">
        <span class="preview-dev-tag">مقارنة تطويرية مؤقتة · عناوين السور:</span>
        <select
          id="preview-surah-header-style"
          aria-label="نمط عناوين السور للمقارنة التطويرية"
          bind:value={surahHeaderStyle}
        >
          <option value="current_default">الافتراضي الحالي (Font + إطار بسيط)</option>
          <option value="madani_cartouche_font">المقترح أ: إطار مدني ١٤٢١هـ + Font (62.7 KB)</option>
          <option value="madani_cartouche_svg">المقترح ب: إطار مدني ١٤٢١هـ + SVG (113 ملفاً)</option>
          <option value="simple_svg">أساس SVG فقط (بدون إطار مدني)</option>
        </select>
      </label>
      <a class="preview-report-link" href="http://127.0.0.1:4195/#p4">
        تقرير المرحلة الرابعة ↗
      </a>
    </div>
  </div>
</header>

<main id="mushaf-preview-main" tabindex="-1">
  <MushafReader
    {provider}
    {initialPage}
    {initialMode}
    {initialRenderer}
    {initialVerseKey}
    {initialDark}
    {surahHeaderStyle}
    syncUrlHash={!fixtureMode}
    adapters={{
      onPlayAyah: (a) => (adapterEventLog = `رابط الصوت (المرحلة ٦): ${a.verseKey} (${a.legacyVersePk ?? "—"})`),
      onSaveBookmark: (pos) => (adapterEventLog = `رابط الحفظ (المرحلة ٦): صفحة ${pos.page} · ${pos.verseKey ?? "—"}`),
      onToggleFavorite: (a) => (adapterEventLog = `رابط المفضلة (المرحلة ٦): ${a.verseKey}`),
    }}
    onTelemetry={(t) => {
      if (typeof window !== "undefined") {
        (window as unknown as Record<string, unknown>).__MUSHAF_V2_TELEMETRY__ = t;
      }
    }}
  />
  {#if adapterEventLog}
    <p class="preview-adapter-log" role="status" aria-live="polite">{adapterEventLog}</p>
  {/if}
</main>

<style>
  .preview-shell-header {
    background: var(--color-surface, #fff);
    border-bottom: 1px solid var(--color-border, #d5e1db);
    padding: 10px 14px;
  }
  .preview-shell-inner {
    max-width: 1240px;
    margin-inline: auto;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .preview-shell-brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .preview-shell-titles h1 {
    margin: 2px 0 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--color-ink, #173f39);
  }
  .preview-pill {
    display: inline-block;
    font-size: 11.5px;
    font-weight: 700;
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--color-accent-soft, #fcede4);
    color: var(--color-accent, #c45627);
  }
  .preview-shell-links {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .preview-header-style-control {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 10px;
    border: 1px dashed var(--color-accent, #c45627);
    background: var(--color-accent-soft, #fcede4);
    font-size: 12px;
    font-weight: 700;
    color: var(--color-ink, #173f39);
  }
  .preview-header-style-control select {
    font: inherit;
    font-weight: 600;
    min-block-size: 34px;
    padding: 4px 8px;
    border-radius: 8px;
    border: 1px solid var(--color-border, #d5e1db);
    background: var(--color-surface, #fff);
    color: var(--color-ink, #173f39);
  }
  .preview-report-link {
    display: inline-flex;
    align-items: center;
    min-block-size: 40px;
    padding: 6px 12px;
    border-radius: 10px;
    border: 1px solid var(--color-border, #d5e1db);
    background: var(--color-raised, #eef5f2);
    color: var(--color-ink, #173f39);
    text-decoration: none;
    font-size: 13px;
    font-weight: 600;
  }
  .preview-adapter-log {
    max-width: 1240px;
    margin: 0 auto 16px;
    padding: 8px 14px;
    text-align: center;
    font-size: 12.5px;
    color: var(--color-muted, #526b64);
  }
</style>
