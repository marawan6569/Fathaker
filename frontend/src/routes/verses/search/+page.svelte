<script lang="ts">
  import { onDestroy } from "svelte";
  import { state as library } from "../../../lib/offline";
  import type { Mode } from "../../../lib/search";
  let query = $state(""),
    mode = $state<Mode>("contains"),
    count = $state(0),
    seq = 0,
    finished = $state(0);
  let rows = $state<{ id: number; verse: string }[]>([]),
    error = $state("");
  let worker: Worker | undefined;
  let version = "";
  function search() {
    if (version !== $library.version) {
      worker?.terminate();
      worker = undefined;
      version = $library.version;
    }
    worker ??= new Worker(
      new URL("../../../lib/search.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = ({ data }) => {
      if (data.seq !== seq || version !== $library.version) return;
      error = data.error ? "تعذر فتح المكتبة" : "";
      rows = data.preview ?? [];
      count = data.ids?.length ?? 0;
      finished = seq;
    };
    worker.postMessage({ seq: ++seq, query: { text: query, mode } });
  }
  onDestroy(() => worker?.terminate());
</script>

<svelte:head><title>البحث | فذكر</title></svelte:head>
<h1>البحث</h1>
<form
  onsubmit={(e) => {
    e.preventDefault();
    search();
  }}
>
  <label>النص <input bind:value={query} /></label>
  <label
    >المطابقة <select bind:value={mode}
      ><option value="contains">يتضمن</option><option value="prefix"
        >يبدأ بـ</option
      ><option value="suffix">ينتهي بـ</option></select
    ></label
  >
  <button disabled={!$library.version}>ابحث</button>
</form>
<p aria-live="polite" id="results" data-seq={finished} data-count={count}>
  {error || "عدد النتائج " + count}
</p>
<ol class="reading">
  {#each rows as row (row.id)}<li data-id={row.id}>{row.verse}</li>{/each}
</ol>
