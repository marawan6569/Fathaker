#!/usr/bin/env node
/**
 * Phase 6E.2: that the heading, the total, the rows and the next rows of the search page belong to one search, in real
 * Chromium with the real search worker. Every state that the page goes through is compared with the right answer.
 *
 *   npm run test:search-e2e      P5_PUBLISHED_REPO=<published repository> for the Quran instead of neutral words
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { resultsBucket } from "../src/lib/analytics/events.ts";
import { eventually, hit, start, stop, visit, wait } from "./support/analytics-browser.mjs";
import { searchOracle, wideCorpus } from "./support/search-corpus.mjs";

const published = process.env.P5_PUBLISHED_REPO;
const WORDS = published
  ? { many: "موسى", some: "الصلاة", other: "مريم", few: "سندس", none: "زقزقة", ends: "الرحيم", surah: 2, sharing: ["عيسى", "موسى"], page: 2 }
  : { many: "نهر", some: "جسر", other: "قلم", few: "وحيد", none: "غائب", ends: "جبل", surah: 2, sharing: ["شجر", "نهر"], page: 2 };
const { many, some, other, few, none, ends, surah, sharing } = WORDS;
const NOTHING = "لم يتم العثور على نتائج";
let oracle;

/** In the page: what is to be seen now, everything that was to be seen, and what the worker is asked and answers. */
const control = () => {
  const look = () => {
    const results = document.querySelector("#results"), more = document.querySelector(".ds-more");
    if (!results) return null;
    return {
      text: /«(.*)»/.exec(results.querySelector("h2")?.textContent ?? "")?.[1] ?? "",
      count: results.querySelector(".result-count span")?.textContent ?? "",
      note: results.querySelector(".empty-state, .v2-searching-note")?.textContent ?? "",
      total: Number(results.dataset.count), mode: results.dataset.matchMode,
      rows: [...document.querySelectorAll("article.ds-result")].map((row) => [row.dataset.verseKey, row.querySelector(".verse-text").textContent.trim()]),
      more: more ? !more.disabled : null,
    };
  };
  window.look = look;
  window.seen = [];
  const record = () => { const now = JSON.stringify(look()); if (now !== "null" && now !== window.seen.at(-1)) window.seen.push(now); };
  document.addEventListener("DOMContentLoaded", () => new MutationObserver(record).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }));
  // `hold` keeps "requests" or "answers" in `held`, and `fail` turns answers into errors.
  window.asked = [];
  window.held = [];
  const { postMessage } = Worker.prototype;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.kind !== "search") return postMessage.call(this, message, ...rest);
    window.asked.push([message.query.text, message.query.offset]);
    const send = () => postMessage.call(this, message, ...rest);
    window.hold === "requests" ? window.held.push(send) : send();
  };
  const { set, get } = Object.getOwnPropertyDescriptor(Worker.prototype, "onmessage");
  Object.defineProperty(Worker.prototype, "onmessage", {
    configurable: true, get,
    set(listener) {
      set.call(this, (event) => {
        const given = window.fail && event.data?.kind === "result" ? { data: { kind: "error", seq: event.data.seq, error: "" } } : event;
        window.hold === "answers" ? window.held.push(() => listener.call(this, given)) : listener.call(this, given);
      });
    },
  });
  window.release = (backwards) => { window.hold = ""; const all = window.held.splice(0); for (const run of backwards ? all.reverse() : all) run(); };
};

/** A visitor on the search page. */
async function searching(t, { analytics = "off", ...options } = {}) {
  const choice = { off: undefined, accepted: "granted", declined: "denied" }[analytics];
  const app = await visit(t, analytics === "off" ? "off" : "staging", { at: "/verses/search/", choice, init: control, ...options });
  const p = app.page;
  const box = p.locator("#search-text"), button = p.locator("#search-btn"), more = p.locator(".ds-more");
  const run = (work, arg) => p.evaluate(work, arg);
  const look = () => run(() => window.look());
  const page = {
    app, p, box, button, more, look,
    hold: (what) => run((value) => (window.hold = value), what),
    release: (backwards = false) => run((value) => window.release(value), backwards),
    waiting: (n) => eventually(() => run(() => window.held.length), (count) => count === n, `${n} are held`),
    asked: () => run(() => window.asked),
    submit: async (text) => { await box.fill(text); await button.click(); },
    mode: (name) => p.locator(`[data-match-choice="${name}"]`).click(),
    /** Waits until this is shown, and nothing is on its way: the search, its options and how many rows. */
    async shows(text, rows = 12, options = {}) {
      const { total } = oracle.find(text, options);
      const wanted = Math.min(rows, total);
      const now = await eventually(look, (view) => view && view.total === total && view.rows.length === wanted && view.more !== false && view.mode === (options.matchMode ?? "contains") && view.text === (total ? text : ""), `${rows} rows of ${text}`);
      right(now, text, options);
      assert.equal(now.more, wanted < total ? true : null, "whether there is more");
      return now;
    },
    /** Every state since the last time was a right one: of one of these searches, or empty. */
    async neverWrong(...searches) {
      const views = (await run(() => window.seen.splice(0))).map((view) => JSON.parse(view));
      assert.ok(views.length, "something has changed");
      for (const view of views) {
        if (!view.rows.length && view.total === 0) assert.deepEqual([view.text, view.count, view.more], ["", "", null], "nothing of a search that is not shown");
        else {
          const [, options] = searches.map((one) => [one].flat()).find(([text, { matchMode = "contains", ...rest } = {}]) => text === view.text && matchMode === view.mode && oracle.find(text, { matchMode, ...rest }).total === view.total) ?? assert.fail(`shown, but not searched for: ${JSON.stringify(view).slice(0, 300)}`);
          right(view, view.text, options);
        }
      }
      assert.deepEqual(app.errors.filter((message) => message !== "broken tag"), []);
      return views;
    },
  };
  return page;
}

/** Heading, total, and the identity and text of every row. */
function right(view, text, options = {}) {
  const { total, rows } = oracle.find(text, options);
  const about = `${text} ${JSON.stringify(options)}`;
  assert.equal(view.total, total, about);
  assert.deepEqual(view.rows.map(([key]) => key), rows.slice(0, view.rows.length), about);
  for (const [key, displayed] of view.rows) assert.equal(displayed, oracle.text(key), `${about}: the text of ${key}`);
  if (total > 2) assert.ok(view.count.startsWith(total.toLocaleString("ar-EG", { useGrouping: false })), `${about}: ${view.count}`);
}

describe(`the search page, with ${published ? "the Quran" : "neutral words"}`, { concurrency: 5 }, () => {
  before(async () => {
    const repo = await start("off", "staging", published ? { published } : { corpus: wideCorpus });
    oracle = searchOracle(repo);
    const { core } = oracle.dataset;
    const texts = new Map(oracle.answer({ ayahRange: [1, core.ayahs.length], limit: core.ayahs.length }).hits.map(({ verseKey, displayText }) => [verseKey, displayText.trim()]));
    oracle.text = (key) => texts.get(key);
  });
  after(stop);

  test("what is expected here is right by itself", { skip: !published }, () => {
    // The plain text of each ayah comes from another source than the index, and is searched here letter by letter.
    const { core, search } = oracle.dataset;
    for (const word of [many, some, other, few, none, ends, ...sharing]) for (const [matchMode, fits] of [["contains", "includes"], ["suffix", "endsWith"]]) {
      const expected = core.ayahs.flatMap(([s, n], i) => (search.legacyCompat.plain[i][fits](word) ? [`${s}:${n}`] : []));
      assert.deepEqual(oracle.find(word, { matchMode }).rows, expected, `${word}, ${matchMode}`);
    }
    assert.deepEqual(oracle.find("الصلاة").rows.slice(0, 12), "2:3 2:43 2:45 2:83 2:110 2:153 2:177 2:238 2:277 4:43 4:77 4:101".split(" "));
    assert.deepEqual(oracle.find("موسى").rows.slice(0, 13), "2:51 2:53 2:54 2:55 2:60 2:61 2:67 2:87 2:92 2:108 2:136 2:246 2:248".split(" "));
    assert.deepEqual([oracle.find("الصلاة").total, oracle.find("موسى").total], [61, 131]);
  });

  for (const analytics of ["off", "accepted", "declined"]) {
    test(`«المزيد» right after a new search never continues the last one, with analytics ${analytics}`, async (t) => {
      const page = await searching(t, { analytics });
      const { p, more, box, submit, hold, waiting, release } = page;
      let asked = 0;
      for (const first of [some, other]) {
        await submit(first);
        await page.shows(first);
        await hold("requests");
        await box.fill(many);
        // At once: both buttons as a visitor's program or a very quick finger would press them.
        await p.evaluate(() => { document.querySelector("#search-btn").click(); document.querySelector(".ds-more").click(); });
        const place = await more.boundingBox();
        await p.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
        await more.press("Enter").catch(() => {});
        await waiting(1);
        const meanwhile = await page.look();
        right(meanwhile, first);
        assert.equal(meanwhile.more, false, "the button does nothing now");
        await release();
        await page.shows(many);
        await more.click();
        await page.shows(many, 24);
        assert.deepEqual((await page.asked()).slice(asked), [[first, 0], [many, 0], [many, 12]]);
        asked += 3;
        await page.neverWrong(first, many);
      }
      if (analytics !== "accepted") return assert.deepEqual(page.app.requests, []);
      await hit(page.app, "search", 4);
      assert.deepEqual(page.app.named("search").map(({ params }) => [params.search_term, params.results]), [some, many, other, many].map((text) => [text, resultsBucket(oracle.find(text).total)]), "the next rows are no search");
    });
  }

  test("a search with ayahs in common with the one before does not break the page", async (t) => {
    const page = await searching(t);
    const [first, second] = sharing;
    await page.submit(first);
    await page.shows(first);
    await page.box.fill(second);
    await page.p.evaluate(() => { document.querySelector("#search-btn").click(); document.querySelector(".ds-more").click(); });
    await page.shows(second);
    await page.neverWrong(first, second);
    assert.equal(await page.p.locator("#search-text").count(), 1);
  });

  test("the next rows that are on their way are given up for a new search, in whatever order the answers come", async (t) => {
    const page = await searching(t);
    for (const backwards of [false, true]) {
      await page.submit(some);
      await page.shows(some);
      await page.hold("answers");
      await page.more.click();
      await page.submit(many);
      await page.waiting(2);
      await page.release(backwards);
      await page.shows(many);
      await page.neverWrong(some, many);
    }
  });

  test("of many quick searches the last one is shown, also if the answers come backwards", async (t) => {
    const page = await searching(t);
    const words = [many, other, few, none, some, many, other, some];
    for (const text of words) await page.submit(text);
    await page.shows(some);
    await page.neverWrong(...words);
    await page.hold("answers");
    for (const text of [some, many, none, other]) {
      await page.box.fill(text);
      await page.box.press("Enter");
      await wait(150); // the worker answers each, and none is shown
    }
    await eventually(() => page.p.evaluate(() => window.held.length), (n) => n >= 4, "answers are held");
    right(await page.look(), some);
    await page.release(true);
    await page.shows(other);
    await page.neverWrong(some, other);
  });

  test("every row of a long list comes once and in order, however often the button is pressed", async (t) => {
    const page = await searching(t);
    await page.submit(many);
    const { total } = oracle.find(many);
    for (let rows = 12; rows < total; rows += 12) {
      await page.shows(many, rows);
      await page.p.evaluate(() => { for (let i = 0; i < 6; i++) document.querySelector(".ds-more")?.click(); });
    }
    const { rows } = await page.shows(many, total);
    assert.equal(new Set(rows.map(([key]) => key)).size, total);
    assert.equal((await page.asked()).length, Math.ceil(total / 12));
    await page.neverWrong(many);
  });

  test("changed options apply to the search that is shown or running", async (t) => {
    const page = await searching(t);
    const suffix = { matchMode: "suffix" };
    await page.hold("requests");
    await page.submit(ends);
    await page.mode("suffix"); // before the first answer
    await page.waiting(2);
    await page.release();
    await page.shows(ends, 12, suffix);
    await page.more.click();
    await page.shows(ends, 24, suffix);
    await page.hold("requests");
    await page.mode("contains");
    await page.p.evaluate(() => document.querySelector(".ds-more").click());
    await page.release();
    await page.shows(ends);
    await page.p.locator("details.ds-advanced summary").click();
    await page.p.locator("#v2-surah-select").selectOption({ index: surah });
    await page.shows(ends); // nothing before it is submitted
    await page.hold("requests");
    await page.p.locator(".v2-adv-actions button[type=submit]").click();
    await page.p.evaluate(() => document.querySelector(".ds-more")?.click());
    await page.release();
    await page.shows(ends, 12, { surah });
    await page.p.getByRole("button", { name: "مسح الفلاتر" }).click();
    await page.shows(ends);
    await page.neverWrong([ends, suffix], ends, [ends, { surah }]);
  });

  test("a search without results leaves nothing of the one before", async (t) => {
    const page = await searching(t);
    await page.submit(many);
    await page.shows(many);
    await page.hold("requests");
    await page.submit(none);
    await page.p.evaluate(() => document.querySelector(".ds-more").click());
    await page.release();
    assert.equal((await page.shows(none)).note, NOTHING);
    await page.submit(few);
    await page.shows(few);
    assert.deepEqual((await page.asked()).map(([, offset]) => offset), [0, 0, 0]);
    await page.neverWrong(many, none, few);
  });

  test("a search that fails or is cleared changes nothing of what is shown", async (t) => {
    const page = await searching(t);
    const { p } = page;
    const fail = (value) => p.evaluate((on) => (window.fail = on), value);
    await page.submit(some);
    await page.shows(some);
    await fail(true);
    await page.submit(many);
    await eventually(async () => (await page.look()).note, Boolean, "it says so");
    right(await page.look(), some);
    await page.more.click();
    await eventually(async () => (await page.look()).more, Boolean, "failed as well");
    right(await page.look(), some);
    await fail(false);
    await page.more.click();
    assert.equal((await page.shows(some, 24)).note, "");
    await page.neverWrong(some);

    await page.hold("requests");
    await page.submit(many);
    await p.getByRole("button", { name: "مسح نص البحث" }).click();
    await page.release();
    await wait(800);
    const { rows, total, note, more } = await page.look();
    assert.deepEqual([rows, total, note, more], [[], 0, "", null], "it was given up");
    await page.submit(other);
    await page.shows(other);
    await page.neverWrong(some, other);
  });

  test("Back, Forward and a reload show the search that was left, with as many rows", async (t) => {
    const page = await searching(t);
    const { p, app } = page;
    await page.submit(many);
    for (let rows = 12; rows <= 36; rows += 12) {
      await page.shows(many, rows);
      if (rows < 36) await page.more.click();
    }
    const list = async (text, rows) => { await p.waitForURL(/verses\/search/); await page.shows(text, rows); };
    await p.locator(".ds-result-open").nth(29).click();
    await p.waitForURL(/mushaf/);
    await p.goBack();
    await list(many, 36);
    await p.goForward();
    await p.waitForURL(/mushaf/);
    await p.goBack();
    await list(many, 36);
    await page.more.click();
    await list(many, 48);
    // Changed in the form, but not searched for.
    await page.box.fill(other);
    await p.locator("details.ds-advanced summary").click();
    await p.locator("#v2-surah-select").selectOption({ index: surah });
    await app.go("/radio/");
    await p.waitForURL(/radio/);
    await p.goBack();
    await list(many, 48);
    assert.deepEqual([await page.box.inputValue(), await p.locator("#v2-surah-select").evaluate((select) => select.selectedIndex)], [other, surah]);
    await p.reload();
    await list(many, 48);
    await page.neverWrong(many);
    // Left while another search runs, that is the one to come back to.
    await p.locator("#v2-surah-select").selectOption({ index: 0 });
    await page.hold("requests");
    await page.button.click();
    await app.go("/radio/");
    await p.waitForURL(/radio/);
    await p.evaluate(() => (window.hold = ""));
    await p.goBack();
    await list(other, 12);
    await page.neverWrong(many, other);
  });

  test("without a network everything works as before", async (t) => {
    const page = await searching(t);
    await page.p.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
    await page.app.context.setOffline(true);
    await page.p.reload();
    await page.p.waitForFunction(() => document.querySelector("#status")?.dataset.ready === "true");
    await page.submit(some);
    await page.shows(some);
    await page.box.fill(many);
    await page.p.evaluate(() => { document.querySelector("#search-btn").click(); document.querySelector(".ds-more").click(); });
    await page.shows(many);
    await page.more.click();
    await page.shows(many, 24);
    await page.neverWrong(some, many);
  });

  test("analytics that break do not reach the search", async (t) => {
    // The filter of the search terms begins with `normalize`. The search itself runs in its worker.
    const page = await searching(t, { analytics: "accepted", tag: "broken" });
    await page.p.evaluate(() => {
      String.prototype.normalize = () => { throw new Error("no filter"); };
      navigator.sendBeacon = () => { throw new Error("no beacon"); };
    });
    await page.submit(some);
    await page.shows(some);
    await page.more.click();
    await page.shows(some, 24);
    await page.submit(none);
    assert.equal((await page.shows(none)).note, NOTHING);
    await page.submit(many);
    await page.shows(many);
    await page.p.locator(".ds-result-open").first().click();
    await page.p.waitForURL(/mushaf/);
    await page.p.goBack();
    await page.shows(many);
    await page.neverWrong(some, none, many);
    assert.deepEqual(page.app.named("search"), []);
  });

  test("a result that is opened belongs to the search it is shown for, also while another one runs", async (t) => {
    const page = await searching(t, { analytics: "accepted" });
    const { p, app } = page;
    const params = (key) => { const [s, a] = key.split(":").map(Number); return { surah_id: `surah_${String(s).padStart(3, "0")}`, ayah_number: `ayah_${String(a).padStart(3, "0")}` }; };
    await page.submit(some);
    await page.shows(some);
    await hit(app, "search");
    await page.hold("requests");
    await page.submit(many);
    await p.locator(".ds-result-open").nth(1).click();
    await p.waitForURL(/mushaf/);
    await p.evaluate(() => (window.hold = ""));
    await p.goBack();
    await page.shows(many); // it was awaited when the page was left
    await p.locator(".ds-result-open").nth(2).click();
    await p.waitForURL(/mushaf/);
    await hit(app, "search_result_open", 2);
    const opened = app.named("search_result_open").map(({ params: { surah_id, ayah_number, selection } }) => ({ surah_id, ayah_number, selection }));
    assert.deepEqual(opened, [{ ...params(oracle.find(some).rows[1]), selection: "first" }, { ...params(oracle.find(many).rows[2]), selection: "uncounted" }]);
    assert.deepEqual(app.named("search").map(({ params: { search_term, results } }) => [search_term, results]), [[some, resultsBucket(oracle.find(some).total)]], "what was never shown is not reported");
  });
});
