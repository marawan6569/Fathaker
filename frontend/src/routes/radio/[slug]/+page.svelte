<script lang="ts">
  import { afterNavigate } from "$app/navigation";
  import { catalog } from "../../../lib/catalog";
  import { recordV2StationView, syncV2Radio } from "../../../lib/v2/runtime";
  import {
    favorite,
    favorites,
    loadFavorites,
    shareStation,
    tune,
  } from "../../../lib/stations";
  import { connected, hasPlayIntent, playback, volume, mute } from "../../../lib/playback";
  let { data }: { data: { id: number; name: string; slug: string } } = $props();
  // By ID as well, because a station can be renamed after its page was built.
  let station = $derived(
    $catalog?.data.stations.find((s) => s.slug === data.slug) ??
      $catalog?.data.stations.find((s) => s.id === data.id),
  );
  let name = $derived(station?.name ?? data.name);
  // Entering the page is one view, also by reload or Back. Nothing that happens while it stays open is.
  let opened = $state("");
  afterNavigate(({ from, to }) => {
    const samePage = from?.route.id === to?.route.id && from?.params?.slug === to?.params?.slug;
    if (!samePage) opened = to?.params?.slug ?? "";
  });
  $effect(() => {
    const id = station?.id ?? ($catalog ? 0 : data.id);
    if (!id || opened !== data.slug) return;
    opened = "";
    void recordV2StationView(id);
  });
  // Unknown here, but it may have been added since the last refresh.
  let looking = $state(false);
  let lookedFor = "";
  $effect(() => {
    if (!$catalog || station || lookedFor === data.slug) return;
    lookedFor = data.slug;
    looking = true;
    void syncV2Radio("lookup").finally(() => (looking = false));
  });
  let media = $derived(station && $catalog?.media.stations[station.id]);
  let art = $derived(($connected && media?.artwork) || media?.thumb || "/brand/radio-placeholder.png");
  let playing = $derived(
    $playback.key === "radio-" + station?.id && hasPlayIntent($playback),
  );
  let notice = $state("");
  $effect(() => {
    if ($catalog) void loadFavorites($catalog.data.stations);
  });
</script>

<svelte:head><title>فذكر | {name || "الإذاعات"}</title></svelte:head>
<div class="detail-hero">
  <div class="hero-bg" style:background-image={'url("' + art + '")'}></div>
  <div class="hero-overlay"></div>
  <div class="hero-content">
    <a class="back-link" href="/radio/">العودة للإذاعات</a>
    <div class="detail-art-wrapper">
      <img
        class="detail-art"
        src={art}
        alt={name}
        onerror={(e) => {
          const img = e.currentTarget as HTMLImageElement;
          const placeholder = "/brand/radio-placeholder.png";
          const failed = img.getAttribute("src");
          if (failed !== placeholder) img.src = (failed !== media?.thumb && media?.thumb) || placeholder;
        }}
      />
    </div>
    <div class="detail-visualizer" class:paused={!playing}>
      {#each Array(20) as _}<div class="vis-bar"></div>{/each}
    </div>
    <h1 class="detail-title">{name}</h1>
    {#if station}<div class="detail-tags">
        {#each $catalog?.stationTags.get(station.id) ?? [] as t}<span
            class="detail-tag">{t}</span
          >{/each}
      </div>
      {#if media?.description}<p class="detail-description">
          {media.description}
        </p>{/if}
      <div class="detail-stats">
        <span class="stat-item">المشاهدات المسجلة · {station.views_count}</span
        ><span class="stat-item" aria-label="إعجابات"
          >الإعجابات المسجلة · {station.likes_count}</span
        >
      </div>
      {#if !media?.url}<p>لا يوجد مصدر بث متاح لهذه الإذاعة</p>
      {:else if !$connected}<p>يتطلب البث المباشر اتصالاً بالإنترنت</p>{/if}
      <div class="detail-controls">
        <button
          class="detail-play-btn"
          disabled={!media?.url}
          aria-label="تشغيل/إيقاف"
          onclick={() => tune($catalog!, station!)}
          ><i class={playing ? "fa-pause" : "fa-play"}></i></button
        >
      </div>
      <div class="detail-volume">
        <button class="detail-vol-btn" aria-label="كتم الصوت" onclick={mute}
          ><i class="fa-volume-up"></i></button
        ><input
          class="detail-vol-slider"
          type="range"
          min="0"
          max="1"
          step=".01"
          aria-label="مستوى الصوت"
          value={$playback.volume}
          oninput={(e) => volume(+e.currentTarget.value)}
        />
      </div>
      <div class="detail-actions">
        <button
          class="detail-like-btn"
          class:liked={$favorites.includes(station.id)}
          aria-pressed={$favorites.includes(station.id)}
          onclick={() => favorite(station!)}
          ><i class="fa-heart"></i> إعجاب</button
        ><button
          class="detail-share-btn"
          onclick={async () => (notice = await shareStation(station!))}
          ><i class="fa-share-alt"></i> مشاركة</button
        >
      </div>
      <p role="status">{notice}</p>
    {:else if $catalog}<p role="status">
        {looking ? "جارٍ البحث عن الإذاعة" : "هذه الإذاعة غير متاحة الآن"}
      </p>{/if}
  </div>
</div>
