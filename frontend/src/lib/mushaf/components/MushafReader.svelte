<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import {
    extractCanonicalUnicodeAyah,
    formatReaderHash,
    getAyahMutashabihatSpans,
    getPageTokens,
    getTokenMutashabihatSpans,
    parseReaderHash,
    resolveCanonicalDestination,
    toArabicDigits,
  } from "../engine";
  import { defaultFontManager, FONT_FAMILIES, MushafFontManager } from "../fonts";
  import type {
    CanonicalReadingPosition,
    FontReadinessState,
    LineFitMetric,
    MushafDataProvider,
    MutashabihatPhraseDetail,
    PrintedRendererKind,
    ReaderAyahMeta,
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
    variant?: "harness" | "product";
    initialPage?: number;
    initialMode?: ReadingMode;
    initialRenderer?: PrintedRendererKind;
    initialVerseKey?: string | null;
    initialShowMutashabihat?: boolean;
    initialFontScale?: number;
    initialDark?: boolean;
    manageDocumentTheme?: boolean;
    syncUrlHash?: boolean;
    favoriteAyahs?: string[];
    playingVerseKey?: string | null;
    isAudioPlaying?: boolean;
    adapters?: ReaderIntegrationAdapters;
    productActions?: Snippet<[{ currentPage: number; currentSurahNumber: number; mode: ReadingMode; selectedAyah: ReaderAyahMeta | null }]>;
    onShowMutashabihatChange?: (show: boolean) => void;
    onFontScaleChange?: (scale: number) => void;
    onOpenMutashabihat?: (ayah: ReaderAyahMeta, page: number, initialPhraseId?: number | null) => void;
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
    variant = "harness",
    initialPage = 1,
    initialMode = "printed",
    initialRenderer = "digital_khatt_v2",
    initialVerseKey = null,
    initialShowMutashabihat,
    initialFontScale = 100,
    initialDark = false,
    manageDocumentTheme = true,
    syncUrlHash = true,
    favoriteAyahs = [],
    playingVerseKey = null,
    isAudioPlaying = false,
    adapters,
    productActions,
    onShowMutashabihatChange,
    onFontScaleChange,
    onOpenMutashabihat,
    onThemeToggle,
    onTelemetry,
  }: Props = $props();

  // Compute synchronous initial state from already-hydrated provider & font caches
  // to eliminate route-transition loading/skeleton flashes on repeat visits.
  function computeInitialSync() {
    const nav = provider.getCachedNavigation?.() ?? null;
    const man = provider.getCachedManifest?.() ?? null;
    let startPage = initialPage;
    let startMode: ReadingMode = initialMode;
    let startVerse: string | null = initialVerseKey;
    if (syncUrlHash && typeof window !== "undefined" && window.location.hash) {
      const parsed = parseReaderHash(window.location.hash, nav);
      if (parsed.mode) startMode = parsed.mode;
      if (parsed.page) startPage = parsed.page;
      if (parsed.verseKey) startVerse = parsed.verseKey;
    }
    const cachedPage = nav ? (provider.getCachedPage?.(startPage) ?? null) : null;
    const startShowMut =
      initialShowMutashabihat !== undefined ? initialShowMutashabihat : variant !== "product";
    const startDark =
      typeof document !== "undefined" && !manageDocumentTheme
        ? document.documentElement.dataset.theme === "dark"
        : initialDark;
    const startDk = fontManager.getLoadedState(FONT_FAMILIES.digitalKhattV2);
    const startHafs = fontManager.getLoadedState(FONT_FAMILIES.uthmanicHafsV22);
    const startHeaderReady = fontManager.isLoaded(FONT_FAMILIES.surahHeader);
    const startJuzReady = fontManager.isLoaded(FONT_FAMILIES.juzHeader);
    return {
      man,
      nav,
      cachedPage,
      startPage,
      startMode,
      startRenderer: initialRenderer,
      startVerse,
      startShowMut,
      startFontScale: initialFontScale,
      startDark,
      startDk,
      startHafs,
      startHeaderReady,
      startJuzReady,
    };
  }

  const syncInit = computeInitialSync();

  let manifest = $state<ReaderManifest | null>(syncInit.man);
  let navigation = $state<ReaderNavigation | null>(syncInit.nav);
  let pageData = $state<ReaderPageData | null>(syncInit.cachedPage);
  let loadError = $state<string | null>(null);

  let currentPage = $state(syncInit.startPage);
  let mode = $state<ReadingMode>(syncInit.startMode);
  let printedRenderer = $state<PrintedRendererKind>(syncInit.startRenderer);
  let showMutashabihat = $state(syncInit.startShowMut);
  let fontScale = $state(syncInit.startFontScale);
  let enableJalt = $state(true);
  let dark = $state(syncInit.startDark);

  let selectedToken = $state<ReaderToken | null>(null);
  let selectedVerseKey = $state<string | null>(syncInit.startVerse);
  let activePhraseId = $state<number | null>(null);
  let activePhraseDetail = $state<MutashabihatPhraseDetail | null>(null);

  let statusMessage = $state("");
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let pageLoadMs = $state(0);
  let lastFitMs = $state(0);
  let lastLineMetrics = $state<LineFitMetric[]>([]);

  const IDLE_FONT: FontReadinessState = {
    status: "idle",
    family: null,
    errorMessage: null,
    loadMs: null,
  };

  let dkFontState = $state<FontReadinessState>(syncInit.startDk ?? { ...IDLE_FONT });
  let hafsFontState = $state<FontReadinessState>(syncInit.startHafs ?? { ...IDLE_FONT });
  let qpcFontState = $state<FontReadinessState>({
    ...IDLE_FONT,
    pageBoundPage: null,
  });
  let headerFontReady = $state(syncInit.startHeaderReady);
  let juzFontReady = $state(syncInit.startJuzReady);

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

  let selectedAyahMutCount = $derived.by(() => {
    if (!pageData || !selectedAyah) return 0;
    const spans = getAyahMutashabihatSpans(pageData, selectedAyah.verseKey);
    return new Set(spans.map((s) => s.phraseId)).size;
  });

  let selectedAyahIsFavorite = $derived(
    Boolean(selectedAyah && favoriteAyahs.includes(selectedAyah.verseKey)),
  );

  let currentSurahNumber = $derived(
    selectedAyah?.surahNumber ?? pageData?.surahs[0]?.number ?? 1,
  );

  let currentJuz = $derived(
    pageData?.juz ?? navigation?.pages[currentPage - 1]?.juz ?? 1,
  );

  let allowQpcResearch = $derived(
    variant === "harness" && Boolean(manifest?.includesQpcV2Research),
  );

  function announce(msg: string) {
    statusMessage = msg;
    clearTimeout(statusTimer);
    if (variant === "product" && msg) {
      statusTimer = setTimeout(() => {
        statusMessage = "";
      }, 3600);
    }
  }

  function emitPosition(pushHistory = false) {
    const pos: CanonicalReadingPosition = {
      page: currentPage,
      verseKey: selectedVerseKey,
      tokenLocation: variant === "harness" ? (selectedToken?.loc ?? null) : null,
      globalTokenIndex: variant === "harness" ? (selectedToken?.g ?? null) : null,
      mode,
    };
    adapters?.onPositionChange?.(pos);
    if (syncUrlHash && typeof window !== "undefined") {
      const nextHash = formatReaderHash(pos);
      if (window.location.hash !== nextHash) {
        if (pushHistory) {
          window.history.pushState(window.history.state, "", nextHash);
        } else {
          window.history.replaceState(window.history.state, "", nextHash);
        }
      }
    }
  }

  async function ensureActiveFonts(pageNum: number) {
    const urls = provider.getFontAssetUrls();
    if (!headerFontReady || !juzFontReady) {
      void fontManager.ensureHeaders(urls).then((h) => {
        headerFontReady = h.surahHeader.status === "ready";
        juzFontReady = h.juzHeader.status === "ready";
      });
    }

    const loadHafs = async () => {
      if (hafsFontState.status === "ready") return;
      const already = fontManager.getLoadedState(FONT_FAMILIES.uthmanicHafsV22);
      if (already) {
        hafsFontState = already;
        return;
      }
      hafsFontState = { status: "loading", family: null, errorMessage: null, loadMs: null };
      hafsFontState = await fontManager.ensureUthmanicHafs(urls);
    };

    if (mode === "flexible") {
      await loadHafs();
      return;
    }

    const printedPromise =
      printedRenderer === "digital_khatt_v2"
        ? (async () => {
            if (dkFontState.status === "ready") return;
            const already = fontManager.getLoadedState(FONT_FAMILIES.digitalKhattV2);
            if (already) {
              dkFontState = already;
              return;
            }
            dkFontState = { status: "loading", family: null, errorMessage: null, loadMs: null };
            dkFontState = await fontManager.ensureDigitalKhatt(urls);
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
    options: { focusVerseKey?: string | null; focusWordPos?: number | null; pushHistory?: boolean } = {},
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
      if (!targetToken && variant === "harness") {
        if (selectedVerseKey) {
          targetToken = allTokens.find((t) => t.vk === selectedVerseKey) ?? null;
        }
        if (!targetToken) {
          targetToken = allTokens[0] ?? null;
        }
      }

      if (targetToken) {
        await selectToken(targetToken, false, false);
      } else {
        selectedToken = null;
        selectedVerseKey = null;
        activePhraseId = null;
        activePhraseDetail = null;
      }

      emitPosition(Boolean(options.pushHistory));
      // Warm adjacent page silently in background (zero per-token network calls)
      if (clamped < (navigation?.totalPages ?? 604)) {
        void provider.getPage(clamped + 1).catch(() => {});
      }
    } catch (err) {
      if (seq !== pageRequestSeq) return;
      loadError = err instanceof Error ? err.message : String(err);
    }
  }

  export function goToPage(pageNum: number, focusVerseKey: string | null = null) {
    void loadPage(pageNum, { focusVerseKey });
  }

  export function clearSelection() {
    selectedToken = null;
    selectedVerseKey = null;
    activePhraseId = null;
    activePhraseDetail = null;
    emitPosition(false);
  }

  async function selectToken(token: ReaderToken, updateHash = true, fromUserTap = true) {
    if (!pageData || token.k !== "w") return;
    selectedToken = token;
    selectedVerseKey = token.vk;
    const spans = getTokenMutashabihatSpans(pageData, token);

    if (variant === "product" && fromUserTap && showMutashabihat && spans.length > 0 && onOpenMutashabihat) {
      const ayah = pageData.ayahs.find((a) => a.verseKey === token.vk);
      if (ayah) {
        if (updateHash) emitPosition(false);
        onOpenMutashabihat(ayah, pageData.page, spans[0].phraseId);
        return;
      }
    }

    if (variant === "harness") {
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
    }
    if (updateHash) emitPosition(false);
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

  async function copySelectedAyah() {
    if (!pageData || !selectedAyah) return;
    const unicode = extractCanonicalUnicodeAyah(pageData, selectedAyah.verseKey);
    if (!unicode) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(unicode);
      } else {
        const ta = document.createElement("textarea");
        ta.value = unicode;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      announce(`تم نسخ سورة ${selectedAyah.surahName} · الآية ${toArabicDigits(selectedAyah.numberInSurah)}`);
    } catch {
      announce("تعذر النسخ إلى الحافظة");
    }
  }

  async function changeMode(nextMode: ReadingMode) {
    if (nextMode === mode) return;
    mode = nextMode;
    await ensureActiveFonts(currentPage);
    emitPosition(false);
    announce(
      nextMode === "flexible"
        ? "تم التبديل إلى القراءة المرنة"
        : "تم التبديل إلى المصحف المطبوع",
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
    if (dest) {
      void loadPage(dest.page, {
        focusVerseKey: variant === "product" ? null : dest.verseKey,
        pushHistory: variant === "product",
      });
    }
  }

  function handleGoAyah(surahNumber: number, ayahNumber: number) {
    if (!navigation) return;
    const dest = resolveCanonicalDestination(navigation, {
      kind: "ayah",
      verseKey: `${surahNumber}:${ayahNumber}`,
    });
    if (dest) {
      void loadPage(dest.page, {
        focusVerseKey: dest.verseKey,
        pushHistory: variant === "product",
      });
    }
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
    if (dest) {
      void loadPage(dest.page, {
        focusVerseKey: variant === "product" && type !== "sajda" ? null : dest.verseKey,
        pushHistory: variant === "product",
      });
    }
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
    if (variant === "product" && event.key === "Escape" && selectedAyah) {
      clearSelection();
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
    const endX = event.changedTouches[0].clientX;
    const endY = event.changedTouches[0].clientY;
    const dx = touchStartX - endX;
    const dy = endY - touchStartY;
    if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      // Match approved Fathaker Mushaf swipe convention:
      // swipe left (start > end, dx > 0) -> next page; swipe right (dx < 0) -> previous page.
      const step = Math.sign(dx);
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
      window.addEventListener("popstate", onHashChange);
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
      clearTimeout(statusTimer);
      themeObserver?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener("hashchange", onHashChange);
        window.removeEventListener("popstate", onHashChange);
      }
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  class="mushaf-v2-root"
  class:is-product={variant === "product"}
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
      <p class="mushaf-v2-loading-label">جارٍ تجهيز المصحف الشريف…</p>
    </div>
  {:else}
    <MushafNavBar
      {navigation}
      {currentPage}
      {currentSurahNumber}
      {currentJuz}
      {mode}
      {printedRenderer}
      {variant}
      {allowQpcResearch}
      {showMutashabihat}
      {fontScale}
      {enableJalt}
      {dark}
      onGoPage={(p) => void loadPage(p, { pushHistory: variant === "product" })}
      onGoSurah={handleGoSurah}
      onGoAyah={handleGoAyah}
      onGoDivision={handleGoDivision}
      onChangeMode={(m) => void changeMode(m)}
      onChangePrintedRenderer={(r) => void changePrintedRenderer(r)}
      onToggleMutashabihat={() => {
        showMutashabihat = !showMutashabihat;
        onShowMutashabihatChange?.(showMutashabihat);
        announce(showMutashabihat ? "تم إظهار المتشابهات" : "تم إخفاء المتشابهات");
      }}
      onChangeFontScale={(sc) => {
        fontScale = sc;
        onFontScaleChange?.(sc);
      }}
      onToggleJalt={variant === "harness" ? () => (enableJalt = !enableJalt) : undefined}
      onToggleTheme={variant === "harness" ? toggleTheme : undefined}
    />

    <div class="mushaf-v2-workspace" class:is-product={variant === "product"}>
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
              {variant}
              {enableJalt}
              {showMutashabihat}
              {selectedVerseKey}
              {playingVerseKey}
              selectedTokenGlobalIndex={variant === "harness" ? (selectedToken?.g ?? null) : null}
              {activePhraseId}
              onSelectToken={(tok) => void selectToken(tok, true, true)}
              onCopyUnicode={(_txt, n) =>
                announce(`تم نسخ ${toArabicDigits(n)} كلمة`)}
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
              {variant}
              {fontScale}
              {showMutashabihat}
              {selectedVerseKey}
              {playingVerseKey}
              selectedTokenGlobalIndex={variant === "harness" ? (selectedToken?.g ?? null) : null}
              {activePhraseId}
              onSelectToken={(tok) => void selectToken(tok, true, true)}
              onCopyUnicode={(_txt, n) =>
                announce(`تم نسخ ${toArabicDigits(n)} كلمة`)}
            />
          {/if}
        {/if}

        {#if variant === "product" && selectedAyah && pageData}
          <section
            class="mushaf-v2-ayah-bar"
            aria-label="خيارات الآية المحددة"
            data-testid="mushaf-ayah-bar"
          >
            <div class="mushaf-v2-ayah-bar-head">
              <div>
                <strong>سورة {selectedAyah.surahName} · الآية {toArabicDigits(selectedAyah.numberInSurah)}</strong>
                <span class="mushaf-v2-ayah-bar-meta">
                  الجزء {toArabicDigits(selectedAyah.juz)} · الحزب {toArabicDigits(selectedAyah.hizb)}
                </span>
              </div>
              <button
                type="button"
                class="ds-icon-button mushaf-v2-ayah-close"
                aria-label="إغلاق خيارات الآية"
                onclick={clearSelection}
              >
                <i class="fa-times" aria-hidden="true"></i>
              </button>
            </div>
            <div class="mushaf-v2-ayah-bar-actions">
              {#if adapters?.onPlayAyah}
                <button
                  type="button"
                  class="ds-button ds-primary"
                  onclick={() => adapters.onPlayAyah?.(selectedAyah)}
                >
                  <i
                    class={isAudioPlaying && playingVerseKey === selectedAyah.verseKey
                      ? "fa-pause"
                      : "fa-play"}
                    aria-hidden="true"
                  ></i>
                  {isAudioPlaying && playingVerseKey === selectedAyah.verseKey ? "إيقاف" : "استماع"}
                </button>
              {/if}
              {#if onOpenMutashabihat}
                <button
                  type="button"
                  class="ds-button ds-secondary"
                  onclick={() => onOpenMutashabihat(selectedAyah, pageData!.page, null)}
                >
                  <i class="fa-clone" aria-hidden="true"></i>
                  متشابهات{#if selectedAyahMutCount > 0} ({toArabicDigits(selectedAyahMutCount)}){/if}
                </button>
              {/if}
              <button
                type="button"
                class="ds-button ds-secondary"
                onclick={() => void copySelectedAyah()}
              >
                نسخ الآية
              </button>
              {#if adapters?.onToggleFavorite}
                <button
                  type="button"
                  class="ds-button ds-secondary card-like-btn"
                  class:liked={selectedAyahIsFavorite}
                  aria-pressed={selectedAyahIsFavorite}
                  onclick={() => adapters.onToggleFavorite?.(selectedAyah)}
                >
                  <i class="fa-heart" aria-hidden="true"></i>
                  {selectedAyahIsFavorite ? "في المفضلة" : "المفضلة"}
                </button>
              {/if}
              {#if adapters?.onSaveBookmark}
                <button
                  type="button"
                  class="ds-button ds-secondary"
                  onclick={() =>
                    adapters.onSaveBookmark?.({
                      page: pageData!.page,
                      verseKey: selectedAyah.verseKey,
                      tokenLocation: selectedToken?.loc ?? null,
                      globalTokenIndex: selectedToken?.g ?? null,
                      mode,
                    })}
                >
                  <i class="fa-bookmark" aria-hidden="true"></i>
                  حفظ الموضع
                </button>
              {/if}
            </div>
          </section>
        {/if}
      </div>

      {#if variant === "harness" && pageData}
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

    {#if variant === "product"}
      {#if productActions}
        {@render productActions({ currentPage, currentSurahNumber, mode, selectedAyah })}
      {/if}

      {#if statusMessage}
        <p role="status" aria-live="polite" class="ds-reading-message">{statusMessage}</p>
      {/if}

      <div class="ds-page-navigation mushaf-v2-product-nav" role="navigation" aria-label="التنقل بين الصفحات">
        <button
          type="button"
          class="ds-button ds-secondary ds-page-nav-btn"
          aria-label="الصفحة السابقة"
          disabled={currentPage <= 1}
          onclick={() => void loadPage(currentPage - 1, { pushHistory: true })}
        >
          <i class="fa-chevron-right" aria-hidden="true"></i>السابقة
        </button>
        <span class="ds-page-counter">
          {toArabicDigits(currentPage)} / {toArabicDigits(navigation.totalPages)}
        </span>
        <button
          type="button"
          class="ds-button ds-secondary ds-page-nav-btn"
          aria-label="الصفحة التالية"
          disabled={currentPage >= navigation.totalPages}
          onclick={() => void loadPage(currentPage + 1, { pushHistory: true })}
        >
          التالية<i class="fa-chevron-left" aria-hidden="true"></i>
        </button>
      </div>
    {:else}
      <div class="mushaf-v2-status-bar" role="status" aria-live="polite">
        {statusMessage}
      </div>
    {/if}
  {/if}
</div>
