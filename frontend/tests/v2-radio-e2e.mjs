#!/usr/bin/env node
/**
 * Phase 6E.1: live radio end to end. The built product and its service worker in real Chromium, the real
 * Django application under gunicorn, and a database that exists only for this run.
 *
 * Runs once with the website and API on one origin, and once with the API on another origin, as the
 * packaged Android app uses it. No stream provider is contacted: Chromium answers streams with a tone.
 *
 *   FATHAKER_PYTHON=/path/to/python npm run test:radio-e2e
 *
 * Uses a new SQLite file. For PostgreSQL also set DATABASE_URL and FATHAKER_DISPOSABLE_PG_TARGET to an
 * empty throwaway server. Every Django process refuses any other (support/pinned_django.py).
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";
import { assertBuilt, buildSite, cleanCheckout, run } from "./support/disposable-build.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { buildSyntheticRepo, makeEd25519Key } from "./support/synthetic-release.mjs";

const PYTHON = process.env.FATHAKER_PYTHON;
assert.ok(PYTHON, "Set FATHAKER_PYTHON to a Python with backend/requirements.txt installed.");
const BACKEND = path.resolve(import.meta.dirname, "../../backend");
const SUPPORT = path.resolve(import.meta.dirname, "support");
const TONE = fs.readFileSync(path.resolve(import.meta.dirname, "../static/tone.wav"));
const SHOTS = process.env.SCREENSHOT_DIR;

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

const ended = (child) => new Promise((resolve) => {
  if (!child || child.exitCode !== null || child.signalCode) return resolve();
  child.once("exit", resolve);
  child.kill();
});

const djangoEnv = (extra) => ({
  ...process.env, DEBUG: "0", DEBLOYED: "0", K_SERVICE: "", SECRETKEY: "local-only-e2e-key-with-at-least-fifty-characters-00000",
  ALLOWEDHOSTS: "localhost;127.0.0.1", PYTHONDONTWRITEBYTECODE: "1",
  RADIO_CATALOG_RATE: "10000/min", // these tests read the counters far more often than a visitor
  // The backlog test sends hundreds of requests. RADIO_EVENTS_RATE=60/min runs it at the default limit.
  RADIO_EVENTS_RATE: process.env.RADIO_EVENTS_RATE ?? "10000/min",
  ...extra,
});
const manage = (env, ...args) => run(PYTHON, [path.join(SUPPORT, "pinned_django.py"), ...args], { cwd: BACKEND, env });
const GUNICORN = ["-m", "gunicorn", "--pythonpath", SUPPORT, "pinned_django:application"];

/** One Django with its own database. Several of them must not share a PostgreSQL database. */
async function startDjango(dir, port, origins) {
  const env = djangoEnv({
    RADIO_API_ALLOWED_ORIGINS: origins, DATABASE_URL: process.env.DATABASE_URL ?? "", SQLITE_PATH: path.join(dir, "e2e.sqlite3"),
  });
  const command = async (...args) => {
    const result = await manage(env, ...args);
    assert.equal(result.status, 0, result.stderr.slice(-2000));
    return result.stdout.trim();
  };
  const shell = (code) => command("shell", "-v", "0", "-c", code);
  await command("migrate", "--noinput", "-v", "0");
  let child;
  const api = `http://127.0.0.1:${port}/radio/api/`;
  const start = async () => {
    child = spawn(PYTHON, [...GUNICORN, "--workers", "1", "--threads", "4", "--bind", `127.0.0.1:${port}`, "--log-level", "error"], { cwd: BACKEND, env, stdio: "inherit" });
    for (const end = Date.now() + 20_000; ; await new Promise((r) => setTimeout(r, 100))) {
      if (await fetch(`${api}catalog/`).then((r) => r.ok, () => false)) return;
      assert.ok(Date.now() < end, "Django did not start");
    }
  };
  const stop = () => ended(child);
  const counters = async (id) => {
    const { stations } = await (await fetch(`${api}catalog/`)).json();
    const s = stations.find((x) => x.id === id);
    return s && [s.viewsCount, s.likesCount];
  };
  return { port, api, shell, start, stop, counters };
}

let tmp, repoDir;
const sites = {};
const ports = {};
const stoppers = [];
const djangos = {};

before(async () => {
  tmp = createDisposableDir("fathaker-radio-e2e-");
  const key = makeEd25519Key("syn-private-k1", "private_development");
  const repo = buildSyntheticRepo(tmp, {
    trustDomain: "private_development", publicationMode: "private_development", channelName: "private-dev", releaseId: "syn-r1", signingKeys: [key],
    // The signed catalog is older than the server: other counts, one station that was removed since.
    packMutator: (packs) => {
      packs["radio-catalog"].stations = [
        { id: 1, name: "إذاعة القرآن", slug: "إذاعة-القرآن", image: null, rank: 1, likesCount: 44, viewsCount: 5400 },
        { id: 2, name: "إذاعة ثانية", slug: "إذاعة-ثانية", image: null, rank: 2, likesCount: 0, viewsCount: 9 },
      ];
    },
  });
  repoDir = repo.repoDir;
  for (const name of ["same-origin", "cross-origin"]) ports[name] = { site: await freePort(), api: await freePort() };
  ports.off = { site: ports["same-origin"].site }; // the same website after an update, and so the same storage
  await Promise.all(
    ["same-origin", "cross-origin", "off"].map(async (name) => {
      sites[name] = path.join(tmp, "sites", name);
      assertBuilt(await buildSite(cleanCheckout(tmp), {
        out: sites[name], repo: repo.repoDir, entry: repo.channelRel, mode: "private_development", roots: [key.trustRoot],
        env: { FATHAKER_RADIO_API: name !== "cross-origin" ? name : `http://127.0.0.1:${ports[name].api}` },
      }));
    }),
  );
  for (const name of ["same-origin", "cross-origin"]) {
    const dir = path.join(tmp, `db-${name}`);
    fs.mkdirSync(dir);
    djangos[name] = await startDjango(dir, ports[name].api, `http://127.0.0.1:${ports[name].site}`);
    stoppers.push(() => djangos[name].stop());
  }
});
after(async () => {
  await Promise.allSettled(stoppers.map((stop) => stop()));
  removeDisposableDir(tmp);
});

/** The static host of the website. With one origin it forwards /radio/api/ to Django, as Hosting would. */
async function serveSite(name) {
  const { site, api } = ports[name];
  assert.ok(!(await fetch(`http://127.0.0.1:${site}/`).catch(() => null)), "the port is still in use");
  const script = path.resolve(import.meta.dirname, "../scripts/serve-v2-product.mjs");
  const child = spawn(process.execPath, [script, sites[name], repoDir, String(site), ...(name === "same-origin" ? [`http://127.0.0.1:${api}`] : [])], { stdio: ["ignore", "ignore", "inherit"] });
  for (const end = Date.now() + 10_000; !(await fetch(`http://127.0.0.1:${site}/`).then((r) => r.ok, () => false)); await new Promise((r) => setTimeout(r, 50))) {
    assert.ok(Date.now() < end, "the site did not start");
  }
  return () => ended(child);
}

/** A browser that can be closed and started again with the same storage. */
async function openApp(name, profileName, { prepare } = {}) {
  const base = `http://127.0.0.1:${ports[name].site}`;
  const app = { base, posts: [], errors: [] };
  app.start = async ({ offline = false, at = "/radio/" } = {}) => {
    app.context = await chromium.launchPersistentContext(path.join(tmp, `profile-${name}-${profileName}`), { headless: true, locale: "ar", viewport: { width: 390, height: 844 } });
    await app.context.route(/^https:\/\/stream\.test\//, (route) => route.fulfill({ body: TONE, contentType: "audio/wav" }));
    app.context.on("request", (r) => r.method() === "POST" && r.url().endsWith("/radio/api/events/") && app.posts.push(r.postData()));
    await app.context.setOffline(offline);
    if (prepare) await app.context.addInitScript(prepare);
    app.page = await app.context.newPage();
    app.page.setDefaultTimeout(10_000);
    app.page.on("pageerror", (err) => app.errors.push(err.message));
    // Svelte prerenders the `onerror` of the station artwork inline, and the CSP blocks it until hydration.
    app.page.on("console", (m) => /Content.Security.Policy|CORS/i.test(m.text()) && !/inline event handler/.test(m.text()) && app.errors.push(m.text()));
    await app.page.goto(base + at);
    await app.ready();
  };
  app.ready = () => app.page.waitForFunction(() => document.querySelector("#status")?.dataset.ready === "true", null, { timeout: 30_000 });
  app.hook = (method, ...args) => app.page.evaluate(([m, a]) => window.__FATHAKER_V2_PRODUCT__[m](...a), [method, args]);
  app.queued = async () => (await app.hook("getRadioState")).queued;
  app.stats = async () => (await app.page.locator(".detail-stats .stat-item").allTextContents()).map((text) => Number(text.replace(/\D/g, "")));
  app.goto = (slug) => app.page.goto(`${base}/radio/${encodeURIComponent(slug)}/`);
  /** Back or forward, until the page is shown. The router drops a navigation that the next one overtakes. */
  app.travel = async (direction, shown) => {
    await app.page[direction]();
    await app.page.locator(shown).first().waitFor();
  };
  app.titles = () => app.page.locator("a.station-title").allTextContents();
  app.open = async (title) => {
    await app.page.locator("a.station-title", { hasText: title }).click();
    await app.page.locator("h1.detail-title", { hasText: title }).waitFor();
  };
  /** Put values into the app's database, as an earlier visit would have left them. */
  app.store = (entries) => app.page.evaluate(async (entries) => {
    const { name } = (await indexedDB.databases()).find((d) => d.name.startsWith("fathaker"));
    const db = await new Promise((resolve) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); });
    const tx = db.transaction(["personal", "meta"], "readwrite");
    for (const [store, key, value] of entries) tx.objectStore(store).put(value, key);
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, entries);
  app.close = () => app.context.close();
  await app.start();
  return app;
}

async function eventually(read, expected, label, timeout = 15_000) {
  let value;
  for (const end = Date.now() + timeout; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    value = await read();
    try { assert.deepEqual(value, expected); return; } catch { /* not yet */ }
  }
  assert.deepEqual(value, expected, label);
}

const SEED = `
from radio.models import Radio
Radio.objects.create(id=1, name='إذاعة القرآن', slug='إذاعة-القرآن', rank=1, stream_url='https://stream.test/1', views_count=5487, likes_count=45)
Radio.objects.create(id=2, name='إذاعة ثانية', slug='إذاعة-ثانية', rank=2, stream_url='https://stream.test/2', views_count=10, likes_count=0)
`;

// Each has its own ports, profile and SQLite file. A PostgreSQL server is shared, so there they take turns.
describe("live radio", { concurrency: !process.env.DATABASE_URL }, () => {
for (const name of ["same-origin", "cross-origin"]) {
  describe(`${name} API`, { concurrency: 1 }, () => {
    let stopSite, app, django, batch;
    before(async () => {
      django = djangos[name];
      if (process.env.DATABASE_URL) await django.shell("from radio.models import Radio; Radio.objects.all().delete()");
      await django.shell(SEED);
      await django.start();
      stopSite = await serveSite(name);
      app = await openApp(name, "first");
    });
    after(async () => {
      await app?.close();
      await stopSite?.();
    });

    test("five offline openings and a changed mind become exactly +5 views and +1 like", async () => {
      const { page } = app;
      // 1. Historical counters, newer than the signed catalog in the app.
      assert.deepEqual(await django.counters(1), [5487, 45]);
      await eventually(async () => (await app.hook("getRadioState")).counters[1], { views: 5487, likes: 45 });

      // 2. Open one station five times while offline: by link, Back, link, reload and link.
      await app.context.setOffline(true);
      await app.open("إذاعة القرآن");
      await eventually(app.stats, [5488, 45]);
      await app.travel("goBack", "a.station-title");
      await app.travel("goForward", "h1.detail-title");
      await app.travel("goBack", "a.station-title");
      await app.open("إذاعة القرآن");
      await page.reload();
      await app.ready();
      await app.travel("goBack", "a.station-title");
      await app.open("إذاعة القرآن");
      await eventually(app.stats, [5492, 45]);

      // What is not an opening: rerenders, focus changes, the player, an anchor, a data refresh.
      await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); location.hash = "x"; });
      await page.locator(".back-link").hover();
      await app.hook("syncRadio", "lookup");
      assert.equal(await app.queued(), 5);

      // 3 to 5. Favorite, remove, favorite again.
      const heart = page.locator(".detail-like-btn");
      for (const pressed of ["true", "false", "true"]) {
        await heart.click();
        await page.locator(`.detail-like-btn[aria-pressed="${pressed}"]`).waitFor();
      }
      await eventually(app.stats, [5492, 46]);
      assert.equal(await app.queued(), 6);
      assert.deepEqual(app.posts.length ? await django.counters(1) : [5487, 45], [5487, 45], "nothing has reached the server");

      // 6. Quit the browser and start it again, still offline.
      await app.close();
      await app.start({ offline: true });
      await eventually(app.queued, 6);
      await eventually(async () => (await app.hook("getPersonal")).favoriteStations, [1]);
      await eventually(() => app.page.locator(".card-like-btn.liked").count(), 1);

      // 7 to 10. The connection returns, and the batch is delivered without any action.
      app.posts.length = 0;
      await app.context.setOffline(false);
      await eventually(() => django.counters(1), [5492, 46], "exactly +5 views and +1 like");
      await eventually(app.queued, 0);
      assert.equal(app.posts.length, 1);
      batch = app.posts[0];
      assert.deepEqual(JSON.parse(batch), { views: { 1: 5 }, likes: [1] }, "increments, with no ID of an event or a device");
      assert.deepEqual((await app.hook("getRadioState")).counters[1], { views: 5492, likes: 46 });
    });

    test("changing the favorite again adds no like, and another client sees the server's counters", async () => {
      const heart = app.page.locator(".card-like-btn").first();
      for (const pressed of ["false", "true", "false", "true"]) {
        await heart.click();
        await app.page.locator(`.card-like-btn[aria-pressed="${pressed}"]`).first().waitFor();
      }
      await app.hook("syncRadio", "online");
      await eventually(async () => [await app.queued(), await django.counters(1)], [0, [5492, 46]]);
      const other = await openApp(name, "second");
      try {
        await eventually(async () => (await other.hook("getRadioState")).counters[1], { views: 5492, likes: 46 });
        assert.deepEqual((await other.hook("getPersonal")).favoriteStations, []);
        await other.open("إذاعة القرآن");
        await eventually(other.stats, [5493, 46]);
        await other.page.locator(".detail-like-btn").click();
        await eventually(() => django.counters(1), [5493, 47], "another device adds its own like");
        await eventually(other.stats, [5493, 47], "delivered increments are not shown twice");
        assert.deepEqual(other.errors, []);
      } finally {
        await other.close();
      }
      // The first client still shows what it knew, then refreshes.
      await app.hook("syncRadio", "lookup");
      await eventually(async () => (await app.hook("getRadioState")).counters[1], { views: 5493, likes: 47 });
    });

    test("the server counts a repeated request again, and keeps no row for it", async () => {
      const rows = () => django.shell("from django.apps import apps; print(sorted((m._meta.db_table, m.objects.count()) for m in apps.get_models()))");
      const before = await rows();
      for (let i = 0; i < 3; i++) {
        const response = await fetch(`${django.api}events/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: batch });
        assert.equal(response.status, 200);
      }
      assert.deepEqual(await django.counters(1), [5508, 50]);
      assert.equal(await rows(), before);
      await django.shell("from radio.models import Radio; Radio.objects.filter(id=1).update(views_count=5493, likes_count=47)");
      await app.hook("syncRadio", "lookup");
    });

    test("added, changed and disabled stations appear without a new build, also offline", async () => {
      await django.shell(`
from radio.models import Radio
Radio.objects.create(id=30, name='إذاعة جديدة', slug='إذاعة-جديدة', rank=3, stream_url='https://stream.test/30', description='وصف جديد')
Radio.objects.filter(id=1).update(name='إذاعة القرآن الكريم')
Radio.objects.filter(id=2).update(is_active=False)`);
      const { page, base } = app;
      await app.hook("syncRadio", "lookup");
      await eventually(() => page.locator("a.station-title").allTextContents(), ["إذاعة القرآن الكريم", "إذاعة جديدة"]);
      await app.open("إذاعة جديدة");
      await page.getByText("وصف جديد").waitFor();
      await page.locator(".detail-play-btn").click();
      await page.waitForFunction(() => document.querySelector(".detail-visualizer:not(.paused)"));
      await eventually(() => django.counters(30), [1, 0], "playing is not a view");
      await app.context.setOffline(true);
      await page.reload();
      await page.locator("h1.detail-title", { hasText: "إذاعة جديدة" }).waitFor();
      await eventually(app.stats, [2, 0]);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-new-station-offline.png`) });
      await page.goto(`${base}/radio/${encodeURIComponent("إذاعة-ثانية")}/`);
      await page.getByText("هذه الإذاعة غير متاحة الآن").waitFor();
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-disabled-station.png`) });
      await app.context.setOffline(false);
      await eventually(() => django.counters(30), [2, 0]);
      // A first visit to its address, without any stored data or service worker.
      const guest = await openApp(name, "guest");
      try {
        await guest.page.goto(`${base}/radio/${encodeURIComponent("إذاعة-جديدة")}/`);
        await guest.page.locator("h1.detail-title", { hasText: "إذاعة جديدة" }).waitFor();
        await eventually(() => django.counters(30), [3, 0]);
      } finally {
        await guest.close();
      }
    });

    test("with the API down the app works from its last catalog, and catches up later", async () => {
      await django.stop();
      await app.close();
      await app.start();
      const { page } = app;
      await eventually(() => page.locator("a.station-title").allTextContents(), ["إذاعة القرآن الكريم", "إذاعة جديدة"]);
      const shownIn = Date.now();
      await app.open("إذاعة القرآن الكريم");
      await page.locator(".detail-play-btn").click();
      await page.waitForFunction(() => document.querySelector(".detail-visualizer:not(.paused)"));
      assert.ok(Date.now() - shownIn < 5_000, "neither navigation nor playback waits for the server");
      await eventually(app.stats, [5494, 47]);
      await page.goto(`${app.base}/verses/search/`);
      await page.goto(`${app.base}/verses/mushaf/`);
      await app.ready();
      await eventually(app.queued, 1);
      await django.start();
      await app.hook("syncRadio", "online");
      await eventually(async () => [await app.queued(), await django.counters(1)], [0, [5494, 47]]);
      assert.deepEqual(app.errors, []);
    });

    test("an address that now belongs to another station credits the station that is shown (audit F4)", async () => {
      // The built page of station 1 names its ID. Its address goes to station 30, and 1 gets a new one.
      await django.shell(`
from radio.models import Radio
Radio.objects.filter(id=1).update(slug='عنوان-جديد')
Radio.objects.filter(id=30).update(slug='إذاعة-القرآن')`);
      const [one, thirty] = [await django.counters(1), await django.counters(30)];
      const heading = app.page.locator("h1.detail-title");
      // This page was opened for station 1. A refresh behind it must not turn it into station 30.
      await app.goto("إذاعة-القرآن");
      await heading.filter({ hasText: "إذاعة القرآن الكريم" }).waitFor();
      await eventually(() => django.counters(1), [one[0] + 1, one[1]]);
      await app.hook("syncRadio", "lookup");
      await eventually(async () => (await app.hook("getRadioState")).catalog.data.stations.find((s) => s.id === 30).slug, "إذاعة-القرآن");
      assert.equal(await heading.textContent(), "إذاعة القرآن الكريم");
      assert.deepEqual([await django.counters(1), await django.counters(30)], [[one[0] + 1, one[1]], thirty]);
      // The next visits are about the new owner of the address, by reload and through the history.
      await app.page.reload();
      await heading.filter({ hasText: "إذاعة جديدة" }).waitFor();
      await app.page.locator(".back-link").click();
      await app.page.locator("a.station-title").first().waitFor();
      await app.page.goBack();
      await heading.filter({ hasText: "إذاعة جديدة" }).waitFor();
      await eventually(() => django.counters(30), [thirty[0] + 2, thirty[1]]);
      await app.goto("عنوان-جديد");
      await heading.filter({ hasText: "إذاعة القرآن الكريم" }).waitFor();
      await eventually(() => django.counters(1), [one[0] + 2, one[1]]);
      assert.deepEqual(await django.counters(30), [thirty[0] + 2, thirty[1]]);
    });

    test("a visitor who leaves before the stored catalog was read is still counted", async () => {
      // On the station's page the read ends when the test says so. Until then the page does not know which
      // station its address means.
      const guest = await openApp(name, "quick", { prepare: () => {
        const get = IDBObjectStore.prototype.get;
        window.catalogReadable = /^\/radio\/$/.test(location.pathname);
        IDBObjectStore.prototype.get = function (key) {
          if (key !== "radioLiveCatalog" || window.catalogReadable) return get.call(this, key);
          const slow = {};
          const read = () => { // the repeated request keeps the transaction open
            const request = get.call(this, key);
            request.onsuccess = () => {
              if (!window.catalogReadable) return read();
              slow.result = request.result;
              slow.onsuccess?.({ target: slow });
            };
          };
          read();
          return slow;
        };
      } });
      try {
        const before = await django.counters(30);
        await guest.goto("إذاعة-القرآن");
        await guest.page.locator(".back-link").click();
        await guest.page.waitForURL(/\/radio\/$/);
        assert.equal(await guest.page.evaluate(() => window.catalogReadable), false, "still the same document");
        assert.deepEqual(await django.counters(30), before);
        await guest.page.evaluate(() => { window.catalogReadable = true; });
        await eventually(() => django.counters(30), [before[0] + 1, before[1]]);
      } finally {
        await guest.close();
      }
    });

    test("the page of a disabled station counts nothing, and a station that returns keeps its favorite", async () => {
      const total = () => django.shell("from radio.models import Radio; print(*Radio.objects.order_by('id').values_list('views_count', flat=True))");
      const before = await total();
      await app.context.setOffline(true); // the address is built, the station is disabled, the server cannot help
      await app.goto("إذاعة-ثانية");
      await app.page.getByText("هذه الإذاعة غير متاحة الآن").waitFor();
      assert.equal(await app.queued(), 0);
      await app.context.setOffline(false);
      await app.hook("syncRadio", "online");
      assert.equal(await total(), before);

      // A V1 user whose favorite is disabled during the first visit (audit F6).
      const guest = await openApp(name, "v1-user", { prepare: () => localStorage.setItem("fathaker_liked_radios", JSON.stringify(["إذاعة-ثانية"])) });
      try {
        await eventually(async () => (await guest.titles()).length, 2);
        await django.shell("from radio.models import Radio; Radio.objects.filter(id=2).update(is_active=True)");
        await guest.hook("syncRadio", "lookup");
        await guest.page.locator(".station-card", { hasText: "إذاعة ثانية" }).locator(".card-like-btn.liked").waitFor();
        assert.deepEqual([(await guest.hook("getPersonal")).favoriteStations, await guest.queued()], [[2], 0]);
      } finally {
        await guest.close();
      }
    });

    test("all stations can be disabled and enabled again (audit F5)", async () => {
      await django.shell("from radio.models import Radio; Radio.objects.update(is_active=False)");
      await app.page.goto(`${app.base}/radio/`);
      await app.ready();
      await app.hook("syncRadio", "lookup");
      await eventually(app.titles, []);
      await django.shell("from radio.models import Radio; Radio.objects.update(is_active=True)");
      await app.hook("syncRadio", "lookup");
      await eventually(async () => (await app.titles()).length, 3);
    });

    test("a station with the address 'api' opens online and offline, and the API still works (audit F8)", async () => {
      await django.shell("from radio.models import Radio; Radio.objects.create(id=40, name='محطة الواجهة', slug='api', rank=4, stream_url='https://stream.test/40')");
      const guest = await openApp(name, "api-slug");
      try {
        for (const offline of [false, true]) {
          await guest.context.setOffline(offline);
          await guest.goto("api");
          await guest.page.locator("h1.detail-title", { hasText: "محطة الواجهة" }).waitFor();
        }
        await guest.context.setOffline(false);
        await eventually(() => django.counters(40), [2, 0]);
      } finally {
        await guest.close();
      }
    });

    test("a backlog above 10,000 views arrives completely (finding R1-01)", async () => {
      const guest = await openApp(name, "backlog");
      try {
        const before = await Promise.all([1, 2, 30].map(django.counters));
        await guest.context.setOffline(true);
        await guest.store([["personal", "radioPending", { views: { 1: 10_000, 2: 10_001, 30: 7 }, likes: [2] }]]);
        for (let i = 0; i < 2; i++) { // the openings that were lost
          await guest.goto("عنوان-جديد");
          await guest.page.locator("h1.detail-title", { hasText: "إذاعة القرآن الكريم" }).waitFor();
        }
        await eventually(guest.queued, 10_002 + 10_001 + 7 + 1);
        await guest.context.setOffline(false);
        const [one, two, thirty] = before;
        await eventually(() => Promise.all([1, 2, 30].map(django.counters)), [[one[0] + 10_002, one[1]], [two[0] + 10_001, two[1] + 1], [thirty[0] + 7, thirty[1]]], "all increments", 150_000);
        await eventually(guest.queued, 0);
        const bodies = guest.posts.map((body) => JSON.parse(body));
        assert.ok(bodies.every(({ views }) => Object.values(views).every((n) => n <= 100)));
        assert.deepEqual(guest.errors, []);
      } finally {
        await guest.close();
      }
    });

    test("live answers are never stored by the service worker", async () => {
      const cached = await app.page.evaluate(async () => {
        const urls = [];
        for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) urls.push(new URL(request.url).pathname);
        return urls;
      });
      assert.ok(cached.includes("/station-shell.html"));
      assert.deepEqual(cached.filter((url) => url.includes("/api/")), []);
      assert.deepEqual(app.errors, []);
    });
  });
}
});

/** The website was updated to a build without live radio, on the same origin and with the same storage. */
test("a build without live radio shows the signed stations and leaves stored live data alone (audit F7)", async () => {
  const requests = [];
  let stopSite = await serveSite("off");
  const app = await openApp("off", "fresh");
  try {
    app.context.on("request", (r) => r.url().includes("/radio/api/") && requests.push(r.url()));
    await app.open("إذاعة القرآن");
    await app.page.locator(".detail-like-btn").click();
    await app.page.locator('.detail-like-btn[aria-pressed="true"]').waitFor();
    assert.deepEqual([await app.stats(), await app.queued(), requests], [[5400, 44], 0, []]);
    await app.page.goto(`${app.base}/radio/unknown/`);
    await app.page.getByText("هذه الإذاعة غير متاحة الآن").waitFor();
    assert.deepEqual([requests, app.errors], [[], []]);

    // Live data and undelivered increments of an earlier build, as that build stored them.
    await app.store([
      ["personal", "radioPending", { views: { 1: 4, 30: 2 }, likes: [30] }],
      ["meta", "radioLiveCatalog", { checkedAt: Date.now(), data: { schema: 1, revision: "0".repeat(32), tags: [], stations: [{ id: 30, name: "Renamed", slug: "renamed", description: "", streamUrl: null, image: null, thumbUrl: null, artworkUrl: null, rank: 1, viewsCount: 1, likesCount: 0, tagIds: [] }] } }],
    ]);
    await app.page.goto(`${app.base}/radio/`);
    await app.ready();
    await eventually(app.titles, ["إذاعة القرآن", "إذاعة ثانية"]);
    await app.open("إذاعة القرآن");
    assert.deepEqual([await app.stats(), requests], [[5400, 44], []]);
    await stopSite();

    // Live radio is turned on again: what was waiting is delivered, without anything from the time between.
    const django = djangos["same-origin"];
    const [one, thirty] = [await django.counters(1), await django.counters(30)];
    app.posts.length = 0;
    stopSite = await serveSite("same-origin");
    await app.page.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const key of await caches.keys()) if (!key.endsWith("-assets")) await caches.delete(key); });
    await app.page.goto(`${app.base}/radio/`);
    await app.ready();
    await eventually(() => django.counters(30), [thirty[0] + 2, thirty[1] + 1]);
    assert.deepEqual(await django.counters(1), [one[0] + 4, one[1]]);
    assert.deepEqual(app.posts.map((body) => JSON.parse(body)), [{ views: { 1: 4, 30: 2 }, likes: [30] }]);
    await app.hook("syncRadio", "lookup");
    await eventually(async () => (await app.titles()).length, 4);
    assert.deepEqual((await app.hook("getPersonal")).favoriteStations, [1]);
  } finally {
    await app.close();
    await stopSite();
  }
});

/** Opens no connection: nothing listens in this directory. */
test("every Django process pins the declared database target itself (audit F9)", async (t) => {
  const real = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "fathaker-pin-"));
  const alias = `${real}-alias`;
  fs.symlinkSync(real, alias);
  t.after(() => { fs.unlinkSync(alias); fs.rmdirSync(real); });
  const env = (host, declared) => djangoEnv({
    DATABASE_URL: `postgresql://u:pw@/pin_test?host=${encodeURIComponent(host)}&port=55999`, FATHAKER_DISPOSABLE_PG_TARGET: declared,
  });
  const show = "from django.db import connection as c; p = c.get_connection_params(); print(p['host'], p['port'], c.connection)";
  const viaGunicorn = (e) => run(PYTHON, ["-c", `import sys; sys.path.insert(0, ${JSON.stringify(SUPPORT)}); import pinned_django; ${show}`], { cwd: BACKEND, env: e });
  const declared = `${real}:55999`;
  for (const [label, start] of [["command", (e) => manage(e, "shell", "-v", "0", "-c", show)], ["server", viaGunicorn]]) {
    const good = await start(env(alias, declared));
    assert.equal(good.stdout.trim(), `${real} 55999 None`, `${label}: ${good.stderr.slice(-1500)}`);
    for (const other of ["", "127.0.0.1:55999"]) {
      const refused = await start(env(alias, other));
      assert.ok(refused.status !== 0 && /UnsafeDatabaseTargetError/.test(refused.stderr), `${label} '${other}': ${refused.stderr.slice(-500)}`);
    }
  }
});
