<script lang="ts">
  import { onMount } from "svelte";
  import { state as offline, pause, resume } from "../../lib/offline";
  import { preference } from "../../lib/db";
  import AnalyticsSettings from "../../lib/ui/AnalyticsSettings.svelte";
  import { permit, startAnalytics, track } from "../../lib/analytics";
  import type { EventParams } from "../../lib/analytics/events";
  import { android } from "../../lib/platform";
  import BrandInfo from "../../lib/ui/BrandInfo.svelte";
  import { installPrompt, installApp, iosInstructions } from "../../lib/pwa";
  import { digits } from "../../lib/reader";
  import {
    adoptActiveV2Release,
    IS_V2_PRODUCT,
    removeV2Bookmark,
    rollbackV2,
    setV2Theme,
    toggleFavoriteAyah,
    v2InstallState,
    v2Navigation,
    v2PendingReleaseId,
    v2Personal,
    verifyAndRepairV2,
  } from "../../lib/v2/runtime";
  let theme = $state("system");
  let native = $state(false);
  let analytics = $state(false);
  let used = $state(0);
  let lifecycleBusy = $state(false);
  let lifecycleNote = $state("");
  const themes = [
    ["system", "النظام"],
    ["light", "فاتح"],
    ["dark", "داكن"],
  ] as const;
  onMount(() => {
    native = !!android();
    analytics = startAnalytics();
    theme = localStorage.getItem("fathaker-theme") ?? "system";
    const syncTheme = (event: StorageEvent) => {
      if (event.key === "fathaker-theme") theme = event.newValue ?? "system";
    };
    window.addEventListener("storage", syncTheme);
    void navigator.storage?.estimate().then((s) => (used = Math.round((s.usage ?? 0) / 1048576)));
    return () => window.removeEventListener("storage", syncTheme);
  });
  function formatBookmarkLabel(bm: { verseKey: string; page: number; surahName?: string }): string {
    if (bm.verseKey.includes(":") && !bm.verseKey.startsWith("page:")) {
      const [sPart, aPart] = bm.verseKey.split(":");
      const sNum = Number(sPart);
      const aNum = Number(aPart);
      const sName = bm.surahName || $v2Navigation?.surahs.find((s) => s.number === sNum)?.nameArabic;
      if (sName && Number.isInteger(aNum) && aNum > 0) {
        return `سورة ${sName} · الآية ${digits(aNum)} · صفحة ${digits(bm.page)}`;
      }
    }
    return bm.surahName ? `سورة ${bm.surahName} · صفحة ${digits(bm.page)}` : `صفحة ${digits(bm.page)}`;
  }

  function formatFavoriteLabel(vk: string, pageNum: number): string {
    const [sPart, aPart] = vk.split(":");
    const sNum = Number(sPart);
    const aNum = Number(aPart);
    const sName = $v2Navigation?.surahs.find((s) => s.number === sNum)?.nameArabic;
    if (sName && Number.isInteger(aNum) && aNum > 0) {
      return `سورة ${sName} · الآية ${digits(aNum)} · صفحة ${digits(pageNum)}`;
    }
    return `صفحة ${digits(pageNum)}`;
  }

  function changeTheme(value: string) {
    theme = value;
    localStorage.setItem("fathaker-theme", value);
    window.dispatchEvent(new StorageEvent("storage", { key: "fathaker-theme", newValue: value }));
    if (IS_V2_PRODUCT) void setV2Theme(value);
    else void preference("theme", value);
  }

  type LibraryAction = EventParams<"library_action">["library_action"];
  /** Reports how the action ended, not that it was pressed. `null`: it neither succeeded nor failed. */
  async function measured<T>(library_action: LibraryAction, work: () => Promise<T>, succeeded: (result: T) => boolean | null) {
    const since = permit();
    const report = (ok: boolean | null) =>
      ok !== null && track("library_action", { library_action, action_result: ok ? "done" : "failed" }, { permit: since });
    try {
      const result = await work();
      report(succeeded(result));
      return result;
    } catch (error) {
      report(false);
      throw error;
    }
  }
  function pauseLibrary() {
    void measured("pause", pause, () => true).catch(() => {});
  }
  function resumeLibrary() {
    // The installer reports a failure in its state. It may also have been paused meanwhile, or work elsewhere.
    void measured($offline.ready ? "check_update" : "resume", resume, () =>
      $v2InstallState.lastError ? false : $v2InstallState.state === "ready_offline" ? true : null,
    ).catch(() => {});
  }

  async function handleV2VerifyRepair() {
    if (lifecycleBusy) return;
    lifecycleBusy = true;
    lifecycleNote = "جارٍ فحص سلامة ملفات المكتبة...";
    try {
      const res = await measured("verify", () => verifyAndRepairV2({ allowOfflineRollback: true }), (r) => r.ok);
      lifecycleNote = res.ok
        ? res.repaired
          ? "تم فحص المكتبة وإصلاح الملفات بنجاح."
          : "جميع ملفات المكتبة والخطوط سليمة وجاهزة دون اتصال."
        : "تعذر إكمال الإصلاح حاليًا · أعد الاتصال بالإنترنت ثم حاول مجددًا.";
    } finally {
      lifecycleBusy = false;
      void navigator.storage?.estimate().then((s) => (used = Math.round((s.usage ?? 0) / 1048576)));
    }
  }

  async function handleV2Rollback() {
    if (lifecycleBusy) return;
    lifecycleBusy = true;
    lifecycleNote = "جارٍ الرجوع إلى الإصدار السابق المحفوظ...";
    try {
      const res = await measured("rollback", rollbackV2, (r) => r.ok);
      lifecycleNote = res.ok
        ? "تم الرجوع إلى الإصدار السابق بنجاح دون فقدان بياناتك."
        : res.error || "تعذر الرجوع إلى الإصدار السابق.";
    } finally {
      lifecycleBusy = false;
    }
  }

  async function handleAdoptPendingRelease() {
    if (lifecycleBusy) return;
    lifecycleBusy = true;
    try {
      await measured("apply_update", adoptActiveV2Release, (provider) => provider !== null);
      lifecycleNote = "تم التبديل إلى الإصدار المحدّث في هذا التبويب.";
    } finally {
      lifecycleBusy = false;
    }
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
    {#if IS_V2_PRODUCT && $v2PendingReleaseId}
      <p class="settings-note" role="status" data-testid="pending-release-notice">
        تم تفعيل إصدار أحدث للمكتبة في تبويب آخر؛ لا يزال هذا التبويب يعمل بثبات على نسخته الحالية.
      </p>
    {/if}
    {#if IS_V2_PRODUCT && $v2InstallState.shellUpdateWaiting}
      <p class="settings-note" role="status" data-testid="shell-update-notice">
        يتوفر تحديث لغلاف التطبيق · أعد فتح تبويبات فذكر لتطبيقه بأمان.
      </p>
    {/if}
    {#if lifecycleNote}
      <p class="settings-note" role="status" data-testid="lifecycle-note">{lifecycleNote}</p>
    {/if}
    <div class="settings-actions">
      {#if ["preparing", "downloading"].includes($offline.phase)}
        <button class="ds-button ds-secondary" onclick={pauseLibrary}>إيقاف التنزيل</button>
      {:else if $offline.phase === "ready" || $offline.phase === "update"}
        <button class="ds-button ds-secondary" onclick={resumeLibrary} disabled={lifecycleBusy}>التحقق من التحديثات</button>
        {#if IS_V2_PRODUCT}
          <button class="ds-button ds-secondary" onclick={handleV2VerifyRepair} disabled={lifecycleBusy} data-testid="btn-verify-repair">فحص السلامة</button>
          {#if $v2PendingReleaseId}
            <button class="ds-button ds-primary" onclick={handleAdoptPendingRelease} disabled={lifecycleBusy} data-testid="btn-adopt-release">تطبيق الإصدار المحدّث</button>
          {/if}
          {#if $v2InstallState.canRollbackOffline}
            <button class="ds-button ds-secondary" onclick={handleV2Rollback} disabled={lifecycleBusy} data-testid="btn-rollback-release">الرجوع للإصدار السابق</button>
          {/if}
        {/if}
        {#if !native}
          <button class="ds-button ds-secondary" onclick={pauseLibrary}>إيقاف التحديثات التلقائية</button>
        {/if}
      {:else}
        <button class="ds-button ds-primary" onclick={resumeLibrary} disabled={lifecycleBusy}>استئناف</button>
        {#if IS_V2_PRODUCT}
          <button class="ds-button ds-secondary" onclick={handleV2VerifyRepair} disabled={lifecycleBusy} data-testid="btn-verify-repair">فحص وإصلاح</button>
          {#if $v2InstallState.canRollbackOffline}
            <button class="ds-button ds-secondary" onclick={handleV2Rollback} disabled={lifecycleBusy} data-testid="btn-rollback-release">الرجوع للإصدار السابق</button>
          {/if}
        {/if}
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

  {#if IS_V2_PRODUCT}
    <section class="settings-card" data-testid="settings-bookmarks">
      <div class="settings-card-head">
        <h2>العلامات المرجعية</h2>
        <span class="settings-hint">{digits($v2Personal.bookmarks.length)}</span>
      </div>
      {#if $v2Personal.bookmarks.length > 0}
        <ul class="saved-items-list">
          {#each $v2Personal.bookmarks as bm (bm.verseKey)}
            <li class="saved-item-row">
              <a
                href={"/verses/mushaf/#page=" + bm.page + (bm.verseKey.includes(":") && !bm.verseKey.startsWith("page:") ? "&ayah=" + bm.verseKey : "")}
              >
                {formatBookmarkLabel(bm)}
              </a>
              <button
                type="button"
                class="ds-button ds-secondary"
                onclick={() => void removeV2Bookmark(bm.verseKey)}
              >
                إزالة
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="settings-note">لم تحفظ أي علامات مرجعية بعد. يمكنك حفظ الموضع من داخل المصحف.</p>
      {/if}
    </section>

    <section class="settings-card" data-testid="settings-favorites">
      <div class="settings-card-head">
        <h2>الآيات المفضلة</h2>
        <span class="settings-hint">{digits($v2Personal.favoriteAyahs.length)}</span>
      </div>
      {#if $v2Personal.favoriteAyahs.length > 0}
        <ul class="saved-items-list">
          {#each $v2Personal.favoriteAyahs as vk (vk)}
            {@const p = $v2Navigation?.ayahToPage[vk] ?? 1}
            <li class="saved-item-row">
              <a href={"/verses/mushaf/#page=" + p + "&ayah=" + vk}>
                {formatFavoriteLabel(vk, p)}
              </a>
              <button
                type="button"
                class="ds-button ds-secondary"
                onclick={() => void toggleFavoriteAyah(vk)}
              >
                إزالة
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="settings-note">لا توجد آيات مفضلة بعد. أضف آيات من المصحف أو نتائج البحث.</p>
      {/if}
    </section>

    <section class="settings-card">
      <div class="settings-card-head">
        <h2>المصادر والتراخيص</h2>
      </div>
      <p class="settings-note">اطّلع على مصادر بيانات القرآن الكريم والخطوط والتراخيص المعتمدة (متاحة دون اتصال).</p>
      <div class="settings-actions">
        <a class="ds-button ds-secondary" href="/المصادر/">عرض المصادر والتراخيص</a>
        <a class="ds-button ds-secondary" href="/الخصوصية/">سياسة الخصوصية</a>
      </div>
    </section>
  {/if}

  {#if analytics}<AnalyticsSettings />{/if}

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

<style>
  .saved-items-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .saved-item-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--color-raised);
    border: 1px solid var(--color-border);
  }
  .saved-item-row a {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    font-weight: 600;
    color: var(--color-ink);
    text-decoration: none;
  }
</style>
