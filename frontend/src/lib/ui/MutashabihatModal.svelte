<script lang="ts">
  import { onMount } from "svelte";
  import { digits } from "../reader";
  import type { MutashabihatPhraseDetail, MutashabihatSpan } from "../mushaf/types";
  import { v2InstallState, v2Navigation, v2Provider } from "../v2/runtime";

  let {
    verseKey,
    surahName = "",
    numberInSurah = 0,
    page,
    initialPhraseId = null,
    onNavigate,
    close,
  }: {
    verseKey: string;
    surahName?: string;
    numberInSurah?: number;
    page: number;
    initialPhraseId?: number | null;
    onNavigate?: (targetPage: number, targetVerseKey: string) => void;
    close: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let opener: HTMLElement | null = null;
  let loading = $state(true);
  let spans = $state<MutashabihatSpan[]>([]);
  let activePhraseId = $state<number | null>(null);
  let detail = $state<MutashabihatPhraseDetail | null>(null);

  let resolvedSurahName = $derived.by(() => {
    if (surahName) return surahName;
    const sNum = Number(verseKey.split(":")[0]);
    return $v2Navigation?.surahs.find((s) => s.number === sNum)?.nameArabic ?? "";
  });

  let resolvedAyahNum = $derived(
    numberInSurah || Number(verseKey.split(":")[1]) || 0,
  );

  let heading = $derived(
    resolvedSurahName && resolvedAyahNum
      ? `متشابهات سورة ${resolvedSurahName} · الآية ${digits(resolvedAyahNum)}`
      : "تفاصيل المتشابهات",
  );

  let distinctPhrases = $derived.by(() => {
    const seen = new Set<number>();
    const out: MutashabihatSpan[] = [];
    for (const sp of spans) {
      if (!seen.has(sp.phraseId)) {
        seen.add(sp.phraseId);
        out.push(sp);
      }
    }
    return out;
  });

  async function selectPhrase(phraseId: number) {
    activePhraseId = phraseId;
    detail = (await $v2Provider?.getMutashabihatPhrase(phraseId).catch(() => null)) ?? null;
  }

  onMount(() => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    dialog.focus({ preventScroll: true });

    void (async () => {
      loading = true;
      try {
        if ($v2Provider) {
          if (initialPhraseId !== null) {
            await selectPhrase(initialPhraseId);
          }
          const pageData = await $v2Provider.getPage(page);
          spans = pageData.mutashabihat[verseKey] ?? [];
          if (initialPhraseId === null && spans.length > 0) {
            await selectPhrase(spans[0].phraseId);
          }
        }
      } finally {
        loading = false;
      }
    })();
  });

  function handleClose() {
    close();
    if (!document.querySelector("dialog[open]") && opener?.isConnected) {
      opener.focus({ preventScroll: true });
    }
  }
</script>

<dialog
  bind:this={dialog}
  class="similar-sheet"
  tabindex="-1"
  aria-labelledby="similar-title"
  onclose={handleClose}
  onclick={(e) => {
    if (e.target === dialog) dialog.close();
  }}
>
  <div class="mutashabihat-header">
    <h3 id="similar-title">{heading}</h3>
    <button
      type="button"
      class="mutashabihat-close-btn"
      aria-label="إغلاق"
      onclick={() => dialog.close()}
    >
      <i class="fa-times"></i>
    </button>
  </div>

  <div class="mutashabihat-body" dir="rtl">
    {#if $v2InstallState.mutashabihatStatus === "empty_pending_scholarly_approval"}
      <div class="mutashabihat-empty" role="status">
        <strong>بيانات المتشابهات قيد المراجعة العلمية</strong>
        <p class="mut-v2-notice-copy">
          لا تُعرض مجموعات المتشابهات غير المعتمدة في البناء العام. ستتوفر هذه الميزة بعد اكتمال المراجعة والاعتماد العلمي المستقل.
        </p>
      </div>
    {:else if loading}
      <div class="mutashabihat-empty">جارٍ تحميل المتشابهات…</div>
    {:else if distinctPhrases.length === 0 && !detail}
      <div class="mutashabihat-empty">لا توجد متشابهات لهذه الآية</div>
    {:else}
      {#if distinctPhrases.length > 0}
        <p class="mutashabihat-count">
          {digits(distinctPhrases.length)} {distinctPhrases.length === 1 ? "عبارة متشابهة" : "عبارات متشابهة"}
        </p>
      {/if}

      {#if distinctPhrases.length > 1}
        <div class="mut-v2-tabs" role="tablist" aria-label="العبارات المتشابهة في هذه الآية">
          {#each distinctPhrases as sp, i (sp.phraseId)}
            <button
              type="button"
              role="tab"
              class="ds-chip mut-v2-tab-chip"
              class:active={activePhraseId === sp.phraseId}
              aria-selected={activePhraseId === sp.phraseId}
              onclick={() => void selectPhrase(sp.phraseId)}
            >
              العبارة {digits(i + 1)} (كلمات {digits(sp.wordFrom)}–{digits(sp.wordTo)})
            </button>
          {/each}
        </div>
      {/if}

      {#if detail}
        <div class="mutashabihat-phrase">
          <div class="mutashabihat-phrase-header">
            <span class="mutashabihat-phrase-stats">
              {digits(detail.occurrencesCount)} مواضع في {digits(detail.surahsCount)} {detail.surahsCount === 1 ? "سورة" : "سور"}
            </span>
          </div>

          {#if !detail.sourceHighlightBlocked && detail.sourceText}
            <div class="mutashabihat-source">
              <div class="mutashabihat-source-label">العبارة المتشابهة</div>
              <div class="mutashabihat-verse-text mut-v2-hafs">
                <mark>{detail.sourceText}</mark>
              </div>
            </div>
          {/if}

          <div class="mutashabihat-occurrences-label">
            <i class="fa-clone" aria-hidden="true"></i> المواضع ({digits(detail.occurrences.length)})
          </div>

          <div class="mutashabihat-occurrences">
            {#each detail.occurrences as occ (occ.occurrenceId)}
              <div class="mutashabihat-occ" class:current={occ.verseKey === verseKey}>
                <div class="mutashabihat-occ-text mut-v2-hafs">
                  {#if occ.beforeText}{occ.beforeText} {/if}{#if occ.matchText}<mark>{occ.matchText}</mark>{/if}{#if occ.afterText} {occ.afterText}{/if}
                </div>
                <div class="mutashabihat-occ-ref">
                  <span class="mutashabihat-occ-meta">
                    <span class="mutashabihat-surah-name">سورة {occ.surahName}</span>
                    <span class="mutashabihat-word-range">صفحة {digits(occ.page)} · كلمات {digits(occ.wordFrom)}–{digits(occ.wordTo)}</span>
                    {#if occ.verseKey === verseKey}
                      <span class="mutashabihat-current-tag">الآية الحالية</span>
                    {/if}
                  </span>
                  <a
                    class="mutashabihat-jump-link"
                    href={"/verses/mushaf/#page=" + occ.page + "&ayah=" + occ.verseKey}
                    onclick={(e) => {
                      if (onNavigate) {
                        e.preventDefault();
                        dialog.close();
                        onNavigate(occ.page, occ.verseKey);
                      } else {
                        dialog.close();
                      }
                    }}
                  >
                    آية {digits(occ.numberInSurah)}<i class="fa-chevron-left" aria-hidden="true"></i>
                  </a>
                </div>
              </div>
            {/each}
          </div>
        </div>
      {/if}
    {/if}
  </div>
</dialog>

<style>
  .mut-v2-notice-copy {
    margin: 8px 0 0;
    font-size: 14px;
    color: var(--color-muted);
    line-height: 1.7;
  }
  .mut-v2-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
  }
  .mut-v2-tab-chip {
    min-width: 0;
    min-height: 40px;
    padding: 6px 14px;
    font-size: 13px;
  }
  .mut-v2-hafs {
    font-family: "Fathaker-UthmanicHafsV22", var(--font-quran);
  }
</style>
