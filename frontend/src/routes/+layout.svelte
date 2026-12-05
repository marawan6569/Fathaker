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
  import "./shell.css";
  let { children } = $props();
  let theme = $state("system");
  function apply(value: string) {
    theme = value;
    document.documentElement.dataset.theme = value;
  }
  onMount(() => {
    void read<string>("personal", "theme")
      .then((value) => apply(value ?? "system"))
      .catch(() => {});
    const stop = observeTabs();
    const timer = setTimeout(refresh, 50);
    window.addEventListener("online", refresh);
    return () => {
      stop();
      clearTimeout(timer);
      window.removeEventListener("online", refresh);
    };
  });
</script>

<svelte:head>
  <link rel="stylesheet" href="/brand/tokens.css" />
  <link rel="canonical" href={"https://fathaker.com" + page.url.pathname} />
  <meta name="description" content="مكتبة فذكر للقراءة والبحث دون اتصال" />
</svelte:head>
<header>
  <a href="/" aria-label="فذكر"
    ><img
      class="light-logo"
      src="/brand/logo-light.svg"
      alt="فذكر"
      width="110"
      height="46"
    /><img
      class="dark-logo"
      src="/brand/logo-dark.svg"
      alt="فذكر"
      width="110"
      height="46"
    /></a
  >
  <nav aria-label="التنقل الرئيسي">
    <a href="/verses/mushaf/">المصحف</a><a href="/verses/search/">البحث</a><a
      href="/radio/">الإذاعات</a
    ><a href="/المكتبة/">المكتبة</a>
  </nav>
</header>
<main>{@render children()}</main>
<footer>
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
        apply(e.currentTarget.value);
        void preference("theme", theme);
      }}
      ><option value="system">النظام</option><option value="light">فاتح</option
      ><option value="dark">داكن</option></select
    ></label
  >
  <AudioPlayer />
</footer>
