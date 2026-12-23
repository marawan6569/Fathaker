#!/usr/bin/env node
/**
 * Production-Configured Fail-Closed Browser Qualification (`v2-public-failclosed.mjs`).
 *
 * Verifies in real Chromium that a build compiled with `FATHAKER_CLIENT_MODE=production`
 * HARD-REJECTS a `private_development` manifest (with `containsPrivatePreviewData: true`),
 * activates ZERO packs, never leaks private Mutashabihat data, and ignores query-param bypasses.
 *
 * The server must offer a genuine signed private release at the production client's own path: copy
 * channels/private-dev.json and .sig.json to channels/public.json and .sig.json. Otherwise the client
 * would only meet a missing file. The control, a trusted production release that installs in a
 * production client, is in v2-first-install.mjs.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.PUBLIC_FAILCLOSED_ORIGIN;
const SUMMARY_OUT = process.env.SUMMARY_OUT || "";

if (!BASE) {
  console.error("PUBLIC_FAILCLOSED_ORIGIN env var is required.");
  process.exit(1);
}

const results = {
  origin: BASE,
  timestamp: new Date().toISOString(),
  checks: {},
};

const offered = await fetch(new URL("/content-v2/channels/public.json", BASE));
assert.equal(offered.status, 200, "Serve a private release at /content-v2/channels/public.json (see the header).");
const offeredChannel = await offered.json();
assert.equal(offeredChannel.trustDomain, "private_development");
const offeredManifest = await fetch(new URL(`/content-v2/${offeredChannel.manifestPath}`, BASE));
assert.equal((await offeredManifest.json()).containsPrivatePreviewData, true);

const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "ar",
  });
  const page = await context.newPage();

  // Attempt query-parameter bypass (?preview=1&mode=private_development) — MUST be ignored!
  await page.goto(BASE + "/?preview=1&mode=private_development", {
    waitUntil: "domcontentloaded",
  });

  // Wait for installer to attempt manifest fetch and settle in rejected/recovery state
  await page.waitForFunction(
    () => {
      const el = document.querySelector("#status");
      const phase = el?.getAttribute("data-phase");
      return phase === "recovery" || phase === "interrupted";
    },
    null,
    { timeout: 20000 },
  );

  const statusAttr = await page.evaluate(() => {
    const el = document.querySelector("#status");
    return {
      phase: el?.getAttribute("data-phase"),
      ready: el?.getAttribute("data-ready"),
      version: el?.getAttribute("data-version"),
      message: el?.textContent?.trim(),
      hasDevHook: Boolean(window.__FATHAKER_V2_PRODUCT__),
    };
  });

  assert.equal(statusAttr.phase, "recovery", `Expected recovery/rejected phase, got ${JSON.stringify(statusAttr)}`);
  assert.match(statusAttr.message, /فشل التحقق التشفيري من توقيع الإصدار/, "The signature must be the reason for the rejection");
  assert.equal(statusAttr.ready, "false", "Production client must NEVER mark private manifest ready");
  assert.equal(statusAttr.version, "", "Production client must NOT activate any private releaseId");
  assert.equal(statusAttr.hasDevHook, false, "Production build must NOT expose __FATHAKER_V2_PRODUCT__ debug hook");

  // Verify IndexedDB fathaker-product-pub-v2 has 0 activated releases and 0 packs
  const idbCheck = await page.evaluate(async () => {
    return new Promise((resolve) => {
      const req = indexedDB.open("fathaker-product-pub-v2");
      req.onerror = () => resolve({ opened: false, releases: 0, packs: 0 });
      req.onsuccess = () => {
        const db = req.result;
        const hasRel = db.objectStoreNames.contains("releases");
        const hasPacks = db.objectStoreNames.contains("packs");
        if (!hasRel || !hasPacks) {
          db.close();
          resolve({ opened: true, releases: 0, packs: 0 });
          return;
        }
        const tx = db.transaction(["releases", "packs"], "readonly");
        let releases = 0;
        let packs = 0;
        tx.objectStore("releases").count().onsuccess = (e) => {
          releases = e.target.result;
        };
        tx.objectStore("packs").count().onsuccess = (e) => {
          packs = e.target.result;
        };
        tx.oncomplete = () => {
          db.close();
          resolve({ opened: true, releases, packs });
        };
      };
    });
  });

  assert.equal(idbCheck.releases, 0, `Expected 0 activated releases in production IDB, got ${idbCheck.releases}`);
  assert.equal(idbCheck.packs, 0, `Expected 0 stored packs in production IDB, got ${idbCheck.packs}`);

  // Also check /verses/mutashabihat/ fails closed cleanly without leaking private phrases
  await page.goto(BASE + "/verses/mutashabihat/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(400);
  const mutCards = await page.locator(".mut-occ-card").count();
  assert.equal(mutCards, 0, "Production client must render 0 private Mutashabihat occurrences");

  results.checks = {
    queryParamBypassIgnored: "PASS",
    privateManifestHardRejected: "PASS",
    devHookOmittedInProduction: "PASS",
    zeroPrivatePacksStoredInIDB: "PASS",
    mutashabihatFailClosed: "PASS",
    observedStatus: statusAttr,
    idbState: idbCheck,
  };

  if (SUMMARY_OUT) {
    fs.mkdirSync(path.dirname(SUMMARY_OUT), { recursive: true });
    fs.writeFileSync(SUMMARY_OUT, JSON.stringify(results, null, 2));
  }
  console.log("PASS: Production-configured browser client hard-rejected private manifest!", JSON.stringify(statusAttr));
  await context.close();
} finally {
  await browser.close();
}
