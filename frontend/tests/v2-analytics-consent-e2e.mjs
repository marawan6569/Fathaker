#!/usr/bin/env node
/**
 * Phase 6E.2: that consent holds when storage fails, tabs compete or answers come late, and that every event
 * belongs to its own consent, page, search and stretch of reading. Began as the findings of the audit of R1.
 *
 *   npm run test:analytics-e2e      GTAG_JS=<saved gtag.js> for Google's real tag, see support/analytics-browser.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { assertCatalog, assertPrivate, COOKIES, eventually, hit, KEY, REAL_TAG, start, stop, visit, wait } from "./support/analytics-browser.mjs";

const SHOTS = process.env.SCREENSHOT_DIR;
/** Longer than any event is on its way. The real tag sends in groups. */
const settle = () => wait(REAL_TAG ? 6000 : 1000);
const breakStorage = (...methods) => {
  for (const method of methods) Storage.prototype[method] = () => { throw new DOMException("full", "QuotaExceededError"); };
};
const slowSearch = () => {
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    const delay = message?.kind === "search" ? window.searchDelay : 0;
    delay ? setTimeout(() => post.call(this, message, ...rest), delay) : post.call(this, message, ...rest);
  };
};
const hideable = () => {
  let hidden = false;
  Object.defineProperty(document, "hidden", { get: () => hidden });
  window.setHidden = (value) => { hidden = value; document.dispatchEvent(new Event("visibilitychange")); };
};
const problem = (page) => page.getByTestId("analytics-problem");
const frames = (page) => page.locator('iframe[src^="/analytics/"]').count();

describe("consent and attribution", { concurrency: 6 }, () => {
  before(() => start("staging", "preview"));
  after(stop);

  test("the question names what is sent, treats both answers alike and leads to the policy", async (t) => {
    const app = await visit(t, "staging");
    const notice = app.page.getByTestId("analytics-notice");
    await notice.waitFor();
    const text = (await notice.innerText()).replace(/\s+/g, " ");
    const essential = [
      "تشمل الإحصائيات استخدامك للإذاعات والمفضلة، ومدة الاستماع والقراءة، والسور التي تختارها، والآيات التي تفتحها من نتائج البحث، وعبارات البحث التي تكتبها، بما فيها عمليات البحث التي لم تُظهر نتائج.",
      "لا نرسل إلى Google Analytics موضع قراءتك المحفوظ أو نصوص الآيات المحفوظة، ونعمل على استبعاد البيانات الشخصية من عبارات البحث.",
      "يمكنك استخدام جميع المميزات دون الموافقة، وتغيير اختيارك في أي وقت.",
    ];
    for (const part of ["ساعدنا في تحسين فذكّر 🤍", "هل تسمح لنا باستخدام Google Analytics لفهم كيفية استخدام التطبيق وتحسين تجربتك؟", ...essential]) assert.ok(text.includes(part), part);
    assert.doesNotMatch(text, /الدينية/);
    await notice.getByRole("button", { name: "أوافق", exact: true }).focus();
    await app.page.keyboard.press("Tab");
    assert.equal(await app.page.evaluate(() => document.activeElement.textContent), "لا، شكرًا");
    for (const width of [320, 1200]) {
      await app.page.setViewportSize({ width, height: 900 });
      const [yes, no] = await notice.locator("button").evaluateAll((all) => all.map((b) => { const { width, height } = b.getBoundingClientRect(); return [Math.round(width), Math.round(height)]; }));
      assert.deepEqual(yes, no, "the same size");
      assert.ok(yes[1] >= 44);
      assert.ok(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no overflow at ${width}`);
      if (SHOTS) await notice.screenshot({ path: path.join(SHOTS, `consent-${width}.png`) });
    }
    await notice.getByRole("link", { name: "سياسة الخصوصية" }).click();
    const policy = app.page.getByTestId("privacy-page");
    await policy.waitFor();
    assert.match(await policy.innerText(), /مسودة لم تُعتمد بعد[\s\S]*Google Analytics[\s\S]*الدينية[\s\S]*14 شهرًا/);
    if (SHOTS) await app.page.screenshot({ path: path.join(SHOTS, "privacy.png"), fullPage: true });
    await app.settings();
    const settings = (await app.page.getByTestId("settings-analytics").innerText()).replace(/\s+/g, " ");
    for (const part of essential) assert.ok(settings.includes(part), "the settings say the same before they allow it");
    assert.deepEqual(await app.page.locator("[data-analytics-choice]").evaluateAll((all) => all.map((b) => b.ariaPressed)), ["false", "false"], "nothing is chosen yet");
    if (SHOTS) await app.page.getByTestId("settings-analytics").screenshot({ path: path.join(SHOTS, "consent-settings.png") });
    assert.deepEqual([app.requests, await app.cookies(), app.errors], [[], [], []], "reading about it is no consent");
  });

  for (const [name, broken, afterRestart] of [["cannot be written", ["setItem"], null], ["cannot be written or removed", ["setItem", "removeItem"], "denied"]]) {
    test(`a withdrawal holds although the stored choice ${name}`, async (t) => {
      const app = await visit(t, "staging", { choice: "granted" });
      const other = await app.open("/radio/");
      await hit(app, "page_view", 2);
      await app.settings();
      await app.page.evaluate(breakStorage, broken[0]);
      for (const method of broken.slice(1)) await app.page.evaluate(breakStorage, method);
      await app.choose("غير مسموح");
      await wait(300);
      const sent = app.requests.length;
      assert.deepEqual([await app.frames(), await frames(other), await app.cookies()], [0, 0, []], "in the other tab too");
      await app.go("/radio/");
      await other.locator("a.station-title").first().click();
      await other.locator("h1.detail-title").waitFor();
      await settle();
      assert.deepEqual([app.requests.length, await app.frames(), await app.cookies()], [sent, 0, []]);
      assert.equal(await problem(app.page).count(), 0, "it is stored after all");
      await other.close();
      // `visit` writes the choice only into an empty storage, so look at what the page left behind.
      const cookie = await app.page.evaluate(() => document.cookie.includes("fathaker-analytics-refused=1"));
      assert.equal(cookie, afterRestart === "denied");
      if (!cookie) return;
      await app.page.reload();
      await app.go("/verses/search/");
      await settle();
      assert.deepEqual([app.requests.length, await app.frames()], [sent, 0], "after a restart, although the old grant is still there");
      await app.settings();
      await app.choose("مسموح");
      await app.go("/radio/");
      await eventually(() => app.requests.length, (n) => n > sent, "and it can be allowed again");
    });
  }

  const breakEverything = () => {
    const { setItem, removeItem } = Storage.prototype;
    Storage.prototype.setItem = Storage.prototype.removeItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    Object.defineProperty(document, "cookie", { configurable: true, get: () => "", set: () => {} });
    window.repair = () => { Object.assign(Storage.prototype, { setItem, removeItem }); delete document.cookie; };
  };

  test("a tab that heard of an unstored withdrawal does not undo a later grant", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await hit(app, "page_view");
    const other = await app.open("/radio/");
    await app.settings();
    await app.page.evaluate(breakEverything);
    await app.choose("غير مسموح");
    await problem(other).waitFor();
    await app.page.evaluate(() => window.repair());
    await app.choose("مسموح");
    await problem(other).waitFor({ state: "detached" });
    await other.locator("a.station-title").first().click();
    await hit(app, "radio_open");
    assert.equal(await app.page.evaluate((key) => localStorage.getItem(key), KEY), "granted");
  });

  test("a withdrawal that nothing can store holds, warns, and is stored as soon as that works", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await hit(app, "page_view");
    await app.settings();
    await app.page.evaluate(breakEverything);
    await app.choose("غير مسموح");
    await problem(app.page).waitFor();
    assert.match(await problem(app.page).innerText(), /أوقفنا الإحصائيات الآن/);
    const sent = app.requests.length;
    await app.go("/radio/");
    await app.page.locator("a.station-title").first().click();
    await problem(app.page).waitFor(); // on the other pages too
    await settle();
    assert.deepEqual([app.requests.length, await app.frames()], [sent, 0]);
    await app.page.evaluate(() => window.repair());
    await app.go("/verses/search/");
    await problem(app.page).waitFor({ state: "detached" });
    assert.equal(await app.page.evaluate((key) => localStorage.getItem(key), KEY), "denied");
  });

  test("a grant that cannot be stored is not used", async (t) => {
    const app = await visit(t, "staging");
    await app.page.evaluate(breakStorage, "setItem");
    await app.agree();
    await problem(app.page).waitFor();
    assert.match(await problem(app.page).innerText(), /بقيت الإحصائيات متوقفة/);
    await app.go("/verses/search/");
    await settle();
    assert.deepEqual([app.requests, await app.cookies(), await app.frames()], [[], [], 0]);
    assert.equal(await app.page.getByTestId("analytics-notice").count(), 1, "it can be answered again");
  });

  test("tabs follow each other through quick changes, and answers to earlier questions are void", async (t) => {
    const app = await visit(t, "staging", { init: () => {
      if (sessionStorage.seen) return;
      sessionStorage.seen = 1;
      for (const key of ["fathaker-analytics-consent", "fathaker-analytics-consent-2"]) localStorage.setItem(key, "granted");
    } });
    await app.page.getByTestId("analytics-notice").waitFor();
    assert.deepEqual([app.requests, await app.page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("consent")))], [[], []]);
    const other = await app.open("/radio/");
    await app.settings();
    for (const answer of ["مسموح", "غير مسموح", "مسموح", "غير مسموح", "مسموح"]) await app.choose(answer);
    await wait(300);
    assert.equal(await app.page.evaluate((key) => localStorage.getItem(key), KEY), "granted", "the other tab did not undo it");
    await other.locator("a.station-title").first().click();
    await hit(app, "radio_open");
    await app.choose("غير مسموح");
    await wait(300);
    assert.deepEqual([await app.frames(), await frames(other)], [0, 0]);
  });

  test("a withdrawal while the tag is loading leaves nothing behind, and a tag that never comes is given up", async (t) => {
    const app = await visit(t, "staging", { choice: "granted", tag: "silent" });
    await eventually(() => app.requests.length, (n) => n === 1, "the tag was asked for");
    await app.settings();
    await app.choose("غير مسموح");
    assert.equal(await app.frames(), 0);
    await app.choose("مسموح");
    await app.go("/radio/");
    await eventually(app.frames, (n) => n === 1, "tried again after the new consent");
    await eventually(app.frames, (n) => n === 0, "given up after 20 s", 25_000);
    await app.go("/verses/search/");
    await wait(300);
    assert.deepEqual([await app.frames(), app.hits], [0, []], "and not tried again at once");
  });

  test("cookies of other websites below the same domain are neither used nor changed", async (t) => {
    const foreign = [
      { name: "_ga", value: "GA1.1.111111.222222", domain: ".example.test", path: "/" },
      { name: "_ga_6NHQ4PT7XH", value: "GS2.1.live", domain: ".example.test", path: "/" },
      { name: "_ga", value: "GA1.1.333333.444444", domain: "preview.example.test", path: "/" },
    ];
    const app = await visit(t, "preview", { cookies: foreign });
    const all = async () => (await app.context.cookies()).map(({ name, value, domain }) => ({ name, value, domain, path: "/" }));
    const others = async () => (await all()).filter(({ name }) => !COOKIES.includes(name));
    const own = async () => (await all()).filter(({ name }) => COOKIES.includes(name));
    const sorted = (list) => list.map((c) => JSON.stringify(c)).sort();
    const untouched = async (when) => assert.deepEqual(sorted(await others()), sorted(foreign), when);
    await wait(1000);
    await untouched("without an answer");
    await app.agree();
    await app.go("/verses/search/");
    await hit(app, "page_view");
    assert.deepEqual((await own()).map(({ name, domain }) => [name, domain]).sort(), COOKIES.map((name) => [name, "preview.example.test"]));
    await untouched("while it is allowed");
    const clients = () => [...new Set(app.hits.map(({ client }) => client))];
    const [first] = clients();
    assert.deepEqual([clients().length, ["111111.222222", "333333.444444"].includes(first)], [1, false], "an identifier of its own");
    await app.page.reload();
    await hit(app, "app_ready");
    assert.deepEqual(clients(), [first], "which a reload keeps");
    await app.settings();
    await app.choose("غير مسموح");
    assert.deepEqual(await own(), []);
    await untouched("after a refusal");
    await app.choose("مسموح");
    await app.go("/radio/");
    await eventually(clients, (list) => list.length === 2, "a new consent has a new identifier");
    await untouched("after a new consent");
  });

  test("the result of a search belongs to the consent under which it began", async (t) => {
    const app = await visit(t, "staging", { at: "/verses/search/", init: slowSearch });
    const slowly = (ms) => app.page.evaluate((delay) => (window.searchDelay = delay), ms);
    const begin = async (text) => { await app.page.locator("#search-text").fill(text); await app.page.locator("#search-btn").click(); };
    const shown = async () => eventually(() => app.page.locator("#results").getAttribute("data-seq"), (seq) => Number(seq) > last && (last = Number(seq)), "a result");
    let last = 0;
    await slowly(1200);
    await begin("كلمة"); // before consent, with results after it
    await app.agree();
    await shown();
    await begin("نور"); // without a result, under consent
    await shown();
    await begin("كلمة ثانية"); // replaced before it is answered
    await begin("العلم");
    await shown();
    await begin("sara@example.org");
    await shown();
    await settle();
    await begin("موسى"); // withdrawn and allowed again meanwhile
    for (const choice of ["denied", "granted"]) await app.page.evaluate(([key, value]) => {
      const oldValue = localStorage.getItem(key); // as another tab does it
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue: value }));
    }, [KEY, choice]);
    await shown();
    await slowly(0);
    await begin("الصبر");
    await shown();
    await hit(app, "search", 4);
    await settle();
    assert.deepEqual(app.named("search").map(({ params }) => [params.search_term, params.term_status, params.results, params.search_step]), [
      ["نور", "sent", "0", "first"], ["العلم", "sent", "2_10", "new_text"], [undefined, "withheld", "0", "new_text"], ["الصبر", "sent", "0", "first"],
    ]);
    for (const text of app.requests) assert.doesNotMatch(decodeURIComponent(text), /موسى|sara/);
    assertCatalog(app);
  });

  test("a favourite chosen before the consent is saved and not reported", async (t) => {
    const app = await visit(t, "staging", { at: "/verses/search/" });
    await app.search("كلمة");
    await app.page.evaluate(async () => { // keeps the storage busy
      const db = await new Promise((resolve) => { indexedDB.open("fathaker-product-v2").onsuccess = (event) => resolve(event.target.result); });
      const store = db.transaction("personal", "readwrite").objectStore("personal");
      const hold = () => { store.get("x").onsuccess = () => window.release || hold(); };
      hold();
    });
    const heart = app.page.locator(".ds-result .card-like-btn").first();
    await heart.click();
    await app.agree();
    await app.page.evaluate(() => (window.release = true));
    await eventually(() => heart.getAttribute("aria-pressed"), (pressed) => pressed === "true", "it is saved");
    await heart.click();
    await hit(app, "ayah_favorite");
    await settle();
    assert.deepEqual(app.named("ayah_favorite").map(({ params }) => params.change), ["removed"]);
  });

  test("each reported search has one first selection, wherever the visitor was in between", async (t) => {
    const app = await visit(t, "staging", { choice: "granted", at: "/verses/search/" });
    const open = async (n = 0) => { await app.page.locator(".ds-result-open").nth(n).click(); await app.page.waitForURL(/mushaf/); };
    const back = async (wanted) => { await app.page.goBack(); await app.page.waitForURL((url) => url.pathname === wanted); };
    await app.search("كلمة");
    await app.go("/radio/");
    await app.page.locator("a.station-title").first().waitFor();
    await app.go("/verses/search/");
    await app.page.locator("#search-text").waitFor();
    await app.search("العلم");
    await open();
    await back("/verses/search/");
    await open(1);
    for (const wanted of ["/verses/search/", "/radio/", "/verses/search/"]) await back(wanted);
    await open();
    await back("/verses/search/");
    await app.page.locator(".ds-result-open").first().waitFor();
    await settle(); // what the tag has not sent yet is lost with the page
    await app.page.reload(); // the results come back, but not the consent of that page load
    await open();
    await hit(app, "search_result_open", 4);
    assert.deepEqual(app.named("search_result_open").map(({ params }) => params.selection), ["first", "further", "first", "uncounted"]);
    assert.equal(app.named("search").length, 2, "shown again is not searched again");
  });

  test("a search from before the consent has no first selection", async (t) => {
    const app = await visit(t, "staging", { at: "/verses/search/" });
    await app.search("كلمة");
    await app.agree();
    await app.page.locator(".ds-result-open").first().click();
    await hit(app, "search_result_open");
    assert.deepEqual([app.named("search").length, app.named("search_result_open")[0].params.selection], [0, "uncounted"]);
  });

  test("a search in the address counts once, and never again by reloading or going back", async (t) => {
    const app = await visit(t, "staging", { choice: "granted", at: "/verses/search/?q=" + encodeURIComponent("كلمة") });
    await app.page.locator(".ds-result-open").first().waitFor();
    await hit(app, "search");
    await app.page.reload();
    await app.page.locator(".ds-result-open").first().waitFor();
    await app.go("/radio/");
    await app.page.locator("a.station-title").first().waitFor();
    await app.page.goBack();
    await app.page.locator(".ds-result-open").first().waitFor();
    await settle();
    assert.equal(app.named("search").length, 1);
    const chips = app.page.locator("[data-match-choice]");
    await chips.nth(1).click();
    await hit(app, "search", 2);
    await app.page.locator("#search-btn").click();
    await hit(app, "search", 3);
    assert.deepEqual(app.named("search").map(({ params }) => `${params.match_mode} ${params.search_step}`), ["contains first", "prefix first", "prefix repeated"]);
    assertPrivate(app);
  });

  test("every event names the page it happened on", async (t) => {
    const app = await visit(t, "staging", { at: "/" });
    await app.agree(); // on a page that is already open
    await hit(app, "library_status");
    await app.go("/radio/");
    await app.page.locator("a.station-title").first().click();
    await app.page.locator("main").getByRole("button", { name: /استمع|تشغيل/ }).first().click();
    await hit(app, "radio_play");
    await app.go("/verses/mushaf/");
    await hit(app, "mushaf_open");
    await wait(5500);
    await app.page.goBack(); // the reading ends when the station is already the page
    await hit(app, "radio_open", 2);
    await app.page.goBack();
    await hit(app, "page_view", 5);
    await app.page.goForward();
    await hit(app, "page_view", 6); // a page that is skipped before it is shown has no view
    await app.page.goForward();
    await hit(app, "mushaf_open", 2);
    await app.go("/verses/search/");
    await app.page.locator("#search-text").waitFor();
    await app.search("كلمة");
    await app.page.locator(".ds-result-open").first().click();
    await hit(app, "mushaf_open", 3);
    await app.page.locator('[data-testid="player-toggle"], #bottom-player button').first().click().catch(() => {});
    await settle();
    const [station, mushaf] = ["/radio/station/", "/verses/mushaf/"];
    assert.deepEqual(app.places("page_view"), ["/radio/", station, mushaf, station, "/radio/", station, mushaf, "/verses/search/", mushaf]);
    assert.deepEqual([...new Set(app.places("library_status"))], ["/"]);
    assert.deepEqual([...new Set([...app.places("radio_open"), ...app.places("radio_request"), ...app.places("radio_play")])], [station]);
    assert.deepEqual([...new Set([...app.places("mushaf_open"), ...app.places("mushaf_reading")])], [mushaf]);
    assert.ok(app.named("mushaf_reading").length >= 1);
    assert.deepEqual([...app.places("search"), ...app.places("search_result_open")], ["/verses/search/", "/verses/search/"]);
    // What the tag adds by itself has a page of the app as well, never the hidden one.
    for (const { name, page } of app.hits) assert.ok(REAL_TAG ? !page.includes("/analytics/") : true, name);
    assertPrivate(app);
    assertCatalog(app);
  });

  test("two short looks at the Mushaf are no reading, and a longer one is only itself", async (t) => {
    const app = await visit(t, "staging", { choice: "granted", at: "/verses/mushaf/", init: hideable });
    await hit(app, "mushaf_open");
    const hidden = (value) => app.page.evaluate((v) => window.setHidden(v), value);
    await hidden(true);
    for (const ms of [3000, 3000, 6000]) {
      await hidden(false);
      await wait(ms);
      await hidden(true);
    }
    await hit(app, "mushaf_reading");
    await settle();
    const seconds = app.named("mushaf_reading").map(({ params }) => Number(params.reading_seconds));
    assert.ok(seconds.length === 1 && seconds[0] >= 6 && seconds[0] <= 8, seconds.join());
  });

  test("an action in the library is reported with its end, not with the click", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await app.settings();
    await app.page.getByRole("button", { name: "فحص السلامة" }).click();
    await hit(app, "library_action");
    await app.page.getByRole("button", { name: "التحقق من التحديثات" }).click();
    await hit(app, "library_action", 2);
    assert.deepEqual(app.named("library_action").map(({ params }) => `${params.library_action} ${params.action_result}`), ["verify done", "check_update done"]);
    assertCatalog(app);
  });
});
