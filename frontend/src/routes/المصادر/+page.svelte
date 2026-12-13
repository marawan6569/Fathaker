<script lang="ts">
  import Intro from "../../lib/ui/Intro.svelte";
  import {
    IS_V2_PRODUCT,
    v2Attribution,
    v2InstallState,
  } from "../../lib/v2/runtime";

  const RIGHTS_LABELS: Record<string, string> = {
    cleared_with_attribution: "مرخّص مع وجوب الإسناد",
    conditional_no_modify: "مشروط بعدم التعديل الثنائي",
    original_fathaker: "أصل مملوك لمنصة فذكر",
    unresolved_redistribution: "حقوق إعادة التوزيع غير محسومة بعد",
    private_research_only: "للبحث والتطوير الخاص فقط",
  };
</script>

<svelte:head><title>فذكر | المصادر والتراخيص</title></svelte:head>
<div class="container brand-page sources-page" data-testid="sources-page">
  <Intro
    eyebrow="الشفافية العلمية والإسناد"
    title="المصادر والتراخيص"
    description="بيان مصادر بيانات المصحف الشريف والخطوط والأصول المعتمدة وتراخيصها — متاح بالكامل دون اتصال."
  />

  {#if IS_V2_PRODUCT && $v2Attribution}
    <section class="sources-summary-card">
      <h2>{$v2Attribution.titleArabic}</h2>
      <p>{$v2Attribution.summaryArabic}</p>
      <p class="sources-meta">
        إصدار حزمة المحتوى: <code>{$v2Attribution.releaseId}</code> · عدد الموارد الموثّقة: <strong>{$v2Attribution.resources.length}</strong>
      </p>
    </section>

    <div class="sources-grid" data-testid="sources-list">
      {#each $v2Attribution.resources as res (res.id)}
        <article class="source-card">
          <div class="source-card-head">
            <div>
              <h3>{res.displayNameArabic}</h3>
              <span class="source-sub" dir="ltr">{res.displayName} ({res.versionLabel})</span>
            </div>
            <span class="source-badge" class:cleared={res.distributionEligible}>
              {RIGHTS_LABELS[res.rightsStatus] ?? res.rightsStatus}
            </span>
          </div>
          <dl class="source-dl">
            <div>
              <dt>المؤلفون / المزود</dt>
              <dd>{res.originalAuthors}</dd>
            </div>
            <div>
              <dt>الترخيص</dt>
              <dd>{res.licenseName}</dd>
            </div>
            <div>
              <dt>الإسناد المطلوب</dt>
              <dd>{res.requiredAttribution}</dd>
            </div>
            {#if res.modificationDisclosure}
              <div>
                <dt>إفصاح التحويل / التعديل</dt>
                <dd>{res.modificationDisclosure}</dd>
              </div>
            {/if}
          </dl>
        </article>
      {/each}
    </div>
  {:else if IS_V2_PRODUCT}
    <div class="sources-summary-card" role="status">
      <p>جارٍ تحميل سجل المصادر والتراخيص من المكتبة المحلية… {$v2InstallState.messageArabic}</p>
    </div>
  {:else}
    <div class="sources-summary-card">
      <p>تراخيص الخطوط والأيقونات متاحة ضمن حزمة الواجهة المحلية.</p>
      <p>
        <a href="/brand/fonts/notosansarabic-OFL.txt">ترخيص خط الواجهة</a> ·
        <a href="/brand/fonts/amiriquran-OFL.txt">ترخيص خط المصحف</a> ·
        <a href="/brand/social/LICENSE.txt">تراخيص أيقونات التواصل</a>
      </p>
    </div>
  {/if}
</div>

<style>
  .sources-summary-card {
    padding: 20px;
    border-radius: 16px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    margin-bottom: 18px;
  }
  .sources-summary-card h2 {
    margin: 0 0 8px;
    font-size: 20px;
  }
  .sources-meta {
    margin: 10px 0 0;
    font-size: 13.5px;
    color: var(--color-muted);
  }
  .sources-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
    gap: 14px;
  }
  .source-card {
    padding: 16px;
    border-radius: 16px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .source-card-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
  }
  .source-card h3 {
    margin: 0;
    font-size: 16px;
  }
  .source-sub {
    display: block;
    font-size: 12.5px;
    color: var(--color-muted);
    margin-top: 2px;
  }
  .source-badge {
    flex-shrink: 0;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 999px;
    background: color-mix(in srgb, #b97230 16%, var(--color-raised));
    border: 1px solid var(--color-border);
    color: var(--color-ink);
  }
  .source-badge.cleared {
    background: color-mix(in srgb, var(--color-primary) 16%, var(--color-raised));
  }
  .source-dl {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 13.5px;
  }
  .source-dl dt {
    color: var(--color-muted);
    font-weight: 600;
    font-size: 12.5px;
  }
  .source-dl dd {
    margin: 2px 0 0;
    color: var(--color-ink);
  }
</style>
