<script lang="ts">
  import { afterNavigate, snapshot } from "$app/navigation";
  import { onDestroy } from "svelte";
  import { permit, track, type Permit } from "../../../lib/analytics";
  import { resultsBucket, type EventParams } from "../../../lib/analytics/events";
  import { searchTerm, tidy } from "../../../lib/analytics/search-term";
  import { catalog, type Verse } from "../../../lib/catalog";
  import { state as library } from "../../../lib/offline";
  import type { Mode, Query } from "../../../lib/search";
  import { highlights } from "../../../lib/highlight";
  import { digits, verseLink, listen } from "../../../lib/reader";
  import { playback, toggle } from "../../../lib/playback";
  import Similar from "../../../lib/ui/Similar.svelte";
  import MutashabihatModal from "../../../lib/ui/MutashabihatModal.svelte";
  import Intro from "../../../lib/ui/Intro.svelte";
  import {
    sliceHighlightParts,
    type MatchMode,
    type SearchHitV2,
    type SearchProfileMode,
    type SearchQueryV2,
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
    v2PinnedReleaseId,
  } from "../../../lib/v2/runtime";

  type V2MatchingStyle = "default" | "imlaei" | "strict_no_tashkeel" | "broad_hamza";

  const V2_BATCH = 12;
  const MATCHING_STYLE_HINTS: Record<V2MatchingStyle, string> = {
    default: "يبحث تلقائيًا بالرسمين العثماني والإملائي المعتاد معًا (مثل «الصلاة» و«الصلوٰة»)، ويحترم الحركات التي يكتبها المستخدم صراحةً.",
    imlaei: "وضع التوافق الإملائي الحرفي المطابق للنص الإملائي السابق.",
    strict_no_tashkeel: "يحافظ على فروق الهمزات والألف المقصورة والتاء المربوطة في الرسم العثماني، ويحترم الحركات المكتوبة صراحةً.",
    broad_hamza: "خيار متقدم يتجاوز أيضًا الهمزة المفردة (ء) في الرسم العثماني مع احترام الحركات المكتوبة صراحةً.",
  };

  function resolveStyleParams(style: V2MatchingStyle): {
    profileMode: SearchProfileMode;
    algorithmVersion: string;
  } {
    if (style === "imlaei") {
      return { profileMode: "legacy_compat", algorithmVersion: "norm-v1" };
    }
    if (style === "strict_no_tashkeel") {
      return { profileMode: "uthmani_no_tashkeel", algorithmVersion: "norm-v1" };
    }
    if (style === "broad_hamza") {
      return { profileMode: "uthmani_folded", algorithmVersion: "norm-v2" };
    }
    return { profileMode: "uthmani_folded", algorithmVersion: "norm-v1" };
  }

  // Schema-V2 search state
  let v2MatchMode = $state<"contains" | "prefix" | "suffix">("contains");
  let v2ExactWholeAyah = $state(false);
  let v2MatchingStyle = $state<V2MatchingStyle>("default");
  let v2Surah = $state<number | undefined>(undefined);
  let v2Page1421h = $state<number | undefined>(undefined);
  let v2Juz = $state<number | undefined>(undefined);
  let v2From = $state<number | undefined>(undefined);
  let v2To = $state<number | undefined>(undefined);
  let v2PhraseId = $state<number | undefined>(undefined);
  let v2SajdaOnly = $state(false);
  let v2AdvOpen = $state(false);
  let v2Hits = $state<SearchHitV2[]>([]);
  let v2Total = $state(0);
  let v2Finished = $state(0);
  let v2Searching = $state(false);
  let v2LoadingMore = $state(false);
  let v2Error = $state("");
  let v2CopyNotice = $state("");
  let v2CopyTimer: ReturnType<typeof setTimeout> | undefined;
  let v2Worker: Worker | undefined;
  let v2WorkerRelease = "";
  let v2Seq = 0;
  let v2LastQuery: SearchQueryV2 | undefined = undefined;
  let v2LastProfileMode = $state<SearchProfileMode>("uthmani_folded");
  let v2LastAlgo = $state("norm-v1");
  let v2LastMatchMode = $state<MatchMode>("contains");
  let v2MutModal = $state<{
    id: number;
    verseKey: string;
    surahName: string;
    numberInSurah: number;
    page: number;
    close: () => void;
  }>();

  let effectiveV2MatchMode = $derived<MatchMode>(
    v2ExactWholeAyah ? "exact" : v2MatchMode,
  );

  let hasV2Filters = $derived(
    Boolean(
      v2Surah ||
        v2Page1421h ||
        v2Juz ||
        (v2From && v2To) ||
        v2SajdaOnly ||
        v2PhraseId ||
        v2ExactWholeAyah ||
        v2MatchingStyle !== "default",
    ),
  );

  function openV2Mut(hit: SearchHitV2) {
    track("mutashabihat_open", { open_source: "search", surah_id: hit.surahNumber });
    const id = ++modalSeq;
    v2MutModal = {
      id,
      verseKey: hit.verseKey,
      surahName: hit.surahNameArabic,
      numberInSurah: hit.numberInSurah,
      page: hit.page1421h,
      close: () => {
        if (v2MutModal?.id === id) v2MutModal = undefined;
      },
    };
  }

  /** The search whose results are on the screen. While a new one runs, that is still the one before it. */
  let v2ShownQuery: SearchQueryV2 | undefined;
  /** The search that was reported last, and what opening one of its results would be. */
  let reported: (Measured & { query: SearchQueryV2 }) | undefined;
  /** This much of it goes into the history entry. The text is there already, as part of the search itself. */
  type Measured = { permit: Permit; next: EventParams<"search_result_open">["selection"] };

  /** What a later search is compared with. */
  const comparable = ({ text: typed = "", offset, limit, ...options }: SearchQueryV2) => [tidy(typed), JSON.stringify(options)];

  function reportSearch(query: SearchQueryV2, hasFilter: boolean, results: number, style: typeof v2MatchingStyle, since: Permit | null) {
    const typed = query.text ?? "";
    const [now, before] = [query, reported?.permit === since ? reported?.query : undefined].map((q) => q && comparable(q));
    const sent = track("search", {
      ...searchTerm(typed, results),
      results: resultsBucket(results),
      match_mode: query.matchMode ?? "contains",
      match_style: style,
      search_scope: !typed.trim() ? "filters" : hasFilter ? "text_and_filters" : "text",
      search_step: !before ? "first" : before[0] !== now![0] ? "new_text" : before[1] !== now![1] ? "new_options" : "repeated",
    }, { permit: since });
    if (sent && since) reported = { permit: since, query, next: "first" };
  }

  /** One reported search has one first selection, however many results are opened and whatever lies between. */
  function reportOpened(hit: SearchHitV2) {
    const search = reported?.query === v2ShownQuery && reported?.permit === permit() ? reported : undefined;
    track("search_result_open", {
      surah_id: hit.surahNumber,
      ayah_number: hit.numberInSurah,
      selection: search?.next ?? "uncounted",
    });
    if (search?.next === "first") search.next = "further";
  }

  function buildV2Query(overrides?: Partial<SearchQueryV2>): SearchQueryV2 {
    const { profileMode, algorithmVersion } = resolveStyleParams(v2MatchingStyle);
    const range: [number, number] | undefined =
      v2From && v2To ? [Number(v2From), Number(v2To)] : undefined;
    return {
      text,
      profileMode,
      algorithmVersion,
      matchMode: effectiveV2MatchMode,
      surah: v2Surah || undefined,
      page1421h: v2Page1421h || undefined,
      juz: v2Juz || undefined,
      ayahRange: range,
      phraseId: v2PhraseId || undefined,
      sajdaOnly: v2SajdaOnly || undefined,
      offset: 0,
      limit: V2_BATCH,
      ...overrides,
    };
  }

  function runV2Search(
    customQuery?: Partial<SearchQueryV2>,
    options: { append?: boolean; restored?: { measured?: Measured } } = {},
  ) {
    const rel = $v2PinnedReleaseId ?? $v2InstallState.activeReleaseId;
    if (!rel) return;
    const q = buildV2Query(customQuery);
    const hasFilter = Boolean(
      q.surah ||
        q.page1421h ||
        q.juz ||
        q.ayahRange ||
        q.phraseId ||
        q.sajdaOnly,
    );
    if (!(q.text ?? "").trim() && !hasFilter) {
      return;
    }

    if (v2WorkerRelease !== rel) {
      v2Worker?.terminate();
      v2Worker = undefined;
      v2WorkerRelease = rel;
    }
    v2Worker ??= new Worker(
      new URL("../../../lib/v2/v2-search.worker.ts", import.meta.url),
      { type: "module" },
    );

    const plainQuery: SearchQueryV2 = {
      text: q.text ?? "",
      profileMode: q.profileMode,
      algorithmVersion: q.algorithmVersion,
      matchMode: q.matchMode,
      surah: q.surah,
      page1421h: q.page1421h,
      juz: q.juz,
      ayahRange: q.ayahRange ? [Number(q.ayahRange[0]), Number(q.ayahRange[1])] : undefined,
      phraseId: q.phraseId,
      sajdaOnly: q.sajdaOnly,
      offset: q.offset ?? 0,
      limit: q.limit ?? V2_BATCH,
    };

    const request = ++v2Seq;
    const append = Boolean(options.append);
    const style = v2MatchingStyle;
    const since = permit(); // the answer may come after another choice
    if (append) {
      v2LoadingMore = true;
    } else {
      v2Searching = true;
      v2LastQuery = plainQuery;
      if (options.restored) reported = options.restored.measured && { ...options.restored.measured, query: plainQuery };
    }

    v2Worker.onmessage = ({ data }) => {
      if (data.seq !== v2Seq) return;
      v2Searching = false;
      v2LoadingMore = false;
      if (data.kind === "result") {
        const incoming: SearchHitV2[] = data.hits ?? [];
        v2Hits = append ? [...v2Hits, ...incoming] : incoming;
        v2Total = data.total ?? 0;
        v2Finished = request;
        v2LastProfileMode = data.profileMode ?? plainQuery.profileMode ?? "uthmani_folded";
        v2LastAlgo = data.algorithmVersion ?? plainQuery.algorithmVersion ?? "norm-v1";
        v2LastMatchMode = data.matchMode ?? plainQuery.matchMode ?? "contains";
        term = (plainQuery.text ?? "").trim();
        v2Error = "";
        if (append) return;
        v2ShownQuery = plainQuery;
        if (!options.restored) reportSearch(plainQuery, hasFilter, v2Total, style, since);
      } else if (data.kind === "error") {
        v2Error = data.error || "تعذر تنفيذ البحث المحلي";
      }
    };
    v2Worker.postMessage({
      kind: "search",
      seq: request,
      dbName: V2_DB_NAME,
      releaseId: rel,
      query: plainQuery,
    });
  }

  function loadMoreV2() {
    if (!v2LastQuery || v2LoadingMore || v2Hits.length >= v2Total) return;
    runV2Search(
      { ...v2LastQuery, offset: v2Hits.length, limit: V2_BATCH },
      { append: true },
    );
  }

  function resetV2Filters() {
    v2Surah = undefined;
    v2Page1421h = undefined;
    v2Juz = undefined;
    v2From = undefined;
    v2To = undefined;
    v2PhraseId = undefined;
    v2SajdaOnly = false;
    v2ExactWholeAyah = false;
    v2MatchingStyle = "default";
    if (text.trim() && v2Finished > 0) {
      runV2Search();
    }
  }

  function formatResultCount(total: number): string {
    if (total === 1) return "نتيجة واحدة";
    if (total === 2) return "نتيجتان";
    if (total >= 3 && total <= 10) return `${digits(total)} نتائج`;
    return `${digits(total)} نتيجة`;
  }

  async function copyCanonicalHit(hit: SearchHitV2) {
    try {
      await navigator.clipboard.writeText(hit.displayText);
      v2CopyNotice = `تم نسخ سورة ${hit.surahNameArabic} · الآية ${digits(hit.numberInSurah)}`;
    } catch {
      v2CopyNotice = "تعذر النسخ إلى الحافظة";
    }
    clearTimeout(v2CopyTimer);
    v2CopyTimer = setTimeout(() => {
      v2CopyNotice = "";
    }, 3000);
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

  let v2PendingUrlSearch = $state<"new" | "again">();
  let v2RestoreQuery = $state.raw<{ query: SearchQueryV2; count: number; measured?: Measured }>();

  // Shaping-safe exact substring highlighting via CSS Custom Highlight API
  // (preserves single unsplit DOM text node + sub-ligature caret clipping in UthmanicHafs_V22;
  // automatically falls back to zero-inline-padding <mark> on browsers without CSS.highlights).
  const CSS_HIGHLIGHT_NAME = "fathaker-v2-match";
  const supportsCssHighlights =
    typeof window !== "undefined" &&
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof (globalThis as unknown as { Highlight?: unknown }).Highlight === "function";

  const activeHighlightTargets = new Map<HTMLElement, Array<[number, number]>>();

  function syncCssHighlights() {
    if (!supportsCssHighlights) return;
    const registry = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;
    const HighlightCtor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight;
    const allRanges: Range[] = [];
    for (const [el, ranges] of activeHighlightTargets) {
      const textNode = el.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) continue;
      const maxLen = textNode.textContent?.length ?? 0;
      for (const [rawStart, rawEnd] of ranges) {
        const start = Math.max(0, Math.min(rawStart, maxLen));
        const end = Math.max(start, Math.min(rawEnd, maxLen));
        if (end <= start) continue;
        const r = new Range();
        r.setStart(textNode, start);
        r.setEnd(textNode, end);
        allRanges.push(r);
      }
    }
    if (allRanges.length > 0) {
      registry.set(CSS_HIGHLIGHT_NAME, new HighlightCtor(...allRanges));
    } else {
      registry.delete(CSS_HIGHLIGHT_NAME);
    }
  }

  function v2ExactHighlightAction(
    node: HTMLElement,
    params: { text: string; ranges: Array<[number, number]> },
  ) {
    if (!supportsCssHighlights) {
      return {};
    }
    activeHighlightTargets.set(node, params.ranges);
    syncCssHighlights();
    return {
      update(next: { text: string; ranges: Array<[number, number]> }) {
        activeHighlightTargets.set(node, next.ranges);
        syncCssHighlights();
      },
      destroy() {
        activeHighlightTargets.delete(node);
        syncCssHighlights();
      },
    };
  }

  let addressRead = false;
  afterNavigate(({ type }) => {
    if (!IS_V2_PRODUCT || addressRead) return;
    addressRead = true;
    const sp = new URLSearchParams(window.location.search);
    const qParam = sp.get("q");
    const modeParam = sp.get("mode");
    const surahParam = Number(sp.get("surah"));
    const pageParam = Number(sp.get("page"));
    const juzParam = Number(sp.get("juz"));
    const fromParam = Number(sp.get("from"));
    const toParam = Number(sp.get("to"));
    const phraseParam = Number(sp.get("phrase"));
    const sajdaParam = sp.get("sajda");
    let hasAny = false;
    if (qParam) {
      text = qParam;
      hasAny = true;
    }
    if (modeParam === "prefix" || modeParam === "suffix" || modeParam === "contains") {
      v2MatchMode = modeParam;
      v2ExactWholeAyah = false;
    } else if (modeParam === "exact") {
      v2ExactWholeAyah = true;
    }
    if (Number.isInteger(surahParam) && surahParam >= 1 && surahParam <= 114) {
      v2Surah = surahParam;
      hasAny = true;
    }
    if (Number.isInteger(pageParam) && pageParam >= 1 && pageParam <= 604) {
      v2Page1421h = pageParam;
      hasAny = true;
    }
    if (Number.isInteger(juzParam) && juzParam >= 1 && juzParam <= 30) {
      v2Juz = juzParam;
      hasAny = true;
    }
    if (
      Number.isInteger(fromParam) &&
      Number.isInteger(toParam) &&
      fromParam >= 1 &&
      toParam >= 1
    ) {
      v2From = fromParam;
      v2To = toParam;
      hasAny = true;
    }
    if (Number.isInteger(phraseParam) && phraseParam >= 1) {
      v2PhraseId = phraseParam;
      hasAny = true;
    }
    if (sajdaParam === "1" || sajdaParam === "true") {
      v2SajdaOnly = true;
      hasAny = true;
    }
    if (hasAny) {
      // Shown again after going back or reloading, it is the same search as before.
      const loaded = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
      const again = type === "popstate" || (type === "enter" && (loaded === "reload" || loaded === "back_forward"));
      v2PendingUrlSearch = again ? "again" : "new";
      if (v2Surah || v2Page1421h || v2Juz || (v2From && v2To) || v2SajdaOnly) {
        v2AdvOpen = true;
      }
    }
  });

  $effect(() => {
    if (IS_V2_PRODUCT && v2RestoreQuery && $v2InstallState.activeReleaseId) {
      const saved = v2RestoreQuery;
      v2RestoreQuery = undefined;
      v2PendingUrlSearch = undefined; // the address may hold an older search of the same page
      runV2Search({ ...saved.query, offset: 0, limit: Math.max(V2_BATCH, saved.count) }, { restored: saved });
    } else if (IS_V2_PRODUCT && v2PendingUrlSearch && $v2InstallState.activeReleaseId) {
      const again = v2PendingUrlSearch === "again";
      v2PendingUrlSearch = undefined;
      runV2Search(undefined, again ? { restored: {} } : {});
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
    id: IS_V2_PRODUCT ? "quran-search-v2" : "quran-search-v1",
    capture: () =>
      IS_V2_PRODUCT
        ? {
            text,
            v2MatchMode,
            v2ExactWholeAyah,
            v2MatchingStyle,
            v2Surah,
            v2Page1421h,
            v2Juz,
            v2From,
            v2To,
            v2PhraseId,
            v2SajdaOnly,
            v2AdvOpen,
            v2LastQuery: v2LastQuery ? { ...v2LastQuery } : undefined,
            v2ShownCount: v2Hits.length,
            // For the search that will be shown again, which may still be running and unreported.
            measured: reported && { permit: reported.permit, next: reported.query === v2LastQuery ? reported.next : "uncounted" },
          }
        : { text, mode, filter, surah, within, pageNumber, from, to, submitted, limit },
    restore: (s: Record<string, any>) => {
      if (IS_V2_PRODUCT) {
        text = s.text ?? "";
        v2MatchMode = s.v2MatchMode ?? "contains";
        v2ExactWholeAyah = Boolean(s.v2ExactWholeAyah);
        v2MatchingStyle = s.v2MatchingStyle ?? "default";
        v2Surah = s.v2Surah;
        v2Page1421h = s.v2Page1421h;
        v2Juz = s.v2Juz;
        v2From = s.v2From;
        v2To = s.v2To;
        v2PhraseId = s.v2PhraseId;
        v2SajdaOnly = Boolean(s.v2SajdaOnly);
        v2AdvOpen = Boolean(s.v2AdvOpen);
        if (s.v2LastQuery) {
          v2RestoreQuery = {
            query: { ...s.v2LastQuery },
            count: Number(s.v2ShownCount) || V2_BATCH,
            measured: s.measured,
          };
        }
      } else {
        ({ text, mode, filter, surah, within, pageNumber, from, to } = s as any);
        if (s.submitted) restore = { query: s.submitted, limit: s.limit };
      }
    },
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
    clearTimeout(v2CopyTimer);
    activeHighlightTargets.clear();
    syncCssHighlights();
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
      description="ابحث بالكلمة، أو انتقل إلى سورة أو آية."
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
          placeholder={v2ExactWholeAyah
            ? "اكتب نص الآية كاملاً..."
            : v2MatchMode === "prefix"
              ? "اكتب بداية الآية..."
              : v2MatchMode === "suffix"
                ? "اكتب نهاية الآية..."
                : "اكتب كلمة أو جملة للبحث..."}
          bind:value={text}
        />{#if text}<button
            type="button"
            class="ds-icon-button"
            aria-label="مسح نص البحث"
            onclick={() => {
              text = "";
              if (!hasV2Filters) {
                v2Hits = [];
                v2Total = 0;
                v2Finished = 0;
                term = "";
              }
            }}><i class="fa-times"></i></button
          >{/if}
      </div>
      <button
        id="search-btn"
        class="ds-button ds-primary"
        disabled={!$v2InstallState.activeReleaseId}>بحث</button
      >
    </form>

    <div class="ds-segmented ds-search-modes" role="group" aria-label="طريقة مطابقة النص">
      {#each modes as [value, label]}
        <button
          type="button"
          class="ds-segmented-btn"
          class:active={!v2ExactWholeAyah && v2MatchMode === value}
          aria-pressed={!v2ExactWholeAyah && v2MatchMode === value}
          data-match-choice={value}
          onclick={() => {
            v2MatchMode = value;
            v2ExactWholeAyah = false;
            if (v2Finished > 0 && text.trim()) runV2Search();
          }}>{label}</button
        >
      {/each}
    </div>

    <details class="ds-advanced" bind:open={v2AdvOpen}>
      <summary>
        بحث متقدم <span>· السورة · الصفحة · الجزء · نطاق الآيات</span>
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
          <label class="ds-label" for="v2-surah-select">
            السورة
            <select class="ds-select" id="v2-surah-select" bind:value={v2Surah}>
              <option value={undefined}>جميع السور</option>
              {#each $v2Navigation?.surahs ?? [] as s (s.number)}
                <option value={s.number}>{digits(s.number)}. {s.nameArabic}</option>
              {/each}
            </select>
          </label>
          <label class="ds-label" for="v2-page-input">
            رقم الصفحة (١ – ٦٠٤)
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
          <label class="ds-label" for="v2-juz-select">
            الجزء
            <select class="ds-select" id="v2-juz-select" bind:value={v2Juz}>
              <option value={undefined}>جميع الأجزاء</option>
              {#each Array.from({ length: 30 }, (_, i) => i + 1) as j (j)}
                <option value={j}>الجزء {digits(j)}</option>
              {/each}
            </select>
          </label>
        </div>

        <div class="ds-range">
          <label class="ds-label" for="v2-range-from">
            من آية (في المصحف)
            <input
              class="ds-input"
              id="v2-range-from"
              type="number"
              min="1"
              max="6236"
              placeholder="١"
              bind:value={v2From}
            />
          </label>
          <label class="ds-label" for="v2-range-to">
            إلى آية (في المصحف)
            <input
              class="ds-input"
              id="v2-range-to"
              type="number"
              min="1"
              max="6236"
              placeholder="٦٢٣٦"
              bind:value={v2To}
            />
          </label>
        </div>

        <div class="v2-adv-toggles">
          <label class="v2-check-label">
            <input type="checkbox" id="v2-exact-whole" bind:checked={v2ExactWholeAyah} />
            مطابقة نص الآية كاملاً
          </label>
          <label class="v2-check-label">
            <input type="checkbox" id="v2-sajda-only" bind:checked={v2SajdaOnly} />
            آيات السجدة فقط
          </label>
        </div>

        <div class="v2-adv-precision">
          <label class="ds-label" for="v2-matching-style">
            دقة المطابقة النصية
            <select class="ds-select" id="v2-matching-style" bind:value={v2MatchingStyle}>
              <option value="default">البحث القرآني الميسّر (الافتراضي)</option>
              <option value="imlaei">البحث بالرسم الإملائي المعتاد</option>
              <option value="strict_no_tashkeel">مطابقة الحروف دون تشكيل (دقيقة)</option>
              <option value="broad_hamza">توسيع مطابقة الهمزة المفردة (خيار متقدم)</option>
            </select>
          </label>
          <p class="v2-precision-hint">{MATCHING_STYLE_HINTS[v2MatchingStyle]}</p>
        </div>

        <div class="v2-adv-actions">
          <button
            type="submit"
            class="ds-button ds-primary"
            disabled={!$v2InstallState.activeReleaseId}
          >
            بحث بالخيارات المحددة
          </button>
          {#if hasV2Filters}
            <button
              type="button"
              class="ds-button ds-secondary"
              onclick={resetV2Filters}
            >
              مسح الفلاتر
            </button>
          {/if}
        </div>
      </form>
    </details>

    {#if v2PhraseId}
      <div class="v2-active-filter-bar" role="status">
        <span>عرض مواضع عبارة متشابهة محددة</span>
        <button
          type="button"
          class="ds-chip"
          onclick={() => {
            v2PhraseId = undefined;
            if (text.trim() || hasV2Filters) {
              runV2Search();
            } else {
              v2Hits = [];
              v2Total = 0;
              v2Finished = 0;
            }
          }}
        >
          إزالة التصفية ×
        </button>
      </div>
    {/if}

    {#if v2CopyNotice}
      <p role="status" class="ds-reading-message">{v2CopyNotice}</p>
    {/if}

    <div
      id="results"
      aria-live="polite"
      data-seq={v2Finished}
      data-count={v2Total}
      data-match-mode={v2LastMatchMode}
      data-profile-mode={v2LastProfileMode}
      data-algorithm={v2LastAlgo}
    >
      {#if v2Error}
        <p class="empty-state">{v2Error}</p>
      {:else if v2Searching && !v2Finished}
        <p class="v2-searching-note">جارٍ البحث في الآيات…</p>
      {:else if v2Finished && v2Total > 0}
        <div class="result-count">
          <h2>{term ? "نتائج البحث عن «" + term + "»" : "نتائج البحث"}</h2>
          <span>{formatResultCount(v2Total)}</span>
        </div>
      {:else if v2Finished}
        <div class="empty-state">لم يتم العثور على نتائج</div>
      {/if}
    </div>

    <div class="results-container">
      {#each v2Hits as hit (hit.numberInCorpus)}
        {@const isFav = $v2Personal.favoriteAyahs.includes(hit.verseKey)}
        {@const hasAudio = Boolean(resolveAyahAudioUrl(hit.numberInCorpus, $v2Media))}
        {@const isPlayingHit = $playback.playing && $playback.key === "verse-v2-" + hit.verseKey}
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
            <div class="v2-result-head-actions">
              <button
                type="button"
                class="ds-icon-button v2-result-icon-btn"
                aria-label="نسخ الآية"
                title="نسخ الآية"
                onclick={() => void copyCanonicalHit(hit)}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="11" height="11" rx="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              </button>
              <button
                type="button"
                class="ds-icon-button v2-result-icon-btn card-like-btn"
                class:liked={isFav}
                aria-pressed={isFav}
                aria-label={isFav ? "إزالة الآية من المفضلة" : "إضافة الآية إلى المفضلة"}
                title={isFav ? "إزالة من المفضلة" : "إضافة إلى المفضلة"}
                onclick={() => void toggleFavoriteAyah(hit.verseKey)}
              >
                <i class="fa-heart"></i>
              </button>
              {#if hasAudio}
                <button
                  type="button"
                  class="verse-audio-btn ds-icon-button"
                  aria-label={isPlayingHit ? "إيقاف التلاوة" : "استماع للآية"}
                  onclick={() => playV2Hit(hit)}
                >
                  <i class={isPlayingHit ? "fa-pause" : "fa-play"}></i>
                </button>
              {/if}
            </div>
          </div>
          {#if supportsCssHighlights}
            <p
              class="verse-text v2-uthmani-result"
              data-range-mapping={hit.matchRangeMapping}
              data-highlight-engine="css-custom-highlight"
              data-match-ranges={JSON.stringify(hit.matchRanges ?? [])}
              use:v2ExactHighlightAction={{ text: hit.displayText, ranges: hit.matchRanges ?? [] }}
            >{hit.displayText}</p>
          {:else}
            <p
              class="verse-text v2-uthmani-result"
              data-range-mapping={hit.matchRangeMapping}
              data-highlight-engine="inline-mark"
              data-match-ranges={JSON.stringify(hit.matchRanges ?? [])}
            >
              {#each sliceHighlightParts(
                hit.displayText,
                hit.matchRanges ?? [],
                v2LastMatchMode === "exact" ? "exact" : "normalized",
              ) as part}{#if part.kind}<mark data-match={part.kind}>{part.text}</mark>{:else}{part.text}{/if}{/each}
            </p>
          {/if}
          <div class="ds-result-actions">
            <button
              type="button"
              class="verse-mutashabihat-btn ds-button ds-secondary"
              onclick={() => openV2Mut(hit)}
            >
              متشابهات
            </button>
            <a
              class="ds-button ds-secondary ds-result-open"
              href={"/verses/mushaf/#page=" + hit.page1421h + "&ayah=" + hit.verseKey}
              onclick={() => reportOpened(hit)}
            >
              في المصحف
            </a>
          </div>
        </article>
      {/each}
    </div>

    {#if v2Hits.length < v2Total}
      <button
        type="button"
        class="ds-button ds-secondary ds-more"
        disabled={v2LoadingMore}
        onclick={loadMoreV2}
      >
        {v2LoadingMore ? "جارٍ تحميل المزيد…" : "المزيد من النتائج"}
      </button>
    {/if}
  </div>
  {#if v2MutModal}{#key v2MutModal.id}<MutashabihatModal
      verseKey={v2MutModal.verseKey}
      surahName={v2MutModal.surahName}
      numberInSurah={v2MutModal.numberInSurah}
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
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }
  .v2-adv-grid .ds-label,
  .ds-range .ds-label,
  .v2-adv-precision .ds-label {
    margin-block: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .v2-adv-toggles {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 20px;
  }
  .v2-check-label {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    color: var(--color-ink);
    min-height: 44px;
    cursor: pointer;
  }
  .v2-check-label input {
    width: 18px;
    height: 18px;
    accent-color: var(--color-primary);
  }
  .v2-adv-precision {
    padding-top: 10px;
    border-top: 1px solid var(--color-border);
  }
  .v2-precision-hint {
    margin: 6px 0 0;
    font-size: 12.5px;
    color: var(--color-muted);
    line-height: 1.6;
  }
  .v2-adv-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .v2-active-filter-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px 14px;
    margin-bottom: 12px;
    border-radius: 12px;
    background: var(--color-raised);
    border: 1px solid var(--color-border);
    font-size: 13.5px;
    color: var(--color-ink);
  }
  .v2-active-filter-bar .ds-chip {
    min-width: 0;
    min-height: 40px;
    padding: 4px 12px;
    font-size: 13px;
  }
  .v2-searching-note {
    text-align: center;
    padding: 20px 0;
    color: var(--color-muted);
    font-size: 14px;
  }
  .v2-result-head-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .v2-result-icon-btn {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    padding: 10px;
    color: var(--color-muted);
  }
  .v2-result-icon-btn.liked {
    color: var(--color-accent-ink);
  }
  .v2-uthmani-result,
  .v2-uthmani-result mark {
    font-family: "Fathaker-UthmanicHafsV22", var(--font-quran);
  }
  :global(::highlight(fathaker-v2-match)) {
    background-color: color-mix(in srgb, var(--color-accent) 22%, var(--color-accent-soft));
    color: var(--color-accent-ink);
  }
  .v2-uthmani-result mark {
    padding-inline: 0;
    padding-block: 0.04em;
    margin: 0;
    border: 0;
    border-radius: 3px;
    font-size: inherit;
    font-weight: inherit;
    line-height: inherit;
    letter-spacing: normal;
    word-spacing: normal;
    background: color-mix(in srgb, var(--color-accent) 22%, var(--color-accent-soft));
    color: var(--color-accent-ink);
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  @media (max-width: 767px) {
    .v2-adv-grid {
      grid-template-columns: 1fr;
    }
    .v2-adv-actions .ds-button {
      flex: 1 1 auto;
    }
  }
</style>
