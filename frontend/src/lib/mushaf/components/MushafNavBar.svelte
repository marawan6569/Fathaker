<script lang="ts">
  import { toArabicDigits } from "../engine";
  import type {
    PrintedRendererKind,
    ReaderNavigation,
    ReadingMode,
  } from "../types";

  interface Props {
    navigation: ReaderNavigation;
    currentPage: number;
    currentSurahNumber: number;
    currentJuz?: number;
    mode: ReadingMode;
    printedRenderer: PrintedRendererKind;
    variant?: "harness" | "product";
    allowQpcResearch?: boolean;
    showMutashabihat: boolean;
    fontScale: number;
    enableJalt: boolean;
    dark: boolean;
    immersiveEligible?: boolean;
    immersiveActive?: boolean;
    onToggleImmersive?: () => void;
    onGoPage: (page: number) => void;
    onGoSurah: (surahNumber: number) => void;
    onGoAyah: (surahNumber: number, ayahNumber: number) => void;
    onGoDivision: (
      type: "juz" | "hizb" | "rub" | "manzil" | "ruku" | "sajda",
      num: number,
    ) => void;
    onChangeMode: (mode: ReadingMode) => void;
    onChangePrintedRenderer?: (renderer: PrintedRendererKind) => void;
    onToggleMutashabihat: () => void;
    onChangeFontScale: (scale: number) => void;
    onToggleJalt?: () => void;
    onToggleTheme?: () => void;
  }

  let {
    navigation,
    currentPage,
    currentSurahNumber,
    currentJuz = 1,
    mode,
    printedRenderer,
    variant = "harness",
    allowQpcResearch = false,
    showMutashabihat,
    fontScale,
    enableJalt,
    dark,
    immersiveEligible = false,
    immersiveActive = false,
    onToggleImmersive,
    onGoPage,
    onGoSurah,
    onGoAyah,
    onGoDivision,
    onChangeMode,
    onChangePrintedRenderer,
    onToggleMutashabihat,
    onChangeFontScale,
    onToggleJalt,
    onToggleTheme,
  }: Props = $props();

  let divisionDialogEl = $state<HTMLDialogElement | null>(null);
  let divisionOpener: HTMLElement | null = null;
  let activeDivisionTab = $state<"juz" | "hizb" | "rub" | "manzil" | "ruku" | "sajda">("juz");
  let ayahJumpSurah = $state(1);
  let ayahJumpNum = $state(1);

  $effect(() => {
    ayahJumpSurah = currentSurahNumber;
  });

  let currentSurahMeta = $derived(
    navigation.surahs.find((s) => s.number === currentSurahNumber) ?? navigation.surahs[0],
  );

  let selectedSurahMeta = $derived(
    navigation.surahs.find((s) => s.number === ayahJumpSurah) ?? navigation.surahs[0],
  );

  function formatAyahRefArabic(surahName: string, verseKey: string): string {
    const ayahNum = Number(verseKey.split(":")[1]);
    return Number.isInteger(ayahNum) && ayahNum > 0
      ? `سورة ${surahName} · آية ${toArabicDigits(ayahNum)}`
      : `سورة ${surahName}`;
  }

  function openDivisionDialog() {
    if (!divisionDialogEl) return;
    if (!divisionDialogEl.open) {
      divisionOpener =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      divisionDialogEl.showModal();
      divisionDialogEl.focus({ preventScroll: true });
    }
  }

  function closeDivisionDialog() {
    divisionDialogEl?.close();
  }

  function handleDialogClose() {
    if (!document.querySelector("dialog[open]") && divisionOpener?.isConnected) {
      divisionOpener.focus({ preventScroll: true });
    }
  }

  function handleDialogBackdropClick(event: MouseEvent) {
    if (!divisionDialogEl) return;
    const rect = divisionDialogEl.getBoundingClientRect();
    const outside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    if (outside) closeDivisionDialog();
  }

  function pickDivision(
    type: "juz" | "hizb" | "rub" | "manzil" | "ruku" | "sajda",
    num: number,
  ) {
    closeDivisionDialog();
    onGoDivision(type, num);
  }
</script>

{#if variant === "product"}
  <div class="ds-reader-toolbar mushaf-v2-product-toolbar" role="navigation" aria-label="التنقل في المصحف">
    <details class="ds-reader-surah">
      <summary class="ds-chip">
        <span>{currentSurahMeta?.nameArabic ?? "السورة"}</span>
        <i class="fa-chevron-down" aria-hidden="true"></i>
      </summary>
      <div class="ds-popover">
        <label for="mushaf-v2-surah-select" class="ds-label">انتقل إلى سورة</label>
        <select
          id="mushaf-v2-surah-select"
          class="ds-select"
          value={currentSurahNumber}
          onchange={(e) => {
            onGoSurah(Number(e.currentTarget.value));
            e.currentTarget.closest("details")!.open = false;
          }}
        >
          {#each navigation.surahs as s (s.number)}
            <option value={s.number}>{toArabicDigits(s.number)}. {s.nameArabic}</option>
          {/each}
        </select>
      </div>
    </details>

    <label class="ds-chip ds-page-field" for="mushaf-v2-page-input">
      <span class="ds-page-label">الصفحة</span>
      <input
        id="mushaf-v2-page-input"
        aria-label="رقم صفحة المصحف"
        type="number"
        min="1"
        max={navigation.totalPages}
        value={currentPage}
        onchange={(e) => {
          const val = Number(e.currentTarget.value);
          if (Number.isInteger(val) && val >= 1 && val <= navigation.totalPages) {
            onGoPage(val);
          } else {
            e.currentTarget.value = String(currentPage);
          }
        }}
      />
    </label>

    <button
      type="button"
      class="ds-chip mushaf-v2-div-trigger"
      aria-haspopup="dialog"
      aria-label={`الجزء ${toArabicDigits(currentJuz)} — فتح فهرس الأجزاء والأرباع والآيات`}
      title="الأجزاء والأرباع والانتقال لآية"
      onclick={openDivisionDialog}
    >
      <span>الجزء {toArabicDigits(currentJuz)}</span>
      <i class="fa-chevron-down" aria-hidden="true"></i>
    </button>

    {#if immersiveEligible && onToggleImmersive}
      <button
        type="button"
        class="ds-chip mushaf-v2-immersive-toggle"
        class:active={immersiveActive}
        aria-pressed={immersiveActive}
        data-testid="mushaf-immersive-toggle"
        aria-label={immersiveActive
          ? "الخروج من القراءة الكاملة وإظهار القوائم الدائمة"
          : "تفعيل القراءة الكاملة للمصحف"}
        title={immersiveActive ? "إظهار القوائم الدائمة" : "القراءة الكاملة"}
        onclick={onToggleImmersive}
      >
        <span>{immersiveActive ? "إظهار القوائم" : "ملء الشاشة"}</span>
      </button>
    {/if}

    <details class="ds-reader-settings">
      <summary class="ds-icon-button" aria-label="إعدادات القراءة" title="إعدادات القراءة">
        <i class="ds-icon ds-icon-settings"></i>
      </summary>
      <div class="ds-popover mushaf-v2-settings-popover">
        <div class="mushaf-v2-setting-block">
          <span class="ds-label">وضع القراءة</span>
          <div class="ds-segmented mushaf-v2-mode-segmented" role="group" aria-label="وضع القراءة">
            <button
              type="button"
              class="ds-segmented-btn"
              class:active={mode === "printed"}
              aria-pressed={mode === "printed"}
              data-mode-choice="printed"
              onclick={() => onChangeMode("printed")}
            >
              المطبوع
            </button>
            <button
              type="button"
              class="ds-segmented-btn"
              class:active={mode === "flexible"}
              aria-pressed={mode === "flexible"}
              data-mode-choice="flexible"
              onclick={() => onChangeMode("flexible")}
            >
              المرن
            </button>
          </div>
        </div>

        {#if mode === "flexible"}
          <label class="ds-label" for="mushaf-v2-font-scale">
            حجم خط المصحف
            <select
              id="mushaf-v2-font-scale"
              class="ds-select"
              value={fontScale}
              onchange={(e) => onChangeFontScale(Number(e.currentTarget.value))}
            >
              {#each [85, 100, 115, 130, 150] as sc (sc)}
                <option value={sc}>{toArabicDigits(sc)}٪</option>
              {/each}
            </select>
          </label>
        {/if}

        <button
          type="button"
          class="ds-button ds-secondary"
          aria-pressed={showMutashabihat}
          onclick={onToggleMutashabihat}
        >
          {showMutashabihat ? "إخفاء المتشابهات" : "إظهار المتشابهات"}
        </button>

        <button
          type="button"
          class="ds-button ds-secondary"
          onclick={(e) => {
            const det = e.currentTarget.closest("details");
            if (det) det.open = false;
            openDivisionDialog();
          }}
        >
          الأجزاء والأرباع والآيات
        </button>
      </div>
    </details>
  </div>
{:else}
<nav class="mushaf-v2-toolbar" aria-label="التحكم في القراءة والتنقل">
  <div class="mushaf-v2-toolbar-row">
    <!-- Reading mode switcher -->
    <div class="mushaf-v2-segmented" role="group" aria-label="وضع القراءة">
      <button
        type="button"
        class="mushaf-v2-seg-btn"
        class:active={mode === "printed"}
        aria-pressed={mode === "printed"}
        onclick={() => onChangeMode("printed")}
      >
        المصحف المطبوع
      </button>
      <button
        type="button"
        class="mushaf-v2-seg-btn"
        class:active={mode === "flexible"}
        aria-pressed={mode === "flexible"}
        onclick={() => onChangeMode("flexible")}
      >
        القراءة المرنة
      </button>
    </div>

    <!-- Surah jump -->
    <label class="mushaf-v2-field">
      <span class="visually-hidden">انتقل إلى سورة</span>
      <select
        id="mushaf-v2-surah-select"
        class="mushaf-v2-select"
        aria-label="السورة"
        value={currentSurahNumber}
        onchange={(e) => onGoSurah(Number(e.currentTarget.value))}
      >
        {#each navigation.surahs as s (s.number)}
          <option value={s.number}>
            {toArabicDigits(s.number)}. {s.nameArabic}
          </option>
        {/each}
      </select>
    </label>

    <!-- Page number direct jump -->
    <label class="mushaf-v2-field mushaf-v2-page-input-wrap" for="mushaf-v2-page-input">
      <span class="mushaf-v2-field-label">صفحة</span>
      <input
        id="mushaf-v2-page-input"
        type="number"
        min="1"
        max={navigation.totalPages}
        value={currentPage}
        class="mushaf-v2-number-input"
        onchange={(e) => {
          const val = Number(e.currentTarget.value);
          if (Number.isInteger(val) && val >= 1 && val <= navigation.totalPages) {
            onGoPage(val);
          } else {
            e.currentTarget.value = String(currentPage);
          }
        }}
      />
      <span class="mushaf-v2-field-total">/ {toArabicDigits(navigation.totalPages)}</span>
    </label>

    <!-- Divisions & Ayah Navigator -->
    <button
      type="button"
      class="mushaf-v2-btn"
      onclick={openDivisionDialog}
    >
      الأجزاء والأرباع والآيات
    </button>

    <!-- Mutashabihat toggle -->
    <button
      type="button"
      class="mushaf-v2-btn"
      class:active={showMutashabihat}
      aria-pressed={showMutashabihat}
      onclick={onToggleMutashabihat}
    >
      {showMutashabihat ? "المتشابهات: مفعّلة" : "المتشابهات: مخفية"}
    </button>

    {#if mode === "flexible"}
      <label class="mushaf-v2-field" for="mushaf-v2-font-scale">
        <span class="mushaf-v2-field-label">الحجم</span>
        <select
          id="mushaf-v2-font-scale"
          class="mushaf-v2-select"
          value={fontScale}
          onchange={(e) => onChangeFontScale(Number(e.currentTarget.value))}
        >
          {#each [85, 100, 115, 130, 150] as sc (sc)}
            <option value={sc}>{toArabicDigits(sc)}٪</option>
          {/each}
        </select>
      </label>
    {:else}
      {#if onToggleJalt && printedRenderer === "digital_khatt_v2"}
        <button
          type="button"
          class="mushaf-v2-btn"
          class:active={enableJalt}
          aria-pressed={enableJalt}
          onclick={onToggleJalt}
          title="تفعيل البدائل الخطية الآمنة (OpenType jalt)"
        >
          ضبط السطر (jalt): {enableJalt ? "نعم" : "لا"}
        </button>
      {/if}
      {#if allowQpcResearch && onChangePrintedRenderer}
        <label class="mushaf-v2-field" for="mushaf-v2-renderer-select">
          <span class="mushaf-v2-field-label">المحرك</span>
          <select
            id="mushaf-v2-renderer-select"
            class="mushaf-v2-select"
            value={printedRenderer}
            onchange={(e) =>
              onChangePrintedRenderer(e.currentTarget.value as PrintedRendererKind)}
          >
            <option value="digital_khatt_v2">Digital Khatt V2 (المعتمد)</option>
            <option value="qpc_v2_research">QPC V2 (مقارنة بحثية خاصة)</option>
          </select>
        </label>
      {/if}
    {/if}

    {#if onToggleTheme}
      <button
        type="button"
        class="mushaf-v2-btn"
        aria-pressed={dark}
        onclick={onToggleTheme}
      >
        {dark ? "الوضع الفاتح" : "الوضع الداكن"}
      </button>
    {/if}
  </div>
</nav>

<!-- RTL Page Stepper (Harness mode only; product mode renders bottom .ds-page-navigation) -->
<div class="mushaf-v2-stepper" role="navigation" aria-label="التنقل بين الصفحات">
  <button
    type="button"
    class="mushaf-v2-step-btn"
    disabled={currentPage <= 1}
    aria-label="الصفحة السابقة"
    onclick={() => onGoPage(currentPage - 1)}
  >
    <span aria-hidden="true">→</span>
    <span>السابقة</span>
  </button>

  <span class="mushaf-v2-step-counter">
    صفحة {toArabicDigits(currentPage)} من {toArabicDigits(navigation.totalPages)}
  </span>

  <button
    type="button"
    class="mushaf-v2-step-btn"
    disabled={currentPage >= navigation.totalPages}
    aria-label="الصفحة التالية"
    onclick={() => onGoPage(currentPage + 1)}
  >
    <span>التالية</span>
    <span aria-hidden="true">←</span>
  </button>
</div>
{/if}

<!-- Native Modal Dialog for Canonical Divisions & Ayah Jump -->
<dialog
  bind:this={divisionDialogEl}
  class="mushaf-v2-dialog"
  tabindex="-1"
  aria-labelledby="mushaf-v2-div-title"
  dir="rtl"
  onclose={handleDialogClose}
  onclick={handleDialogBackdropClick}
>
  <div class="mushaf-v2-dialog-head">
    <h2 id="mushaf-v2-div-title">التنقل في المصحف الشريف</h2>
    <button
      type="button"
      class="mushaf-v2-icon-close"
      aria-label="إغلاق نافذة التنقل"
      onclick={closeDivisionDialog}
    >
      <i class="fa-times" aria-hidden="true"></i>
    </button>
  </div>

  <!-- Direct Ayah Jump Form -->
  <form
    class="mushaf-v2-ayah-jump"
    onsubmit={(e) => {
      e.preventDefault();
      const maxA = selectedSurahMeta?.versesCount ?? 1;
      const clamped = Math.max(1, Math.min(maxA, Math.floor(ayahJumpNum || 1)));
      closeDivisionDialog();
      onGoAyah(ayahJumpSurah, clamped);
    }}
  >
    <label for="jump-surah-sel">
      <span>السورة</span>
      <select
        id="jump-surah-sel"
        class="mushaf-v2-select"
        bind:value={ayahJumpSurah}
        onchange={() => {
          ayahJumpNum = 1;
        }}
      >
        {#each navigation.surahs as s (s.number)}
          <option value={s.number}>{toArabicDigits(s.number)}. {s.nameArabic}</option>
        {/each}
      </select>
    </label>
    <label for="jump-ayah-num">
      <span>الآية (١–{toArabicDigits(selectedSurahMeta?.versesCount ?? 1)})</span>
      <input
        id="jump-ayah-num"
        type="number"
        min="1"
        max={selectedSurahMeta?.versesCount ?? 1}
        bind:value={ayahJumpNum}
        class="mushaf-v2-number-input"
      />
    </label>
    <button type="submit" class="ds-button ds-primary">انتقل للآية</button>
  </form>

  <!-- Division Tabs -->
  <div class="mushaf-v2-div-tabs" role="tablist" aria-label="أقسام القرآن الكريم">
    {#each [
      ["juz", `الأجزاء (${toArabicDigits(navigation.juz.length)})`],
      ["hizb", `الأحزاب (${toArabicDigits(navigation.hizb.length)})`],
      ["rub", `الأرباع (${toArabicDigits(navigation.rub.length)})`],
      ["manzil", `المنازل (${toArabicDigits(navigation.manzil.length)})`],
      ["ruku", `الركوعات (${toArabicDigits(navigation.ruku.length)})`],
      ["sajda", `السجدات (${toArabicDigits(navigation.sajdas.length)})`],
    ] as [tabKey, tabLabel] (tabKey)}
      <button
        type="button"
        role="tab"
        class="mushaf-v2-tab-btn"
        class:active={activeDivisionTab === tabKey}
        aria-selected={activeDivisionTab === tabKey}
        onclick={() =>
          (activeDivisionTab = tabKey as "juz" | "hizb" | "rub" | "manzil" | "ruku" | "sajda")}
      >
        {tabLabel}
      </button>
    {/each}
  </div>

  <div class="mushaf-v2-div-list" role="tabpanel">
    {#if activeDivisionTab === "sajda"}
      {#each navigation.sajdas as sj (sj.number)}
        <button
          type="button"
          class="mushaf-v2-div-item"
          onclick={() => pickDivision("sajda", sj.number)}
        >
          <strong>سجدة {toArabicDigits(sj.number)} · {formatAyahRefArabic(sj.surahName, sj.verseKey)}</strong>
          <span>صفحة {toArabicDigits(sj.page)} · {sj.sajdaType === "obligatory" ? "واجبة" : "مستحبة"}</span>
        </button>
      {/each}
    {:else}
      {#each navigation[activeDivisionTab] as item (item.number)}
        <button
          type="button"
          class="mushaf-v2-div-item"
          onclick={() => pickDivision(activeDivisionTab, item.number)}
        >
          <strong>
            {activeDivisionTab === "juz"
              ? `الجزء ${toArabicDigits(item.number)}`
              : activeDivisionTab === "hizb"
                ? `الحزب ${toArabicDigits(item.number)}`
                : activeDivisionTab === "rub"
                  ? `الربع ${toArabicDigits(item.number)}`
                  : activeDivisionTab === "manzil"
                    ? `المنزل ${toArabicDigits(item.number)}`
                    : `الركوع ${toArabicDigits(item.number)}`}
            · {formatAyahRefArabic(item.surahName, item.firstVerseKey)}
          </strong>
          <span>صفحة {toArabicDigits(item.page)} · {toArabicDigits(item.versesCount)} آية</span>
        </button>
      {/each}
    {/if}
  </div>
</dialog>
