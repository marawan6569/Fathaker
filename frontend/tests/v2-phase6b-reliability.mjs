#!/usr/bin/env node
/**
 * Fathaker V2 — Phase 6B Real-Browser Offline Reliability & Content Lifecycle Qualification Suite.
 *
 * Tests all 10 revised Phase 6B scope areas directly against the real integrated SvelteKit V2
 * product (`build-v2-product.mjs` + `serve-v2-product.mjs` + real `sw.js`, real IndexedDB,
 * real Cache Storage, real Web Worker, real multi-tab windows, and real POSIX SIGKILL):
 *
 *  1. Atomic content installation & activation + zero stray `fathaker-library-v1` DB
 *     + production `main` 3-key localStorage fallback (`fathaker-theme`, `fathaker-reading-page`, `fathaker_liked_radios`)
 *  2. Resumable downloads & interrupted initial installation recovery (mid-pack + mid-font network drop)
 *  3. Safe content update (`R1 -> R2`) reusing unchanged packs without losing user-owned data
 *     + previous-release preservation & UI-driven offline rollback (`R2 -> R1`)
 *  4. Cross-tab release pinning, live heartbeat leases, & reference-aware atomic GC (`R1 -> R2 -> R3`)
 *  5. Cross-tab installer coordination (Web Locks ON and Web Locks OFF -> atomic IDB lock fallback)
 *  6. Storage quota management & pre-download orphan reclamation
 *  7. Missing & corrupted asset self-healing:
 *     - 7a: Offline zero-network derived index rebuild
 *     - 7b: Same-size corrupted font SHA-256 detection & surgical repair
 *     - 7c: Corrupted IDB pack detection & surgical repair
 *     - 7d: Corrupted Service Worker shell entry SHA-256 detection & repair
 *     - 7e: Offline active-release damage -> safe offline rollback to intact previous release
 *  8. App-shell & content-release compatibility (schema version + reader contract + SW meta)
 *  9. Real browser process SIGKILL during INCOMPLETE initial installation -> recovery & offline boot
 * 10. Real browser process SIGKILL during mid-update (`R1 -> R2`) + dead-server offline recovery & resume
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createPrivateKey, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const SITE_DIR =
  process.env.P6B_SITE_DIR ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/phase6c_scratch/product_site";
const SOURCE_REPO_DIR =
  process.env.P6B_REPO_DIR ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/phase6c_scratch/published_repo";
const DEV_SIGNING_KEY_PATH =
  process.env.DEV_SIGNING_KEY_PATH ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/phase6c_keys/fathaker-dev-2026-k1.private.pem";
const DEV_SIGNING_KEY_ID = process.env.DEV_SIGNING_KEY_ID || "fathaker-dev-2026-k1";
const OUT_JSON =
  process.env.P6B_RESULTS_JSON ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/analysis/phase6b_reliability_qualification.json";
const SCREENSHOT_DIR =
  process.env.P6B_SCREENSHOT_DIR ||
  "/home/marwanmohamed/fathaker-quran-core-discovery-private/report/screenshots/phase6b_reliability";

fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function canonicalJsonString(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJsonString).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJsonString(value[k])).join(",") + "}";
}

function computePackSha256(artifacts) {
  const descriptors = artifacts.map((a) => ({
    decodedBytes: a.decodedBytes,
    decodedSha256: a.decodedSha256,
    id: a.id,
    mediaType: a.mediaType,
  }));
  return sha256Hex(Buffer.from(canonicalJsonString(descriptors), "utf8"));
}

function signDetachedDev(payloadBytes, artifactType, subject) {
  const privKey = createPrivateKey(fs.readFileSync(DEV_SIGNING_KEY_PATH));
  const payloadSha256 = sha256Hex(payloadBytes);
  const header = Buffer.from(
    `fathaker-sig-v1\nalg=Ed25519\ndomain=private_development\ntype=${artifactType}\nsubject=${subject}\nkeyId=${DEV_SIGNING_KEY_ID}\npayloadSha256=${payloadSha256}\n`,
    "utf8",
  );
  const sig = cryptoSign(null, Buffer.concat([header, payloadBytes]), privKey);
  return Buffer.from(
    canonicalJsonString({
      schema: 2,
      sigContractVersion: "fathaker-sig-v1",
      trustDomain: "private_development",
      artifactType,
      subject,
      payloadSha256,
      signatures: [
        {
          algorithm: "Ed25519",
          keyId: DEV_SIGNING_KEY_ID,
          signatureBase64: sig.toString("base64"),
        },
      ],
    }),
    "utf8",
  );
}

/**
 * Create an isolated disposable copy of the published v2 repository with:
 * - Original signed R1 (`2026-12-10-p5-r1`) and R2 (`2026-12-10-p5-r2`) untouched
 * - Synthetic signed R3 (`2026-12-10-p5-r3`) for 3-release GC + cross-tab lease proof
 * - Synthetic signed incompatible manifests (`incompatible-schema`, `incompatible-reader-contract`)
 */
function buildEphemeralTestRepo() {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-p6b-repo-"));
  fs.cpSync(SOURCE_REPO_DIR, tmpRepo, { recursive: true });

  // Derive R3 from R2 with a distinct valid `source-attribution` pack
  const r2ManifestPath = path.join(tmpRepo, "releases/2026-12-10-p5-r2/manifest.json");
  const r2Manifest = JSON.parse(fs.readFileSync(r2ManifestPath, "utf8"));
  const r3Manifest = structuredClone(r2Manifest);
  r3Manifest.releaseId = "2026-12-10-p5-r3";
  r3Manifest.releaseSequence = 3;
  const attrPack = r3Manifest.packs.find((p) => p.id === "source-attribution");
  const origAttr = JSON.parse(fs.readFileSync(path.join(tmpRepo, attrPack.artifacts[0].path), "utf8"));
  const r3Attr = structuredClone(origAttr);
  r3Attr.releaseId = "2026-12-10-p5-r3";
  const r3AttrBytes = Buffer.from(canonicalJsonString(r3Attr), "utf8");
  const r3AttrSha = sha256Hex(r3AttrBytes);
  const r3AttrRelPath = `packs/source-attribution-${r3AttrSha.slice(0, 16)}.json`;
  fs.writeFileSync(path.join(tmpRepo, r3AttrRelPath), r3AttrBytes);
  attrPack.artifacts[0] = {
    ...attrPack.artifacts[0],
    path: r3AttrRelPath,
    decodedBytes: r3AttrBytes.length,
    decodedSha256: r3AttrSha,
  };
  delete attrPack.artifacts[0].compression;
  attrPack.totalDecodedBytes = r3AttrBytes.length;
  attrPack.packSha256 = computePackSha256(attrPack.artifacts);

  const r3Dir = path.join(tmpRepo, "releases/2026-12-10-p5-r3");
  fs.mkdirSync(r3Dir, { recursive: true });
  const r3ManifestBytes = Buffer.from(canonicalJsonString(r3Manifest), "utf8");
  fs.writeFileSync(path.join(r3Dir, "manifest.json"), r3ManifestBytes);
  fs.writeFileSync(
    path.join(r3Dir, "manifest.sig.json"),
    signDetachedDev(r3ManifestBytes, "manifest", "releases/2026-12-10-p5-r3/manifest.json"),
  );
  const r3ChBytes = Buffer.from(
    canonicalJsonString({
      schema: 2,
      channel: "private-dev-r3",
      trustDomain: "private_development",
      channelSequence: 3,
      publicationMode: "private_development",
      activeReleaseId: "2026-12-10-p5-r3",
      previousReleaseId: "2026-12-10-p5-r2",
      manifestPath: "releases/2026-12-10-p5-r3/manifest.json",
      manifestSha256: sha256Hex(r3ManifestBytes),
      manifestSignaturePath: "releases/2026-12-10-p5-r3/manifest.sig.json",
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(tmpRepo, "channels/private-dev-r3.json"), r3ChBytes);
  fs.writeFileSync(
    path.join(tmpRepo, "channels/private-dev-r3.sig.json"),
    signDetachedDev(r3ChBytes, "channel", "channels/private-dev-r3.json"),
  );

  // Synthetic signed incompatible manifests (schema 99 + reader contract v99)
  const incompatSchema = structuredClone(r2Manifest);
  incompatSchema.releaseId = "2026-12-10-p6b-incompat-schema";
  incompatSchema.releaseSequence = 4;
  incompatSchema.compatibility = {
    minAppSchemaVersion: 99,
    maxAppSchemaVersion: 99,
    readerContractVersion: "fathaker-v2.0",
  };
  const incompatSchemaDir = path.join(tmpRepo, "releases/2026-12-10-p6b-incompat-schema");
  fs.mkdirSync(incompatSchemaDir, { recursive: true });
  const incompatSchemaBytes = Buffer.from(canonicalJsonString(incompatSchema), "utf8");
  fs.writeFileSync(path.join(incompatSchemaDir, "manifest.json"), incompatSchemaBytes);
  fs.writeFileSync(
    path.join(incompatSchemaDir, "manifest.sig.json"),
    signDetachedDev(
      incompatSchemaBytes,
      "manifest",
      "releases/2026-12-10-p6b-incompat-schema/manifest.json",
    ),
  );

  const incompatContract = structuredClone(r2Manifest);
  incompatContract.releaseId = "2026-12-10-p6b-incompat-contract";
  incompatContract.releaseSequence = 5;
  incompatContract.compatibility = {
    minAppSchemaVersion: 2,
    maxAppSchemaVersion: 2,
    readerContractVersion: "fathaker-v99.0",
  };
  const incompatContractDir = path.join(tmpRepo, "releases/2026-12-10-p6b-incompat-contract");
  fs.mkdirSync(incompatContractDir, { recursive: true });
  const incompatContractBytes = Buffer.from(canonicalJsonString(incompatContract), "utf8");
  fs.writeFileSync(path.join(incompatContractDir, "manifest.json"), incompatContractBytes);
  fs.writeFileSync(
    path.join(incompatContractDir, "manifest.sig.json"),
    signDetachedDev(
      incompatContractBytes,
      "manifest",
      "releases/2026-12-10-p6b-incompat-contract/manifest.json",
    ),
  );

  // Signed channel fixture for Gate 13: serves R1-otf on channels/private-dev.json
  const otfCh = JSON.parse(fs.readFileSync(path.join(tmpRepo, "channels/private-dev-otf.json"), "utf8"));
  const g13OtfChBytes = Buffer.from(
    canonicalJsonString({
      ...otfCh,
      channel: "private-dev",
      channelSequence: 1,
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(tmpRepo, "channels/private-dev-g13-otf.json"), g13OtfChBytes);
  fs.writeFileSync(
    path.join(tmpRepo, "channels/private-dev-g13-otf.sig.json"),
    signDetachedDev(g13OtfChBytes, "channel", "channels/private-dev.json"),
  );

  return tmpRepo;
}

async function startProductServer(repoDir, port) {
  const child = spawn(
    process.execPath,
    [path.resolve(import.meta.dirname, "../scripts/serve-v2-product.mjs"), SITE_DIR, repoDir, String(port)],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server on ${port} timed out`)), 10000);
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

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
}

async function sigkillProfileProcesses(profileDir) {
  let killedPids = [];
  try {
    const out = execFileSync("pgrep", ["-f", profileDir], { encoding: "utf8" }).trim();
    killedPids = out
      .split(/\s+/)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n !== process.pid);
    for (const pid of killedPids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already exited */
      }
    }
    await new Promise((r) => setTimeout(r, 700));
  } catch {
    /* pgrep exits 1 if no matches */
  }
  assert.ok(killedPids.length > 0, `Expected to SIGKILL at least one real Chromium process for ${profileDir}`);
  return killedPids;
}

async function waitForReadyOffline(page, timeoutMs = 45000) {
  await page.waitForFunction(
    () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      return Boolean(api && api.getInstallState()?.readyOffline === true && api.getProvider() !== null);
    },
    null,
    { timeout: timeoutMs },
  );
}

const results = {
  generatedAt: new Date().toISOString(),
  siteDir: SITE_DIR,
  sourceRepoDir: SOURCE_REPO_DIR,
  browser: "Desktop Chromium (Playwright)",
  gates: {},
  screenshots: [],
};

async function shot(page, name) {
  const full = path.join(SCREENSHOT_DIR, name);
  await page.screenshot({ path: full, fullPage: false });
  results.screenshots.push(name);
}

const tmpRepo = buildEphemeralTestRepo();
const BASE_PORT = 4320;
let mainServer = await startProductServer(tmpRepo, BASE_PORT);
const BASE_URL = `http://127.0.0.1:${BASE_PORT}`;
const browser = await chromium.launch({ headless: true });

try {
  // =========================================================================
  // GATE 1 + GATE 3: Atomic Install, Zero Stray v1 DB, Production main localStorage Fallback,
  //                  Safe R1 -> R2 Update Preserving User Data, & UI Offline Rollback R2 -> R1
  // =========================================================================
  console.log("[1/10] Atomic install, zero stray v1 DB, production main localStorage fallback, R1->R2 update & offline rollback...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    // Pre-seed ONLY the 3 real production `main` localStorage keys (no v1 IDB!)
    const firstStationSlug = await (async () => {
      const r1Man = JSON.parse(fs.readFileSync(path.join(tmpRepo, "releases/2026-12-10-p5-r1/manifest.json"), "utf8"));
      const radioPackPath = r1Man.packs.find((p) => p.id === "radio-catalog").artifacts[0].path;
      const radioPack = JSON.parse(fs.readFileSync(path.join(tmpRepo, radioPackPath), "utf8"));
      return radioPack.stations[0].slug;
    })();

    await page.addInitScript(
      ({ slug }) => {
        if (!localStorage.getItem("__p6b_seeded")) {
          localStorage.setItem("fathaker-theme", "dark");
          localStorage.setItem("fathaker-reading-page", "42");
          localStorage.setItem("fathaker_liked_radios", JSON.stringify([slug]));
          localStorage.setItem("__p6b_seeded", "1");
        }
      },
      { slug: firstStationSlug },
    );

    await page.goto(BASE_URL + "/", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);
    await page.waitForTimeout(300);

    // Visit Mushaf, Radio, and Settings so every route exercises personal storage
    await page.goto(BASE_URL + "/radio/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(250);
    await page.goto(BASE_URL + "/verses/mushaf/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
    await page.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(250);

    const g1 = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const dbs = (await indexedDB.databases()).map((d) => d.name);
      const personal = api.getPersonal();
      const snap = api.getInstallState();
      return {
        dbs,
        themeAttr: document.documentElement.dataset.theme,
        personal,
        activeReleaseId: snap.activeReleaseId,
        shellVerified: snap.shellVerified,
        hasStorageEstimate: Boolean(snap.storageEstimate && snap.storageEstimate.quotaBytes > 0),
      };
    });

    assert.equal(g1.activeReleaseId, "2026-12-10-p5-r1");
    assert.equal(g1.shellVerified, true);
    assert.equal(g1.hasStorageEstimate, true);
    assert.equal(g1.themeAttr, "dark", "Production main fathaker-theme=dark must be honored");
    assert.equal(g1.personal.readingPosition?.page, 42, "Production main fathaker-reading-page=42 must be honored");
    assert.ok(g1.personal.favoriteStations.length >= 1, "Production main fathaker_liked_radios must populate v2 favoriteStations");
    assert.equal(g1.personal.personalSchemaVersion, 1);
    assert.ok(g1.dbs.includes("fathaker-product-v2"), "fathaker-product-v2 must exist");
    assert.ok(!g1.dbs.includes("fathaker-library-v1"), `Stray v1 DB must NOT exist in v2 product! Found: ${g1.dbs.join(",")}`);
    assert.equal(errors.length, 0, `Page errors: ${errors.join("; ")}`);

    results.gates.gate1AtomicInstallAndPersonalIsolation = {
      status: "PASS",
      activeReleaseId: g1.activeReleaseId,
      databases: g1.dbs,
      strayV1DbCreated: g1.dbs.includes("fathaker-library-v1"),
      productionMainLocalStorageHonored: {
        theme: g1.themeAttr,
        readingPage: g1.personal.readingPosition?.page,
        likedRadiosCount: g1.personal.favoriteStations.length,
      },
      personalSchemaVersion: g1.personal.personalSchemaVersion,
    };

    // Seed rich user-owned personal data directly via product UI / v2 store before R1 -> R2 update
    await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(api.dbName, 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("personal", "readwrite", { durability: "strict" });
        const store = tx.objectStore("personal");
        store.put(["1:1", "2:255", "112:1"], "favorites");
        store.put(
          [{ verseKey: "2:255", page: 42, surahName: "البقرة", savedAt: 1734000000000 }],
          "bookmarks",
        );
        store.put({ page: 293, verseKey: "18:1", mode: "printed", updatedAt: 1734000001000 }, "readingPosition");
        store.put(115, "fontScale");
        store.put(true, "showMutashabihat");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });

    // Gate 3a: Safe content update R1 -> R2 reusing unchanged packs
    const updateSnap = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      return api.installer.installOrUpdate({
        channelPath: "channels/private-dev-r2.json",
        bypassSaveDataCheck: true,
      });
    });
    assert.equal(updateSnap.state, "ready_offline");
    assert.equal(updateSnap.activeReleaseId, "2026-12-10-p5-r2");
    assert.equal(updateSnap.previousReleaseId, "2026-12-10-p5-r1");
    assert.equal(updateSnap.packsReused, 8, `Expected 8 reused packs on R1->R2, got ${updateSnap.packsReused}`);
    assert.equal(updateSnap.packsDownloaded, 2, `Expected 2 downloaded packs on R1->R2, got ${updateSnap.packsDownloaded}`);
    assert.equal(updateSnap.canRollbackOffline, true);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);
    await page.waitForSelector("[data-testid='btn-rollback-release']", { timeout: 10000 });
    await shot(page, "p6b_01_settings_r2_rollback_ready.png");

    // Gate 3b: Switch 100% OFFLINE and click the real UI rollback button!
    await context.setOffline(true);
    await page.click("[data-testid='btn-rollback-release']");
    await page.waitForFunction(
      () =>
        window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.activeReleaseId === "2026-12-10-p5-r1" &&
        window.__FATHAKER_V2_PRODUCT__?.getPinnedReleaseId() === "2026-12-10-p5-r1",
      null,
      { timeout: 15000 },
    );
    await shot(page, "p6b_02_settings_offline_rollback_r1.png");

    const afterRollback = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const snap = api.getInstallState();
      const personal = api.getPersonal();
      const pinned = api.getPinnedReleaseId();
      const page293 = await api.getProvider().getPage(293);
      return {
        activeReleaseId: snap.activeReleaseId,
        previousReleaseId: snap.previousReleaseId,
        readyOffline: snap.readyOffline,
        pinned,
        page293Lines: page293.lines.length,
        personal,
      };
    });

    assert.equal(afterRollback.activeReleaseId, "2026-12-10-p5-r1");
    assert.equal(afterRollback.previousReleaseId, "2026-12-10-p5-r2");
    assert.equal(afterRollback.readyOffline, true);
    assert.equal(afterRollback.pinned, "2026-12-10-p5-r1");
    assert.equal(afterRollback.page293Lines, 15);
    assert.deepEqual(afterRollback.personal.favoriteAyahs, ["1:1", "2:255", "112:1"]);
    assert.equal(afterRollback.personal.bookmarks[0].verseKey, "2:255");
    assert.equal(afterRollback.personal.readingPosition.page, 293);
    assert.equal(afterRollback.personal.fontScale, 115);
    assert.equal(afterRollback.personal.showMutashabihat, true);

    // Also verify offline unified search works immediately after offline rollback
    await page.goto(BASE_URL + "/verses/search/", { waitUntil: "domcontentloaded" });
    await page.fill("#search-text", "الصلاة");
    await page.click("#search-btn");
    await page.waitForFunction(
      () => document.querySelectorAll(".verse-card").length > 0,
      null,
      { timeout: 15000 },
    );

    results.gates.gate3UpdateAndOfflineRollback = {
      status: "PASS",
      updateR1ToR2: {
        packsReused: updateSnap.packsReused,
        packsDownloaded: updateSnap.packsDownloaded,
        reusedBytes: updateSnap.reusedBytes,
        downloadedBytes: updateSnap.downloadedBytes,
      },
      offlineUiRollbackR2ToR1: {
        activeReleaseId: afterRollback.activeReleaseId,
        previousReleaseId: afterRollback.previousReleaseId,
        pinnedReleaseId: afterRollback.pinned,
        userDataPreserved: true,
        offlineMushafAndSearchVerified: true,
      },
    };
    await context.close();
  }

  // =========================================================================
  // GATE 2: Resumable Downloads & Interrupted Initial Installation Recovery
  // =========================================================================
  console.log("[2/10] Resumable downloads & interrupted initial installation recovery (mid-pack + mid-font drop)...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();

    let stage = 1; // stage 1: drop mid-font (after 2/4 fonts); stage 2: drop mid-pack (after 4 JSON packs); stage 3: allow all
    let fontPassCount = 0;
    let packPassCount = 0;
    const stage2FetchedFonts = [];
    const stage3FetchedUrls = [];

    await context.route("**/content-v2/**", async (route) => {
      const url = new URL(route.request().url()).pathname;
      if (stage === 1) {
        if (url.startsWith("/content-v2/assets/")) {
          fontPassCount += 1;
          if (fontPassCount > 2) return route.abort("internetdisconnected");
        }
        return route.continue();
      }
      if (stage === 2) {
        if (url.startsWith("/content-v2/assets/")) {
          stage2FetchedFonts.push(url);
        } else if (url.startsWith("/content-v2/packs/")) {
          packPassCount += 1;
          if (packPassCount > 4) return route.abort("internetdisconnected");
        }
        return route.continue();
      }
      if (url.startsWith("/content-v2/packs/") || url.startsWith("/content-v2/assets/")) {
        stage3FetchedUrls.push(url);
      }
      return route.continue();
    });

    // Stage 1: interrupt mid-font (after 2 of 4 fonts cached)
    await page.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => {
        const s = window.__FATHAKER_V2_PRODUCT__?.getInstallState();
        return s && s.state === "interrupted" && s.activeReleaseId === null;
      },
      null,
      { timeout: 30000 },
    );
    const midFontSnap = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getInstallState());
    assert.equal(midFontSnap.state, "interrupted");
    assert.equal(midFontSnap.activeReleaseId, null);
    assert.equal(midFontSnap.stagingReleaseId, "2026-12-10-p5-r1");

    // Stage 2: resume (reusing 2 cached fonts -> only 2 remaining fonts fetched!), then interrupt after 4 JSON packs
    stage = 2;
    const midPackSnap = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.installer.resume());
    assert.equal(midPackSnap.state, "interrupted");
    assert.equal(midPackSnap.readyOffline, false);
    assert.equal(midPackSnap.activeReleaseId, null, "Interrupted initial install MUST NOT set activeReleaseId");
    assert.equal(midPackSnap.stagingReleaseId, "2026-12-10-p5-r1");
    assert.equal(stage2FetchedFonts.length, 2, `Expected ONLY the 2 remaining fonts fetched in stage 2, got ${stage2FetchedFonts.length}`);
    await shot(page, "p6b_03_interrupted_install_recovery.png");

    // Stage 3: reconnect and finish -> must reuse font-assets + 4 JSON packs (5 packs reused!), fetching only 5 remaining packs!
    stage = 3;
    const resumedSnap = await page.evaluate(async () => {
      return window.__FATHAKER_V2_PRODUCT__.installer.resume();
    });
    assert.equal(resumedSnap.state, "ready_offline");
    assert.equal(resumedSnap.readyOffline, true);
    assert.equal(resumedSnap.activeReleaseId, "2026-12-10-p5-r1");
    assert.equal(resumedSnap.stagingReleaseId, null);
    assert.equal(resumedSnap.packsReused, 5, `Expected 5 reused packs (font-assets + 4 JSON packs), got ${resumedSnap.packsReused}`);
    assert.equal(stage3FetchedUrls.length, 5, `Expected ONLY 5 remaining packs fetched in stage 3, got ${stage3FetchedUrls.length}`);
    assert.ok(resumedSnap.reusedBytes > 0, "Expected > 0 reused bytes on resume");

    // Verify offline reload works after resumed installation
    await context.setOffline(true);
    await page.goto(BASE_URL + "/verses/mushaf/", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);
    await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });

    results.gates.gate2ResumableInterruptedInstall = {
      status: "PASS",
      stage1AbortedAfterFonts: 2,
      stage2RemainingFontsFetched: stage2FetchedFonts.length,
      stage2AbortedAfterJsonPacks: 4,
      interruptedStagingReleaseId: midPackSnap.stagingReleaseId,
      stage3PacksReused: resumedSnap.packsReused,
      stage3ReusedBytes: resumedSnap.reusedBytes,
      stage3DownloadedBytes: resumedSnap.downloadedBytes,
      stage3FetchedCount: stage3FetchedUrls.length,
    };
    await context.close();
  }

  // =========================================================================
  // GATE 4: Cross-Tab Release Pinning, Live Leases, & Reference-Aware Atomic GC (R1 -> R2 -> R3)
  // =========================================================================
  console.log("[4/10] Cross-tab release pinning, live leases, & reference-aware atomic GC (R1 -> R2 -> R3)...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const tabA = await context.newPage();
    await tabA.goto(BASE_URL + "/verses/mushaf/", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(tabA);
    await tabA.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });

    const tabAInitial = await tabA.evaluate(async () => ({
      pinned: window.__FATHAKER_V2_PRODUCT__.getPinnedReleaseId(),
      leases: await window.__FATHAKER_V2_PRODUCT__.listClientLeases(),
    }));
    assert.equal(tabAInitial.pinned, "2026-12-10-p5-r1");
    assert.ok(tabAInitial.leases.some((l) => l.releaseId === "2026-12-10-p5-r1"));

    // Open Tab B and advance active release R1 -> R2 -> R3, adopting R3 in Tab B while Tab A stays pinned to R1!
    const tabB = await context.newPage();
    await tabB.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(tabB);

    // Keep server default channel aligned with R3 once R3 is published so reconnect `online` refresh doesn't revert to R1!
    let activeChannelTarget = "channels/private-dev.json";
    await context.route("**/content-v2/channels/private-dev.json", async (route) => {
      if (activeChannelTarget === "channels/private-dev.json") return route.continue();
      const body = fs.readFileSync(path.join(tmpRepo, activeChannelTarget), "utf8");
      return route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body });
    });

    activeChannelTarget = "channels/private-dev-r2.json";
    const r2Snap = await tabB.evaluate(() =>
      window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate({
        channelPath: "channels/private-dev-r2.json",
        bypassSaveDataCheck: true,
      }),
    );
    assert.equal(r2Snap.activeReleaseId, "2026-12-10-p5-r2");

    activeChannelTarget = "channels/private-dev-r3.json";
    const r3Snap = await tabB.evaluate(async () => {
      const snap = await window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate({
        channelPath: "channels/private-dev-r3.json",
        bypassSaveDataCheck: true,
      });
      // Tab B adopts R3 (releasing Tab B's own R1 lease so ONLY Tab A holds a lease on R1!)
      await window.__FATHAKER_V2_PRODUCT__.adoptActiveRelease();
      return snap;
    });
    assert.equal(r3Snap.activeReleaseId, "2026-12-10-p5-r3");
    assert.equal(r3Snap.previousReleaseId, "2026-12-10-p5-r2");

    // Wait briefly for BroadcastChannel notification to reach Tab A
    await tabA.waitForTimeout(250);

    // Run GC in Tab B while Tab A is STILL open and pinned to R1!
    const gcWhileLeased = await tabB.evaluate(() => window.__FATHAKER_V2_PRODUCT__.runGc());
    assert.ok(
      gcWhileLeased.protectedReleaseIds.includes("2026-12-10-p5-r1"),
      `GC must protect Tab A leased R1! Protected: ${gcWhileLeased.protectedReleaseIds.join(",")}`,
    );
    assert.ok(gcWhileLeased.protectedReleaseIds.includes("2026-12-10-p5-r2"), "GC must protect previous R2");
    assert.ok(gcWhileLeased.protectedReleaseIds.includes("2026-12-10-p5-r3"), "GC must protect active R3");

    // Verify Tab A is STILL pinned to R1 (never hijacked!), shows pending R3, and reads R1 offline!
    await context.setOffline(true);
    const tabAWhileOffline = await tabA.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const p604 = await api.getProvider().getPage(604);
      return {
        pinned: api.getPinnedReleaseId(),
        pending: api.getPendingReleaseId(),
        p604Lines: p604.lines.length,
      };
    });
    assert.equal(tabAWhileOffline.pinned, "2026-12-10-p5-r1");
    assert.equal(tabAWhileOffline.pending, "2026-12-10-p5-r3");
    assert.equal(tabAWhileOffline.p604Lines, 15);
    await context.setOffline(false);

    // Close Tab A (instant Web-Lock release + pagehide!) and re-run GC in Tab B -> R1 must NOW be reclaimed!
    await tabA.close();
    await tabB.waitForTimeout(200);
    const gcAfterClose = await tabB.evaluate(() => window.__FATHAKER_V2_PRODUCT__.runGc());
    assert.ok(
      !gcAfterClose.protectedReleaseIds.includes("2026-12-10-p5-r1"),
      `R1 should no longer be protected after Tab A closed! Protected: ${gcAfterClose.protectedReleaseIds.join(",")}`,
    );
    assert.ok(gcAfterClose.protectedReleaseIds.includes("2026-12-10-p5-r2"), "Previous R2 must stay protected");
    assert.ok(gcAfterClose.protectedReleaseIds.includes("2026-12-10-p5-r3"), "Active R3 must stay protected");
    assert.ok(gcAfterClose.deletedReleases >= 1, `Expected R1 release deleted, got ${gcAfterClose.deletedReleases}`);
    assert.ok(gcAfterClose.deletedPacks >= 1, `Expected R1 unique pack deleted, got ${gcAfterClose.deletedPacks}`);

    results.gates.gate4CrossTabPinningLeasesAndGC = {
      status: "PASS",
      tabAPinnedDuringR3Update: tabAWhileOffline.pinned,
      tabAPendingReleaseId: tabAWhileOffline.pending,
      gcWhileTabAOpen: gcWhileLeased,
      gcAfterTabAClosed: gcAfterClose,
    };
    await context.close();
  }

  // =========================================================================
  // GATE 5: Cross-Tab Installer Coordination (Web Locks ON & OFF -> Atomic IDB Lock Fallback)
  // =========================================================================
  console.log("[5/10] Cross-tab installer coordination (Web Locks ON & OFF -> atomic IDB lock fallback)...");
  {
    const coordResults = {};
    for (const mode of ["web_locks_on", "web_locks_off_idb_fallback"]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
      if (mode === "web_locks_off_idb_fallback") {
        await context.addInitScript(() => {
          Object.defineProperty(navigator, "locks", {
            configurable: true,
            get: () => undefined,
          });
        });
      }
      const p1 = await context.newPage();
      const p2 = await context.newPage();
      const errs = [];
      p1.on("pageerror", (e) => errs.push(String(e)));
      p2.on("pageerror", (e) => errs.push(String(e)));

      await Promise.all([
        p1.goto(BASE_URL + "/", { waitUntil: "domcontentloaded" }),
        p2.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" }),
      ]);
      await Promise.all([waitForReadyOffline(p1), waitForReadyOffline(p2)]);

      const [s1, s2, hasLocks] = await Promise.all([
        p1.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getInstallState()),
        p2.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getInstallState()),
        p1.evaluate(() => typeof navigator.locks?.request === "function"),
      ]);
      assert.equal(s1.readyOffline, true);
      assert.equal(s2.readyOffline, true);
      assert.equal(s1.activeReleaseId, "2026-12-10-p5-r1");
      assert.equal(s2.activeReleaseId, "2026-12-10-p5-r1");
      assert.equal(errs.length, 0, `${mode} page errors: ${errs.join("; ")}`);
      if (mode === "web_locks_off_idb_fallback") {
        assert.equal(hasLocks, false, "navigator.locks should be disabled in fallback test");
      }
      coordResults[mode] = {
        status: "PASS",
        hasWebLocks: hasLocks,
        tab1Release: s1.activeReleaseId,
        tab2Release: s2.activeReleaseId,
      };
      await context.close();
    }
    results.gates.gate5CrossTabCoordination = { status: "PASS", modes: coordResults };
  }

  // =========================================================================
  // GATE 6: Storage Quota Pressure Management & Pre-Download Orphan Reclamation
  // =========================================================================
  console.log("[6/10] Storage quota management & pre-download orphan reclamation...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();
    await page.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);

    // Scenario A: Genuine quota exhaustion -> clean `insufficient_storage`, R1 & personal preserved!
    const quotaFail = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const origEstimate = navigator.storage.estimate.bind(navigator.storage);
      navigator.storage.estimate = async () => ({ quota: 2_000_000, usage: 1_995_000 });
      try {
        const snap = await api.installer.installOrUpdate({
          channelPath: "channels/private-dev-r2.json",
          bypassSaveDataCheck: true,
        });
        return {
          state: snap.state,
          activeReleaseId: snap.activeReleaseId,
          lastError: snap.lastError,
        };
      } finally {
        navigator.storage.estimate = origEstimate;
      }
    });
    assert.equal(quotaFail.state, "insufficient_storage");
    assert.equal(quotaFail.activeReleaseId, "2026-12-10-p5-r1");

    // Scenario B: Tight quota with reclaimable orphan pack -> automatic pre-download GC frees space & update succeeds!
    const quotaReclaim = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      // Insert a 2 MiB unreferenced orphan pack in IDB
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(api.dbName, 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const orphanSha = "f".repeat(64);
      await new Promise((resolve, reject) => {
        const tx = db.transaction("packs", "readwrite", { durability: "strict" });
        tx.objectStore("packs").put({
          packSha256: orphanSha,
          packId: "orphan-test",
          decodedSha256: orphanSha,
          decodedBytes: 2_000_000,
          data: { schema: 2, dummy: "x" },
          storedAt: Date.now() - 100000,
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();

      // Dynamic estimate: tight while orphan exists, comfortable once GC deletes orphan!
      const origEstimate = navigator.storage.estimate.bind(navigator.storage);
      navigator.storage.estimate = async () => {
        const checkDb = await new Promise((resolve, reject) => {
          const r = indexedDB.open(api.dbName, 1);
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        const orphanPresent = await new Promise((resolve) => {
          const r = checkDb.transaction("packs", "readonly").objectStore("packs").getKey(orphanSha);
          r.onsuccess = () => resolve(r.result !== undefined);
          r.onerror = () => resolve(false);
        });
        checkDb.close();
        return orphanPresent
          ? { quota: 10_000_000, usage: 9_990_000 }
          : { quota: 10_000_000, usage: 5_000_000 };
      };
      try {
        const snap = await api.installer.installOrUpdate({
          channelPath: "channels/private-dev-r2.json",
          bypassSaveDataCheck: true,
        });
        return {
          state: snap.state,
          activeReleaseId: snap.activeReleaseId,
          readyOffline: snap.readyOffline,
        };
      } finally {
        navigator.storage.estimate = origEstimate;
      }
    });
    assert.equal(quotaReclaim.state, "ready_offline");
    assert.equal(quotaReclaim.activeReleaseId, "2026-12-10-p5-r2");

    results.gates.gate6StorageQuotaManagement = {
      status: "PASS",
      quotaExhaustionHandled: quotaFail,
      automaticOrphanReclamationSucceeded: quotaReclaim,
    };
    await context.close();
  }

  // =========================================================================
  // GATE 7: Missing & Corrupted Asset Self-Healing (7a..7e)
  // =========================================================================
  console.log("[7/10] Missing & corrupted asset self-healing (index rebuild, font bit-flip, pack corruption, SW shell, offline rollback)...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();
    await page.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);

    // 7a: Delete derived `indexes` while OFFLINE -> zero-network local rebuild!
    await context.setOffline(true);
    const r7a = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const activeId = api.getInstallState().activeReleaseId;
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open(api.dbName, 1);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("indexes", "readwrite", { durability: "strict" });
        tx.objectStore("indexes").delete(activeId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      const snap = await api.installer.reconcile();
      return {
        readyOffline: snap.readyOffline,
        rebuiltIndexesOffline: snap.lastRepairSummary?.rebuiltIndexesOffline === true,
      };
    });
    assert.equal(r7a.readyOffline, true);
    assert.equal(r7a.rebuiltIndexesOffline, true);
    await context.setOffline(false);
    await page.waitForTimeout(250); // let online reconnect reconcile settle before fault injection

    // 7b: Flip 1 byte in cached DigitalKhattV2.woff2 (SAME byteLength!) -> SHA-256 detection + surgical repair!
    const r7b = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const fontUrl = api.getProvider().getFontAssetUrls().digitalKhattV2;
      const cache = await caches.open(api.assetCacheName);
      const orig = await cache.match(fontUrl);
      const bytes = new Uint8Array(await orig.arrayBuffer());
      bytes[Math.floor(bytes.length / 2)] ^= 0xff; // same byte length, flipped byte!
      await cache.put(
        fontUrl,
        new Response(bytes, { status: 200, headers: { "Content-Type": "font/woff2" } }),
      );
      const degraded = await api.installer.reconcile();
      const repaired = await api.verifyAndRepair();
      return {
        degradedState: degraded.state,
        degradedReady: degraded.readyOffline,
        repairedOk: repaired.ok,
        repairedFonts: repaired.summary.repairedFonts,
        packsReused: repaired.snapshot.packsReused,
      };
    });
    assert.equal(r7b.degradedState, "verification_failed");
    assert.equal(r7b.degradedReady, false);
    assert.equal(r7b.repairedOk, true);
    assert.ok(r7b.repairedFonts.includes("digitalKhattV2"), `Expected digitalKhattV2 repaired, got ${r7b.repairedFonts}`);
    assert.equal(r7b.packsReused, 9, `All 9 non-font packs should be reused, got ${r7b.packsReused}`);

    // 7c: Corrupt `mutashabihat` pack in IndexedDB -> deep verification detects & surgically repairs ONLY mutashabihat!
    const r7c = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const manifest = await api.getProvider().getRawManifestV2();
      const mutMeta = manifest.packs.find((p) => p.id === "mutashabihat");
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open(api.dbName, 1);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("packs", "readwrite", { durability: "strict" });
        tx.objectStore("packs").put({
          packSha256: mutMeta.packSha256,
          packId: "mutashabihat",
          decodedSha256: mutMeta.artifacts[0].decodedSha256,
          decodedBytes: mutMeta.artifacts[0].decodedBytes,
          data: { schema: 2, corrupted: true },
          storedAt: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      const repaired = await api.verifyAndRepair();
      return {
        repairedOk: repaired.ok,
        repairedPacks: repaired.summary.repairedPacks,
        packsReused: repaired.snapshot.packsReused,
      };
    });
    assert.equal(r7c.repairedOk, true);
    assert.ok(r7c.repairedPacks.includes("mutashabihat"));
    assert.equal(r7c.packsReused, 9);

    // 7d: Tamper a cached Service Worker shell entry -> SW "verify" detects & SW "repair" restores SHA-256 verified file!
    const r7d = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const keys = await caches.keys();
      const shellCacheName = keys.find((k) => k.startsWith("fathaker-product-v2-shell-"));
      const shellCache = await caches.open(shellCacheName);
      const targetUrl = encodeURI("/المصادر/");
      await shellCache.put(
        targetUrl,
        new Response("<html>TAMPERED SHELL</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
      );
      const repaired = await api.verifyAndRepair();
      const restoredText = await (await shellCache.match(targetUrl)).text();
      return {
        repairedOk: repaired.ok,
        repairedShell: repaired.summary.repairedShell,
        restoredValid: !restoredText.includes("TAMPERED SHELL") && restoredText.includes("<!doctype html"),
      };
    });
    assert.equal(r7d.repairedOk, true);
    assert.equal(r7d.repairedShell, true);
    assert.equal(r7d.restoredValid, true);

    // 7e: Upgrade to R2, then damage an R2-only pack while OFFLINE -> verifyAndRepair({ allowOfflineRollback: true }) safely rolls back to intact R1!
    await page.evaluate(() =>
      window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate({
        channelPath: "channels/private-dev-r2.json",
        bypassSaveDataCheck: true,
      }),
    );
    await context.setOffline(true);
    const r7e = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const r2Man = await api.installer.reconcile().then(async () => {
        const db = await new Promise((resolve, reject) => {
          const r = indexedDB.open(api.dbName, 1);
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        const rec = await new Promise((resolve) => {
          const req = db.transaction("releases", "readonly").objectStore("releases").get("2026-12-10-p5-r2");
          req.onsuccess = () => resolve(req.result);
        });
        const attrSha = rec.manifest.packs.find((p) => p.id === "source-attribution").packSha256;
        await new Promise((resolve, reject) => {
          const tx = db.transaction("packs", "readwrite", { durability: "strict" });
          tx.objectStore("packs").delete(attrSha);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
        return attrSha;
      });
      const res = await api.verifyAndRepair({ allowOfflineRollback: true });
      return {
        deletedR2PackSha: r2Man.slice(0, 12),
        ok: res.ok,
        rolledBackOfflineTo: res.summary.rolledBackOfflineTo,
        activeReleaseId: res.snapshot.activeReleaseId,
        readyOffline: res.snapshot.readyOffline,
      };
    });
    assert.equal(r7e.ok, true);
    assert.equal(r7e.rolledBackOfflineTo, "2026-12-10-p5-r1");
    assert.equal(r7e.activeReleaseId, "2026-12-10-p5-r1");
    assert.equal(r7e.readyOffline, true);

    results.gates.gate7AssetCorruptionAndSelfHealing = {
      status: "PASS",
      offlineIndexRebuild: r7a,
      fontBitFlipRepair: r7b,
      packCorruptionRepair: r7c,
      shellCorruptionRepair: r7d,
      offlineDamagedActiveFallbackRollback: r7e,
    };
    await context.close();
  }

  // =========================================================================
  // GATE 8: App-Shell & Content-Release Compatibility Enforcement
  // =========================================================================
  console.log("[8/10] App-shell & content-release compatibility enforcement...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();
    await page.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);

    const compat = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const swMeta = await new Promise((resolve) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => resolve(e.data);
        navigator.serviceWorker.controller.postMessage("meta", [ch.port2]);
      });
      const schemaReject = await api.installer.installOrUpdate({
        manifestPath: "releases/2026-12-10-p6b-incompat-schema/manifest.json",
        bypassSaveDataCheck: true,
      });
      const contractReject = await api.installer.installOrUpdate({
        manifestPath: "releases/2026-12-10-p6b-incompat-contract/manifest.json",
        bypassSaveDataCheck: true,
      });
      const after = await api.installer.reconcile();
      return {
        swMeta,
        schemaRejectState: schemaReject.state,
        contractRejectState: contractReject.state,
        preservedActiveReleaseId: after.activeReleaseId,
        preservedReadyOffline: after.readyOffline,
      };
    });

    assert.equal(compat.swMeta.appSchemaVersion, 2);
    assert.equal(compat.swMeta.readerContractVersion, "fathaker-v2.0");
    assert.equal(compat.schemaRejectState, "incompatible_release");
    assert.equal(compat.contractRejectState, "incompatible_release");
    assert.equal(compat.preservedActiveReleaseId, "2026-12-10-p5-r1");
    assert.equal(compat.preservedReadyOffline, true);

    results.gates.gate8AppShellAndReleaseCompatibility = {
      status: "PASS",
      ...compat,
    };
    await context.close();
  }

  // =========================================================================
  // GATE 9: Real POSIX SIGKILL During INCOMPLETE Initial Installation (Mid-IDB Write)
  // =========================================================================
  console.log("[9/10] Real browser process SIGKILL during INCOMPLETE initial installation -> recovery & offline boot...");
  {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-p6b-sigkill-init-"));
    const port9 = BASE_PORT + 1;
    let srv9 = await startProductServer(tmpRepo, port9);
    const url9 = `http://127.0.0.1:${port9}`;

    try {
      // Phase 9A: Launch persistent browser, stall after 4 packs are written to IDB, then SIGKILL Chromium!
      const ctx1 = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport: { width: 1280, height: 860 },
        locale: "ar-EG",
      });
      const page1 = ctx1.pages()[0] || (await ctx1.newPage());

      let packsDelivered = 0;
      await ctx1.route("**/content-v2/packs/**", async (route) => {
        packsDelivered += 1;
        if (packsDelivered <= 4) {
          return route.continue();
        }
        // Hold the 5th pack indefinitely so installer is genuinely mid-install when SIGKILL hits!
        await new Promise(() => {});
      });

      await page1.goto(url9 + "/", { waitUntil: "domcontentloaded" });
      // `packsDownloaded` increments strictly AFTER `putPack(..., durability: "strict")` commits!
      // Wait for font-assets + 4 JSON packs = 5 packs committed while `activeReleaseId` is still null.
      await page1.waitForFunction(
        () => {
          const s = window.__FATHAKER_V2_PRODUCT__?.getInstallState();
          return Boolean(s && s.packsDownloaded >= 5 && !s.activeReleaseId);
        },
        null,
        { timeout: 25000 },
      );

      // Abrupt real OS SIGKILL of the live Chromium process tree!
      const killedPids9 = await sigkillProfileProcesses(profileDir);
      await ctx1.close().catch(() => {});

      // Phase 9B: Relaunch persistent Chromium on the EXACT same profileDir -> inspect recovery & reuse!
      const ctx2 = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport: { width: 1280, height: 860 },
        locale: "ar-EG",
      });
      const page2 = ctx2.pages()[0] || (await ctx2.newPage());
      await page2.goto(url9 + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
      await waitForReadyOffline(page2);

      const recoverySnap = await page2.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getInstallState());
      assert.equal(recoverySnap.state, "ready_offline");
      assert.equal(recoverySnap.activeReleaseId, "2026-12-10-p5-r1");
      assert.ok(recoverySnap.packsReused >= 3, `Expected >= 3 packs reused after SIGKILL, got ${recoverySnap.packsReused}`);
      await shot(page2, "p6b_04_sigkill_incomplete_install_recovered.png");
      await ctx2.close();

      // Phase 9C: Stop server completely and verify cold offline boot works after recovery!
      await stopServer(srv9);
      srv9 = null;
      const ctx3 = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport: { width: 1280, height: 860 },
        locale: "ar-EG",
      });
      const page3 = ctx3.pages()[0] || (await ctx3.newPage());
      const tOff0 = performance.now();
      await page3.goto(url9 + "/verses/mushaf/", { waitUntil: "domcontentloaded" });
      await waitForReadyOffline(page3);
      await page3.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
      const offlineColdMs = +(performance.now() - tOff0).toFixed(2);
      await ctx3.close();

      results.gates.gate9SigkillDuringIncompleteInitialInstall = {
        status: "PASS",
        killedBrowserPids: killedPids9,
        packsReusedAfterSigkill: recoverySnap.packsReused,
        reusedBytesAfterSigkill: recoverySnap.reusedBytes,
        deadServerOfflineBootMs: offlineColdMs,
      };
    } finally {
      await stopServer(srv9);
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }

  // =========================================================================
  // GATE 10: Real POSIX SIGKILL Mid-Update (R1 -> R2, After Pack Write Before Activation)
  //          + Dead-Server Offline Recovery on R1 + Online Resume to R2
  // =========================================================================
  console.log("[10/10] Real browser process SIGKILL mid-update (R1->R2) + dead-server offline boot on R1 + resume to R2...");
  {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-p6b-sigkill-upd-"));
    const port10 = BASE_PORT + 2;
    let srv10 = await startProductServer(tmpRepo, port10);
    const url10 = `http://127.0.0.1:${port10}`;

    try {
      // Phase 10A: Complete R1 install & save user-owned data
      const ctx1 = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport: { width: 1280, height: 860 },
        locale: "ar-EG",
      });
      const page1 = ctx1.pages()[0] || (await ctx1.newPage());
      await page1.goto(url10 + "/", { waitUntil: "domcontentloaded" });
      await waitForReadyOffline(page1);

      await page1.evaluate(async () => {
        const api = window.__FATHAKER_V2_PRODUCT__;
        const db = await new Promise((resolve, reject) => {
          const r = indexedDB.open(api.dbName, 1);
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        await new Promise((resolve, reject) => {
          const tx = db.transaction("personal", "readwrite", { durability: "strict" });
          const st = tx.objectStore("personal");
          st.put(["2:286", "36:1"], "favorites");
          st.put({ page: 106, verseKey: "5:1", mode: "printed", updatedAt: 1734000009000 }, "readingPosition");
          st.put("dark", "theme");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      });

      // Start R1 -> R2 update; let the 1st changed R2 pack write to IDB, stall on the 2nd changed pack!
      let r2PackFetches = 0;
      await ctx1.route("**/content-v2/packs/**", async (route) => {
        r2PackFetches += 1;
        if (r2PackFetches === 1) return route.continue();
        await new Promise(() => {}); // stall before 2nd changed pack / activation!
      });

      await page1.evaluate(() => {
        void window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate({
          channelPath: "channels/private-dev-r2.json",
          bypassSaveDataCheck: true,
        });
      });

      // Wait until the 1st changed R2 pack is committed in IDB (`packsDownloaded >= 1`) while `activeReleaseId` is STILL R1!
      await page1.waitForFunction(
        () => {
          const s = window.__FATHAKER_V2_PRODUCT__?.getInstallState();
          return Boolean(
            s &&
              s.targetReleaseId === "2026-12-10-p5-r2" &&
              s.packsDownloaded >= 1 &&
              s.activeReleaseId === "2026-12-10-p5-r1",
          );
        },
        null,
        { timeout: 25000 },
      );

      // SIGKILL Chromium AND kill the HTTP server simultaneously!
      const killedPids10 = await sigkillProfileProcesses(profileDir);
      await ctx1.close().catch(() => {});
      await stopServer(srv10);
      srv10 = null;

      // Phase 10B: Relaunch persistent Chromium with DEAD SERVER (100% offline!)
      const ctx2 = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport: { width: 1280, height: 860 },
        locale: "ar-EG",
      });
      const page2 = ctx2.pages()[0] || (await ctx2.newPage());
      const tDead0 = performance.now();
      await page2.goto(url10 + "/verses/mushaf/#page=106", { waitUntil: "domcontentloaded" });
      await waitForReadyOffline(page2);
      await page2.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
      const deadServerR1BootMs = +(performance.now() - tDead0).toFixed(2);

      const offlineR1State = await page2.evaluate(() => ({
        snap: window.__FATHAKER_V2_PRODUCT__.getInstallState(),
        personal: window.__FATHAKER_V2_PRODUCT__.getPersonal(),
      }));
      assert.equal(offlineR1State.snap.activeReleaseId, "2026-12-10-p5-r1");
      assert.equal(offlineR1State.snap.readyOffline, true);
      assert.deepEqual(offlineR1State.personal.favoriteAyahs, ["2:286", "36:1"]);
      assert.equal(offlineR1State.personal.readingPosition.page, 106);
      await shot(page2, "p6b_05_sigkill_mid_update_r1_offline_intact.png");

      // Phase 10C: Restart server & resume R2 update -> verify pre-SIGKILL R2 pack is REUSED (9/10 reused!)
      srv10 = await startProductServer(tmpRepo, port10);
      const resumedR2 = await page2.evaluate(() =>
        window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate({
          channelPath: "channels/private-dev-r2.json",
          bypassSaveDataCheck: true,
        }),
      );
      assert.equal(resumedR2.activeReleaseId, "2026-12-10-p5-r2");
      assert.equal(resumedR2.previousReleaseId, "2026-12-10-p5-r1");
      assert.equal(resumedR2.readyOffline, true);
      assert.equal(resumedR2.packsReused, 9, `Expected 9 reused packs (8 R1 + 1 pre-SIGKILL R2), got ${resumedR2.packsReused}`);
      assert.equal(resumedR2.packsDownloaded, 1, `Expected only 1 remaining pack downloaded, got ${resumedR2.packsDownloaded}`);

      const personalAfterR2 = await page2.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getPersonal());
      assert.deepEqual(personalAfterR2.favoriteAyahs, ["2:286", "36:1"]);
      assert.equal(personalAfterR2.readingPosition.page, 106);
      await ctx2.close();

      results.gates.gate10SigkillMidUpdateAndResume = {
        status: "PASS",
        killedBrowserPids: killedPids10,
        deadServerOfflineR1Active: offlineR1State.snap.activeReleaseId,
        deadServerOfflineBootMs: deadServerR1BootMs,
        resumedR2PacksReused: resumedR2.packsReused,
        resumedR2PacksDownloaded: resumedR2.packsDownloaded,
        userDataPreservedAcrossSigkillAndUpdate: true,
      };
    } finally {
      await stopServer(srv10);
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }

  // =========================================================================
  // GATE 11: Stored Quran Content Integrity (Schema-Valid Single-Diacritic Mutation)
  // =========================================================================
  console.log("[11/14] Stored Quran content integrity (schema-valid single-diacritic mutation detection & surgical repair)...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();
    await page.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);

    const g11 = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const manifest = await api.getProvider().getRawManifestV2();
      const hafsMeta = manifest.packs.find((p) => p.id === "quran-script-qpc-hafs");
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open(api.dbName, 1);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const rec = await new Promise((resolve) => {
        const req = db.transaction("packs", "readonly").objectStore("packs").get(hafsMeta.packSha256);
        req.onsuccess = () => resolve(req.result);
      });
      const originalToken0 = rec.data.tokens[0]; // بِسۡمِ
      // Mutate a SINGLE Arabic diacritic (kasra -> fatha): 100% AJV schema-valid & IDENTICAL byte length!
      const mutatedToken0 = originalToken0.replace("\u0650", "\u064E");
      const mutatedRec = {
        ...rec,
        data: { ...rec.data, tokens: [mutatedToken0, ...rec.data.tokens.slice(1)] },
      };
      await new Promise((resolve, reject) => {
        const tx = db.transaction("packs", "readwrite", { durability: "strict" });
        tx.objectStore("packs").put(mutatedRec);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();

      // Deep verification MUST detect the schema-valid Quran text tampering via canonical JSON SHA-256!
      const detected = await api.installer.reconcile({ deepVerify: true });
      const repaired = await api.verifyAndRepair();

      // Verify exact canonical token 0 is restored after surgical repair!
      const p1 = await api.getProvider().getPage(1);
      const firstLine = p1.lines.find((l) => l.t === "ayah");
      const restoredToken0 = firstLine.tokens[0].h;

      return {
        originalToken0,
        mutatedToken0,
        detectedState: detected.state,
        detectedReadyOffline: detected.readyOffline,
        repairedOk: repaired.ok,
        repairedPacks: repaired.summary.repairedPacks,
        packsReused: repaired.snapshot.packsReused,
        restoredToken0,
      };
    });

    assert.notEqual(g11.mutatedToken0, g11.originalToken0);
    assert.equal(g11.detectedState, "verification_failed");
    assert.equal(g11.detectedReadyOffline, false);
    assert.equal(g11.repairedOk, true);
    assert.ok(g11.repairedPacks.includes("quran-script-qpc-hafs"), `Expected quran-script-qpc-hafs repaired, got ${g11.repairedPacks}`);
    assert.equal(g11.packsReused, 9, `Expected 9 intact packs reused, got ${g11.packsReused}`);
    assert.equal(g11.restoredToken0, g11.originalToken0, "Canonical Bismillah token must be byte-identically restored");

    results.gates.gate11StoredQuranContentIntegrity = { status: "PASS", ...g11 };
    await context.close();
  }

  // =========================================================================
  // GATE 12: Concurrent Multi-Tab Personal Data Writes & Zero LocalStorage Resurrection
  // =========================================================================
  console.log("[12/14] Concurrent multi-tab personal writes & zero production localStorage resurrection...");
  {
    const r1Man = JSON.parse(fs.readFileSync(path.join(tmpRepo, "releases/2026-12-10-p5-r1/manifest.json"), "utf8"));
    const radioPackPath = r1Man.packs.find((p) => p.id === "radio-catalog").artifacts[0].path;
    const radioPack = JSON.parse(fs.readFileSync(path.join(tmpRepo, radioPackPath), "utf8"));
    const st0 = radioPack.stations[0];
    const st1 = radioPack.stations[1];
    const st2 = radioPack.stations[2];

    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    await context.addInitScript(
      ({ slug }) => {
        if (!localStorage.getItem("__p6b_g12_seeded")) {
          localStorage.setItem("fathaker-theme", "dark");
          localStorage.setItem("fathaker-reading-page", "42");
          localStorage.setItem("fathaker_liked_radios", JSON.stringify([slug]));
          localStorage.setItem("__p6b_g12_seeded", "1");
        }
      },
      { slug: st0.slug },
    );

    const tabA = await context.newPage();
    const tabB = await context.newPage();
    await Promise.all([
      tabA.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" }),
      tabB.goto(BASE_URL + "/radio/", { waitUntil: "domcontentloaded" }),
    ]);
    await Promise.all([waitForReadyOffline(tabA), waitForReadyOffline(tabB)]);
    await tabB.waitForTimeout(250);

    // Fire simultaneous independent mutations from Tab A and Tab B concurrently!
    await Promise.all([
      tabA.evaluate(async (id1) => {
        const api = window.__FATHAKER_V2_PRODUCT__;
        await api.toggleFavoriteAyah("1:1");
        await api.saveBookmark({ page: 42, verseKey: "2:255", mode: "printed" }, "البقرة");
        await api.setReaderPreference("fontScale", 130);
        await api.toggleFavoriteStation(id1);
      }, st1.id),
      tabB.evaluate(async (id2) => {
        const api = window.__FATHAKER_V2_PRODUCT__;
        await api.toggleFavoriteAyah("112:1");
        await api.saveBookmark({ page: 293, verseKey: "18:1", mode: "printed" }, "الكهف");
        await api.setReaderPreference("showMutashabihat", true);
        await api.toggleFavoriteStation(id2);
      }, st2.id),
    ]);

    const afterConcurrent = await tabA.evaluate(async () => {
      return window.__FATHAKER_V2_PRODUCT__.loadPersonalData();
    });
    assert.ok(afterConcurrent.favoriteAyahs.includes("1:1"), "Tab A favorite 1:1 must survive concurrent Tab B write");
    assert.ok(afterConcurrent.favoriteAyahs.includes("112:1"), "Tab B favorite 112:1 must survive concurrent Tab A write");
    assert.ok(afterConcurrent.bookmarks.some((b) => b.verseKey === "2:255"), "Tab A bookmark 2:255 must survive");
    assert.ok(afterConcurrent.bookmarks.some((b) => b.verseKey === "18:1"), "Tab B bookmark 18:1 must survive");
    assert.equal(afterConcurrent.fontScale, 130);
    assert.equal(afterConcurrent.showMutashabihat, true);
    assert.ok(afterConcurrent.favoriteStations.includes(st0.id), "Initial production liked radio must be present");
    assert.ok(afterConcurrent.favoriteStations.includes(st1.id), "Tab A liked radio must survive");
    assert.ok(afterConcurrent.favoriteStations.includes(st2.id), "Tab B liked radio must survive");

    // Delete imported liked station, delete a favorite ayah, delete a bookmark, and clear readingPosition
    // WHILE production localStorage keys (`fathaker_liked_radios`, `fathaker-reading-page`) STILL remain!
    await tabA.evaluate(async (origStationId) => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      await api.toggleFavoriteStation(origStationId); // remove st0 imported from localStorage
      await api.toggleFavoriteAyah("1:1");
      await api.removeBookmark("2:255");
      await api.clearReadingPosition();
    }, st0.id);

    // Reload BOTH routes and verify ZERO deleted items are resurrected by production localStorage!
    await tabA.reload({ waitUntil: "domcontentloaded" });
    await waitForReadyOffline(tabA);
    await tabB.reload({ waitUntil: "domcontentloaded" });
    await waitForReadyOffline(tabB);
    await tabB.waitForTimeout(250);

    const afterReload = await tabA.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const p = await api.loadPersonalData();
      return {
        personal: p,
        lsLikedStillPresent: Boolean(localStorage.getItem("fathaker_liked_radios")),
        lsPageStillPresent: Boolean(localStorage.getItem("fathaker-reading-page")),
      };
    });

    assert.equal(afterReload.lsLikedStillPresent, true);
    assert.equal(afterReload.lsPageStillPresent, true);
    assert.ok(!afterReload.personal.favoriteStations.includes(st0.id), "Deleted liked station MUST NOT be resurrected by fathaker_liked_radios");
    assert.ok(!afterReload.personal.favoriteAyahs.includes("1:1"), "Deleted favorite ayah MUST NOT be resurrected");
    assert.ok(!afterReload.personal.bookmarks.some((b) => b.verseKey === "2:255"), "Deleted bookmark MUST NOT be resurrected");
    assert.equal(afterReload.personal.readingPosition, null, "Cleared readingPosition MUST NOT be resurrected by fathaker-reading-page");
    assert.ok(afterReload.personal.favoriteAyahs.includes("112:1"), "Remaining favorite 112:1 must persist");
    assert.ok(afterReload.personal.bookmarks.some((b) => b.verseKey === "18:1"), "Remaining bookmark 18:1 must persist");

    results.gates.gate12ConcurrentPersonalAndNoResurrection = {
      status: "PASS",
      concurrentWritesMerged: {
        favoriteAyahs: afterConcurrent.favoriteAyahs,
        bookmarkKeys: afterConcurrent.bookmarks.map((b) => b.verseKey),
        favoriteStationsCount: afterConcurrent.favoriteStations.length,
        fontScale: afterConcurrent.fontScale,
        showMutashabihat: afterConcurrent.showMutashabihat,
      },
      postDeleteReloadNoResurrection: {
        favoriteStations: afterReload.personal.favoriteStations,
        favoriteAyahs: afterReload.personal.favoriteAyahs,
        bookmarkKeys: afterReload.personal.bookmarks.map((b) => b.verseKey),
        readingPosition: afterReload.personal.readingPosition,
      },
    };
    await context.close();
  }

  // =========================================================================
  // GATE 13: Cache Storage Asset Lifecycle GC (`deletedAssets >= 1` + Active/Rollback/Leased Preservation)
  // =========================================================================
  console.log("[13/14] Cache Storage asset lifecycle GC (reclaiming unreferenced OTF font while preserving active/rollback/leased WOFF2)...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });

    // Start channel pointing at R1-otf (distinct DigitalKhattV2.otf in Cache Storage!)
    let channelTarget13 = "channels/private-dev-g13-otf.json";
    let channelSigTarget13 = "channels/private-dev-g13-otf.sig.json";
    await context.route("**/content-v2/channels/private-dev.json", async (route) => {
      const body = fs.readFileSync(path.join(tmpRepo, channelTarget13), "utf8");
      return route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body });
    });
    await context.route("**/content-v2/channels/private-dev.sig.json", async (route) => {
      const body = fs.readFileSync(path.join(tmpRepo, channelSigTarget13), "utf8");
      return route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body });
    });

    // Tab A installs & pins R1-otf (holding a live lease on DigitalKhattV2.otf!)
    const tabA = await context.newPage();
    await tabA.goto(BASE_URL + "/verses/mushaf/", { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(tabA);
    assert.equal(
      await tabA.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getPinnedReleaseId()),
      "2026-12-10-p5-r1-otf",
    );

    // Tab B upgrades R1-otf -> R1 (WOFF2) -> R2 (WOFF2), adopting R2 so ONLY Tab A leases R1-otf!
    const tabB = await context.newPage();
    await tabB.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(tabB);

    channelTarget13 = "channels/private-dev.json";
    channelSigTarget13 = "channels/private-dev.sig.json";
    await tabB.evaluate(() =>
      window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate({
        manifestPath: "releases/2026-12-10-p5-r1/manifest.json",
        bypassSaveDataCheck: true,
      }),
    );
    channelTarget13 = "channels/private-dev-r2.json";
    channelSigTarget13 = "channels/private-dev-r2.sig.json";
    await tabB.evaluate(async () => {
      await window.__FATHAKER_V2_PRODUCT__.installer.installOrUpdate({
        channelPath: "channels/private-dev-r2.json",
        bypassSaveDataCheck: true,
      });
      await window.__FATHAKER_V2_PRODUCT__.adoptActiveRelease();
    });

    // While Tab A is open & leases R1-otf: Cache Storage MUST preserve BOTH OTF (leased) AND WOFF2 (active/rollback)!
    const whileLeased = await tabB.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const gc = await api.runGc();
      const cache = await caches.open(api.assetCacheName);
      const urls = (await cache.keys()).map((r) => new URL(r.url).pathname).sort();
      return { gc, urls };
    });
    assert.ok(whileLeased.urls.some((u) => u.endsWith(".otf")), `Leased OTF font must remain in Cache Storage: ${whileLeased.urls}`);
    assert.ok(whileLeased.urls.some((u) => u.includes("DigitalKhattV2") && u.endsWith(".woff2")), "Active WOFF2 font must remain in Cache Storage");

    // Close Tab A -> run GC -> unreferenced DigitalKhattV2.otf MUST be deleted from Cache Storage (`deletedAssets >= 1`)!
    await tabA.close();
    await tabB.waitForTimeout(200);
    const afterClose = await tabB.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      const gc = await api.runGc();
      const cache = await caches.open(api.assetCacheName);
      const urls = (await cache.keys()).map((r) => new URL(r.url).pathname).sort();
      return { gc, urls };
    });

    assert.ok(afterClose.gc.deletedAssets >= 1, `Expected >= 1 unreferenced Cache Storage asset deleted, got ${afterClose.gc.deletedAssets}`);
    assert.ok(!afterClose.urls.some((u) => u.endsWith(".otf")), `Unreferenced OTF font must be reclaimed from Cache Storage: ${afterClose.urls}`);
    assert.equal(afterClose.urls.length, 4, `All 4 active/rollback WOFF2 fonts must remain intact, got ${afterClose.urls.length}`);

    results.gates.gate13CacheStorageLifecycleGC = {
      status: "PASS",
      assetsWhileOtfLeasedCount: whileLeased.urls.length,
      deletedAssetsAfterLeaseRelease: afterClose.gc.deletedAssets,
      remainingProtectedAssetsCount: afterClose.urls.length,
    };
    await context.close();
  }

  // =========================================================================
  // GATE 14: Fallback IndexedDB Lock Fencing (Expired Owner Blocked From Activation & GC)
  // =========================================================================
  console.log("[14/14] Fallback IndexedDB lock fencing (expired lock holder blocked from commit activation & GC)...");
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ar-EG" });
    const page = await context.newPage();
    await page.goto(BASE_URL + encodeURI("/المكتبة/"), { waitUntil: "domcontentloaded" });
    await waitForReadyOffline(page);

    // Stage R2 packs cleanly first so R2 exists as "verified" while R1 is active (ready to test fenced activation!)
    await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      await api.installer.installOrUpdate({
        channelPath: "channels/private-dev-r2.json",
        bypassSaveDataCheck: true,
      });
      await api.rollback(); // active = R1, previous = R2 (status="previous", verified!)
    });

    const g14 = await page.evaluate(async () => {
      const api = window.__FATHAKER_V2_PRODUCT__;
      // Plant an orphan pack + orphan cache entry to verify expired holder's GC does NOT touch either!
      const orphanSha = "e".repeat(64);
      const orphanAssetUrl = "/content-v2/assets/orphan-fencing-test.woff2";
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open(api.dbName, 1);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("packs", "readwrite", { durability: "strict" });
        tx.objectStore("packs").put({
          packSha256: orphanSha,
          packId: "orphan-fence",
          decodedSha256: orphanSha,
          decodedBytes: 128,
          data: { schema: 2 },
          storedAt: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      const cache = await caches.open(api.assetCacheName);
      await cache.put(orphanAssetUrl, new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));

      // 1. Stale owner A acquires fallback IDB lock with short 120ms TTL, then expires
      const acquiredA = await api.acquireFallbackLock("stale-owner-A", 120);
      await new Promise((r) => setTimeout(r, 220));

      // 2. Active owner B legitimately takes over expired lock
      const acquiredB = await api.acquireFallbackLock("active-owner-B", 10_000);

      // 3. Stale owner A attempts fenced activation R1 -> R2 -> MUST throw InstallerLockLostError!
      let activationErrorName = null;
      try {
        await api.commitActiveReleaseFenced("2026-12-10-p5-r2", "2026-12-10-p5-r1", "stale-owner-A");
      } catch (err) {
        activationErrorName = err?.name || String(err);
      }

      // 4. Stale owner A attempts fenced GC -> MUST throw InstallerLockLostError AND leave orphan untouched!
      let gcErrorName = null;
      try {
        await api.runGc({ expectedLockOwnerId: "stale-owner-A" });
      } catch (err) {
        gcErrorName = err?.name || String(err);
      }

      const activeAfterStale = (await api.installer.reconcile()).activeReleaseId;
      const orphanAssetStillThere = Boolean(await cache.match(orphanAssetUrl));

      // 5. Mid-Cache-GC lock-expiry race: release B, then owner C holds a short lock that passes the IDB transaction,
      //    then expires BEFORE async Cache Storage deletion while newer installer owner D takes over
      //    -> owner C MUST abort with InstallerLockLostError and MUST NOT delete the Cache Storage asset!
      await api.releaseFallbackLock("active-owner-B");
      const acquiredC = await api.acquireFallbackLock("expiring-gc-owner-C", 120);
      let midCacheGcErrorName = null;
      try {
        await api.runGc({
          expectedLockOwnerId: "expiring-gc-owner-C",
          beforeAssetDelete: async () => {
            // Wait for owner C's lock to expire AFTER the IDB transaction committed, then let owner D take over!
            await new Promise((r) => setTimeout(r, 200));
            const tookOver = await api.acquireFallbackLock("newer-installer-owner-D", 10_000);
            if (!tookOver) throw new Error("Expected owner D to take over expired lock C");
          },
        });
      } catch (err) {
        midCacheGcErrorName = err?.name || String(err);
      }
      const orphanAssetSurvivedMidCacheExpiry = Boolean(await cache.match(orphanAssetUrl));

      // 6. Legitimate owner D runs fenced GC -> MUST succeed and clean up orphan!
      const ownerDGc = await api.runGc({ expectedLockOwnerId: "newer-installer-owner-D" });
      const orphanAssetAfterOwnerD = Boolean(await cache.match(orphanAssetUrl));
      await api.releaseFallbackLock("newer-installer-owner-D");

      return {
        acquiredA,
        acquiredB,
        acquiredC,
        activationErrorName,
        gcErrorName,
        midCacheGcErrorName,
        activeAfterStale,
        orphanAssetStillThere,
        orphanAssetSurvivedMidCacheExpiry,
        ownerDGcDeletedAssets: ownerDGc.deletedAssets,
        orphanAssetAfterOwnerD,
      };
    });

    assert.equal(g14.acquiredA, true);
    assert.equal(g14.acquiredB, true);
    assert.equal(g14.acquiredC, true);
    assert.equal(g14.activationErrorName, "InstallerLockLostError");
    assert.equal(g14.gcErrorName, "InstallerLockLostError");
    assert.equal(g14.midCacheGcErrorName, "InstallerLockLostError", "Expired GC owner MUST abort before async Cache Storage deletion");
    assert.equal(g14.activeAfterStale, "2026-12-10-p5-r1", "Expired lock holder MUST NOT flip activeReleaseId");
    assert.equal(g14.orphanAssetStillThere, true, "Expired lock holder MUST NOT delete Cache Storage assets");
    assert.equal(g14.orphanAssetSurvivedMidCacheExpiry, true, "Asset MUST survive mid-Cache-GC lock expiry");
    assert.ok(g14.ownerDGcDeletedAssets >= 1);
    assert.equal(g14.orphanAssetAfterOwnerD, false);

    results.gates.gate14FallbackLockFencing = { status: "PASS", ...g14 };
    await context.close();
  }

  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2), "utf8");
  console.log("\nALL 14 PHASE 6B RELIABILITY & PRE-CLOSURE GATES PASSED!");
  console.log(JSON.stringify({ gates: Object.fromEntries(Object.entries(results.gates).map(([k, v]) => [k, v.status])), outJson: OUT_JSON }, null, 2));
} finally {
  await browser.close();
  await stopServer(mainServer);
  fs.rmSync(tmpRepo, { recursive: true, force: true });
}
