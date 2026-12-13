<script lang="ts">
  import { onMount } from "svelte";
  import {
    formatReaderHash,
    getPageTokens,
    getTokenMutashabihatSpans,
    parseReaderHash,
    resolveCanonicalDestination,
    toArabicDigits,
  } from "../engine";
  import { defaultFontManager, MushafFontManager } from "../fonts";
  import type {
    CanonicalReadingPosition,
    FontReadinessState,
    LineFitMetric,
    MushafDataProvider,
    MutashabihatPhraseDetail,
    PrintedRendererKind,
    ReaderIntegrationAdapters,
    ReaderManifest,
    ReaderNavigation,
    ReaderPageData,
    ReaderToken,
    ReadingMode,
  } from "../types";
  import MushafFlexibleReader from "./MushafFlexibleReader.svelte";
  import MushafInspectorPanel from "./MushafInspectorPanel.svelte";
  import MushafNavBar from "./MushafNavBar.svelte";
  import MushafPrintedPage from "./MushafPrintedPage.svelte";

  interface Props {
    provider: MushafDataProvider;
    fontManager?: MushafFontManager;
    initialPage?: number;
    initialMode?: ReadingMode;
    initialRenderer?: PrintedRendererKind;
    initialVerseKey?: string | null;
    initialDark?: boolean;
    manageDocumentTheme?: boolean;
    syncUrlHash?: boolean;
    adapters?: ReaderIntegrationAdapters;
    onThemeToggle?: (nextDark: boolean) => void;
    onTelemetry?: (telemetry: {
      page: number;
      mode: ReadingMode;
      renderer: PrintedRendererKind;
      pageLoadMs: number;
      fontState: FontReadinessState;
      fitMs: number;
      lineMetrics: LineFitMetric[];
    }) => void;
  }

  let {
    provider,
    fontManager = defaultFontManager,
    initialPage = 1,
    initialMode = "printed",
    initialRenderer = "digital_khatt_v2",
    initialVerseKey = null,
    initialDark = false,
    manageDocumentTheme = true,
    syncUrlHash = true,
    adapters,
    onThemeToggle,
    onTelemetry,
  }: Props = $props();

  let manifest = $state<ReaderManifest | null>(null);
  let navigation = $state<ReaderNavigation | null>(null);
  let pageData = $state<ReaderPageData | null>(null);
  let loadError = $state<string | null>(null);

  let currentPage = $state(1);
  let mode = $state<ReadingMode>("printed");
  let printedRenderer = $state<PrintedRendererKind>("digital_khatt_v2");
  let showMutashabihat = $state(true);
  let fontScale = $state(100);
  let enableJalt = $state(true);
  let dark = $state(false);

  let selectedToken = $state<ReaderToken | null>(null);
  let selectedVerseKey = $state<string | null>(null);
  let activePhraseId = $state<number | null>(null);
  let activePhraseDetail = $state<MutashabihatPhraseDetail | null>(null);

  let statusMessage = $state("");
  let pageLoadMs = $state(0);
  let lastFitMs = $state(0);
  let lastLineMetrics = $state<LineFitMetric[]>([]);

  let dkFontState = $state<FontReadinessState>({
    status: "idle",
    family: null,
    errorMessage: null,
    loadMs: null,
  });
  let hafsFontState = $state<FontReadinessState>({
    status: "idle",
    family: null,
    errorMessage: null,
    loadMs: null,
  });
  let qpcFontState = $state<FontReadinessState>({
    status: "idle",
    family: null,
    errorMessage: null,
    loadMs: null,
    pageBoundPage: null,
  });
  let headerFontReady = $state(false);
  let juzFontReady = $state(false);

  let pageRequestSeq = 0;
  let touchStartX = 0;
  let touchStartY = 0;

  let activePrintedFontState = $derived(
    printedRenderer === "qpc_v2_research" ? qpcFontState : dkFontState,
  );

  let selectedAyah = $derived(
    pageData && selectedVerseKey
      ? (pageData.ayahs.find((a) => a.verseKey === selectedVerseKey) ?? null)
      : null,
  );

  let currentSurahNumber = $derived(
    selectedAyah?.surahNumber ?? pageData?.surahs[0]?.number ?? 1,
  );

  let allowQpcResearch = $derived(Boolean(manifest?.includesQpcV2Research));

  function announce(msg: string) {
    statusMessage = msg;
  }

  function emitPosition() {
    const pos: CanonicalReadingPosition = {
      page: currentPage,
      verseKey: selectedVerseKey,
      tokenLocation: selectedToken?.loc ?? null,
      globalTokenIndex: selectedToken?.g ?? null,
      mode,
    };
    adapters?.onPositionChange?.(pos);
    if (syncUrlHash && typeof window !== "undefined") {
      const nextHash = formatReaderHash(pos);
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, "", nextHash);
      }
    }
  }

  async function ensureActiveFonts(pageNum: number) {
    const urls = provider.getFontAssetUrls();
    void fontManager.ensureHeaders(urls).then((h) => {
      headerFontReady = h.surahHeader.status === "ready";
      juzFontReady = h.juzHeader.status === "ready";
    });

    // Always ensure the semantic Uthmanic Hafs font is loaded as well so the
    // inspector panel (QPC Hafs word sample + related Mutashabihat ayah snippets)
    // never renders fallback tofu boxes while in Printed Mode.
    const loadHafs = async () => {
      if (hafsFontState.status !== "ready") {
        hafsFontState = { status: "loading", family: null, errorMessage: null, loadMs: null };
        hafsFontState = await fontManager.ensureUthmanicHafs(urls);
      }
    };

    if (mode === "flexible") {
      await loadHafs();
      return;
    }

    const printedPromise =
      printedRenderer === "digital_khatt_v2"
        ? (async () => {
            if (dkFontState.status !== "ready") {
              dkFontState = { status: "loading", family: null, errorMessage: null, loadMs: null };
              dkFontState = await fontManager.ensureDigitalKhatt(urls);
            }
          })()
        : (async () => {
            qpcFontState = {
              status: "loading",
              family: null,
              errorMessage: null,
              loadMs: null,
              pageBoundPage: null,
            };
            qpcFontState = await fontManager.ensureQpcV2PageFont(urls, pageNum);
          })();

    await Promise.all([printedPromise, loadHafs()]);
  }

  async function loadPage(
    pageNum: number,
    options: { focusVerseKey?: string | null; focusWordPos?: number | null } = {},
  ) {
    const seq = ++pageRequestSeq;
    const clamped = Math.max(1, Math.min(navigation?.totalPages ?? 604, Math.floor(pageNum)));
    currentPage = clamped;
    loadError = null;

    const t0 = performance.now();
    try {
      const [data] = await Promise.all([
        provider.getPage(clamped),
        ensureActiveFonts(clamped),
      ]);
      if (seq !== pageRequestSeq) return;
      pageData = data;
      pageLoadMs = +(performance.now() - t0).toFixed(2);

      // Restore or initialize canonical word/ayah focus
      const allTokens = getPageTokens(data).filter((t) => t.k === "w");
      let targetToken: ReaderToken | null = null;
      if (options.focusVerseKey) {
        if (options.focusWordPos) {
          targetToken =
            allTokens.find(
              (t) => t.vk === options.focusVerseKey && t.w === options.focusWordPos,
            ) ?? null;
        }
        if (!targetToken) {
          targetToken = allTokens.find((t) => t.vk === options.focusVerseKey) ?? null;
        }
      }
      if (!targetToken && selectedVerseKey) {
        targetToken = allTokens.find((t) => t.vk === selectedVerseKey) ?? null;
      }
      if (!targetToken) {
        targetToken = allTokens[0] ?? null;
      }

      if (targetToken) {
        await selectToken(targetToken, false);
      } else {
        selectedToken = null;
        selectedVerseKey = null;
        activePhraseId = null;
        activePhraseDetail = null;
      }

      emitPosition();
      // Warm adjacent page silently in background (zero per-token network calls)
      if (clamped < (navigation?.totalPages ?? 604)) {
        void provider.getPage(clamped + 1).catch(() => {});
      }
    } catch (err) {
      if (seq !== pageRequestSeq) return;
      loadError = err instanceof Error ? err.message : String(err);
    }
  }

  async function selectToken(token: ReaderToken, updateHash = true) {
    if (!pageData || token.k !== "w") return;
    selectedToken = token;
    selectedVerseKey = token.vk;
    const spans = getTokenMutashabihatSpans(pageData, token);
    if (spans.length > 0) {
      const preferred =
        activePhraseId !== null && spans.some((s) => s.phraseId === activePhraseId)
          ? activePhraseId
          : spans[0].phraseId;
      await selectPhrase(preferred);
    } else {
      const ayahSpans = pageData.mutashabihat[token.vk] ?? [];
      if (ayahSpans.length > 0) {
        await selectPhrase(ayahSpans[0].phraseId);
      } else {
        activePhraseId = null;
        activePhraseDetail = null;
      }
    }
    if (updateHash) emitPosition();
  }

  async function selectPhrase(phraseId: number | null) {
    activePhraseId = phraseId;
    if (phraseId === null) {
      activePhraseDetail = null;
      return;
    }
    try {
      activePhraseDetail = await provider.getMutashabihatPhrase(phraseId);
    } catch {
      activePhraseDetail = null;
    }
  }

  async function changeMode(nextMode: ReadingMode) {
    if (nextMode === mode) return;
    mode = nextMode;
    await ensureActiveFonts(currentPage);
    emitPosition();
    announce(
      nextMode === "flexible"
        ? `تم التبديل إلى القراءة المرنة مع حفظ الموضع (${selectedVerseKey ?? `صفحة ${toArabicDigits(currentPage)}`})`
        : `تم التبديل إلى المصحف المطبوع مع حفظ الموضع (${selectedVerseKey ?? `صفحة ${toArabicDigits(currentPage)}`})`,
    );
  }

  async function changePrintedRenderer(nextRenderer: PrintedRendererKind) {
    printedRenderer = nextRenderer;
    await ensureActiveFonts(currentPage);
    announce(
      nextRenderer === "qpc_v2_research"
        ? "تم تفعيل محرك المقارنة البحثية الخاصة QPC V2"
        : "تم تفعيل محرك Digital Khatt V2 المعتمد",
    );
  }

  function handleGoSurah(surahNumber: number) {
    if (!navigation) return;
    const dest = resolveCanonicalDestination(navigation, { kind: "surah", surahNumber });
    if (dest) void loadPage(dest.page, { focusVerseKey: dest.verseKey });
  }

  function handleGoAyah(surahNumber: number, ayahNumber: number) {
    if (!navigation) return;
    const dest = resolveCanonicalDestination(navigation, {
      kind: "ayah",
      verseKey: `${surahNumber}:${ayahNumber}`,
    });
    if (dest) void loadPage(dest.page, { focusVerseKey: dest.verseKey });
  }

  function handleGoDivision(
    type: "juz" | "hizb" | "rub" | "manzil" | "ruku" | "sajda",
    num: number,
  ) {
    if (!navigation) return;
    const dest =
      type === "sajda"
        ? resolveCanonicalDestination(navigation, { kind: "sajda", number: num })
        : resolveCanonicalDestination(navigation, {
            kind: "division",
            divisionType: type,
            number: num,
          });
    if (dest) void loadPage(dest.page, { focusVerseKey: dest.verseKey });
  }

  function handleKeydown(event: KeyboardEvent) {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      (event.target instanceof Element &&
        event.target.closest("input,select,textarea,button,dialog"))
    ) {
      return;
    }
    // Natural Arabic RTL keyboard navigation: ArrowLeft = Next page, ArrowRight = Previous page
    if (event.key === "ArrowLeft" && currentPage < (navigation?.totalPages ?? 604)) {
      event.preventDefault();
      void loadPage(currentPage + 1);
    } else if (event.key === "ArrowRight" && currentPage > 1) {
      event.preventDefault();
      void loadPage(currentPage - 1);
    }
  }

  function handleTouchStart(event: TouchEvent) {
    touchStartX = event.touches[0].clientX;
    touchStartY = event.touches[0].clientY;
  }

  function handleTouchEnd(event: TouchEvent) {
    const dx = event.changedTouches[0].clientX - touchStartX;
    const dy = event.changedTouches[0].clientY - touchStartY;
    if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      // Swipe right-to-left (dx < 0) in RTL advances to previous? Wait: in Arabic RTL book,
      // dragging finger right -> turns to next page; dragging left -> goes back.
      // Match existing Fathaker Mushaf swipe convention (dx = start - end => Math.sign(dx))
      const step = dx < 0 ? -1 : 1;
      const target = currentPage + step;
      if (target >= 1 && target <= (navigation?.totalPages ?? 604)) {
        void loadPage(target);
      }
    }
  }

  function toggleTheme() {
    dark = !dark;
    if (onThemeToggle) {
      onThemeToggle(dark);
    } else if (manageDocumentTheme && typeof document !== "undefined") {
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    }
  }

  onMount(() => {
    currentPage = initialPage;
    mode = initialMode;
    printedRenderer = initialRenderer;
    selectedVerseKey = initialVerseKey;
    if (manageDocumentTheme) {
      dark = initialDark;
      if (typeof document !== "undefined") {
        document.documentElement.dataset.theme = dark ? "dark" : "light";
      }
    } else if (typeof document !== "undefined") {
      dark = document.documentElement.dataset.theme === "dark";
    }

    let themeObserver: MutationObserver | undefined;
    if (!manageDocumentTheme && typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
      themeObserver = new MutationObserver(() => {
        dark = document.documentElement.dataset.theme === "dark";
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }

    const onHashChange = () => {
      if (!syncUrlHash || !navigation || typeof window === "undefined") return;
      const parsed = parseReaderHash(window.location.hash, navigation);
      if (parsed.mode && parsed.mode !== mode) mode = parsed.mode;
      const targetPage = parsed.page ?? currentPage;
      const targetVerse = parsed.verseKey ?? null;
      if (targetPage !== currentPage || (targetVerse && targetVerse !== selectedVerseKey)) {
        void loadPage(targetPage, { focusVerseKey: targetVerse });
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("hashchange", onHashChange);
    }

    void (async () => {
      try {
        const [m, nav] = await Promise.all([
          provider.getManifest(),
          provider.getNavigation(),
        ]);
        manifest = m;
        navigation = nav;

        let startPage = initialPage;
        let startVerse = initialVerseKey;
        if (syncUrlHash && typeof window !== "undefined" && window.location.hash) {
          const parsed = parseReaderHash(window.location.hash, nav);
          if (parsed.mode) mode = parsed.mode;
          if (parsed.page) startPage = parsed.page;
          if (parsed.verseKey) startVerse = parsed.verseKey;
        }
        await loadPage(startPage, { focusVerseKey: startVerse });
      } catch (err) {
        loadError = err instanceof Error ? err.message : String(err);
      }
    })();

    return () => {
      themeObserver?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener("hashchange", onHashChange);
      }
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  class="mushaf-v2-root"
  data-reading-mode={mode}
  data-theme={dark ? "dark" : "light"}
  dir="rtl"
  lang="ar"
>
  {#if loadError}
    <div class="mushaf-v2-font-error" role="alert">
      <h2>تعذّر تحميل بيانات المصحف</h2>
      <p dir="ltr">{loadError}</p>
    </div>
  {:else if !navigation || !manifest}
    <div class="mushaf-v2-loading-frame" role="status" aria-live="polite">
      <p class="mushaf-v2-loading-label">جارٍ تحميل فهرس المصحف الشريف (طبعة ١٤٢١هـ)…</p>
    </div>
  {:else}
    <MushafNavBar
      {navigation}
      {currentPage}
      {currentSurahNumber}
      {mode}
      {printedRenderer}
      {allowQpcResearch}
      {showMutashabihat}
      {fontScale}
      {enableJalt}
      {dark}
      onGoPage={(p) => void loadPage(p)}
      onGoSurah={handleGoSurah}
      onGoAyah={handleGoAyah}
      onGoDivision={handleGoDivision}
      onChangeMode={(m) => void changeMode(m)}
      onChangePrintedRenderer={(r) => void changePrintedRenderer(r)}
      onToggleMutashabihat={() => {
        showMutashabihat = !showMutashabihat;
        announce(showMutashabihat ? "تم إظهار تظليل المتشابهات" : "تم إخفاء تظليل المتشابهات");
      }}
      onChangeFontScale={(sc) => (fontScale = sc)}
      onToggleJalt={() => (enableJalt = !enableJalt)}
      onToggleTheme={toggleTheme}
    />

    <div class="mushaf-v2-workspace">
      <div
        class="mushaf-v2-stage"
        role="region"
        aria-label="صفحة القراءة"
        ontouchstart={handleTouchStart}
        ontouchend={handleTouchEnd}
      >
        {#if pageData}
          {#if mode === "printed"}
            <MushafPrintedPage
              {pageData}
              renderer={printedRenderer}
              fontState={activePrintedFontState}
              {headerFontReady}
              hafsFontReady={hafsFontState.status === "ready"}
              {juzFontReady}
              {enableJalt}
              {showMutashabihat}
              {selectedVerseKey}
              selectedTokenGlobalIndex={selectedToken?.g ?? null}
              {activePhraseId}
              onSelectToken={(tok) => void selectToken(tok)}
              onCopyUnicode={(_txt, n) =>
                announce(`تم نسخ ${toArabicDigits(n)} كلمة بنص Unicode معتمد`)}
              onFallbackToFlexible={() => void changeMode("flexible")}
              onLineMetrics={(metrics, fitMs) => {
                lastLineMetrics = metrics;
                lastFitMs = fitMs;
                onTelemetry?.({
                  page: pageData!.page,
                  mode,
                  renderer: printedRenderer,
                  pageLoadMs,
                  fontState: activePrintedFontState,
                  fitMs,
                  lineMetrics: metrics,
                });
              }}
            />
          {:else}
            <MushafFlexibleReader
              {pageData}
              {navigation}
              fontState={hafsFontState}
              {headerFontReady}
              {fontScale}
              {showMutashabihat}
              {selectedVerseKey}
              selectedTokenGlobalIndex={selectedToken?.g ?? null}
              {activePhraseId}
              onSelectToken={(tok) => void selectToken(tok)}
              onCopyUnicode={(_txt, n) =>
                announce(`تم نسخ ${toArabicDigits(n)} كلمة بنص Unicode معتمد`)}
            />
          {/if}
        {/if}
      </div>

      {#if pageData}
        <MushafInspectorPanel
          {pageData}
          {selectedToken}
          {selectedAyah}
          {activePhraseId}
          {activePhraseDetail}
          visibility={manifest.visibility}
          showQpcCodepoints={allowQpcResearch}
          {adapters}
          onSelectPhrase={(pid) => void selectPhrase(pid)}
          onNavigateToAyah={(p, vk, w) =>
            void loadPage(p, { focusVerseKey: vk, focusWordPos: w })}
          onCopyFeedback={(msg) => announce(msg)}
        />
      {/if}
    </div>

    <div class="mushaf-v2-status-bar" role="status" aria-live="polite">
      {statusMessage}
    </div>
  {/if}
</div>
