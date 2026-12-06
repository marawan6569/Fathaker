<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import AudioPlayer from "../lib/AudioPlayer.svelte";
  import {
    refresh,
    state as offline,
    pause,
    resume,
    observeTabs,
  } from "../lib/offline";
  import { preference, read } from "../lib/db";
  import { catalog } from "../lib/catalog";
  import NavLinks from "../lib/ui/NavLinks.svelte";
  import "./shell.css";
  let theme = $state("system");
  let systemDark = $state(false);
  let dark = $derived(theme === "dark" || (theme === "system" && systemDark));
  $effect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  });
  let { children } = $props();

  function apply(value: string) {
    theme = value;
  }
  function choose(value: string) {
    apply(value);
    void preference("theme", value);
    try {
      localStorage.setItem("fathaker-theme", value);
    } catch {
      /* IndexedDB also stores this preference. */
    }
  }
  onMount(() => {
    function storage(e: StorageEvent) {
      if (e.key === "fathaker-theme") apply(e.newValue ?? "system");
    }
    window.addEventListener("storage", storage);
    void read<string>("personal", "theme")
      .then((value) =>
        apply(localStorage.getItem("fathaker-theme") ?? value ?? "system"),
      )
      .catch(() => {});
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const updateScheme = () => (systemDark = scheme.matches);
    updateScheme();
    scheme.addEventListener("change", updateScheme);
    const stop = observeTabs();
    const timer = setTimeout(refresh, 50);
    window.addEventListener("online", refresh);
    return () => {
      stop();
      window.removeEventListener("storage", storage);
      scheme.removeEventListener("change", updateScheme);
      clearTimeout(timer);
      window.removeEventListener("online", refresh);
    };
  });
</script>

<svelte:head>
  <link rel="stylesheet" href="/brand/pages/bootstrap.rtl.min.css" />
  <link rel="stylesheet" href="/brand/pages/radios.css" />
  {#if page.url.pathname.includes("/verses/")}
    {#if page.url.pathname.includes("/mushaf/")}<link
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
<header class="site-header">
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
          {#each $catalog?.navigation.filter(l=>l.type==="0") ?? [] as link}
            <a href={link.href}>{link.name}</a>
          {/each}
          <a href="/المكتبة/">المكتبة</a>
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
<main id="main-content" tabindex="-1">{@render children()}</main>
<nav class="mobile-navigation" aria-label="التنقل الرئيسي للجوال">
  <NavLinks />
</nav>
<footer class="footer">
  <div class="container">
    <div class="footer-logo">
      <img
        class="logo-light"
        src="/brand/logo-light.svg"
        alt="فذكر"
        width="144"
        height="56"
      /><img
        class="logo-dark"
        src="/brand/logo-dark.svg"
        alt="فذكر"
        width="144"
        height="56"
      />
    </div>
    <div class="footer-text">
      <p>
        موقع فذكر هو موقع عربي يقدم محتوى إسلامي شامل في شتى المجالات، نسعى لنشر
        الفائدة والمعرفة للجميع.
      </p>
      <p>
        نحن نعمل على تطوير وتحسين الموقع باستمرار، لذا نشجعكم على الاتصال بنا
        إذا كان لديك أي اقتراحات.
      </p>
      <p>اللهم اغفر لجدي وجدتي وارحمهما 🤲</p>
    </div>
    <div class="library">
      <span
        role="status"
        id="status"
        data-ready={$offline.ready}
        data-version={$offline.version}>{$offline.message}</span
      >
      <button onclick={pause}>إيقاف التنزيل</button><button onclick={resume}
        >استئناف</button
      >
    </div>
    <label
      >المظهر <select
        value={theme}
        onchange={(e) => {
          choose(e.currentTarget.value);
        }}
        ><option value="system">النظام</option><option value="light"
          >فاتح</option
        ><option value="dark">داكن</option></select
      ></label
    >
    <p class="footer-text">
      جميع الحقوق محفوظة © {new Date().getFullYear()} - موقع فذكر
    </p>
    <div class="footer-menu">
      {#each $catalog?.navigation.filter(l=>l.type==="1" || l.type==="2") ?? [] as link}
        <a href={link.href} target={link.href.startsWith("https:") ? "_blank" : undefined} rel="noopener noreferrer">{link.name}</a>
      {/each}
    </div>
    <AudioPlayer />
  </div>
</footer>
