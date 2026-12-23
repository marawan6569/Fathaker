/**
 * Google Analytics on the website, in a hidden page of our own (`scripts/analytics-frame.mjs`).
 *
 * The tag of a GA4 property reports more than it is asked to: with "enhanced measurement" it sends the whole
 * address after every change of the history and the value of `?q=`, whatever `send_page_view` and
 * `page_location` say. Our addresses hold queries, verses and pages. Inside the frame there is no address,
 * title, link or field of the app to report, and removing the frame removes the tag.
 */
import type { Adapter } from ".";
import type { WireParams } from "./events.ts";

interface FrameWindow extends Window {
  /** Defined by the page in the frame. */
  fathakerAnalytics?: { send(name: string, params: WireParams): void; stop(): void };
}

const FRAME = "/analytics/frame.html";
/** Events of the first moments wait for the frame. There is no other queue, and none on disk. */
const MAX_WAITING = 20;
const RETRY_MS = 5 * 60_000;

export function webAdapter(): Adapter {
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
    opened.title = "إحصاءات الاستخدام";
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
      granted = next;
      if (granted) return;
      close();
      removeCookies();
    },
    send(name, params) {
      const engagement_time_msec = attention();
      // An event without a connection is lost. Keeping it would be a second store of what someone did.
      if (!granted || !navigator.onLine) return;
      if (!frame) {
        if (performance.now() < retryAt) return;
        open();
      }
      const wire = { ...params, engagement_time_msec };
      const target = (frame?.contentWindow as FrameWindow | undefined)?.fathakerAnalytics;
      if (target) target.send(name, wire);
      else if (waiting.length < MAX_WAITING) waiting.push([name, wire]);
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

/** The tag's cookies, and those the previous website set under the same domain. */
function removeCookies(): void {
  const names = document.cookie.split(";").map((c) => c.split("=")[0]!.trim()).filter((n) => /^_ga(_|$)/.test(n));
  const labels = location.hostname.split(".");
  const domains = ["", ...labels.map((_, i) => `;domain=${labels.slice(i).join(".")}`)];
  for (const name of names) for (const domain of domains) document.cookie = `${name}=;path=/;max-age=0${domain}`;
}
