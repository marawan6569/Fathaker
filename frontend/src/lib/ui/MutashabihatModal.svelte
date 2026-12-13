<script lang="ts">
  import { onMount } from "svelte";
  import { digits } from "../reader";
  import type { MutashabihatPhraseDetail, MutashabihatSpan } from "../mushaf/types";
  import { v2InstallState, v2Provider } from "../v2/runtime";

  let {
    verseKey,
    page,
    initialPhraseId = null,
    close,
  }: {
    verseKey: string;
    page: number;
    initialPhraseId?: number | null;
    close: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let opener: HTMLElement | null = null;
  let loading = $state(true);
  let spans = $state<MutashabihatSpan[]>([]);
  let activePhraseId = $state<number | null>(null);
  let detail = $state<MutashabihatPhraseDetail | null>(null);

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
  class="fullscreen-modal active mutashabihat-modal"
  bind:this={dialog}
  tabindex="-1"
  aria-label="متشابهات الآية"
  onclose={handleClose}
>
  <div class="fullscreen-content mutashabihat-modal-content">
    <div class="fullscreen-topbar">
      <span class="fullscreen-heading">المتشابهات · {verseKey}</span>
      <button
        type="button"
        class="fullscreen-close"
        aria-label="إغلاق"
        onclick={() => dialog.close()}
      >
        <i class="fa-times"></i>
      </button>
    </div>

    <div class="mut-modal-body" dir="rtl">
      {#if $v2InstallState.mutashabihatStatus === "empty_pending_scholarly_approval"}
        <div class="mut-notice" role="status">
          <strong>بيانات المتشابهات قيد المراجعة العلمية</strong>
          <p>
            لا تُعرض مجموعات المتشابهات غير المعتمدة في البناء العام. ستتوفر هذه الميزة بعد اكتمال المراجعة والاعتماد العلمي المستقل.
          </p>
        </div>
      {:else if loading}
        <p class="mut-empty">جارٍ تحميل المتشابهات…</p>
      {:else if spans.length === 0 && !detail}
        <p class="mut-empty">لا توجد متشابهات مسجلة لهذه الآية.</p>
      {:else}
        {#if spans.length > 1}
          <div class="mut-phrase-tabs" role="tablist" aria-label="العبارات المتداخلة">
            {#each spans as sp, i (sp.occurrenceId)}
              <button
                type="button"
                role="tab"
                class="ds-chip"
                class:active={activePhraseId === sp.phraseId}
                aria-selected={activePhraseId === sp.phraseId}
                onclick={() => void selectPhrase(sp.phraseId)}
              >
                عبارة {digits(i + 1)} (كلمات {digits(sp.wordFrom)}–{digits(sp.wordTo)})
              </button>
            {/each}
          </div>
        {/if}

        {#if detail}
          <div class="mut-summary">
            <span>عدد المواضع: <strong>{digits(detail.occurrencesCount)}</strong></span>
            <span>السور: <strong>{digits(detail.surahsCount)}</strong></span>
            <span>الآيات: <strong>{digits(detail.ayahsCount)}</strong></span>
            {#if !detail.isApproved}
              <span class="mut-preview-tag">معاينة تطويرية خاصة</span>
            {/if}
          </div>

          <ul class="mut-occ-list">
            {#each detail.occurrences as occ (occ.occurrenceId)}
              <li class="mut-occ-item" class:is-current={occ.verseKey === verseKey}>
                <div class="mut-occ-head">
                  <strong>سورة {occ.surahName} · آية {digits(occ.numberInSurah)}</strong>
                  <span>صفحة {digits(occ.page)} · كلمات {digits(occ.wordFrom)}–{digits(occ.wordTo)}</span>
                </div>
                <p class="mut-occ-text">
                  {#if occ.beforeText}{occ.beforeText} {/if}
                  {#if occ.matchText}<mark>{occ.matchText}</mark>{/if}
                  {#if occ.afterText} {occ.afterText}{/if}
                </p>
                <div class="mut-occ-actions">
                  <a
                    class="ds-button ds-secondary"
                    href={"/verses/mushaf/#page=" + occ.page + "&ayah=" + occ.verseKey}
                    onclick={() => dialog.close()}
                  >
                    فتح في المصحف
                  </a>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </div>
  </div>
</dialog>

<style>
  .mutashabihat-modal-content {
    max-width: 720px;
    width: min(94vw, 720px);
    max-height: 86vh;
    display: flex;
    flex-direction: column;
  }
  .mut-modal-body {
    overflow-y: auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .mut-notice,
  .mut-empty {
    padding: 16px;
    border-radius: 12px;
    background: var(--color-raised);
    border: 1px solid var(--color-border);
    color: var(--color-ink);
  }
  .mut-notice p {
    margin: 6px 0 0;
    color: var(--color-muted);
    font-size: 14px;
  }
  .mut-phrase-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .mut-summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    font-size: 14px;
    color: var(--color-muted);
  }
  .mut-preview-tag {
    padding: 2px 10px;
    border-radius: 999px;
    background: var(--color-raised);
    border: 1px solid var(--color-border);
    font-size: 12px;
  }
  .mut-occ-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .mut-occ-item {
    padding: 14px;
    border-radius: 14px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
  }
  .mut-occ-item.is-current {
    border-color: var(--color-primary);
  }
  .mut-occ-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 14px;
    margin-bottom: 8px;
  }
  .mut-occ-head span {
    color: var(--color-muted);
    font-size: 13px;
  }
  .mut-occ-text {
    font-family: "FathakerUthmanicHafsV22", "Amiri Quran", serif;
    font-size: 20px;
    line-height: 2;
    margin: 0 0 10px;
  }
  .mut-occ-text mark {
    background: rgba(185, 114, 48, 0.22);
    color: inherit;
    padding: 0 4px;
    border-radius: 4px;
  }
  .mut-occ-actions {
    display: flex;
    gap: 8px;
  }
  .mut-occ-actions a {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    text-decoration: none;
  }
</style>
