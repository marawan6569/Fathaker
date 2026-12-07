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
  onMount(() => {
    native = !!android();
    theme = localStorage.getItem("fathaker-theme") ?? "system";
    const syncTheme = (event: StorageEvent) => {
      if (event.key === "fathaker-theme") theme = event.newValue ?? "system";
    };
    window.addEventListener("storage",syncTheme);
    void navigator.storage?.estimate().then(s => used = Math.round((s.usage ?? 0) / 1048576));
    return () => window.removeEventListener("storage",syncTheme);
  });
  function changeTheme(value: string) {
    theme = value;
    localStorage.setItem("fathaker-theme", value);
    window.dispatchEvent(new StorageEvent("storage",{key:"fathaker-theme",newValue:value}));
    void preference("theme", value);
  }
</script>
<svelte:head><title>الإعدادات والمكتبة | فذكر</title></svelte:head>
<div class="settings brand-container"><h1>الإعدادات</h1>
<section><h2>المكتبة المحلية</h2><p role="status">{$offline.message}</p>
{#if $offline.phase === "downloading"}<progress max="100" value={$offline.progress}></progress>{/if}
{#if used}<p>المساحة المستخدمة على الجهاز: {used.toLocaleString("ar")} م.ب.</p>{/if}
{#if ["preparing","downloading"].includes($offline.phase)}<button onclick={pause}>إيقاف التنزيل</button>
{:else if $offline.phase === "ready" || $offline.phase === "update"}<button onclick={resume}>التحقق من التحديثات</button>
{#if !native}<button onclick={pause}>إيقاف التحديثات التلقائية</button>{/if}
{:else}<button onclick={resume}>استئناف</button>{/if}
</section>
<section><h2>المظهر</h2><label>نمط العرض <select value={theme} onchange={e => changeTheme(e.currentTarget.value)}>
<option value="system">النظام</option><option value="light">فاتح</option><option value="dark">داكن</option></select></label></section>
{#if $installPrompt || $iosInstructions}<section><h2>تثبيت التطبيق</h2>
{#if $installPrompt}<button onclick={() => $installPrompt && installApp($installPrompt)}>تثبيت فذكر</button>
{:else}<p>من قائمة المشاركة في سفاري اختر «إضافة إلى الشاشة الرئيسية».</p>{/if}</section>{/if}
{#if native}<section><h2>عن فذكر</h2><BrandInfo />
<p><a href="/brand/fonts/notosansarabic-OFL.txt">ترخيص خط الواجهة</a> · <a href="/brand/fonts/amiriquran-OFL.txt">ترخيص خط المصحف</a> · <a href="/brand/social/LICENSE.txt">تراخيص أيقونات التواصل</a></p></section>{/if}
</div>
