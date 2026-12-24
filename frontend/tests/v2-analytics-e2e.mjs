#!/usr/bin/env node
/**
 * Phase 6E.2: what the built website sends to Google Analytics while it is used, and what it does not. How the
 * choice itself is kept and what belongs to it is tested in v2-analytics-consent-e2e.mjs.
 *
 *   npm run test:analytics-e2e      GTAG_JS=<saved gtag.js> for Google's real tag, see support/analytics-browser.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { assertCatalog, assertPrivate, COOKIES, eventually, hit, KEY, REAL_TAG, start, stop, TAG_NAME, visit, wait } from "./support/analytics-browser.mjs";
import { corpusOf } from "./support/search-corpus.mjs";
import { PLANTED, TYPED } from "./support/search-phrases.mjs";

const SHOTS = process.env.SCREENSHOT_DIR;

describe(`website analytics with ${TAG_NAME}`, { concurrency: 6 }, () => {
  before(() => start("staging", "debug", "off", { corpus: corpusOf(["كلمة أولى العلم", "كلمة ثانية العلم", ...PLANTED].map((ayah) => ayah.split(" "))) }));
  after(stop);

  test("nothing is loaded, stored or sent before the choice or after a refusal", async (t) => {
    const app = await visit(t, "staging");
    const notice = app.page.getByTestId("analytics-notice");
    await notice.waitFor();
    if (SHOTS) await app.page.screenshot({ path: path.join(SHOTS, "analytics-notice.png") });
    const buttons = await notice.locator("button").evaluateAll((all) => all.map((b) => [b.textContent, Math.round(b.getBoundingClientRect().height), getComputedStyle(b).backgroundColor]));
    assert.deepEqual(buttons.map(([text]) => text), ["أوافق", "لا، شكرًا"]);
    assert.deepEqual(buttons[0].slice(1), buttons[1].slice(1), "both answers look the same");
    assert.ok(buttons.every(([, height]) => height >= 44));
    const use = async () => {
      await app.go("/verses/search/");
      await app.page.locator("#search-text").waitFor();
      await app.search("كلمة");
      await app.go("/radio/");
      await app.page.locator("a.station-title").first().click();
      await app.page.locator("h1.detail-title").waitFor();
      await wait(3500); // longer than the app takes to report its start
      assert.deepEqual([app.requests, await app.cookies(), await app.frames()], [[], [], 0]);
    };
    await use();
    await notice.getByRole("button", { name: "لا، شكرًا" }).click();
    await notice.waitFor({ state: "detached" });
    await app.page.reload();
    await use();
    assert.equal(await notice.count(), 0, "it is asked once");
    assert.equal(await app.page.evaluate((key) => localStorage.getItem(key)?.split(":")[0], KEY), "denied");
    assert.ok((await app.hook("getRadioState")).queued >= 2, "the station counters do not depend on analytics");
    assert.deepEqual(app.errors, []);
  });

  test("after agreeing, each page is reported once and without its address", async (t) => {
    const app = await visit(t, "staging", { at: "/verses/search/?q=" + encodeURIComponent("كلمة") + "&mode=prefix#page=1&ayah=1:2" });
    await app.page.locator(".ds-result-open").first().waitFor();
    await app.agree();
    await wait(3500); // longer than the app takes to report its start, which lies before the choice
    assert.deepEqual(app.names(), ["library_status"], "nothing from before the choice is sent afterwards, only how the library is now");
    assert.equal(app.named("library_status")[0].params.library, "ready");
    await app.go("/radio/");
    await hit(app, "page_view");
    await app.page.locator("a.station-title").first().click();
    await hit(app, "page_view", 2);
    await app.page.evaluate(() => { location.hash = "page=1&ayah=1:2"; });
    await app.page.goBack();
    await app.page.goBack();
    await hit(app, "page_view", 3);
    await app.go("/verses/mushaf/");
    await hit(app, "page_view", 4);
    await wait(1500);
    const views = app.named("page_view");
    assert.deepEqual(app.places("page_view"), ["/radio/", "/radio/station/", "/radio/", "/verses/mushaf/"]);
    assert.deepEqual([...new Set(views.map(({ params }) => params.app_mode))], ["browser"]);
    assert.deepEqual([app.named("library_status").length, app.named("library_install").length, app.named("app_ready").length], [1, 0, 0]);
    assert.equal(app.named("radio_open").length, 1, "an anchor is not another opening");
    assert.deepEqual(await app.cookies(), COOKIES);
    assertPrivate(app);
    assertCatalog(app);
    assert.deepEqual(app.errors, []);
  });

  test("opening a station is not playing it, and only sound counts as listening", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await app.page.locator("a.station-title", { hasText: "إذاعة القرآن" }).click();
    await hit(app, "radio_open");
    await wait(1000);
    assert.equal(app.named("radio_request").length, 0);
    const toggle = (title) => app.page.locator("main").getByRole("button", { name: title }).first();
    await toggle(/استمع|تشغيل/).click();
    await hit(app, "radio_play");
    await wait(3000);
    await toggle(/إيقاف/).click();
    await hit(app, "radio_listen");
    await wait(3000); // paused
    await toggle(/استمع|تشغيل|استئناف/).click();
    await hit(app, "radio_resume");
    await wait(2000);
    await app.go("/radio/");
    await app.page.locator("a.station-title", { hasText: "إذاعة ثانية" }).click();
    await app.page.locator("h1.detail-title", { hasText: "إذاعة ثانية" }).waitFor();
    await toggle(/استمع|تشغيل/).click();
    await hit(app, "radio_play", 2);
    await wait(1500);
    await app.page.goto("about:blank");
    await wait(500);
    // Chromium drops most of what a page under a service worker sends while it closes. See listening.ts.
    const last = app.named("radio_listen").slice(2).map(({ params }) => `${params.station_id} ${params.listen_end}`);
    assert.ok(["", "station_2 page_closed"].includes(last.join()), last.join());
    const listened = app.named("radio_listen").slice(0, 2).map(({ params }) => [params.station_id, params.listen_end, Number(params.listen_seconds)]);
    assert.deepEqual(listened.map((part) => part.slice(0, 2)), [["station_1", "paused"], ["station_1", "switched"]]);
    assert.ok(listened[0][2] >= 2 && listened[0][2] <= (REAL_TAG ? 10 : 5), `the pause is not counted: ${listened[0][2]}`);
    assert.ok(listened[1][2] >= 1 && listened[1][2] <= (REAL_TAG ? 15 : 8), `${listened[1][2]}`);
    assertPrivate(app);
    assertCatalog(app);
  });

  test("search, Mushaf and saved places report how they are used and never what", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await app.go("/verses/search/");
    await app.page.locator("#search-text").waitFor();
    const typed = ["كلمة", "كلمة ثانية", "ٱلعلم", "العلم", "كَلِمَةٌ", "الرحمن الرحيم", "سارة أحمد 01001234567", "sara@example.org", "سارة أحمد", "نور"];
    for (const query of typed) await app.search(query);
    await hit(app, "search", typed.length);
    const kept = ({ params }, ...keys) => keys.map((key) => params[key]).join(" ");
    assert.deepEqual(app.named("search").map((h) => kept(h, "results", "term_status", "search_term")), [
      "2_10 sent كلمة", "1 sent كلمة ثانية", "2_10 sent العلم", "2_10 sent العلم", "0 sent كلمة", "0 sent الرحمن الرحيم",
      "0 withheld ", "0 withheld ", "0 withheld ", "0 sent نور",
    ]);
    assert.equal(kept(app.named("search")[0], "match_mode", "match_style", "search_scope", "search_step"), "contains default text first");
    assert.deepEqual(app.named("search").slice(1).map((h) => kept(h, "search_step")), ["new_text", "new_text", "repeated", ...Array(6).fill("new_text")]);
    for (const text of app.requests) assert.doesNotMatch(decodeURIComponent(text), /01001234567|sara|example\.org|سارة|أحمد/);
    await app.search("كلمة");
    await app.page.locator(".ds-result .card-like-btn").first().click();
    await hit(app, "ayah_favorite");
    await app.page.locator(".verse-mutashabihat-btn").first().click();
    await hit(app, "mutashabihat_open");
    await app.page.locator("dialog[open]").waitFor();
    await app.page.keyboard.press("Escape");
    await app.page.locator(".ds-result-open").first().click();
    await app.page.waitForURL(/\/verses\/mushaf\/#page=1&ayah=1:1/);
    await hit(app, "search_result_open");
    await hit(app, "mushaf_open");
    // The same search again: going back is no new search, and its second result no second success.
    await app.page.goBack();
    await app.page.locator(".ds-result-open").nth(1).click();
    await hit(app, "search_result_open", 2);
    assert.deepEqual(app.named("search_result_open").map((h) => kept(h, "surah_id", "ayah_number", "selection")), ["surah_001 ayah_001 first", "surah_001 ayah_002 further"]);
    assert.equal(app.named("search").length, typed.length + 1);
    assert.equal(app.named("mutashabihat_open")[0].params.surah_id, "surah_001");
    assert.equal(app.named("surah_open").length, 0, "a page that shows a surah does not open it");
    const surahs = app.page.locator("#mushaf-v2-surah-select"); // the search has a list of surahs too, as a filter
    await surahs.evaluate((select) => { select.value = "1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await hit(app, "surah_open");
    assert.equal(app.named("surah_open")[0].params.surah_id, "surah_001");
    await app.hook("saveBookmark", { page: 1, verseKey: "1:2", mode: "printed" }, "سورة اختبار");
    await hit(app, "bookmark");
    await wait(5500);
    await app.go("/radio/");
    await hit(app, "mushaf_reading");
    assert.deepEqual([...app.places("mushaf_open"), ...app.places("mushaf_reading")], Array(3).fill("/verses/mushaf/"));
    assert.deepEqual([...app.places("search_result_open"), ...app.places("surah_open")], ["/verses/search/", "/verses/search/", "/verses/mushaf/"]);
    const reading = app.named("mushaf_reading").at(-1);
    assert.ok(Number(reading.params.reading_seconds) >= 5 && Number(reading.params.reading_seconds) < 30);
    assertPrivate(app);
    assertCatalog(app);
    const stored = await app.page.evaluate(() => JSON.stringify([Object.keys(localStorage), document.cookie]));
    assert.doesNotMatch(stored, /[\u0600-\u06ff]|1:2/);
  });

  test("names, addresses and codes are found by the search and not reported, whatever the library has", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await app.go("/verses/search/");
    await app.page.locator("#search-text").waitFor();
    await hit(app, "page_view", 2); // until the frame is there, only 20 events wait for it
    const shown = [];
    for (const [i, [typed]] of TYPED.entries()) {
      await app.search(typed);
      // Google's tag passes on 20 events at once and then five a second. Nobody searches that fast, but this test would.
      if (i % 15 === 14) await hit(app, "search", i + 1);
      shown.push(await app.page.evaluate(() => [Number(document.querySelector("#results").dataset.count), document.querySelectorAll("article.ds-result").length, document.querySelector("#search-text").value]));
    }
    assert.deepEqual(shown, TYPED.map(([typed, found]) => [found, found, typed]), "the search and its field do not know of the filter");
    await hit(app, "search", TYPED.length);
    assert.deepEqual(app.named("search").map(({ params }) => [params.results, params.term_status, params.search_term]), TYPED.map(([, found, term]) => [String(found), term === undefined ? "withheld" : "sent", term]));
    const sent = app.requests.map((text) => decodeURIComponent(text.replaceAll("+", " ")).toLowerCase()).join("\n");
    assert.doesNotMatch(sent, /zelvia|quill|canary|circle|testville|الكناري|الزهور|التجربة|المصادق|34.56|٣٤|(?<![\p{L}\d])1[79] /u);
    assertPrivate(app);
    assertCatalog(app);
    assert.deepEqual(app.errors, []);
  });

  test("a refusal later ends it in every tab and removes the identifier", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    const other = await app.open("/radio/");
    await app.page.goto(app.base + "/المكتبة/");
    const settings = app.page.getByTestId("settings-analytics");
    await settings.waitFor();
    await hit(app, "page_view", 2);
    if (SHOTS) await settings.screenshot({ path: path.join(SHOTS, "analytics-settings.png") });
    assert.equal((await app.cookies()).length, 2);
    await settings.getByRole("button", { name: "غير مسموح" }).click();
    await wait(300);
    const sent = app.requests.length;
    assert.deepEqual([await app.cookies(), await app.frames(), await other.locator('iframe[src^="/analytics/"]').count()], [[], 0, 0]);
    await other.locator("a.station-title").first().click();
    await other.locator("h1.detail-title").waitFor();
    await app.go("/radio/");
    await wait(6000); // the real tag sends in groups
    assert.equal(app.requests.length, sent, "nothing is sent after the refusal, not even what was waiting");
    assert.deepEqual(await app.cookies(), []);
    await other.close(); // it would report its own start
    await app.page.goto(app.base + "/المكتبة/");
    await app.page.getByTestId("settings-analytics").getByRole("button", { name: "مسموح", exact: true }).click();
    const events = app.names().length;
    await wait(3500);
    assert.deepEqual(app.names().slice(events), ["library_status"], "once for this consent");
    await app.go("/radio/");
    await eventually(() => app.names().length, (n) => n > events + 1, "it can be allowed again");
    assertPrivate(app);
  });

  test("an installed web app says so, and listening in the background is told apart", async (t) => {
    const app = await visit(t, "staging", { choice: "granted", init: () => {
      Object.defineProperty(navigator, "standalone", { value: true });
      let hidden = false;
      Object.defineProperty(document, "hidden", { get: () => hidden });
      window.setHidden = (value) => { hidden = value; document.dispatchEvent(new Event("visibilitychange")); };
    } });
    await hit(app, "page_view");
    assert.equal(app.named("page_view")[0].params.app_mode, "installed");
    await app.page.locator("a.station-title").first().click();
    const button = (title) => app.page.locator("main").getByRole("button", { name: title }).first();
    await button(/استمع|تشغيل/).click();
    await hit(app, "radio_play");
    await wait(2100);
    await app.page.evaluate(() => window.setHidden(true));
    await wait(3100);
    await app.page.evaluate(() => window.setHidden(false));
    await wait(1100);
    await button(/إيقاف/).click();
    await hit(app, "radio_listen");
    const [{ params }] = app.named("radio_listen");
    const [heard, background] = [Number(params.listen_seconds), Number(params.background_seconds)];
    assert.ok(background >= 2 && background <= 5 && heard >= background + 2, `${heard} ${background}`);
    assertPrivate(app);
    assertCatalog(app);
  });

  for (const tag of ["blocked", "broken", "emptied"]) {
    test(`a ${tag} tag changes nothing for the visitor`, async (t) => {
      const app = await visit(t, "staging", { choice: "granted", tag });
      await app.go("/verses/search/");
      await app.page.locator("#search-text").waitFor();
      await app.search("كلمة");
      assert.equal(await app.page.locator(".ds-result-open").count(), 2);
      await app.go("/radio/");
      await app.page.locator("a.station-title").first().click();
      await app.page.locator("main").getByRole("button", { name: /استمع|تشغيل/ }).first().click();
      await app.page.locator("main").getByRole("button", { name: /إيقاف/ }).first().waitFor();
      await wait(3500);
      if (tag === "blocked") assert.deepEqual([app.blocked, app.requests], [1, []], "it is not requested again and again");
      assert.equal(app.hits.length, 0);
      assertPrivate(app);
      assert.deepEqual(app.errors.filter((e) => e !== "broken tag"), []);
    });
  }

  test("what happens without a connection is not sent later", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await hit(app, "library_status"); // the last event of a start
    await app.context.setOffline(true);
    const before = app.names().length;
    await app.go("/verses/search/");
    await app.page.locator("#search-text").waitFor();
    await app.search("كلمة");
    await app.context.setOffline(false);
    await hit(app, "connection_restored");
    await wait(1000);
    assert.deepEqual(app.names().slice(before), ["connection_restored"]);
    assertPrivate(app);
  });

  test("a debug build collects in memory and contacts nobody", async (t) => {
    const app = await visit(t, "debug", { choice: "granted" });
    await app.go("/verses/search/");
    await app.page.locator("#search-text").waitFor();
    await app.search("كلمة");
    const events = await app.page.evaluate(() => window.__FATHAKER_ANALYTICS_DEBUG__);
    assert.deepEqual(events.map(({ name }) => name).filter((name) => !["app_ready", "library_status", "library_install"].includes(name)), ["page_view", "page_view", "search"]);
    assert.deepEqual(events.at(-1).params, {
      search_term: "كلمة", term_status: "sent", results: "2_10", match_mode: "contains", match_style: "default", search_scope: "text", search_step: "first", route: "/verses/search/", app_mode: "browser",
    });
    assert.deepEqual([app.requests, await app.cookies(), await app.frames()], [[], [], 0]);
    await app.page.evaluate((key) => localStorage.setItem(key, "denied"), KEY);
    await app.go("/radio/");
    await wait(300);
    assert.deepEqual(await app.page.evaluate(() => window.__FATHAKER_ANALYTICS_DEBUG__), [], "the stored choice is read for every event");
  });

  test("an ordinary build and a copy on another origin have no analytics at all", async (t) => {
    for (const [site, host] of [["off", "127.0.0.1"], ["staging", "localhost"]]) {
      const app = await visit(t, site, { host, choice: "granted" });
      await app.page.goto(app.base + "/المكتبة/");
      await app.page.locator(".settings-card").first().waitFor();
      await wait(3500);
      assert.equal(await app.page.getByTestId("settings-analytics").count(), 0, site);
      assert.deepEqual([app.requests, await app.cookies(), await app.frames()], [[], [], 0], site);
    }
  });
});
