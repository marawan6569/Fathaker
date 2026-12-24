/**
 * Several tabs of one browser, each with the real `src/lib/analytics/index.ts`, for the tests of which choice counts.
 *
 * As in a real browser, a tab sees its own changes of the storage and the cookies at once and those of others later. These
 * two and the messages come by three ways, which keep no common order and can take any time. So one click, which changes
 * several of them, can be seen by halves. Every part can fail in one tab alone, and its clock can be off.
 */
import path from "node:path";
import { build } from "vite";

const ENTRY = path.resolve(import.meta.dirname, "../../src/lib/analytics/index.ts");
const GLOBALS = ["window", "document", "localStorage", "location", "navigator", "performance", "matchMedia", "BroadcastChannel", "setTimeout", "Date", "console", "__FATHAKER_ANALYTICS__"];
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
  /** Every change of the stored choice and of the cookie, in the order in which they happened. */
  changes = [];
  cookieChanges = [];
  tabs = [];

  /** `unseen` ("storage" or "cookie"): the page starts so early that it does not see the latest change of that yet. */
  open(faults = [], ahead = 0, unseen = null) {
    const tab = new Tab(this, faults, ahead, unseen);
    this.tabs.push(tab);
    tab.enter();
    return tab;
  }

  /** Everything that is on its way arrives, and some time passes. */
  settle() {
    for (let round = 0; this.tabs.some((tab) => tab.waiting.length || tab.timers.length); round++) {
      if (round > 50) throw new Error(`the tabs never agree: ${this.changes.slice(-6).map(({ value }) => value).join(", ")}`);
      for (const tab of this.tabs) tab.receive();
      for (const tab of this.tabs) tab.later();
    }
  }
}

class Tab {
  /** What has been sent to this tab and not arrived. */
  waiting = [];
  sent = 0;
  clicking = false;
  #listeners = {};
  /** What the page does as soon as it has heard everything that has arrived, or a moment later. */
  timers = [];
  /** Its latest changes: earlier ones of others are not taken over any more. */
  #own = { storage: -1, cookie: -1 };

  constructor(browser, faults, ahead, unseen) {
    Object.assign(this, { browser, ahead, faults: new Set(faults), cache: browser.stored, cookie: browser.cookie });
    const tab = this;
    const may = (part) => { if (tab.faults.has(part)) throw new DOMException(part, "SecurityError"); };
    const change = (value) => {
      if (value === tab.cache) return;
      const index = browser.changes.push({ value, before: browser.stored, by: tab, clicking: tab.clicking }) - 1;
      [tab.cache, tab.#own.storage, browser.stored] = [value, index, value];
      for (const other of browser.tabs) if (other !== tab) other.waiting.push({ way: "storage", run: () => other.#changed(index, value) });
    };
    /** Nobody is told of a changed cookie. */
    const refuse = (value) => {
      const index = browser.cookieChanges.push({ value, before: browser.cookie }) - 1;
      [tab.cookie, tab.#own.cookie, browser.cookie] = [value, index, value];
      for (const other of browser.tabs) if (other !== tab) other.waiting.push({ way: "cookie", run: () => other.#cookieChanged(index, value) });
    };
    if (unseen === "storage" && browser.changes.length) {
      const [index, { value, before }] = [browser.changes.length - 1, browser.changes.at(-1)];
      this.cache = before;
      this.waiting.push({ way: "storage", run: () => this.#changed(index, value) });
    }
    if (unseen === "cookie" && browser.cookieChanges.length) {
      const [index, { value, before }] = [browser.cookieChanges.length - 1, browser.cookieChanges.at(-1)];
      this.cookie = before;
      this.waiting.push({ way: "cookie", run: () => this.#cookieChanged(index, value) });
    }
    const listen = (name, listener) => (this.#listeners[name] ??= []).push(listener);
    this.window = { addEventListener: listen };
    const globals = {
      window: this.window,
      document: {
        addEventListener: listen, hidden: false, visibilityState: "visible",
        get cookie() { may("read cookies"); return tab.cookie ? "fathaker-analytics-refused=1" : ""; },
        set cookie(text) { may("write cookies"); if (text.startsWith("fathaker-analytics-refused=")) refuse(!text.includes("max-age=0")); },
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
      setTimeout: (run, delay = 0) => void tab.timers.push({ run, delay }),
      Date: { now: () => browser.now + tab.ahead },
      console: { debug: () => tab.sent++, error() {} },
      __FATHAKER_ANALYTICS__: { environment: "debug" },
    };
    this.analytics = load(...GLOBALS.map((name) => globals[name]));
    this.analytics.consent.subscribe((answer) => (this.answer = answer));
    this.analytics.consentProblem.subscribe((problem) => (this.problem = problem));
  }

  #changed(index, value) {
    if (index < this.#own.storage) return;
    this.cache = value;
    for (const run of this.#listeners.storage ?? []) run({ key: "fathaker-analytics-consent-3" });
  }

  #cookieChanged(index, value) {
    if (index >= this.#own.cookie) this.cookie = value;
  }

  /** What is on its way arrives here, or only what comes by these ways. */
  receive(...ways) {
    const now = this.waiting.filter((item) => !ways.length || ways.includes(item.way));
    this.waiting = this.waiting.filter((item) => !now.includes(item));
    for (const { run } of now) run();
    this.later(0);
  }
  /** A moment passes. */
  later(delay = Infinity) {
    const now = this.timers.filter((timer) => timer.delay <= delay);
    this.timers = this.timers.filter((timer) => !now.includes(timer));
    for (const { run } of now) run();
  }
  /** Opens a page and says whether that was reported. */
  enter() {
    const before = this.sent;
    this.analytics.track("page_view", {}, { route: "/radio/" });
    this.later(0);
    return this.sent > before;
  }
  choose(answer) {
    this.clicking = true;
    this.analytics.setConsent(answer);
    this.clicking = false;
    this.later(0);
    this.browser.now += 1; // no two clicks in the same moment, unless a test says so
  }
  agree() { this.choose("granted"); }
  refuse() { this.choose("denied"); }
  repair() { this.faults.clear(); }
  close() { this.browser.tabs.splice(this.browser.tabs.indexOf(this), 1); }
}
