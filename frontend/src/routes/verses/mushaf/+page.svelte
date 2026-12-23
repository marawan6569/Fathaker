<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
  import { onMount, untrack } from "svelte";
  import { get } from "svelte/store";
  import { track } from "../../../lib/analytics";
  import { observeReading } from "../../../lib/analytics/observe";
  import { catalog, type Verse } from "../../../lib/catalog";
  import { read, preference } from "../../../lib/db";
  import { digits, listen, segments } from "../../../lib/reader";
  import { playback, toggle, stop } from "../../../lib/playback";
  import Intro from "../../../lib/ui/Intro.svelte";
  import Similar from "../../../lib/ui/Similar.svelte";
  import MutashabihatModal from "../../../lib/ui/MutashabihatModal.svelte";
  import "../../../lib/mushaf/mushaf.css";
  import MushafReader from "../../../lib/mushaf/components/MushafReader.svelte";
  import type {
    CanonicalReadingPosition,
    ReaderAyahMeta,
    ReadingMode,
  } from "../../../lib/mushaf/types";
  import {
    IS_V2_PRODUCT,
    playCanonicalAyah,
    playCanonicalSurah,
    saveV2Bookmark,
    setV2ReaderPreference,
    setV2Theme,
    toggleFavoriteAyah,
    updateV2ReadingPosition,
    v2InstallState,
    v2Navigation,
    v2Personal,
    v2Provider,
  } from "../../../lib/v2/runtime";

  let v2Reader = $state<ReturnType<typeof MushafReader> | null>(null);
  let v2CurrentPos = $state<CanonicalReadingPosition | null>(null);
  // How the Mushaf is used: that it was opened, the surah chosen, its mode, and for how long. Never which page.
  let readingMode: ReadingMode = "printed";
  let reading: ReturnType<typeof observeReading> | undefined;
  let v2Open = $derived(IS_V2_PRODUCT && !!$v2Provider);
  $effect(() => {
    if (!v2Open) return;
    readingMode = untrack(() => v2CurrentPos?.mode ?? $v2Personal.readingPosition?.mode ?? "printed");
    track("mushaf_open", { reading_mode: readingMode });
    const observed = (reading = observeReading(() => readingMode));
    return () => observed.stop();
  });

  let v2StatusMsg = $state("");
  let v2StatusTimer: ReturnType<typeof setTimeout> | undefined;
  let v2MutModal = $state<{
    id: number;
    verseKey: string;
    surahName: string;
    numberInSurah: number;
    page: number;
    initialPhraseId: number | null;
    close: () => void;
  }>();

  function setV2Status(msg: string) {
    v2StatusMsg = msg;
    clearTimeout(v2StatusTimer);
    v2StatusTimer = setTimeout(() => {
      v2StatusMsg = "";
    }, 3600);
  }

  function handleV2OpenMutashabihat(
    ayah: ReaderAyahMeta,
    pageNum: number,
    initialPhraseId: number | null = null,
  ) {
    track("mutashabihat_open", { open_source: "mushaf", surah_id: ayah.surahNumber });
    const id = ++modalSeq;
    v2MutModal = {
      id,
      verseKey: ayah.verseKey,
      surahName: ayah.surahName,
      numberInSurah: ayah.numberInSurah,
      page: pageNum,
      initialPhraseId,
      close: () => {
        if (v2MutModal?.id === id) v2MutModal = undefined;
      },
    };
  }

  function handleV2ThemeToggle(nextDark: boolean) {
    const val = nextDark ? "dark" : "light";
    try {
      localStorage.setItem("fathaker-theme", val);
      window.dispatchEvent(new StorageEvent("storage", { key: "fathaker-theme", newValue: val }));
    } catch {
      /* fallback */
    }
    void setV2Theme(val).catch(() => {});
  }

  async function handleV2PlayAyah(ayah: ReaderAyahMeta) {
    const key = `verse-v2-${ayah.verseKey}`;
    if ($playback.key === key) {
      void toggle();
      return;
    }
    // Queue this ayah followed by the remaining ayahs on the current page
    const pageNum = v2CurrentPos?.page ?? $v2Navigation?.ayahToPage[ayah.verseKey] ?? 1;
    const pageData = await $v2Provider?.getPage(pageNum).catch(() => null);
    const remaining = pageData
      ? pageData.ayahs.filter((a) => a.numberInCorpus >= ayah.numberInCorpus)
      : [ayah];
    playCanonicalAyah(ayah, remaining.length > 0 ? remaining : [ayah]);
    setV2Status(`تشغيل سورة ${ayah.surahName} · الآية ${digits(ayah.numberInSurah)}`);
  }

  async function handleV2SaveBookmark(pos: CanonicalReadingPosition) {
    const surahNum = pos.verseKey
      ? Number(pos.verseKey.split(":")[0])
      : $v2Navigation?.pages[pos.page - 1]?.surahs[0];
    const surahName = surahNum
      ? $v2Navigation?.surahs.find((s) => s.number === surahNum)?.nameArabic
      : undefined;
    await saveV2Bookmark(pos, surahName);
    const ayahNum = pos.verseKey && pos.verseKey.includes(":")
      ? Number(pos.verseKey.split(":")[1])
      : 0;
    setV2Status(
      ayahNum > 0 && surahName
        ? `تم حفظ الموضع · سورة ${surahName} · الآية ${digits(ayahNum)}`
        : `تم حفظ الصفحة ${digits(pos.page)}`,
    );
  }

  async function handleV2ToggleFavorite(ayah: ReaderAyahMeta) {
    const added = await toggleFavoriteAyah(ayah.verseKey);
    setV2Status(
      added
        ? `تمت إضافة سورة ${ayah.surahName} · الآية ${digits(ayah.numberInSurah)} إلى المفضلة`
        : `تمت إزالة الآية من المفضلة`,
    );
  }

  function handleV2PositionChange(pos: CanonicalReadingPosition) {
    // Store continuous reading position by page & mode only (never transient selected verse)
    // so returning from Radio / Home / Back resumes the exact page without reopening stale Ayah actions.
    const cleanPos: CanonicalReadingPosition = {
      page: pos.page,
      verseKey: null,
      mode: pos.mode,
    };
    if (v2CurrentPos && pos.page !== v2CurrentPos.page) reading?.turned();
    if (v2CurrentPos && pos.mode !== v2CurrentPos.mode) {
      readingMode = pos.mode;
      track("mushaf_mode", { reading_mode: pos.mode });
    }
    v2CurrentPos = cleanPos;
    void updateV2ReadingPosition(cleanPos);
  }

  beforeNavigate((nav) => {
    if (!IS_V2_PRODUCT) return;
    const toPath = nav.to?.url.pathname ?? "";
    if (!toPath.includes("/verses/mushaf/")) {
      v2Reader?.clearTransientState();
      v2MutModal = undefined;
    }
  });

  function handleV2RestoreBookmark(bm: { page: number; verseKey: string }) {
    const vk = bm.verseKey.includes(":") && !bm.verseKey.startsWith("page:")
      ? bm.verseKey
      : null;
    if (v2Reader) {
      v2Reader.goToPage(bm.page, vk);
    } else {
      void goto("#page=" + bm.page + (vk ? "&ayah=" + vk : ""), { replaceState: true, reset: false });
    }
  }

  let v2PlayingVerseKey = $derived(
    $playback.key.startsWith("verse-v2-") ? $playback.key.slice(9) : null,
  );

  // Auto-follow active ayah recitation ONLY when an ayah track is actively playing and advances
  // (never triggered by radio playback, paused/stale tracks on mount, or route transitions).
  let lastV2Track = get(playback).key;
  $effect(() => {
    if (!IS_V2_PRODUCT) return;
    const key = $playback.key;
    if (!key.startsWith("verse-v2-")) {
      lastV2Track = key;
      return;
    }
    if (!$playback.playing) return;
    if (key === lastV2Track) return;
    lastV2Track = key;
    if (!$v2Navigation) return;
    const vk = key.slice(9);
    const targetPage = $v2Navigation.ayahToPage[vk];
    if (targetPage && v2CurrentPos && targetPage !== v2CurrentPos.page) {
      v2Reader?.goToPage(targetPage, null);
    }
  });

  function v2AudioKey(e: KeyboardEvent) {
    if (!IS_V2_PRODUCT) return;
    if (
      v2MutModal ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      (e.target instanceof Element &&
        e.target.closest("input,select,textarea,summary,button,dialog"))
    )
      return;
    if ($playback.key.startsWith("verse-v2-") && e.key === " ") {
      e.preventDefault();
      void toggle();
      return;
    }
    if ($playback.key.startsWith("verse-v2-") && e.key === "Escape") {
      stop();
    }
  }
  let fragment = $state("");
  function syncFragment() { fragment = location.hash; }
  afterNavigate(syncFragment);
  let max = $derived($catalog?.data.verses[$catalog.data.verses.length - 1]?.page ?? 604);
  let number = $derived(
    Math.max(
      1,
      Math.min(
        max,
        Number(fragment.match(/^#(?:page[-=]?)?(\d+)(?:&ayah=S\d+V\d+)?$/)?.[1] ?? 1),
      ),
    ),
  );
  let rows = $derived(
    $catalog?.data.verses.filter((v) => v.page === number) ?? [],
  );
  let first = $derived(rows[0]);
  let show = $state(false),
    saved = $state<number>(),
    message = $state("");
  let fontSize=$state(100);
  const target=$derived(fragment.match(/&ayah=(S\d+V\d+)$/)?.[1]);
  $effect(()=>{ if (target && rows.some(v=>v.verse_pk===target)) {
    const el=document.getElementById(target);
    el?.scrollIntoView({block:"center"});el?.focus({preventScroll:true});
  }});
  let modalSeq = 0;
  let phrase = $state<{ id: number; phrase: number; close: () => void }>();
  let related = $state<{ id: number; verse: Verse; close: () => void }>();
  function openPhrase(value: number) {
    const id = ++modalSeq;
    phrase = { id, phrase: value, close: () => { if (phrase?.id === id) phrase = undefined; } };
  }
  function openRelated(verse: Verse) {
    const id = ++modalSeq;
    related = { id, verse, close: () => { if (related?.id === id) related = undefined; } };
  }
  let touchX = 0,
    touchY = 0;
  onMount(() => {
    if (IS_V2_PRODUCT) return;
    void read<number>("personal","reader-scale").then(n=>{if([85,100,115,130,150].includes(n??0))fontSize=n!;});
    void read<number>("personal", "reading-page")
      .then((v) => {
        const legacy = Number(localStorage.getItem("fathaker-reading-page"));
        saved =
          v ??
          (Number.isInteger(legacy) && legacy >= 1 && legacy <= 604
            ? legacy
            : undefined);
      })
      .catch(() => {});
    void read<boolean>("personal", "show-phrases").then((v) => (show = !!v));
  });
  function move(n: number) {
    if (Number.isInteger(n) && n >= 1 && n <= max)
      void goto("#page=" + n, { reset: false });
  }
  let lastTrack = "";
  $effect(() => {
    const key = $playback.key;
    if (key === lastTrack) return;
    lastTrack = key;
    if (!key.startsWith("verse-")) return;
    const v = $catalog?.verses.get(Number(key.slice(6)));
    if (v && v.page !== number) move(v.page);
  });
  function activateVerse(v: Verse, id?: number) {
    if (id !== undefined) {
      openPhrase(id);
      return;
    }
    if (!$catalog) return;
    if ($playback.key === "verse-" + v.id) {
      void toggle();
      return;
    }
    listen(
      $catalog,
      $catalog.data.verses.filter(
        (row) => row.number_in_quran >= v.number_in_quran,
      ),
    );
  }
  function key(e: KeyboardEvent) {
    if (IS_V2_PRODUCT) return;
    if (
      related || phrase !== undefined ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      (e.target instanceof Element &&
        e.target.closest("input,select,summary,button,dialog"))
    )
      return;
    if ($playback.key.startsWith("verse-") && e.key === "Escape") {
      stop();
      return;
    }
    if ($playback.key.startsWith("verse-") && e.key === " ") {
      e.preventDefault();
      void toggle();
      return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      move(number + (e.key === "ArrowLeft" ? 1 : -1));
    }
  }
</script>

<svelte:head><title>فذكر | المصحف الشريف</title></svelte:head>
<svelte:window onkeydown={(e) => { key(e); v2AudioKey(e); }} onhashchange={syncFragment} onpopstate={syncFragment} />
{#if IS_V2_PRODUCT}
  <div class="mushaf-product-wrapper" data-mushaf-schema="v2">
    <div class="container mushaf-intro-wrap">
      <Intro
        eyebrow="وردك اليومي، في مساحة هادئة"
        title="المصحف الشريف"
        description="اقرأ بتأنٍّ، وتنقل بين السور والآيات."
      />
    </div>
    <div class="container mushaf-product-page">
      {#if $v2Provider}
        <MushafReader
          bind:this={v2Reader}
          provider={$v2Provider}
          variant="product"
          initialPage={$v2Personal.readingPosition?.page ?? 1}
          initialMode={$v2Personal.readingPosition?.mode ?? "printed"}
          initialVerseKey={null}
          initialShowMutashabihat={$v2Personal.showMutashabihat}
          initialFontScale={$v2Personal.fontScale}
          manageDocumentTheme={false}
          syncUrlHash={true}
          favoriteAyahs={$v2Personal.favoriteAyahs}
          playingVerseKey={v2PlayingVerseKey}
          isAudioPlaying={$playback.playing}
          onThemeToggle={handleV2ThemeToggle}
          onSurahChosen={(surah_id) => track("surah_open", { surah_id })}
          onImmersiveChange={(entered) => track("mushaf_immersive", { immersive: entered ? "entered" : "exited" })}
          onShowMutashabihatChange={(show) => void setV2ReaderPreference("showMutashabihat", show)}
          onFontScaleChange={(sc) => void setV2ReaderPreference("fontScale", sc)}
          onOpenMutashabihat={(ayah, p, pid) => handleV2OpenMutashabihat(ayah, p, pid ?? null)}
          adapters={{
            onPositionChange: handleV2PositionChange,
            onPlayAyah: (ayah) => void handleV2PlayAyah(ayah),
            onSaveBookmark: (pos) => void handleV2SaveBookmark(pos),
            onToggleFavorite: (ayah) => void handleV2ToggleFavorite(ayah),
          }}
        >
          {#snippet productActions({ currentPage: p, currentSurahNumber: sNum, mode: activeMode, selectedAyah })}
            <div class="ds-reader-actions mushaf-v2-actions-bar">
              <button
                type="button"
                class="ds-button ds-primary"
                onclick={() => void playCanonicalSurah(sNum)}
              >
                استماع للسورة
              </button>
              <button
                type="button"
                class="ds-button ds-secondary"
                onclick={() =>
                  void handleV2SaveBookmark({
                    page: p,
                    verseKey: selectedAyah?.verseKey ?? null,
                    mode: activeMode,
                  })}
              >
                حفظ الموضع
              </button>
              {#if $v2Personal.bookmarks.length > 0}
                {@const latestBm = $v2Personal.bookmarks[0]}
                <button
                  type="button"
                  id="restore-reading"
                  class="ds-button ds-secondary"
                  onclick={() => handleV2RestoreBookmark(latestBm)}
                >
                  العودة للموضع المحفوظ · صفحة {digits(latestBm.page)}
                </button>
              {/if}
            </div>
          {/snippet}
        </MushafReader>
        {#if v2StatusMsg}
          <p role="status" class="ds-reading-message" data-testid="mushaf-v2-status">{v2StatusMsg}</p>
        {/if}
      {:else}
        <div class="mushaf-v2-loading-frame" role="status" aria-live="polite" data-testid="mushaf-v2-loading">
          <p class="mushaf-v2-loading-label">جارٍ تجهيز المصحف الشريف دون اتصال…</p>
          <p>{$v2InstallState.messageArabic}</p>
          {#if $v2InstallState.progressPercent !== null}
            <progress max="100" value={$v2InstallState.progressPercent} aria-label="تقدم تثبيت المصحف"></progress>
          {/if}
        </div>
      {/if}
    </div>
  </div>
  {#if v2MutModal}{#key v2MutModal.id}<MutashabihatModal
      verseKey={v2MutModal.verseKey}
      surahName={v2MutModal.surahName}
      numberInSurah={v2MutModal.numberInSurah}
      page={v2MutModal.page}
      initialPhraseId={v2MutModal.initialPhraseId}
      onNavigate={(p, vk) => v2Reader?.goToPage(p, vk)}
      close={v2MutModal.close}
    />{/key}{/if}
{:else}
<div class="mushaf-wrapper" class:mutashabihat-enabled={show}>
  <div class="container mushaf-intro-wrap">
    <Intro
      eyebrow="وردك اليومي، في مساحة هادئة"
      title="المصحف الشريف"
      description="اقرأ بتأنٍّ، وتنقل بين السور والآيات."
    />
  </div>
  <div class="container ds-reader-toolbar">
    <details class="ds-reader-surah">
      <summary class="ds-chip"
        ><span>{(first && $catalog?.surahs.get(first.surah_id)) || "السورة"}</span>
        <i class="fa-chevron-down" aria-hidden="true"></i></summary
      >
      <div class="ds-popover">
        <label for="surah-jump" class="ds-label">انتقل إلى سورة</label><select
          id="surah-jump"
          class="ds-select"
          value={(target && rows.find(v=>v.verse_pk===target)?.surah_id) || first?.surah_id}
          onchange={(e) => {
            const v = $catalog?.data.verses.find(
              (v) => v.surah_id === +e.currentTarget.value,
            );
            if (v) void goto("#page="+v.page+"&ayah="+v.verse_pk,{reset:false});
            e.currentTarget.closest("details")!.open = false;
          }}
          >{#each $catalog?.data.surahs ?? [] as s}<option value={s.id}
              >{s.name}</option
            >{/each}</select
        >
      </div>
    </details>
    <label class="ds-chip ds-page-field"
      ><span class="ds-page-label">الصفحة</span> <input
        id="page-input"
        aria-label="رقم صفحة المصحف"
        type="number"
        min="1"
        {max}
        value={number}
        onchange={(e) => {
          const n = +e.currentTarget.value;
          if (Number.isInteger(n) && n >= 1 && n <= max) move(n);
          else e.currentTarget.value = String(number);
        }}
      /></label
    >
    <span class="ds-reader-juz">الجزء {first ? digits(first.juz) : "—"}</span>
    <details class="ds-reader-settings">
      <summary class="ds-icon-button" aria-label="إعدادات القراءة"
        ><i class="ds-icon ds-icon-settings"></i></summary
      >
      <div class="ds-popover"><label class="ds-label">حجم خط المصحف <select class="ds-select" value={fontSize} onchange={(event)=>{fontSize=Number(event.currentTarget.value);void preference("reader-scale",fontSize);}}>{#each [85,100,115,130,150] as n}<option value={n}>{digits(n)}٪</option>{/each}</select></label>
        <button
          class="ds-button ds-secondary"
          aria-pressed={show}
          onclick={() => {
            show = !show;
            void preference("show-phrases", show);
          }}>{show ? "إخفاء المتشابهات" : "إظهار المتشابهات"}</button
        >
      </div>
    </details>
  </div>
  <div
    class="mushaf-book"
    id="mushaf-book"
    role="region"
    aria-label="صفحة المصحف"
    ontouchstart={(e) => {
      touchX = e.touches[0].clientX;
      touchY = e.touches[0].clientY;
    }}
    ontouchend={(e) => {
      const dx = touchX - e.changedTouches[0].clientX;
      if (
        Math.abs(dx) > 50 &&
        Math.abs(dx) > Math.abs(touchY - e.changedTouches[0].clientY)
      )
        move(number + Math.sign(dx));
    }}
  >
    {#if $catalog && first}
      <h2 class="visually-hidden">صفحة {number}</h2>
      <div class="mushaf-page-container">
        <div class="mushaf-page">
          <div class="mushaf-page-frame">
            <div class="mushaf-page-inner">
              {#each [...new Set(rows.map((v) => v.surah_id))] as id}
                {@const section = rows.filter((v) => v.surah_id === id)}
                {#if section[0].number_in_surah === 1}<div
                    class="mushaf-surah-header"
                  >
                    <div class="mushaf-surah-name-banner">
                      سُورَةُ {$catalog.surahs.get(id)}
                    </div>
                    {#if id !== 1 && id !== 9 && $catalog.data.verses[0]?.verse_pk === "S1V1"}<div
                        class="mushaf-bismillah"
                      >
                        {$catalog.data.verses[0].verse}
                      </div>{/if}
                  </div>{/if}
                <div class="mushaf-verse-block">
                  {#each section as v (v.id)}<span
                      class="mushaf-verse-text" id={v.verse_pk} class:target-verse={target===v.verse_pk} tabindex="-1" style:font-size={fontSize===100?undefined:"calc(var(--reader-base) * "+fontSize/100+")"}
                      data-verse={v.id}
                      class:verse-playing={$playback.key === "verse-" + v.id &&
                        $playback.playing}
                      >{#each segments($catalog, v, show) as part}<span
                          role="button"
                          tabindex="0"
                          class:mutashabihat-highlight={part.phrase !==
                            undefined}
                          class="verse-segment"
                          onclick={() => activateVerse(v, part.phrase)}
                          onkeydown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              activateVerse(v, part.phrase);
                            }
                          }}>{part.text}</span
                        >{/each}</span
                    >{#if v.is_sajda}<span class="mushaf-sajda-marker"
                        >سجدة</span
                      >{/if}
                    <span class="mushaf-verse-end-group"
                      ><span
                        class="mushaf-ayah-marker"
                        class:three-digits={v.number_in_surah >= 100}
                        ><span>{digits(v.number_in_surah)}</span></span
                      >{#if show && $catalog.phraseVerses.has(v.id)}<button
                          type="button"
                          class="mushaf-similar-btn"
                          aria-label={"متشابهات " + v.verse_pk}
                          title="متشابهات الآية"
                          onclick={(e) => {
                            e.stopPropagation();
                            openRelated(v);
                          }}
                          ><span class="mushaf-similar-pill" aria-hidden="true"
                            ><i class="fa-clone"></i></span
                          ></button
                        >{/if}</span
                    >
                  {/each}
                </div>
              {/each}
            </div>
            <div class="mushaf-page-number">{digits(number)}</div>
          </div>
        </div>
      </div>{:else}<p class="mushaf-loading">بانتظار المكتبة المحلية</p>{/if}
  </div>
  <div class="container ds-reader-actions">
    <button
      class="ds-button ds-primary"
      disabled={!first || !$catalog?.firstAudio.get(first.id)}
      onclick={() => {
        if ($catalog && first)
          listen(
            $catalog,
            $catalog.data.verses.filter((v) => v.surah_id === first.surah_id),
          );
      }}>استماع للسورة</button
    ><button
      class="ds-button ds-secondary"
      onclick={async () => {
        await preference("reading-page", number);
        saved = number;
        message = "تم حفظ الصفحة " + digits(number);
      }}>حفظ الموضع</button
    >{#if saved}<button
        id="restore-reading"
        class="ds-button ds-secondary"
        onclick={() => move(saved!)}>العودة للموضع المحفوظ · صفحة {digits(saved)}</button
      >{/if}
  </div>
  <p role="status" class="ds-reading-message">{message}</p>
  <div class="container ds-page-navigation">
    <button
      class="ds-button ds-secondary ds-page-nav-btn"
      aria-label="الصفحة السابقة"
      disabled={number <= 1}
      onclick={() => move(number - 1)}><i class="fa-chevron-right" aria-hidden="true"></i>السابقة</button
    ><span class="ds-page-counter">{digits(number)} / {digits(max)}</span><button
      class="ds-button ds-secondary ds-page-nav-btn"
      aria-label="الصفحة التالية"
      disabled={number >= max}
      onclick={() => move(number + 1)}>التالية<i class="fa-chevron-left" aria-hidden="true"></i></button
    >
  </div>
  <div class="mushaf-shortcut-hint">
    استخدم ← → للتنقل بين الصفحات | اضغط على الآية لسماعها
  </div>
</div>
{#if phrase && $catalog}{#key phrase.id}<Similar
    book={$catalog}
    phrase={phrase.phrase}
    close={phrase.close}
  />{/key}{/if}

{#if related && $catalog}{#key related.id}<Similar book={$catalog} verse={related.verse} close={related.close}/>{/key}{/if}
{/if}

<style>
  .mushaf-product-wrapper {
    padding-block: 16px 24px;
  }
  .mushaf-product-page {
    padding-block: 0 12px;
  }
  .mushaf-v2-actions-bar {
    margin-inline: auto;
    padding-inline: 0;
  }
  @media (max-width: 767px) {
    .mushaf-product-wrapper {
      padding-block: 8px 16px;
    }
  }
</style>
