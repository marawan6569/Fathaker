<script lang="ts">
  import { onMount } from "svelte";
  import { afterNavigate, beforeNavigate, goto, onNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import AudioPlayer from "../lib/AudioPlayer.svelte";
  import { installBackNavigation, recordAppRoute } from "../lib/backNavigation";
  import {
    refresh,
    state as offline,
    observeTabs,
  } from "../lib/offline";
  import { preference, read } from "../lib/db";
  import { catalog, staticNavigation } from "../lib/catalog";
  import NavLinks from "../lib/ui/NavLinks.svelte";
  import BrandInfo from "../lib/ui/BrandInfo.svelte";
  import LibraryNotice from "../lib/ui/LibraryNotice.svelte";
  import AnalyticsNotice from "../lib/ui/AnalyticsNotice.svelte";
  import { enterPage, permit, track } from "../lib/analytics";
  import { observeApp } from "../lib/analytics/observe";
  import { android } from "../lib/platform";
  import { observeInstall } from "../lib/pwa";
  import { observePopovers, closePopovers } from "../lib/popovers";
  import {
    getV2Theme,
    IS_PRIVATE_PREVIEW,
    IS_V2_PRODUCT,
    setV2Theme,
  } from "../lib/v2/runtime";
  import "./shell.css";
  // Events belong to the page they happen on. The next one starts just before it is drawn.
  enterPage(page.route.id);
  let consented = permit();
  beforeNavigate(() => void (consented = permit()));
  onNavigate(({ to }) => void enterPage(to?.route.id));
  afterNavigate(({ from, to }) => {
    closePopovers();
    // The Mushaf changes its fragment with every page. That is not another page view.
    if (from?.url.pathname !== to?.url.pathname) track("page_view", {}, { permit: consented });
    recordAppRoute(page.url.pathname);
    if (typeof document !== "undefined" && !page.url.pathname.includes("/verses/mushaf/")) {
      document.documentElement.classList.remove("mushaf-immersive", "mushaf-chrome-visible");
      if (native) {
        void android()?.Plugins?.FathakerDevice?.immersive?.({ enabled: false, dark });
      }
    }
  });
  let native = $state(false);
  let analytics = $state(false);
  let theme = $state("system");
  let systemDark = $state(false);
  let dark = $derived(theme === "dark" || (theme === "system" && systemDark));
  $effect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    if (native) void android()?.Plugins?.FathakerDevice?.systemBars?.({ dark });
  });
  let { children } = $props();

  function apply(value: string) {
    theme = value;
  }
  function choose(value: string) {
    apply(value);
    if (IS_V2_PRODUCT) void setV2Theme(value);
    else void preference("theme", value);
    try {
      localStorage.setItem("fathaker-theme", value);
      window.dispatchEvent(new StorageEvent("storage",{key:"fathaker-theme",newValue:value}));
    } catch {
      /* IndexedDB also stores this preference. */
    }
  }
  onMount(() => {
    native = !!android();
    document.documentElement.classList.toggle("native-app",native);
    const stopInstall = native ? () => {} : observeInstall();
    function storage(e: StorageEvent) {
      if (e.key === "fathaker-theme") apply(e.newValue ?? "system");
    }
    window.addEventListener("storage", storage);
    void (IS_V2_PRODUCT ? getV2Theme() : read<string>("personal", "theme"))
      .then((value) =>
        apply(localStorage.getItem("fathaker-theme") ?? value ?? "system"),
      )
      .catch(() => {});
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const updateScheme = () => (systemDark = scheme.matches);
    updateScheme();
    scheme.addEventListener("change", updateScheme);
    const stop = observeTabs();
    const usage = observeApp();
    analytics = usage.available;
    const stopPopovers = observePopovers();
    const stopBackNav = installBackNavigation(() => goto("/", { replaceState: true }));
    const timer = setTimeout(refresh, 50);
    window.addEventListener("online", refresh);
    const connection = (navigator as Navigator & {connection?: EventTarget}).connection;
    connection?.addEventListener?.("change", refresh);
    const syncResume = () => {
      if (!document.hidden && native) {
        void android()?.Plugins?.FathakerDevice?.systemBars?.({ dark });
        void android()?.Plugins?.FathakerDevice?.keyboard?.().then((k) => {
          document.documentElement.classList.toggle("ime-open", !!k?.visible);
        }).catch(() => {});
      }
    };
    const device = android()?.Plugins?.FathakerDevice;
    let keyboardHandle: { remove(): Promise<void> } | undefined;
    if (native && device) {
      const setIme = (visible: boolean) => document.documentElement.classList.toggle("ime-open", !!visible);
      void device.keyboard?.().then((k) => setIme(!!k?.visible)).catch(() => {});
      void Promise.resolve(device.addListener?.("keyboard", (k) => setIme(!!k?.visible)))
        .then((h) => { keyboardHandle = h; })
        .catch(() => {});
    }
    const syncImeResize = () => {
      if (native) {
        void device?.keyboard?.().then((k) => {
          document.documentElement.classList.toggle("ime-open", !!k?.visible);
        }).catch(() => {});
      }
    };
    window.addEventListener("resize", syncImeResize);
    window.addEventListener("orientationchange", syncImeResize);
    document.addEventListener("visibilitychange", syncResume);
    return () => {
      stop();
      usage.stop();
      stopPopovers();
      stopBackNav();
      stopInstall();
      void keyboardHandle?.remove?.();
      document.documentElement.classList.remove("ime-open");
      window.removeEventListener("resize", syncImeResize);
      window.removeEventListener("orientationchange", syncImeResize);
      document.removeEventListener("visibilitychange", syncResume);
      window.removeEventListener("storage", storage);
      scheme.removeEventListener("change", updateScheme);
      clearTimeout(timer);
      window.removeEventListener("online", refresh);
      connection?.removeEventListener?.("change", refresh);
    };
  });
</script>

<svelte:head>
  <link rel="stylesheet" href="/brand/pages/bootstrap.rtl.min.css" />
  <link rel="stylesheet" href="/brand/pages/radios.css" />
  {#if page.url.pathname.includes("/verses/")}
    {#if !IS_V2_PRODUCT && page.url.pathname.includes("/mushaf/")}<link
        rel="stylesheet"
        href="/brand/pages/mushaf.css"
      />{/if}
    <link rel="stylesheet" href="/brand/pages/quran_search.css" />
  {:else if page.url.pathname.startsWith("/radio/") && page.url.pathname !== "/radio/"}
    <link rel="stylesheet" href="/brand/pages/radio_detail.css" />
  {/if}
  <link rel="stylesheet" href="/brand/tokens.css" /><link
    rel="stylesheet"
    href="/brand/system.css"
  /><link rel="stylesheet" href="/brand/icons.css" /><link
    rel="stylesheet"
    href="/brand/controls.css"
  />
  <link rel="canonical" href={"https://fathaker.com" + page.url.pathname} />
  <meta name="description" content="مكتبة فذكر للقراءة والبحث دون اتصال" />
</svelte:head>
<a class="skip-link" href="#main-content">انتقل إلى المحتوى</a>
<header class="site-header" class:native>
  <div class="brand-container header-inner">
    <a class="brand-logo" href="/" aria-label="فذكر — الرئيسية"
      ><img
        class="logo-light"
        src="/brand/logo-light.svg"
        alt="فذكر"
        width="164"
        height="64"
      /><img
        class="logo-dark"
        src="/brand/logo-dark.svg"
        alt="فذكر"
        width="164"
        height="64"
      /></a
    >
    <nav class="primary-navigation" aria-label="التنقل الرئيسي">
      <NavLinks />
    </nav>
    <div class="header-actions">
      <details class="extra-navigation">
        <summary aria-label="روابط إضافية">⋯</summary>
        <div class="extra-navigation-panel">
          {#each ($catalog?.navigation ?? staticNavigation).filter(l=>l.type==="0") ?? [] as link}
            <a href={link.href}>{link.name}</a>
          {/each}
          <a href="/verses/mutashabihat/">المتشابهات</a>
          <a href="/المصادر/">المصادر والتراخيص</a>
          <a href="/الخصوصية/">سياسة الخصوصية</a>
          <a href="/المكتبة/">الإعدادات والمكتبة</a>
        </div>
      </details>
      <button
        class="theme-toggle"
        aria-label={dark ? "تفعيل الوضع الفاتح" : "تفعيل الوضع الداكن"}
        aria-pressed={dark}
        onclick={() => {
          choose(dark ? "light" : "dark");
        }}
        ><svg class="theme-moon" viewBox="0 0 24 24" aria-hidden="true"
          ><path
            d="M20.5 13.1A8.6 8.6 0 0 1 10.9 3.5a8.6 8.6 0 1 0 9.6 9.6Z"
          /></svg
        ><svg class="theme-sun" viewBox="0 0 24 24" aria-hidden="true"
          ><circle cx="12" cy="12" r="4" /><path
            d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"
          /></svg
        ></button
      >
    </div>
  </div>
</header>
<LibraryNotice />
{#if analytics}<AnalyticsNotice />{/if}
<main id="main-content" tabindex="-1">{@render children()}</main>
<nav class="mobile-navigation" class:native aria-label="التنقل الرئيسي للجوال">
  {#if native}<a href="/" class="brand-nav-link" class:active={page.url.pathname === "/"} aria-current={page.url.pathname === "/" ? "page" : undefined}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 4.5 10v9.5a1 1 0 0 0 1 1h4.5v-6h4v6h4.5a1 1 0 0 0 1-1V10L12 3.5Z"/></svg><span>الرئيسية</span></a>{/if}
  <NavLinks />
  {#if native}<a href="/المكتبة/" class="brand-nav-link" class:active={decodeURI(page.url.pathname) === "/المكتبة/"} aria-current={decodeURI(page.url.pathname) === "/المكتبة/" ? "page" : undefined}><i class="ds-icon ds-icon-settings"></i><span>المزيد</span></a>{/if}
</nav>
{#if !native}<footer class="footer"><BrandInfo /></footer>{/if}
<AudioPlayer />
