<script lang="ts">
  import {
    extractCanonicalUnicodeAyah,
    extractCanonicalUnicodeRange,
    formatCodePoints,
    getAyahMutashabihatSpans,
    getPageTokens,
    getTokenMutashabihatSpans,
    toArabicDigits,
  } from "../engine";
  import { FONT_FAMILIES } from "../fonts";
  import type {
    MutashabihatPhraseDetail,
    ReaderAyahMeta,
    ReaderIntegrationAdapters,
    ReaderPageData,
    ReaderToken,
    VisibilityMode,
  } from "../types";

  interface Props {
    pageData: ReaderPageData;
    selectedToken: ReaderToken | null;
    selectedAyah: ReaderAyahMeta | null;
    activePhraseId: number | null;
    activePhraseDetail: MutashabihatPhraseDetail | null;
    visibility: VisibilityMode;
    showQpcCodepoints?: boolean;
    adapters?: ReaderIntegrationAdapters;
    onSelectPhrase: (phraseId: number | null) => void;
    onNavigateToAyah: (page: number, verseKey: string, wordPos?: number) => void;
    onCopyFeedback?: (msg: string) => void;
  }

  let {
    pageData,
    selectedToken,
    selectedAyah,
    activePhraseId,
    activePhraseDetail,
    visibility,
    showQpcCodepoints = false,
    adapters,
    onSelectPhrase,
    onNavigateToAyah,
    onCopyFeedback,
  }: Props = $props();

  let rangeEndWord = $state<number | null>(null);

  $effect(() => {
    rangeEndWord = selectedToken ? selectedToken.w : null;
  });

  let wordSpans = $derived(
    selectedToken ? getTokenMutashabihatSpans(pageData, selectedToken) : [],
  );

  let ayahSpans = $derived(
    selectedAyah ? getAyahMutashabihatSpans(pageData, selectedAyah.verseKey) : [],
  );

  let quarantinedOnAyah = $derived(
    selectedAyah ? (pageData.quarantinedMutashabihat[selectedAyah.verseKey] ?? []) : [],
  );

  let distinctAyahPhraseIds = $derived(
    Array.from(new Set(ayahSpans.map((s) => s.phraseId))),
  );

  let ayahSemanticTokens = $derived(
    selectedAyah
      ? getPageTokens(pageData).filter(
          (t) => t.vk === selectedAyah.verseKey && t.k === "w",
        )
      : [],
  );

  async function writeClipboard(text: string, label: string) {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      onCopyFeedback?.(`تم نسخ ${label} بنص Unicode معتمد`);
    } catch {
      onCopyFeedback?.(`تعذّر الوصول للحافظة — النص جاهز: ${text.slice(0, 32)}…`);
    }
  }

  function handleCopyAyah() {
    if (!selectedAyah) return;
    const unicode = extractCanonicalUnicodeAyah(pageData, selectedAyah.verseKey);
    void writeClipboard(unicode, `الآية ${selectedAyah.verseKey}`);
  }

  function handleCopyWordRange() {
    if (!selectedToken || !selectedAyah) return;
    const endPos = Math.max(selectedToken.w, rangeEndWord ?? selectedToken.w);
    const endTok =
      ayahSemanticTokens.find((t) => t.w === endPos) ?? selectedToken;
    const { text, tokens } = extractCanonicalUnicodeRange(
      pageData,
      selectedToken.g,
      endTok.g,
    );
    void writeClipboard(
      text,
      `${toArabicDigits(tokens.length)} كلمة (${selectedAyah.verseKey}:${selectedToken.w}–${endTok.w})`,
    );
  }
</script>

<aside class="mushaf-v2-inspector" dir="rtl" lang="ar" aria-label="تفاصيل الكلمة والآية والمتشابهات">
  <div class="mushaf-v2-inspector-head">
    <h2>المعاينة القانونية للآية والكلمة</h2>
    {#if visibility === "private_preview"}
      <span class="mushaf-v2-badge mushaf-v2-badge-preview">معاينة خاصة · غير مراجعة</span>
    {:else}
      <span class="mushaf-v2-badge mushaf-v2-badge-public">وضع النشر العام (معتمد فقط)</span>
    {/if}
  </div>

  {#if !selectedToken || !selectedAyah}
    <p class="mushaf-v2-muted">
      اضغط على أي كلمة قرآنية لعرض هويتها القانونية، ونسخ نص Unicode المعتمد، واستعراض المتشابهات المتداخلة.
    </p>
  {:else}
    <!-- Canonical Identity Card -->
    <section class="mushaf-v2-card" aria-label="هوية الكلمة والآية">
      <div class="mushaf-v2-kv-grid">
        <div class="k">الآية</div>
        <div class="v">
          <strong>سورة {selectedAyah.surahName}</strong>
          <code dir="ltr">{selectedAyah.verseKey}</code>
          {#if selectedAyah.legacyVersePk}
            <span class="mushaf-v2-muted" dir="ltr">({selectedAyah.legacyVersePk})</span>
          {/if}
        </div>

        <div class="k">الموقع القانوني</div>
        <div class="v" dir="ltr">
          <code>{selectedToken.loc}</code> · token <code>#{selectedToken.g}</code>
        </div>

        <div class="k">التقسيم</div>
        <div class="v">
          الجزء {toArabicDigits(selectedAyah.juz)} · الحزب {toArabicDigits(selectedAyah.hizb)} · الربع {toArabicDigits(selectedAyah.rub)} · الركوع {toArabicDigits(selectedAyah.ruku)}
        </div>

        <div class="k">حفص (QPC Hafs)</div>
        <div
          class="v mushaf-v2-script-sample"
          style:font-family={`"${FONT_FAMILIES.uthmanicHafsV22}", serif`}
        >
          {selectedToken.h}
        </div>

        <div class="k">الخط الرقمي V2</div>
        <div
          class="v mushaf-v2-script-sample"
          style:font-family={`"${FONT_FAMILIES.digitalKhattV2}", serif`}
        >
          {selectedToken.d}
        </div>

        {#if showQpcCodepoints && selectedToken.q}
          <div class="k">رموز QPC V2 (للبحث فقط)</div>
          <div class="v" dir="ltr">
            <code class="mushaf-v2-code-small">{formatCodePoints(selectedToken.q)}</code>
            <span class="mushaf-v2-muted"> (غير قابلة للنسخ أو البحث)</span>
          </div>
        {/if}
      </div>

      <!-- Copy & Adapter Actions -->
      <div class="mushaf-v2-actions-row">
        <button type="button" class="mushaf-v2-btn" onclick={handleCopyAyah}>
          نسخ الآية (Unicode)
        </button>

        <div class="mushaf-v2-range-copy">
          <label for="mushaf-v2-range-end" class="visually-hidden">نهاية نطاق النسخ</label>
          <select
            id="mushaf-v2-range-end"
            class="mushaf-v2-select-sm"
            aria-label="إلى الكلمة"
            value={rangeEndWord ?? selectedToken.w}
            onchange={(e) => (rangeEndWord = Number(e.currentTarget.value))}
          >
            {#each ayahSemanticTokens.filter((t) => t.w >= selectedToken.w) as t (t.g)}
              <option value={t.w}>
                إلى #{toArabicDigits(t.w)} ({t.h})
              </option>
            {/each}
          </select>
          <button type="button" class="mushaf-v2-btn" onclick={handleCopyWordRange}>
            نسخ النطاق
          </button>
        </div>
      </div>

      {#if adapters?.onPlayAyah || adapters?.onSaveBookmark || adapters?.onToggleFavorite}
        <div class="mushaf-v2-actions-row">
          {#if adapters.onPlayAyah}
            <button
              type="button"
              class="mushaf-v2-btn"
              onclick={() => adapters.onPlayAyah?.(selectedAyah)}
            >
              استماع للآية
            </button>
          {/if}
          {#if adapters.onSaveBookmark}
            <button
              type="button"
              class="mushaf-v2-btn"
              onclick={() =>
                adapters.onSaveBookmark?.({
                  page: pageData.page,
                  verseKey: selectedAyah.verseKey,
                  tokenLocation: selectedToken.loc,
                  globalTokenIndex: selectedToken.g,
                  mode: "printed",
                })}
            >
              حفظ الموضع
            </button>
          {/if}
          {#if adapters.onToggleFavorite}
            <button
              type="button"
              class="mushaf-v2-btn"
              onclick={() => adapters.onToggleFavorite?.(selectedAyah)}
            >
              المفضلة
            </button>
          {/if}
        </div>
      {/if}
    </section>

    <!-- Mutashabihat Overlapping Phrases Section -->
    <section class="mushaf-v2-card" aria-label="المتشابهات القانونية">
      <div class="mushaf-v2-subhead">
        <h3>
          متشابهات الآية {selectedAyah.verseKey}
          ({toArabicDigits(distinctAyahPhraseIds.length)})
        </h3>
        {#if wordSpans.length > 1}
          <span class="mushaf-v2-badge mushaf-v2-badge-overlap">
            تداخل عمق {toArabicDigits(wordSpans.length)} على هذه الكلمة
          </span>
        {/if}
      </div>

      {#if wordSpans.length > 0}
        <p class="mushaf-v2-muted">
          عبارات متداخلة تشمل الكلمة <code dir="ltr">{selectedToken.loc}</code> (اختر عبارة لعرض نظائرها):
        </p>
        <div class="mushaf-v2-phrase-chips" role="group" aria-label="العبارات المتداخلة على الكلمة">
          {#each wordSpans as sp (`${sp.phraseId}-${sp.wordFrom}-${sp.wordTo}`)}
            <button
              type="button"
              class="mushaf-v2-chip"
              class:active={activePhraseId === sp.phraseId}
              aria-pressed={activePhraseId === sp.phraseId}
              onclick={() => onSelectPhrase(sp.phraseId)}
            >
              <span>عبارة #{toArabicDigits(sp.phraseId)}</span>
              <span dir="ltr">[{sp.wordFrom}–{sp.wordTo}]</span>
              <span class="mushaf-v2-chip-status">
                {sp.isApproved ? "معتمد" : "غير مراجع"}
              </span>
            </button>
          {/each}
        </div>
      {/if}

      {#if distinctAyahPhraseIds.length === 0}
        <p class="mushaf-v2-muted">
          {#if visibility === "public_eligible"}
            لا توجد متشابهات معتمدة للنشر العام على هذه الآية حالياً.
          {:else}
            لا توجد عبارات متشابهات مسجّلة ومُظلّلة لهذه الآية.
          {/if}
        </p>
      {:else}
        <div class="mushaf-v2-phrase-chips" role="group" aria-label="جميع عبارات المتشابهات في الآية">
          {#each distinctAyahPhraseIds as pid (pid)}
            {@const occsInAyah = ayahSpans.filter((s) => s.phraseId === pid)}
            <button
              type="button"
              class="mushaf-v2-chip"
              class:active={activePhraseId === pid}
              aria-pressed={activePhraseId === pid}
              onclick={() => onSelectPhrase(pid)}
            >
              <span>عبارة #{toArabicDigits(pid)}</span>
              {#if occsInAyah.length > 1}
                <span>({toArabicDigits(occsInAyah.length)} مواضع بالآية)</span>
              {/if}
            </button>
          {/each}
        </div>
      {/if}

      <!-- Quarantined / Blocked Ranges Diagnostic (NEVER highlighted on Mushaf!) -->
      {#if quarantinedOnAyah.length > 0}
        <div class="mushaf-v2-quarantine-box" role="note">
          <strong>نطاقات محجوبة / مكررة معزولة (غير مُظلّلة على المصحف):</strong>
          <ul>
            {#each quarantinedOnAyah as q (`${q.phraseId}-${q.wordFrom}-${q.wordTo}-${q.reviewStatus}`)}
              <li>
                عبارة #{toArabicDigits(q.phraseId)} · النطاق الأصلي <code dir="ltr">[{q.wordFrom}..{q.wordTo}]</code>
                — <code dir="ltr">{q.reviewStatus}</code> ({q.matchKind})
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      <!-- Active Phrase Related Ayahs -->
      {#if activePhraseDetail}
        <div class="mushaf-v2-related-box">
          <div class="mushaf-v2-related-head">
            <div>
              <strong>عبارة #{toArabicDigits(activePhraseDetail.phraseId)}</strong>
              <span class="mushaf-v2-muted">
                · المصدر <code dir="ltr">{activePhraseDetail.sourceVerseKey}</code>
                [{activePhraseDetail.sourceWordFrom}–{activePhraseDetail.sourceWordTo}]
              </span>
            </div>
            <span
              class="mushaf-v2-badge"
              class:mushaf-v2-badge-approved={activePhraseDetail.isApproved}
              class:mushaf-v2-badge-preview={!activePhraseDetail.isApproved}
            >
              {activePhraseDetail.isApproved ? "معتمد للنشر" : `معاينة خاصة (${activePhraseDetail.reviewStatus})`}
            </span>
          </div>

          {#if activePhraseDetail.sourceHighlightBlocked}
            <p class="mushaf-v2-quarantine-inline">
              نطاق المصدر محجوب لعدم صلاحية حدوده في المصدر الأولي؛ تُعرض المواضع الصالحة فقط.
            </p>
          {:else if activePhraseDetail.sourceText}
            <div
              class="mushaf-v2-source-phrase"
              style:font-family={`"${FONT_FAMILIES.uthmanicHafsV22}", serif`}
            >
              {activePhraseDetail.sourceText}
            </div>
          {/if}

          {#if !activePhraseDetail.sourceInExportedOccurrences}
            <p class="mushaf-v2-note-inline">
              ملاحظة مصدرية: موضع المصدر ({activePhraseDetail.sourceVerseKey}) غير مُدرج في قائمة المواضع المصدّرة من QUL (محفوظ للمراجعة التحريرية).
            </p>
          {/if}

          <div class="mushaf-v2-related-stats">
            {toArabicDigits(activePhraseDetail.occurrencesCount)} مواضع في
            {toArabicDigits(activePhraseDetail.ayahsCount)} آية و{toArabicDigits(activePhraseDetail.surahsCount)} سورة
          </div>

          <ul class="mushaf-v2-related-list">
            {#each activePhraseDetail.occurrences as occ (occ.occurrenceId)}
              <li class:is-current={occ.verseKey === selectedAyah.verseKey}>
                <button
                  type="button"
                  class="mushaf-v2-related-btn"
                  onclick={() => onNavigateToAyah(occ.page, occ.verseKey, occ.wordFrom)}
                >
                  <div class="mushaf-v2-related-meta">
                    <span>
                      <strong>{occ.surahName}</strong> <code dir="ltr">{occ.verseKey}</code>
                      (كلمات {toArabicDigits(occ.wordFrom)}–{toArabicDigits(occ.wordTo)})
                    </span>
                    <span>صفحة {toArabicDigits(occ.page)}</span>
                  </div>
                  <div
                    class="mushaf-v2-related-text"
                    style:font-family={`"${FONT_FAMILIES.uthmanicHafsV22}", serif`}
                  >
                    {#if occ.beforeText}{occ.beforeText} {/if}<mark>{occ.matchText ?? ""}</mark>{#if occ.afterText} {occ.afterText}{/if}
                  </div>
                </button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </section>
  {/if}
</aside>
