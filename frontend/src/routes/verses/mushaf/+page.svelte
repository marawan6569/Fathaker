<script lang="ts">
  import { active } from "../../../lib/db";
  import { state as library } from "../../../lib/offline";
  import { page } from "$app/state";
  let number = $derived(
    Number(page.url.hash.match(/^#(?:page[-=]?)?(\d+)$/)?.[1] ?? 1),
  );
  let data = $derived($library.version ? active() : undefined);
</script>

<svelte:head><title>المصحف | فذكر</title></svelte:head>
<h1>المصحف</h1>
{#if data}{#await data then pack}
    {#if pack?.manifest.source === "neutral-fixture"}<p>
        عينة اختبار غير قرآنية
      </p>{/if}
    <h2>صفحة {number}</h2>
    <ol class="reading">
      {#each pack?.library.verses.filter((v) => v.page === number) ?? [] as v (v.id)}<li
        >
          {v.verse}
        </li>{/each}
    </ol>
  {/await}{/if}
