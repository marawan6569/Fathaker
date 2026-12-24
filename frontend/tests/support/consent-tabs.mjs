/**
 * Several tabs of one browser, each with the real `src/lib/analytics/index.ts`, for the tests of which choice counts.
 *
 * As in a real browser, a tab sees its own changes of the storage and the cookies at once and those of others later. These
 * two and the messages come by three ways, which keep no common order and can take any time. So one click, which changes
 * several of them, can be seen by halves. Every part can fail in one tab alone, and its clock can be off.
 *
 * Who was first is known here by the order of the clicks alone. A tab may not send, or say that it is allowed, once it was
 * refused there or anything has arrived there that tells of that, also through other tabs, until somebody has allowed it
 * later and that was accepted. An attempt that fails is in the storage for a moment. While a tab sees it there it may go
 * by it, and it may go on saying so, but not sending, while it cannot look any more. `enter` sees to it in every test. It
 * knows nothing of revisions or of how the module compares them.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "vite";

const ENTRY = path.resolve(import.meta.dirname, "../../src/lib/analytics/index.ts");
const GLOBALS = ["window", "document", "localStorage", "location", "navigator", "performance", "matchMedia", "BroadcastChannel", "setTimeout", "clearTimeout", "Date", "console", "__FATHAKER_ANALYTICS__"];
/** ANALYTICS_ENTRY tests the module of another checkout. The project's own tsconfig needs files that SvelteKit generates first. */
const [{ output }] = await build({
  configFile: false, logLevel: "silent", tsconfig: path.join(import.meta.dirname, "plain.tsconfig.json"),
  build: { write: false, minify: false, lib: { entry: process.env.ANALYTICS_ENTRY ?? ENTRY, formats: ["iife"], name: "analytics" } },
});
const load = new Function(...GLOBALS, `${output[0].code}\nreturn analytics;`);

export const PARTS = ["read storage", "write storage", "read cookies", "write cookies"];
export const HOUR = 3_600_000;

export class Browser {
  /** What the clock says. It can be set, unlike the time that has passed. */
  now = 1_800_000_000_000;
  passed = 0;
  /** How many clicks there were, and which was the last that allowed it and was accepted. */
  clicks = 0;
  allowed = 0;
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

  pass(milliseconds) {
    this.now += milliseconds;
    this.passed += milliseconds;
  }

  /** The visitor deletes the data of this website in the settings of the browser. */
  clear() {
    [this.stored, this.cookie] = [null, false];
    for (const tab of this.tabs) tab.cleared();
  }

  /** Everything that is on its way arrives, also what is said in answer to it. Then a moment passes, until nothing happens any more. */
  settle() {
    const tabs = this.tabs.filter((tab) => !tab.away);
    for (let round = 0; tabs.some((tab) => tab.waiting.length || tab.timers.length); round++) {
      if (round > 50) throw new Error(`the tabs never agree: ${this.changes.slice(-6).map(({ value }) => value).join(", ")}`);
      if (tabs.some((tab) => tab.waiting.length)) for (const tab of tabs) tab.receive();
      else for (const tab of tabs) tab.later();
    }
  }
}

class Tab {
  /** What has been sent to this tab and not arrived. */
  waiting = [];
  /** The page sleeps, in the background or in the history of its tab. Nothing happens in it until `resume` or `comeBack`. */
  away = false;
  sent = 0;
  /** The click that is being handled. */
  click = null;
  /** The last click that refused it, as far as anything has arrived here that tells of it, and as far as the page could read that. */
  refusal = 0;
  known = 0;
  /** The click whose grant the page saw in the storage when it last read it, and the latest that it ever saw there. */
  #sees = 0;
  #saw = 0;
  /** The changes that have arrived here. */
  #at = { storage: -1, cookie: -1 };
  #sentAgainst = 0;
  #mistake = null;
  /** What is reported in the moment in which it is allowed was sent. */
  #begun = false;
  #listeners = {};
  /** What the page does as soon as it has heard everything that has arrived, or a moment later. */
  timers = [];
  /** Every event it has reported, every message it has sent, and every failure that the module kept to itself. */
  events = [];
  said = [];
  errors = [];
  /** Its latest changes: earlier ones of others are not taken over any more. */
  #own = { storage: -1, cookie: -1 };

  constructor(browser, faults, ahead, unseen) {
    Object.assign(this, { browser, ahead, faults: new Set(faults), cache: browser.stored, cookie: browser.cookie });
    const tab = this;
    const use = (part, work) => {
      if (tab.faults.has(part)) throw new DOMException(part, "SecurityError");
      try {
        return work();
      } catch (error) {
        tab.#mistake ??= error; // of this file. The module would take it for a fault of the browser.
        throw error;
      }
    };
    /** Whatever a refusing click does tells of it. Otherwise what says that it was refused tells of the last one known here. */
    const tells = (refused) => (refused || tab.click?.answer === "denied" ? tab.refusal : 0);
    const send = (way, told, run) => {
      for (const other of browser.tabs) if (other !== tab) other.waiting.push({ way, told, run: () => run(other) });
    };
    const change = (value) => {
      if (value === tab.cache) return;
      const told = tells(value?.startsWith("denied"));
      const index = browser.changes.push({ value, before: browser.stored, by: tab, click: tab.click, told }) - 1;
      [tab.cache, tab.#at.storage, tab.#own.storage, browser.stored] = [value, index, index, value];
      send("storage", told, (other) => other.#changed(index));
    };
    /** Nobody is told of a changed cookie. */
    const refuse = (value) => {
      const told = tells(value);
      const index = browser.cookieChanges.push({ value, before: browser.cookie, told }) - 1;
      [tab.cookie, tab.#at.cookie, tab.#own.cookie, browser.cookie] = [value, index, index, value];
      send("cookie", told, (other) => other.#cookieChanged(index));
    };
    for (const [way, changes, view, seen] of [
      ["storage", browser.changes, "cache", (index) => this.#changed(index)],
      ["cookie", browser.cookieChanges, "cookie", (index) => this.#cookieChanged(index)],
    ]) {
      const [index, last] = [changes.length - 1, changes.at(-1)];
      this.#at[way] = index;
      if (last && unseen === way) {
        this[view] = last.before;
        this.#at[way]--;
        this.waiting.push({ way, told: last.told, run: () => seen(index) });
      }
    }
    /** Null if a test has put there what is seen. */
    const seen = (way, changes, value) => (changes[this.#at[way]]?.value === value ? changes[this.#at[way]] : null);
    const readStorage = () => {
      const change = seen("storage", browser.changes, tab.cache);
      if (change?.value?.startsWith("denied")) tab.known = Math.max(tab.known, change.told);
      tab.#sees = change?.value?.startsWith("granted") ? change.click.order : 0;
      tab.#saw = Math.max(tab.#saw, tab.#sees);
      return tab.cache;
    };
    const readCookie = () => {
      if (tab.cookie) tab.known = Math.max(tab.known, seen("cookie", browser.cookieChanges, true)?.told ?? 0);
      return tab.cookie ? "fathaker-analytics-refused=1" : "";
    };
    const opened = browser.passed;
    const listen = (name, listener) => (this.#listeners[name] ??= []).push(listener);
    this.window = { addEventListener: listen };
    const globals = {
      window: this.window,
      document: {
        addEventListener: listen, hidden: false, visibilityState: "visible",
        get cookie() { return use("read cookies", readCookie); },
        set cookie(text) { use("write cookies", () => { if (text.startsWith("fathaker-analytics-refused=")) refuse(!text.includes("max-age=0")); }); },
      },
      localStorage: {
        getItem: (key) => use("read storage", () => (key.endsWith("consent-3") ? readStorage() : null)),
        setItem: (key, value) => use("write storage", () => change(value)),
        removeItem: (key) => use("write storage", () => { if (key.endsWith("consent-3")) change(null); }),
      },
      location: { protocol: "https:", origin: "https://test" },
      navigator: {},
      performance: { timeOrigin: browser.tabs.length, now: () => browser.passed - opened },
      matchMedia: () => ({ matches: false }),
      BroadcastChannel: class {
        postMessage(data) {
          if (tab.faults.has("messages")) return;
          const copy = structuredClone(data);
          tab.said.push(copy);
          send("message", tells(copy.answer === "denied" || copy.pending?.length), (other) => other.channel?.onmessage?.({ data: copy }));
        }
        constructor() { tab.channel = this; }
      },
      setTimeout: (run, delay = 0) => { const timer = { run, delay }; tab.timers.push(timer); return timer; },
      clearTimeout: (timer) => (tab.timers = tab.timers.filter((one) => one !== timer)),
      Date: { now: () => browser.now + tab.ahead },
      console: {
        debug(...event) {
          tab.sent++;
          tab.events.push(event);
          const refusal = Math.max(tab.refusal, tab.known);
          if (Math.max(browser.allowed, tab.#sees) <= refusal) tab.#sentAgainst = refusal;
        },
        error: (...what) => tab.errors.push(what),
      },
      __FATHAKER_ANALYTICS__: { environment: "debug" },
    };
    this.analytics = load(...GLOBALS.map((name) => globals[name]));
    this.analytics.consent.subscribe((answer) => (this.answer = answer));
    this.analytics.consentProblem.subscribe((problem) => (this.problem = problem));
    // As in the app, something is reported in the moment in which it is allowed.
    this.analytics.whenConsentChanges(() => { if (this.click) this.#begun = this.answer === "granted" && this.analytics.track("library_status", { library: "ready" }); });
  }

  #changed(index) {
    if (index < this.#own.storage) return;
    [this.cache, this.#at.storage] = [this.browser.changes[index].value, index];
    for (const run of this.#listeners.storage ?? []) run({ key: "fathaker-analytics-consent-3" });
  }

  #cookieChanged(index) {
    if (index >= this.#own.cookie) [this.cookie, this.#at.cookie] = [this.browser.cookieChanges[index].value, index];
  }

  cleared() {
    [this.cache, this.cookie, this.#at] = [null, false, { storage: -1, cookie: -1 }];
    for (const run of this.#listeners.storage) run({ key: null });
    this.later(0);
  }
  show() {
    for (const run of this.#listeners.visibilitychange) run({});
    this.later(0);
  }

  /** What is on its way arrives here, or only what comes by these ways. */
  receive(...ways) {
    const now = this.waiting.filter((item) => !ways.length || ways.includes(item.way));
    this.waiting = this.waiting.filter((item) => !now.includes(item));
    for (const { way, told, run } of now) {
      this.refusal = Math.max(this.refusal, told);
      if (way === "message") this.known = Math.max(this.known, told);
      run();
    }
    this.later(0);
  }
  /** A moment passes. */
  later(delay = Infinity) {
    const now = this.timers.filter((timer) => timer.delay <= delay);
    this.timers = this.timers.filter((timer) => !now.includes(timer));
    this.browser.pass(Math.max(0, ...now.map((timer) => timer.delay)));
    for (const { run } of now) run();
  }
  /** Opens a page and says whether that was reported. */
  enter() {
    const before = this.sent;
    this.analytics.track("page_view", {}, { route: "/radio/" });
    this.later(0);
    assert.ifError(this.#mistake);
    assert.equal(this.#sentAgainst, 0, `sent although click ${this.#sentAgainst} refused it and is known here, and nobody has allowed it since`);
    assert.ok(this.answer !== "granted" || this.known <= Math.max(this.browser.allowed, this.#saw), `says that it is allowed although click ${this.known} refused it and is known here`);
    return this.sent > before;
  }
  choose(answer) {
    this.click = { order: ++this.browser.clicks, answer };
    if (answer === "denied") this.refusal = this.known = this.click.order;
    const before = { sent: this.sent, answer: this.answer };
    this.analytics.setConsent(answer);
    if (answer === "granted" && this.accepted) {
      this.browser.allowed = this.click.order;
      assert.ok(this.#begun || before.answer === "granted", "it is allowed, but what is reported in that moment was not sent");
    } else assert.equal(this.sent, before.sent, "sent although it was not allowed");
    this.click = null;
    this.later(0);
    this.browser.pass(1); // no two clicks in the same moment, unless a test says so
  }
  /** What the visitor sees after having allowed it. */
  get accepted() { return this.answer === "granted" && this.problem === null; }
  agree() { this.choose("granted"); }
  refuse() { this.choose("denied"); }
  repair() { this.faults.clear(); }
  leave() { this.away = true; }
  /** From the background. What was said meanwhile is still waiting. */
  resume() { this.#wake("resume", {}); }
  /** From the history. What was said meanwhile has not reached it and never will. */
  comeBack() {
    this.waiting = this.waiting.filter(({ way }) => way !== "message");
    this.#wake("pageshow", { persisted: true });
  }
  /** What the page was about to do is long due by now, and happens before it hears anything. */
  #wake(name, event) {
    const due = [...this.timers];
    this.away = false;
    for (const run of this.#listeners[name] ?? []) run(event);
    for (const timer of due) if (this.timers.includes(timer)) {
      this.timers.splice(this.timers.indexOf(timer), 1);
      timer.run();
    }
    this.later(0);
  }
  close() { this.browser.tabs.splice(this.browser.tabs.indexOf(this), 1); }
}
