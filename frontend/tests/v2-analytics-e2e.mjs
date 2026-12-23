#!/usr/bin/env node
/**
 * Phase 6E.2: what the built website sends to Google Analytics, in real Chromium with its service worker.
 *
 * Nothing leaves this machine. Each browser resolves every other host to a server in this file, which
 * records what it gets. Playwright's own interception does not see what a closing page sends. In place of Google's tag there is a greedy one: it adds the address, title and
 * referrer of its page to every event and reports every change of the history, as the real one does.
 * GTAG_JS=/path/to/a/saved/gtag.js uses the real one instead, still without any request leaving.
 *
 *   npm run test:analytics-e2e
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";
import { PRODUCTION_WEB_ID } from "../scripts/analytics-config.mjs";
import { EVENTS } from "../src/lib/analytics/events.ts";
import { assertBuilt, buildSite, cleanCheckout } from "./support/disposable-build.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { approvedMutashabihat, buildSyntheticRepo, makeEd25519Key } from "./support/synthetic-release.mjs";

const ID = "G-STAGING01";
const KEY = "fathaker-analytics-consent-2";
const SHOTS = process.env.SCREENSHOT_DIR;

/** Runs in the page that loads it. */
function greedyTag(id) {
  const send = (name, params) => {
    if (window[`ga-disable-${id}`]) return;
    const url = new URL("https://www.google-analytics.com/g/collect");
    const seen = { v: 2, tid: id, en: name, dl: location.href, dt: document.title, dr: document.referrer, parent: document.querySelector("a")?.href ?? "" };
    const { allow_google_signals, allow_ad_personalization_signals, ...given } = { ...page, ...params };
    for (const [key, value] of Object.entries(seen)) url.searchParams.set(key, value);
    for (const [key, value] of Object.entries(given)) url.searchParams.set(`ep.${key}`, value);
    navigator.sendBeacon(url);
  };
  let page = {};
  const read = ([command, a, b]) => {
    if (command === "set") page = { ...page, ...a };
    if (command === "config") document.cookie = `_ga=GA1.1.1.1;path=/;max-age=1000`, (document.cookie = `_ga_${id.slice(2)}=GS2.1;path=/;max-age=1000`);
    if (command === "event") send(a, b);
  };
  window.dataLayer.forEach(read);
  window.dataLayer.push = (...items) => (items.forEach(read), 0);
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) { original.apply(this, args); send("page_view", {}); };
  }
}
const TAG = process.env.GTAG_JS
  ? fs.readFileSync(process.env.GTAG_JS, "utf8").replaceAll(PRODUCTION_WEB_ID, ID)
  : `(${greedyTag})(${JSON.stringify(ID)})`;

/** A minute of silence. */
const AUDIO = (() => {
  const bytes = Buffer.alloc(44 + 8000 * 60, 128);
  bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(8000, 28); bytes.writeUInt16LE(1, 32); bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(8000 * 60, 40);
  return bytes;
})();

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually(read, check, label, timeout = 20_000) {
  let value;
  for (const end = Date.now() + timeout; Date.now() < end; await wait(50)) if (check((value = await read()))) return value;
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}

let tmp, tls;
const sites = {};
const ports = {};
const servers = [];

before(async () => {
  tmp = createDisposableDir("fathaker-analytics-e2e-");
  const key = makeEd25519Key("syn-private-k1", "private_development");
  const station = (id, name) => ({ id, name, slug: name.replaceAll(" ", "-"), image: null, rank: id, likesCount: 0, viewsCount: 0 });
  const { repoDir } = buildSyntheticRepo(tmp, {
    trustDomain: "private_development", publicationMode: "private_development", channelName: "private-dev", signingKeys: [key], mutashabihatMutator: approvedMutashabihat(),
    packMutator: (packs) => {
      // The invented corpus gets one word of the list of search terms.
      for (const [name, pack] of Object.entries(packs)) packs[name] = JSON.parse(JSON.stringify(pack).replaceAll("هنا", "العلم"));
      packs["radio-catalog"].stations = [station(1, "إذاعة القرآن"), station(2, "إذاعة ثانية")];
    },
  });
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=recorder.test", "-keyout", path.join(tmp, "tls.key"), "-out", path.join(tmp, "tls.crt")], { stdio: "pipe" });
  tls = { key: fs.readFileSync(path.join(tmp, "tls.key")), cert: fs.readFileSync(path.join(tmp, "tls.crt")) };
  const media = path.join(tmp, "media");
  fs.mkdirSync(media);
  fs.writeFileSync(path.join(media, "catalog.json"), JSON.stringify({ revision: null, navigation: {}, audio: {}, stations: { 1: { url: "https://stream.test/1" }, 2: { url: "https://stream.test/2" } } }));
  for (const name of ["staging", "debug", "off"]) ports[name] = await freePort();
  const settings = {
    staging: { FATHAKER_ANALYTICS: "staging", FATHAKER_ANALYTICS_TARGET: "web", FATHAKER_ANALYTICS_ID: ID, FATHAKER_ANALYTICS_ORIGIN: `http://127.0.0.1:${ports.staging}` },
    debug: { FATHAKER_ANALYTICS: "debug" },
    off: {},
  };
  await Promise.all(Object.entries(settings).map(async ([name, env]) => {
    sites[name] = path.join(tmp, "sites", name);
    assertBuilt(await buildSite(cleanCheckout(tmp), { out: sites[name], repo: repoDir, media, mode: "private_development", roots: [key.trustRoot], env: { FATHAKER_RADIO_API: "same-origin", ...env } }));
    servers.push(spawn(process.execPath, [path.resolve(import.meta.dirname, "../scripts/serve-v2-product.mjs"), sites[name], repoDir, String(ports[name])], { stdio: ["ignore", "ignore", "inherit"] }));
    await eventually(() => fetch(`http://127.0.0.1:${ports[name]}/`).then((r) => r.ok, () => false), Boolean, "the site did not start");
  }));
});
after(async () => {
  for (const child of servers) child.kill();
  if (tmp) removeDisposableDir(tmp);
});

/** A visitor with an empty browser. `sent` is everything that a request to another host contained. */
async function visit(t, site, { choice, key = KEY, host = "127.0.0.1", tag = "works", at = "/radio/", init } = {}) {
  const app = { base: `http://${host}:${ports[site]}`, requests: [], hits: [], errors: [] };
  const recorder = https.createServer(tls, async (request, response) => {
    const url = new URL(request.url, `https://${request.headers.host}`);
    if (url.hostname === "stream.test") return response.writeHead(200, { "Content-Type": "audio/wav" }).end(AUDIO);
    let body = "";
    for await (const chunk of request) body += chunk;
    app.requests.push([url.href, body, ...request.rawHeaders].join("\n"));
    if (url.pathname === "/gtag/js") return response.writeHead(200, { "Content-Type": "text/javascript" }).end(tag === "broken" ? "throw new Error('broken tag')" : TAG);
    for (const line of body.split("\n")) {
      const all = new URLSearchParams(url.search);
      for (const [key, value] of new URLSearchParams(line)) all.set(key, value);
      const params = Object.fromEntries([...all].filter(([key]) => /^epn?\./.test(key)).map(([key, value]) => [key.replace(/^epn?\./, ""), value]));
      if (all.get("en")) app.hits.push({ id: all.get("tid"), name: all.get("en"), page: all.get("dl"), params });
    }
    response.writeHead(204, { "Access-Control-Allow-Origin": app.base, "Access-Control-Allow-Credentials": "true" }).end();
  });
  recorder.on("tlsClientError", (error, socket) => app.requests.push(`not https: ${socket.servername} ${error.code}`));
  await new Promise((resolve) => recorder.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true, args: [
    `--host-resolver-rules=MAP * 127.0.0.1:${recorder.address().port}, EXCLUDE 127.0.0.1, EXCLUDE localhost`, "--ignore-certificate-errors", "--autoplay-policy=no-user-gesture-required",
  ] });
  t.after(async () => { await browser.close(); recorder.closeAllConnections(); recorder.close(); });
  const context = await browser.newContext({ locale: "ar", viewport: { width: 1200, height: 900 } });
  app.context = context;
  if (tag === "blocked") {
    app.blocked = 0;
    await context.route("https://www.googletagmanager.com/**", (route) => (app.blocked++, route.abort("blockedbyclient")));
  }
  if (choice) await context.addInitScript(([key, value]) => localStorage.getItem(key) ?? localStorage.setItem(key, value), [key, choice]);
  if (init) await context.addInitScript(init);
  app.open = async (address) => {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => app.errors.push(error.message));
    page.on("console", (m) => /Content.Security.Policy|refused to frame/i.test(m.text()) && !/inline event handler/.test(m.text()) && app.errors.push(m.text()));
    await page.goto(app.base + address);
    await page.waitForFunction(() => document.querySelector("#status")?.dataset.ready === "true", null, { timeout: 30_000 });
    return page;
  };
  app.page = await app.open(at);
  app.names = () => app.hits.map(({ name }) => name).filter((name) => name in EVENTS);
  app.named = (name) => app.hits.filter((hit) => hit.name === name);
  app.frames = () => app.page.locator('iframe[src^="/analytics/"]').count();
  app.hook = (method, ...args) => app.page.evaluate(([m, a]) => window.__FATHAKER_V2_PRODUCT__[m](...a), [method, args]);
  app.cookies = async () => (await context.cookies()).map(({ name }) => name).filter((name) => name.startsWith("_ga")).sort();
  app.go = (href) => app.page.locator(`header nav a[href="${href}"]`).first().click();
  app.search = async (text) => {
    const before = await app.page.locator("#results").getAttribute("data-seq");
    await app.page.locator("#search-text").fill(text);
    await app.page.locator("#search-btn").click();
    await app.page.waitForFunction((seq) => document.querySelector("#results")?.dataset.seq !== seq, before);
  };
  return app;
}
const hit = (app, name, count = 1) => eventually(() => app.named(name).length, (n) => n >= count, `${count} × ${name}, got ${app.names()}`);

/** No Arabic letter, verse, page, query or address of the app in anything that was sent, however encoded. */
function assertPrivate(app) {
  for (let text of app.requests) {
    for (let i = 0; i < 4; i++) {
      assert.doesNotMatch(text, /[\u0600-\u06ff]/, "Arabic text was sent");
      assert.doesNotMatch(text, /ayah=|1:2|2:255|#page|[?&]q=|[?&]surah=|stream\.test/i, "a reference was sent");
      assert.doesNotMatch(text, /[\u00d8-\u00db][\u0080-\u00bf]/, "Arabic text was sent in another encoding");
      try { text = decodeURIComponent(text); } catch { break; }
    }
  }
}
/** Only events of the catalog, only with its values, only to the staging property. */
function assertCatalog(app) {
  const extra = ["engagement_time_msec", "page_location", "page_title", "page_referrer", "debug_mode"];
  for (const { id, name, page, params } of app.hits) {
    assert.equal(id, ID);
    assert.ok(new URL(page).pathname === "/analytics/frame.html" || page.startsWith(app.base + "/"), page);
    if (process.env.GTAG_JS && !(name in EVENTS)) assert.ok(["session_start", "first_visit", "user_engagement"].includes(name), name);
    else assert.ok(name in EVENTS, name);
    for (const [key, value] of Object.entries(params)) {
      if (extra.includes(key) || !(name in EVENTS)) continue;
      const spec = EVENTS[name][key];
      if (process.env.GTAG_JS && !spec) continue; // reported by the next assertion on the text
      assert.ok(spec, `${name}.${key}`);
      if (spec.kind === "choice") assert.ok(spec.values.includes(value), value);
      if (spec.kind === "label") assert.match(value, new RegExp(`^${spec.prefix}_\\d+$`));
      if (spec.kind === "number") assert.ok(Number(value) <= spec.max, value);
    }
  }
}

describe("website analytics", { concurrency: 6 }, () => {
  test("nothing is loaded, stored or sent before the choice or after a refusal", async (t) => {
    const app = await visit(t, "staging");
    const notice = app.page.getByTestId("analytics-notice");
    await notice.waitFor();
    if (SHOTS) await app.page.screenshot({ path: path.join(SHOTS, "analytics-notice.png") });
    const buttons = await notice.locator("button").evaluateAll((all) => all.map((b) => [b.textContent, Math.round(b.getBoundingClientRect().height), getComputedStyle(b).backgroundColor]));
    assert.deepEqual(buttons.map(([text]) => text), ["أوافق", "لا أوافق"]);
    assert.deepEqual(buttons[0].slice(1), buttons[1].slice(1), "both answers look the same");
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
    await app.context.addCookies([{ name: "_ga", value: "GA1.1.old", url: app.base }]); // of the previous website
    await notice.getByRole("button", { name: "لا أوافق" }).click();
    await notice.waitFor({ state: "detached" });
    assert.deepEqual(await app.cookies(), []);
    await app.page.reload();
    await use();
    assert.equal(await notice.count(), 0, "it is asked once");
    assert.equal(await app.page.evaluate((key) => localStorage.getItem(key), KEY), "denied");
    assert.ok((await app.hook("getRadioState")).queued >= 2, "the station counters do not depend on analytics");
    assert.deepEqual(app.errors, []);
  });

  test("after agreeing, each page is reported once and without its address", async (t) => {
    const app = await visit(t, "staging", { at: "/verses/search/?q=" + encodeURIComponent("كلمة") + "&mode=prefix#page=1&ayah=1:2" });
    await app.page.locator(".ds-result-open").first().waitFor();
    await app.page.getByTestId("analytics-notice").getByRole("button", { name: "أوافق", exact: true }).click();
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
    const place = ({ page, params }) => params.page_location ?? page; // the real tag sends it as the address of the page
    assert.deepEqual(views.map(place), ["/radio/", "/radio/station/", "/radio/", "/verses/mushaf/"].map((route) => app.base + route));
    assert.deepEqual([...new Set(views.map(({ params }) => params.app_mode))], ["browser"]);
    assert.deepEqual([app.named("library_status").length, app.named("library_install").length, app.named("app_ready").length], [1, 0, 0]);
    assert.equal(app.named("radio_open").length, 1, "an anchor is not another opening");
    assert.deepEqual(await app.cookies(), ["_ga", "_ga_STAGING01"]);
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
    assert.ok(listened[0][2] >= 2 && listened[0][2] <= (process.env.GTAG_JS ? 10 : 5), `the pause is not counted: ${listened[0][2]}`);
    assert.ok(listened[1][2] >= 1 && listened[1][2] <= (process.env.GTAG_JS ? 15 : 8), `${listened[1][2]}`);
    assertPrivate(app);
    assertCatalog(app);
  });

  test("search, Mushaf and saved places report how they are used and never what", async (t) => {
    const app = await visit(t, "staging", { choice: "granted" });
    await app.go("/verses/search/");
    await app.page.locator("#search-text").waitFor();
    for (const query of ["كلمة", "كلمة ثانية", "ٱلعلم", "ثانية العلم", "كَلِمَةٌ", "الرحمن الرحيم", "سارة أحمد 01001234567", "sara@example.org"]) await app.search(query);
    await hit(app, "quran_search", 4);
    await hit(app, "quran_search_empty", 4);
    const kept = ({ params }, ...keys) => keys.map((key) => params[key]).join(" ");
    assert.deepEqual(app.named("quran_search").map((h) => kept(h, "results", "quran_term")), ["2_10 unlisted", "1 unlisted", "2_10 knowledge", "1 unlisted"]);
    const empty = app.named("quran_search_empty");
    assert.deepEqual(empty.map((h) => kept(h, "match_mode", "query_length")), ["contains 6_15", "contains 6_15", "contains 16_40", "contains 16_40"]);
    for (const { params } of empty) assert.deepEqual(Object.keys(params).filter((key) => key in EVENTS.quran_search || key in EVENTS.search_result_open), ["match_mode"], "a failed search says no more");
    for (const text of app.requests) assert.doesNotMatch(decodeURIComponent(text), /01001234567|sara|example\.org/);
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
    assert.equal(app.named("quran_search").length, 5);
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
    assert.equal(app.named("mushaf_open").length, 2);
    const reading = app.named("mushaf_reading").at(-1);
    assert.ok(Number(reading.params.reading_seconds) >= 5 && Number(reading.params.reading_seconds) < 30);
    assertPrivate(app);
    assertCatalog(app);
    const stored = await app.page.evaluate(() => JSON.stringify([Object.keys(localStorage), document.cookie]));
    assert.doesNotMatch(stored, /[\u0600-\u06ff]|1:2/);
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
    await settings.locator("details summary").click();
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
    assert.deepEqual(app.names().slice(events), ["library_status"], "once for this start of the page");
    for (const again of ["غير مسموح", "مسموح"]) await app.page.getByTestId("settings-analytics").getByRole("button", { name: again, exact: true }).click();
    await wait(1000);
    assert.deepEqual(app.names().slice(events), ["library_status"], "and not again after another answer");
    await app.go("/radio/");
    await eventually(() => app.names().length, (n) => n > events + 1, "it can be allowed again");
    assertPrivate(app);
  });

  test("an answer to the shorter question of before does not count for this one", async (t) => {
    const app = await visit(t, "staging", { choice: "granted", key: "fathaker-analytics-consent" });
    await app.page.getByTestId("analytics-notice").waitFor();
    await app.go("/verses/search/");
    await wait(3500);
    assert.deepEqual([app.requests, await app.cookies(), await app.frames()], [[], [], 0]);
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

  for (const tag of ["blocked", "broken"]) {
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
    assert.deepEqual(events.map(({ name }) => name).filter((name) => !["app_ready", "library_status", "library_install"].includes(name)), ["page_view", "page_view", "quran_search"]);
    assert.deepEqual(events.at(-1).params, { match_mode: "contains", match_style: "default", search_scope: "text", results: "2_10", quran_term: "unlisted" });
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
