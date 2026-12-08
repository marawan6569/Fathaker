<script lang="ts">
  import { onMount } from "svelte";
  import type { Catalog } from "../catalog";
  let {
    book,
    category,
    tag,
    onSelectCategory,
    onSelectTag,
    onClear,
    close,
  }: {
    book: Catalog;
    category: number;
    tag: string;
    onSelectCategory: (id: number) => void;
    onSelectTag: (name: string) => void;
    onClear: () => void;
    close: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let opener: HTMLElement | null = null;
  onMount(() => {
    opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
  });
  function handleClose() {
    close();
    if (!document.querySelector("dialog[open]") && opener?.isConnected) {
      opener.focus({ preventScroll: true });
    }
  }
  function pickCategory(id: number) {
    onSelectCategory(id);
    dialog.close();
  }
  function pickTag(name: string) {
    onSelectTag(name);
    dialog.close();
  }
  function clearFilter() {
    onClear();
    dialog.close();
  }
</script>

<dialog
  bind:this={dialog}
  class="category-sheet"
  tabindex="-1"
  aria-labelledby="category-sheet-title"
  onclose={handleClose}
  onclick={(e) => {
    if (e.target === dialog) dialog.close();
  }}
>
  <div class="category-sheet-handle" aria-hidden="true"></div>
  <div class="category-sheet-header">
    <h2 id="category-sheet-title">التصنيفات والوسوم</h2>
    <div class="category-sheet-header-actions">
      {#if category || tag}
        <button
          type="button"
          class="ds-button ds-quiet category-sheet-clear"
          onclick={clearFilter}>عرض الكل</button
        >
      {/if}
      <button
        type="button"
        class="ds-icon-button category-sheet-close"
        aria-label="إغلاق"
        onclick={() => dialog.close()}><i class="fa-times" aria-hidden="true"></i></button
      >
    </div>
  </div>
  <div class="category-sheet-body">
    <section class="ds-filter-section" aria-labelledby="sheet-categories-heading">
      <h3 id="sheet-categories-heading" class="ds-filter-heading">التصنيفات</h3>
      <div class="ds-tag-options">
        {#each book.data.categories as c (c.id)}
          <button
            type="button"
            class="ds-chip"
            class:active={category === c.id}
            aria-pressed={category === c.id}
            onclick={() => pickCategory(c.id)}>{c.name}</button
          >
        {/each}
      </div>
    </section>
    <section class="ds-filter-section" aria-labelledby="sheet-tags-heading">
      <h3 id="sheet-tags-heading" class="ds-filter-heading">الوسوم</h3>
      <div class="ds-tag-options">
        {#each book.data.tags as t (t.id)}
          <button
            type="button"
            class="ds-chip"
            class:active={t.name === tag}
            aria-pressed={t.name === tag}
            onclick={() => pickTag(t.name)}>{t.name}</button
          >
        {/each}
      </div>
    </section>
  </div>
</dialog>
