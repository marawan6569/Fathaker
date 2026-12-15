<script lang="ts">
  import { onMount, tick } from "svelte";
  import {
    fitDigitalKhattLine,
    getTokenMutashabihatSpans,
    toArabicDigits,
  } from "../engine";
  import { FONT_FAMILIES, qpcPageFontFamily } from "../fonts";
  import type {
    FontReadinessState,
    LineFitMetric,
    PrintedRendererKind,
    ReaderPageData,
    ReaderToken,
  } from "../types";
  import MushafSurahHeader from "./MushafSurahHeader.svelte";

  interface Props {
    pageData: ReaderPageData;
    renderer: PrintedRendererKind;
    fontState: FontReadinessState;
    headerFontReady: boolean;
    hafsFontReady?: boolean;
    juzFontReady: boolean;
    variant?: "harness" | "product";
    enableJalt?: boolean;
    showMutashabihat?: boolean;
    selectedVerseKey?: string | null;
    playingVerseKey?: string | null;
    selectedTokenGlobalIndex?: number | null;
    activePhraseId?: number | null;
    immersiveActive?: boolean;
    pageTurnDirection?: "next" | "prev" | null;
    pageTurnSeq?: number;
    onSelectToken?: (token: ReaderToken) => void;
    onLongPressToken?: (token: ReaderToken) => void;
    shouldSuppressTouchClick?: () => boolean;
    onCopyUnicode?: (text: string, tokenCount: number) => void;
    onFallbackToFlexible?: () => void;
    onLineMetrics?: (metrics: LineFitMetric[], fitMs: number) => void;
  }

  let {
    pageData,
    renderer,
    fontState,
    headerFontReady,
    hafsFontReady = false,
    juzFontReady,
    variant = "harness",
    enableJalt = true,
    showMutashabihat = true,
    selectedVerseKey = null,
    playingVerseKey = null,
    selectedTokenGlobalIndex = null,
    activePhraseId = null,
    immersiveActive = false,
    pageTurnDirection = null,
    pageTurnSeq = 0,
    onSelectToken,
    onLongPressToken,
    shouldSuppressTouchClick,
    onCopyUnicode,
    onFallbackToFlexible,
    onLineMetrics,
  }: Props = $props();

  let pageContainerEl = $state<HTMLElement | null>(null);
  let linesHostEl = $state<HTMLElement | null>(null);
  let lineElements = new Map<number, HTMLElement>();
  let fitRunId = 0;

  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let longPressStartX = 0;
  let longPressStartY = 0;

  function clearWordLongPress() {
    if (longPressTimer !== undefined) {
      clearTimeout(longPressTimer);
      longPressTimer = undefined;
    }
  }

  function handleWordTouchStart(event: TouchEvent, token: ReaderToken) {
    if (!immersiveActive || token.k !== "w") return;
    if (event.touches.length !== 1) {
      clearWordLongPress();
      return;
    }
    const touch = event.touches[0];
    longPressStartX = touch.clientX;
    longPressStartY = touch.clientY;
    clearWordLongPress();
    longPressTimer = setTimeout(() => {
      longPressTimer = undefined;
      try {
        navigator.vibrate?.(12);
      } catch {
        /* ignore vibration unsupported */
      }
      if (onLongPressToken) {
        onLongPressToken(token);
      } else {
        onSelectToken?.(token);
      }
    }, 420);
  }

  function handleWordTouchMove(event: TouchEvent) {
    if (longPressTimer === undefined) return;
    if (event.touches.length !== 1) {
      clearWordLongPress();
      return;
    }
    const touch = event.touches[0];
    if (
      Math.abs(touch.clientX - longPressStartX) > 10 ||
      Math.abs(touch.clientY - longPressStartY) > 10
    ) {
      clearWordLongPress();
    }
  }

  function handleWordTouchEnd() {
    clearWordLongPress();
  }

  let turnAnimClass = $derived(
    pageTurnDirection && pageTurnSeq > 0
      ? `mushaf-v2-turn-${pageTurnDirection}-${pageTurnSeq % 2}`
      : "",
  );

  let activeFontFamily = $derived(
    renderer === "qpc_v2_research"
      ? qpcPageFontFamily(pageData.page)
      : FONT_FAMILIES.digitalKhattV2,
  );

  let isFontReadyForPage = $derived(
    fontState.status === "ready" &&
      (renderer !== "qpc_v2_research" || fontState.pageBoundPage === pageData.page),
  );

  let primarySurah = $derived(pageData.surahs[0] ?? null);
  let pageHasSajda = $derived(pageData.ayahs.some((a) => a.sajdaNumber !== null));

  function registerLine(node: HTMLElement, lineNumber: number) {
    lineElements.set(lineNumber, node);
    return {
      update(nextNum: number) {
        if (nextNum !== lineNumber) {
          lineElements.delete(lineNumber);
          lineNumber = nextNum;
          lineElements.set(lineNumber, node);
        }
      },
      destroy() {
        lineElements.delete(lineNumber);
      },
    };
  }

  async function runOpenTypeFitPass() {
    if (!isFontReadyForPage || !linesHostEl) return;
    const currentRun = ++fitRunId;
    await tick();
    if (currentRun !== fitRunId) return;

    const t0 = performance.now();
    const metrics: LineFitMetric[] = [];

    for (const line of pageData.lines) {
      if (line.t !== "ayah") continue;
      const el = lineElements.get(line.n);
      if (!el) continue;

      if (renderer === "digital_khatt_v2") {
        metrics.push(
          fitDigitalKhattLine(el, line.n, line.c, {
            enableJalt,
            minGapPxPerWord: 2.8,
          }),
        );
      } else {
        // Private QPC V2 comparison renderer: proportional scale-fit only if overflowing narrow viewport
        el.style.fontFeatureSettings = "normal";
        el.style.fontSize = "";
        const targetW = el.clientWidth;
        if (targetW > 0 && el.scrollWidth > targetW + 0.5) {
          const curFs = parseFloat(getComputedStyle(el).fontSize) || 18;
          const scale = Math.max(0.65, (targetW - 2) / el.scrollWidth);
          el.style.fontSize = `${(curFs * scale).toFixed(2)}px`;
        }
        metrics.push({
          lineNumber: line.n,
          chosen: line.c ? "centered" : "normal",
          baseFill: 1,
          finalFill: 1,
          baseAvgGapPx: 0,
          avgGapPx: 0,
          overflowPx: Math.max(0, Math.round(el.scrollWidth - targetW)),
        });
      }
    }

    const fitMs = +(performance.now() - t0).toFixed(2);
    onLineMetrics?.(metrics, fitMs);
  }

  // Re-run fitting ONLY when page, renderer, font readiness, jalt, or immersive layout changes
  // (NEVER re-runs on word selection, highlight changes, or overlay reveal — zero layout shift!).
  $effect(() => {
    void pageData.page;
    void renderer;
    void enableJalt;
    void immersiveActive;
    if (isFontReadyForPage) {
      void runOpenTypeFitPass();
    }
  });

  onMount(() => {
    const cancelOnInterrupt = () => clearWordLongPress();
    if (typeof window !== "undefined") {
      window.addEventListener("blur", cancelOnInterrupt);
      window.addEventListener("scroll", cancelOnInterrupt, { passive: true });
      window.addEventListener("pagehide", cancelOnInterrupt);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", cancelOnInterrupt);
    }
    const cleanupInterrupts = () => {
      clearWordLongPress();
      if (typeof window !== "undefined") {
        window.removeEventListener("blur", cancelOnInterrupt);
        window.removeEventListener("scroll", cancelOnInterrupt);
        window.removeEventListener("pagehide", cancelOnInterrupt);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", cancelOnInterrupt);
      }
    };
    if (typeof ResizeObserver === "undefined" || !linesHostEl) {
      return cleanupInterrupts;
    }
    let lastWidth = linesHostEl.clientWidth;
    const ro = new ResizeObserver((entries) => {
      const nextWidth = Math.round(entries[0]?.contentRect.width ?? 0);
      if (nextWidth > 0 && Math.abs(nextWidth - lastWidth) >= 2) {
        lastWidth = nextWidth;
        void runOpenTypeFitPass();
      }
    });
    ro.observe(linesHostEl);
    return () => {
      cleanupInterrupts();
      ro.disconnect();
    };
  });

  function handleCopy(event: ClipboardEvent) {
    if (!pageContainerEl) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!pageContainerEl.contains(range.commonAncestorContainer)) return;

    const spans = pageContainerEl.querySelectorAll<HTMLElement>("[data-canonical-unicode]");
    const collected: string[] = [];
    for (const sp of spans) {
      const nodeRange = document.createRange();
      nodeRange.selectNodeContents(sp);
      if (
        range.compareBoundaryPoints(Range.END_TO_START, nodeRange) < 0 &&
        range.compareBoundaryPoints(Range.START_TO_END, nodeRange) > 0
      ) {
        const uni = sp.dataset.canonicalUnicode;
        if (uni) collected.push(uni);
      }
    }

    if (collected.length > 0 && event.clipboardData) {
      const cleanUnicode = collected.join(" ");
      event.clipboardData.setData("text/plain", cleanUnicode);
      event.preventDefault();
      onCopyUnicode?.(cleanUnicode, collected.length);
    }
  }

  function handleTokenActivate(token: ReaderToken) {
    if (token.k !== "w") return;
    if (shouldSuppressTouchClick?.()) return;
    onSelectToken?.(token);
  }

  function handleTokenKeydown(event: KeyboardEvent, token: ReaderToken) {
    if (token.k !== "w") return;
    if (event.key === "Enter") {
      event.preventDefault();
      onSelectToken?.(token);
    } else if (event.key === " ") {
      event.preventDefault();
    }
  }

  function handleTokenKeyup(event: KeyboardEvent, token: ReaderToken) {
    if (token.k !== "w") return;
    if (event.key === " ") {
      event.preventDefault();
      onSelectToken?.(token);
    }
  }

  function displayTokenText(token: ReaderToken): string {
    if (renderer === "qpc_v2_research") {
      return token.q ?? token.h;
    }
    return token.d;
  }
</script>

<article
  bind:this={pageContainerEl}
  class="mushaf-v2-sheet"
  class:mushaf-v2-opening={pageData.isOpeningPage}
  class:mushaf-v2-qpc-research={renderer === "qpc_v2_research"}
  dir="rtl"
  lang="ar"
  aria-label={`صفحة المصحف ${toArabicDigits(pageData.page)}`}
  oncopy={handleCopy}
>
  <header class="mushaf-v2-page-meta">
    <div class="mushaf-v2-meta-surah">
      {#if primarySurah}
        {#if headerFontReady && primarySurah.headerLigature}
          <span
            class="mushaf-v2-surah-lig"
            style:font-family={`"${FONT_FAMILIES.surahHeader}", var(--font-ui)`}
            aria-label={`سورة ${primarySurah.nameArabic}`}
          >
            {primarySurah.headerLigature}
          </span>
        {:else}
          <span class="mushaf-v2-surah-fallback-meta">سورة {primarySurah.nameArabic}</span>
        {/if}
      {/if}
    </div>

    <div class="mushaf-v2-meta-center">
      <span>صفحة {toArabicDigits(pageData.page)}</span>
      {#if pageData.hizb}
        <span aria-hidden="true">·</span>
        <span>الحزب {toArabicDigits(pageData.hizb)}</span>
      {/if}
      {#if pageData.rub}
        <span aria-hidden="true">·</span>
        <span>الربع {toArabicDigits(pageData.rub)}</span>
      {/if}
      {#if pageHasSajda}
        <span class="mushaf-v2-meta-badge" title="تحتوي هذه الصفحة على موضع سجدة">۩ سجدة</span>
      {/if}
    </div>

    <div class="mushaf-v2-meta-juz">
      {#if juzFontReady && pageData.juzLigature}
        <span
          class="mushaf-v2-juz-lig"
          style:font-family={`"${FONT_FAMILIES.juzHeader}", var(--font-ui)`}
          aria-label={`الجزء ${pageData.juz ? toArabicDigits(pageData.juz) : ""}`}
        >
          {pageData.juzLigature}
        </span>
      {:else if pageData.juz}
        <span>الجزء {toArabicDigits(pageData.juz)}</span>
      {/if}
    </div>
  </header>

  {#if fontState.status === "error"}
    <div class="mushaf-v2-font-error" role="alert">
      <h2>تعذّر تحميل خط المصحف المطبوع</h2>
      <p>
        لم يتم استبدال النص بخط نظام غير متوافق حفاظاً على صحة الرسم القرآني وتشكيله.
      </p>
      {#if fontState.errorMessage}
        <p class="mushaf-v2-font-error-detail" dir="ltr">{fontState.errorMessage}</p>
      {/if}
      {#if onFallbackToFlexible}
        <button
          type="button"
          class="ds-button ds-primary"
          onclick={onFallbackToFlexible}
        >
          الانتقال الآمن إلى القراءة المرنة (Unicode)
        </button>
      {/if}
    </div>
  {:else if !isFontReadyForPage}
    <div class="mushaf-v2-loading-frame" role="status" aria-live="polite">
      <div class="mushaf-v2-skeleton-lines" aria-hidden="true">
        {#each Array(pageData.lineCount) as _, idx (idx)}
          <div class="mushaf-v2-skeleton-bar"></div>
        {/each}
      </div>
      <p class="mushaf-v2-loading-label">جارٍ تجهيز خط صفحة {toArabicDigits(pageData.page)}…</p>
    </div>
  {:else}
    <div
      bind:this={linesHostEl}
      class={`mushaf-v2-lines ${turnAnimClass}`}
      data-renderer={renderer}
      data-page={pageData.page}
    >
      {#each pageData.lines as line (line.n)}
        {#if line.t === "surah_name"}
          <div
            class="mushaf-v2-line mushaf-v2-line-surah"
            data-line={line.n}
            data-line-type="surah_name"
            role="heading"
            aria-level={2}
          >
            <MushafSurahHeader
              surahNumber={line.surahNumber}
              surahName={line.surahName}
              headerLigature={line.headerLigature}
              {headerFontReady}
              {hafsFontReady}
              compact={pageData.surahs.length >= 2}
            />
          </div>
        {:else if line.t === "basmallah"}
          <div
            class="mushaf-v2-line mushaf-v2-line-basmallah"
            data-line={line.n}
            data-line-type="basmallah"
            style:font-family={`"${FONT_FAMILIES.digitalKhattV2}", serif`}
            aria-label="بسم الله الرحمن الرحيم"
          >
            {line.text}
          </div>
        {:else}
          <div
            use:registerLine={line.n}
            class="mushaf-v2-line mushaf-v2-line-ayah"
            class:is-centered={line.c}
            data-line={line.n}
            data-line-type="ayah"
            style:font-family={`"${activeFontFamily}", serif`}
          >
            {#each line.tokens as tok (tok.g)}
              {@const mutSpans = showMutashabihat ? getTokenMutashabihatSpans(pageData, tok) : []}
              {@const isHighlighted = mutSpans.length > 0}
              {@const isOverlap = mutSpans.length > 1}
              {@const isActivePhrase =
                activePhraseId !== null && mutSpans.some((s) => s.phraseId === activePhraseId)}
              {@const isUnverifiedPreview =
                isHighlighted && mutSpans.every((s) => !s.isApproved)}
              {@const isSelectedAyah = selectedVerseKey === tok.vk}
              {@const isPlayingAyah = playingVerseKey === tok.vk}
              {@const isSelectedToken = selectedTokenGlobalIndex === tok.g}
              {#if tok.k === "w"}
                <span
                  role="button"
                  tabindex="0"
                  class="mushaf-v2-word"
                  class:is-selected-ayah={isSelectedAyah}
                  class:is-playing-ayah={isPlayingAyah}
                  class:is-selected-word={isSelectedToken}
                  class:is-mut={isHighlighted}
                  class:is-mut-overlap={isOverlap}
                  class:is-mut-active={isActivePhrase}
                  class:is-mut-preview={isUnverifiedPreview}
                  data-token-global={tok.g}
                  data-token-location={tok.loc}
                  data-verse-key={tok.vk}
                  data-canonical-unicode={tok.h}
                  aria-pressed={isSelectedToken}
                  aria-label={`${tok.h} — الآية ${toArabicDigits(tok.s)}:${toArabicDigits(tok.a)} الكلمة ${toArabicDigits(tok.w)}${isHighlighted ? ` · متشابهات (${toArabicDigits(mutSpans.length)})` : ""}`}
                  onclick={() => handleTokenActivate(tok)}
                  ontouchstart={(e) => handleWordTouchStart(e, tok)}
                  ontouchmove={handleWordTouchMove}
                  ontouchend={handleWordTouchEnd}
                  ontouchcancel={clearWordLongPress}
                  oncontextmenu={(e) => {
                    if (immersiveActive) e.preventDefault();
                  }}
                  onkeydown={(e) => handleTokenKeydown(e, tok)}
                  onkeyup={(e) => handleTokenKeyup(e, tok)}
                >{displayTokenText(tok)}</span>
              {:else}
                <span
                  class="mushaf-v2-end-marker"
                  class:is-selected-ayah={isSelectedAyah}
                  data-token-global={tok.g}
                  data-token-location={tok.loc}
                  data-verse-key={tok.vk}
                  aria-label={`نهاية الآية ${toArabicDigits(tok.a)}`}
                >{displayTokenText(tok)}</span>
              {/if}
            {/each}
          </div>
        {/if}
      {/each}
    </div>
  {/if}

  <footer class="mushaf-v2-page-footer" class:is-product={variant === "product"}>
    {#if variant === "harness"}
      <span class="mushaf-v2-footer-edition">
        {renderer === "qpc_v2_research"
          ? "QPC V2 (مقارنة بحثية خاصة)"
          : "الطبعة المدنية ١٤٢١هـ · Digital Khatt V2"}
      </span>
    {/if}
    <span class="mushaf-v2-footer-page-num" aria-label={`رقم الصفحة ${toArabicDigits(pageData.page)}`}>
      {toArabicDigits(pageData.page)}
    </span>
    {#if variant === "harness"}
      <span class="mushaf-v2-footer-lines">
        {toArabicDigits(pageData.lineCount)} أسطر
      </span>
    {/if}
  </footer>
</article>
