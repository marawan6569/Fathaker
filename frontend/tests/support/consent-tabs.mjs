/**
 * Several tabs of one browser, each with the real `src/lib/analytics/index.ts`, for the tests of which choice counts.
 *
 * As in a real browser, a tab sees its own changes of the storage at once and those of others later, messages come by
 * another way than those, and both can take any time. Every part can fail in one tab alone, and its clock can be off.
 */
import path from "node:path";
import { build } from "vite";

const ENTRY = path.resolve(import.meta.dirname, "../../src/lib/analytics/index.ts");
const GLOBALS = ["window", "document", "localStorage", "location", "navigator", "performance", "matchMedia", "BroadcastChannel", "Date", "console", "__FATHAKER_ANALYTICS__"];
/** ANALYTICS_ENTRY tests the module of another checkout. The project's own tsconfig needs files that SvelteKit generates first. */
const [{ output }] = await build({
  configFile: false, logLevel: "silent", tsconfig: path.join(import.meta.dirname, "plain.tsconfig.json"),
  build: { write: false, minify: false, lib: { entry: process.env.ANALYTICS_ENTRY ?? ENTRY, formats: ["iife"], name: "analytics" } },
});
const load = new Function(...GLOBALS, `${output[0].code}\nreturn analytics;`);

export const PARTS = ["read storage", "write storage", "read cookies", "write cookies"];
export const HOUR = 3_600_000;

export class Browser {
  now = 1_800_000_000_000;
  stored = null;
  cookie = false;
  /** Every change of the stored choice, in the order in which they happened. */
  changes = [];
  tabs = [];

  open(faults = [], ahead = 0) {
    const tab = new Tab(this, faults, ahead);
    this.tabs.push(tab);
    tab.enter();
    return tab;
  }

  /** Everything that is on its way arrives. */
  settle() {
    for (let round = 0; this.tabs.some((tab) => tab.waiting.length); round++) {
      if (round > 50) throw new Error(`the tabs never agree: ${this.changes.slice(-6).map(({ value }) => value).join(", ")}`);
      for (const tab of this.tabs) tab.receive();
    }
  }
}

class Tab {
  /** What has been sent to this tab and not arrived. Between tabs, storage and messages keep no common order. */
  waiting = [];
  sent = 0;
  clicking = false;
  #listeners = {};
  #own = -1; // its latest change of the storage: earlier ones of others are not taken over any more

  constructor(browser, faults, ahead) {
    Object.assign(this, { browser, ahead, faults: new Set(faults), cache: browser.stored });
    const tab = this;
    const may = (part) => { if (tab.faults.has(part)) throw new DOMException(part, "SecurityError"); };
    const change = (value) => {
      if (value === tab.cache) return;
      const index = browser.changes.push({ value, by: tab, clicking: tab.clicking }) - 1;
      [tab.cache, tab.#own, browser.stored] = [value, index, value];
      for (const other of browser.tabs) if (other !== tab) other.waiting.push({ way: "storage", run: () => other.#changed(index, value) });
    };
    const listen = (name, listener) => (this.#listeners[name] ??= []).push(listener);
    this.window = { addEventListener: listen };
    const globals = {
      window: this.window,
      document: {
        addEventListener: listen, hidden: false, visibilityState: "visible",
        get cookie() { may("read cookies"); return browser.cookie ? "fathaker-analytics-refused=1" : ""; },
        set cookie(text) { may("write cookies"); if (text.startsWith("fathaker-analytics-refused=")) browser.cookie = !text.includes("max-age=0"); },
      },
      localStorage: {
        getItem: (key) => { may("read storage"); return key.endsWith("consent-3") ? tab.cache : null; },
        setItem: (key, value) => { may("write storage"); change(value); },
        removeItem: (key) => { may("write storage"); if (key.endsWith("consent-3")) change(null); },
      },
      location: { protocol: "https:", origin: "https://test" },
      navigator: {},
      performance: { timeOrigin: browser.tabs.length },
      matchMedia: () => ({ matches: false }),
      BroadcastChannel: class {
        postMessage(data) {
          if (tab.faults.has("messages")) return;
          for (const other of browser.tabs) if (other !== tab) other.waiting.push({ way: "message", run: () => other.channel?.onmessage?.({ data: structuredClone(data) }) });
        }
        constructor() { tab.channel = this; }
      },
      Date: { now: () => browser.now + tab.ahead },
      console: { debug: () => tab.sent++, error() {} },
      __FATHAKER_ANALYTICS__: { environment: "debug" },
    };
    this.analytics = load(...GLOBALS.map((name) => globals[name]));
    this.analytics.consent.subscribe((answer) => (this.answer = answer));
    this.analytics.consentProblem.subscribe((problem) => (this.problem = problem));
  }

  #changed(index, value) {
    if (index < this.#own) return;
    this.cache = value;
    for (const run of this.#listeners.storage ?? []) run({ key: "fathaker-analytics-consent-3" });
  }

  /** What is on its way arrives here, or only what comes by one way. */
  receive(way) {
    const now = this.waiting.filter((item) => !way || item.way === way);
    this.waiting = this.waiting.filter((item) => !now.includes(item));
    for (const { run } of now) run();
  }
  /** Opens a page and says whether that was reported. */
  enter() {
    const before = this.sent;
    this.analytics.track("page_view", {}, { route: "/radio/" });
    return this.sent > before;
  }
  choose(answer) {
    this.clicking = true;
    this.analytics.setConsent(answer);
    this.clicking = false;
    this.browser.now += 1; // no two clicks in the same moment, unless a test says so
  }
  agree() { this.choose("granted"); }
  refuse() { this.choose("denied"); }
  repair() { this.faults.clear(); }
  close() { this.browser.tabs.splice(this.browser.tabs.indexOf(this), 1); }
}
