/**
 * Google Analytics on the website, in a hidden page of our own (`scripts/analytics-frame.mjs`).
 *
 * The tag of a GA4 property reports more than it is asked to: with "enhanced measurement" it sends the whole
 * address after every change of the history and the value of `?q=`, whatever `send_page_view` and
 * `page_location` say. Our addresses hold queries, verses and pages. Inside the frame there is no address,
 * title, link or field of the app to report, and removing the frame removes the tag.
 */
import type { Adapter, CookieScope } from ".";
import type { WireParams } from "./events.ts";

interface FrameWindow extends Window {
  /** Defined by the page in the frame. */
  fathakerAnalytics?: { send(name: string, params: WireParams): void; stop(): void };
}

const FRAME = "/analytics/frame.html";
/** Events of the first moments wait for the frame. There is no other queue, and none on disk. */
const MAX_WAITING = 20;
const RETRY_MS = 5 * 60_000;
/** After this the tag counts as blocked. */
const LOAD_MS = 20_000;

export function webAdapter({ id, cookies }: { id: string; cookies: CookieScope }): Adapter {
  let granted = false;
  let frame: HTMLIFrameElement | null = null;
  let waiting: Array<[string, WireParams]> = [];
  let retryAt = 0;
  const attention = attentionTimer();

  function close(): void {
    try {
      (frame?.contentWindow as FrameWindow | undefined)?.fathakerAnalytics?.stop();
    } catch {
      /* The page in the frame is not ours, for example an error page. Removing it is enough. */
    }
    frame?.remove();
    frame = null;
    waiting = [];
  }

  function open(): void {
    const opened = document.createElement("iframe");
    // Not `hidden`: without a layout the tag takes the page for scrolled to its end and reports that.
    opened.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;border:0;visibility:hidden";
    opened.title = "إحصائيات الاستخدام";
    opened.setAttribute("aria-hidden", "true");
    opened.tabIndex = -1;
    opened.referrerPolicy = "no-referrer";
    opened.src = FRAME;
    // The tag was blocked or could not be loaded.
    const failed = () => {
      if (frame !== opened) return;
      retryAt = performance.now() + RETRY_MS;
      close();
    };
    opened.addEventListener("analytics-failed", failed);
    const timeout = setTimeout(failed, LOAD_MS);
    opened.addEventListener("analytics-ready", () => clearTimeout(timeout));
    opened.addEventListener("load", () => {
      if (frame !== opened) return;
      const target = (opened.contentWindow as FrameWindow | null)?.fathakerAnalytics;
      if (!target) return failed();
      for (const [name, params] of waiting.splice(0)) target.send(name, params);
    });
    frame = opened;
    document.body.append(opened);
  }

  return {
    setConsent(next) {
      granted = next === "granted";
      attention(); // the time before belongs to nobody
      if (granted) return;
      close();
      // Without an answer nothing here has set a cookie, and an existing one is not ours to judge.
      if (next === "denied") removeCookies(id, cookies);
    },
    send(name, params) {
      const engagement_time_msec = attention();
      // An event without a connection is lost. Keeping it would be a second store of what someone did.
      if (!granted || !navigator.onLine) return false;
      if (!frame) {
        if (performance.now() < retryAt) return false;
        open();
      }
      const wire = { ...params, engagement_time_msec };
      const target = (frame?.contentWindow as FrameWindow | undefined)?.fathakerAnalytics;
      if (target) target.send(name, wire);
      else if (waiting.length < MAX_WAITING) waiting.push([name, wire]);
      else return false;
      return true;
    },
  };
}

/** Milliseconds since the last call during which the page was in front. A frame cannot know this itself. */
function attentionTimer(): () => number {
  let since: number | null = null;
  let total = 0;
  const update = () => {
    const now = performance.now();
    if (since !== null) total += now - since;
    since = document.visibilityState === "visible" && document.hasFocus() ? now : null;
  };
  update();
  document.addEventListener("visibilitychange", update);
  window.addEventListener("focus", update);
  window.addEventListener("blur", update);
  return () => {
    update();
    const ms = Math.round(total);
    total = 0;
    return ms;
  };
}

/** Exactly the two cookies of this environment's tag. Another website of the same domain may have its own. */
function removeCookies(id: string, { prefix, domain }: CookieScope): void {
  const scopes = domain === "none" ? [""] : ["", `;domain=${domain}`];
  for (const name of ["_ga", `_ga_${id.slice(2)}`]) {
    for (const scope of scopes) {
      try {
        document.cookie = `${prefix}${name}=;path=/;max-age=0${scope}`;
      } catch {
        /* Cookies are blocked. The others are still tried. */
      }
    }
  }
}
