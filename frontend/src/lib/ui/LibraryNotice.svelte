<script lang="ts">
  import { onMount } from "svelte";
  import { state as offline, pause, resume } from "../offline";
  import { page } from "$app/state";
  let dismissed = $state("");
  let complete = $state("");
  let mounted = $state(false);
  let success = $state(false);
  const key = $derived(["preparing","downloading"].includes($offline.phase) ? "install" : $offline.phase);
  onMount(() => {
    try {
      dismissed = localStorage.getItem("library-notice-hidden") || "";
      complete = localStorage.getItem("library-notice-ready") || "";
    } catch { /* The notice still works in memory. */ }
    mounted = true;
  });
  function persist(key: string, value: string) {
    try { localStorage.setItem(key, value); } catch { /* In-memory fallback. */ }
  }
  function dismiss() {
    dismissed = key;
    persist("library-notice-hidden", key);
    success = false;
  }
  $effect(() => {
    if (mounted && $offline.phase === "ready" && $offline.version !== complete) {
      complete = $offline.version;
      persist("library-notice-ready", complete);
      success = true;
    }
  });
  $effect(() => {
    if (!success) return;
    const timer = setTimeout(() => success = false, 4500);
    return () => clearTimeout(timer);
  });
</script>
<span class="visually-hidden" id="status" data-phase={$offline.phase} data-ready={$offline.ready} data-version={$offline.version}>{$offline.message}</span>
{#if mounted && decodeURI(page.url.pathname) !== "/المكتبة/" && ($offline.phase === "ready" ? success : dismissed !== key && !($offline.phase === "preparing" && complete))}
  <section class="library-notice" aria-label="المكتبة دون اتصال">
    <div><strong>المكتبة دون اتصال</strong><p role="status">{$offline.message}</p>
      {#if $offline.phase === "downloading"}<progress max="100" value={$offline.progress} aria-label="تقدم تنزيل المكتبة"></progress>{/if}
    </div>
    <div class="notice-actions">
      {#if ["preparing","downloading"].includes($offline.phase)}<button onclick={pause}>إيقاف التنزيل</button>
      {:else if ["paused","interrupted"].includes($offline.phase)}<button onclick={resume}>استئناف</button>{/if}
      <a href="/المكتبة/">الإعدادات</a>
      <button aria-label="إغلاق الإشعار" onclick={dismiss}>×</button>
    </div>
  </section>
{/if}
