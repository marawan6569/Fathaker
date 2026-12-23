<script lang="ts">
  import { consentProblem } from "../analytics";
</script>

{#if $consentProblem}
  <p class="problem" role="alert" data-testid="analytics-problem">
    {$consentProblem === "grant"
      ? "تعذّر حفظ موافقتك على هذا الجهاز، لذلك بقيت الإحصائيات متوقفة."
      : "أوقفنا الإحصائيات الآن، لكن تعذّر حفظ اختيارك على هذا الجهاز. قد تحتاج إلى إيقافها مرة أخرى عند فتح فذكّر من جديد."}
  </p>
{/if}

<style>
  .problem {
    margin: 0;
    font-size: 0.9rem;
    color: var(--color-error);
  }
</style>
