// All test traffic stays on loopback. A private corpus mounts only its manifest and current object.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const build = process.env.BUILD_DIR || "build";
const dir = path.join(build, "content");
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json")));
const object = fs.readFileSync(path.join(dir, manifest.sha256 + ".json"));
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-foundation-"));
let fault = "",
  replacement = false,
  contentFetches = 0,
  shellFetches = 0;
const hash = "0".repeat(64);
const neutral = manifest.source === "neutral-fixture";
let candidate;
let offered = manifest;
if (neutral) {
  const data = JSON.parse(object);
  data.verses[0].verse = "مقعد أزرق";
  data.verses[0].verse_without_tashkeel = data.verses[0].verse;
  const bytes = Buffer.from(JSON.stringify(data));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  candidate = { bytes, manifest: { ...manifest, sha256, bytes: bytes.length } };
}
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wav": "audio/wav",
  ".webmanifest": "application/manifest+json",
};
const files = new Set(
  fs
    .readdirSync(build, { recursive: true })
    .filter((f) => fs.statSync(path.join(build, f)).isFile()),
);
let delayedShell = false;
const server = http.createServer(async (req, res) => {
  let name = decodeURIComponent(
    new URL(req.url, "http://localhost").pathname,
  ).slice(1);
  if (!name || name.endsWith("/")) name += "index.html";
  if (req.method !== "GET") return res.writeHead(405).end();
  let body;
  if (name === "content/manifest.json")
    body = JSON.stringify(
      ["corrupt", "interrupt"].includes(fault)
        ? { ...manifest, sha256: hash }
        : offered,
    );
  else if (name === "content/" + hash + ".json" && fault === "interrupt")
    return res.destroy();
  else if (name === "content/" + hash + ".json" && fault === "corrupt")
    body = object;
  else if (
    candidate &&
    name === "content/" + candidate.manifest.sha256 + ".json"
  ) {
    if (fault === "slow") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write(
        candidate.bytes.subarray(0, Math.floor(candidate.bytes.length / 2)),
      );
      return;
    }
    body = candidate.bytes;
  } else if (name === "content/" + manifest.sha256 + ".json") {
    body = object;
    contentFetches++;
  } else if (files.has(name) && !name.startsWith("content/")) {
    body = fs.readFileSync(path.join(build, name));
    if (process.env.SLOW_INSTALL && !delayedShell && name === "tone.wav") {
      delayedShell = true;
      await new Promise((resolve) => setTimeout(resolve, 16000));
    }
    if (name === "sw.js" && replacement)
      body = body
        .toString()
        .replace("fathaker-shell-", "fathaker-shell-update-");
    if (name.startsWith("brand/")) shellFetches++;
  } else return res.writeHead(404).end();
  res
    .writeHead(200, {
      "Content-Type": mime[path.extname(name)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    })
    .end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const start = async () => {
  const context = await chromium.launchPersistentContext(testDir, { headless: true });
  await context.addInitScript(() => sessionStorage.setItem("fathaker-audio-test","1"));
  return context;
};
let ctx = await start();
const metrics = { source: manifest.source, bytes: manifest.bytes };
const ready = (p) =>
  p.waitForSelector('#status[data-ready="true"]', {
    timeout: process.env.SLOW_INSTALL ? 60000 : 20000,
  });
async function idb(page, store, key) {
  return page.evaluate(
    async ([store, key]) => {
      const db = await new Promise((r) => {
        const q = indexedDB.open("fathaker-library-v1");
        q.onsuccess = () => r(q.result);
      });
      try {
        return await new Promise((r) => {
          const q = db.transaction(store).objectStore(store).get(key);
          q.onsuccess = () => r(q.result);
        });
      } finally {
        db.close();
      }
    },
    [store, key],
  );
}
async function workerHeap(page) {
  const cdp = await ctx.newCDPSession(page);
  try {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const target = targetInfos.find(
      (t) => t.type === "worker" && t.url.startsWith(origin),
    );
    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: false,
    });
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Worker heap sample timed out")),
        5000,
      );
      cdp.on("Target.receivedMessageFromTarget", (e) => {
        const message = JSON.parse(e.message);
        if (e.sessionId === sessionId && message.id === 1) {
          clearTimeout(timer);
          resolve(message.result.usedSize);
        }
      });
    });
    await cdp.send("Target.sendMessageToTarget", {
      sessionId,
      message: JSON.stringify({ id: 1, method: "Runtime.getHeapUsage" }),
    });
    return await response;
  } finally {
    await cdp.detach();
  }
}
try {
  // Verify Arabic static HTML and status before loading any JavaScript.
  assert.match(
    await (await fetch(origin + "/المكتبة/")).text(),
    /المكتبة المحلية/,
  );
  assert.equal((await fetch(origin + "/unknown/")).status, 404);
  const requests = [];
  ctx.on("request", (r) => requests.push(r.url()));
  // Exercise the transaction-based fallback on every CI run.
  if (!process.env.WEB_LOCKS)
    await ctx.addInitScript(() =>
      Object.defineProperty(navigator, "locks", { value: undefined }),
    );
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.error("Browser error", e.message));
  const t = performance.now();
  await page.goto(origin + "/");
  const other = await ctx.newPage();
  await other.goto(origin + "/");
  await Promise.all([ready(page), ready(other)]);
  if (process.env.SLOW_INSTALL) assert.ok(delayedShell);
  metrics.firstInstallWithTwoTabsMs = performance.now() - t;
  assert.equal(await idb(page, "content", "revision"), manifest.sha256);
  await other.close();
  await page.getByRole("button", { name: "تشغيل الصوت" }).click();
  await page.evaluate(() => {
    window.originalAudio = document.querySelector("audio");
  });
  await page.getByRole("link", { name: "البحث", exact: true }).click();
  await page.waitForSelector("form input");
  assert.ok(
    await page.evaluate(
      () =>
        document.querySelector("audio") === window.originalAudio &&
        !window.originalAudio.paused,
    ),
  );
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize(originalViewport);
  const corpus = JSON.parse(object);
  const terms = corpus.verses
    .filter(
      (_, i) =>
        i %
          Math.max(
            1,
            Math.floor(corpus.verses.length / (neutral ? 100 : 300)),
          ) ===
        0,
    )
    .map((v) => v.verse_without_tashkeel.split(" ")[0]);
  metrics.renderSamplesMs = await page.evaluate(async (terms) => {
    const times = [];
    const input = document.querySelector("input");
    for (let i = 0; i < Math.max(101, terms.length + 1); i++) {
      const start = performance.now(),
        seq = Number(document.querySelector("#results").dataset.seq) + 1;
      input.value = terms[i % terms.length];
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#search-btn").click();
      while (+document.querySelector("#results").dataset.seq !== seq) {
        if (performance.now() - start > 5000) throw Error("search timed out");
        await new Promise((r) => requestAnimationFrame(r));
      }
      await new Promise((r) => requestAnimationFrame(r));
      times.push(performance.now() - start);
    }
    return times;
  }, terms);
  metrics.workerHeapSampleBytes = await workerHeap(page);
  metrics.workerLibraryOpenMs = await page
    .workers()[0]
    .evaluate(() => performance.getEntriesByName("library-open")[0].duration);
  const workerFile = [...files].find((f) =>
    f.includes("/workers/search.worker-"),
  );
  const cases = process.env.ORACLE_FILE
    ? JSON.parse(fs.readFileSync(process.env.ORACLE_FILE))
    : [
        { query: { text: "مكتب", mode: "contains" }, ids: [17, 42] },
        { query: { text: "مكتب", mode: "prefix" }, ids: [17] },
        { query: { text: "مكتب", mode: "suffix" }, ids: [42] },
      ];
  const comparisons = await page.evaluate(
    async ({ workerFile, cases }) => {
      const t = performance.now(),
        w = new Worker("/" + workerFile, { type: "module" });
      const samples = [];
      try {
        for (const [i, c] of cases.entries()) {
          const start = performance.now();
          const reply = await new Promise((resolve, reject) => {
            w.onerror = (e) => reject(Error(e.message));
            w.onmessage = (e) => resolve(e.data);
            w.postMessage({ seq: i, query: c.query });
          });
          if (
            !reply.ids ||
            reply.seq !== i ||
            reply.ids.length !== c.ids.length ||
            reply.ids.some((id, j) => id !== c.ids[j])
          )
            throw Error("ordered oracle mismatch at " + i);
          samples.push(performance.now() - (i === 0 ? t : start));
        }
      } finally {
        w.terminate();
      }
      return samples;
    },
    { workerFile, cases },
  );
  metrics.oracles = cases.length;
  metrics.workerRoundTripMs = comparisons;
  metrics.storage = await page.evaluate(() => navigator.storage.estimate());
  // Delay one actual worker reply until after the next UI result.
  await page.evaluate(() => {
    const proto = Worker.prototype,
      desc = Object.getOwnPropertyDescriptor(proto, "onmessage");
    Object.defineProperty(proto, "onmessage", {
      ...desc,
      set(fn) {
        desc.set.call(this, (e) => {
          if (e.data.seq === 1) setTimeout(() => fn(e), 180);
          else fn(e);
        });
      },
    });
  });
  await page.getByRole("link", { name: "المصحف", exact: true }).click();
  await page.getByRole("link", { name: "البحث", exact: true }).click();
  await page.locator("#search-text").fill(terms[0]);
  await page.locator("#search-btn").click();
  await page.locator("#search-text").fill("xyz-missing");
  await page.locator("#search-btn").click();
  await page.waitForFunction(
    () => document.querySelector("#results").dataset.seq === "2",
  );
  await page.waitForTimeout(240);
  assert.equal(await page.locator("#results").getAttribute("data-count"), "0");
  assert.equal(await page.locator("#results").getAttribute("data-seq"), "2");
  await page.locator(".extra-navigation summary").click();
  await page.locator(".extra-navigation-panel a").last().click();
  await page.locator('.settings [data-theme-choice="dark"]').click();
  if (neutral) {
    for (const kind of ["corrupt", "interrupt"]) {
      fault = kind;
      await page.getByRole("button", { name: /^(استئناف|التحقق من التحديثات)$/ }).click();
      await page.waitForFunction(() =>
        ["interrupted","recovery"].includes(document.querySelector("#status").dataset.phase),
      );
      assert.equal(await idb(page, "content", "revision"), manifest.sha256);
      assert.equal(await idb(page, "personal", "theme"), "dark");
      assert.equal(
        await page.locator("#status").getAttribute("data-ready"),
        "true",
      );
    }
    offered = candidate.manifest;
    fault = "slow";
    await page.getByRole("button", { name: /^(استئناف|التحقق من التحديثات)$/ }).click();
    await page.waitForFunction(() =>
      /49٪|50٪/.test(document.querySelector("#status").textContent),
    );
    await page.getByRole("button", { name: "إيقاف التنزيل" }).click();
    assert.equal(await idb(page, "content", "revision"), manifest.sha256);
    fault = "";
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        const request = put.apply(this, arguments);
        if (key === "revision") {
          IDBObjectStore.prototype.put = put;
          this.transaction.abort();
          window.activationAborted = true;
        }
        return request;
      };
    });
    await page.getByRole("button", { name: /^(استئناف|التحقق من التحديثات)$/ }).click();
    await page.waitForFunction(
      () =>
        window.activationAborted &&
        document.querySelector("#status").dataset.phase === "recovery",
    );
    assert.equal(await idb(page, "content", "revision"), manifest.sha256);
    assert.equal(await idb(page, "personal", "theme"), "dark");
    await page.getByRole("button", { name: /^(استئناف|التحقق من التحديثات)$/ }).click();
    await page.waitForFunction(
      (hash) => document.querySelector("#status").dataset.version === hash,
      offered.sha256,
    );
    assert.equal(await idb(page, "personal", "theme"), "dark");
  }
  await page.getByRole("button", { name: "إيقاف التحديثات التلقائية" }).click();
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "التنزيل متوقف",
  );
  const before = shellFetches;
  replacement = true;
  const failed = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await reg.update();
    const sw = reg.installing;
    if (sw)
      await new Promise((r) => {
        if (sw.state === "redundant") r();
        else
          sw.onstatechange = () => {
            if (sw.state === "redundant") r();
          };
      });
    return !reg.waiting;
  });
  assert.equal(failed, true);
  assert.equal(shellFetches, before);
  assert.equal(await idb(page, "personal", "paused"), true);
  await page.getByRole("button", { name: /^(استئناف|التحقق من التحديثات)$/ }).click();
  await page.waitForFunction(
    async () => !!(await navigator.serviceWorker.ready).waiting,
  );
  assert.ok(await page.evaluate(() => !window.originalAudio.paused));
  assert.ok(requests.every((url) => url.startsWith(origin + "/")));
  assert.equal(await idb(page, "personal", "paused"), false);
  metrics.objectFetches = contentFetches;
  if (process.env.WEB_LOCKS) assert.equal(contentFetches, 1);
  for (const station of corpus.stations) {
    const name = "radio/" + station.slug + "/index.html";
    assert.ok(files.has(name));
    assert.match(
      fs.readFileSync(path.join(build, name), "utf8"),
      /<h1[^>]*>[^<]+<\/h1>/,
    );
  }
  metrics.stationRoutes = corpus.stations.length;
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  const responses = [];
  cdp.on("Network.responseReceived", ({ response }) => {
    const url = new URL(response.url);
    if (url.search === "?cache-probe")
      responses.push([url.pathname, response.fromServiceWorker]);
  });
  await page.evaluate(async () => {
    for (const [url, method] of [
      ["/admin/", "GET"],
      ["/api/private/", "GET"],
      ["/", "POST"],
    ])
      await (await fetch(url + "?cache-probe", { method })).arrayBuffer();
  });
  await cdp.detach();
  assert.deepEqual(
    responses.map(([pathname]) => pathname),
    ["/admin/", "/api/private/", "/"],
  );
  assert.ok(responses.every(([, handled]) => !handled));
  // Stop the origin and start a new Chromium process against the same profile.
  await ctx.close();
  await new Promise((r) => server.close(r));
  metrics.coldStartsMs = [];
  for (let i = 0; i < (neutral ? 3 : 30); i++) {
    const launch = performance.now();
    ctx = await start();
    const p = await ctx.newPage();
    await p.goto(origin + (neutral ? "/المكتبة/" : "/verses/mushaf/#page=1"));
    await ready(p);
    if (!neutral) await p.locator("#S1V1").waitFor({ state: "attached" });
    metrics.coldStartsMs.push(performance.now() - launch);
    assert.equal(await idb(p, "personal", "theme"), "dark");
    if (i === 0 && corpus.stations.length) {
      const station = corpus.stations.find((s) => /[^\x00-\x7F]/.test(s.slug));
      await p.goto(origin + "/radio/" + encodeURIComponent(station.slug) + "/");
      assert.equal(await p.locator("h1").textContent(), station.name);
    }
    if (i === 1) {
      await p.getByRole("button", { name: "تشغيل الصوت" }).click();
      await p.waitForFunction(
        () => document.querySelector("audio").currentTime > 0.02,
      );
      await p.getByRole("button", { name: "إيقاف الصوت" }).click();
      assert.ok(await p.locator("audio").evaluate((a) => a.paused));
      if (!neutral) {
        const target = corpus.verses.find((v) => v.page === 2);
        await p.goto(origin + "/verses/mushaf/#page=2");
        await p.getByRole("heading", { name: "صفحة 2" }).waitFor();
        assert.equal(
          await p.locator(".mushaf-verse-text").first().textContent(),
          target.verse,
        );
      }
    }
    if (neutral && i === 2) {
      await p.evaluate(async () => {
        for (const name of await caches.keys())
          if (name.startsWith("fathaker-shell-"))
            await (await caches.open(name)).delete("/radio/");
      });
      await ctx.setOffline(true);
      await p.reload();
      await p
        .waitForFunction(
          () =>
            document.querySelector("#status")?.textContent.includes("إصلاح"),
          null,
          { timeout: 8000 },
        )
        .catch(async (e) => {
          console.error(
            "Eviction state",
            await p.evaluate(async () => ({
              state: document.querySelector("#status")?.outerHTML,
              online: navigator.onLine,
              cacheNames: await caches.keys(),
              controlled: !!navigator.serviceWorker.controller,
            })),
          );
          throw e;
        });
      assert.equal(
        await p.locator("#status").getAttribute("data-ready"),
        "false",
      );
    }
    await ctx.close();
  }
  console.log(JSON.stringify(metrics));
} finally {
  await ctx.close();
  if (server.listening) await new Promise((r) => server.close(r));
  fs.rmSync(testDir, { recursive: true, force: true });
}
