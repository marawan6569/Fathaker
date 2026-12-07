<script lang="ts">
  import { snapshot } from "$app/navigation";
  import { onDestroy } from "svelte";
  import { catalog, type Verse } from "../../../lib/catalog";
  import { state as library } from "../../../lib/offline";
  import type { Mode, Query } from "../../../lib/search";
  import { highlights } from "../../../lib/highlight";
  import { digits, verseLink, listen } from "../../../lib/reader";
  import { playback } from "../../../lib/playback";
  import Similar from "../../../lib/ui/Similar.svelte";
  import Intro from "../../../lib/ui/Intro.svelte";
  let text = $state(""),
    mode = $state<Mode>("contains"),
    filter = $state("surah"),
    surah = $state<number>(),
    within = $state(""),
    pageNumber = $state<number>(),
    from = $state<number>(),
    to = $state<number>();
  let ids = $state.raw(new Uint32Array()),
    limit = $state(6),
    finished = $state(0),
    error = $state(""),
    term = $state("");
  let modalSeq = 0;
  let selected = $state<{ id: number; verse: Verse; close: () => void }>();
  function openSelected(verse: Verse) {
    const id = ++modalSeq;
    selected = { id, verse, close: () => { if (selected?.id === id) selected = undefined; } };
  }
  let worker: Worker | undefined,
    version = "",
    seq = 0;
  function search(query: Query, batch=6) {
    submitted=query;
    if (version !== $library.version) {
      worker?.terminate();
      worker = undefined;
      version = $library.version;
    }
    worker ??= new Worker(
      new URL("../../../lib/search.worker.ts", import.meta.url),
      { type: "module" },
    );
    const request = ++seq;
    worker.onmessage = ({ data }) => {
      if (data.seq !== seq || version !== $library.version) return;
      ids = data.ids ?? new Uint32Array();
      limit = batch;
      finished = request;
      term = query.text.trim();
      error = data.error ? "تعذر فتح المكتبة" : "";
    };
    worker.postMessage({ seq: request, query });
  }
  // Kit restores snapshots on history navigation; rerun the worker against the current revision.
  let submitted: Query | undefined;
  let restore = $state.raw<{query:Query;limit:number}>();
  snapshot({
    id:"quran-search-v1",
    capture:()=>({text,mode,filter,surah,within,pageNumber,from,to,submitted,limit}),
    restore:(s)=>{
      ({text,mode,filter,surah,within,pageNumber,from,to}=s);
      if(s.submitted) restore={query:s.submitted,limit:s.limit};
    }
  });
  $effect(()=>{ if(restore && $library.version){const saved=restore;restore=undefined;search(saved.query,saved.limit);} });
  function advanced() {
    if (filter === "surah" && surah)
      search({ text: within, mode: "contains", surah });
    if (filter === "page" && pageNumber)
      search({ text: "", mode: "contains", page: pageNumber });
    if (filter === "range" && from && to)
      search({ text: "", mode: "contains", range: [from, to] });
  }
  onDestroy(() => worker?.terminate());
  const modes = [
    ["contains", "تحتوي على"],
    ["prefix", "تبدأ بـ"],
    ["suffix", "تنتهي بـ"],
  ] as const;
</script>

<svelte:head><title>فذكر | البحث في القرآن الكريم</title></svelte:head>
<div class="container brand-page search-page">
  <Intro
    eyebrow="تأمل الآيات، واكتشف معانيها"
    title="البحث في القرآن الكريم"
    description="ابحث بالكلمة، أو انتقل إلى سورة أو آية."
  />
  <form
    class="ds-search-row"
    onsubmit={(e) => {
      e.preventDefault();
      search({ text, mode });
    }}
  >
    <div class="ds-field">
      <i class="ds-icon ds-icon-search"></i><input
        id="search-text"
        aria-label="نص البحث في القرآن الكريم"
        placeholder={mode === "prefix"
          ? "اكتب بداية الآية..."
          : mode === "suffix"
            ? "اكتب نهاية الآية..."
            : "اكتب كلمة أو جملة للبحث..."}
        bind:value={text}
        required
      />
    </div>
    <button
      id="search-btn"
      class="ds-button ds-primary"
      disabled={!$library.version}>بحث</button
    >
  </form>
  <div class="ds-segmented ds-search-modes" role="group" aria-label="طريقة مطابقة النص">
    {#each modes as [value, label]}<button
        type="button"
        class="ds-segmented-btn"
        class:active={mode === value}
        aria-pressed={mode === value}
        onclick={() => (mode = value)}>{label}</button
      >{/each}
  </div>
  <details class="ds-advanced">
    <summary
      >بحث متقدم <span>· السورة · الصفحة · نطاق الآيات</span><i
        class="fa-chevron-down"
      ></i></summary
    >
    <form
      class="ds-advanced-panel"
      onsubmit={(e) => {
        e.preventDefault();
        advanced();
      }}
    >
      <div class="ds-segmented" role="group" aria-label="نطاق البحث المتقدم">
        {#each [["surah", "في سورة"], ["page", "صفحة"], ["range", "نطاق الآيات"]] as [value, label]}<button
            type="button"
            class="ds-segmented-btn"
            class:active={filter === value}
            aria-pressed={filter === value}
            onclick={() => (filter = value)}>{label}</button
          >{/each}
      </div>
      {#if filter === "surah"}<label class="ds-label" for="surah-select"
          >السورة</label
        ><select class="ds-select" id="surah-select" required bind:value={surah}
          ><option value={undefined}>اختر سورة</option
          >{#each $catalog?.data.surahs ?? [] as s}<option value={s.id}
              >{s.name}</option
            >{/each}</select
        ><label class="ds-label" for="within">بحث داخل السورة (اختياري)</label
        ><input class="ds-input" id="within" bind:value={within} />
      {:else if filter === "page"}<label class="ds-label"
          >رقم الصفحة<input
            class="ds-input"
            required
            type="number"
            min="1"
            max="604"
            bind:value={pageNumber}
          /></label
        >
      {:else}<div class="ds-range">
          <label
            >من آية<input
              class="ds-input"
              type="number"
              required
              min="1"
              max="6236"
              bind:value={from}
            /></label
          ><label
            >إلى آية<input
              class="ds-input"
              type="number"
              required
              min="1"
              max="6236"
              bind:value={to}
            /></label
          >
        </div>{/if}
      <button class="ds-button ds-primary" disabled={!$library.version}
        >بحث بالخيارات المحددة</button
      >
    </form>
  </details>
  <div
    id="results"
    aria-live="polite"
    data-seq={finished}
    data-count={ids.length}
  >
    {#if error}<p>{error}</p>{:else if finished && ids.length}<div
        class="result-count"
      >
        <h2>{term ? "نتائج البحث عن «" + term + "»" : "نتائج البحث"}</h2>
        <span>{digits(ids.length)} نتائج</span>
      </div>{:else if finished}<div class="empty-state">
        لم يتم العثور على نتائج
      </div>{/if}
  </div>
  <div class="results-container">
    {#each ids.slice(0, limit) as id (id)}
      {@const v = $catalog?.verses.get(id)}
      {#if v && $catalog}<article class="verse-card ds-result" data-id={id}>
          <div class="ds-result-header">
            <div class="ds-result-heading">
              <span class="ds-result-surah"
                >سورة {$catalog.surahs.get(v.surah_id)} · الآية {digits(v.number_in_surah)}</span
              >
              <span class="ds-result-meta">
                الجزء {digits(v.juz)} · الصفحة {digits(v.page)}{v.is_sajda ? " · سجدة" : ""}
              </span>
            </div>
            {#if $catalog.firstAudio.has(id)}<button
                class="verse-audio-btn ds-icon-button"
                aria-label="استماع للآية"
                onclick={() => listen($catalog!, [v])}
                ><i
                  class={$playback.playing && $playback.key === "verse-" + id
                    ? "fa-pause"
                    : "fa-play"}
                ></i></button
              >{/if}
          </div>
          <p class="verse-text">
            {#each highlights(v.verse,v.verse_without_tashkeel,term) as part}{#if part.kind}<mark data-match={part.kind}>{part.text}</mark>{:else}{part.text}{/if}{/each}
          </p>
          <div class="ds-result-actions">
            <button
              class="verse-mutashabihat-btn ds-button ds-secondary"
              onclick={() => openSelected(v)}>متشابهات</button
            ><a
              class="ds-button ds-secondary ds-result-open"
              href={verseLink(v)}>في المصحف</a
            >
          </div>
        </article>{/if}{/each}
  </div>
  {#if ids.length > limit}<button
      class="ds-button ds-secondary ds-more"
      onclick={() => (limit += 6)}>المزيد من النتائج</button
    >{/if}
</div>
{#if selected && $catalog}{#key selected.id}<Similar
    book={$catalog}
    verse={selected.verse}
    close={selected.close}
  />{/key}{/if}
