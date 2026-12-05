<script lang="ts">
  import ExpandedPlayer from "./ui/ExpandedPlayer.svelte";
  import { onMount } from "svelte";
  import { attach, playback, toggle, stop, volume, mute } from "./playback";
  let element: HTMLAudioElement;
  let expanded = $state(false);
  onMount(() => attach(element));
</script>

<audio bind:this={element} preload="none"></audio>
{#if !$playback.key || $playback.key === "tone"}
  <div class="player">
    <span>نغمة تجريبية</span><button
      aria-label={$playback.playing ? "إيقاف الصوت" : "تشغيل الصوت"}
      aria-pressed={$playback.playing}
      onclick={toggle}>{$playback.playing ? "إيقاف" : "تشغيل"}</button
    >
  </div>
{:else}
  <aside
    class="bottom-player ds-player visible"
    id="bottom-player"
    aria-label="مشغل الصوت"
  >
    <div class="ds-player-label">
      <p id="player-name">{$playback.title}</p>
      {#if $playback.key.startsWith("radio-")}<p class="ds-live">
          بث مباشر
        </p>{/if}
    </div>
    {#if $playback.key.startsWith("radio-")}<span class="ds-live ds-player-live"
        >LIVE</span
      >{/if}
    <details class="ds-volume">
      <summary class="ds-icon-button" aria-label="مستوى الصوت"
        ><i class="fa-volume-up"></i></summary
      >
      <div class="ds-volume-panel">
        <button class="ds-icon-button" aria-label="كتم الصوت" onclick={mute}
          ><i class="fa-volume-up"></i></button
        ><input
          type="range"
          aria-label="مستوى الصوت"
          value={$playback.volume}
          min="0"
          max="1"
          step=".01"
          oninput={(e) => volume(+e.currentTarget.value)}
        />
      </div>
    </details>
    <button
      class="ds-icon-button ds-primary"
      aria-label={$playback.playing ? "إيقاف الصوت" : "تشغيل الصوت"}
      onclick={toggle}
      ><i class={$playback.playing ? "fa-pause" : "fa-play"}></i></button
    >
    <details class="ds-player-options">
      <summary class="ds-icon-button" aria-label="خيارات المشغل"
        ><i class="ds-icon ds-icon-settings"></i></summary
      >
      <div class="ds-popover">
        <button
          class="ds-button ds-secondary"
          onclick={(e) => {
            e.currentTarget.closest("details")!.open = false;
            expanded = true;
          }}>توسيع المشغل</button
        ><button
          class="ds-button ds-secondary"
          onclick={() => {
            stop();
            expanded = false;
          }}>إغلاق المشغل</button
        >
      </div>
    </details>
  </aside>
  {#if expanded}<ExpandedPlayer close={() => (expanded = false)} />{/if}
{/if}
{#if $playback.error}<p role="alert">{$playback.error}</p>{/if}
