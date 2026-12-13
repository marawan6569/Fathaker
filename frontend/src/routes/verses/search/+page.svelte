<script lang="ts">
  import { snapshot } from "$app/navigation";
  import { onDestroy, onMount } from "svelte";
  import { catalog, type Verse } from "../../../lib/catalog";
  import { state as library } from "../../../lib/offline";
  import type { Mode, Query } from "../../../lib/search";
  import { highlights } from "../../../lib/highlight";
  import { digits, verseLink, listen } from "../../../lib/reader";
  import { playback, toggle } from "../../../lib/playback";
  import Similar from "../../../lib/ui/Similar.svelte";
  import MutashabihatModal from "../../../lib/ui/MutashabihatModal.svelte";
  import Intro from "../../../lib/ui/Intro.svelte";
  import type {
    LegacyMatchMode,
    SearchHitV2,
    SearchProfileMode,
    SearchQueryV2,
  } from "../../../lib/v2/search";
  import {
    IS_V2_PRODUCT,
    V2_DB_NAME,
    playCanonicalAyah,
    resolveAyahAudioUrl,
    toggleFavoriteAyah,
    v2InstallState,
    v2Media,
    v2Navigation,
    v2Personal,
  } from "../../../lib/v2/runtime";

  // Schema-V2 search state
  let v2ProfileMode = $state<SearchProfileMode>("uthmani_folded");
  let v2Algo = $state("norm-v1");
  let v2LegacyMode = $state<LegacyMatchMode>("contains");
  let v2Surah = $state<number | undefined>(undefined);
  let v2Page1421h = $state<number | undefined>(undefined);
  let v2Juz = $state<number | undefined>(undefined);
  let v2PhraseId = $state<number | undefined>(undefined);
  let v2SajdaOnly = $state(false);
  let v2AdvOpen = $state(false);
  let v2Hits = $state<SearchHitV2[]>([]);
  let v2Total = $state(0);
  let v2ElapsedMs = $state(0);
  let v2Finished = $state(0);
  let v2Error = $state("");
  let v2CopyNotice = $state("");
  let v2Worker: Worker | undefined;
  let v2WorkerRelease = "";
  let v2Seq = 0;
  let v2MutModal = $state<{ id: number; verseKey: string; page: number; close: () => void }>();

  function openV2Mut(hit: SearchHitV2) {
    const id = ++modalSeq;
    v2MutModal = {
      id,
      verseKey: hit.verseKey,
      page: hit.page1421h,
      close: () => {
        if (v2MutModal?.id === id) v2MutModal = undefined;
      },
    };
  }

  function runV2Search(customQuery?: Partial<SearchQueryV2>, batch = 12) {
    const rel = $v2InstallState.activeReleaseId;
    if (!rel) return;
    if (v2WorkerRelease !== rel) {
      v2Worker?.terminate();
      v2Worker = undefined;
      v2WorkerRelease = rel;
    }
    v2Worker ??= new Worker(
      new URL("../../../lib/v2/v2-search.worker.ts", import.meta.url),
      { type: "module" },
    );
    const request = ++v2Seq;
    const q: SearchQueryV2 = {
      text,
      profileMode: v2ProfileMode,
      algorithmVersion: v2Algo,
      legacyMatchMode: v2LegacyMode,
      surah: v2Surah || undefined,
      page1421h: v2Page1421h || undefined,
      juz: v2Juz || undefined,
      phraseId: v2PhraseId || undefined,
      sajdaOnly: v2SajdaOnly || undefined,
      limit: 120,
      ...customQuery,
    };
    v2Worker.onmessage = ({ data }) => {
      if (data.seq !== v2Seq) return;
      if (data.kind === "result") {
        v2Hits = data.hits ?? [];
        v2Total = data.total ?? 0;
        v2ElapsedMs = data.elapsedMs ?? 0;
        limit = batch;
        v2Finished = request;
        term = (q.text ?? "").trim();
        v2Error = "";
      } else if (data.kind === "error") {
        v2Error = data.error || "تعذر تنفيذ البحث المحلي";
      }
    };
    v2Worker.postMessage({
      kind: "search",
      seq: request,
      dbName: V2_DB_NAME,
      releaseId: rel,
      query: q,
    });
  }

  async function copyCanonicalHit(hit: SearchHitV2) {
    try {
      await navigator.clipboard.writeText(hit.displayText);
      v2CopyNotice = `تم نسخ الآية ${hit.verseKey} بنص Unicode معتمد`;
    } catch {
      v2CopyNotice = "تعذر النسخ إلى الحافظة";
    }
  }

  function playV2Hit(hit: SearchHitV2) {
    const key = `verse-v2-${hit.verseKey}`;
    if ($playback.key === key) {
      void toggle();
      return;
    }
    playCanonicalAyah({
      verseKey: hit.verseKey,
      surahNumber: hit.surahNumber,
      surahName: hit.surahNameArabic,
      numberInSurah: hit.numberInSurah,
      numberInCorpus: hit.numberInCorpus,
    });
  }

  let v2PendingUrlSearch = $state(false);
  onMount(() => {
    if (!IS_V2_PRODUCT || typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const qParam = sp.get("q");
    const surahParam = Number(sp.get("surah"));
    const pageParam = Number(sp.get("page"));
    const phraseParam = Number(sp.get("phrase"));
    let hasAny = false;
    if (qParam) {
      text = qParam;
      hasAny = true;
    }
    if (Number.isInteger(surahParam) && surahParam >= 1 && surahParam <= 114) {
      v2Surah = surahParam;
      hasAny = true;
    }
    if (Number.isInteger(pageParam) && pageParam >= 1 && pageParam <= 604) {
      v2Page1421h = pageParam;
      hasAny = true;
    }
    if (Number.isInteger(phraseParam) && phraseParam >= 1) {
      v2PhraseId = phraseParam;
      hasAny = true;
    }
    if (hasAny) {
      v2PendingUrlSearch = true;
      if (v2Surah || v2Page1421h || v2PhraseId) v2AdvOpen = true;
    }
  });

  $effect(() => {
    if (IS_V2_PRODUCT && v2PendingUrlSearch && $v2InstallState.activeReleaseId) {
      v2PendingUrlSearch = false;
      runV2Search();
    }
  });
  let text = $state(""),
    mode = $state<Mode>("contains"),
    filter = $state("surah"),
    surah = $state<number>(),
    within = $state(""),
    pageNumber = $state<number>(),
    from = $state<number>(),
    to = $state<number>();
  let ids = $state.raw(new Uint32Array()),
    limit = $state(6),
    finished = $state(0),
    error = $state(""),
    term = $state("");
  let modalSeq = 0;
  let selected = $state<{ id: number; verse: Verse; close: () => void }>();
  function openSelected(verse: Verse) {
    const id = ++modalSeq;
    selected = { id, verse, close: () => { if (selected?.id === id) selected = undefined; } };
  }
  let worker: Worker | undefined,
    version = "",
    seq = 0;
  function search(query: Query, batch=6) {
    submitted=query;
    if (version !== $library.version) {
      worker?.terminate();
      worker = undefined;
      version = $library.version;
    }
    worker ??= new Worker(
      new URL("../../../lib/search.worker.ts", import.meta.url),
      { type: "module" },
    );
    const request = ++seq;
    worker.onmessage = ({ data }) => {
      if (data.seq !== seq || version !== $library.version) return;
      ids = data.ids ?? new Uint32Array();
      limit = batch;
      finished = request;
      term = query.text.trim();
      error = data.error ? "تعذر فتح المكتبة" : "";
    };
    worker.postMessage({ seq: request, query });
  }
  // Kit restores snapshots on history navigation; rerun the worker against the current revision.
  let submitted: Query | undefined;
  let restore = $state.raw<{query:Query;limit:number}>();
  snapshot({
    id:"quran-search-v1",
    capture:()=>({text,mode,filter,surah,within,pageNumber,from,to,submitted,limit}),
    restore:(s)=>{
      ({text,mode,filter,surah,within,pageNumber,from,to}=s);
      if(s.submitted) restore={query:s.submitted,limit:s.limit};
    }
  });
  $effect(()=>{ if(restore && $library.version){const saved=restore;restore=undefined;search(saved.query,saved.limit);} });
  function advanced() {
    if (filter === "surah" && surah)
      search({ text: within, mode: "contains", surah });
    if (filter === "page" && pageNumber)
      search({ text: "", mode: "contains", page: pageNumber });
    if (filter === "range" && from && to)
      search({ text: "", mode: "contains", range: [from, to] });
  }
  onDestroy(() => {
    worker?.terminate();
    v2Worker?.terminate();
  });
  const modes = [
    ["contains", "تحتوي على"],
    ["prefix", "تبدأ بـ"],
    ["suffix", "تنتهي بـ"],
  ] as const;
</script>

<svelte:head><title>فذكر | البحث في القرآن الكريم</title></svelte:head>
{#if IS_V2_PRODUCT}
  <div class="container brand-page search-page" data-search-schema="v2">
    <Intro
      eyebrow="تأمل الآيات، واكتشف معانيها"
      title="البحث في القرآن الكريم"
      description="ابحث بالكلمة أو العبارة أو السورة أو الصفحة (طبعة ١٤٢١هـ) دون اتصال."
    />
    <form
      class="ds-search-row"
      onsubmit={(e) => {
        e.preventDefault();
        runV2Search();
      }}
    >
      <div class="ds-field">
        <i class="ds-icon ds-icon-search"></i><input
          id="search-text"
          aria-label="نص البحث في القرآن الكريم"
          placeholder="اكتب كلمة أو جملة للبحث..."
          bind:value={text}
        />
      </div>
      <button
        id="search-btn"
        class="ds-button ds-primary"
        disabled={!$v2InstallState.activeReleaseId}>بحث</button
      >
    </form>

    <div class="ds-segmented ds-search-modes" role="group" aria-label="نمط البحث">
      {#each [
        ["uthmani_folded", "عثماني مطوّع"],
        ["uthmani_no_tashkeel", "دون تشكيل"],
        ["legacy_compat", "إملائي"],
      ] as [value, label]}
        <button
          type="button"
          class="ds-segmented-btn"
          class:active={v2ProfileMode === value}
          aria-pressed={v2ProfileMode === value}
          onclick={() => (v2ProfileMode = value as SearchProfileMode)}>{label}</button
        >
      {/each}
    </div>

    <details class="ds-advanced" bind:open={v2AdvOpen}>
      <summary>
        بحث متقدم <span>· السورة · صفحة ١٤٢١هـ · الجزء · المتشابهات · الخوارزمية</span>
        <i class="fa-chevron-down"></i>
      </summary>
      <form
        class="ds-advanced-panel"
        onsubmit={(e) => {
          e.preventDefault();
          runV2Search();
        }}
      >
        <div class="v2-adv-grid">
          <label class="ds-label">
            السورة
            <select class="ds-select" id="v2-surah-select" bind:value={v2Surah}>
              <option value={undefined}>جميع السور</option>
              {#each $v2Navigation?.surahs ?? [] as s (s.number)}
                <option value={s.number}>{digits(s.number)}. {s.nameArabic}</option>
              {/each}
            </select>
          </label>
          <label class="ds-label">
            صفحة المصحف (١٤٢١هـ)
            <input
              class="ds-input"
              id="v2-page-input"
              type="number"
              min="1"
              max="604"
              placeholder="١ – ٦٠٤"
              bind:value={v2Page1421h}
            />
          </label>
          <label class="ds-label">
            الجزء
            <input
              class="ds-input"
              id="v2-juz-input"
              type="number"
              min="1"
              max="30"
              placeholder="١ – ٣٠"
              bind:value={v2Juz}
            />
          </label>
          <label class="ds-label">
            رقم المتشابهة
            <input
              class="ds-input"
              id="v2-phrase-input"
              type="number"
              min="1"
              placeholder="مثال: 50"
              bind:value={v2PhraseId}
            />
          </label>
          <label class="ds-label">
            ملف التطبيع
            <select class="ds-select" id="v2-algo-select" bind:value={v2Algo}>
              <option value="norm-v1">norm-v1 (الافتراضي المعتمد)</option>
              <option value="norm-v2">norm-v2 (تجريبي — اختياري)</option>
            </select>
          </label>
          {#if v2ProfileMode === "legacy_compat"}
            <label class="ds-label">
              طريقة المطابقة الإملائية
              <select class="ds-select" bind:value={v2LegacyMode}>
                <option value="contains">تحتوي على</option>
                <option value="prefix">تبدأ بـ</option>
                <option value="suffix">تنتهي بـ</option>
              </select>
            </label>
          {/if}
        </div>
        <label class="v2-sajda-check">
          <input type="checkbox" bind:checked={v2SajdaOnly} />
          آيات السجدة فقط
        </label>
        <div class="v2-adv-actions">
          <button type="submit" class="ds-button ds-primary" disabled={!$v2InstallState.activeReleaseId}>
            تطبيق البحث
          </button>
          <button
            type="button"
            class="ds-button ds-secondary"
            onclick={() => {
              v2Surah = undefined;
              v2Page1421h = undefined;
              v2Juz = undefined;
              v2PhraseId = undefined;
              v2SajdaOnly = false;
              v2Algo = "norm-v1";
            }}
          >
            مسح الفلاتر
          </button>
        </div>
      </form>
    </details>

    {#if v2CopyNotice}
      <p role="status" class="ds-reading-message">{v2CopyNotice}</p>
    {/if}

    <div
      id="results"
      aria-live="polite"
      data-seq={v2Finished}
      data-count={v2Total}
    >
      {#if v2Error}
        <p>{v2Error}</p>
      {:else if v2Finished && v2Total > 0}
        <div class="result-count">
          <h2>{term ? "نتائج البحث عن «" + term + "»" : "نتائج البحث"}</h2>
          <span>{digits(v2Total)} نتيجة ({v2ElapsedMs} ms)</span>
        </div>
      {:else if v2Finished}
        <div class="empty-state">لم يتم العثور على نتائج مطابقة</div>
      {/if}
    </div>

    <div class="results-container">
      {#each v2Hits.slice(0, limit) as hit (hit.numberInCorpus)}
        {@const isFav = $v2Personal.favoriteAyahs.includes(hit.verseKey)}
        {@const hasAudio = Boolean(resolveAyahAudioUrl(hit.numberInCorpus, $v2Media))}
        <article class="verse-card ds-result" data-verse-key={hit.verseKey}>
          <div class="ds-result-header">
            <div class="ds-result-heading">
              <span class="ds-result-surah">
                سورة {hit.surahNameArabic} · الآية {digits(hit.numberInSurah)}
              </span>
              <span class="ds-result-meta">
                الجزء {digits(hit.juz)} · الصفحة {digits(hit.page1421h)}{hit.sajdaNumber !== null ? " · سجدة" : ""}
              </span>
            </div>
            {#if hasAudio}
              <button
                type="button"
                class="verse-audio-btn ds-icon-button"
                aria-label="استماع للآية"
                onclick={() => playV2Hit(hit)}
              >
                <i
                  class={$playback.playing && $playback.key === "verse-v2-" + hit.verseKey
                    ? "fa-pause"
                    : "fa-play"}
                ></i>
              </button>
            {/if}
          </div>
          <p class="verse-text v2-uthmani-result">{hit.displayText}</p>
          <div class="ds-result-actions">
            <a
              class="ds-button ds-secondary ds-result-open"
              href={"/verses/mushaf/#page=" + hit.page1421h + "&ayah=" + hit.verseKey}
            >
              في المصحف
            </a>
            <button
              type="button"
              class="ds-button ds-secondary"
              onclick={() => void copyCanonicalHit(hit)}
            >
              نسخ
            </button>
            <button
              type="button"
              class="ds-button ds-secondary"
              aria-pressed={isFav}
              onclick={() => void toggleFavoriteAyah(hit.verseKey)}
            >
              {isFav ? "★ مفضلة" : "☆ مفضلة"}
            </button>
            <button
              type="button"
              class="verse-mutashabihat-btn ds-button ds-secondary"
              onclick={() => openV2Mut(hit)}
            >
              متشابهات
            </button>
          </div>
        </article>
      {/each}
    </div>

    {#if v2Hits.length > limit}
      <button
        type="button"
        class="ds-button ds-secondary ds-more"
        onclick={() => (limit += 12)}
      >
        المزيد من النتائج
      </button>
    {/if}
  </div>
  {#if v2MutModal}{#key v2MutModal.id}<MutashabihatModal
      verseKey={v2MutModal.verseKey}
      page={v2MutModal.page}
      close={v2MutModal.close}
    />{/key}{/if}
{:else}
<div class="container brand-page search-page">
  <Intro
    eyebrow="تأمل الآيات، واكتشف معانيها"
    title="البحث في القرآن الكريم"
    description="ابحث بالكلمة، أو انتقل إلى سورة أو آية."
  />
  <form
    class="ds-search-row"
    onsubmit={(e) => {
      e.preventDefault();
      search({ text, mode });
    }}
  >
    <div class="ds-field">
      <i class="ds-icon ds-icon-search"></i><input
        id="search-text"
        aria-label="نص البحث في القرآن الكريم"
        placeholder={mode === "prefix"
          ? "اكتب بداية الآية..."
          : mode === "suffix"
            ? "اكتب نهاية الآية..."
            : "اكتب كلمة أو جملة للبحث..."}
        bind:value={text}
        required
      />
    </div>
    <button
      id="search-btn"
      class="ds-button ds-primary"
      disabled={!$library.version}>بحث</button
    >
  </form>
  <div class="ds-segmented ds-search-modes" role="group" aria-label="طريقة مطابقة النص">
    {#each modes as [value, label]}<button
        type="button"
        class="ds-segmented-btn"
        class:active={mode === value}
        aria-pressed={mode === value}
        onclick={() => (mode = value)}>{label}</button
      >{/each}
  </div>
  <details class="ds-advanced">
    <summary
      >بحث متقدم <span>· السورة · الصفحة · نطاق الآيات</span><i
        class="fa-chevron-down"
      ></i></summary
    >
    <form
      class="ds-advanced-panel"
      onsubmit={(e) => {
        e.preventDefault();
        advanced();
      }}
    >
      <div class="ds-segmented" role="group" aria-label="نطاق البحث المتقدم">
        {#each [["surah", "في سورة"], ["page", "صفحة"], ["range", "نطاق الآيات"]] as [value, label]}<button
            type="button"
            class="ds-segmented-btn"
            class:active={filter === value}
            aria-pressed={filter === value}
            onclick={() => (filter = value)}>{label}</button
          >{/each}
      </div>
      {#if filter === "surah"}<label class="ds-label" for="surah-select"
          >السورة</label
        ><select class="ds-select" id="surah-select" required bind:value={surah}
          ><option value={undefined}>اختر سورة</option
          >{#each $catalog?.data.surahs ?? [] as s}<option value={s.id}
              >{s.name}</option
            >{/each}</select
        ><label class="ds-label" for="within">بحث داخل السورة (اختياري)</label
        ><input class="ds-input" id="within" bind:value={within} />
      {:else if filter === "page"}<label class="ds-label"
          >رقم الصفحة<input
            class="ds-input"
            required
            type="number"
            min="1"
            max="604"
            bind:value={pageNumber}
          /></label
        >
      {:else}<div class="ds-range">
          <label
            >من آية<input
              class="ds-input"
              type="number"
              required
              min="1"
              max="6236"
              bind:value={from}
            /></label
          ><label
            >إلى آية<input
              class="ds-input"
              type="number"
              required
              min="1"
              max="6236"
              bind:value={to}
            /></label
          >
        </div>{/if}
      <button class="ds-button ds-primary" disabled={!$library.version}
        >بحث بالخيارات المحددة</button
      >
    </form>
  </details>
  <div
    id="results"
    aria-live="polite"
    data-seq={finished}
    data-count={ids.length}
  >
    {#if error}<p>{error}</p>{:else if finished && ids.length}<div
        class="result-count"
      >
        <h2>{term ? "نتائج البحث عن «" + term + "»" : "نتائج البحث"}</h2>
        <span>{digits(ids.length)} نتائج</span>
      </div>{:else if finished}<div class="empty-state">
        لم يتم العثور على نتائج
      </div>{/if}
  </div>
  <div class="results-container">
    {#each ids.slice(0, limit) as id (id)}
      {@const v = $catalog?.verses.get(id)}
      {#if v && $catalog}<article class="verse-card ds-result" data-id={id}>
          <div class="ds-result-header">
            <div class="ds-result-heading">
              <span class="ds-result-surah"
                >سورة {$catalog.surahs.get(v.surah_id)} · الآية {digits(v.number_in_surah)}</span
              >
              <span class="ds-result-meta">
                الجزء {digits(v.juz)} · الصفحة {digits(v.page)}{v.is_sajda ? " · سجدة" : ""}
              </span>
            </div>
            {#if $catalog.firstAudio.has(id)}<button
                class="verse-audio-btn ds-icon-button"
                aria-label="استماع للآية"
                onclick={() => listen($catalog!, [v])}
                ><i
                  class={$playback.playing && $playback.key === "verse-" + id
                    ? "fa-pause"
                    : "fa-play"}
                ></i></button
              >{/if}
          </div>
          <p class="verse-text">
            {#each highlights(v.verse,v.verse_without_tashkeel,term) as part}{#if part.kind}<mark data-match={part.kind}>{part.text}</mark>{:else}{part.text}{/if}{/each}
          </p>
          <div class="ds-result-actions">
            <button
              class="verse-mutashabihat-btn ds-button ds-secondary"
              onclick={() => openSelected(v)}>متشابهات</button
            ><a
              class="ds-button ds-secondary ds-result-open"
              href={verseLink(v)}>في المصحف</a
            >
          </div>
        </article>{/if}{/each}
  </div>
  {#if ids.length > limit}<button
      class="ds-button ds-secondary ds-more"
      onclick={() => (limit += 6)}>المزيد من النتائج</button
    >{/if}
</div>
{#if selected && $catalog}{#key selected.id}<Similar
    book={$catalog}
    verse={selected.verse}
    close={selected.close}
  />{/key}{/if}
{/if}

<style>
  .v2-adv-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
    gap: 10px;
  }
  .v2-sajda-check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-block: 10px;
    font-size: 14px;
    min-height: 44px;
  }
  .v2-adv-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .v2-uthmani-result {
    font-family: "FathakerUthmanicHafsV22", "Amiri Quran", serif;
  }
</style>
