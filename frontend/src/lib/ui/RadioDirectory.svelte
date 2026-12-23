<script lang="ts">
  import { onMount } from "svelte";
  import { catalog } from "../catalog";
  import { android } from "../platform";
  import {
    favorite,
    favorites,
    loadFavorites,
    shareStation,
    stationPath,
    tune,
  } from "../stations";
  import { connected, hasPlayIntent, playback, phaseLabel } from "../playback";
  import Intro from "./Intro.svelte";
  import CategorySheet from "./CategorySheet.svelte";
  let query = $state(""),
    view = $state("all"),
    tag = $state(""),
    category = $state(0),
    sort = $state("default"),
    notice = $state("");
  let compactSheet = $state(false);
  let sheetSeq = 0;
  let sheet = $state<{ id: number; close: () => void }>();

  function openSheet() {
    const id = ++sheetSeq;
    sheet = {
      id,
      close: () => {
        if (sheet?.id === id) sheet = undefined;
      },
    };
  }
  function selectCategory(id: number) {
    category = category === id ? 0 : id;
    tag = "";
    view = "all";
  }
  function selectTag(name: string) {
    category = 0;
    tag = tag === name ? "" : name;
    view = "all";
  }
  function clearCategoryFilter() {
    category = 0;
    tag = "";
    view = "all";
  }

  const activeCategoryLabel = $derived(
    tag ||
      $catalog?.data.categories.find((c) => c.id === category)?.name ||
      "التصنيفات",
  );

  let stations = $derived(
    ($catalog?.data.stations ?? [])
      .filter((s) => {
        const tags = $catalog?.stationTags.get(s.id) ?? [];
        return (
          (view !== "favorites" || $favorites.includes(s.id)) &&
          (!category ||
            $catalog?.stationCategories.get(s.id)?.includes(category)) &&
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
  onMount(() => {
    const mq = matchMedia("(max-width: 767.98px), (max-height: 480px)");
    const isNative = !!android();
    const update = () => {
      compactSheet = isNative || mq.matches;
      if (!compactSheet) sheet = undefined;
    };
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  });
</script>

<div class="container brand-page radio-page">
  <Intro
    eyebrow="القرآن معك، أينما كنت"
    title="إذاعات القرآن الكريم"
    description="استمع إلى تلاوات عطرة، على مدار الساعة."
  />
  {#if !$connected}<p role="status">
      تتوفر بيانات الإذاعات دون اتصال. يتطلب البث المباشر اتصالاً بالإنترنت.
    </p>{/if}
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
      type="button"
      class="ds-chip"
      class:active={view === "all" && !tag && !category}
      aria-pressed={view === "all" && !tag && !category}
      onclick={clearCategoryFilter}><span class="ds-chip-label">الكل</span></button
    >
    {#if compactSheet}
      <button
        type="button"
        class="ds-chip ds-category-trigger"
        class:active={!!category || !!tag}
        aria-haspopup="dialog"
        aria-expanded={!!sheet}
        aria-label={"التصنيفات والوسوم: " + activeCategoryLabel}
        onclick={openSheet}
        ><span class="ds-chip-label">{activeCategoryLabel}</span><i
          class="fa-chevron-down"
          aria-hidden="true"
        ></i></button
      >
    {:else}
      <details class="ds-category">
        <summary
          class="ds-chip"
          class:active={!!category || !!tag}
          aria-label={"التصنيفات والوسوم: " + activeCategoryLabel}
          ><span class="ds-chip-label">{activeCategoryLabel}</span><i
            class="fa-chevron-down"
            aria-hidden="true"
          ></i></summary
        >
        <div class="ds-popover ds-category-popover">
          <div class="ds-filter-section">
            <div class="ds-filter-heading-row">
              <h3 class="ds-filter-heading">التصنيفات</h3>
              {#if category || tag}
                <button
                  type="button"
                  class="ds-quiet ds-filter-clear"
                  onclick={(e) => {
                    clearCategoryFilter();
                    e.currentTarget.closest("details")!.open = false;
                  }}>عرض الكل</button
                >
              {/if}
            </div>
            <div class="ds-tag-options">
              {#each $catalog?.data.categories ?? [] as c (c.id)}
                <button
                  type="button"
                  class="ds-chip"
                  class:active={category === c.id}
                  aria-pressed={category === c.id}
                  onclick={(e) => {
                    selectCategory(c.id);
                    e.currentTarget.closest("details")!.open = false;
                  }}>{c.name}</button
                >
              {/each}
            </div>
          </div>
          <div class="ds-filter-section">
            <h3 class="ds-filter-heading">الوسوم</h3>
            <div class="ds-tag-options">
              {#each $catalog?.data.tags ?? [] as t (t.id)}<button
                  type="button"
                  class="ds-chip"
                  class:active={t.name === tag}
                  aria-pressed={t.name === tag}
                  onclick={(e) => {
                    selectTag(t.name);
                    e.currentTarget.closest("details")!.open = false;
                  }}>{t.name}</button
                >{/each}
            </div>
          </div>
        </div>
      </details>
    {/if}
    <button
      type="button"
      class="ds-chip"
      class:active={view === "favorites"}
      aria-pressed={view === "favorites"}
      onclick={() => {
        view = "favorites";
        category = 0;
        tag = "";
      }}><span class="ds-chip-label">المفضلة</span></button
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
                onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
                onload={(e) => ((e.currentTarget as HTMLImageElement).hidden = false)}
              />{/if}
          </div>
          <div class="station-label">
            <a
              href={stationPath(s)}
              class="station-title card-radio-name"
              title={s.name}>{s.name}</a
            >
            <p>
              {$catalog?.stationTags.get(s.id)?.join(" · ") ||
                "تلاوات القرآن الكريم"}
            </p>
          </div>
        </div>
        <div class="station-actions">
          <span class="station-status"
            >{$playback.key === "radio-" + s.id
              ? phaseLabel[$playback.phase]
              : "بث مباشر"}</span
          ><button
            type="button"
            class="ds-icon-button share-btn"
            aria-label={"مشاركة " + s.name}
            onclick={async () => (notice = await shareStation(s))}
            ><i class="fa-share-alt"></i></button
          ><button
            type="button"
            class="ds-icon-button card-like-btn"
            class:liked={$favorites.includes(s.id)}
            aria-pressed={$favorites.includes(s.id)}
            aria-label={"إعجاب بـ " + s.name}
            onclick={() => favorite(s)}><i class="fa-heart"></i></button
          ><button
            type="button"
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
{#if sheet && $catalog}{#key sheet.id}<CategorySheet
      book={$catalog}
      {category}
      {tag}
      onSelectCategory={selectCategory}
      onSelectTag={selectTag}
      onClear={clearCategoryFilter}
      close={sheet.close}
    />{/key}{/if}
