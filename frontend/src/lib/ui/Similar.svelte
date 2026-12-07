<script lang="ts">
  import { digits, verseLink } from "../reader";
  import { onMount } from "svelte";
  import type { Catalog, Verse } from "../catalog";
  let {
    book,
    verse,
    phrase,
    close,
  }: { book: Catalog; verse?: Verse; phrase?: number; close: () => void } =
    $props();
  let dialog: HTMLDialogElement;
  const matches = $derived(
    new Set(
      book.data.occurrences
        .filter((o) => o.verse_id === verse?.id)
        .map((o) => o.phrase_id),
    ),
  );
  const phrases = $derived(
    book.data.phrases.filter((p) =>
      phrase !== undefined ? p.id === phrase : matches.has(p.id),
    ),
  );
  const heading = $derived(
    verse
      ? `متشابهات سورة ${book.surahs.get(verse.surah_id) ?? ""} · الآية ${digits(verse.number_in_surah)}`
      : "تفاصيل المتشابهة",
  );
  let opener: HTMLElement | null = null;
  onMount(() => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
  });
  function handleClose() {
    close();
    if (!document.querySelector("dialog[open]") && opener?.isConnected) {
      opener.focus({ preventScroll: true });
    }
  }
</script>

{#snippet passage(id: number, from: number, to: number, occurrence = false, aligned = true)}
  {@const row = book.verses.get(id)}
  {#if row}
    {@const words = row.verse.split(" ")}
    {@const valid = aligned && from >= 1 && to >= from && to <= words.length}
    <div
      class={occurrence ? "mutashabihat-occ-text" : "mutashabihat-verse-text"}
    >
      {#if valid}{from > 1 ? words.slice(0, from - 1).join(" ") + " " : ""}<mark
          >{words.slice(from - 1, to).join(" ")}</mark
        >{to < words.length
          ? " " + words.slice(to).join(" ")
          : ""}{:else}{row.verse}{/if}
    </div>
    <div class={occurrence ? "mutashabihat-occ-ref" : "mutashabihat-verse-ref"}>
      <span class="mutashabihat-occ-meta">
        <span class="mutashabihat-surah-name">سورة {book.surahs.get(row.surah_id)}</span>
        <span class="mutashabihat-word-range">كلمات {digits(from)}–{digits(to)}</span>
        {#if occurrence && row.id === verse?.id}<span
            class="mutashabihat-current-tag">الآية الحالية</span
          >{/if}
      </span>
      <a class="mutashabihat-jump-link" href={verseLink(row)} onclick={close}
        >آية {digits(row.number_in_surah)}<i class="fa-chevron-left" aria-hidden="true"></i></a
      >
    </div>
  {/if}
{/snippet}
<dialog
  bind:this={dialog}
  class="similar-sheet"
  tabindex="-1"
  aria-labelledby="similar-title"
  onclose={handleClose}
  onclick={(e) => {
    if (e.target === dialog) dialog.close();
  }}
>
  <div class="mutashabihat-header">
    <h3 id="similar-title">{heading}</h3>
    <button
      class="mutashabihat-close-btn"
      aria-label="إغلاق"
      onclick={() => dialog.close()}><i class="fa-times"></i></button
    >
  </div>
  <div class="mutashabihat-body">
    {#if phrases.length}<p class="mutashabihat-count">
        {digits(phrases.length)} {phrases.length === 1 ? "عبارة متشابهة" : "عبارات متشابهة"}
      </p>{/if}
    {#each phrases as p (p.id)}
      {@const occurrences = book.data.occurrences.filter(
        (o) => o.phrase_id === p.id,
      )}
      <div class="mutashabihat-phrase">
        <div class="mutashabihat-phrase-header">
          <span class="mutashabihat-phrase-stats"
            >{digits(p.occurrences_count)} مواضع في {digits(p.surahs_count)} {p.surahs_count === 1 ? "سورة" : "سور"}</span
          >
        </div>
        <div class="mutashabihat-source">
          <div class="mutashabihat-source-label">المصدر</div>
          {@render passage(
            p.source_verse_id,
            p.source_word_from,
            p.source_word_to,
          )}
        </div>
        <div class="mutashabihat-occurrences-label">
          <i class="fa-clone" aria-hidden="true"></i> المواضع ({digits(occurrences.length)})
        </div>
        <div class="mutashabihat-occurrences">
          {#each occurrences as o}
            <div
              class="mutashabihat-occ"
              class:current={o.verse_id === verse?.id}
            >
              {@render passage(o.verse_id, o.word_from, o.word_to, true, book.confirmed.has(o.id))}
            </div>{/each}
        </div>
      </div>
    {:else}<div class="mutashabihat-empty">
        لا توجد متشابهات لهذه الآية
      </div>{/each}
  </div>
</dialog>
