<script lang="ts">
  import { catalog } from "../catalog";
  import {
    favorite,
    favorites,
    loadFavorites,
    shareStation,
    stationPath,
    tune,
  } from "../stations";
  import { connected, hasPlayIntent, playback,phaseLabel } from "../playback";
  import Intro from "./Intro.svelte";
  let query = $state(""),
    view = $state("all"),
    tag = $state(""),
    category = $state(0),
    sort = $state("default"),
    notice = $state("");
  let stations = $derived(
    ($catalog?.data.stations ?? [])
      .filter((s) => {
        const tags = $catalog?.stationTags.get(s.id) ?? [];
        return (
          (view !== "favorites" || $favorites.includes(s.id)) &&
          (!category || $catalog?.stationCategories.get(s.id)?.includes(category)) &&
          (!tag || tags.includes(tag)) &&
          [s.name, ...tags]
            .join(" ")
            .toLowerCase()
            .includes(query.trim().toLowerCase())
        );
      })
      .sort((a, b) =>
        sort === "views"
          ? b.views_count - a.views_count
          : sort === "likes"
            ? b.likes_count - a.likes_count
            : sort === "name"
              ? a.name.localeCompare(b.name, "ar")
              : a.rank - b.rank,
      ),
  );
  $effect(() => {
    if ($catalog) void loadFavorites($catalog.data.stations);
  });
</script>

<div class="container brand-page radio-page">
  <Intro
    eyebrow="القرآن معك، أينما كنت"
    title="إذاعات القرآن الكريم"
    description="استمع إلى تلاوات عطرة، على مدار الساعة."
  />
  {#if !$connected}<p role="status">تتوفر بيانات الإذاعات دون اتصال. يتطلب البث المباشر اتصالاً بالإنترنت.</p>{/if}
  <div class="ds-field">
    <i class="ds-icon ds-icon-search"></i><input
      aria-label="ابحث عن إذاعة أو قارئ"
      placeholder="ابحث عن إذاعة أو قارئ"
      bind:value={query}
    />{#if query}<button
        class="ds-icon-button"
        aria-label="مسح البحث"
        onclick={() => (query = "")}><i class="fa-times"></i></button
      >{/if}
  </div>
  <div class="ds-filter-row">
    <button
      class="ds-chip"
      class:active={view === "all" && !tag && !category}
      onclick={() => {
        category = 0;
        tag = "";
        view = "all";
      }}>الكل</button
    >
    <details class="ds-category">
      <summary class="ds-chip"
        >{tag || $catalog?.data.categories.find(c=>c.id===category)?.name || "التصنيفات"} <i class="fa-chevron-down"></i></summary
      >
      <div class="ds-popover ds-tag-options">
        {#each $catalog?.data.categories ?? [] as c}
          <button class="ds-chip" class:active={category===c.id} onclick={(e)=>{
            category=category===c.id ? 0 : c.id;
            tag="";view="all";e.currentTarget.closest("details")!.open=false;
          }}>{c.name}</button>
        {/each}
        {#each $catalog?.data.tags ?? [] as t}<button
            class="ds-chip"
            class:active={t.name === tag}
            onclick={(e) => {
              category=0;
              tag = tag === t.name ? "" : t.name;
              view = "all";
              e.currentTarget.closest("details")!.open = false;
            }}>{t.name}</button
          >{/each}
      </div>
    </details>
    <button
      class="ds-chip"
      class:active={view === "favorites"}
      onclick={() => {
        view = "favorites";
        category = 0;
        tag = "";
      }}>المفضلة</button
    >
  </div>
  <div class="ds-section-header">
    <h2>إذاعات مختارة</h2>
    <label class="ds-sort"
      ><select aria-label="ترتيب الإذاعات" bind:value={sort}
        ><option value="default">الترتيب الافتراضي</option><option value="views"
          >الأكثر مشاهدة</option
        ><option value="likes">الأكثر إعجابًا</option><option value="name"
          >الاسم</option
        ></select
      ><i class="fa-chevron-down"></i></label
    >
  </div>
  <div class="station-grid">
    {#each stations as s (s.id)}
      {@const media = $catalog?.media.stations[s.id]}{@const playing =
        $playback.key === "radio-" + s.id && hasPlayIntent($playback)}
      <article class="station-card radio-card" class:playing>
        <div class="station-identity">
          <div class="station-symbol">
            <i class="ds-icon ds-icon-radio"></i>{#if media?.thumb}<img
                loading="lazy"
                alt=""
                class="station-artwork"
                src={media.thumb}
              />{/if}
          </div>
          <div class="station-label">
            <a href={stationPath(s)} class="station-title card-radio-name"
              >{s.name}</a
            >
            <p>
              {$catalog?.stationTags.get(s.id)?.join(" · ") ||
                "تلاوات القرآن الكريم"}
            </p>
          </div>
        </div>
        <div class="station-actions">
          <span class="station-status"
            >{$playback.key==="radio-"+s.id ? phaseLabel[$playback.phase] : "بث مباشر"}</span
          ><button
            class="ds-icon-button share-btn"
            aria-label={"مشاركة " + s.name}
            onclick={async () => (notice = await shareStation(s))}
            ><i class="fa-share-alt"></i></button
          ><button
            class="ds-icon-button card-like-btn"
            class:liked={$favorites.includes(s.id)}
            aria-pressed={$favorites.includes(s.id)}
            aria-label={"إعجاب بـ " + s.name}
            onclick={() => favorite(s.id)}><i class="fa-heart"></i></button
          ><button
            class="ds-icon-button ds-primary"
            disabled={!media?.url}
            aria-label={playing ? "إيقاف مؤقت" : "تشغيل " + s.name}
            onclick={() => tune($catalog!, s)}
            ><i class={playing ? "fa-pause" : "fa-play"}></i></button
          >
        </div>
      </article>
    {:else}<p class="empty-state">
        {$catalog
          ? "لم نستطع العثور على نتائج مطابقة لبحثك"
          : "بانتظار المكتبة المحلية"}
      </p>{/each}
  </div>
  <p role="status">{notice}</p>
</div>
