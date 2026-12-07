// Consistent dismissal & mutual exclusion for floating <details> popovers (BUG-001).
// Preserves keyboard navigation, focus restoration on Escape, and intentional inner clicks.

const POPOVER_SELECTOR =
  "details.extra-navigation, details.ds-category, details.ds-reader-surah, details.ds-reader-settings, details.ds-volume, details.ds-player-options";

export function closePopovers(except?: HTMLDetailsElement | null) {
  for (const el of document.querySelectorAll<HTMLDetailsElement>(`${POPOVER_SELECTOR}[open]`)) {
    if (el !== except) el.open = false;
  }
}

export function observePopovers() {
  const onToggle = (e: Event) => {
    const target = e.target;
    if (target instanceof HTMLDetailsElement && target.open && target.matches(POPOVER_SELECTOR)) {
      closePopovers(target);
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    const target = e.target;
    if (!(target instanceof Node)) return;
    for (const el of document.querySelectorAll<HTMLDetailsElement>(`${POPOVER_SELECTOR}[open]`)) {
      if (!el.contains(target)) el.open = false;
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (document.querySelector("dialog[open]")) return;
    const open = Array.from(document.querySelectorAll<HTMLDetailsElement>(`${POPOVER_SELECTOR}[open]`));
    if (!open.length) return;
    const active = open.find((el) => el.contains(document.activeElement)) ?? open[open.length - 1];
    e.preventDefault();
    active.open = false;
    const summary = active.querySelector<HTMLElement>(":scope > summary");
    summary?.focus();
  };

  const onHashChange = () => closePopovers();

  document.addEventListener("toggle", onToggle, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("hashchange", onHashChange);

  return () => {
    document.removeEventListener("toggle", onToggle, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("hashchange", onHashChange);
  };
}
