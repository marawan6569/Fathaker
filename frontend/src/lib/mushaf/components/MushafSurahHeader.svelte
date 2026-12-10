<script lang="ts">
  import { FONT_FAMILIES } from "../fonts";
  import type { SurahHeaderStyle } from "../types";

  interface Props {
    surahNumber: number;
    surahName: string;
    headerLigature?: string | null;
    headerFontReady: boolean;
    hafsFontReady?: boolean;
    surahHeaderSvgUrl?: string | null;
    headerStyle?: SurahHeaderStyle;
    compact?: boolean;
  }

  let {
    surahNumber,
    surahName,
    headerLigature = null,
    headerFontReady,
    hafsFontReady = false,
    surahHeaderSvgUrl = null,
    headerStyle = "current_default",
    compact = false,
  }: Props = $props();

  let useCartouche = $derived(
    headerStyle === "madani_cartouche_font" || headerStyle === "madani_cartouche_svg",
  );
  let preferSvg = $derived(
    headerStyle === "madani_cartouche_svg" || headerStyle === "simple_svg",
  );
  let canRenderSvg = $derived(preferSvg && Boolean(surahHeaderSvgUrl) && surahNumber >= 2);
  let canRenderFontLig = $derived(!canRenderSvg && headerFontReady && Boolean(headerLigature));

  // Classical vocalized Al-Fatiha heading matching header-surah-name.woff2 orthography
  // (no hamzat-wasl on the article, matching سُورَةُ البَقَرَةِ / سُورَةُ الإِخْلَاصِ).
  let fallbackDisplayText = $derived(
    surahNumber === 1 && useCartouche ? "سُورَةُ الفَاتِحَةِ" : `سُورَةُ ${surahName}`,
  );
  let useCalligraphicFallback = $derived(useCartouche && hafsFontReady);
</script>

{#if useCartouche}
  <div
    class="mushaf-v2-madani-cartouche"
    class:is-compact={compact}
    data-surah-number={surahNumber}
    data-header-style={headerStyle}
    aria-label={`سورة ${surahName}`}
  >
    <!-- Start (Right in RTL) architectural end-cap medallion — pointed arch opens INWARD toward center nameplate -->
    <svg
      class="mushaf-v2-cartouche-cap mushaf-v2-cartouche-cap-start"
      viewBox="0 0 64 46"
      aria-hidden="true"
      focusable="false"
    >
      <g transform="translate(64 0) scale(-1 1)">
        <path d="M0 0.7 H63.3 V45.3 H0" fill="var(--mushaf-cartouche-band)" stroke="var(--mushaf-cartouche-stroke)" stroke-width="1.4" />
        <path d="M0 4.2 H59.6 V41.8 H0" fill="none" stroke="var(--mushaf-cartouche-accent)" stroke-width="0.95" opacity="0.82" />
        <!-- Symmetrical 8-point Madani geometric star medallion -->
        <g transform="translate(38 23)" stroke="var(--mushaf-cartouche-stroke)" fill="none">
          <polygon points="0,-13 9.2,-9.2 13,0 9.2,9.2 0,13 -9.2,9.2 -13,0 -9.2,-9.2" fill="var(--mushaf-cartouche-medallion)" stroke-width="1.15" />
          <polygon points="0,-9.2 6.5,-6.5 9.2,0 6.5,6.5 0,9.2 -6.5,6.5 -9.2,0 -6.5,-6.5" stroke="var(--mushaf-cartouche-accent)" stroke-width="0.9" />
          <circle cx="0" cy="0" r="3.1" fill="var(--mushaf-cartouche-accent)" stroke="none" opacity="0.78" />
        </g>
        <!-- Pointed arch embracing central nameplate -->
        <path d="M18 4.8 C12 11.5 6 17 1 23 C6 29 12 34.5 18 41.2" fill="none" stroke="var(--mushaf-cartouche-stroke)" stroke-width="1.2" />
        <path d="M13 8.2 C8.5 13.5 4.5 18 1 23 C4.5 28 8.5 32.5 13 37.8" fill="none" stroke="var(--mushaf-cartouche-accent)" stroke-width="0.85" opacity="0.85" />
      </g>
    </svg>

    <!-- Center double-ruled calligraphic nameplate (expands cleanly across column width) -->
    <div class="mushaf-v2-cartouche-center">
      <div class="mushaf-v2-cartouche-inner">
        {#if canRenderSvg && surahHeaderSvgUrl}
          <span
            class="mushaf-v2-surah-svg-mask"
            style:--surah-svg-url={`url("${surahHeaderSvgUrl}")`}
            role="img"
            aria-label={`سورة ${surahName}`}
          ></span>
        {:else if canRenderFontLig}
          <span
            class="mushaf-v2-surah-lig-banner mushaf-v2-surah-lig-madani"
            style:font-family={`"${FONT_FAMILIES.surahHeader}", var(--font-ui)`}
            aria-label={`سورة ${surahName}`}
          >
            {headerLigature}
          </span>
        {:else}
          <span
            class="mushaf-v2-surah-calligraphic-fallback"
            style:font-family={useCalligraphicFallback
              ? `"${FONT_FAMILIES.uthmanicHafsV22}", serif`
              : "var(--font-ui)"}
          >
            {fallbackDisplayText}
          </span>
        {/if}
      </div>
    </div>

    <!-- End (Left in RTL) architectural end-cap medallion — mirrored symmetrically -->
    <svg
      class="mushaf-v2-cartouche-cap mushaf-v2-cartouche-cap-end"
      viewBox="0 0 64 46"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M0 0.7 H63.3 V45.3 H0" fill="var(--mushaf-cartouche-band)" stroke="var(--mushaf-cartouche-stroke)" stroke-width="1.4" />
      <path d="M0 4.2 H59.6 V41.8 H0" fill="none" stroke="var(--mushaf-cartouche-accent)" stroke-width="0.95" opacity="0.82" />
      <g transform="translate(38 23)" stroke="var(--mushaf-cartouche-stroke)" fill="none">
        <polygon points="0,-13 9.2,-9.2 13,0 9.2,9.2 0,13 -9.2,9.2 -13,0 -9.2,-9.2" fill="var(--mushaf-cartouche-medallion)" stroke-width="1.15" />
        <polygon points="0,-9.2 6.5,-6.5 9.2,0 6.5,6.5 0,9.2 -6.5,6.5 -9.2,0 -6.5,-6.5" stroke="var(--mushaf-cartouche-accent)" stroke-width="0.9" />
        <circle cx="0" cy="0" r="3.1" fill="var(--mushaf-cartouche-accent)" stroke="none" opacity="0.78" />
      </g>
      <path d="M18 4.8 C12 11.5 6 17 1 23 C6 29 12 34.5 18 41.2" fill="none" stroke="var(--mushaf-cartouche-stroke)" stroke-width="1.2" />
      <path d="M13 8.2 C8.5 13.5 4.5 18 1 23 C4.5 28 8.5 32.5 13 37.8" fill="none" stroke="var(--mushaf-cartouche-accent)" stroke-width="0.85" opacity="0.85" />
    </svg>
  </div>
{:else}
  <!-- Default Phase 4 simple box (preserved untouched as default) or simple_svg baseline -->
  <div
    class="mushaf-v2-surah-ornament"
    data-surah-number={surahNumber}
    data-header-style={headerStyle}
  >
    {#if canRenderSvg && surahHeaderSvgUrl}
      <span
        class="mushaf-v2-surah-svg-mask mushaf-v2-surah-svg-simple"
        style:--surah-svg-url={`url("${surahHeaderSvgUrl}")`}
        role="img"
        aria-label={`سورة ${surahName}`}
      ></span>
    {:else if canRenderFontLig}
      <span
        class="mushaf-v2-surah-lig-banner"
        style:font-family={`"${FONT_FAMILIES.surahHeader}", var(--font-ui)`}
        aria-label={`سورة ${surahName}`}
      >
        {headerLigature}
      </span>
    {:else}
      <span class="mushaf-v2-surah-unicode-banner">
        سُورَةُ {surahName}
      </span>
    {/if}
  </div>
{/if}
