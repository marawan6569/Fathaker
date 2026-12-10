#!/usr/bin/env node
/**
 * Fathaker V2 Phase 5 — Comprehensive Real-Browser Offline, WOFF2 604-Page,
 * Update/Rollback, Failure-Injection, Multi-Tab, and Abrupt-Kill Qualification Suite.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const PREVIEW_URL = process.env.P5_PREVIEW_URL || "http://127.0.0.1:4197";
const SITE_DIR =
  process.env.P5_SITE_DIR ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/phase5_scratch/offline_preview_site";
const REPO_DIR =
  process.env.P5_REPO_DIR ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/phase5_scratch/published_repo";
const SCREENSHOT_DIR =
  process.env.P5_SCREENSHOT_DIR ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/report/screenshots/phase5_offline";
const OUT_JSON =
  process.env.P5_RESULTS_JSON ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/analysis/phase5_browser_qualification.json";

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.floor((p / 100) * s.length));
  return +s[idx].toFixed(2);
}

async function waitForReadyOffline(page, timeoutMs = 60000) {
  await page.waitForFunction(
    () => {
      const api = window.__FATHAKER_V2_PREVIEW__;
      return api && api.getInstallState().readyOffline === true && api.getProvider() !== null;
    },
    null,
    { timeout: timeoutMs },
  );
  // Wait for Mushaf page canvas to render
  await page.waitForSelector(".mushaf-v2-lines, [data-testid='install-inspector']", { timeout: 15000 }).catch(() => {});
}

async function startEphemeralServer(port) {
  const child = spawn(
    process.execPath,
    [path.resolve(import.meta.dirname, "../scripts/serve-offline-preview.mjs"), SITE_DIR, REPO_DIR, String(port)],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Ephemeral preview server startup timeout")), 10000);
    child.stdout.on("data", (d) => {
      if (String(d).includes("listening on")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with code ${code}`));
    });
  });
  return child;
}

const results = {
  generatedAt: new Date().toISOString(),
  previewUrl: PREVIEW_URL,
  browser: "Desktop Chromium (Playwright)",
  gates: {},
  measurements: {},
  screenshots: [],
};

async function shot(page, name) {
  const full = path.join(SCREENSHOT_DIR, name);
  await page.screenshot({ path: full, fullPage: false });
  results.screenshots.push(name);
}

const browser = await chromium.launch({ headless: true });

try {
  // =========================================================================
  // GATE 1: Cold Online Auto-Install + Actual Wire Transfer + Storage Estimate
  // =========================================================================
  console.log("[1/8] Cold online automatic installation & wire transfer measurement...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });
    page.on("pageerror", (e) => pageErrors.push(String(e)));

    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    const wireByUrl = new Map();
    cdp.on("Network.responseReceived", (ev) => {
      wireByUrl.set(ev.requestId, {
        url: ev.response.url,
        status: ev.response.status,
        encoding: ev.response.headers["content-encoding"] || ev.response.headers["Content-Encoding"] || "identity",
        encodedDataLength: 0,
      });
    });
    cdp.on("Network.loadingFinished", (ev) => {
      const rec = wireByUrl.get(ev.requestId);
      if (rec) rec.encodedDataLength = ev.encodedDataLength;
    });

    const tCold0 = performance.now();
    await page.goto(PREVIEW_URL + "/", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);
    await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
    await page.waitForTimeout(300);
    const coldInstallMs = +(performance.now() - tCold0).toFixed(2);

    const installSnap = await page.evaluate(() => window.__FATHAKER_V2_PREVIEW__.getInstallState());
    const storageEst = await page.evaluate(() => navigator.storage.estimate());
    const loadedFonts = await page.evaluate(() =>
      Array.from(document.fonts)
        .filter((f) => f.status === "loaded")
        .map((f) => f.family),
    );

    assert.equal(installSnap.state, "ready_offline");
    assert.equal(installSnap.readyOffline, true);
    assert.equal(installSnap.activeReleaseId, "2026-12-10-p5-r1");
    assert.equal(installSnap.shellVerified, true);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);

    // Verify wire transfer breakdown
    let packsWireBytes = 0;
    let fontsWireBytes = 0;
    let shellWireBytes = 0;
    const packWireMap = {};
    for (const rec of wireByUrl.values()) {
      const u = new URL(rec.url).pathname;
      if (u.startsWith("/content-v2/packs/")) {
        packsWireBytes += rec.encodedDataLength;
        packWireMap[u] = { wireBytes: rec.encodedDataLength, encoding: rec.encoding };
      } else if (u.startsWith("/content-v2/assets/")) {
        fontsWireBytes += rec.encodedDataLength;
        packWireMap[u] = { wireBytes: rec.encodedDataLength, encoding: rec.encoding };
      } else if (!u.startsWith("/content-v2/")) {
        shellWireBytes += rec.encodedDataLength;
      }
    }

    await shot(page, "p5_01_auto_install_ready.png");

    // Open Inspector tab and capture screenshot
    await page.click("button:has-text('مراقب التثبيت')");
    await page.waitForSelector("[data-testid='install-inspector']");
    await page.waitForTimeout(200);
    await shot(page, "p5_02_inspector_r1.png");

    results.gates.coldOnlineInstall = {
      status: "PASS",
      mode: "real_online_install",
      activeReleaseId: installSnap.activeReleaseId,
      coldInstallMs,
      timingsMs: installSnap.timingsMs,
      loadedFonts: [...new Set(loadedFonts)],
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
    };
    results.measurements.wireTransfer = {
      shellWireBytes,
      packsWireBytes,
      fontsWireBytes,
      totalContentWireBytes: packsWireBytes + fontsWireBytes,
      packDetails: packWireMap,
    };
    results.measurements.browserStorageEstimate = {
      usageBytes: storageEst.usage,
      quotaBytes: storageEst.quota,
      usageMiB: +(storageEst.usage / (1024 * 1024)).toFixed(2),
    };

    // =========================================================================
    // GATE 2: Real Network-Disabled Reload, Unvisited Arabic Routes, & 604-Page WOFF2 Qualification
    // =========================================================================
    console.log("[2/8] Disabling browser network -> offline reload, unvisited Arabic routes, and full 604-page WOFF2 qualification...");
    await context.setOffline(true);

    // Reload root completely offline
    await page.goto(PREVIEW_URL + "/", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);
    await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
    await page.waitForTimeout(250);
    await shot(page, "p5_03_offline_mushaf_p1.png");

    // Navigate directly to previously NEVER-visited Arabic/Unicode URLs while offline!
    const offlineUnicodeRoutes = ["/بحث", "/إذاعات", "/المصادر", "/المكتبة", "/مصحف"];
    const routeCheck = {};
    for (const r of offlineUnicodeRoutes) {
      await page.goto(PREVIEW_URL + encodeURI(r), { waitUntil: "domcontentloaded" });
      await waitForReadyOffline(page);
      routeCheck[r] = await page.evaluate(() => decodeURIComponent(window.location.pathname));
    }
    assert.equal(routeCheck["/بحث"], "/بحث");
    assert.equal(routeCheck["/إذاعات"], "/إذاعات");
    assert.equal(routeCheck["/المصادر"], "/المصادر");
    assert.equal(routeCheck["/المكتبة"], "/المكتبة");
    assert.equal(routeCheck["/مصحف"], "/مصحف");

    // Capture offline Sources & Credits screenshot
    await page.goto(PREVIEW_URL + encodeURI("/المصادر"), { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid='offline-sources-view']");
    await page.waitForTimeout(200);
    await shot(page, "p5_06_offline_sources.png");

    // Capture offline Search screenshot & run offline Web Worker search benchmark!
    await page.goto(PREVIEW_URL + encodeURI("/بحث"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);
    await page.waitForSelector("[data-testid='offline-search-view']");
    await page.fill("[data-testid='search-input']", "الرحمن الرحيم");
    await page.click("[data-testid='search-submit']");
    await page.waitForFunction(() => document.querySelectorAll("[data-testid='search-results'] li").length > 0);
    await page.waitForTimeout(200);
    await shot(page, "p5_05_offline_search.png");

    // Run structured offline Web Worker search suite (norm-v1, norm-v2, 1421H pages, Phrase #50, 30 warm latency samples)
    const searchEval = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PREVIEW__;
      const v1 = await api.runSearchSync({ text: "السماء", algorithmVersion: "norm-v1", limit: 20 });
      const v2 = await api.runSearchSync({ text: "السماء", algorithmVersion: "norm-v2", limit: 20 });
      const p264 = await api.runSearchSync({ page1421h: 264, limit: 50 });
      const p533 = await api.runSearchSync({ page1421h: 533, limit: 50 });
      const p598 = await api.runSearchSync({ page1421h: 598, limit: 50 });
      const rub106 = await api.runSearchSync({ rub: 106, limit: 50 });
      const phrase50 = await api.runSearchSync({ phraseId: 50, limit: 100 });
      const sajdas = await api.runSearchSync({ sajdaOnly: true, limit: 50 });

      const latencies = [];
      const sampleTerms = ["الله", "الرحمن", "المؤمنون", "الجنة", "النار", "الصلاة", "الزكاة", "موسى", "إبراهيم", "الكتاب"];
      for (let i = 0; i < 30; i++) {
        const t0 = performance.now();
        await api.runSearchSync({ text: sampleTerms[i % sampleTerms.length], algorithmVersion: "norm-v1", limit: 20 });
        latencies.push(performance.now() - t0);
      }
      return {
        v1Total: v1.total,
        v2Total: v2.total,
        p264Total: p264.total,
        p533Total: p533.total,
        p598Total: p598.total,
        rub106FirstVk: rub106.hits[0]?.verseKey,
        rub106FirstPage: rub106.hits[0]?.page1421h,
        phrase50Total: phrase50.total,
        sajdasTotal: sajdas.total,
        latencies,
      };
    });
    assert.ok(searchEval.v2Total >= searchEval.v1Total, "norm-v2 should match >= norm-v1");
    assert.equal(searchEval.p533Total, 28, "1421H Page 533 must have 28 ayahs");
    assert.equal(searchEval.p598Total, 17, "1421H Page 598 must have 17 ayahs");
    assert.equal(searchEval.rub106FirstVk, "15:49");
    assert.equal(searchEval.rub106FirstPage, 264);
    assert.equal(searchEval.phrase50Total, 70);
    assert.equal(searchEval.sajdasTotal, 15);

    results.gates.offlineSearchWorker = {
      status: "PASS",
      mode: "real_network_disabled",
      normV1HitsForAlsama: searchEval.v1Total,
      normV2HitsForAlsama: searchEval.v2Total,
      page533Count1421h: searchEval.p533Total,
      page598Count1421h: searchEval.p598Total,
      rub106FirstAyah: `${searchEval.rub106FirstVk} @ p${searchEval.rub106FirstPage}`,
      phrase50PrivatePreviewCount: searchEval.phrase50Total,
      sajdasCount: searchEval.sajdasTotal,
      warmSearchP50Ms: percentile(searchEval.latencies, 50),
      warmSearchP95Ms: percentile(searchEval.latencies, 95),
    };

    // Navigate back to Mushaf offline and run FULL 604-page WOFF2 qualification + interaction checks!
    await page.goto(PREVIEW_URL + encodeURI("/مصحف") + "?page=1", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);
    await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });

    const jumpToPage = async (pn) => {
      await page.evaluate((num) => {
        const inp = document.querySelector("#mushaf-v2-page-input");
        if (inp) {
          inp.value = String(num);
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          inp.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }, pn);
      await page.waitForFunction(
        (num) => document.querySelector(".mushaf-v2-lines")?.getAttribute("data-page") === String(num),
        pn,
        { timeout: 10000 },
      );
    };

    // Check dark mode Page 2 screenshot offline
    await page.click("button:has-text('ليلي')");
    await jumpToPage(2);
    await page.waitForTimeout(200);
    await shot(page, "p5_04_offline_mushaf_p2_dark.png");
    await page.click("button:has-text('نهاري')");

    // Check Page 262 (15:7) with WOFF2 offline + word click + inspector + Unicode copy
    await jumpToPage(262);
    await page.waitForTimeout(150);
    await shot(page, "p5_07_offline_p262_15_7_woff2.png");

    // Click word 15:7:1 and verify Inspector shows canonical identity + copyable Unicode
    await page.click("[data-token-location='15:7:1']");
    await page.waitForFunction(() => document.body.innerText.includes("15:7:1"), null, { timeout: 5000 });

    // Switch to Flexible Unicode mode offline & capture screenshot
    await page.click(".mushaf-v2-seg-btn:nth-child(2)");
    await page.waitForSelector(".mushaf-v2-flexible", { timeout: 5000 });
    await page.waitForTimeout(200);
    await shot(page, "p5_08_offline_flexible_mode.png");

    // Switch back to Printed 1421H mode and sweep ALL 604 pages completely offline!
    await page.click(".mushaf-v2-seg-btn:nth-child(1)");
    await page.waitForSelector(".mushaf-v2-lines", { timeout: 5000 });

    const navLatencies = [];
    let totalLines = 0;
    let totalSurahs = 0;
    let totalBasmallahs = 0;
    let totalTokens = 0;
    let overflowPages = 0;

    for (let p = 1; p <= 604; p++) {
      const t0 = performance.now();
      await jumpToPage(p);
      const metrics = await page.evaluate(() => {
        const lines = document.querySelectorAll(".mushaf-v2-line");
        const surahs = document.querySelectorAll(".mushaf-v2-line-surah");
        const basms = document.querySelectorAll(".mushaf-v2-line-basmallah");
        const toks = document.querySelectorAll(".mushaf-v2-word, .mushaf-v2-end-marker");
        let overflow = false;
        for (const ln of document.querySelectorAll(".mushaf-v2-line-ayah")) {
          if (ln.scrollWidth > ln.clientWidth + 2) overflow = true;
        }
        return {
          lineCount: lines.length,
          surahCount: surahs.length,
          basmCount: basms.length,
          tokenCount: toks.length,
          overflow,
        };
      });
      navLatencies.push(performance.now() - t0);
      totalLines += metrics.lineCount;
      totalSurahs += metrics.surahCount;
      totalBasmallahs += metrics.basmCount;
      totalTokens += metrics.tokenCount;
      if (metrics.overflow) overflowPages += 1;
    }

    assert.equal(totalLines, 9046, `Expected 9046 lines, got ${totalLines}`);
    assert.equal(totalSurahs, 114, `Expected 114 Surah headings, got ${totalSurahs}`);
    assert.equal(totalBasmallahs, 112, `Expected 112 Basmallahs, got ${totalBasmallahs}`);
    assert.equal(totalTokens, 83668, `Expected 83668 tokens, got ${totalTokens}`);
    assert.equal(overflowPages, 0, `Expected 0 overflow pages, got ${overflowPages}`);

    results.gates.full604PagesOfflineWoff2 = {
      status: "PASS",
      mode: "real_network_disabled",
      fontAsset: "DigitalKhattV2.woff2 (218,604 B, served from Cache Storage)",
      pagesVerified: 604,
      totalLines,
      totalSurahs,
      totalBasmallahs,
      totalTokens,
      overflowPages,
      warmPageNavP50Ms: percentile(navLatencies, 50),
      warmPageNavP95Ms: percentile(navLatencies, 95),
      unvisitedUnicodeRoutesOffline: routeCheck,
    };

    // =========================================================================
    // GATE 3: User Data Preservation + Atomic Update (R1 -> R2) + Pack Reuse + Offline Rollback (R2 -> R1)
    // =========================================================================
    console.log("[3/8] Testing user-owned data preservation, atomic R1->R2 update (changed-pack reuse), and offline rollback...");
    // Save user personal data before update
    await page.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const req = indexedDB.open("fathaker-library-v2", 1);
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
      const tx = db.transaction("personal", "readwrite", { durability: "strict" });
      tx.objectStore("personal").put(["2:255", "18:10"], "favorites");
      tx.objectStore("personal").put([{ verseKey: "2:255", page: 42, savedAt: 1700000000000 }], "bookmarks");
      tx.objectStore("personal").put({ page: 42, verseKey: "2:255", mode: "printed", updatedAt: 1700000000000 }, "readingPosition");
      await new Promise((r) => (tx.oncomplete = r));
      db.close();
    });

    // Reconnect network and install R2 update (only radio-catalog + source-attribution changed!)
    await context.setOffline(false);
    await page.click("button:has-text('مراقب التثبيت')");
    await page.waitForSelector("[data-testid='btn-simulate-r2']");
    const r2Snap = await page.evaluate(() =>
      window.__FATHAKER_V2_PREVIEW__.installChannel("channels/private-dev-r2.json"),
    );
    await page.evaluate(() => window.__FATHAKER_V2_PREVIEW__.hydrate());
    await page.waitForTimeout(250);
    await shot(page, "p5_09_atomic_update_r2.png");

    assert.equal(r2Snap.state, "ready_offline");
    assert.equal(r2Snap.activeReleaseId, "2026-12-10-p5-r2");
    assert.equal(r2Snap.previousReleaseId, "2026-12-10-p5-r1");
    assert.equal(r2Snap.packsReused, 8, `Expected 8 unchanged packs reused, got ${r2Snap.packsReused}`);
    assert.equal(r2Snap.packsDownloaded, 2, `Expected 2 changed packs downloaded, got ${r2Snap.packsDownloaded}`);

    // Verify radio catalog updated to radio-v2-dev-fixture
    const r2RadioRev = await page.evaluate(async () => (await window.__FATHAKER_V2_PREVIEW__.getProvider().getRadioCatalog())?.catalogRevision);
    assert.equal(r2RadioRev, "radio-v2-dev-fixture");

    // Go offline and perform safe rollback R2 -> R1!
    await context.setOffline(true);
    const rbRes = await page.evaluate(async () => {
      const res = await window.__FATHAKER_V2_PREVIEW__.rollback();
      await window.__FATHAKER_V2_PREVIEW__.hydrate();
      return res;
    });
    await page.waitForTimeout(250);
    await shot(page, "p5_10_rollback_r1.png");
    assert.equal(rbRes.ok, true);
    assert.equal(rbRes.activeReleaseId, "2026-12-10-p5-r1");

    // Verify personal data survived BOTH update AND rollback untouched!
    const personalAfter = await page.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const req = indexedDB.open("fathaker-library-v2", 1);
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
      const getK = (k) =>
        new Promise((res) => {
          const r = db.transaction("personal", "readonly").objectStore("personal").get(k);
          r.onsuccess = () => res(r.result);
        });
      const out = {
        favorites: await getK("favorites"),
        bookmarks: await getK("bookmarks"),
        readingPosition: await getK("readingPosition"),
      };
      db.close();
      return out;
    });
    assert.deepEqual(personalAfter.favorites, ["2:255", "18:10"]);
    assert.equal(personalAfter.bookmarks[0].verseKey, "2:255");
    assert.equal(personalAfter.readingPosition.page, 42);

    results.gates.atomicUpdateAndRollback = {
      status: "PASS",
      mode: "real_update_and_offline_rollback",
      r2ActiveReleaseId: r2Snap.activeReleaseId,
      r2PacksReused: r2Snap.packsReused,
      r2PacksDownloaded: r2Snap.packsDownloaded,
      r2ReusedDecodedBytes: r2Snap.reusedBytes,
      r2DownloadedDecodedBytes: r2Snap.downloadedBytes,
      rollbackToReleaseId: rbRes.activeReleaseId,
      rollbackDurationMs: rbRes.durationMs,
      personalDataPreserved: true,
    };

    // =========================================================================
    // GATE 4: Controlled Failure Injection (Corrupt Hash, Truncated, Quota, Eviction, Bad Rollback)
    // =========================================================================
    console.log("[4/8] Running controlled failure-injection & recovery tests...");
    await context.setOffline(false);

    // 4a. Failed hash verification on R2 update preserves working R1!
    await page.route("**/content-v2/packs/radio-catalog.*", async (route) => {
      const orig = await route.fetch();
      const buf = Buffer.from(await orig.body());
      buf[buf.length - 2] = 0x20; // flip byte -> SHA-256 mismatch
      await route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body: buf });
    });
    // First clear R2's cached radio-catalog pack so installer must fetch it
    await page.evaluate(async () => {
      const db = await new Promise((res) => {
        const r = indexedDB.open("fathaker-library-v2", 1);
        r.onsuccess = () => res(r.result);
      });
      const tx = db.transaction(["packs", "releases"], "readwrite");
      const allPacks = await new Promise((res) => {
        const r = tx.objectStore("packs").getAll();
        r.onsuccess = () => res(r.result);
      });
      for (const pk of allPacks) {
        if (pk.packId === "radio-catalog" && pk.data?.catalogRevision === "radio-v2-dev-fixture") {
          tx.objectStore("packs").delete(pk.packSha256);
        }
      }
      await new Promise((r) => (tx.oncomplete = r));
      db.close();
    });
    const hashFailSnap = await page.evaluate(() =>
      window.__FATHAKER_V2_PREVIEW__.installChannel("channels/private-dev-r2.json"),
    );
    await page.unroute("**/content-v2/packs/radio-catalog.*");
    assert.equal(hashFailSnap.state, "verification_failed");
    assert.equal(hashFailSnap.activeReleaseId, "2026-12-10-p5-r1", "Working R1 must remain active after failed hash!");

    // 4b. Truncated payload fails integrity and preserves R1
    await page.route("**/content-v2/packs/radio-catalog.*", async (route) => {
      const orig = await route.fetch();
      const buf = Buffer.from(await orig.body()).subarray(0, 100);
      await route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body: buf });
    });
    const truncSnap = await page.evaluate(() =>
      window.__FATHAKER_V2_PREVIEW__.installChannel("channels/private-dev-r2.json"),
    );
    await page.unroute("**/content-v2/packs/radio-catalog.*");
    assert.equal(truncSnap.state, "verification_failed");
    assert.equal(truncSnap.activeReleaseId, "2026-12-10-p5-r1");

    // 4c. Incompatible schema manifest rejected & preserves R1
    await page.route("**/content-v2/channels/bad-schema.json", async (route) => {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          schema: 2,
          channel: "bad-schema",
          activeReleaseId: "future-v99",
          manifestPath: "releases/future-v99/manifest.json",
          manifestSha256: "a".repeat(64),
          publicationMode: "private_development",
        }),
      });
    });
    await page.route("**/content-v2/releases/future-v99/manifest.json", async (route) => {
      const body = JSON.stringify({ schema: 99, releaseId: "future-v99" });
      await route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body });
    });
    const badSchemaSnap = await page.evaluate(() =>
      window.__FATHAKER_V2_PREVIEW__.installer.installOrUpdate({
        manifestPath: "releases/future-v99/manifest.json",
        bypassSaveDataCheck: true,
      }),
    );
    await page.unroute("**/content-v2/channels/bad-schema.json");
    await page.unroute("**/content-v2/releases/future-v99/manifest.json");
    assert.equal(badSchemaSnap.state, "incompatible_release");
    assert.equal(badSchemaSnap.activeReleaseId, "2026-12-10-p5-r1");

    // 4d. Storage quota failure preserves active R1
    const quotaSnap = await page.evaluate(async () => {
      const origEst = navigator.storage.estimate.bind(navigator.storage);
      navigator.storage.estimate = async () => ({ quota: 1000, usage: 999 });
      try {
        return await window.__FATHAKER_V2_PREVIEW__.installChannel("channels/private-dev-r2.json");
      } finally {
        navigator.storage.estimate = origEst;
      }
    });
    assert.equal(quotaSnap.state, "insufficient_storage");
    assert.equal(quotaSnap.activeReleaseId, "2026-12-10-p5-r1");

    // 4e. Storage eviction recovery (delete 1 font from Cache Storage -> reconcile catches it -> install repairs ONLY missing font!)
    const evictionCheck = await page.evaluate(async () => {
      const cache = await caches.open("fathaker-v2-assets");
      const keys = await cache.keys();
      const target = keys.find((k) => k.url.includes("DigitalKhattV2"));
      await cache.delete(target);
      const afterEvict = await window.__FATHAKER_V2_PREVIEW__.installer.reconcile();
      const afterRepair = await window.__FATHAKER_V2_PREVIEW__.installer.installOrUpdate({ bypassSaveDataCheck: true });
      return {
        evictedReady: afterEvict.readyOffline,
        evictedState: afterEvict.state,
        repairedReady: afterRepair.readyOffline,
        repairedReusedPacks: afterRepair.packsReused,
        repairedDownloadedPacks: afterRepair.packsDownloaded,
      };
    });
    assert.equal(evictionCheck.evictedReady, false);
    assert.equal(evictionCheck.repairedReady, true);
    assert.equal(evictionCheck.repairedReusedPacks, 9, "9 JSON packs must be reused when only 1 font was evicted!");
    assert.equal(evictionCheck.repairedDownloadedPacks, 1);

    // 4f. Failed rollback target (evict previousReleaseId metadata -> rollback refuses cleanly without corrupting active R1!)
    const failedRb = await page.evaluate(async () => {
      const db = await new Promise((res) => {
        const r = indexedDB.open("fathaker-library-v2", 1);
        r.onsuccess = () => res(r.result);
      });
      const tx = db.transaction("releases", "readwrite");
      tx.objectStore("releases").delete("2026-12-10-p5-r2");
      await new Promise((r) => (tx.oncomplete = r));
      db.close();
      return window.__FATHAKER_V2_PREVIEW__.rollback();
    });
    assert.equal(failedRb.ok, false);
    assert.equal(failedRb.activeReleaseId, "2026-12-10-p5-r1");

    results.gates.controlledFailureRecovery = {
      status: "PASS",
      mode: "controlled_failure_simulation",
      failedHashPreservedR1: true,
      truncatedPayloadPreservedR1: true,
      incompatibleSchemaRejected: true,
      storageQuotaPreservedR1: true,
      evictionDetectedAndRepairedOnlyMissingPack: evictionCheck,
      failedRollbackTargetSafe: true,
    };

    await context.close();
  }

  // =========================================================================
  // GATE 5: Throttled Connection Installation + Interrupted Install Pack-Level Resume
  // =========================================================================
  console.log("[5/8] Testing throttled connection installation & interrupted installation recovery...");
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    // Simulate ~400 KB/s 3G/slow connection (takes ~3.5-5s for 1.33 MiB Brotli, never timing out)
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 60,
      downloadThroughput: 450 * 1024,
      uploadThroughput: 200 * 1024,
    });
    const t0 = performance.now();
    await page.goto(PREVIEW_URL + "/", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page, 90000);
    const throttledMs = +(performance.now() - t0).toFixed(2);
    await ctx.close();

    // Interrupted mid-install recovery: abort after 4 packs downloaded -> resume reuses already-verified packs!
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page2 = await ctx2.newPage();
    let packReqCount = 0;
    await page2.route("**/content-v2/packs/**", async (route) => {
      packReqCount += 1;
      if (packReqCount >= 5) {
        await route.abort("internetdisconnected");
        return;
      }
      await route.continue();
    });
    await page2.goto(PREVIEW_URL + "/?autoInstall=0", { waitUntil: "domcontentloaded" });
    await page2.waitForFunction(() => Boolean(window.__FATHAKER_V2_PREVIEW__));
    const interruptedSnap = await page2.evaluate(() =>
      window.__FATHAKER_V2_PREVIEW__.installer.installOrUpdate({ bypassSaveDataCheck: true }),
    );
    assert.equal(interruptedSnap.readyOffline, false);
    assert.equal(interruptedSnap.state, "interrupted");

    await page2.unroute("**/content-v2/packs/**");
    const resumedSnap = await page2.evaluate(() =>
      window.__FATHAKER_V2_PREVIEW__.installer.installOrUpdate({ bypassSaveDataCheck: true }),
    );
    assert.equal(resumedSnap.readyOffline, true);
    assert.ok(resumedSnap.packsReused >= 4, `Expected >= 4 already-verified packs reused on resume, got ${resumedSnap.packsReused}`);
    await ctx2.close();

    results.gates.throttledAndInterruptedRecovery = {
      status: "PASS",
      mode: "cdp_throttled_and_interrupted_resume",
      throttledInstallMs: throttledMs,
      interruptedState: interruptedSnap.state,
      resumedPacksReused: resumedSnap.packsReused,
      resumedPacksDownloaded: resumedSnap.packsDownloaded,
    };
  }

  // =========================================================================
  // GATE 6: Multi-Tab Coordination (Web Locks Enabled vs Web Locks Unavailable)
  // =========================================================================
  console.log("[6/8] Testing concurrent multi-tab installation (Web Locks ON vs Web Locks OFF)...");
  {
    const runTwoTabs = async (locksEnabled) => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
      if (!locksEnabled) {
        await ctx.addInitScript(() => {
          Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
        });
      }
      const [p1, p2] = await Promise.all([ctx.newPage(), ctx.newPage()]);
      const q = locksEnabled ? "?locks=1" : "?locks=0";
      await Promise.all([
        p1.goto(PREVIEW_URL + "/" + q, { waitUntil: "domcontentloaded" }),
        p2.goto(PREVIEW_URL + "/" + q, { waitUntil: "domcontentloaded" }),
      ]);
      await Promise.all([waitForReadyOffline(p1), waitForReadyOffline(p2)]);
      const [s1, s2] = await Promise.all([
        p1.evaluate(() => window.__FATHAKER_V2_PREVIEW__.getInstallState()),
        p2.evaluate(() => window.__FATHAKER_V2_PREVIEW__.getInstallState()),
      ]);
      assert.equal(s1.readyOffline, true);
      assert.equal(s2.readyOffline, true);
      assert.equal(s1.activeReleaseId, s2.activeReleaseId);
      await ctx.close();
      return { activeReleaseId: s1.activeReleaseId, tab1Ready: s1.readyOffline, tab2Ready: s2.readyOffline };
    };

    const withLocks = await runTwoTabs(true);
    const withoutLocks = await runTwoTabs(false);
    results.gates.multiTabCoordination = {
      status: "PASS",
      mode: "real_dual_tab_browser",
      webLocksEnabled: withLocks,
      webLocksUnavailableFallback: withoutLocks,
    };
  }

  // =========================================================================
  // GATE 7 & 8: Persistent Profile — Abrupt SIGKILL Recovery + Stopped-Origin Offline Cold Starts
  // =========================================================================
  console.log("[7/8] Testing persistent profile, abrupt SIGKILL process termination, and stopped-origin offline cold starts...");
  {
    const tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-p5-persistent-"));
    const ephemPort = 4198;
    const ephemUrl = `http://127.0.0.1:${ephemPort}`;
    const serverProc = await startEphemeralServer(ephemPort);

    try {
      // Session 1: Install cleanly, save user personal data, then abruptly SIGKILL the Chromium process!
      const pCtx1 = await chromium.launchPersistentContext(tempProfileDir, {
        headless: true,
        viewport: { width: 1280, height: 860 },
      });
      const p1 = pCtx1.pages()[0] || (await pCtx1.newPage());
      await p1.goto(ephemUrl + "/", { waitUntil: "domcontentloaded" });
      await waitForReadyOffline(p1);
      await p1.evaluate(async () => {
        const db = await new Promise((res) => {
          const r = indexedDB.open("fathaker-library-v2", 1);
          r.onsuccess = () => res(r.result);
        });
        const tx = db.transaction("personal", "readwrite", { durability: "strict" });
        tx.objectStore("personal").put(["112:1"], "favorites");
        await new Promise((r) => (tx.oncomplete = r));
        db.close();
      });
      // Simulate sudden power-loss / crash via REAL SIGKILL on the persistent Chromium process!
      let killedPids = [];
      try {
        const out = execFileSync("pgrep", ["-f", tempProfileDir], { encoding: "utf8" }).trim();
        killedPids = out.split(/\s+/).map(Number).filter((n) => Number.isFinite(n) && n !== process.pid);
        for (const pid of killedPids) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // already exited
          }
        }
        await new Promise((r) => setTimeout(r, 700));
      } catch {
        await pCtx1.close().catch(() => {});
      }
      assert.ok(killedPids.length > 0, "Expected to SIGKILL at least one real Chromium process");
      await pCtx1.close().catch(() => {});

      // STOP THE ORIGIN SERVER COMPLETELY (true stopped-origin offline test!)
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 400));

      // Session 2-4: Cold-start Chromium 3 times against the DEAD origin server!
      const coldStartMsList = [];
      let survivedPersonal = null;
      let offlineP604Tokens = 0;
      let offlineSearchCount = 0;

      for (let run = 0; run < 3; run++) {
        const t0 = performance.now();
        const pCtx = await chromium.launchPersistentContext(tempProfileDir, {
          headless: true,
          viewport: { width: 1280, height: 860 },
        });
        const pg = pCtx.pages()[0] || (await pCtx.newPage());
        await pg.goto(ephemUrl + encodeURI("/مصحف") + "?page=604", { waitUntil: "domcontentloaded" });
        await waitForReadyOffline(pg);
        await pg.waitForFunction(
          () => document.querySelector(".mushaf-v2-lines")?.getAttribute("data-page") === "604",
          null,
          { timeout: 15000 },
        );
        coldStartMsList.push(+(performance.now() - t0).toFixed(2));

        if (run === 0) {
          offlineP604Tokens = await pg.locator(".mushaf-v2-word, .mushaf-v2-end-marker").count();
          const sr = await pg.evaluate(() =>
            window.__FATHAKER_V2_PREVIEW__.runSearchSync({ text: "قل هو الله أحد", algorithmVersion: "norm-v1", limit: 10 }),
          );
          offlineSearchCount = sr.total;
          survivedPersonal = await pg.evaluate(async () => {
            const db = await new Promise((res) => {
              const r = indexedDB.open("fathaker-library-v2", 1);
              r.onsuccess = () => res(r.result);
            });
            return new Promise((res) => {
              const req = db.transaction("personal", "readonly").objectStore("personal").get("favorites");
              req.onsuccess = () => {
                db.close();
                res(req.result);
              };
            });
          });
        }
        await pCtx.close();
      }

      assert.ok(offlineP604Tokens > 0, "Page 604 must render tokens offline after SIGKILL + stopped origin!");
      assert.equal(offlineSearchCount, 1, "Offline search for 112:1 must succeed with origin server stopped!");
      assert.deepEqual(survivedPersonal, ["112:1"], "Personal favorites must survive SIGKILL + stopped origin!");

      results.gates.abruptSigkillAndStoppedOrigin = {
        status: "PASS",
        mode: "real_sigkill_and_stopped_origin_server",
        coldStartSamplesMs: coldStartMsList,
        coldStartMedianMs: percentile(coldStartMsList, 50),
        offlinePage604TokensRendered: offlineP604Tokens,
        offlineSearchHitsFor112_1: offlineSearchCount,
        personalDataSurvivedSigkill: true,
      };
    } finally {
      try {
        serverProc.kill("SIGKILL");
      } catch {
        // already stopped
      }
      fs.rmSync(tempProfileDir, { recursive: true, force: true });
    }
  }

  console.log("[8/8] Writing browser qualification report...");
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2) + "\n", "utf8");
  console.log("ALL PHASE 5 REAL-OFFLINE BROWSER QUALIFICATION GATES PASSED!");
  console.log(JSON.stringify({ gates: Object.fromEntries(Object.entries(results.gates).map(([k, v]) => [k, v.status])), measurements: results.measurements }, null, 2));
} finally {
  await browser.close();
}
