<script lang="ts">
  import { onMount } from "svelte";
  import { AudioController } from "./audio";
  let element: HTMLAudioElement;
  let controller: AudioController;
  let playing = false;
  let failed = false;
  onMount(() => {
    controller = new AudioController(element, (value) => (playing = value));
    return () => controller.dispose();
  });
</script>

<div class="player">
  <audio bind:this={element} src="/tone.wav" loop preload="none"></audio>
  <span>نغمة تجريبية</span>
  <button
    aria-label={playing ? "إيقاف الصوت" : "تشغيل الصوت"}
    aria-pressed={playing}
    onclick={async () => {
      try {
        await controller.toggle();
        failed = false;
      } catch {
        failed = true;
      }
    }}>{playing ? "إيقاف" : "تشغيل"}</button
  >
  {#if failed}<span role="alert">تعذر تشغيل الصوت</span>{/if}
</div>
