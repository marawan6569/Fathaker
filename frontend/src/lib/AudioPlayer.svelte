<script lang="ts">
  import ExpandedPlayer from "./ui/ExpandedPlayer.svelte";
  import { onMount } from "svelte";
  import { hasPlayIntent, attach, playback, toggle, testTone, phaseLabel, stop, volume, mute } from "./playback";
  let element: HTMLAudioElement;
  let modalSeq = 0;
  let expanded = $state<{ id: number; close: () => void }>();
  function openExpanded() {
    const id = ++modalSeq;
    expanded = { id, close: () => { if (expanded?.id === id) expanded = undefined; } };
  }
  let testing = $state(false);
  onMount(() => {
    testing = sessionStorage.getItem("fathaker-audio-test") === "1";
    return attach(element);
  });
</script>

<audio bind:this={element} preload="none"></audio>
{#if !$playback.key || $playback.key === "tone"}
  {#if testing}<div class="player">
    <span>نغمة تجريبية</span><button
      aria-label={hasPlayIntent($playback) ? "إيقاف الصوت" : ["failed","interrupted"].includes($playback.phase) ? "إعادة المحاولة" : "تشغيل الصوت"}
      aria-pressed={hasPlayIntent($playback)}
      onclick={testTone}>{hasPlayIntent($playback) ? "إيقاف" : "تشغيل"}</button
    >
  </div>{/if}
{:else}
  <aside
    class="bottom-player ds-player visible"
    id="bottom-player" data-phase={$playback.phase} data-mode={$playback.mode} data-key={$playback.key}
    aria-label="مشغل الصوت"
  >
    <div class="ds-player-label">
      <p id="player-name">{$playback.title}</p>
      <p class="ds-live" role="status">{$playback.error || phaseLabel[$playback.phase]}</p>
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
      aria-label={hasPlayIntent($playback) ? "إيقاف الصوت" : ["failed","interrupted"].includes($playback.phase) ? "إعادة المحاولة" : "تشغيل الصوت"}
      onclick={toggle}
      ><i class={hasPlayIntent($playback) ? "fa-pause" : "fa-play"}></i></button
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
            openExpanded();
          }}>توسيع المشغل</button
        ><button
          class="ds-button ds-secondary"
          onclick={() => {
            stop();
            expanded = undefined;
          }}>إغلاق المشغل</button
        >
      </div>
    </details>
  </aside>
  {#if expanded}{#key expanded.id}<ExpandedPlayer close={expanded.close} />{/key}{/if}
{/if}
