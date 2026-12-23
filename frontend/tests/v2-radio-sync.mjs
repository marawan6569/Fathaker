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
  receipts = new Set();
  liked = new Set();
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
  ingest(events) {
    const results = events.map((e) => {
      if (!this.views.has(e.stationId)) return { eventId: e.eventId, status: "rejected", code: "unknown_station" };
      const [seen, key, count] = e.type === "view" ? [this.receipts, e.eventId, this.views] : [this.liked, `${e.installationId}/${e.stationId}`, this.likes];
      if (seen.has(key)) return { eventId: e.eventId, status: "duplicate" };
      seen.add(key);
      count.set(e.stationId, count.get(e.stationId) + 1);
      this.version += 1;
      return { eventId: e.eventId, status: "accepted" };
    });
    const ids = [...new Set(events.map((e) => e.stationId))].filter((id) => this.views.has(id));
    return { schema: 1, results, stations: ids.map((id) => ({ id, viewsCount: this.views.get(id), likesCount: this.likes.get(id) })) };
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
        const answer = this.ingest(post.events);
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
      const { getPersonal, setPersonal } = await import("/lib/v2/db.ts");
      Object.assign(window, { DB, getPersonal, setPersonal, clock: 0, changes: 0 });
      const signed = { stations: [1, 2].map((id) => ({ id, name: "", slug: "", image: null, rank: id, viewsCount: 100 * id, likesCount: 10 * id })), stationCategories: [] };
      const media = { revision: null, audio: {}, stations: {} };
      // What a page would show for each station.
      window.shown = async () => Object.fromEntries(live.mergeRadio(signed, media, await q.loadRadioState(DB)).radio.stations.map((s) => [s.id, [s.viewsCount, s.likesCount]]));
      window.like = (id, extra) => q.toggleFavorite(DB, id, { recordLike: true, ...extra });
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
const ids = (posts) => posts.flatMap((p) => p.events.map((e) => e.eventId));

for (const useWebLocks of [true, false]) {
  describe(`${useWebLocks ? "with" : "without"} Web Locks`, { concurrency: 4 }, () => {
    test("pending views survive a closed tab, are all counted, and a lost answer changes nothing", async (t) => {
      const { api, tab } = await profile(t);
      let page = await tab({ useWebLocks });
      await views(page, 1, 5);
      await page.evaluate(() => like(1));
      assert.deepEqual(await shown(page), { 1: [105, 11], 2: [200, 20] });
      await page.close();

      page = await tab({ useWebLocks });
      assert.equal(await queued(page), 6);
      // The server commits, then the connection breaks.
      api.fault = ({ res, post }) => post && (() => res.destroy());
      await run(page);
      assert.deepEqual([api.views.get(1), api.likes.get(1), await queued(page)], [105, 11, 6]);
      assert.deepEqual(await shown(page), { 1: [105, 11], 2: [200, 20] });
      await page.close();

      page = await tab({ useWebLocks });
      api.fault = null;
      await run(page, "online");
      assert.deepEqual([api.views.get(1), api.likes.get(1), await queued(page)], [105, 11, 0]);
      assert.deepEqual(await shown(page), { 1: [105, 11], 2: [200, 20] });
      assert.deepEqual(ids([api.posts.at(-1)]), ids([api.posts[0]]), "the same IDs, in the same order");
      assert.equal(new Set(ids([api.posts[0]])).size, 6);
      await run(page);
      assert.equal(ids(api.posts).length, 12, "nothing is sent again after it was confirmed");
    });

    test("many tabs deliver each event once, one request at a time", async (t) => {
      const { api, tab } = await profile(t);
      const pages = await Promise.all(Array.from({ length: 5 }, () => tab({ useWebLocks })));
      api.fault = () => new Promise((resolve) => setTimeout(resolve, 30));
      await Promise.all(pages.map(async (page, i) => {
        await views(page, 1 + (i % 2), 23);
        await Promise.all([run(page), page.evaluate(() => like(1))]);
        await run(page, "online");
      }));
      await run(pages[0], "online");
      const sent = ids(api.posts);
      assert.equal(new Set(sent).size, sent.length, "no event was sent twice");
      assert.equal(api.mostActive, 1);
      // Five tabs toggled the same favorite: on, off, on, off, on. That is one like.
      assert.deepEqual([api.views.get(1), api.views.get(2), api.likes.get(1), await queued(pages[0])], [169, 246, 11, 0]);
      for (const page of pages) assert.deepEqual(await shown(page), { 1: [169, 11], 2: [246, 20] });
    });
  });
}

describe("the queue", { concurrency: 4 }, () => {
  test("favorites change locally, and one like is sent per station", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    const lists = await page.evaluate(async () => [await like(1), await like(1), await like(1), await like(2), await like(1), await like(1)]);
    assert.deepEqual(lists, [[1], [], [1], [1, 2], [2], [2, 1]]);
    assert.equal(await queued(page), 2);
    await run(page);
    await page.evaluate(async () => { await like(1); await like(1); });
    await run(page, "online");
    assert.deepEqual([api.likes.get(1), api.likes.get(2), api.posts.length], [11, 21, 1]);
    const sent = api.posts[0].events;
    assert.equal(new Set(sent.map((e) => e.installationId)).size, 1);
    assert.deepEqual(await page.evaluate(() => getPersonal("favoriteStations", DB)), [2, 1]);
  });

  test("existing favorites are not reported, now or when they are added again", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await page.evaluate(() => setPersonal("favoriteStations", [1], DB));
    await run(page);
    assert.equal(await queued(page), 0, "an update alone reports nothing");
    // 1 was a favorite before the update. 2 was liked in V1, and removed since.
    const lists = await page.evaluate(async () => [await like(1), await like(1), await like(2, { likedInV1: true })]);
    assert.deepEqual([lists, await queued(page)], [[[], [1], [1, 2]], 0]);
    await run(page, "online");
    assert.deepEqual([api.posts.length, api.likes.get(1), api.likes.get(2)], [0, 10, 20]);
  });

  test("without live radio a favorite records no like, and later counts as an existing one", async (t) => {
    const { tab } = await profile(t);
    const page = await tab();
    await page.evaluate(async () => { await like(1, { recordLike: false }); await like(1); await like(1); await like(2); });
    assert.equal(await queued(page), 1);
  });

  test("a view that could be counted twice is dropped, everything else waits as long as it takes", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    api.fault = ({ res }) => res.destroy();
    await views(page, 1, 2);
    await page.evaluate(() => like(1));
    await run(page); // may have reached the server
    await views(page, 2, 3); // never tried
    await page.evaluate((ms) => (window.clock = ms), 151 * DAY);
    api.fault = null;
    await run(page, "online");
    assert.deepEqual([api.views.get(1), api.likes.get(1), api.views.get(2), await queued(page)], [100, 11, 203, 0]);
  });

  test("events sent while the browser knows it is offline stay untried", async (t) => {
    const { api, context, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 1);
    await context.setOffline(true);
    await run(page);
    await page.evaluate((ms) => (window.clock = ms), 400 * DAY);
    await context.setOffline(false);
    await run(page, "online");
    assert.deepEqual([api.views.get(1), await queued(page)], [101, 0]);
  });
});

describe("failures", { concurrency: 4 }, () => {
  test("an event that can never be counted leaves the queue without holding up the others", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 999, 1);
    await views(page, 1, 2);
    await run(page);
    assert.deepEqual([api.views.get(1), await queued(page), api.posts.length], [102, 0, 1]);
  });

  test("a refused batch is split until the bad event is found", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 20);
    await views(page, 666, 1);
    await views(page, 1, 40);
    api.fault = ({ post, send }) => post?.events.some((e) => e.stationId === 666) && void send(400, { schema: 1, error: "invalid_batch" });
    await run(page);
    assert.deepEqual([api.views.get(1), await queued(page)], [160, 0]);
    assert.ok(api.posts.length < 12, `${api.posts.length} requests`);
  });

  test("answers that do not come from the API never cost an event", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 3);
    const answers = [
      [400, "<h1>Bad Request (400)</h1>"], [404, "Not found"], [403, "{}"], [413, "too large"], [500, "error"], [502, ""],
      [200, "<!doctype html>"], [200, { schema: 1, results: [], stations: [] }],
      [200, { schema: 1, results: [1, 2, 3].map(() => ({ eventId: "other", status: "accepted" })), stations: [] }],
      [200, { schema: 1, results: [1, 2, 3].map(() => ({ eventId: "other", status: "later" })), stations: [] }],
      [400, { schema: 1, error: "unsupported_schema" }],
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

  test("events that arrive during a delivery are sent by the same tab", async (t) => {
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

describe("the live catalog", { concurrency: 4 }, () => {
  test("a catalog that already counts unconfirmed events is not added to them", async (t) => {
    const { api, tab } = await profile(t);
    const page = await tab();
    await views(page, 1, 5);
    api.views.set(2, 260);
    // Counted, but answered with an error of a proxy. The catalog still loads and includes the five views.
    api.fault = ({ post, send }) => post && (() => send(502, "bad gateway"));
    await run(page);
    assert.deepEqual([api.gets.length, api.views.get(1)], [1, 105]);
    assert.deepEqual(await shown(page), { 1: [105, 10], 2: [260, 20] });
    api.fault = null;
    api.views.set(1, 130); // others opened it as well
    await run(page, "online");
    assert.deepEqual(await shown(page), { 1: [130, 10], 2: [260, 20] });
    await views(page, 1, 1);
    assert.deepEqual(await shown(page), { 1: [131, 10], 2: [260, 20] });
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
      [200, "<!doctype html>"], [200, ""], [200, broken((c) => (c.stations = []))], [200, broken((c) => (c.schema = 2))],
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
