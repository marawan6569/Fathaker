<script lang="ts">
  import { page } from "$app/state";
  import { consent, consentProblem, setConsent } from "../analytics";
  import { state as offline } from "../offline";
  import AnalyticsDisclosure from "./AnalyticsDisclosure.svelte";
  import AnalyticsProblem from "./AnalyticsProblem.svelte";
  // Asked once, when the library is ready. Not over the Mushaf, nor where the settings or the policy say the
  // same. Closing the app or going on is not an answer.
  const elsewhere = $derived(["/verses/mushaf", "/المكتبة", "/الخصوصية"].includes(page.route.id ?? ""));
  const show = $derived($consent === null && $offline.ready && !elsewhere);
  function answer(choice: "granted" | "denied") {
    setConsent(choice);
    if (!show) document.getElementById("main-content")?.focus({ preventScroll: true }); // the pressed button is gone
  }
</script>

{#if show}
  <section class="library-notice" aria-labelledby="analytics-question" data-testid="analytics-notice">
    <div class="question">
      <strong id="analytics-question">ساعدنا في تحسين فذكّر 🤍</strong>
      <p>هل تسمح لنا باستخدام Google Analytics لفهم كيفية استخدام التطبيق وتحسين تجربتك؟</p>
      <AnalyticsDisclosure />
      <AnalyticsProblem />
    </div>
    <div class="notice-actions">
      <button type="button" onclick={() => answer("granted")}>أوافق</button>
      <button type="button" onclick={() => answer("denied")}>لا، شكرًا</button>
      <a href="/الخصوصية/">سياسة الخصوصية</a>
    </div>
  </section>
{:else if $consentProblem && !elsewhere}
  <section class="library-notice"><AnalyticsProblem /></section>
{/if}

<style>
  .question {
    flex: 1 1 26rem;
    display: grid;
    gap: 0.35rem;
  }
  .notice-actions {
    flex-wrap: wrap;
  }
  /* The same size for both answers. */
  .notice-actions button {
    min-width: 7rem;
  }
</style>
