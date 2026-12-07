<script lang="ts">
  import { onMount } from "svelte";
  import { state as offline, pause, resume } from "../../lib/offline";
  import { preference } from "../../lib/db";
  import { android } from "../../lib/platform";
  import BrandInfo from "../../lib/ui/BrandInfo.svelte";
  import { installPrompt, installApp, iosInstructions } from "../../lib/pwa";
  let theme = $state("system");
  let native = $state(false);
  let used = $state(0);
  const themes = [
    ["system", "النظام"],
    ["light", "فاتح"],
    ["dark", "داكن"],
  ] as const;
  onMount(() => {
    native = !!android();
    theme = localStorage.getItem("fathaker-theme") ?? "system";
    const syncTheme = (event: StorageEvent) => {
      if (event.key === "fathaker-theme") theme = event.newValue ?? "system";
    };
    window.addEventListener("storage", syncTheme);
    void navigator.storage?.estimate().then((s) => (used = Math.round((s.usage ?? 0) / 1048576)));
    return () => window.removeEventListener("storage", syncTheme);
  });
  function changeTheme(value: string) {
    theme = value;
    localStorage.setItem("fathaker-theme", value);
    window.dispatchEvent(new StorageEvent("storage", { key: "fathaker-theme", newValue: value }));
    void preference("theme", value);
  }
</script>

<svelte:head><title>الإعدادات والمكتبة | فذكر</title></svelte:head>
<div class="settings brand-container">
  <header class="settings-header">
    <h1>الإعدادات والمكتبة</h1>
    <p>إدارة المكتبة المحلية دون اتصال وتفضيلات العرض.</p>
  </header>

  <section class="settings-card">
    <div class="settings-card-head">
      <h2>المكتبة المحلية</h2>
      <span class="settings-status-pill" data-phase={$offline.phase} role="status">{$offline.message}</span>
    </div>
    {#if $offline.phase === "downloading"}
      <progress class="settings-progress" max="100" value={$offline.progress} aria-label="تقدم تنزيل المكتبة"></progress>
    {/if}
    {#if used}
      <div class="settings-kv">
        <span>المساحة المستخدمة على الجهاز</span>
        <strong>{used.toLocaleString("ar")} م.ب.</strong>
      </div>
    {/if}
    <div class="settings-actions">
      {#if ["preparing", "downloading"].includes($offline.phase)}
        <button class="ds-button ds-secondary" onclick={pause}>إيقاف التنزيل</button>
      {:else if $offline.phase === "ready" || $offline.phase === "update"}
        <button class="ds-button ds-secondary" onclick={resume}>التحقق من التحديثات</button>
        {#if !native}
          <button class="ds-button ds-secondary" onclick={pause}>إيقاف التحديثات التلقائية</button>
        {/if}
      {:else}
        <button class="ds-button ds-primary" onclick={resume}>استئناف</button>
      {/if}
    </div>
  </section>

  <section class="settings-card">
    <div class="settings-card-head">
      <h2>المظهر</h2>
      <span class="settings-hint">نمط العرض</span>
    </div>
    <div class="ds-segmented" role="group" aria-label="نمط العرض">
      {#each themes as [value, label]}
        <button
          type="button"
          class="ds-segmented-btn"
          class:active={theme === value}
          aria-pressed={theme === value}
          data-theme-choice={value}
          onclick={() => changeTheme(value)}
        >{label}</button>
      {/each}
    </div>
  </section>

  {#if $installPrompt || $iosInstructions}
    <section class="settings-card">
      <div class="settings-card-head">
        <h2>تثبيت التطبيق</h2>
      </div>
      {#if $installPrompt}
        <div class="settings-actions">
          <button class="ds-button ds-primary" onclick={() => $installPrompt && installApp($installPrompt)}>تثبيت فذكر</button>
        </div>
      {:else}
        <p class="settings-note">من قائمة المشاركة في سفاري اختر «إضافة إلى الشاشة الرئيسية».</p>
      {/if}
    </section>
  {/if}

  {#if native}
    <section class="settings-card settings-about">
      <div class="settings-card-head">
        <h2>عن فذكر</h2>
      </div>
      <BrandInfo />
      <p class="settings-licenses">
        <a href="/brand/fonts/notosansarabic-OFL.txt">ترخيص خط الواجهة</a>
        <a href="/brand/fonts/amiriquran-OFL.txt">ترخيص خط المصحف</a>
        <a href="/brand/social/LICENSE.txt">تراخيص أيقونات التواصل</a>
      </p>
    </section>
  {/if}
</div>
