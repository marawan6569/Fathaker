<script lang="ts">
  import ExpandedPlayer from "./ui/ExpandedPlayer.svelte";
  import { onMount } from "svelte";
  import { catalog } from "./catalog";
  import {
    hasPlayIntent,
    attach,
    playback,
    toggle,
    testTone,
    phaseLabel,
    stop,
    volume,
    mute,
  } from "./playback";
  let element: HTMLAudioElement;
  let modalSeq = 0;
  let expanded = $state<{ id: number; close: () => void }>();
  function openExpanded() {
    const id = ++modalSeq;
    expanded = {
      id,
      close: () => {
        if (expanded?.id === id) expanded = undefined;
      },
    };
  }
  const isRadio = $derived($playback.key.startsWith("radio-"));
  const isVerse = $derived($playback.key.startsWith("verse-"));
  const station = $derived(
    isRadio
      ? $catalog?.data.stations.find((s) => "radio-" + s.id === $playback.key)
      : undefined,
  );
  const media = $derived(station && $catalog?.media.stations[station.id]);
  const artworkSrc = $derived(media?.thumb || media?.artwork || "");
  const isError = $derived(
    !!$playback.error ||
      $playback.phase === "failed" ||
      $playback.phase === "interrupted",
  );
  const statusText = $derived($playback.error || phaseLabel[$playback.phase]);
  const sourceKind = $derived(
    isRadio ? "بث مباشر" : isVerse ? "تلاوة مسجلة" : "",
  );
  let testing = $state(false);
  const hasVisiblePlayer = $derived(Boolean($playback.key && $playback.key !== "tone"));
  $effect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("has-player", hasVisiblePlayer);
    }
  });
  onMount(() => {
    testing = sessionStorage.getItem("fathaker-audio-test") === "1";
    const detach = attach(element);
    return () => {
      document.documentElement.classList.remove("has-player");
      detach();
    };
  });
</script>

<audio bind:this={element} preload="none"></audio>
{#if !$playback.key || $playback.key === "tone"}
  {#if testing}<div class="player">
    <span>نغمة تجريبية</span><button
      aria-label={hasPlayIntent($playback)
        ? "إيقاف الصوت"
        : ["failed", "interrupted"].includes($playback.phase)
          ? "إعادة المحاولة"
          : "تشغيل الصوت"}
      aria-pressed={hasPlayIntent($playback)}
      onclick={testTone}>{hasPlayIntent($playback) ? "إيقاف" : "تشغيل"}</button
    >
  </div>{/if}
{:else}
  <aside
    class="bottom-player ds-player visible"
    class:is-error={isError}
    id="bottom-player"
    data-phase={$playback.phase}
    data-mode={$playback.mode}
    data-key={$playback.key}
    aria-label="مشغل الصوت"
  >
    <button
      type="button"
      class="ds-player-main"
      aria-label={"توسيع المشغل: " + $playback.title}
      title={$playback.title}
      onclick={openExpanded}
    >
      <span class="ds-player-art" aria-hidden="true">
        {#if artworkSrc}
          <img src={artworkSrc} alt="" loading="eager" />
        {:else if isVerse}
          <i class="ds-icon ds-icon-book"></i>
        {:else}
          <svg
            class="ds-player-brand-mark"
            viewBox="350 54 554 554"
            width="28"
            height="28"
            aria-hidden="true"
          >
            <g fill="currentColor">
              <path
                d="M 555,155 C 589,170 611,205 611,240 C 611,275 594,300 568,322 L 493,385 C 474,401 462,418 464,442 C 465,412 490,397 525,367 L 573,408 C 598,430 611,455 611,483 L 611,573 L 429,417 C 406,397 395,378 395,355 C 395,331 406,311 428,291 L 521,210 C 543,190 554,173 555,155 Z"
              />
              <path
                d="M 699,155 C 665,170 643,205 643,240 C 643,275 660,300 686,322 L 761,385 C 780,401 792,418 790,442 C 789,412 764,397 729,367 L 681,408 C 656,430 643,455 643,483 L 643,573 L 825,417 C 848,397 859,378 859,355 C 859,331 848,311 826,291 L 733,210 C 711,190 700,173 699,155 Z"
              />
              <path
                fill="var(--color-accent)"
                d="M 618,96 Q 627,88 636,96 L 662,122 Q 670,131 662,140 L 636,166 Q 627,174 618,166 L 592,140 Q 584,131 592,122 Z"
              />
            </g>
          </svg>
        {/if}
      </span>
      <span class="ds-player-label">
        <span id="player-name">{$playback.title}</span>
        <span class="ds-player-meta">
          {#if isRadio && !isError}<span class="ds-live-dot" aria-hidden="true"></span>{/if}
          <span class="ds-live" class:is-error={isError} role="status">{statusText}</span>
          {#if sourceKind && !isError}<span class="ds-player-kind">· {sourceKind}</span>{/if}
        </span>
      </span>
      <span class="ds-player-expand-cue" aria-hidden="true"
        ><i class="fa-chevron-up"></i></span
      >
    </button>

    <div class="ds-player-controls">
      {#if isRadio && !isError}<span class="ds-player-badge ds-player-live"
          >مباشر</span
        >{:else if isVerse && !isError}<span class="ds-player-badge"
          >تلاوة</span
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
        type="button"
        class="ds-icon-button ds-player-expand-btn"
        aria-label="توسيع المشغل"
        title="توسيع المشغل"
        onclick={openExpanded}
        ><i class="fa-chevron-up" aria-hidden="true"></i></button
      >
      <button
        type="button"
        class="ds-icon-button ds-primary ds-player-play"
        aria-label={hasPlayIntent($playback)
          ? "إيقاف الصوت"
          : ["failed", "interrupted"].includes($playback.phase)
            ? "إعادة المحاولة"
            : "تشغيل الصوت"}
        onclick={toggle}
        ><i class={hasPlayIntent($playback) ? "fa-pause" : "fa-play"}></i></button
      >
      <button
        type="button"
        class="ds-icon-button ds-player-close"
        aria-label="إغلاق المشغل"
        title="إغلاق المشغل"
        onclick={() => {
          stop();
          expanded = undefined;
        }}
        ><i class="fa-times" aria-hidden="true"></i></button
      >
    </div>
  </aside>
  {#if expanded}{#key expanded.id}<ExpandedPlayer close={expanded.close} />{/key}{/if}
{/if}
