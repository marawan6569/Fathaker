#!/usr/bin/env node
/**
 * Phase 6E.1: the durable radio queue and its delivery, in real Chromium with real IndexedDB, Web Locks
 * and several tabs. The browser loads the shipped modules themselves, with only their types removed.
 *
 * The server here is a small model of `backend/radio/live_api.py` that can fail in chosen ways. The
 * real Django server is used in v2-radio-e2e.mjs.
 * Run with `npm run test:radio` after `npx --no-install playwright install chromium`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";

const LIB = path.resolve(import.meta.dirname, "../src/lib");
const NOBLE = new URL(import.meta.resolve("@noble/ed25519"));
const DB = "radio-test";
const PAGE = `<!doctype html><title>t</title><script type="importmap">{"imports":{"@noble/ed25519":"/lib/noble.js"}}</script>`;
const DAY = 86_400_000;
let browser;
before(async () => (browser = await chromium.launch({ headless: true })));
after(() => browser?.close());

const revisionOf = (value) => value.toString(16).padStart(32, "0");

/** Counts like the real API. `api.fault` may answer, or return a function that runs after counting. */
class Api {
  views = new Map([[1, 100], [2, 200]]);
  likes = new Map([[1, 10], [2, 20]]);
  posts = [];
  gets = [];
  active = 0;
  mostActive = 0;
  version = 1;
  fault = null;

  catalog() {
    return {
      schema: 1, revision: revisionOf(this.version), tags: [],
      stations: [...this.views.keys()].map((id) => ({
        id, name: `s${id}`, slug: `s-${id}`, description: "", streamUrl: "https://a.test/s", image: null, thumbUrl: null, artworkUrl: null,
        rank: id, viewsCount: this.views.get(id), likesCount: this.likes.get(id), tagIds: [],
      })),
    };
  }
  ingest({ views, likes }) {
    const rejected = [];
    const add = (type, counts, id, n) => {
      if (!counts.has(id)) return void rejected.push({ type, stationId: id, code: "unknown_station" });
      counts.set(id, counts.get(id) + n);
      this.version += 1;
    };
    for (const [id, n] of Object.entries(views)) add("view", this.views, Number(id), n);
    for (const id of likes) add("like", this.likes, id, 1);
    const ids = [...new Set([...Object.keys(views).map(Number), ...likes])].filter((id) => this.views.has(id));
    return { schema: 1, stations: ids.map((id) => ({ id, viewsCount: this.views.get(id), likesCount: this.likes.get(id) })), rejected };
  }
  async handle(req, res) {
    const send = (status, body, headers = {}) =>
      res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(typeof body === "string" ? body : JSON.stringify(body));
    let body = "";
    for await (const chunk of req) body += chunk;
    const post = req.method === "POST" ? JSON.parse(body) : null;
    this.active += 1;
    this.mostActive = Math.max(this.mostActive, this.active);
    try {
      (post ? this.posts : this.gets).push(post ?? req.headers["if-none-match"] ?? null);
      const later = await this.fault?.({ req, res, send, post });
      if (res.writableEnded || res.destroyed) return;
      if (post) {
        const answer = this.ingest(post);
        if (typeof later === "function") return void (await later(answer));
        return void send(200, answer);
      }
      if (req.headers["if-none-match"] === `W/"${revisionOf(this.version)}"`) return void res.writeHead(304).end();
      send(200, this.catalog());
    } finally {
      this.active -= 1;
    }
  }
}

/** One browser profile with its own server. `tab()` opens a page that has loaded the modules. */
async function profile(t) {
  const api = new Api();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost").pathname;
    if (url.startsWith("/radio/api/")) return void api.handle(req, res).catch(() => res.destroy());
    if (!url.startsWith("/lib/")) return void res.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
    const file = url === "/lib/noble.js" ? NOBLE : path.join(LIB, path.normalize(url.slice(5)));
    const source = fs.readFileSync(file, "utf8");
    res.writeHead(200, { "Content-Type": "text/javascript" }).end(url.endsWith(".ts") ? stripTypeScriptTypes(source) : source);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const context = await browser.newContext();
  t.after(async () => {
    await context.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const tab = async (options = {}) => {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(async ({ DB, options }) => {
      window.q = await import("/lib/v2/radioQueue.ts");
      window.live = await import("/lib/v2/radioLive.ts");
      const { RadioSync } = await import("/lib/v2/radioSync.ts");
      const { getPersonal, setPersonal, setMeta } = await import("/lib/v2/db.ts");
      Object.assign(window, { DB, getPersonal, setPersonal, setMeta, clock: 0, changes: 0 });
      const signed = { stations: [1, 2].map((id) => ({ id, name: "", slug: "", image: null, rank: id, viewsCount: 100 * id, likesCount: 10 * id })), stationCategories: [] };
      const media = { revision: null, audio: {}, stations: {} };
      // What a page would show for each station.
      window.shown = async () => Object.fromEntries(live.mergeRadio(signed, media, await q.loadRadioState(DB)).radio.stations.map((s) => [s.id, [s.viewsCount, s.likesCount]]));
      window.like = (id, { slugs, ...extra } = {}) => q.toggleFavorite(DB, id, { recordLike: true, idOf: (slug) => slugs?.[slug], ...extra });
      window.favorites = (v1, slugs) => q.loadFavorites(DB, v1, (slug) => slugs[slug]);
      window.newSync = () => new RadioSync({ api: "/radio/api/", dbName: DB, onChange: () => window.changes++, now: () => Date.now() + window.clock, random: () => 0, ...options });
      window.sync = newSync();
    }, { DB, options });
    return page;
  };
  return { api, context, tab };
}

const queued = (page) => page.evaluate(() => q.loadRadioState(DB).then((s) => s.queued));
const views = (page, id, n) => page.evaluate(async ([id, n]) => { for (let i = 0; i < n; i++) await q.queueView(DB, id); }, [id, n]);
const run = (page, reason = "start") => page.evaluate((r) => sync.request(r), reason);
async function delivered(page) {
  for (const end = Date.now() + 15_000; (await queued(page)) > 0; ) {
    assert.ok(Date.now() < end, "the queue was not delivered");
    await page.waitForTimeout(50);
  }
}
const shown = (page) => page.evaluate(() => shown());
const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

for (const useWebLocks of [true, false]) {
  describe(`${useWebLocks ? "with" : "without"} Web Locks`, { concurrency: 4 }, () => {
    test("pending views and likes survive a closed tab and are sent as one request of increments", async (t) => {
      const { api, tab } = await profile(t);
      let page = await tab({ useWebLocks });
      await views(page, 1, 5);
      await views(page, 2, 3);
      await page.evaluate(() => like(1));
      assert.deepEqual(await shown(page), { 1: [105, 11], 2: [203, 20] });
      await page.close();

      page = await tab({ useWebLocks });
      assert.equal(await queued(page), 9);
      await run(page);
      assert.deepEqual(api.posts, [{ views: { 1: 5, 2: 3 }, likes: [1] }]);
      assert.deepEqual([api.views.get(1), api.views.get(2), api.likes.get(1), await queued(page)], [105, 203, 11, 0]);
      assert.deepEqual(await shown(page), { 1: [105, 11], 2: [203, 20] });
      await run(page, "online");
      assert.equal(api.posts.length, 1, "nothing is sent again after it was confirmed");
    });

    test("what happens during a delivery stays pending when it succeeds", async (t) => {
      const { api, tab } = await profile(t);
      const page = await tab({ useWebLocks });
      await views(page, 1, 5);
      await page.evaluate(() => like(1));
      let arrived, answer;
      const underway = new Promise((resolve) => (arrived = resolve));
      api.fault = ({ post }) => post && (arrived(), new Promise((resolve) => (answer = resolve)));
      await page.evaluate(() => void (window.done = sync.request("start").then(() => sync.stop())));
      await underway;
      const other = await tab({ useWebLocks });
      await views(page, 1, 1);
      await views(other, 1, 1); // another tab writes the same record
      await views(other, 2, 1);
      await other.evaluate(() => like(2));
      api.fault = ({ post, send }) => post && void send(503, { schema: 1, error: "temporarily_unavailable" });
      answer();
      await page.evaluate(() => done);
      const pending = await page.evaluate(() => q.loadRadioState(DB).then((s) => s.pending));
      assert.deepEqual([api.posts[0], pending], [{ views: { 1: 5 }, likes: [1] }, { views: { 1: 2, 2: 1 }, likes: [2] }]);
      assert.deepEqual(await shown(page), { 1: [107, 11], 2: [201, 21] });
      api.fault = null;
      await other.evaluate(() => (window.clock = 60_000));
      await run(other, "online");
      assert.deepEqual([api.views.get(1), api.views.get(2), api.likes.get(1), api.likes.get(2), await queued(page)], [107, 201, 11, 21, 0]);
    });

    test("many tabs send every increment once, one request at a time", async (t) => {
      const { api, tab } = await profile(t);
      const pages = await Promise.all(Array.from({ length: 5 }, () => tab({ useWebLocks })));
      api.fault = () => new Promise((resolve) => setTimeout(resolve, 30));
      await Promise.all(pages.map(async (page, i) => {
        await views(page, 1 + (i % 2), 23);
        await Promise.all([run(page), page.evaluate(() => like(1))]);
        await run(page, "online");
      }));
      await run(pages[0], "online");
      assert.deepEqual([api.mostActive, sum(Object.fromEntries(api.posts.map((p, i) => [i, sum(p.views)])))], [1, 115]);
      // Five tabs toggled the same favorite: on, off, on, off, on. That is one like.
      assert.deepEqual([api.views.get(1), api.views.get(2), api.likes.get(1), await queued(pages[0])], [169, 246, 11, 0]);
      for (const page of pages) assert.deepEqual(await shown(page), { 1: [169, 11], 2: [246, 20] });
    });
  });
}

describe("favorites and likes", { concurrency: 4 }, () => {
  test("favorites change locally, and one like is sent per station", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    const lists = await page.evaluate(async () => [await like(1), await like(1), await like(1), await like(2), await like(1), await like(1)]);
    assert.deepEqual(lists, [[1], [], [1], [1, 2], [2], [2, 1]]);
    assert.equal(await queued(page), 2);
    await run(page);
    await page.evaluate(async () => { for (let i = 0; i < 6; i++) await like(1); });
    await run(page, "online");
    assert.deepEqual([api.likes.get(1), api.likes.get(2), api.posts], [11, 21, [{ views: {}, likes: [1, 2] }]]);
    assert.deepEqual(await page.evaluate(() => getPersonal("favoriteStations", DB)), [2, 1]);
  });

  test("existing favorites are not reported, now or later, and new ones are", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await page.evaluate(() => setPersonal("favoriteStations", [1], DB));
    // 1 was a V2 favorite before the update. 2 is in the V1 list and was removed in V2 since.
    const slugs = { one: 1, two: 2, three: 3 };
    assert.deepEqual(await page.evaluate((slugs) => favorites(["two"], slugs), slugs), [1], "a removed favorite does not come back");
    const lists = await page.evaluate(async () => [await like(1), await like(1), await like(2)]);
    assert.deepEqual([lists, await queued(page)], [[[], [1], [1, 2]], 0]);
    await page.evaluate(() => like(3));
    assert.equal(await queued(page), 1, "a station that is new to the user is a like");
    await run(page, "online");
    assert.deepEqual([api.posts, api.likes.get(1), api.likes.get(2)], [[{ views: {}, likes: [3] }], 10, 20]);
  });

  test("a V1 favorite that is unknown at first returns once, unless it was removed (audit F6)", async (t) => {
    const { tab } = await profile(t);
    const page = await tab();
    const step = (v1, slugs) => page.evaluate(([v1, slugs]) => favorites(v1, slugs), [v1, slugs]);
    const v1 = ["one", "hidden", "gone"];
    assert.deepEqual(await step(v1, { one: 1 }), [1]);
    assert.deepEqual(await step(v1, { one: 1 }), [1]);
    assert.deepEqual(await step(v1, { one: 1, hidden: 2 }), [1, 2], "back with its station");
    assert.deepEqual(await page.evaluate(() => like(2)), [1]);
    assert.deepEqual(await step(v1, { one: 1, hidden: 2 }), [1], "removed by the user, so it stays removed");
    assert.deepEqual(await page.evaluate(() => like(2)), [1, 2]);
    assert.equal(await queued(page), 0, "V1 has reported these likes");
    // Added by hand before its old address is known again.
    await page.evaluate(() => like(3));
    assert.deepEqual(await step(v1, { gone: 3 }), [1, 2, 3]);
    assert.equal(await page.evaluate(() => getPersonal("radioV1Favorites", DB)), undefined);
  });

  test("a click before the first load keeps the V1 favorites and does what it showed", async (t) => {
    const { tab } = await profile(t);
    const page = await tab();
    const lists = await page.evaluate(async () => {
      const v1 = { v1Slugs: ["one", "two"], slugs: { one: 1, two: 2 } };
      return [await like(1, v1), await like(1, v1)];
    });
    assert.deepEqual([lists, await queued(page)], [[[2, 1], [2]], 0]);
  });

  test("without live radio nothing is queued, and the favorite counts as an existing one later", async (t) => {
    const { tab } = await profile(t);
    const page = await tab();
    await page.evaluate(async () => { await like(1, { recordLike: false }); await like(1); await like(1); await like(2); });
    assert.deepEqual(await page.evaluate(() => q.loadRadioState(DB).then((s) => s.pending)), { views: {}, likes: [2] });
  });
});

describe("stored data", { concurrency: 4 }, () => {
  test("the event records of earlier builds become increments, without the damaged ones (audit F3)", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await page.evaluate(async () => {
      const put = (n, event) => setPersonal(`radioEvent:${String(n).padStart(15, "0")}:${event?.eventId}`, event, DB);
      await put(1, { eventId: "bad", type: "view", stationId: 1, queuedAt: 1 }); // blocked everything behind it before
      for (let n = 2; n < 53; n++) await put(n, { eventId: crypto.randomUUID(), type: "view", stationId: 1, queuedAt: n, attemptedAt: 5 });
      await put(60, { eventId: crypto.randomUUID(), type: "view", stationId: 2, queuedAt: 60 });
      await put(61, { eventId: crypto.randomUUID(), type: "like", stationId: 2, installationId: crypto.randomUUID(), queuedAt: 61 });
      for (const [i, junk] of [null, 5, {}, { type: "view" }, { type: "view", stationId: "1" }, { type: "play", stationId: 1 }].entries()) await put(70 + i, junk);
      await setPersonal("radioInstallationId", crypto.randomUUID(), DB);
      await setPersonal("radioPending", { views: { 1: 3 }, likes: [] }, DB);
    });
    await run(page);
    assert.deepEqual(api.posts, [{ views: { 1: 55, 2: 1 }, likes: [2] }]);
    const left = await page.evaluate(async () => (await import("/lib/v2/db.ts")).getAllPersonal(DB));
    assert.deepEqual(left, { radioPending: { views: {}, likes: [] } }, "no record and no identity is left");
  });

  test("a damaged entry never blocks the valid ones", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await page.evaluate(() => setPersonal("radioPending", { views: { 1: 2, x: 4, 2: -1, "-5": 3 }, likes: ["1", 2, null] }, DB));
    await run(page);
    assert.deepEqual([api.posts, await queued(page)], [[{ views: { 1: 2 }, likes: [2] }], 0]);
    await page.evaluate(() => setPersonal("radioPending", "nonsense", DB));
    await views(page, 1, 1);
    await run(page, "online");
    assert.deepEqual([api.views.get(1), await queued(page)], [103, 0]);
  });

  test("more than one request can hold is sent in several, and nothing is stored per event", async (t) => {
    const { api, tab } = await profile(t);
    for (let id = 1; id <= 60; id++) { api.views.set(id, 0); api.likes.set(id, 0); }
    const page = await tab();
    await page.evaluate(() => setPersonal("radioPending", { views: { 1: 250, ...Object.fromEntries(Array.from({ length: 58 }, (_, i) => [i + 2, 1])) }, likes: [60] }, DB));
    await views(page, 1, 1);
    assert.equal(await page.evaluate(async () => Object.keys(await (await import("/lib/v2/db.ts")).getAllPersonal(DB)).length), 1);
    await run(page);
    assert.deepEqual([api.views.get(1), api.views.get(59), api.likes.get(60), await queued(page), api.posts.length], [251, 1, 1, 0, 3]);
  });
});

/** What `pending` holds after `n` views: all but the last three are put there, those are written as usual. */
async function backlog(page, id, n) {
  await page.evaluate(([id, n]) => setPersonal("radioPending", { views: { [id]: n }, likes: [] }, DB), [id, n - 3]);
  await views(page, id, 3);
}
const pendingOf = (page) => page.evaluate(() => q.loadRadioState(DB).then((s) => s.pending));
/** Confirms `n` deliveries, then asks for a pause. */
const pauseAfter = (n) => ({ post, send }) => void (post && --n < 0 && send(503, { schema: 1, error: "temporarily_unavailable" }, { "Retry-After": "2" }));
const later = (page) => page.evaluate(() => (window.clock += 60_000));

// Finding R1-01: a stored number was cut to 10,000 each time it was read, and the write still succeeded.
describe("large backlogs", { concurrency: 4 }, () => {
  for (const n of [9_999, 10_000, 10_001, 10_002, 25_000]) {
    test(`${n} pending views are all delivered, at most 100 per request`, async (t) => {
      const { api, tab } = await profile(t);
      const page = await tab();
      await backlog(page, 1, n);
      assert.deepEqual([await queued(page), (await shown(page))[1]], [n, [100 + n, 10]]);
      await run(page);
      assert.deepEqual([api.views.get(1), await queued(page), api.posts.length], [100 + n, 0, Math.ceil(n / 100)]);
      assert.ok(api.posts.every((p) => p.views[1] <= 100));
      assert.deepEqual(await shown(page), { 1: [100 + n, 10], 2: [200, 20] });
    });
  }

  test("10,002 separate offline writes are 10,002 views", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 10_002);
    await run(page);
    assert.deepEqual([api.views.get(1) - 100, await queued(page)], [10_002, 0]);
  });

  test("stations take turns, so large numbers hold up neither other stations nor likes", async (t) => {
    const { api, tab } = await profile(t);
    for (let id = 1; id <= 62; id++) { api.views.set(id, 0); api.likes.set(id, 0); }
    const page = await tab();
    const large = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 1, 10_001 + i]));
    await page.evaluate((large) => setPersonal("radioPending", { views: { ...large, 61: 1 }, likes: [62] }, DB), large);
    await run(page);
    const firstTwo = new Set(api.posts.slice(0, 2).flatMap((p) => Object.keys(p.views).map(Number)));
    assert.deepEqual([firstTwo.size, api.posts[0].likes], [61, [62]], "every station is in the first two requests");
    for (let id = 1; id <= 60; id++) assert.equal(api.views.get(id), 10_000 + id);
    assert.deepEqual([api.views.get(61), api.likes.get(62), await queued(page)], [1, 1, 0]);
    assert.ok(api.posts.every((p) => Object.keys(p.views).length + p.likes.length <= 50));
  });

  test("after a restart the rest is sent, and the next station has its turn", async (t) => {
    const { api, tab } = await profile(t);
    for (let id = 1; id <= 60; id++) { api.views.set(id, 0); api.likes.set(id, 0); }
    let page = await tab();
    await page.evaluate(() => setPersonal("radioPending", { views: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 1, 10_050])), likes: [] }, DB));
    api.fault = pauseAfter(1);
    await run(page);
    assert.equal(await queued(page), 60 * 10_050 - 50 * 100, "only the confirmed part is gone");
    await page.close();
    api.fault = null;
    page = await tab();
    await later(page);
    const before = api.posts.length;
    await run(page);
    assert.ok([51, 60].every((id) => api.posts[before].views[id] === 100), "not the first fifty again");
    assert.deepEqual([...new Set(api.views.values())], [10_050]);
    assert.equal(await queued(page), 0);
    assert.equal(await page.evaluate(async () => {
      await setMeta("radioLastSent", "damaged", DB);
      return (await q.loadRadioState(DB)).lastSent;
    }), 0);
  });

  test("when a later part fails, exactly the confirmed parts are gone", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await backlog(page, 1, 10_002);
    const failures = [
      ({ res }) => res.destroy(), // the connection breaks before anything was counted
      ({ send }) => send(503, { schema: 1, error: "temporarily_unavailable" }, { "Retry-After": "2" }),
      ({ send }) => send(429, { schema: 1, error: "rate_limited" }, { "Retry-After": "30" }),
      ({ send }) => send(502, "<h1>Bad gateway</h1>"),
    ];
    let left = 10_002;
    for (const fail of failures) {
      let sent = 0; // Chromium itself repeats a request once if a reused connection breaks, so this is not compared
      api.fault = (request) => request.post && ++sent > 3 && void fail(request);
      await run(page, "online");
      left -= 300;
      assert.deepEqual([await queued(page), api.views.get(1)], [left, 100 + 10_002 - left]);
      await later(page);
    }
    api.fault = null;
    await run(page, "online");
    assert.deepEqual([api.views.get(1), await queued(page)], [10_102, 0]);
  });

  test("a number that cannot grow refuses the next view and keeps what it has", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    const max = Number.MAX_SAFE_INTEGER;
    const attempt = (id) => page.evaluate((id) => q.queueView(DB, id).then(() => "stored", (err) => err.name), id);
    await page.evaluate((n) => setPersonal("radioPending", { views: { 1: n }, likes: [] }, DB), max - 1);
    assert.deepEqual([await attempt(1), await attempt(1), await attempt(1), await attempt(2)], ["stored", "RangeError", "RangeError", "stored"]);
    assert.deepEqual(await pendingOf(page), { views: { 1: max, 2: 1 }, likes: [] });
    // An old event record without room stays, and does not stop the delivery that makes room.
    await page.evaluate(() => setPersonal("radioEvent:1", { type: "view", stationId: 1 }, DB));
    await page.evaluate(() => setPersonal("radioEvent:2", { type: "view", stationId: 2 }, DB));
    api.fault = pauseAfter(1);
    await run(page);
    assert.deepEqual([api.posts[0], await pendingOf(page)], [{ views: { 1: 100, 2: 2 }, likes: [] }, { views: { 1: max - 100 }, likes: [] }]);
    await page.evaluate(() => q.migrateEventRecords(DB));
    assert.deepEqual([await pendingOf(page), await page.evaluate(() => getPersonal("radioEvent:1", DB))], [{ views: { 1: max - 99 }, likes: [] }, undefined]);
    assert.equal(await attempt(1), "stored");
  });

  for (const useWebLocks of [true, false]) {
    test(`several tabs ${useWebLocks ? "with" : "without"} Web Locks deliver one backlog once, with views added meanwhile`, async (t) => {
      const { api, tab } = await profile(t);
      const pages = await Promise.all([1, 2, 3].map(() => tab({ useWebLocks })));
      await backlog(pages[0], 1, 10_002);
      let reached;
      const underway = new Promise((resolve) => (reached = resolve));
      api.fault = () => void (api.posts.length === 5 && reached());
      const runs = pages.map((page) => run(page));
      await underway;
      await Promise.all(pages.map((page) => views(page, 1, 20)));
      const during = api.posts.length;
      await Promise.all(runs);
      await run(pages[1], "online");
      assert.ok(during < 100, "the views were added during the delivery");
      assert.deepEqual([api.views.get(1), await queued(pages[2]), api.mostActive], [10_162, 0, 1]);
    });
  }
});

describe("failures", { concurrency: 4 }, () => {
  test("an entry that can never be counted leaves the queue without holding up the others", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 999, 1);
    await views(page, 1, 2);
    await run(page);
    assert.deepEqual([api.views.get(1), await queued(page), api.posts.length], [102, 0, 1]);
  });

  test("a refused request is split until the bad entry is found", async (t) => {
    const { api, tab } = await profile(t);
    for (let id = 1; id <= 40; id++) { api.views.set(id, 0); api.likes.set(id, 0); }
    const page = await tab();
    await page.evaluate(() => setPersonal("radioPending", { views: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1, 1])), likes: [1] }, DB));
    api.fault = ({ post, send }) => post?.views[17] && void send(400, { schema: 1, error: "invalid_batch" });
    await run(page);
    assert.deepEqual([sum(Object.fromEntries(api.views)), api.views.get(17), api.likes.get(1), await queued(page)], [39, 0, 1, 0]);
    assert.ok(api.posts.length < 12, `${api.posts.length} requests`);
  });

  test("a lost answer keeps the increments, and the retry counts them again", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 5);
    api.fault = ({ res, post }) => post && (() => res.destroy()); // counted, then the connection breaks
    await run(page);
    assert.deepEqual([api.views.get(1), await queued(page)], [105, 5]);
    // A later refusal (audit F2) changes nothing about that. The page shows what the server will have.
    api.fault = ({ post, send }) => post && void send(429, { schema: 1, error: "rate_limited" }, { "Retry-After": "60" });
    await run(page, "online");
    assert.deepEqual(await shown(page), { 1: [110, 10], 2: [200, 20] });
    api.fault = null;
    await page.evaluate(() => (window.clock = 75_000));
    await run(page, "online");
    assert.deepEqual([api.views.get(1), await queued(page), await shown(page)], [110, 0, { 1: [110, 10], 2: [200, 20] }], "accepted: approximate counters");
  });

  test("answers that do not come from the API never cost a view", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 3);
    const answers = [
      [400, "<h1>Bad Request (400)</h1>"], [404, "Not found"], [403, "{}"], [413, "too large"], [500, "error"], [502, ""],
      [200, "<!doctype html>"], [200, "{}"], [200, { schema: 1, stations: [] }], [200, { schema: 2, stations: [], rejected: [] }],
      [503, { schema: 1, error: "temporarily_unavailable" }],
    ];
    for (const [status, body] of answers) {
      api.fault = ({ post, send }) => post && void send(status, body);
      await run(page, "online");
      assert.equal(await queued(page), 3, `${status} ${JSON.stringify(body)}`);
    }
    assert.equal(api.posts.length, answers.length);
    api.fault = null;
    await run(page, "online");
    assert.deepEqual([api.views.get(1), await queued(page)], [103, 0]);
  });

  test("Retry-After is respected, also by a new tab and a returning connection", async (t) => {
    const { api, tab } = await profile(t);
    let page = await tab();
    await views(page, 1, 1);
    api.fault = ({ post, send }) => post && void send(429, { schema: 1, error: "rate_limited" }, { "Retry-After": "120" });
    await run(page);
    api.fault = null;
    await page.close();
    page = await tab();
    for (const reason of ["start", "online", "visible", "event", "timer"]) await run(page, reason);
    await page.evaluate(() => (window.clock = 119_000));
    await run(page, "online");
    assert.equal(api.posts.length, 1);
    await page.evaluate(() => (window.clock = 131_000));
    await run(page, "timer");
    assert.deepEqual([api.posts.length, api.views.get(1), await queued(page)], [2, 101, 0]);
  });

  test("after a network failure delays grow, and a returning connection ends them", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 1);
    api.fault = ({ res }) => res.destroy();
    const pauses = [];
    for (let i = 0; i < 4; i++) {
      await page.evaluate(() => sync.request("timer"));
      const retry = await page.evaluate(async () => { const r = await q.getRetry(DB, "events"); return { ...r, wait: r.until - Date.now() - clock }; });
      pauses.push(Math.round(retry.wait / 1000));
      const before = api.posts.length;
      await run(page, "event");
      assert.equal(api.posts.length, before, "paused");
      await page.evaluate((ms) => (window.clock += ms), retry.wait + 5);
    }
    assert.deepEqual(pauses, [1, 2, 4, 8]);
    assert.equal(api.gets.length, 0, "no second request to a server that cannot be reached");
    await page.evaluate(() => sync.request("timer"));
    api.fault = null;
    await run(page, "online");
    assert.deepEqual([api.views.get(1), await page.evaluate(() => q.getRetry(DB, "events"))], [101, null]);
  });

  test("a server that never answers is given up on, and the page timer tries again", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab({ timeoutMs: 300 });
    await views(page, 1, 1);
    api.fault = () => new Promise(() => {});
    await run(page);
    assert.equal(await queued(page), 1);
    api.fault = null;
    await delivered(page);
    assert.equal(api.views.get(1), 101);
  });

  test("views recorded during a delivery are sent by the same tab", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    api.fault = () => new Promise((resolve) => setTimeout(resolve, 200));
    await views(page, 1, 1);
    await page.evaluate(async () => {
      const first = sync.request("start");
      await new Promise((resolve) => setTimeout(resolve, 100));
      await q.queueView(DB, 1);
      sync.soon();
      await first;
    });
    await delivered(page);
    assert.equal(api.views.get(1), 102);
  });

  test("a lease left by a closed tab expires, and a live one is waited for", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab({ useWebLocks: false });
    await views(page, 1, 1);
    await page.evaluate(async () => {
      const { acquireInstallerLock } = await import("/lib/v2/db.ts");
      await acquireInstallerLock("closed-tab", { dbName: DB, ttlMs: 1200, key: "radioSyncLease" });
      window.done = sync.request("start");
    });
    await page.waitForTimeout(600);
    assert.equal(api.posts.length, 0);
    await page.evaluate(() => done);
    assert.equal(api.views.get(1), 101);
  });
});

test("a tab that lost its lease during a request does not subtract what another tab already did", async (t) => {
  const { tab } = await profile(t);
  const page = await tab();
  await views(page, 1, 2); // recorded after the other tab had sent and settled the same five views
  const settled = (owner) => page.evaluate(async (owner) => {
    await q.settleBatch(DB, { views: { 1: 5 }, likes: [] }, { schema: 1, stations: [], rejected: [] }, owner);
    return (await q.loadRadioState(DB)).pending.views;
  }, owner);
  assert.deepEqual(await settled("frozen-tab"), { 1: 2 }, "the lease is gone");
  await page.evaluate(() => setMeta("radioSyncLease", { ownerId: "other-tab" }, DB));
  assert.deepEqual(await settled("frozen-tab"), { 1: 2 }, "the lease has another owner");
  assert.deepEqual(await settled("other-tab"), {});
});

describe("the live catalog", { concurrency: 4 }, () => {
  test("disabling every station empties the list, and one that returns is shown again (audit F5)", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await run(page);
    const saved = new Map(api.views);
    api.views.clear();
    api.version += 1;
    await run(page, "lookup");
    assert.deepEqual(await shown(page), {});
    api.views.set(2, saved.get(2));
    api.version += 1;
    await run(page, "lookup");
    assert.deepEqual(await shown(page), { 2: [200, 20] });
  });

  test("refreshes are conditional and an unchanged catalog is kept", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await run(page);
    await run(page, "online");
    assert.equal(api.gets.length, 1, "still fresh");
    await page.evaluate(() => (window.clock = 11 * 60_000));
    await run(page, "visible");
    assert.deepEqual(api.gets, [null, `W/"${revisionOf(1)}"`]);
    api.views.set(3, 7);
    api.likes.set(3, 0);
    api.version += 1;
    await run(page, "lookup");
    assert.deepEqual(await shown(page), { 1: [100, 10], 2: [200, 20], 3: [7, 0] });
    api.views.delete(1);
    api.version += 1;
    await run(page, "lookup");
    assert.deepEqual(await shown(page), { 2: [200, 20], 3: [7, 0] });
  });

  test("an unusable answer never replaces the last good catalog", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    api.views.set(1, 555);
    await run(page);
    const good = { 1: [555, 10], 2: [200, 20] };
    const broken = (change) => { const data = api.catalog(); change(data); return data; };
    for (const [status, body] of [
      [200, "<!doctype html>"], [200, ""], [200, broken((c) => delete c.stations)], [200, broken((c) => (c.schema = 2))],
      [200, broken((c) => (c.stations[1].viewsCount = -1))], [200, broken((c) => (c.stations[0].streamUrl = "http://a.test"))],
      [200, " ".repeat(4 * 1024 * 1024 + 1)], [500, "x"], [404, "x"], [304, ""],
    ]) {
      api.version += 1;
      api.fault = ({ send, res }) => void (status === 304 ? res.writeHead(304).end() : send(status, body));
      await run(page, "lookup");
      assert.deepEqual(await shown(page), good, `${status} ${JSON.stringify(body).slice(0, 80)}`);
    }
    await page.close();
    const reopened = await tab();
    assert.deepEqual(await shown(reopened), good);
    api.fault = null;
    api.views.set(1, 556);
    await run(reopened, "lookup");
    assert.deepEqual(await shown(reopened), { ...good, 1: [556, 10] });
  });
});
