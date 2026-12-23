<script lang="ts">
  import { consent, setConsent } from "../analytics";
  import AnalyticsDisclosure from "./AnalyticsDisclosure.svelte";
  import AnalyticsProblem from "./AnalyticsProblem.svelte";
  const choices = [
    ["granted", "مسموح"],
    ["denied", "غير مسموح"],
  ] as const;
</script>

<section class="settings-card" id="analytics" data-testid="settings-analytics">
  <div class="settings-card-head">
    <h2>إحصائيات الاستخدام</h2>
    <span class="settings-hint" role="status">
      {$consent === "granted" ? "مفعّلة" : $consent === "denied" ? "متوقفة" : "متوقفة · لم تختر بعد"}
    </span>
  </div>
  <div class="disclosure">
    <p>اختيارية، وتبقى متوقفة ما لم تسمح بها. نستخدم Google Analytics لفهم كيفية استخدام التطبيق وتحسين تجربتك.</p>
    <AnalyticsDisclosure />
  </div>
  <div class="ds-segmented" role="group" aria-label="إحصائيات الاستخدام">
    {#each choices as [value, label]}
      <button
        type="button"
        class="ds-segmented-btn"
        class:active={$consent === value}
        aria-pressed={$consent === value}
        data-analytics-choice={value}
        onclick={() => setConsent(value)}>{label}</button
      >
    {/each}
  </div>
  <AnalyticsProblem />
  <p class="settings-note">
    عند إيقافها يتوقف الإرسال، ويبقى ما أُرسل من قبل لدى Google حتى تنتهي مدة حفظه.
    <a href="/الخصوصية/">التفاصيل في سياسة الخصوصية</a>
  </p>
</section>

<style>
  .ds-segmented {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .disclosure {
    display: grid;
    gap: 8px;
    font-size: 14px;
    line-height: 1.8;
    color: var(--color-muted);
  }
  .disclosure :global(p) {
    margin: 0;
  }
  a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--color-primary);
  }
</style>
