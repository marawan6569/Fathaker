<script lang="ts">
  import { onMount } from "svelte";
  import { read } from "../lib/db";
  import { digits } from "../lib/reader";
  import { catalog } from "../lib/catalog";
  import { favorites, loadFavorites } from "../lib/stations";
  import { state as offline } from "../lib/offline";
  import { installApp, installPrompt } from "../lib/pwa";
  import {
    IS_V2_PRODUCT,
    v2Navigation,
    v2Personal,
  } from "../lib/v2/runtime";
  let { data } = $props();
  let saved = $state<number>();
  let selected = $derived($catalog?.data.stations.filter(s => $favorites.includes(s.id)).slice(0,3) ?? []);
  $effect(() => { if ($catalog) void loadFavorites($catalog.data.stations); });
  onMount(() => {
    if (!IS_V2_PRODUCT) {
      void read<number>("personal","reading-page").then(value => {
        const n = value ?? Number(localStorage.getItem("fathaker-reading-page"));
        if (Number.isInteger(n) && n >= 1 && n <= 604) saved = n;
      });
    }
  });
  let resumePage = $derived(
    IS_V2_PRODUCT ? $v2Personal.readingPosition?.page : saved,
  );
  let resumeHref = $derived.by(() => {
    if (!IS_V2_PRODUCT) {
      return saved ? "/verses/mushaf/#page=" + saved : "/verses/mushaf/";
    }
    const pos = $v2Personal.readingPosition;
    if (!pos) return "/verses/mushaf/";
    const params = new URLSearchParams();
    params.set("page", String(pos.page));
    if (pos.verseKey) params.set("ayah", pos.verseKey);
    if (pos.mode === "flexible") params.set("mode", "flexible");
    return "/verses/mushaf/#" + params.toString();
  });
  function formatArabicVerseRef(vk: string): string {
    const [sPart, aPart] = vk.split(":");
    const sNum = Number(sPart);
    const aNum = Number(aPart);
    const sName = $v2Navigation?.surahs.find((s) => s.number === sNum)?.nameArabic;
    if (sName && Number.isInteger(aNum) && aNum > 0) {
      return `سورة ${sName} · الآية ${digits(aNum)}`;
    }
    return sName ? `سورة ${sName}` : vk;
  }
</script>
<svelte:head><title>فذكر | المصحف والبحث وإذاعات القرآن الكريم</title></svelte:head>
<div class="brand-container home">
  <section class="home-hero">
    <div class="home-hero-copy">
      <div class="home-hero-head">
        <h1>القرآن الكريم</h1>
        <img class="hero-mark hero-mark-mobile" src="/brand/favicon-light.svg" alt="" width="52" height="52" />
      </div>
      <p>اقرأ المصحف، وابحث في الآيات، وتدبّر المتشابهات.</p>
      <a class="reader-action" href={resumeHref} data-testid="home-resume-link">
        <i class="ds-icon ds-icon-book"></i><span>{resumePage ? "متابعة القراءة · صفحة " + digits(resumePage) : "فتح المصحف"}</span>
      </a>
    </div>
    <img class="hero-mark hero-mark-desktop" src="/brand/favicon-light.svg" alt="" width="188" height="188" />
  </section>
  <div class="home-tools">
    <a href="/verses/search/"><i class="ds-icon ds-icon-search"></i><div><h2>البحث في القرآن</h2><p>ابحث بالكلمة أو العبارة وانتقل إلى موضع الآية.</p></div></a>
    <a href="/radio/"><i class="ds-icon ds-icon-radio"></i><div><h2>إذاعات القرآن الكريم</h2><p>استمع إلى البث المباشر واختر إذاعاتك المفضلة.</p></div></a>
  </div>
  {#if IS_V2_PRODUCT}
    <div class="home-quick-links">
      <a href="/verses/mutashabihat/"><i class="fa-clone" aria-hidden="true"></i><span>المتشابهات القرآنية</span></a>
      <a href="/المكتبة/"><i class="fa-bookmark" aria-hidden="true"></i><span>المفضلة والعلامات المرجعية</span></a>
    </div>
  {/if}
  {#if IS_V2_PRODUCT && ($v2Personal.favoriteAyahs.length > 0 || $v2Personal.bookmarks.length > 0)}
    <section class="stations-home" data-testid="home-saved-ayahs">
      <div class="section-heading">
        <h2>المفضلة والعلامات المرجعية</h2>
        <a href="/المكتبة/">إدارة الكل</a>
      </div>
      <div class="station-links">
        {#each $v2Personal.bookmarks.slice(0, 3) as bm (bm.verseKey)}
          {@const isAyahBm = bm.verseKey.includes(":") && !bm.verseKey.startsWith("page:")}
          <a href={"/verses/mushaf/#page=" + bm.page + (isAyahBm ? "&ayah=" + bm.verseKey : "")}>
            <span class="station-icon"><i class="fa-bookmark"></i></span>
            <strong>{isAyahBm ? formatArabicVerseRef(bm.verseKey) : (bm.surahName ? `سورة ${bm.surahName} · صفحة ${digits(bm.page)}` : `صفحة ${digits(bm.page)}`)}</strong>
            <i class="fa-chevron-left"></i>
          </a>
        {/each}
        {#each $v2Personal.favoriteAyahs.slice(0, Math.max(0, 3 - $v2Personal.bookmarks.length)) as vk (vk)}
          {@const p = $v2Navigation?.ayahToPage[vk] ?? 1}
          <a href={"/verses/mushaf/#page=" + p + "&ayah=" + vk}>
            <span class="station-icon"><i class="fa-heart"></i></span>
            <strong>{formatArabicVerseRef(vk)}</strong>
            <i class="fa-chevron-left"></i>
          </a>
        {/each}
      </div>
    </section>
  {/if}
  {#if data.featured.length}
    <section class="stations-home"><div class="section-heading"><h2>{selected.length ? "إذاعاتك المفضلة" : "إذاعات مختارة"}</h2><a href="/radio/">جميع الإذاعات</a></div>
      <div class="station-links">
      {#each selected.length ? selected : data.featured as station}
        {@const match = $catalog?.data.stations.find(s => s.slug === station.slug)}
        <a href={"/radio/" + encodeURIComponent(station.slug) + "/"}>
          {#if match && $catalog?.media.stations[match.id]?.thumb}
            <img width="54" height="54" alt="" src={$catalog.media.stations[match.id].thumb}/>
          {:else}<span class="station-icon"><i class="ds-icon ds-icon-radio"></i></span>{/if}
          <strong>{station.name}</strong><i class="fa-chevron-left"></i>
        </a>
      {/each}
      </div>
    </section>
  {/if}
  <div class="home-library"><a href="/المكتبة/"><i class="fa-layer-group"></i> المكتبة دون اتصال</a><span>{$offline.message}</span>
    {#if IS_V2_PRODUCT}<a href="/المصادر/">المصادر والتراخيص</a>{/if}
    {#if $installPrompt}<button onclick={() => $installPrompt && installApp($installPrompt)}>تثبيت فذكر</button>{/if}
  </div>
</div>
<style>
.home{padding-block:clamp(16px,4vw,48px)}
.home-hero{display:flex;align-items:center;justify-content:space-between;gap:2rem;padding:clamp(20px,5vw,64px);background:var(--color-raised);border:1px solid var(--color-border);border-radius:24px}
.home-hero-copy{flex:1;min-width:0}
.home-hero-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.home h1{font-size:clamp(26px,4vw,54px);font-weight:750;line-height:1.4;margin:0}
.home-hero p,.home-tools p{color:var(--color-muted)}
.hero-mark{width:clamp(100px,18vw,200px);height:auto;opacity:.84}
.hero-mark-mobile{display:none;width:48px;height:48px;flex-shrink:0}
.reader-action{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:48px;background:var(--color-primary);color:var(--color-on-primary);padding:10px 22px;border-radius:12px;text-decoration:none;font-weight:650;white-space:nowrap}
.home-tools,.station-links{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-block:20px}
.home-tools>a,.station-links>a{display:flex;align-items:center;gap:16px;padding:20px;background:var(--color-surface);border:1px solid var(--color-border);border-radius:16px;color:var(--color-ink);text-decoration:none;transition:border-color var(--motion-fast),background var(--motion-fast)}
.home-tools>a:hover,.station-links>a:hover{border-color:var(--color-primary);background:var(--color-raised)}
.home-tools i{color:var(--color-primary)}
.home-quick-links{display:flex;flex-wrap:wrap;gap:10px;margin-top:-6px;margin-bottom:20px}
.home-quick-links a{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:8px 16px;border-radius:999px;background:var(--color-surface);border:1px solid var(--color-border);color:var(--color-ink);text-decoration:none;font-size:14px;font-weight:600;transition:border-color var(--motion-fast),color var(--motion-fast)}
.home-quick-links a:hover{border-color:var(--color-primary);color:var(--color-primary)}
.home-quick-links i{color:var(--color-primary);width:16px;height:16px;flex:0 0 16px;mask-size:16px;-webkit-mask-size:16px}
.home h2{font-size:clamp(18px,2vw,24px);margin:0;line-height:1.6}
.home-tools p{margin:4px 0 0;font-size:14px}
.stations-home{margin-block:24px}
.section-heading,.home-library{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.section-heading a{display:inline-flex;align-items:center;min-height:44px;padding-inline:8px;border-radius:8px;font-weight:600}
.station-links{grid-template-columns:repeat(3,minmax(0,1fr));margin-top:12px}
.station-icon{width:54px;height:54px;flex:none;background:var(--color-raised);border-radius:10px;display:grid;place-items:center;color:var(--color-primary)}.station-links .station-icon i{margin:0;width:24px}.station-links a{padding:12px}.station-links img{object-fit:cover;border-radius:10px}.station-links i{margin-inline-start:auto;width:16px}
.home-library{justify-content:start;padding-block:12px;border-top:1px solid var(--color-border);color:var(--color-muted);font-size:14px}
.home-library a{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding-inline:4px}
@media(max-width:680px){.home-tools,.station-links{grid-template-columns:1fr;gap:8px}.home-hero{padding:18px;border-radius:20px;gap:0}.home-hero p{margin:8px 0 14px;font-size:14px}.hero-mark-desktop{display:none}.hero-mark-mobile{display:block}.reader-action{width:100%;font-size:14.5px;padding-inline:14px}.home-tools>a{padding:14px}.home-quick-links{margin-top:0;gap:8px}.home-quick-links a{flex:1 1 auto;justify-content:center}.stations-home{margin-block:20px}}
</style>
