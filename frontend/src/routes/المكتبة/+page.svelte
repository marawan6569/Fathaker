<script lang="ts">
  import { state } from "../../lib/offline";
</script>

<svelte:head><title>المكتبة | فذكر</title></svelte:head>
<h1>المكتبة المحلية</h1>
<p>
  {$state.source === "local-snapshot"
    ? "نسخة محلية للتطوير"
    : "عينة اختبار محلية"}
</p>
