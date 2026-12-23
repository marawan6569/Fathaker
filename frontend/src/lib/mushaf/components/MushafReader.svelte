<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import { android } from "../../platform";
  import { registerMushafBackHandler } from "../../backNavigation";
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
    /** Only when the reader asks for it. Small screens start immersive by themselves. */
    onImmersiveChange?: (entered: boolean) => void;
    /** A surah, or an ayah of it, was chosen in the navigation. */
    onSurahChosen?: (surahNumber: number) => void;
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
    onImmersiveChange,
    onSurahChosen,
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
  // Transient Ayah Action Bar open state (variant="product" only):
  // NEVER auto-opens on mount, route return, or hash restore; strictly mutually exclusive with Surah actions & chrome overlays.
  let ayahActionsOpen = $state(false);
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
  let viewportWidth = $state(typeof window !== "undefined" ? window.innerWidth : 1024);
  let viewportHeight = $state(typeof window !== "undefined" ? window.innerHeight : 768);
  let isNativeApp = $state(typeof window !== "undefined" ? Boolean(android()) : false);
  let immersiveUserExited = $state(false);
  let chromeVisible = $state(false);
  let pageTurnDirection = $state<"next" | "prev" | null>(null);
  let pageTurnSeq = $state(0);

  let touchStartX = 0;
  let touchStartY = 0;
  let touchActive = false;
  let touchMoved = false;
  let touchMulti = false;
  let touchEdgeZone = false;
  let touchStartedInControl = false;
  let touchLongPressed = false;
  let lastTouchStartTs = 0;
  let lastTouchEndTs = 0;
  let autoHideTimer: ReturnType<typeof setTimeout> | undefined;

  const EDGE_GESTURE_MARGIN_PX = 28;
  const SWIPE_THRESHOLD_PX = 56;
  const SWIPE_AXIS_RATIO = 1.45;
  const TAP_MAX_MOVE_PX = 12;
  const AUTO_HIDE_MS = 3000;

  let immersiveEligible = $derived(
    variant === "product" &&
      mode === "printed" &&
      (isNativeApp || viewportWidth <= 767 || viewportHeight <= 540),
  );

  let immersiveActive = $derived(immersiveEligible && !immersiveUserExited);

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
    // In product mode, persist page & reading mode only (never leak transient Ayah Action Bar selection
    // into saved readingPosition or the URL hash, so returning from Radio/Home/Back never reopens stale panels).
    const persistedVerseKey = variant === "harness" ? selectedVerseKey : null;
    const pos: CanonicalReadingPosition = {
      page: currentPage,
      verseKey: persistedVerseKey,
      tokenLocation: variant === "harness" ? (selectedToken?.loc ?? null) : null,
      globalTokenIndex: variant === "harness" ? (selectedToken?.g ?? null) : null,
      mode,
    };
    adapters?.onPositionChange?.(pos);
    if (syncUrlHash && typeof window !== "undefined") {
      const nextHash = formatReaderHash(pos);
      if (window.location.hash !== nextHash) {
        // Internal Mushaf reading-position updates in product mode ALWAYS use replaceState
        // so turning pages never pollutes application-level Back navigation history.
        if (pushHistory && variant !== "product") {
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
        ayahActionsOpen = false;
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
    ayahActionsOpen = false;
    activePhraseId = null;
    activePhraseDetail = null;
    emitPosition(false);
  }

  export function clearTransientState() {
    selectedToken = null;
    selectedVerseKey = null;
    ayahActionsOpen = false;
    chromeVisible = false;
    activePhraseId = null;
    activePhraseDetail = null;
    clearAutoHideTimer();
    if (typeof document !== "undefined") {
      document.documentElement.classList.remove("mushaf-immersive", "mushaf-chrome-visible");
    }
    if (isNativeApp) {
      void android()?.Plugins?.FathakerDevice?.immersive?.({ enabled: false, dark });
    }
  }

  async function selectToken(token: ReaderToken, updateHash = true, fromUserTap = true) {
    if (!pageData || token.k !== "w") return;
    selectedToken = token;
    selectedVerseKey = token.vk;
    const spans = getTokenMutashabihatSpans(pageData, token);

    if (variant === "product") {
      if (fromUserTap) {
        // Mutual exclusion: opening Ayah actions MUST close immersive navigation/Surah controls
        chromeVisible = false;
        clearAutoHideTimer();
        if (showMutashabihat && spans.length > 0 && onOpenMutashabihat) {
          ayahActionsOpen = false;
          const ayah = pageData.ayahs.find((a) => a.verseKey === token.vk);
          if (ayah) {
            if (updateHash) emitPosition(false);
            onOpenMutashabihat(ayah, pageData.page, spans[0].phraseId);
            return;
          }
        }
        ayahActionsOpen = true;
      } else {
        // Programmatic/hash focus highlights the target ayah visually without opening a stale action panel
        ayahActionsOpen = false;
      }
      if (updateHash) emitPosition(false);
      return;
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
    ayahActionsOpen = false;
    chromeVisible = false;
    clearAutoHideTimer();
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
      onSurahChosen?.(surahNumber);
      void loadPage(dest.page, {
        focusVerseKey: variant === "product" ? null : dest.verseKey,
        pushHistory: false,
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
      onSurahChosen?.(surahNumber);
      void loadPage(dest.page, {
        focusVerseKey: dest.verseKey,
        pushHistory: false,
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
        pushHistory: false,
      });
    }
  }

  function clearAutoHideTimer() {
    if (autoHideTimer !== undefined) {
      clearTimeout(autoHideTimer);
      autoHideTimer = undefined;
    }
  }

  function hasBlockingOverlayOpen(): boolean {
    if (ayahActionsOpen) return true;
    if (typeof document === "undefined") return false;
    if (document.querySelector("dialog[open]")) return true;
    if (
      document.querySelector(
        ".site-header details[open], .mushaf-v2-product-toolbar details[open]",
      )
    ) {
      return true;
    }
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      (active.tagName === "INPUT" ||
        active.tagName === "SELECT" ||
        active.tagName === "TEXTAREA") &&
      active.closest(".site-header, .mushaf-v2-product-toolbar, .mushaf-v2-immersive-bottom")
    ) {
      return true;
    }
    return false;
  }

  function revealChrome() {
    // Mutual exclusion: revealing navigation / Surah controls MUST close Ayah actions first
    if (ayahActionsOpen || selectedVerseKey !== null) {
      selectedToken = null;
      selectedVerseKey = null;
      ayahActionsOpen = false;
      activePhraseId = null;
      activePhraseDetail = null;
    }
    chromeVisible = true;
  }

  function scheduleAutoHide() {
    clearAutoHideTimer();
    if (!immersiveActive || !chromeVisible) return;
    if (hasBlockingOverlayOpen()) return;
    autoHideTimer = setTimeout(() => {
      autoHideTimer = undefined;
      if (immersiveActive && chromeVisible && !hasBlockingOverlayOpen()) {
        chromeVisible = false;
      }
    }, AUTO_HIDE_MS);
  }

  function toggleImmersiveMode() {
    if (!immersiveEligible) return;
    selectedToken = null;
    selectedVerseKey = null;
    ayahActionsOpen = false;
    if (immersiveActive) {
      immersiveUserExited = true;
      chromeVisible = true;
      clearAutoHideTimer();
      announce("تم إظهار القوائم الدائمة");
      onImmersiveChange?.(false);
    } else {
      immersiveUserExited = false;
      chromeVisible = false;
      clearAutoHideTimer();
      announce("تم تفعيل وضع القراءة الكاملة");
      onImmersiveChange?.(true);
    }
  }

  function navigateStep(delta: 1 | -1, pushHistory = false) {
    const total = navigation?.totalPages ?? 604;
    const target = currentPage + delta;
    if (target < 1 || target > total) return;
    ayahActionsOpen = false;
    pageTurnDirection = delta > 0 ? "next" : "prev";
    pageTurnSeq += 1;
    void loadPage(target, { pushHistory });
  }

  $effect(() => {
    if (typeof document === "undefined") return;
    const active = immersiveActive;
    const showChrome = active && chromeVisible && !ayahActionsOpen;
    document.documentElement.classList.toggle("mushaf-immersive", active);
    document.documentElement.classList.toggle("mushaf-chrome-visible", showChrome);
    if (isNativeApp) {
      void android()?.Plugins?.FathakerDevice?.immersive?.({ enabled: active, dark });
    }
  });

  $effect(() => {
    void immersiveActive;
    void chromeVisible;
    void ayahActionsOpen;
    if (immersiveActive && chromeVisible && !ayahActionsOpen) {
      scheduleAutoHide();
    } else {
      clearAutoHideTimer();
    }
  });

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
    if (variant === "product" && event.key === "Escape") {
      if (ayahActionsOpen || selectedAyah) {
        clearSelection();
        return;
      }
      if (immersiveActive && chromeVisible) {
        chromeVisible = false;
        return;
      }
    }
    // Natural Arabic RTL keyboard navigation: ArrowLeft = Next page, ArrowRight = Previous page
    if (event.key === "ArrowLeft" && currentPage < (navigation?.totalPages ?? 604)) {
      event.preventDefault();
      navigateStep(1, false);
    } else if (event.key === "ArrowRight" && currentPage > 1) {
      event.preventDefault();
      navigateStep(-1, false);
    }
  }

  function handleTouchStart(event: TouchEvent) {
    lastTouchStartTs = Date.now();
    if (event.touches.length !== 1) {
      touchMulti = true;
      touchActive = false;
      return;
    }
    const touch = event.touches[0];
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
    touchActive = true;
    touchMoved = false;
    touchMulti = false;
    touchLongPressed = false;
    const vw = typeof window !== "undefined" ? window.innerWidth : 412;
    touchEdgeZone =
      touchStartX < EDGE_GESTURE_MARGIN_PX || touchStartX > vw - EDGE_GESTURE_MARGIN_PX;
    touchStartedInControl =
      event.target instanceof Element &&
      Boolean(
        event.target.closest(
          "button, a, input, select, textarea, summary, dialog, .mushaf-v2-ayah-bar",
        ),
      );
  }

  function handleTouchMove(event: TouchEvent) {
    if (event.touches.length !== 1) {
      touchMulti = true;
      touchActive = false;
      return;
    }
    if (!touchActive) return;
    const touch = event.touches[0];
    if (
      Math.abs(touch.clientX - touchStartX) > TAP_MAX_MOVE_PX ||
      Math.abs(touch.clientY - touchStartY) > TAP_MAX_MOVE_PX
    ) {
      touchMoved = true;
    }
  }

  function handleTouchCancel() {
    lastTouchEndTs = Date.now();
    touchActive = false;
    touchMoved = false;
    touchMulti = false;
    touchLongPressed = false;
  }

  function handleTouchEnd(event: TouchEvent) {
    lastTouchEndTs = Date.now();
    if (!touchActive || touchMulti) {
      touchActive = false;
      touchMulti = false;
      return;
    }
    touchActive = false;
    if (touchStartedInControl || touchLongPressed) {
      touchLongPressed = false;
      return;
    }
    const touch = event.changedTouches[0];
    if (!touch) return;
    const deltaX = touch.clientX - touchStartX;
    const deltaY = touch.clientY - touchStartY;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    if (!touchEdgeZone && absX >= SWIPE_THRESHOLD_PX && absX > absY * SWIPE_AXIS_RATIO) {
      // Owner-verified RTL physical Mushaf page turn:
      // finger LEFT -> RIGHT (deltaX > 0) advances to next page (50 -> 51);
      // finger RIGHT -> LEFT (deltaX < 0) returns to previous page (50 -> 49).
      navigateStep(deltaX > 0 ? 1 : -1, false);
      return;
    }

    if (
      immersiveActive &&
      !touchMoved &&
      absX <= TAP_MAX_MOVE_PX &&
      absY <= TAP_MAX_MOVE_PX
    ) {
      if (ayahActionsOpen) {
        clearSelection();
      } else if (chromeVisible) {
        chromeVisible = false;
      } else {
        revealChrome();
      }
    }
  }

  function handleStageClick(event: MouseEvent) {
    if (!immersiveActive) return;
    const now = Date.now();
    if (now - lastTouchEndTs < 800 || now - lastTouchStartTs < 800) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        ".mushaf-v2-word, .mushaf-v2-ayah-bar, button, a, input, select, textarea, summary, dialog",
      )
    ) {
      return;
    }
    if (ayahActionsOpen) {
      clearSelection();
    } else if (chromeVisible) {
      chromeVisible = false;
    } else {
      revealChrome();
    }
  }

  function handleLongPressToken(token: ReaderToken) {
    touchLongPressed = true;
    lastTouchEndTs = Date.now();
    void selectToken(token, true, true);
  }

  function shouldSuppressTouchClick(): boolean {
    if (!immersiveActive) return false;
    const now = Date.now();
    return now - lastTouchEndTs < 800 || now - lastTouchStartTs < 800;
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
      if (variant === "product" && !window.location.pathname.includes("/verses/mushaf/")) return;
      const parsed = parseReaderHash(window.location.hash, navigation);
      if (parsed.mode && parsed.mode !== mode) mode = parsed.mode;
      const targetPage = parsed.page ?? currentPage;
      const targetVerse = parsed.verseKey ?? null;
      if (targetPage !== currentPage || (targetVerse && targetVerse !== selectedVerseKey)) {
        void loadPage(targetPage, { focusVerseKey: targetVerse });
      }
    };

    const unregisterBack =
      variant === "product"
        ? registerMushafBackHandler({
            dismissAyahActions: () => {
              if (!ayahActionsOpen) return false;
              clearSelection();
              return true;
            },
            hideImmersiveControls: () => {
              if (!immersiveActive || !chromeVisible) return false;
              chromeVisible = false;
              clearAutoHideTimer();
              return true;
            },
            prepareExit: () => {
              clearTransientState();
            },
          })
        : () => {};
    const syncViewport = () => {
      if (typeof window === "undefined") return;
      viewportWidth = window.innerWidth;
      viewportHeight = window.innerHeight;
      isNativeApp = Boolean(android());
    };
    syncViewport();

    const onControlInteract = (event: Event) => {
      if (!immersiveActive || !chromeVisible) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          ".site-header, .mobile-navigation, .mushaf-v2-product-toolbar, .mushaf-v2-immersive-bottom, .mushaf-v2-ayah-bar, dialog",
        )
      ) {
        scheduleAutoHide();
      }
    };

    const onOverlayStateChange = () => {
      if (!immersiveActive || !chromeVisible) return;
      scheduleAutoHide();
    };

    let overlayObserver: MutationObserver | undefined;
    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
      overlayObserver = new MutationObserver(() => {
        if (immersiveActive && chromeVisible) {
          scheduleAutoHide();
        }
      });
      overlayObserver.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["open"],
      });
    }

    if (typeof window !== "undefined") {
      window.addEventListener("resize", syncViewport);
      window.addEventListener("orientationchange", syncViewport);
      window.addEventListener("hashchange", onHashChange);
      window.addEventListener("popstate", onHashChange);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("pointerdown", onControlInteract, { passive: true, capture: true });
      document.addEventListener("click", onControlInteract, { passive: true, capture: true });
      document.addEventListener("input", onControlInteract, { passive: true, capture: true });
      document.addEventListener("change", onControlInteract, { passive: true, capture: true });
      document.addEventListener("focusin", onControlInteract, { passive: true, capture: true });
      document.addEventListener("focusout", onOverlayStateChange, { passive: true, capture: true });
      document.addEventListener("toggle", onOverlayStateChange, true);
      document.addEventListener("close", onOverlayStateChange, true);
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
      unregisterBack();
      clearTransientState();
      themeObserver?.disconnect();
      overlayObserver?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", syncViewport);
        window.removeEventListener("orientationchange", syncViewport);
        window.removeEventListener("hashchange", onHashChange);
        window.removeEventListener("popstate", onHashChange);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("pointerdown", onControlInteract, true);
        document.removeEventListener("click", onControlInteract, true);
        document.removeEventListener("input", onControlInteract, true);
        document.removeEventListener("change", onControlInteract, true);
        document.removeEventListener("focusin", onControlInteract, true);
        document.removeEventListener("focusout", onOverlayStateChange, true);
        document.removeEventListener("toggle", onOverlayStateChange, true);
        document.removeEventListener("close", onOverlayStateChange, true);
      }
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  class="mushaf-v2-root"
  class:is-product={variant === "product"}
  class:is-immersive={immersiveActive}
  data-reading-mode={mode}
  data-immersive={immersiveActive ? "true" : "false"}
  data-chrome-visible={!immersiveActive || (chromeVisible && !ayahActionsOpen) ? "true" : "false"}
  data-active-panel={ayahActionsOpen && selectedAyah ? "ayah" : (!immersiveActive || chromeVisible ? "chrome" : "none")}
  data-theme={dark ? "dark" : "light"}
  dir="rtl"
  lang="ar"
>
  {#if immersiveActive && !chromeVisible && !ayahActionsOpen}
    <button
      type="button"
      class="mushaf-v2-sr-reveal"
      data-testid="mushaf-sr-reveal"
      onclick={revealChrome}
    >
      إظهار أدوات التنقل في المصحف
    </button>
  {/if}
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
      {immersiveEligible}
      {immersiveActive}
      onToggleImmersive={toggleImmersiveMode}
      onGoPage={(p) => void loadPage(p, { pushHistory: false })}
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
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="mushaf-v2-stage"
        role="region"
        aria-label="صفحة القراءة"
        onclick={handleStageClick}
        ontouchstart={handleTouchStart}
        ontouchmove={handleTouchMove}
        ontouchend={handleTouchEnd}
        ontouchcancel={handleTouchCancel}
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
              {immersiveActive}
              {pageTurnDirection}
              {pageTurnSeq}
              onSelectToken={(tok) => void selectToken(tok, true, true)}
              onLongPressToken={handleLongPressToken}
              {shouldSuppressTouchClick}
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

        {#if variant === "product" && ayahActionsOpen && selectedAyah && pageData}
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
      {#if statusMessage}
        <p role="status" aria-live="polite" class="ds-reading-message mushaf-v2-floating-status">{statusMessage}</p>
      {/if}

      {#if !immersiveActive || (chromeVisible && !ayahActionsOpen)}
        <div class="mushaf-v2-immersive-bottom" data-testid="mushaf-surah-panel">
          {#if productActions && !ayahActionsOpen}
            {@render productActions({ currentPage, currentSurahNumber, mode, selectedAyah })}
          {/if}

          <div class="ds-page-navigation mushaf-v2-product-nav" role="navigation" aria-label="التنقل بين الصفحات">
            <button
              type="button"
              class="ds-button ds-secondary ds-page-nav-btn"
              aria-label="الصفحة السابقة"
              disabled={currentPage <= 1}
              onclick={() => navigateStep(-1, false)}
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
              onclick={() => navigateStep(1, false)}
            >
              التالية<i class="fa-chevron-left" aria-hidden="true"></i>
            </button>
          </div>
        </div>
      {/if}
    {:else}
      <div class="mushaf-v2-status-bar" role="status" aria-live="polite">
        {statusMessage}
      </div>
    {/if}
  {/if}
</div>
