<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import "../src/lib/mushaf/mushaf.css";
  import MushafReader from "../src/lib/mushaf/components/MushafReader.svelte";
  import type {
    CanonicalReadingPosition,
    ReaderAyahMeta,
    ReadingMode,
  } from "../src/lib/mushaf/types";
  import type {
    ManifestV2,
    RadioCatalogPackV2,
    SourceAttributionPackV2,
  } from "../src/lib/contracts.v2.generated";
  import {
    DEFAULT_V2_ASSET_CACHE,
    DEFAULT_V2_DB_NAME,
    getPersonal,
    setPersonal,
    type UserPersonalData,
  } from "../src/lib/v2/db.ts";
  import {
    V2OfflineInstaller,
    type InstallerSnapshot,
  } from "../src/lib/v2/installer.ts";
  import {
    createOfflineMushafDataProvider,
    type ExtendedOfflineMushafProvider,
  } from "../src/lib/v2/mushafProvider.ts";
  import type { SearchHitV2, SearchProfileMode } from "../src/lib/v2/search.ts";
  import SearchWorker from "../src/lib/v2/search.worker.ts?worker";

  type TabId = "mushaf" | "search" | "radio" | "sources" | "inspector";

  const ROUTE_TO_TAB: Record<string, TabId> = {
    "/": "mushaf",
    "/مصحف": "mushaf",
    "/بحث": "search",
    "/إذاعات": "radio",
    "/المصادر": "sources",
    "/المكتبة": "inspector",
  };
  const TAB_TO_ROUTE: Record<TabId, string> = {
    mushaf: "/مصحف",
    search: "/بحث",
    radio: "/إذاعات",
    sources: "/المصادر",
    inspector: "/المكتبة",
  };

  function resolveTabFromPath(): TabId {
    if (typeof window === "undefined") return "mushaf";
    let p = window.location.pathname;
    try {
      p = decodeURIComponent(p);
    } catch {
      // keep raw
    }
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    return ROUTE_TO_TAB[p] ?? "mushaf";
  }

  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  const initialPage = Math.max(1, Math.min(604, Number(params.get("page")) || 1));
  const initialMode: ReadingMode = params.get("mode") === "flexible" ? "flexible" : "printed";
  const initialVerseKey = params.get("ayah") || null;
  const channelOverride = params.get("channel") || "channels/private-dev.json";
  const useWebLocks = params.get("locks") !== "0";

  let activeTab = $state<TabId>(resolveTabFromPath());
  let darkTheme = $state(params.get("theme") === "dark");
  let online = $state(typeof navigator !== "undefined" ? navigator.onLine : true);
  let noticeDismissed = $state(false);

  // Reader state
  let readerPage = $state(initialPage);
  let readerMode = $state<ReadingMode>(initialMode);
  let readerVerseKey = $state<string | null>(initialVerseKey);
  let readerKey = $state(0);

  // Offline provider + installer state
  const installer = new V2OfflineInstaller({
    clientMode: "private_development",
    contentBaseUrl: "/content-v2",
    channelPath: channelOverride,
    dbName: DEFAULT_V2_DB_NAME,
    assetCacheName: DEFAULT_V2_ASSET_CACHE,
    serviceWorkerUrl: "/sw-v2.js",
    requireServiceWorkerShell: true,
  });

  let installState = $state<InstallerSnapshot>(installer.getSnapshot());
  let provider = $state<ExtendedOfflineMushafProvider | null>(null);
  let rawManifest = $state<ManifestV2 | null>(null);
  let radioCatalog = $state<RadioCatalogPackV2 | null>(null);
  let attribution = $state<SourceAttributionPackV2 | null>(null);
  let storageEstimate = $state<{ usage: number | null; quota: number | null }>({ usage: null, quota: null });
  let opFeedback = $state<string | null>(null);

  // User-owned personal data (strictly preserved across updates & rollbacks!)
  let favorites = $state<string[]>([]);
  let bookmarks = $state<NonNullable<UserPersonalData["bookmarks"]>>([]);
  let savedPosition = $state<UserPersonalData["readingPosition"] | null>(null);

  // Offline Search Web Worker state
  let searchWorker: Worker | null = null;
  let searchSeq = 0;
  let searchText = $state("");
  let searchProfileMode = $state<SearchProfileMode>("uthmani_folded");
  let searchAlgo = $state("norm-v1");
  let searchSurah = $state<string>("");
  let searchPage1421h = $state<string>("");
  let searchJuz = $state<string>("");
  let searchPhraseId = $state<string>("");
  let searchSajdaOnly = $state(false);
  let searchLoading = $state(false);
  let searchError = $state<string | null>(null);
  let searchTotal = $state(0);
  let searchElapsedMs = $state(0);
  let searchHits = $state<SearchHitV2[]>([]);
  let searchReleaseId = $state<string | null>(null);
  let searchMutStatus = $state<string | null>(null);

  // Radio filter state
  let radioFilterText = $state("");
  let radioCategoryId = $state<number | null>(null);

  let filteredStations = $derived.by(() => {
    if (!radioCatalog) return [];
    const q = radioFilterText.trim();
    const catIds =
      radioCategoryId !== null
        ? new Set(
            radioCatalog.stationCategories
              .filter((sc) => sc.categoryId === radioCategoryId)
              .map((sc) => sc.radioId),
          )
        : null;
    return radioCatalog.stations.filter((st) => {
      if (catIds && !catIds.has(st.id)) return false;
      if (q && !st.name.includes(q)) return false;
      return true;
    });
  });

  function formatBytes(n: number | null | undefined): string {
    if (n === null || n === undefined) return "—";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  }

  function navigateTab(tab: TabId) {
    activeTab = tab;
    const targetPath = TAB_TO_ROUTE[tab];
    if (typeof window !== "undefined" && decodeURIComponent(window.location.pathname) !== targetPath) {
      window.history.pushState({ tab }, "", targetPath);
    }
  }

  async function refreshStorageEstimate() {
    if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate().catch(() => null);
      storageEstimate = {
        usage: est?.usage ?? null,
        quota: est?.quota ?? null,
      };
    }
  }

  async function loadPersonalData() {
    const [favs, bms, pos, theme] = await Promise.all([
      getPersonal<string[]>("favorites", DEFAULT_V2_DB_NAME),
      getPersonal<NonNullable<UserPersonalData["bookmarks"]>>("bookmarks", DEFAULT_V2_DB_NAME),
      getPersonal<UserPersonalData["readingPosition"]>("readingPosition", DEFAULT_V2_DB_NAME),
      getPersonal<string>("theme", DEFAULT_V2_DB_NAME),
    ]);
    favorites = Array.isArray(favs) ? favs : [];
    bookmarks = Array.isArray(bms) ? bms : [];
    savedPosition = pos ?? null;
    if (!params.has("theme") && theme === "dark") darkTheme = true;
  }

  async function hydrateOfflineProvider(forceReload = false) {
    if (!installState.activeReleaseId) return;
    if (provider && !forceReload && (await provider.getPinnedReleaseId().catch(() => null)) === installState.activeReleaseId) {
      return;
    }
    if (provider) {
      await provider.dispose().catch(() => {});
    }
    const next = createOfflineMushafDataProvider({
      dbName: DEFAULT_V2_DB_NAME,
      contentBaseUrl: "/content-v2",
      releaseId: installState.activeReleaseId,
    });
    // Pre-hydrate manifest & navigation so font URLs are immediately bound!
    await next.getManifest();
    await next.getNavigation();
    rawManifest = await next.getRawManifestV2();
    radioCatalog = await next.getRadioCatalog();
    attribution = await next.getSourceAttribution();
    provider = next;
    readerKey += 1;

    // Reload search worker against newly pinned release
    if (searchWorker) {
      searchWorker.postMessage({ kind: "reload", seq: ++searchSeq, dbName: DEFAULT_V2_DB_NAME });
    }
    await refreshStorageEstimate();
  }

  function runOfflineSearch() {
    if (!searchWorker) return;
    searchLoading = true;
    searchError = null;
    const seq = ++searchSeq;
    searchWorker.postMessage({
      kind: "search",
      seq,
      dbName: DEFAULT_V2_DB_NAME,
      releaseId: installState.activeReleaseId ?? undefined,
      query: {
        text: searchText,
        profileMode: searchProfileMode,
        algorithmVersion: searchAlgo,
        surah: searchSurah ? Number(searchSurah) : undefined,
        page1421h: searchPage1421h ? Number(searchPage1421h) : undefined,
        juz: searchJuz ? Number(searchJuz) : undefined,
        phraseId: searchPhraseId ? Number(searchPhraseId) : undefined,
        sajdaOnly: searchSajdaOnly || undefined,
        limit: 60,
      },
    });
  }

  function openSearchHit(hit: SearchHitV2) {
    readerPage = hit.page1421h;
    readerVerseKey = hit.verseKey;
    readerKey += 1;
    navigateTab("mushaf");
  }

  async function handleToggleFavorite(ayah: ReaderAyahMeta) {
    const exists = favorites.includes(ayah.verseKey);
    favorites = exists ? favorites.filter((k) => k !== ayah.verseKey) : [...favorites, ayah.verseKey];
    await setPersonal("favorites", [...favorites], DEFAULT_V2_DB_NAME);
    opFeedback = exists ? `أُزيلت الآية ${ayah.verseKey} من المفضلة` : `حُفظت الآية ${ayah.verseKey} في المفضلة`;
  }

  async function handleSaveBookmark(pos: CanonicalReadingPosition) {
    const entry = {
      verseKey: pos.verseKey || `page:${pos.page}`,
      page: pos.page,
      savedAt: Date.now(),
    };
    bookmarks = [entry, ...bookmarks.filter((b) => b.verseKey !== entry.verseKey)].slice(0, 50);
    await setPersonal("bookmarks", [...bookmarks], DEFAULT_V2_DB_NAME);
    opFeedback = `تم حفظ العلامة المرجعية لصفحة ${pos.page}`;
  }

  async function handlePositionChange(pos: CanonicalReadingPosition) {
    savedPosition = {
      page: pos.page,
      verseKey: pos.verseKey ?? null,
      mode: pos.mode,
      updatedAt: Date.now(),
    };
    await setPersonal("readingPosition", { ...savedPosition }, DEFAULT_V2_DB_NAME);
  }

  async function handleInstallR2Update() {
    opFeedback = "جارٍ التحقق من الإصدار التطويري R2 (تحديث غير نصي لقائمة الإذاعات فقط)...";
    const snap = await installer.installOrUpdate({
      channelPath: "channels/private-dev-r2.json",
      bypassSaveDataCheck: true,
      useWebLocks,
    });
    if (snap.readyOffline) {
      await hydrateOfflineProvider(true);
      opFeedback = `تم التحديث ذريًا إلى ${snap.activeReleaseId} · أُعيد استخدام ${snap.packsReused} حزم (${formatBytes(snap.reusedBytes)}) وتم تنزيل ${formatBytes(snap.downloadedBytes)} فقط.`;
    } else {
      opFeedback = snap.lastError || snap.messageArabic;
    }
  }

  async function handleRollback() {
    opFeedback = "جارٍ التحقق من سلامة الإصدار السابق وتنفيذ الرجوع الآمن...";
    const res = await installer.rollbackToPreviousRelease();
    if (res.ok) {
      await hydrateOfflineProvider(true);
      opFeedback = `تم الرجوع الآمن إلى ${res.activeReleaseId} خلال ${res.durationMs} مللي ثانية مع الحفاظ على بياناتك الشخصية.`;
    } else {
      opFeedback = res.error || "تعذر الرجوع إلى الإصدار السابق.";
    }
  }

  let unsubInstaller: (() => void) | null = null;
  let stopTabObserver: (() => void) | null = null;

  onMount(async () => {
    document.documentElement.setAttribute("data-theme", darkTheme ? "dark" : "light");

    const onOnline = () => (online = true);
    const onOffline = () => (online = false);
    const onPopState = () => (activeTab = resolveTabFromPath());
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("popstate", onPopState);

    searchWorker = new SearchWorker();
    searchWorker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (msg.kind === "result") {
        if (msg.seq !== searchSeq) return;
        searchLoading = false;
        searchTotal = msg.total;
        searchHits = msg.hits;
        searchElapsedMs = msg.elapsedMs;
        searchReleaseId = msg.releaseId;
        searchMutStatus = msg.mutashabihatStatus;
      } else if (msg.kind === "error") {
        searchLoading = false;
        searchError = msg.error || "تعذر تنفيذ البحث دون اتصال";
      }
    };

    await loadPersonalData();

    unsubInstaller = installer.subscribe((snap) => {
      installState = snap;
      if (snap.readyOffline && snap.activeReleaseId) {
        void hydrateOfflineProvider(false);
      }
    });
    stopTabObserver = installer.observeTabs();

    // Expose a clean debug hook for Playwright real-offline & failure qualification tests
    (window as unknown as Record<string, unknown>).__FATHAKER_V2_PREVIEW__ = {
      installer,
      getProvider: () => provider,
      getInstallState: () => installState,
      installChannel: (chPath: string, opts?: { useWebLocks?: boolean }) =>
        installer.installOrUpdate({ channelPath: chPath, bypassSaveDataCheck: true, ...opts }),
      rollback: () => installer.rollbackToPreviousRelease(),
      hydrate: () => hydrateOfflineProvider(true),
      runSearchSync: (query: Record<string, unknown>) =>
        new Promise((resolve, reject) => {
          if (!searchWorker) return reject(new Error("Search worker not ready"));
          const seq = ++searchSeq;
          const handler = (ev: MessageEvent) => {
            if (ev.data?.seq !== seq) return;
            searchWorker?.removeEventListener("message", handler);
            if (ev.data.kind === "error") reject(new Error(ev.data.error));
            else resolve(ev.data);
          };
          searchWorker.addEventListener("message", handler);
          searchWorker.postMessage({
            kind: "search",
            seq,
            dbName: DEFAULT_V2_DB_NAME,
            releaseId: installState.activeReleaseId ?? undefined,
            query,
          });
        }),
    };

    // Reconcile persisted offline state immediately, then automatically install/verify when online
    const current = await installer.reconcile();
    if (current.activeReleaseId) {
      await hydrateOfflineProvider(false);
    }
    if (params.get("autoInstall") !== "0" && (navigator.onLine || !current.readyOffline)) {
      void installer.installOrUpdate({ useWebLocks });
    }

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("popstate", onPopState);
    };
  });

  $effect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", darkTheme ? "dark" : "light");
    }
  });

  onDestroy(() => {
    unsubInstaller?.();
    stopTabObserver?.();
    searchWorker?.terminate();
    void provider?.dispose().catch(() => {});
  });
</script>

<div class="p5-shell" data-theme={darkTheme ? "dark" : "light"} data-install-state={installState.state}>
  <header class="p5-topbar">
    <div class="p5-brand">
      <img src="/brand/favicon-light.svg" alt="فذكر" width="28" height="28" />
      <div>
        <strong>فذكر — المصحف الشريف دون اتصال</strong>
        <span class="p5-dev-badge">معاينة تطويرية خاصة · المرحلة ٥ · schema-v2</span>
      </div>
    </div>

    <nav class="p5-nav" aria-label="التنقل الرئيسي">
      <button type="button" class:active={activeTab === "mushaf"} onclick={() => navigateTab("mushaf")}>المصحف</button>
      <button type="button" class:active={activeTab === "search"} onclick={() => navigateTab("search")}>البحث</button>
      <button type="button" class:active={activeTab === "radio"} onclick={() => navigateTab("radio")}>الإذاعات</button>
      <button type="button" class:active={activeTab === "sources"} onclick={() => navigateTab("sources")}>المصادر</button>
      <button type="button" class:active={activeTab === "inspector"} onclick={() => navigateTab("inspector")}>مراقب التثبيت</button>
    </nav>

    <div class="p5-controls">
      <span class="p5-net-pill" class:offline={!online} data-testid="network-indicator">
        {online ? "متصل" : "وضع عدم الاتصال"}
      </span>
      <button
        type="button"
        class="p5-btn-icon"
        onclick={async () => {
          darkTheme = !darkTheme;
          await setPersonal("theme", darkTheme ? "dark" : "light", DEFAULT_V2_DB_NAME);
        }}
      >
        {darkTheme ? "نهاري" : "ليلي"}
      </button>
    </div>
  </header>

  {#if !noticeDismissed}
    <section
      class="p5-notice"
      class:ready={installState.readyOffline}
      class:warn={installState.state === "interrupted" || installState.state === "verification_failed" || installState.state === "insufficient_storage" || installState.state === "incompatible_release"}
      data-testid="install-notice"
      aria-live="polite"
    >
      <div class="p5-notice-text">
        <span class="p5-status-dot"></span>
        <strong>{installState.messageArabic}</strong>
        {#if installState.activeReleaseId}
          <span class="p5-meta-chip">الإصدار: {installState.activeReleaseId}</span>
        {/if}
        {#if installState.state === "downloading_packs" && installState.totalToDownloadBytes !== null}
          <span class="p5-meta-chip">
            {formatBytes(installState.downloadedBytes)} / {formatBytes(installState.totalToDownloadBytes)}
            ({installState.progressPercent ?? 0}٪)
          </span>
        {/if}
      </div>
      <div class="p5-notice-actions">
        {#if installState.state === "downloading_packs" || installState.state === "checking_manifest"}
          <button type="button" onclick={() => installer.pause()}>إيقاف مؤقت</button>
        {:else if installState.state === "paused" || installState.state === "interrupted" || installState.state === "not_installed"}
          <button type="button" onclick={() => installer.resume()}>استئناف التثبيت</button>
        {/if}
        <button type="button" class="ghost" onclick={() => (noticeDismissed = true)}>إخفاء</button>
      </div>
    </section>
  {/if}

  <main class="p5-main">
    {#if activeTab === "mushaf"}
      {#if provider}
        {#key readerKey}
          <MushafReader
            {provider}
            initialPage={readerPage}
            initialMode={readerMode}
            initialVerseKey={readerVerseKey}
            adapters={{
              onPositionChange: handlePositionChange,
              onSaveBookmark: handleSaveBookmark,
              onToggleFavorite: handleToggleFavorite,
            }}
          />
        {/key}
      {:else}
        <div class="p5-card p5-center" data-testid="reader-loading">
          <h2>جارٍ تجهيز مكتبة المصحف للتشغيل الكامل دون اتصال...</h2>
          <p>{installState.messageArabic}</p>
          {#if installState.progressPercent !== null}
            <progress value={installState.progressPercent} max="100"></progress>
          {/if}
        </div>
      {/if}
    {:else if activeTab === "search"}
      <section class="p5-card" data-testid="offline-search-view">
        <h2>البحث القرآني الشامل دون اتصال (Schema-V2 Web Worker)</h2>
        <form
          class="p5-search-form"
          onsubmit={(e) => {
            e.preventDefault();
            runOfflineSearch();
          }}
        >
          <input
            type="search"
            bind:value={searchText}
            placeholder="ابحث في القرآن الكريم (مثل: بسم الله، الحمد، السماء)..."
            data-testid="search-input"
          />
          <select bind:value={searchProfileMode} data-testid="search-mode">
            <option value="uthmani_folded">بحث عثماني مطوّع (موصى به)</option>
            <option value="uthmani_no_tashkeel">عثماني دون تشكيل</option>
            <option value="legacy_compat">توافق الإملائي السابق</option>
          </select>
          <select bind:value={searchAlgo} data-testid="search-algo">
            <option value="norm-v1">norm-v1 (الافتراضي الموصى به)</option>
            <option value="norm-v2">norm-v2 (تجريبي — اختياري)</option>
          </select>
          <input type="number" min="1" max="114" bind:value={searchSurah} placeholder="السورة (1-114)" />
          <input type="number" min="1" max="604" bind:value={searchPage1421h} placeholder="صفحة ١٤٢١هـ (1-604)" data-testid="search-page" />
          <input type="number" min="1" max="30" bind:value={searchJuz} placeholder="الجزء (1-30)" />
          <input type="number" min="1" bind:value={searchPhraseId} placeholder="متشابه رقم (مثل 50)" data-testid="search-phrase" />
          <label class="p5-check">
            <input type="checkbox" bind:checked={searchSajdaOnly} />
            آيات السجدة فقط
          </label>
          <button type="submit" class="p5-primary-btn" data-testid="search-submit">بحث دون اتصال</button>
        </form>

        {#if searchError}
          <p class="p5-error">{searchError}</p>
        {/if}

        <div class="p5-search-meta" data-testid="search-summary">
          <span>النتائج: <strong>{searchTotal}</strong></span>
          <span>زمن البحث: <strong>{searchElapsedMs} ms</strong></span>
          {#if searchReleaseId}<span>الإصدار المثبّت: <code>{searchReleaseId}</code></span>{/if}
          {#if searchMutStatus}<span>حالة المتشابهات: <code>{searchMutStatus}</code></span>{/if}
        </div>

        <ul class="p5-results" data-testid="search-results">
          {#each searchHits as hit (hit.numberInCorpus)}
            <li>
              <button type="button" class="p5-hit-btn" onclick={() => openSearchHit(hit)}>
                <div class="p5-hit-head">
                  <strong>سورة {hit.surahNameArabic} · الآية {hit.numberInSurah}</strong>
                  <span>صفحة {hit.page1421h} · جزء {hit.juz} · {hit.verseKey}</span>
                </div>
                <p class="p5-hit-text">{hit.displayText}</p>
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {:else if activeTab === "radio"}
      <section class="p5-card" data-testid="offline-radio-view">
        <h2>تصفح دليل الإذاعات القرآنية محليًا</h2>
        {#if radioCatalog}
          <p class="p5-info-banner">{radioCatalog.offlineStreamNotice}</p>
          <div class="p5-radio-meta">
            <span>إصدار الدليل: <strong data-testid="radio-catalog-rev">{radioCatalog.catalogRevision}</strong></span>
            <span>عدد الإذاعات: <strong>{radioCatalog.stations.length}</strong></span>
            <span>التصنيفات: <strong>{radioCatalog.categories.length}</strong></span>
            <span>الوسوم: <strong>{radioCatalog.tags.length}</strong></span>
          </div>
          <div class="p5-radio-filters">
            <input type="search" bind:value={radioFilterText} placeholder="تصفية الإذاعات محليًا..." />
            <button type="button" class:active={radioCategoryId === null} onclick={() => (radioCategoryId = null)}>الكل</button>
            {#each radioCatalog.categories as cat (cat.id)}
              <button type="button" class:active={radioCategoryId === cat.id} onclick={() => (radioCategoryId = cat.id)}>
                {cat.name}
              </button>
            {/each}
          </div>
          <ul class="p5-radio-list">
            {#each filteredStations.slice(0, 60) as st (st.id)}
              <li>
                <strong>{st.name}</strong>
                <span>الترتيب: {st.rank} · البث المباشر يتطلب اتصالًا بالإنترنت</span>
              </li>
            {/each}
          </ul>
        {:else}
          <p>جارٍ تحميل دليل الإذاعات من التخزين المحلي...</p>
        {/if}
      </section>
    {:else if activeTab === "sources"}
      <section class="p5-card" data-testid="offline-sources-view">
        {#if attribution}
          <h2>{attribution.titleArabic}</h2>
          <p>{attribution.summaryArabic}</p>
          <p class="p5-muted">إصدار المحتوى: <code>{attribution.releaseId}</code> · متاح بالكامل دون اتصال.</p>
          <div class="p5-table-wrap">
            <table class="p5-table">
              <thead>
                <tr>
                  <th>المورد</th>
                  <th>المزود / المؤلفون</th>
                  <th>الترخيص والحالة</th>
                  <th>الإسناد والإفصاح</th>
                </tr>
              </thead>
              <tbody>
                {#each attribution.resources as res (res.id)}
                  <tr>
                    <td>
                      <strong>{res.displayNameArabic}</strong>
                      <div class="p5-small">{res.displayName} ({res.versionLabel})</div>
                    </td>
                    <td>{res.originalAuthors}</td>
                    <td>
                      <div>{res.licenseName}</div>
                      <span class="p5-badge" class:ok={res.distributionEligible}>
                        {res.rightsStatus}
                      </span>
                    </td>
                    <td>
                      <div class="p5-small">{res.requiredAttribution}</div>
                      {#if res.modificationDisclosure}
                        <div class="p5-small p5-disclosure">{res.modificationDisclosure}</div>
                      {/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {:else}
          <p>جارٍ تحميل بيانات المصادر والتراخيص...</p>
        {/if}
      </section>
    {:else if activeTab === "inspector"}
      <section class="p5-card" data-testid="install-inspector">
        <h2>مراقب التثبيت التطويري (Phase 5 Dev-Only Inspector)</h2>

        <div class="p5-kpi-grid">
          <div class="p5-kpi">
            <span>حالة التثبيت</span>
            <strong data-testid="insp-state">{installState.state}</strong>
          </div>
          <div class="p5-kpi">
            <span>الإصدار المفعّل</span>
            <strong data-testid="insp-active-release">{installState.activeReleaseId ?? "—"}</strong>
          </div>
          <div class="p5-kpi">
            <span>الإصدار السابق (للرجوع)</span>
            <strong data-testid="insp-prev-release">{installState.previousReleaseId ?? "—"}</strong>
          </div>
          <div class="p5-kpi">
            <span>وضع النشر</span>
            <strong>{installState.publicationMode ?? "—"}</strong>
          </div>
          <div class="p5-kpi">
            <span>حالة غلاف التطبيق (SW)</span>
            <strong>{installState.shellVerified ? "موثّق (Verified)" : "غير موثّق"}</strong>
          </div>
          <div class="p5-kpi">
            <span>تقدير مساحة المتصفح</span>
            <strong>{formatBytes(storageEstimate.usage)} / {formatBytes(storageEstimate.quota)}</strong>
          </div>
        </div>

        <div class="p5-actions-row">
          <button type="button" class="p5-primary-btn" onclick={() => installer.installOrUpdate({ useWebLocks })} data-testid="btn-verify-install">
            فحص وتثبيت الإصدار الحالي
          </button>
          <button type="button" onclick={handleInstallR2Update} data-testid="btn-simulate-r2">
            تحديث ذري إلى الإصدار التطويري R2 (تغيير دليل الإذاعات فقط)
          </button>
          <button type="button" onclick={handleRollback} data-testid="btn-rollback">
            رجوع آمن إلى الإصدار السابق
          </button>
          <button type="button" onclick={() => installer.pause()} data-testid="btn-pause">إيقاف مؤقت</button>
          <button type="button" onclick={() => installer.resume()} data-testid="btn-resume">استئناف</button>
        </div>

        {#if opFeedback}
          <p class="p5-info-banner" data-testid="insp-feedback">{opFeedback}</p>
        {/if}

        <h3>البيانات الشخصية المحفوظة (معزولة عن تحديثات المكتبة)</h3>
        <div class="p5-personal-box" data-testid="insp-personal">
          <span>المفضلة: <strong>{favorites.length}</strong> ({favorites.join(", ") || "لا يوجد"})</span>
          <span>العلامات المرجعية: <strong>{bookmarks.length}</strong></span>
          <span>آخر موضع قراءة: <strong>{savedPosition ? `صفحة ${savedPosition.page} (${savedPosition.mode})` : "—"}</strong></span>
        </div>

        {#if rawManifest}
          <h3>جرد حزم الإصدار المفعّل ({rawManifest.packs.length} حزم · إجمالي غير مضغوط {formatBytes(installState.totalReleaseBytes)})</h3>
          <div class="p5-table-wrap">
            <table class="p5-table" data-testid="insp-packs-table">
              <thead>
                <tr>
                  <th>الحزمة</th>
                  <th>التخزين</th>
                  <th>الحجم غير المضغوط</th>
                  <th>Gzip / Brotli</th>
                  <th>SHA-256 (أول ١٦ حرفًا)</th>
                </tr>
              </thead>
              <tbody>
                {#each rawManifest.packs as p (p.id)}
                  <tr>
                    <td><strong>{p.id}</strong><div class="p5-small">{p.version}</div></td>
                    <td><code>{p.kind}</code></td>
                    <td>{formatBytes(p.totalDecodedBytes)}</td>
                    <td>
                      {formatBytes(p.artifacts.reduce((s, a) => s + (a.compression?.gzip?.bytes ?? a.decodedBytes), 0))}
                      /
                      {formatBytes(p.artifacts.reduce((s, a) => s + (a.compression?.brotli?.bytes ?? a.decodedBytes), 0))}
                    </td>
                    <td><code>{p.packSha256.slice(0, 16)}…</code></td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </section>
    {/if}
  </main>
</div>

<style>
  :global(body) {
    margin: 0;
    font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
    background: var(--p5-bg, #f7f4ec);
    color: var(--p5-fg, #1f2421);
  }
  .p5-shell {
    --p5-bg: #f7f4ec;
    --p5-surface: #ffffff;
    --p5-border: #dfd8c7;
    --p5-fg: #1f2421;
    --p5-muted: #5a625d;
    --p5-accent: #1d5b4c;
    --p5-accent-soft: #e6f2ee;
    min-height: 100vh;
    background: var(--p5-bg);
    color: var(--p5-fg);
  }
  .p5-shell[data-theme="dark"] {
    --p5-bg: #121614;
    --p5-surface: #1b211e;
    --p5-border: #2e3833;
    --p5-fg: #ecebe4;
    --p5-muted: #a2aba6;
    --p5-accent: #4aa38b;
    --p5-accent-soft: #1b312a;
  }
  .p5-topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 18px;
    background: var(--p5-surface);
    border-bottom: 1px solid var(--p5-border);
  }
  .p5-brand {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .p5-dev-badge {
    display: block;
    font-size: 11px;
    color: var(--p5-muted);
  }
  .p5-nav {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .p5-nav button,
  .p5-btn-icon,
  .p5-notice-actions button,
  .p5-actions-row button,
  .p5-radio-filters button {
    border: 1px solid var(--p5-border);
    background: var(--p5-surface);
    color: var(--p5-fg);
    border-radius: 8px;
    padding: 7px 12px;
    cursor: pointer;
    font-size: 13px;
  }
  .p5-nav button.active,
  .p5-primary-btn,
  .p5-radio-filters button.active {
    background: var(--p5-accent);
    color: #fff;
    border-color: var(--p5-accent);
  }
  .p5-controls {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .p5-net-pill {
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--p5-accent-soft);
    color: var(--p5-accent);
    font-weight: 600;
  }
  .p5-net-pill.offline {
    background: #f5e6cc;
    color: #8a4b08;
  }
  .p5-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 18px;
    background: var(--p5-accent-soft);
    border-bottom: 1px solid var(--p5-border);
    font-size: 13px;
  }
  .p5-notice.warn {
    background: #fdecec;
    color: #7d1f1f;
  }
  .p5-notice-text {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .p5-meta-chip {
    font-size: 12px;
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--p5-surface);
    border: 1px solid var(--p5-border);
  }
  .p5-main {
    max-width: 1120px;
    margin: 16px auto;
    padding: 0 14px 40px;
  }
  .p5-card {
    background: var(--p5-surface);
    border: 1px solid var(--p5-border);
    border-radius: 12px;
    padding: 18px;
  }
  .p5-center {
    text-align: center;
    padding: 40px 20px;
  }
  .p5-search-form {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .p5-search-form input,
  .p5-search-form select,
  .p5-radio-filters input {
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--p5-border);
    background: var(--p5-bg);
    color: var(--p5-fg);
    font-size: 14px;
  }
  .p5-search-meta,
  .p5-radio-meta,
  .p5-personal-box {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    padding: 10px 12px;
    background: var(--p5-bg);
    border-radius: 8px;
    margin-bottom: 12px;
    font-size: 13px;
  }
  .p5-results,
  .p5-radio-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 8px;
  }
  .p5-hit-btn {
    width: 100%;
    text-align: right;
    background: var(--p5-bg);
    border: 1px solid var(--p5-border);
    border-radius: 8px;
    padding: 10px 12px;
    cursor: pointer;
    color: var(--p5-fg);
  }
  .p5-hit-head {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    color: var(--p5-muted);
    margin-bottom: 6px;
  }
  .p5-hit-text {
    margin: 0;
    font-size: 19px;
    line-height: 1.9;
  }
  .p5-info-banner {
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--p5-accent-soft);
    border: 1px solid var(--p5-border);
    font-size: 13px;
  }
  .p5-kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .p5-kpi {
    padding: 10px 12px;
    border: 1px solid var(--p5-border);
    border-radius: 8px;
    background: var(--p5-bg);
  }
  .p5-kpi span {
    display: block;
    font-size: 12px;
    color: var(--p5-muted);
  }
  .p5-actions-row,
  .p5-radio-filters {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 14px;
  }
  .p5-table-wrap {
    overflow-x: auto;
  }
  .p5-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  .p5-table th,
  .p5-table td {
    border-bottom: 1px solid var(--p5-border);
    padding: 8px;
    text-align: right;
    vertical-align: top;
  }
  .p5-small {
    font-size: 12px;
    color: var(--p5-muted);
  }
  .p5-disclosure {
    margin-top: 4px;
    color: var(--p5-accent);
  }
  .p5-badge {
    display: inline-block;
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    background: #f5e6cc;
    color: #8a4b08;
  }
  .p5-badge.ok {
    background: var(--p5-accent-soft);
    color: var(--p5-accent);
  }
  .p5-radio-list li {
    padding: 10px 12px;
    border: 1px solid var(--p5-border);
    border-radius: 8px;
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
  }
</style>
