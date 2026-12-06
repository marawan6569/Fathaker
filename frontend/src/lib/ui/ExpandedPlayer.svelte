<script lang="ts">
  import { onMount } from "svelte";
  import { catalog } from "../catalog";
  import { hasPlayIntent, playback, toggle, volume, mute } from "../playback";
  import { favorites, favorite, shareStation } from "../stations";
  let { close }: { close: () => void } = $props();
  let dialog: HTMLDialogElement,
    notice = $state("");
  const station = $derived(
    $catalog?.data.stations.find((s) => "radio-" + s.id === $playback.key),
  );
  const media = $derived(station && $catalog?.media.stations[station.id]);
  onMount(() => dialog.showModal());
</script>

<dialog
  class="fullscreen-modal active expanded-player"
  bind:this={dialog}
  aria-label="مشغل الصوت"
  onclose={close}
>
  <div class="fullscreen-content">
    <button
      class="fullscreen-close"
      aria-label="إغلاق"
      onclick={() => dialog.close()}><i class="fa-times"></i></button
    >
    {#if station}<img
        class="fullscreen-art"
        alt={station.name}
        src={media?.thumb || "/brand/radio-placeholder.png"}
      />{/if}
    <h2 class="fullscreen-name">{$playback.title}</h2>
    {#if media?.description}<p class="fullscreen-desc">
        {media.description}
      </p>{/if}
    <div class="fullscreen-controls">
      <button
        class="fullscreen-play-btn"
        aria-label="تشغيل/إيقاف"
        onclick={toggle}
        ><i class={hasPlayIntent($playback) ? "fa-pause" : "fa-play"}></i></button
      >
    </div>
    <div class="fullscreen-volume">
      <button class="fullscreen-vol-btn" aria-label="كتم الصوت" onclick={mute}
        ><i class="fa-volume-up"></i></button
      ><input
        class="fullscreen-vol-slider"
        aria-label="مستوى الصوت"
        type="range"
        min="0"
        max="1"
        step=".01"
        value={$playback.volume}
        oninput={(e) => volume(+e.currentTarget.value)}
      />
    </div>
    {#if station}<div class="fullscreen-actions">
        <button
          class="fullscreen-like-btn"
          aria-pressed={$favorites.includes(station.id)}
          onclick={() => favorite(station!.id)}
          ><i class="fa-heart"></i> إعجاب</button
        ><button
          class="fullscreen-share-btn"
          onclick={async () => (notice = await shareStation(station!))}
          ><i class="fa-share-alt"></i> مشاركة</button
        >
      </div>{/if}
    <p role="status">{notice || $playback.error}</p>
  </div>
</dialog>
