<script lang="ts">
  import Intro from "../../../lib/ui/Intro.svelte";
  import { digits } from "../../../lib/reader";
  import type { MutashabihatPhraseDetail } from "../../../lib/mushaf/types";
  import {
    IS_V2_PRODUCT,
    v2InstallState,
    v2Navigation,
    v2Provider,
  } from "../../../lib/v2/runtime";

  let surahFilter = $state<number>(0);
  let phraseQuery = $state("");
  let selectedPhraseId = $state<number | null>(null);
  let selectedDetail = $state<MutashabihatPhraseDetail | null>(null);
  let phrasesList = $state<
    Array<{
      phraseId: number;
      sourceVerseKey: string;
      sourcePage: number;
      surahNumber: number;
      surahName: string;
      occurrencesCount: number;
      ayahsCount: number;
      isApproved: boolean;
    }>
  >([]);
  let loading = $state(false);
  let loadedRelease = "";

  async function loadPhrasesIndex() {
    if (!$v2Provider || !$v2Navigation) return;
    const rel = $v2InstallState.activeReleaseId ?? "";
    if (rel && rel === loadedRelease && phrasesList.length > 0) return;
    loading = true;
    try {
      const list = await $v2Provider.getMutashabihatPhraseSummaries();
      phrasesList = list;
      loadedRelease = rel;
      if (list.length > 0 && selectedPhraseId === null) {
        void openPhrase(list[0].phraseId);
      }
    } finally {
      loading = false;
    }
  }

  async function openPhrase(phraseId: number) {
    selectedPhraseId = phraseId;
    selectedDetail =
      (await $v2Provider?.getMutashabihatPhrase(phraseId).catch(() => null)) ?? null;
  }

  $effect(() => {
    if (IS_V2_PRODUCT && $v2Provider && $v2Navigation) {
      void loadPhrasesIndex();
    }
  });

  let filtered = $derived.by(() => {
    const q = phraseQuery.trim();
    return phrasesList.filter((item) => {
      if (surahFilter && item.surahNumber !== surahFilter) return false;
      if (
        q &&
        !String(item.phraseId).includes(q) &&
        !item.sourceVerseKey.includes(q) &&
        !item.surahName.includes(q)
      ) {
        return false;
      }
      return true;
    });
  });

  function formatSourceRef(surahName: string, verseKey: string): string {
    const aNum = Number(verseKey.split(":")[1]);
    return Number.isInteger(aNum) && aNum > 0
      ? `سورة ${surahName} · الآية ${digits(aNum)}`
      : `سورة ${surahName}`;
  }

  function formatDetailRef(detail: MutashabihatPhraseDetail): string {
    const [sPart, aPart] = detail.sourceVerseKey.split(":");
    const sNum = Number(sPart);
    const aNum = Number(aPart);
    const sName = $v2Navigation?.surahs.find((s) => s.number === sNum)?.nameArabic;
    if (sName && Number.isInteger(aNum) && aNum > 0) {
      return `سورة ${sName} · الآية ${digits(aNum)}`;
    }
    return `عبارة ${digits(detail.phraseId)}`;
  }

  let isPendingApproval = $derived(
    $v2InstallState.mutashabihatStatus === "empty_pending_scholarly_approval" ||
      (!loading && loadedRelease !== "" && phrasesList.length === 0),
  );
</script>

<svelte:head><title>فذكر | المتشابهات القرآنية</title></svelte:head>
<div class="container brand-page mutashabihat-page" data-testid="mutashabihat-page">
  <Intro
    eyebrow="تأمل وتدبّر أوجه التشابه اللفظي"
    title="المتشابهات القرآنية"
    description="استعرض العبارات المتشابهة ومواضعها في المصحف الشريف."
  />

  {#if !IS_V2_PRODUCT}
    <div class="mut-card">
      <p>يمكنك استعراض المتشابهات من داخل المصحف والبحث القرآني.</p>
    </div>
  {:else if !$v2Provider}
    <div class="mut-card" role="status">
      <p>جارٍ تجهيز المكتبة المحلية… {$v2InstallState.messageArabic}</p>
    </div>
  {:else if isPendingApproval}
    <div class="mut-card mut-pending" role="status" data-testid="mut-pending-approval">
      <h2>بيانات المتشابهات غير متاحة بعد في البناء العام</h2>
      <p>
        لا تتضمن الحزمة العامة أي مجموعات متشابهات غير معتمدة علميًا. ستُفعَّل مجموعات المتشابهات بعد اكتمال المراجعة والاعتماد العلمي المستقل.
      </p>
      <a class="ds-button ds-primary" href="/verses/mushaf/">العودة إلى المصحف</a>
    </div>
  {:else}
    <div class="mut-toolbar">
      <div class="ds-field">
        <i class="ds-icon ds-icon-search"></i>
        <input
          type="search"
          aria-label="تصفية المتشابهات برقم العبارة أو السورة أو الآية"
          placeholder="ابحث برقم العبارة أو السورة أو الآية (مثل 50 أو البقرة)…"
          bind:value={phraseQuery}
        />
      </div>
      <select class="ds-select" aria-label="تصفية حسب السورة" bind:value={surahFilter}>
        <option value={0}>جميع السور ({digits(phrasesList.length)} عبارة)</option>
        {#each $v2Navigation?.surahs ?? [] as s (s.number)}
          <option value={s.number}>{digits(s.number)}. {s.nameArabic}</option>
        {/each}
      </select>
    </div>

    <div class="mut-layout">
      <section class="mut-list-pane" aria-label="قائمة العبارات المتشابهة">
        <p class="mut-count">
          عرض {digits(Math.min(filtered.length, 60))} من {digits(filtered.length)} عبارة
        </p>
        <ul class="mut-list">
          {#each filtered.slice(0, 60) as item (item.phraseId)}
            <li>
              <button
                type="button"
                class="mut-list-btn"
                class:active={selectedPhraseId === item.phraseId}
                onclick={() => void openPhrase(item.phraseId)}
              >
                <span class="mut-list-title">
                  <strong>{formatSourceRef(item.surahName, item.sourceVerseKey)}</strong>
                </span>
                <span class="mut-list-meta">
                  {digits(item.occurrencesCount)} موضع · صفحة {digits(item.sourcePage)}
                </span>
              </button>
            </li>
          {/each}
        </ul>
      </section>

      <section class="mut-detail-pane" aria-label="تفاصيل المتشابهة" data-testid="mut-detail-pane">
        {#if selectedDetail}
          <div class="mut-detail-head">
            <h2>{formatDetailRef(selectedDetail)}</h2>
            <div class="mut-detail-meta">
              <span>المواضع: <strong>{digits(selectedDetail.occurrencesCount)}</strong></span>
              <span>السور: <strong>{digits(selectedDetail.surahsCount)}</strong></span>
              <span>الآيات: <strong>{digits(selectedDetail.ayahsCount)}</strong></span>
              <a
                class="ds-button ds-secondary"
                href={"/verses/search/?phrase=" + selectedDetail.phraseId}
              >
                فتح في البحث
              </a>
            </div>
          </div>

          <ul class="mut-occ-grid">
            {#each selectedDetail.occurrences as occ (occ.occurrenceId)}
              <li class="mut-occ-card">
                <div class="mut-occ-top">
                  <strong>سورة {occ.surahName} · آية {digits(occ.numberInSurah)}</strong>
                  <span>صفحة {digits(occ.page)} · كلمات {digits(occ.wordFrom)}–{digits(occ.wordTo)}</span>
                </div>
                <p class="mut-occ-ayah">
                  {#if occ.beforeText}{occ.beforeText} {/if}
                  {#if occ.matchText}<mark>{occ.matchText}</mark>{/if}
                  {#if occ.afterText} {occ.afterText}{/if}
                </p>
                <a
                  class="ds-button ds-secondary"
                  href={"/verses/mushaf/#page=" + occ.page + "&ayah=" + occ.verseKey}
                >
                  فتح في المصحف
                </a>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="mut-empty">اختر عبارة من القائمة لعرض مواضعها المتشابهة.</p>
        {/if}
      </section>
    </div>
  {/if}
</div>

<style>
  .mut-card {
    padding: 24px;
    border-radius: 16px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
  }
  .mut-pending h2 {
    margin: 0 0 8px;
    font-size: 20px;
  }
  .mut-pending p {
    color: var(--color-muted);
    margin: 0 0 16px;
  }
  .mut-toolbar {
    display: grid;
    grid-template-columns: 1fr minmax(200px, 280px);
    gap: 12px;
    margin-bottom: 16px;
  }
  .mut-layout {
    display: grid;
    grid-template-columns: minmax(260px, 340px) 1fr;
    gap: 16px;
    align-items: start;
  }
  .mut-list-pane,
  .mut-detail-pane {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 16px;
    padding: 14px;
  }
  .mut-count {
    margin: 0 0 10px;
    font-size: 13px;
    color: var(--color-muted);
  }
  .mut-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 68vh;
    overflow-y: auto;
  }
  .mut-list-btn {
    width: 100%;
    text-align: start;
    padding: 10px 12px;
    min-height: 44px;
    border-radius: 10px;
    border: 1px solid var(--color-border);
    background: var(--color-raised);
    color: var(--color-ink);
    display: flex;
    flex-direction: column;
    gap: 4px;
    cursor: pointer;
  }
  .mut-list-btn.active {
    border-color: var(--color-primary);
    background: color-mix(in srgb, var(--color-primary) 12%, var(--color-surface));
  }
  .mut-list-meta {
    font-size: 12.5px;
    color: var(--color-muted);
  }
  .mut-detail-head {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--color-border);
    margin-bottom: 12px;
  }
  .mut-detail-head h2 {
    margin: 0;
    font-size: 20px;
  }
  .mut-detail-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    font-size: 14px;
    color: var(--color-muted);
  }
  .mut-occ-grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .mut-occ-card {
    padding: 14px;
    border-radius: 12px;
    background: var(--color-raised);
    border: 1px solid var(--color-border);
  }
  .mut-occ-top {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 14px;
    margin-bottom: 6px;
  }
  .mut-occ-top span {
    color: var(--color-muted);
    font-size: 13px;
  }
  .mut-occ-ayah {
    font-family: "Fathaker-UthmanicHafsV22", var(--font-quran);
    font-size: 24px;
    line-height: 2.1;
    margin: 0 0 10px;
  }
  .mut-occ-ayah mark {
    background: var(--color-accent-soft);
    color: var(--color-accent-ink);
    padding: 0 4px;
    border-radius: 4px;
  }
  .mut-occ-card a,
  .mut-detail-meta a {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    text-decoration: none;
  }
  @media (max-width: 820px) {
    .mut-toolbar,
    .mut-layout {
      grid-template-columns: 1fr;
    }
    .mut-list {
      max-height: 280px;
    }
  }
</style>
