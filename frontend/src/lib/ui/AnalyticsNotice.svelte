<script lang="ts">
  import { page } from "$app/state";
  import { consent, setConsent } from "../analytics";
  import { state as offline } from "../offline";
  // Asked once, when the library is ready, and never over the Mushaf. Closing the app is not an answer.
  const show = $derived(
    $consent === null && $offline.ready && !["/verses/mushaf", "/المكتبة"].includes(page.route.id ?? ""),
  );
  function answer(choice: "granted" | "denied") {
    setConsent(choice);
    document.getElementById("main-content")?.focus({ preventScroll: true }); // the pressed button is gone
  }
</script>

{#if show}
  <section class="library-notice" aria-labelledby="analytics-question" data-testid="analytics-notice">
    <div class="question">
      <strong id="analytics-question">هل تسمح بإحصاءات الاستخدام؟</strong>
      <p>
        تساعدنا على تحسين فذكر، ونجمعها عبر Google Analytics. تشمل الإذاعات التي تستمع إليها، والسور التي تختارها،
        والآيات التي تفتحها من البحث، وكلمة البحث إن كانت من قائمة قرآنية قصيرة. وقد تدل على اهتماماتك الدينية. لا نرسل
        أي نص آخر تكتبه، ولا موضع قراءتك، ولا ما تحفظه. يعمل التطبيق كاملًا إن رفضت، ويمكنك تغيير اختيارك متى شئت.
      </p>
    </div>
    <div class="notice-actions">
      <button type="button" onclick={() => answer("granted")}>أوافق</button>
      <button type="button" onclick={() => answer("denied")}>لا أوافق</button>
      <a href="/المكتبة/#analytics">التفاصيل</a>
    </div>
  </section>
{/if}

<style>
  .question {
    flex: 1 1 22rem;
  }
</style>
