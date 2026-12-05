<script lang="ts">
  import { active } from "../../lib/db";
  import { state as library } from "../../lib/offline";
  let data = $derived($library.version ? active() : undefined);
</script>

<svelte:head><title>الإذاعات | فذكر</title></svelte:head>
<h1>الإذاعات</h1>
{#if data}{#await data then pack}<ul>
      {#each pack?.library.stations ?? [] as station}<li>
          <a href={"/radio/" + encodeURIComponent(station.slug) + "/"}
            >{station.name}</a
          >
        </li>{:else}<li>لا توجد إذاعات في العينة المحلية.</li>{/each}
    </ul>{/await}{/if}
