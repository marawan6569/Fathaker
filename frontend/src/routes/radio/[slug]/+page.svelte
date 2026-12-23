<script lang="ts">
  import { afterNavigate } from "$app/navigation";
  import { permit, track, type Permit } from "../../../lib/analytics";
  import { catalog, catalogLoaded, type Station } from "../../../lib/catalog";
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
  // Which station this visit is about. Decided once, as soon as the local catalog is known, and kept until
  // the visitor leaves: if a refresh gives the address to another station, a like or a view must not follow.
  let visit = $state<{ slug: string; id: number; permit: Permit | null }>({ slug: "", id: 0, permit: null });
  let station = $derived(
    visit.slug === data.slug ? $catalog?.data.stations.find((s) => s.id === visit.id) : undefined,
  );
  let name = $derived(station?.name ?? data.name);
  // Entering the page is one view, also by reload or Back. Nothing that happens while it stays open is.
  afterNavigate(async ({ from, to }) => {
    if (from?.route.id === to?.route.id && from?.params?.slug === to?.params?.slug) return;
    visit = { slug: to?.params?.slug ?? "", id: 0, permit: permit() };
    const [entered, builtId] = [visit, data.id];
    // Counts even if the visitor has left before the catalog was read.
    bind(entered, builtId, (await catalogLoaded()).data.stations);
  });
  function bind(entered: typeof visit, builtId: number, stations: Station[]) {
    // By address first. The ID of the generated page finds a station that was renamed since.
    const found = stations.find((s) => s.slug === entered.slug) ?? stations.find((s) => s.id === builtId);
    if (entered.id || !found) return;
    entered.id = found.id;
    void recordV2StationView(found.id);
    track("radio_open", { station_id: found.id }, { permit: entered.permit, route: "/radio/station/" });
  }
  // A station that was unknown at first, as soon as a refresh brings it.
  $effect(() => {
    if ($catalog && visit.slug === data.slug) bind(visit, data.id, $catalog.data.stations);
  });
  // Unknown here, but it may have been added since the last refresh.
  let looking = $state(false);
  let lookedFor = "";
  $effect(() => {
    if (!$catalog || visit.id || visit.slug !== data.slug || lookedFor === data.slug) return;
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
