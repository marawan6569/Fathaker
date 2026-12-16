/**
 * Unified Android / Capacitor Back Navigation Hierarchy for Fathaker V2.
 *
 * Single authoritative JS entry point invoked by MainActivity's OnBackPressedCallback
 * (covering both the Android system Back button and Android gesture Back).
 *
 * Strict 5-level priority order (exactly ONE operation per Back press):
 *   1. Dismiss the topmost open <dialog>, menu, or <details> popover.
 *   2. Dismiss the Ayah action panel and clear transient selection.
 *   3. Hide visible immersive reader controls (staying on the current Mushaf page).
 *   4. Exit the Mushaf to the actual previous application screen (Radio, Search, Library, Home, etc.).
 *   5. If no previous application screen exists, navigate to Home ("/").
 *
 * Android Back NEVER turns Mushaf pages.
 */

export interface MushafBackHandler {
  /** Priority 2: Dismiss Ayah action panel & transient selection. Returns true if handled. */
  dismissAyahActions: () => boolean;
  /** Priority 3: Hide visible immersive controls without turning pages. Returns true if handled. */
  hideImmersiveControls: () => boolean;
  /** Prepare clean exit from Mushaf (clears transient overlays & restores system bars while preserving saved readingPosition). */
  prepareExit: () => void;
}

export type BackOutcome = "handled" | "web_back" | "exit";

const routeEntries: Array<{ key: number; path: string }> = [];
let mushafHandler: MushafBackHandler | null = null;
let navigateHomeFn: (() => void | Promise<void>) | null = null;
let lastKnownKey = 0;

function normalizePath(rawPath: string): string {
  try {
    return decodeURI(rawPath || "/");
  } catch {
    return rawPath || "/";
  }
}

function isMushafPath(p: string): boolean {
  return normalizePath(p).includes("/verses/mushaf/");
}

function getCurrentHistoryKey(): number {
  if (typeof window === "undefined") return 0;
  const st = window.history.state as Record<string, unknown> | null;
  const meta = st?.["sveltekit:metadata"] as Record<string, unknown> | undefined;
  const metaIdx = meta && typeof meta.historyIndex === "number" ? meta.historyIndex : null;
  const legacyIdx = st && typeof st["sveltekit:index"] === "number" ? st["sveltekit:index"] : null;
  const key = metaIdx ?? legacyIdx;
  if (key !== null && Number.isFinite(key) && key >= 0) {
    lastKnownKey = key;
    return key;
  }
  return lastKnownKey;
}

export function recordAppRoute(pathname: string): void {
  if (typeof window === "undefined") return;
  const key = getCurrentHistoryKey();
  const normalized = normalizePath(pathname);
  const existingPos = routeEntries.findIndex((e) => e.key === key);
  if (existingPos >= 0) {
    routeEntries[existingPos].path = normalized;
    return;
  }
  // Drop forward entries from any abandoned branch beyond the current key
  while (routeEntries.length > 0 && routeEntries[routeEntries.length - 1].key > key) {
    routeEntries.pop();
  }
  routeEntries.push({ key, path: normalized });
}

export function registerMushafBackHandler(handler: MushafBackHandler): () => void {
  mushafHandler = handler;
  return () => {
    if (mushafHandler === handler) {
      mushafHandler = null;
    }
  };
}

function findPreviousNonMushafDelta(): number | null {
  const curKey = getCurrentHistoryKey();
  const curPos = routeEntries.findIndex((e) => e.key === curKey);
  if (curPos <= 0) return null;
  for (let i = curPos - 1; i >= 0; i--) {
    if (!isMushafPath(routeEntries[i].path)) {
      return i - curPos; // negative delta (typically -1)
    }
  }
  return null;
}

function hasPreviousSpaEntry(): boolean {
  const curKey = getCurrentHistoryKey();
  const curPos = routeEntries.findIndex((e) => e.key === curKey);
  return curPos > 0;
}

export function handleAppBack(
  nativeCanGoBack = false,
  nonMushafBackSteps = 0,
): BackOutcome {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return "exit";
  }

  // Priority 1a: Dismiss the topmost open modal/sheet <dialog>
  const openDialogs = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]"));
  if (openDialogs.length > 0) {
    const topDialog = openDialogs[openDialogs.length - 1];
    topDialog.close();
    return "handled";
  }

  // Priority 1b: Dismiss the topmost open <details> menu or popover (Settings, Surah selector, Extra nav)
  const openMenus = Array.from(document.querySelectorAll<HTMLDetailsElement>("details[open]"));
  if (openMenus.length > 0) {
    const topMenu = openMenus[openMenus.length - 1];
    topMenu.open = false;
    return "handled";
  }

  // Priority 2: Dismiss the Ayah action panel and clear transient selection
  if (mushafHandler?.dismissAyahActions()) {
    return "handled";
  }
  const fallbackDismiss = document.querySelector<HTMLElement>(
    "[data-mushaf-dismiss-selection], .mushaf-v2-ayah-close, .mushaf-actionbar-close, .mushaf-inspector-close",
  );
  if (fallbackDismiss && fallbackDismiss.offsetParent !== null) {
    fallbackDismiss.click();
    return "handled";
  }

  // Priority 3: Hide visible immersive reader controls while remaining on the current Mushaf page
  if (mushafHandler?.hideImmersiveControls()) {
    return "handled";
  }

  const currentPath = normalizePath(window.location.pathname);

  // Priority 4 & 5 (Mushaf): Exit to actual previous app screen, or Home ("/") if none exists
  if (isMushafPath(currentPath)) {
    mushafHandler?.prepareExit();
    // Prefer the exact native WebBackForwardList negative delta to the previous non-Mushaf screen
    // (immune to any same-route hash entries, while invoking window.history.go so SvelteKit snapshots restore).
    if (Number.isInteger(nonMushafBackSteps) && nonMushafBackSteps < 0) {
      window.history.go(nonMushafBackSteps);
      return "handled";
    }
    const spaDelta = findPreviousNonMushafDelta();
    if (spaDelta !== null) {
      window.history.go(spaDelta);
      return "handled";
    }
    if (navigateHomeFn) {
      void navigateHomeFn();
    } else {
      window.location.replace("/");
    }
    return "handled";
  }

  // Non-Mushaf routes: go back to prior screen if available, else Home or exit app from Home
  const onHome = currentPath === "/";
  if (!onHome) {
    if (hasPreviousSpaEntry()) {
      window.history.back();
      return "handled";
    }
    if (nativeCanGoBack) {
      return "web_back";
    }
    if (navigateHomeFn) {
      void navigateHomeFn();
    } else {
      window.location.replace("/");
    }
    return "handled";
  }

  return "exit";
}

export function installBackNavigation(navigateHome: () => void | Promise<void>): () => void {
  navigateHomeFn = navigateHome;
  if (typeof window === "undefined") {
    return () => {
      navigateHomeFn = null;
    };
  }
  recordAppRoute(window.location.pathname);
  const win = window as unknown as {
    __FATHAKER_HANDLE_BACK__?: (nativeCanGoBack?: boolean, nonMushafBackSteps?: number) => BackOutcome;
  };
  win.__FATHAKER_HANDLE_BACK__ = (nativeCanGoBack = false, nonMushafBackSteps = 0) =>
    handleAppBack(Boolean(nativeCanGoBack), Number(nonMushafBackSteps || 0));
  return () => {
    navigateHomeFn = null;
    delete win.__FATHAKER_HANDLE_BACK__;
  };
}
