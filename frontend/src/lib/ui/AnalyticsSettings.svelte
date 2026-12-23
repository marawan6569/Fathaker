<script lang="ts">
  import { consent, setConsent } from "../analytics";
  let { native = false }: { native?: boolean } = $props();
  const choices = [
    ["granted", "مسموح"],
    ["denied", "غير مسموح"],
  ] as const;
  // Without an answer nothing is collected, which is what "not allowed" means.
  const effective = $derived($consent ?? "denied");
</script>

<section class="settings-card" id="analytics" data-testid="settings-analytics">
  <div class="settings-card-head">
    <h2>إحصاءات الاستخدام</h2>
    <span class="settings-hint" role="status">{effective === "granted" ? "مفعّلة" : "متوقفة"}</span>
  </div>
  <p class="settings-note">
    اختيارية ومتوقفة ما لم توافق. تساعدنا على معرفة ما يُستخدم من فذكر وما يتعطل فيه. لا يؤثر رفضها في أي ميزة.
  </p>
  <div class="ds-segmented" role="group" aria-label="إحصاءات الاستخدام">
    {#each choices as [value, label]}
      <button
        type="button"
        class="ds-segmented-btn"
        class:active={effective === value}
        aria-pressed={effective === value}
        data-analytics-choice={value}
        onclick={() => setConsent(value)}>{label}</button
      >
    {/each}
  </div>
  <details>
    <summary>ما الذي يُرسل؟</summary>
    <ul>
      <li>الإذاعات: الإذاعة التي تفتحها أو تستمع إليها أو تفضّلها، ومدة الاستماع، وما كان منها والتطبيق في الخلفية، والأعطال.</li>
      <li>المصحف: السورة التي تختارها من القائمة أو تفتح متشابهاتها، وطريقة العرض، ومدة القراءة وعدد الصفحات التقريبي.</li>
      <li>
        البحث: طريقته وعدد نتائجه التقريبي، والسورة والآية التي تفتحها من النتائج. وتُرسل كلمة البحث فقط إن كانت من قائمة
        قصيرة من ألفاظ القرآن الشائعة، مثل «الصبر» و«الحمد لله». أما غيرها فلا يُرسل. وإن لم توجد نتائج أرسلنا طريقة
        البحث وطول العبارة التقريبي فقط.
      </li>
      <li>التطبيق: الصفحة المفتوحة باسم عام، وسرعة البدء، والاتصال، وحالة المكتبة، وأن علامة أو آية أُضيفت إلى المحفوظات دون تحديدها.</li>
      <li>لا نُرسل: أي نص آخر تكتبه، ولا نص القرآن، ولا موضع قراءتك أو الصفحات التي تقلّبها، ولا مواضع العلامات والآيات المفضلة.</li>
      <li>قد تدل هذه البيانات على اهتماماتك الدينية. لا نستخدمها في الإعلانات ولا نبني منها ملفًا عنك.</li>
      <li>
        تعالج Google هذه البيانات، ومعها معرّف عشوائي مستعار لهذا {native ? "التطبيق" : "المتصفح"} ونوع الجهاز واللغة
        وموقع جغرافي تقريبي. فهي ليست مجهولة المصدر تمامًا.
      </li>
      <li>عند إيقافها يتوقف الإرسال فورًا ويُحذف المعرّف من هذا الجهاز. أما ما أُرسل من قبل فيبقى لدى Google حتى تنتهي مدة حفظه.</li>
    </ul>
  </details>
</section>

<style>
  .ds-segmented {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  summary {
    min-height: 44px;
    display: flex;
    align-items: center;
    cursor: pointer;
    font-size: 14px;
    color: var(--color-primary);
  }
  ul {
    margin: 0;
    padding-inline-start: 1.2rem;
    font-size: 14px;
    line-height: 1.8;
    color: var(--color-muted);
  }
</style>
