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
 * empty throwaway server; the seed step refuses any other (backend/quran_core/safety.py).
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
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
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".webmanifest": "application/manifest+json" };
const TONE = fs.readFileSync(path.resolve(import.meta.dirname, "../static/tone.wav"));
const SHOTS = process.env.SCREENSHOT_DIR;

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/** One Django with its own database. Several of them must not share a PostgreSQL database. */
async function startDjango(dir, port, origins) {
  const env = {
    ...process.env, DEBUG: "0", DEBLOYED: "0", K_SERVICE: "", SECRETKEY: "local-only-e2e-key-with-at-least-fifty-characters-00000",
    ALLOWEDHOSTS: "localhost;127.0.0.1", PYTHONDONTWRITEBYTECODE: "1", RADIO_API_ALLOWED_ORIGINS: origins,
    DATABASE_URL: process.env.DATABASE_URL ?? "", SQLITE_PATH: path.join(dir, "e2e.sqlite3"),
  };
  const manage = async (...args) => {
    const result = await run(PYTHON, ["manage.py", ...args], { cwd: BACKEND, env });
    assert.equal(result.status, 0, result.stderr.slice(-2000));
    return result.stdout.trim();
  };
  const shell = (code) => manage("shell", "-v", "0", "-c", code);
  if (env.DATABASE_URL) await shell("from quran_core.safety import pin_disposable_pg_connection as pin; pin()");
  await manage("migrate", "--noinput", "-v", "0");
  let child;
  const api = `http://127.0.0.1:${port}/radio/api/`;
  const start = async () => {
    child = spawn(PYTHON, ["-m", "gunicorn", "fathaker.wsgi:application", "--workers", "1", "--threads", "4", "--bind", `127.0.0.1:${port}`, "--log-level", "error"], { cwd: BACKEND, env, stdio: "inherit" });
    for (const end = Date.now() + 20_000; ; await new Promise((r) => setTimeout(r, 100))) {
      if (await fetch(`${api}catalog/`).then((r) => r.ok, () => false)) return;
      assert.ok(Date.now() < end, "Django did not start");
    }
  };
  const stop = () => new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode) return resolve();
    child.once("exit", resolve);
    child.kill();
  });
  const counters = async (id) => {
    const { stations } = await (await fetch(`${api}catalog/`)).json();
    const s = stations.find((x) => x.id === id);
    return s && [s.viewsCount, s.likesCount];
  };
  return { port, api, shell, start, stop, counters };
}

let tmp;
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
  for (const name of ["same-origin", "cross-origin"]) ports[name] = { site: await freePort(), api: await freePort() };
  ports.off = { site: await freePort() };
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
function serveSite(root, port, apiPort) {
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (apiPort && pathname.startsWith("/radio/api/")) {
      const forward = http.request({ host: "127.0.0.1", port: apiPort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      });
      forward.on("error", () => res.destroy());
      return void req.pipe(forward);
    }
    let file = path.join(root, path.normalize(pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file) && /^\/radio\/[^/]+\/?$/.test(pathname)) file = path.join(root, "station-shell.html");
    if (!fs.existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

/** A browser that can be closed and started again with the same storage. */
async function openApp(name, profileName) {
  const base = `http://127.0.0.1:${ports[name].site}`;
  const api = name !== "cross-origin" ? `${base}/radio/api/` : djangos[name].api;
  const app = { base, posts: [], errors: [] };
  app.start = async ({ offline = false, at = "/radio/" } = {}) => {
    app.context = await chromium.launchPersistentContext(path.join(tmp, `profile-${name}-${profileName}`), { headless: true, locale: "ar", viewport: { width: 390, height: 844 } });
    await app.context.route(/^https:\/\/stream\.test\//, (route) => route.fulfill({ body: TONE, contentType: "audio/wav" }));
    app.context.on("request", (r) => r.method() === "POST" && r.url() === `${api}events/` && app.posts.push(r.postData()));
    await app.context.setOffline(offline);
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
  app.open = async (title) => {
    await app.page.locator("a.station-title", { hasText: title }).click();
    await app.page.locator("h1.detail-title", { hasText: title }).waitFor();
  };
  app.close = () => app.context.close();
  await app.start();
  return app;
}

async function eventually(read, expected, label) {
  let value;
  for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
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
    let server, app, django, batch;
    before(async () => {
      django = djangos[name];
      if (process.env.DATABASE_URL) await django.shell("from radio.models import *; Radio.objects.all().delete(); RadioViewReceipt.objects.all().delete()");
      await django.shell(SEED);
      await django.start();
      server = await serveSite(sites[name], ports[name].site, name === "same-origin" ? ports[name].api : 0);
      app = await openApp(name, "first");
    });
    after(async () => {
      await app?.close();
      server?.closeAllConnections();
      await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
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
      await page.goBack();
      await page.goForward();
      await page.locator("h1.detail-title").waitFor();
      await page.goBack();
      await app.open("إذاعة القرآن");
      await page.reload();
      await app.ready();
      await page.goBack();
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
      assert.equal(await app.queued(), 6);
      assert.deepEqual((await app.hook("getPersonal")).favoriteStations, [1]);
      assert.equal(await app.page.locator(".card-like-btn.liked").count(), 1);

      // 7 to 10. The connection returns, and the batch is delivered without any action.
      app.posts.length = 0;
      await app.context.setOffline(false);
      await eventually(() => django.counters(1), [5492, 46], "exactly +5 views and +1 like");
      await eventually(app.queued, 0);
      assert.equal(app.posts.length, 1);
      batch = app.posts[0];
      assert.equal(JSON.parse(batch).events.length, 6);
      assert.deepEqual((await app.hook("getRadioState")).counters[1], { views: 5492, likes: 46 });
    });

    test("replaying the batch adds nothing, and another client sees the server's counters", async () => {
      for (let i = 0; i < 3; i++) {
        const response = await fetch(`${django.api}events/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: batch });
        assert.deepEqual([response.status, new Set((await response.json()).results.map((r) => r.status))], [200, new Set(["duplicate"])]);
      }
      assert.deepEqual(await django.counters(1), [5492, 46]);
      const other = await openApp(name, "second");
      try {
        await eventually(async () => (await other.hook("getRadioState")).counters[1], { views: 5492, likes: 46 });
        assert.deepEqual((await other.hook("getPersonal")).favoriteStations, []);
        await other.open("إذاعة القرآن");
        await eventually(other.stats, [5493, 46]);
        await other.page.locator(".detail-like-btn").click();
        await eventually(() => django.counters(1), [5493, 47], "another installation adds its own like");
        assert.deepEqual(await other.stats(), [5493, 47], "delivered events are not shown twice");
        assert.deepEqual(other.errors, []);
      } finally {
        await other.close();
      }
      // The first client still shows what it knew, then refreshes.
      await app.hook("syncRadio", "lookup");
      assert.deepEqual((await app.hook("getRadioState")).counters[1], { views: 5493, likes: 47 });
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
      assert.equal(await app.queued(), 1);
      await django.start();
      await app.hook("syncRadio", "online");
      assert.deepEqual([await app.queued(), await django.counters(1)], [0, [5494, 47]]);
      assert.deepEqual(app.errors, []);
    });

    test("live answers are never stored by the service worker", async () => {
      const cached = await app.page.evaluate(async () => {
        const urls = [];
        for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) urls.push(new URL(request.url).pathname);
        return urls;
      });
      assert.ok(cached.includes("/station-shell.html"));
      assert.deepEqual(cached.filter((url) => url.includes("/api/")), []);
    });
  });
}
test("a build without live radio works as before: nothing is recorded or requested", async () => {
  const server = await serveSite(sites.off, ports.off.site, 0);
  const app = await openApp("off", "first");
  try {
    const requests = [];
    app.context.on("request", (r) => r.url().includes("/radio/api/") && requests.push(r.url()));
    await app.open("إذاعة القرآن");
    await app.page.locator(".detail-like-btn").click();
    await app.page.locator('.detail-like-btn[aria-pressed="true"]').waitFor();
    assert.deepEqual([await app.stats(), await app.queued(), requests], [[5400, 44], 0, []]);
    await app.page.goto(`${app.base}/radio/unknown/`);
    await app.page.getByText("هذه الإذاعة غير متاحة الآن").waitFor();
    assert.deepEqual([requests, app.errors], [[], []]);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
});
