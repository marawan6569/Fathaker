<script lang="ts">
  import {
    buildFlexibleBlocksFromPage,
    getTokenMutashabihatSpans,
    toArabicDigits,
  } from "../engine";
  import { FONT_FAMILIES } from "../fonts";
  import type {
    FontReadinessState,
    ReaderNavigation,
    ReaderPageData,
    ReaderToken,
    SurahHeaderStyle,
  } from "../types";
  import MushafSurahHeader from "./MushafSurahHeader.svelte";

  interface Props {
    pageData: ReaderPageData;
    navigation?: ReaderNavigation | null;
    fontState: FontReadinessState;
    headerFontReady: boolean;
    surahHeaderStyle?: SurahHeaderStyle;
    surahHeaderSvgUrl?: (surahNumber: number) => string | null;
    fontScale?: number;
    showMutashabihat?: boolean;
    selectedVerseKey?: string | null;
    selectedTokenGlobalIndex?: number | null;
    activePhraseId?: number | null;
    onSelectToken?: (token: ReaderToken) => void;
    onCopyUnicode?: (text: string, tokenCount: number) => void;
  }

  let {
    pageData,
    navigation = null,
    fontState,
    headerFontReady,
    surahHeaderStyle = "current_default",
    surahHeaderSvgUrl,
    fontScale = 100,
    showMutashabihat = true,
    selectedVerseKey = null,
    selectedTokenGlobalIndex = null,
    activePhraseId = null,
    onSelectToken,
    onCopyUnicode,
  }: Props = $props();

  let containerEl = $state<HTMLElement | null>(null);
  let blocks = $derived(buildFlexibleBlocksFromPage(pageData, navigation));

  function handleCopy(event: ClipboardEvent) {
    if (!containerEl) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!containerEl.contains(range.commonAncestorContainer)) return;

    const spans = containerEl.querySelectorAll<HTMLElement>("[data-canonical-unicode]");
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
</script>

<article
  bind:this={containerEl}
  class="mushaf-v2-flexible"
  dir="rtl"
  lang="ar"
  aria-label={`القراءة المرنة — صفحة ${toArabicDigits(pageData.page)}`}
  oncopy={handleCopy}
>
  <header class="mushaf-v2-flex-meta">
    <span>وضع القراءة المرنة (KFGQPC Hafs Unicode)</span>
    <span>
      صفحة {toArabicDigits(pageData.page)}
      {#if pageData.juz} · الجزء {toArabicDigits(pageData.juz)}{/if}
      {#if pageData.hizb} · الحزب {toArabicDigits(pageData.hizb)}{/if}
    </span>
  </header>

  {#if fontState.status === "error"}
    <div class="mushaf-v2-font-error" role="alert">
      <h2>تعذّر تحميل خط حفص العثماني (UthmanicHafs_V22)</h2>
      <p>لم يتم استخدام خط نظام غير متوافق؛ تأكد من توفر ملف الخط ثم أعد المحاولة.</p>
      {#if fontState.errorMessage}
        <p class="mushaf-v2-font-error-detail" dir="ltr">{fontState.errorMessage}</p>
      {/if}
    </div>
  {:else if fontState.status === "loading" || fontState.status === "idle"}
    <div class="mushaf-v2-loading-frame" role="status" aria-live="polite">
      <p class="mushaf-v2-loading-label">جارٍ تحميل خط القراءة المرنة…</p>
    </div>
  {:else}
    <div
      class="mushaf-v2-flex-flow"
      style:font-family={`"${FONT_FAMILIES.uthmanicHafsV22}", serif`}
      style:--flex-scale={fontScale / 100}
    >
      {#each blocks as block (block.ayah.verseKey)}
        {#if block.showSurahHeader}
          <div class="mushaf-v2-flex-surah" role="heading" aria-level={2}>
            <MushafSurahHeader
              surahNumber={block.ayah.surahNumber}
              surahName={block.ayah.surahName}
              headerLigature={block.surahHeaderLigature}
              {headerFontReady}
              hafsFontReady={fontState.status === "ready"}
              surahHeaderSvgUrl={surahHeaderSvgUrl?.(block.ayah.surahNumber) ?? null}
              headerStyle={surahHeaderStyle}
            />
          </div>
          {#if block.showBasmallah}
            <div class="mushaf-v2-flex-basmallah" aria-label="بسم الله الرحمن الرحيم">
              بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ
            </div>
          {/if}
        {/if}

        <span
          class="mushaf-v2-flex-ayah"
          class:is-selected-ayah={selectedVerseKey === block.ayah.verseKey}
          id={`flex-ayah-${block.ayah.verseKey.replace(":", "-")}`}
          data-verse-key={block.ayah.verseKey}
          data-legacy-verse-pk={block.ayah.legacyVersePk ?? ""}
        >
          {#each block.tokens as tok (tok.g)}
            {@const mutSpans = showMutashabihat ? getTokenMutashabihatSpans(pageData, tok) : []}
            {@const isHighlighted = mutSpans.length > 0}
            {@const isOverlap = mutSpans.length > 1}
            {@const isActivePhrase =
              activePhraseId !== null && mutSpans.some((s) => s.phraseId === activePhraseId)}
            {@const isUnverifiedPreview =
              isHighlighted && mutSpans.every((s) => !s.isApproved)}
            {@const isSelectedToken = selectedTokenGlobalIndex === tok.g}
            {#if tok.k === "w"}
              <span
                role="button"
                tabindex="0"
                class="mushaf-v2-word mushaf-v2-flex-word"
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
                onclick={() => onSelectToken?.(tok)}
                onkeydown={(e) => handleTokenKeydown(e, tok)}
                onkeyup={(e) => handleTokenKeyup(e, tok)}
              >{tok.h}</span>{" "}
            {:else}
              <span
                class="mushaf-v2-flex-end"
                data-token-global={tok.g}
                data-token-location={tok.loc}
                data-verse-key={tok.vk}
                aria-label={`نهاية الآية ${toArabicDigits(tok.a)}`}
              >
                <span class="mushaf-v2-flex-rosette">﴿{toArabicDigits(tok.a)}﴾</span>
              </span>{" "}
            {/if}
          {/each}
          {#if block.ayah.sajdaNumber !== null}
            <span class="mushaf-v2-inline-sajda" title={`موضع سجدة #${block.ayah.sajdaNumber}`}>۩ سجدة</span>{" "}
          {/if}
        </span>
      {/each}
    </div>
  {/if}
</article>
