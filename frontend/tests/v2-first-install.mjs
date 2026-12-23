#!/usr/bin/env node
/**
 * Phase 6E.0B-R1 (H6.4): first installation in real Chromium from a signed channel and from a direct
 * manifest, using the shipped installer, service worker and empty browser storage.
 *
 * Builds neutral synthetic sites with ephemeral keys, so it needs no private content. Set
 * P5_PUBLISHED_REPO to repeat the first installs with an existing signed private release.
 * Run with `npm run test:first-install` after `npx --no-install playwright install chromium`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";
import { assertBuilt, buildSite, cleanCheckout } from "./support/disposable-build.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { buildSyntheticRepo, makeEd25519Key } from "./support/synthetic-release.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
const REAL_REPO = process.env.P5_PUBLISHED_REPO;

let tmp;
let browser;
const sites = {};

before(async () => {
  tmp = createDisposableDir("fathaker-install-");
  const key = makeEd25519Key("syn-private-k1", "private_development");
  const limited = makeEd25519Key("syn-limited-k1", "private_development", "active", { maxChannelSequence: 9 });
  const productionKey = makeEd25519Key("syn-prod-k1");
  const roots = [key.trustRoot, limited.trustRoot, productionKey.trustRoot];
  const release = (releaseId, channelSequence, signer = key) =>
    buildSyntheticRepo(tmp, { trustDomain: "private_development", publicationMode: "private_development", channelName: "private-dev", releaseId, channelSequence, signingKeys: [signer] });
  const r1 = release("syn-r1", 1);
  const r2 = release("syn-r2", 2);
  const r3 = release("syn-r3", 3);
  const production = buildSyntheticRepo(tmp, { signingKeys: [productionKey], releaseId: "syn-p1" });
  sites.contentSignedByLimitedKey = release("syn-r1", 1, limited).repoDir;
  sites.content = r1.repoDir;

  const jobs = [
    ["channel1", { repo: r1.repoDir, entry: r1.channelRel }],
    ["direct1", { repo: r1.repoDir, entry: r1.manifestRel }],
    ["channel2", { repo: r2.repoDir, entry: r2.channelRel }],
    ["direct3", { repo: r3.repoDir, entry: r3.manifestRel }],
    // Downloads its library. Nothing is verified at build time, so only the client can refuse it.
    ["remoteDirect1", { repo: tmp, entry: r1.manifestRel, bundle: false }],
    ["productionChannel", { repo: production.repoDir, entry: production.channelRel, mode: "production" }],
    ["productionDirect", { repo: production.repoDir, entry: production.manifestRel, mode: "production" }],
    ...(REAL_REPO
      ? [
          ["realChannel", { repo: REAL_REPO, entry: "channels/private-dev.json", roots: undefined }],
          ["realDirect", { repo: REAL_REPO, entry: "releases/2026-12-10-p5-r1/manifest.json", roots: undefined }],
        ]
      : []),
  ];
  // Four checkouts, each building one site at a time.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      const frontend = cleanCheckout(tmp);
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const [name, options] = job;
        sites[name] = path.join(tmp, "sites", name);
        assertBuilt(await buildSite(frontend, { out: sites[name], mode: "private_development", roots, ...options }));
      }
    }),
  );
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  removeDisposableDir(tmp);
});

/** One origin with its own empty browser profile. `site` and `content` can change, like a deployment. */
async function visit(t, site, { content, tampered = {} } = {}) {
  const origin = { site, content, tampered: new Map(Object.entries(tampered)), requests: [] };
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://localhost").pathname).slice(1);
    origin.requests.push(rel);
    const root = rel.startsWith("content-v2/") && origin.content ? origin.content : origin.site;
    let file = path.join(root, root === origin.content ? rel.slice("content-v2/".length) : rel);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file)) return void res.writeHead(404).end();
    const bytes = fs.readFileSync(file);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(origin.tampered.get(rel)?.(bytes) ?? bytes);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const context = await browser.newContext({ locale: "ar" });
  t.after(async () => {
    await context.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const page = await context.newPage();
  const url = `http://127.0.0.1:${server.address().port}/`;
  // Ready and verified, or stopped by a failure. `phase` alone turns ready before the final check.
  const settle = async () => {
    await page.waitForFunction(
      () => {
        const { ready, phase } = document.querySelector("#status")?.dataset ?? {};
        return ready === "true" || phase === "recovery" || phase === "interrupted";
      },
      null,
      { timeout: 30_000 },
    );
    return page.evaluate(() => {
      const status = document.querySelector("#status");
      const state = window.__FATHAKER_V2_PRODUCT__?.getInstallState();
      return { phase: status.dataset.phase, ready: status.dataset.ready, release: status.dataset.version, state: state?.state, error: state?.lastError };
    });
  };
  await page.goto(url);
  return { origin, context, page, url, settle };
}

const storage = (page, database = "fathaker-product-v2") =>
  page.evaluate(async (name) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = (store, method, ...args) =>
      new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store)[method](...args);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    try {
      const keys = await read("meta", "getAllKeys");
      const trustKey = keys.find((key) => String(key).startsWith("channelTrustState:"));
      return {
        active: (await read("meta", "get", "activeReleaseId")) ?? null,
        releases: (await read("releases", "getAllKeys")).sort(),
        packs: await read("packs", "count"),
        trust: trustKey ? [trustKey, (await read("meta", "get", trustKey)).highWaterChannelSequence] : null,
      };
    } finally {
      db.close();
    }
  }, database);

/** A new version of the app over the same storage, as when an installed APK is updated. */
async function replaceApp({ origin, page, url }, site) {
  await page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
    for (const name of await caches.keys()) if (name.includes("-shell-")) await caches.delete(name);
  });
  origin.site = site;
  await page.goto("about:blank");
  await page.goto(url);
}

async function restartOffline({ context, page, origin, settle }) {
  await context.setOffline(true);
  origin.requests.length = 0;
  await page.reload();
  const status = await settle();
  assert.deepEqual(origin.requests, [], "an offline restart must not reach the server");
  return status;
}

describe("first installation with empty storage", { concurrency: 3 }, () => {
  for (const [label, siteName, release, trust, database] of [
    ["signed channel", "channel1", "syn-r1", ["channelTrustState:private-dev", 1]],
    ["direct manifest", "direct1", "syn-r1", null],
    ["signed channel, production client", "productionChannel", "syn-p1", ["channelTrustState:public", 1], "fathaker-product-pub-v2"],
    ["direct manifest, production client", "productionDirect", "syn-p1", null, "fathaker-product-pub-v2"],
    ...(REAL_REPO
      ? [
          ["existing private release, signed channel", "realChannel", "2026-12-10-p5-r1", ["channelTrustState:private-dev", 1]],
          ["existing private release, direct manifest", "realDirect", "2026-12-10-p5-r1", null],
        ]
      : []),
  ]) {
    test(label, async (t) => {
      const app = await visit(t, sites[siteName]);
      const installed = await app.settle();
      assert.deepEqual([installed.phase, installed.ready, installed.release], ["ready", "true", release], JSON.stringify(installed));
      const stored = await storage(app.page, database);
      assert.deepEqual([stored.active, stored.releases, stored.packs, stored.trust], [release, [release], 9, trust]);
      const contentRequests = new Set(app.origin.requests.filter((rel) => /^content-v2\/(?:channels|releases)\//.test(rel)));
      const manifest = `content-v2/releases/${release}/manifest`;
      const channel = `content-v2/channels/${trust ? trust[0].split(":")[1] : ""}`;
      assert.deepEqual(contentRequests, new Set([...(trust ? [`${channel}.json`, `${channel}.sig.json`] : []), `${manifest}.json`, `${manifest}.sig.json`]));

      const restarted = await restartOffline(app);
      assert.deepEqual([restarted.phase, restarted.ready, restarted.release], ["ready", "true", release], JSON.stringify(restarted));
      await app.page.goto(`${app.url}radio/`);
      await app.page.getByText(siteName.startsWith("real") ? /إذاعة/ : "إذاعة اختبار").first().waitFor();
    });
  }
});

describe("direct manifest failures and changes of entry type", { concurrency: 3 }, () => {
  test("a tampered manifest is refused, and the untouched one then installs", async (t) => {
    const app = await visit(t, sites.remoteDirect1, {
      content: sites.content,
      // Still canonical JSON, so only the signed digest can catch it.
      tampered: { "content-v2/releases/syn-r1/manifest.json": (bytes) => Buffer.from(bytes.toString().replace('"releaseSequence":1', '"releaseSequence":9')) },
    });
    const status = await app.settle();
    assert.deepEqual([status.phase, status.ready, status.release, status.state], ["recovery", "false", "", "verification_failed"]);
    assert.match(status.error, /Signed payloadSha256 mismatch/);
    const stored = await storage(app.page);
    assert.deepEqual([stored.active, stored.packs], [null, 0]);
    app.origin.tampered.clear();
    await app.page.reload();
    assert.deepEqual([(await app.settle()).ready, (await storage(app.page)).active], ["true", "syn-r1"]);
  });

  test("a sequence-limited key cannot authenticate a direct manifest", async (t) => {
    const app = await visit(t, sites.remoteDirect1, { content: sites.contentSignedByLimitedKey });
    const status = await app.settle();
    assert.deepEqual([status.phase, status.ready, status.release, status.state], ["recovery", "false", "", "verification_failed"]);
    assert.match(status.error, /signed only by keys limited to a channelSequence window\. Install it through a signed channel pointer/);
    const stored = await storage(app.page);
    assert.deepEqual([stored.active, stored.packs], [null, 0]);
    // The same release signed by a key without a window.
    app.origin.content = sites.content;
    await app.page.reload();
    assert.deepEqual([(await app.settle()).ready, (await storage(app.page)).active], ["true", "syn-r1"]);
  });

  test("a direct build cannot downgrade a channel install, but can update it and roll back", async (t) => {
    const app = await visit(t, sites.channel2);
    assert.equal((await app.settle()).release, "syn-r2");
    assert.deepEqual((await storage(app.page)).trust, ["channelTrustState:private-dev", 2]);

    await replaceApp(app, sites.direct1);
    await app.page.waitForFunction(() => /Rejected direct downgrade/.test(window.__FATHAKER_V2_PRODUCT__?.getInstallState().lastError ?? ""), null, { timeout: 30_000 });
    let stored = await storage(app.page);
    assert.deepEqual([stored.active, stored.releases], ["syn-r2", ["syn-r2"]]);

    await replaceApp(app, sites.direct3);
    await app.page.waitForFunction(() => document.querySelector("#status")?.dataset.version === "syn-r3", null, { timeout: 30_000 });
    stored = await storage(app.page);
    assert.deepEqual([stored.active, stored.releases, stored.trust], ["syn-r3", ["syn-r2", "syn-r3"], ["channelTrustState:private-dev", 2]]);

    await app.context.setOffline(true);
    assert.equal((await app.page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.rollback())).ok, true);
    assert.equal((await storage(app.page)).active, "syn-r2");
  });
});
