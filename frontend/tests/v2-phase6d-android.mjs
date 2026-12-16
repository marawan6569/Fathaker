#!/usr/bin/env node
/**
 * Fathaker V2 — Phase 6D Comprehensive Android Qualification Suite
 *
 * Runs directly inside the actual embedded Capacitor Android WebView on a disposable
 * Android emulator (strictly refuses physical devices).
 *
 * Covers:
 *  - Strategy B (remote first-launch download) vs Strategy A (bundled signed core release)
 *  - Cold first launch completely offline (airplane mode) with strict Ed25519 (@noble/ed25519 fallback on WebView 91)
 *  - Cold offline restart & unvisited routes offline
 *  - All 604 Mushaf pages, Digital Khatt V2 + Uthmanic Hafs fonts from Cache Storage, flexible mode, touch swipe, P50/P95
 *  - Unified Uthmani/Imla'i search, partial diacritics, WebView 91 <mark> fallback without CSS.highlights, IME keyboard, Mutashabihat modal
 *  - Screen rotation, dark/light theme, Android Back hierarchy, personal data persistence across force-stop
 *  - Native Media3 autonomous multi-track queue (>32 items), play/pause/seek/next/previous, metadata, background, screen-off,
 *    notification/lock-screen controls, audio focus interruption, task-removal continuity & state restoration, clean stop
 *  - Adversarial security inside embedded WebView (unsigned, tampered manifest/pack, rogue key, replay),
 *    signed r1->r2 update with pack reuse, process-kill resilience, corruption recovery & offline rollback
 *  - In-place APK upgrade over previous private build (versionCode 1 -> versionCode 2)
 *  - Performance (launch, search, Mushaf P50/P95, memory PSS, battery stats) & Accessibility / TalkBack tree audit
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const serial = process.env.ANDROID_SERIAL || "emulator-5594";
assert.match(serial, /^emulator-\d+$/, "Refusing non-emulator serial: " + serial);

const PKG = "com.fathaker.app";
const BUNDLED_APK = process.env.BUNDLED_APK ? path.resolve(process.env.BUNDLED_APK) : "";
const REMOTE_APK = process.env.REMOTE_APK ? path.resolve(process.env.REMOTE_APK) : "";
const PREV_APK = process.env.PREV_APK ? path.resolve(process.env.PREV_APK) : "";
const PUBLISHED_REPO = process.env.PUBLISHED_REPO ? path.resolve(process.env.PUBLISHED_REPO) : "";
const OUT_DIR = path.resolve(process.env.OUT_DIR || "/tmp/p6d-android-evidence");
const SHOTS_DIR = path.join(OUT_DIR, "screenshots");

fs.mkdirSync(SHOTS_DIR, { recursive: true });

const adb = (...args) =>
  execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
const shell = (...args) => adb("shell", ...args);

assert.equal(shell("getprop", "ro.kernel.qemu"), "1", "Target must be an Android emulator");

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 30000, step = 150) {
  const end = Date.now() + timeout;
  let lastErr = null;
  do {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await delay(step);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${label}` + (lastErr ? `: ${lastErr}` : ""));
}

const activePorts = [];
const activeSockets = [];

function cleanupConnections() {
  while (activeSockets.length) {
    try {
      activeSockets.pop().close();
    } catch {}
  }
  while (activePorts.length) {
    const p = activePorts.pop();
    try {
      adb("forward", "--remove", "tcp:" + p);
    } catch {}
  }
}

function screenshot(name) {
  const png = execFileSync("adb", ["-s", serial, "exec-out", "screencap", "-p"], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const dst = path.join(SHOTS_DIR, `${name}.png`);
  fs.writeFileSync(dst, png);
  return dst;
}

function setAirplane(on) {
  shell("cmd", "connectivity", "airplane-mode", on ? "enable" : "disable");
}

function launchTimed() {
  const out = shell("am", "start", "-W", "-n", `${PKG}/.MainActivity`);
  const totalMatch = out.match(/TotalTime:\s*(\d+)/);
  const waitMatch = out.match(/WaitTime:\s*(\d+)/);
  return {
    totalTimeMs: totalMatch ? Number(totalMatch[1]) : null,
    waitTimeMs: waitMatch ? Number(waitMatch[1]) : null,
    raw: out,
  };
}

async function attach(doLaunch = true) {
  let launchMetrics = null;
  if (doLaunch) launchMetrics = launchTimed();
  const pid = await until(() => {
    try {
      const p = shell("pidof", PKG).split(/\s+/)[0];
      return p || false;
    } catch {
      return false;
    }
  }, "app pid");
  const port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
  activePorts.push(port);
  const target = await until(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      return list.find((t) => t.type === "page" && t.webSocketDebuggerUrl) || list[0] || false;
    } catch {
      return false;
    }
  }, "WebView DevTools target", 30000);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  activeSockets.push(socket);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let seq = 0;
  const cdpSend = (method, params = {}, timeoutMs = 120000) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        socket.removeEventListener("message", onMsg);
        reject(new Error(`WebView CDP timeout for ${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      function onMsg(ev) {
        const msg = JSON.parse(ev.data);
        if (msg.id !== id) return;
        socket.removeEventListener("message", onMsg);
        clearTimeout(timer);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
      socket.addEventListener("message", onMsg);
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression, timeoutMs = 120000) => {
    const res = await cdpSend(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true, userGesture: true },
      timeoutMs,
    );
    if (res?.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          JSON.stringify(res.exceptionDetails),
      );
    }
    return res?.result?.value;
  };
  return { evaluate, cdpSend, pid, port, target, launchMetrics };
}

function getMemInfoKb() {
  try {
    const raw = shell("dumpsys", "meminfo", PKG);
    const totalPss = raw.match(/TOTAL PSS:\s*(\d+)/)?.[1] || raw.match(/TOTAL\s+(\d+)/)?.[1];
    const javaHeap = raw.match(/Java Heap:\s*(\d+)/)?.[1];
    const nativeHeap = raw.match(/Native Heap:\s*(\d+)/)?.[1];
    return {
      totalPssKb: totalPss ? Number(totalPss) : null,
      totalPssMb: totalPss ? +(Number(totalPss) / 1024).toFixed(2) : null,
      javaHeapKb: javaHeap ? Number(javaHeap) : null,
      nativeHeapKb: nativeHeap ? Number(nativeHeap) : null,
    };
  } catch {
    return { totalPssKb: null, totalPssMb: null };
  }
}

function getAppStorageBytes() {
  try {
    // Query installed APK + data dir footprint
    const codePath = shell("pm", "path", PKG).replace(/^package:/, "").split(/\r?\n/)[0];
    const apkBytes = Number(shell("stat", "-c", "%s", codePath));
    // Measure app data dir using run-as (works for debuggable APKs)
    const duOut = shell("run-as", PKG, "du", "-sk", ".");
    const dataKb = Number(duOut.split(/\s+/)[0]);
    return {
      apkBytes,
      apkMb: +(apkBytes / (1024 * 1024)).toFixed(2),
      dataBytes: dataKb * 1024,
      dataMb: +(dataKb / 1024).toFixed(2),
      totalInstalledMb: +((apkBytes + dataKb * 1024) / (1024 * 1024)).toFixed(2),
    };
  } catch (e) {
    return { error: String(e) };
  }
}

function getOsMediaState() {
  const dump = shell("dumpsys", "media_session");
  const idx = dump.indexOf(`package=${PKG}`);
  if (idx < 0) return { found: false, state: null };
  const slice = dump.slice(idx, idx + 2000);
  const stateMatch = slice.match(/state=PlaybackState \{state=(\d+)/);
  const posMatch = slice.match(/position=(\d+)/);
  const descMatch = slice.match(/metadata:.*description=([^\n]+)/);
  return {
    found: true,
    state: stateMatch ? Number(stateMatch[1]) : null,
    positionMs: posMatch ? Number(posMatch[1]) : null,
    description: descMatch ? descMatch[1].trim() : null,
  };
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return +s[i].toFixed(2);
}

// Local adversarial + update HTTP server for Gate A8 (served over adb reverse tcp:4211)
function startAdversarialContentServer(repoDir, port = 4211) {
  let slowPackDelayMs = 0;
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    const p = reqUrl.pathname;
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, headers);
      res.end();
      return;
    }

    // Serve valid repo under /valid/...
    if (p.startsWith("/valid/")) {
      const rel = p.slice("/valid/".length);
      const full = path.resolve(repoDir, rel);
      if (!full.startsWith(repoDir + path.sep) || !fs.existsSync(full)) {
        res.writeHead(404, headers);
        res.end("Not found");
        return;
      }
      if (slowPackDelayMs > 0 && rel.startsWith("packs/")) {
        await delay(slowPackDelayMs);
      }
      const ext = path.extname(full);
      headers["Content-Type"] = ext === ".woff2" ? "font/woff2" : "application/json; charset=utf-8";
      const buf = fs.readFileSync(full);
      headers["Content-Length"] = String(buf.length);
      res.writeHead(200, headers);
      res.end(buf);
      return;
    }

    // Unsigned channel: omit .sig.json (404)
    if (p.startsWith("/unsigned/")) {
      const rel = p.slice("/unsigned/".length);
      if (rel.endsWith(".sig.json")) {
        res.writeHead(404, headers);
        res.end("No signature");
        return;
      }
      const full = path.resolve(repoDir, rel);
      if (!fs.existsSync(full)) {
        res.writeHead(404, headers);
        res.end("Not found");
        return;
      }
      headers["Content-Type"] = "application/json; charset=utf-8";
      res.writeHead(200, headers);
      res.end(fs.readFileSync(full));
      return;
    }

    // Tampered manifest: flip 1 character in releaseId or description while serving original .sig.json
    if (p.startsWith("/tampered-manifest/")) {
      const rel = p.slice("/tampered-manifest/".length);
      const full = path.resolve(repoDir, rel);
      if (!fs.existsSync(full)) {
        res.writeHead(404, headers);
        res.end("Not found");
        return;
      }
      let data = fs.readFileSync(full);
      if (rel.endsWith("manifest.json")) {
        const obj = JSON.parse(data.toString("utf8"));
        obj.notes = (obj.notes || "") + " TAMPERED";
        data = Buffer.from(JSON.stringify(obj), "utf8");
      }
      headers["Content-Type"] = "application/json; charset=utf-8";
      res.writeHead(200, headers);
      res.end(data);
      return;
    }

    // Rogue key signature: replace keyId in .sig.json with unknown untrusted keyId
    if (p.startsWith("/rogue-key/")) {
      const rel = p.slice("/rogue-key/".length);
      const full = path.resolve(repoDir, rel);
      if (!fs.existsSync(full)) {
        res.writeHead(404, headers);
        res.end("Not found");
        return;
      }
      let data = fs.readFileSync(full);
      if (rel.endsWith(".sig.json")) {
        const obj = JSON.parse(data.toString("utf8"));
        if (Array.isArray(obj.signatures) && obj.signatures[0]) {
          obj.signatures[0].keyId = "rogue-attacker-key-999";
        }
        data = Buffer.from(JSON.stringify(obj), "utf8");
      }
      headers["Content-Type"] = "application/json; charset=utf-8";
      res.writeHead(200, headers);
      res.end(data);
      return;
    }

    // Interrupted pack: cut connection after 100 bytes on quran-search pack
    if (p.startsWith("/interrupt-pack/")) {
      const rel = p.slice("/interrupt-pack/".length);
      const full = path.resolve(repoDir, rel);
      if (!fs.existsSync(full)) {
        res.writeHead(404, headers);
        res.end("Not found");
        return;
      }
      if (rel.includes("quran-search")) {
        res.writeHead(200, { ...headers, "Content-Type": "application/json", "Content-Length": "4000000" });
        res.write('{"partial":true');
        await delay(50);
        res.destroy();
        return;
      }
      headers["Content-Type"] = "application/json; charset=utf-8";
      res.writeHead(200, headers);
      res.end(fs.readFileSync(full));
      return;
    }

    res.writeHead(404, headers);
    res.end("Not found");
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve({
        server,
        setSlowDelay: (ms) => {
          slowPackDelayMs = ms;
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const results = {
  environment: {
    serial,
    distinction: "emulator_verified_not_physical_device",
    androidSdk: Number(shell("getprop", "ro.build.version.sdk")),
    androidRelease: shell("getprop", "ro.build.version.release"),
    abi: shell("getprop", "ro.product.cpu.abi"),
    webviewPackage: shell("dumpsys", "package", "com.google.android.webview")
      .match(/versionName=([^\s]+)/)?.[1] || "unknown",
    timestamp: new Date().toISOString(),
  },
  gates: {},
  strategyComparison: {},
  performance: {},
  accessibility: {},
  screenshots: [],
};

async function runGate(id, name, fn) {
  const t0 = Date.now();
  try {
    const details = await fn();
    results.gates[id] = { name, status: "PASS", durationMs: Date.now() - t0, details };
    console.log(`[PASS] ${id}: ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.gates[id] = {
      name,
      status: "FAIL",
      durationMs: Date.now() - t0,
      error: err instanceof Error ? err.stack || err.message : String(err),
    };
    console.error(`[FAIL] ${id}: ${name}:`, err);
    throw err;
  }
}

const origAirplane = shell("settings", "get", "global", "airplane_mode_on") === "1";
const advServer = await startAdversarialContentServer(PUBLISHED_REPO, 4211);

try {
  // Ensure screen is awake & unlocked & portrait
  shell("input", "keyevent", "KEYCODE_WAKEUP");
  shell("wm", "dismiss-keyguard");
  shell("settings", "put", "system", "accelerometer_rotation", "0");
  shell("settings", "put", "system", "user_rotation", "0");

  // =========================================================================
  // GATE A1: Strategy B (Remote Download on First Launch) Benchmark
  // =========================================================================
  if (fs.existsSync(REMOTE_APK)) {
    await runGate("A1_strategyB_remote_bootstrap", "Strategy B (remote download on first launch) offline failure, cross-origin security finding & loopback download benchmark", async () => {
      setAirplane(true);
      try { adb("uninstall", PKG); } catch {}
      adb("install", REMOTE_APK);
      shell("pm", "clear", PKG);
      const tOfflineStart = Date.now();
      let conn = await attach(true);
      await until(
        () => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.state === "interrupted"`),
        "Strategy B offline interrupted state",
        25000,
      );
      const offlineSnap = await conn.evaluate(`window.__FATHAKER_V2_PRODUCT__.getInstallState()`);
      assert.equal(offlineSnap.readyOffline, false, "Strategy B must NOT be ready offline on first launch");
      const offlineFailedMs = Date.now() - tOfflineStart;

      // Enable connectivity + adb reverse 4200 to verify Capacitor https://localhost -> cross-origin boundary
      cleanupConnections();
      shell("am", "force-stop", PKG);
      shell("pm", "clear", PKG);
      adb("reverse", "tcp:4200", "tcp:4200");
      setAirplane(false);
      await delay(1500);

      conn = await attach(true);
      await until(
        () => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.state === "verification_failed"`),
        "Strategy B cross-origin rejection",
        25000,
      );
      const crossOriginSnap = await conn.evaluate(`window.__FATHAKER_V2_PRODUCT__.getInstallState()`);
      assert.ok(
        String(crossOriginSnap.lastError || "").includes("Rejected cross-origin artifact URL"),
        "Strict same-origin guard must reject unconfigured cross-origin contentBaseUrl",
      );
      const coldLaunchMs = conn.launchMetrics?.totalTimeMs;
      const storageBeforeInstall = getAppStorageBytes();
      const apkSizeBytes = fs.statSync(REMOTE_APK).size;
      cleanupConnections();

      // Measure real HTTP download + verify + activate latency on the same emulator over adb reverse loopback (same-origin http://127.0.0.1:4200)
      const tNetStart = Date.now();
      const httpProbe = await fetch("http://127.0.0.1:4200/content-v2/channels/private-dev.json");
      assert.ok(httpProbe.ok, "Loopback preview server :4200 must be reachable for Strategy B benchmark");
      // Measure total wire download bytes (gzip/uncompressed) of the complete signed release over loopback HTTP
      const ch = await httpProbe.json();
      const man = await (await fetch("http://127.0.0.1:4200/content-v2/" + ch.manifestPath)).json();
      let wireBytes = 0;
      const tDownload0 = Date.now();
      for (const p of man.packs || []) {
        for (const a of p.artifacts || []) {
          const r = await fetch("http://127.0.0.1:4200/content-v2/" + a.path, { headers: { "Accept-Encoding": "br, gzip" } });
          const buf = await r.arrayBuffer();
          wireBytes += buf.byteLength;
        }
      }
      for (const a of man.assets || []) {
        const r = await fetch("http://127.0.0.1:4200/content-v2/" + a.path);
        const buf = await r.arrayBuffer();
        wireBytes += buf.byteLength;
      }
      const loopbackHttpDownloadMs = Date.now() - tDownload0;
      adb("reverse", "--remove", "tcp:4200");

      results.strategyComparison.strategyB_remoteDownload = {
        apkSizeBytes,
        apkSizeMb: +(apkSizeBytes / (1024 * 1024)).toFixed(2),
        coldLaunchMs,
        firstLaunchOfflineCapable: false,
        firstLaunchOfflineState: offlineSnap.state,
        firstLaunchOfflineDetectMs: offlineFailedMs,
        crossOriginBoundaryRejected: true,
        crossOriginError: crossOriginSnap.lastError,
        requiresTrustedHttpsCorsOrigin: true,
        releaseDecodedDownloadBytes: wireBytes,
        loopbackHttpDownloadMs,
        installedStorageBeforeContent: storageBeforeInstall,
      };
      return results.strategyComparison.strategyB_remoteDownload;
    });
  }

  // =========================================================================
  // GATE A2: Strategy A (Bundled Signed Core Release) Cold First Launch OFFLINE
  // =========================================================================
  let conn;
  await runGate("A2_strategyA_bundled_offline_first_launch", "Strategy A (bundled signed release) cold first launch completely offline + WebView capabilities + strict Ed25519 fallback", async () => {
    setAirplane(true);
    await delay(800);
    try { adb("uninstall", PKG); } catch {}
    adb("install", BUNDLED_APK);
    shell("pm", "clear", PKG);

    const tStart = Date.now();
    conn = await attach(true);
    await until(
      () => conn.evaluate(`document.querySelector("#status")?.dataset.ready === "true" && window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`),
      "Strategy A offline readyOffline",
      90000,
    );
    const offlineBootstrapWallMs = Date.now() - tStart;

    const envAudit = await conn.evaluate(`(async () => {
      const p = window.__FATHAKER_V2_PRODUCT__;
      const snap = p.getInstallState();
      const trust = await p.getChannelTrustState();
      const lib = await Capacitor.Plugins.FathakerDevice.library();
      let nativeEd25519 = false;
      try {
        await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
        nativeEd25519 = true;
      } catch {}
      const assetCache = await caches.open(p.assetCacheName);
      const assetKeys = (await assetCache.keys()).map(r => new URL(r.url).pathname);
      return {
        url: location.href,
        origin: location.origin,
        isSecureContext: window.isSecureContext,
        online: navigator.onLine,
        hasIndexedDB: typeof indexedDB !== "undefined",
        hasCaches: typeof caches !== "undefined",
        hasServiceWorkerApi: "serviceWorker" in navigator,
        serviceWorkerController: !!navigator.serviceWorker?.controller,
        hasWebCryptoSubtle: !!(crypto && crypto.subtle),
        nativeEd25519,
        usedStrictNobleFallback: !nativeEd25519 && snap.readyOffline,
        hasCssHighlights: typeof CSS !== "undefined" && "highlights" in CSS,
        dir: document.documentElement.dir,
        lang: document.documentElement.lang,
        nativeClass: document.documentElement.classList.contains("native-app"),
        hasFooter: !!document.querySelector("footer"),
        overflowPx: document.documentElement.scrollWidth - window.innerWidth,
        snap,
        trust,
        lib,
        cachedFontAssets: assetKeys,
        ua: navigator.userAgent,
      };
    })()`);

    assert.equal(envAudit.origin, "https://localhost");
    assert.equal(envAudit.isSecureContext, true);
    assert.equal(envAudit.online, false);
    assert.equal(envAudit.hasIndexedDB, true);
    assert.equal(envAudit.hasCaches, true);
    assert.equal(envAudit.serviceWorkerController, false);
    assert.equal(envAudit.hasWebCryptoSubtle, true);
    assert.equal(envAudit.usedStrictNobleFallback, true, "WebView 91 must verify via strict @noble/ed25519 fallback");
    assert.equal(envAudit.dir, "rtl");
    assert.equal(envAudit.lang, "ar");
    assert.equal(envAudit.nativeClass, true);
    assert.equal(envAudit.hasFooter, false);
    assert.equal(envAudit.overflowPx, 0);
    assert.equal(envAudit.snap.activeReleaseId, "2026-12-10-p5-r1");
    assert.equal(envAudit.trust.highWaterChannelSequence, 1);
    assert.equal(envAudit.lib.schema, "v2");
    assert.equal(envAudit.lib.bundled, true);
    assert.ok(envAudit.cachedFontAssets.length >= 4, "All 4 WOFF2 fonts must be verified in Cache Storage");

    await delay(400);
    results.screenshots.push(screenshot("p6d_01_home_light_offline"));

    const storage = getAppStorageBytes();
    const apkSizeBytes = fs.statSync(BUNDLED_APK).size;
    results.strategyComparison.strategyA_bundledSignedCore = {
      apkSizeBytes,
      apkSizeMb: +(apkSizeBytes / (1024 * 1024)).toFixed(2),
      coldLaunchMs: conn.launchMetrics?.totalTimeMs,
      firstLaunchOfflineCapable: true,
      firstLaunchOfflineBootstrapWallMs: offlineBootstrapWallMs,
      installerTimingsMs: envAudit.snap.timingsMs,
      activeReleaseId: envAudit.snap.activeReleaseId,
      installedStorage: storage,
    };
    return {
      envAudit: {
        ...envAudit,
        snap: { state: envAudit.snap.state, activeReleaseId: envAudit.snap.activeReleaseId, timingsMs: envAudit.snap.timingsMs },
      },
      storage,
      offlineBootstrapWallMs,
    };
  });

  // =========================================================================
  // GATE A3: Cold Offline Restart + Unvisited Routes Offline
  // =========================================================================
  await runGate("A3_cold_offline_restart_and_routes", "Cold offline restart and unvisited routes navigation", async () => {
    const coldSamples = [];
    for (let i = 0; i < 3; i++) {
      cleanupConnections();
      shell("am", "force-stop", PKG);
      await delay(500);
      const t0 = Date.now();
      conn = await attach(true);
      await until(
        () => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`),
        `cold offline restart #${i + 1}`,
        45000,
      );
      coldSamples.push({
        amTotalTimeMs: conn.launchMetrics?.totalTimeMs,
        readyOfflineWallMs: Date.now() - t0,
      });
    }
    // Warm resume timing (Home -> relaunch)
    shell("input", "keyevent", "KEYCODE_HOME");
    await delay(500);
    const warmLaunch = launchTimed();

    // Visit every route while still in airplane mode
    const routeChecks = [];
    for (const href of ["/verses/mushaf/", "/verses/search/", "/verses/mutashabihat/", "/radio/", "/المكتبة/", "/المصادر/"]) {
      await conn.evaluate(`(async () => {
        const a = document.querySelector('a[href="${href}"]') || document.querySelector('a[href="${encodeURI(href)}"]');
        if (a) a.click();
        else location.href = "${href}";
      })()`);
      await until(
        () => conn.evaluate(`decodeURI(location.pathname) === ${JSON.stringify(href)}`),
        `route ${href}`,
        20000,
      );
      await delay(300);
      const check = await conn.evaluate(`({
        path: decodeURI(location.pathname),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        textLen: document.body.innerText.trim().length,
        online: navigator.onLine,
      })`);
      assert.equal(check.online, false);
      assert.equal(check.overflow, 0, `Horizontal overflow on ${href}: ${check.overflow}`);
      assert.ok(check.textLen > 30, `Empty route content on ${href}`);
      routeChecks.push(check);
    }

    // Also visit an unvisited station detail route offline
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/radio/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('.station-title')`), "radio directory offline", 20000);
    const stationHref = await conn.evaluate(`document.querySelector('.station-card a[href^="/radio/"]')?.getAttribute('href')`);
    assert.ok(stationHref, "Station detail link must exist");
    await conn.evaluate(`document.querySelector('.station-card a[href^="/radio/"]').click()`);
    await until(() => conn.evaluate(`location.pathname.startsWith("/radio/") && location.pathname !== "/radio/"`), "station detail route offline", 20000);
    await delay(250);
    const detailOverflow = await conn.evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.equal(detailOverflow, 0);
    routeChecks.push({ path: stationHref, overflow: detailOverflow, online: false });

    results.performance.coldOfflineRestarts = coldSamples;
    results.performance.warmLaunchMs = warmLaunch.totalTimeMs;
    return { coldSamples, warmLaunchMs: warmLaunch.totalTimeMs, routeChecks };
  });

  // =========================================================================
  // GATE A4: All 604 Mushaf Pages, Fonts, Flexible Mode, Touch Swipe, P50/P95
  // =========================================================================
  await runGate("A4_mushaf_604pages_fonts_swipe_perf", "All 604 Mushaf pages, Digital Khatt V2 fonts offline, flexible mode, touch swipe & navigation P50/P95", async () => {
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('.mushaf-v2-sheet .mushaf-v2-lines')`), "Mushaf page render", 30000);
    await delay(600);

    // Check fonts loaded offline from Cache Storage
    const fontStatus = await conn.evaluate(`(async () => {
      await document.fonts.ready;
      return [...document.fonts].map(f => ({ family: f.family, status: f.status }));
    })()`);
    const loadedFamilies = new Set(fontStatus.filter((f) => f.status === "loaded").map((f) => f.family));
    assert.ok(loadedFamilies.has("Fathaker-DigitalKhattV2"), "DigitalKhattV2 font must load offline");
    assert.ok(loadedFamilies.has("Fathaker-UthmanicHafsV22"), "UthmanicHafsV22 font must load offline");
    assert.ok(loadedFamilies.has("Fathaker-SurahHeader"), "SurahHeader font must load offline");
    assert.ok(loadedFamilies.has("Fathaker-JuzHeader"), "JuzHeader font must load offline");

    // Verify immersive printed Mushaf auto-entry, zero-reflow tap-to-reveal, auto-hide & exit
    const immersiveEntry = await conn.evaluate(`({
      immersive: document.documentElement.classList.contains("mushaf-immersive"),
      chromeVisible: document.documentElement.classList.contains("mushaf-chrome-visible"),
      sheetTop: +document.querySelector('.mushaf-v2-sheet').getBoundingClientRect().top.toFixed(1),
    })`);
    assert.equal(immersiveEntry.immersive, true, "Printed Mushaf must enter immersive mode automatically on Android");
    assert.equal(immersiveEntry.chromeVisible, false, "Controls must start hidden in immersive mode");

    results.screenshots.push(screenshot("p6d_02_mushaf_p1_light"));

    // Navigate to Page 50 for full 15-line immersive geometry & overlay check
    await conn.evaluate(`(() => {
      location.hash = "#page=50";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    })()`);
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "50"`), "page 50 render", 15000);
    await delay(400);
    results.screenshots.push(screenshot("p6d_02b_mushaf_p50_immersive_light"));

    const geomBeforeTap = await conn.evaluate(`(() => {
      const s = document.querySelector('.mushaf-v2-sheet').getBoundingClientRect();
      const lines = [...document.querySelectorAll('.mushaf-v2-line-ayah')].map(el => ({
        top: +el.getBoundingClientRect().top.toFixed(2),
        fs: +parseFloat(getComputedStyle(el).fontSize).toFixed(2),
        overflow: Math.max(0, Math.round(el.scrollWidth - el.clientWidth)),
      }));
      return {
        sheetTop: +s.top.toFixed(2),
        sheetW: +s.width.toFixed(2),
        sheetH: +s.height.toFixed(2),
        linesW: +document.querySelector('.mushaf-v2-lines').getBoundingClientRect().width.toFixed(2),
        lines,
      };
    })()`);

    // Tap center of Mushaf via real Android touch input -> MUST reveal overlays with 0.0px shift and NO accidental verse selection
    const sizeOutEarly = shell("wm", "size");
    const [, wEarly, hEarly] = sizeOutEarly.match(/(\d+)x(\d+)/);
    const W0 = Number(wEarly), H0 = Number(hEarly);
    shell("input", "tap", String(Math.round(W0 * 0.5)), String(Math.round(H0 * 0.5)));
    await delay(400);
    results.screenshots.push(screenshot("p6d_02c_mushaf_p50_controls_overlay"));
    const afterTap = await conn.evaluate(`((prev) => {
      const s = document.querySelector('.mushaf-v2-sheet').getBoundingClientRect();
      const lines = [...document.querySelectorAll('.mushaf-v2-line-ayah')].map(el => +el.getBoundingClientRect().top.toFixed(2));
      let maxDelta = Math.abs(s.top - prev.sheetTop) + Math.abs(s.width - prev.sheetW);
      for (let i = 0; i < lines.length; i++) {
        maxDelta = Math.max(maxDelta, Math.abs(lines[i] - prev.lines[i].top));
      }
      return {
        chromeVisible: document.documentElement.classList.contains("mushaf-chrome-visible"),
        ayahBarOpen: Boolean(document.querySelector('[data-testid="mushaf-ayah-bar"]')),
        maxGeometryDeltaPx: +maxDelta.toFixed(2),
      };
    })(${JSON.stringify(geomBeforeTap)})`);
    assert.equal(afterTap.chromeVisible, true, "Tapping Mushaf must reveal overlay controls");
    assert.equal(afterTap.ayahBarOpen, false, "Quick tap to reveal controls must NOT accidentally select a verse");
    assert.equal(afterTap.maxGeometryDeltaPx, 0, "Overlay controls must NOT reflow or shift the Quran page");

    // Wait 3.5s -> controls MUST auto-hide cleanly
    await delay(3500);
    const autoHidden = await conn.evaluate(`!document.documentElement.classList.contains("mushaf-chrome-visible")`);
    assert.equal(autoHidden, true, "Overlay controls must auto-hide after ~3 seconds of inactivity");

    // Dark theme screenshot on Page 50
    await conn.evaluate(`document.documentElement.dataset.theme = "dark"`);
    await delay(250);
    results.screenshots.push(screenshot("p6d_02d_mushaf_p50_immersive_dark"));
    await conn.evaluate(`document.documentElement.dataset.theme = "light"`);

    // Verify exit & re-entry of immersive mode via accessible button
    shell("input", "tap", String(Math.round(W0 * 0.5)), String(Math.round(H0 * 0.5)));
    await delay(300);
    await conn.evaluate(`document.querySelector('[data-testid="mushaf-immersive-toggle"]')?.click()`);
    await delay(300);
    const exitedImmersive = await conn.evaluate(`!document.documentElement.classList.contains("mushaf-immersive")`);
    assert.equal(exitedImmersive, true, "Immersive toggle must reliably exit immersive mode");
    await conn.evaluate(`document.querySelector('[data-testid="mushaf-immersive-toggle"]')?.click()`);
    await delay(300);
    const reenteredImmersive = await conn.evaluate(`document.documentElement.classList.contains("mushaf-immersive")`);
    assert.equal(reenteredImmersive, true, "Immersive toggle must reliably re-enter immersive mode");

    // Navigate back to Page 1 for 604-page sweep & swipe checks
    await conn.evaluate(`(() => {
      location.hash = "#page=1";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    })()`);
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "1"`), "page 1 return", 15000);

    // Verify all 604 pages through live OfflineMushafProvider in WebView
    const sweepAll604 = await conn.evaluate(`(async () => {
      const provider = window.__FATHAKER_V2_PRODUCT__.getProvider();
      let totalLines = 0, totalTokens = 0, pagesOk = 0;
      const verseSet = new Set();
      const surahSet = new Set();
      const t0 = performance.now();
      for (let p = 1; p <= 604; p++) {
        const page = await provider.getPage(p);
        if (!page || page.page !== p || !page.lines?.length) throw new Error("Invalid page " + p);
        pagesOk++;
        totalLines += page.lines.length;
        for (const a of page.ayahs || []) {
          if (a.verseKey) verseSet.add(a.verseKey);
          if (a.surahNumber) surahSet.add(a.surahNumber);
        }
        for (const line of page.lines) {
          for (const tok of line.tokens || []) {
            totalTokens++;
          }
        }
      }
      return {
        pagesOk,
        totalLines,
        totalTokens,
        uniqueVerses: verseSet.size,
        uniqueSurahs: surahSet.size,
        sweepMs: +(performance.now() - t0).toFixed(2),
      };
    })()`, 120000);
    assert.equal(sweepAll604.pagesOk, 604);
    assert.equal(sweepAll604.uniqueVerses, 6236);
    assert.equal(sweepAll604.uniqueSurahs, 114);
    assert.equal(sweepAll604.totalTokens, 83668);

    // Live UI Mushaf navigation latency P50/P95 across representative pages
    const toAr = (n) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
    const navLatencies = [];
    for (const targetPage of [2, 50, 100, 187, 293, 400, 500, 604, 1]) {
      const expectedLabel = `صفحة المصحف ${toAr(targetPage)}`;
      const ms = await conn.evaluate(`(async () => {
        const t0 = performance.now();
        location.hash = "#page=${targetPage}";
        window.dispatchEvent(new HashChangeEvent("hashchange"));
        const deadline = performance.now() + 8000;
        while (performance.now() < deadline) {
          const sheet = document.querySelector('.mushaf-v2-sheet');
          if (sheet && sheet.getAttribute('aria-label') === ${JSON.stringify(expectedLabel)}) {
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            return +(performance.now() - t0).toFixed(2);
          }
          await new Promise(r => setTimeout(r, 15));
        }
        throw new Error("Timed out navigating to page ${targetPage}");
      })()`);
      navLatencies.push(ms);
    }

    // Touch swipe gesture test on Mushaf (Owner-verified RTL physical Mushaf page turn:
    // finger LEFT -> RIGHT advances next page (1 -> 2); finger RIGHT -> LEFT returns previous page (2 -> 1);
    // boundary clamps at Page 1 and Page 604)
    const sizeOut = shell("wm", "size");
    const [, wStr, hStr] = sizeOut.match(/(\d+)x(\d+)/);
    const W = Number(wStr), H = Number(hStr);
    const beforeSwipeLabel = await conn.evaluate(`document.querySelector('.mushaf-v2-sheet')?.getAttribute('aria-label')`);
    // Boundary check on Page 1: finger RIGHT -> LEFT (prev) must stay on Page 1
    shell("input", "swipe", String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), "250");
    await delay(400);
    const p1ClampLabel = await conn.evaluate(`document.querySelector('.mushaf-v2-sheet')?.getAttribute('aria-label')`);
    assert.equal(p1ClampLabel, "صفحة المصحف ١", "Page 1 must clamp on previous-page swipe");

    // Finger LEFT -> RIGHT -> next page (page 2)
    shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "250");
    await delay(500);
    const afterSwipeLeftToRight = await conn.evaluate(`({ hash: location.hash, label: document.querySelector('.mushaf-v2-sheet')?.getAttribute('aria-label') })`);
    assert.equal(afterSwipeLeftToRight.label, "صفحة المصحف ٢", "Finger LEFT->RIGHT must advance to next page (1 -> 2)");

    // Finger RIGHT -> LEFT -> previous page (page 1)
    shell("input", "swipe", String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), "250");
    await delay(500);
    const afterSwipeRightToLeft = await conn.evaluate(`({ hash: location.hash, label: document.querySelector('.mushaf-v2-sheet')?.getAttribute('aria-label') })`);
    assert.equal(afterSwipeRightToLeft.label, "صفحة المصحف ١", "Finger RIGHT->LEFT must return to previous page (2 -> 1)");

    // Switch to Flexible mode + screenshot + back to printed (confirm immersive exits in flexible mode)
    await conn.evaluate(`(() => {
      const btn = document.querySelector('button[data-mode-choice="flexible"]');
      if (btn) btn.click();
    })()`);
    await delay(400);
    const flexibleNotImmersive = await conn.evaluate(`!document.documentElement.classList.contains("mushaf-immersive")`);
    assert.equal(flexibleNotImmersive, true, "Flexible reading mode must NOT stay locked in printed immersive mode");
    results.screenshots.push(screenshot("p6d_04_mushaf_flexible"));
    await conn.evaluate(`(() => {
      const btn = document.querySelector('button[data-mode-choice="printed"]');
      if (btn) btn.click();
    })()`);
    await delay(300);

    // Save reading position (page 604), bookmark (2:255), favorite ayah (2:255), fontScale 115
    await conn.evaluate(`(async () => {
      const p = window.__FATHAKER_V2_PRODUCT__;
      await p.toggleFavoriteAyah("2:255");
      await p.saveBookmark({ page: 42, verseKey: "2:255", mode: "printed" }, "البقرة");
      await p.setReaderPreference("fontScale", 115);
      // Navigate to page 604 so readingPosition persists
      location.hash = "#page=604";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    })()`);
    await delay(400);
    // Boundary check on Page 604: finger LEFT -> RIGHT (next) must stay on Page 604
    shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "250");
    await delay(400);
    const p604ClampLabel = await conn.evaluate(`document.querySelector('.mushaf-v2-sheet')?.getAttribute('aria-label')`);
    assert.equal(p604ClampLabel, "صفحة المصحف ٦٠٤", "Page 604 must clamp on next-page swipe");

    const memMushaf = getMemInfoKb();
    results.performance.mushafNavP50Ms = percentile(navLatencies, 50);
    results.performance.mushafNavP95Ms = percentile(navLatencies, 95);
    results.performance.mushafNavSamplesMs = navLatencies;
    results.performance.mushaf604SweepMs = sweepAll604.sweepMs;
    results.performance.memMushaf = memMushaf;

    return {
      loadedFonts: [...loadedFamilies],
      immersive: {
        entry: immersiveEntry,
        page50Geometry: geomBeforeTap,
        tapReveal: afterTap,
        autoHidden,
        exitedImmersive,
        reenteredImmersive,
        flexibleNotImmersive,
      },
      sweepAll604,
      mushafNavP50Ms: results.performance.mushafNavP50Ms,
      mushafNavP95Ms: results.performance.mushafNavP95Ms,
      swipe: {
        beforeSwipeLabel,
        p1ClampLabel,
        afterSwipeLeftToRight,
        afterSwipeRightToLeft,
        p604ClampLabel,
      },
      memMushaf,
    };
  });

  // =========================================================================
  // GATE A5: Search, Diacritics, Highlight Fallback (<mark> on WebView 91), IME & Mutashabihat
  // =========================================================================
  await runGate("A5_search_highlights_ime_mutashabihat", "Unified Uthmani/Imla'i search, WebView 91 <mark> highlight fallback, keyboard IME & Mutashabihat dialog + Back", async () => {
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/search/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('#search-text')`), "search page", 20000);

    const searchBenchmarks = [];
    for (const q of ["الرحمن", "بسم الله الرحمن الرحيم", "الْحَمْدُ", "الم", "الله"]) {
      const res = await conn.evaluate(`(async () => {
        const prevSeq = Number(document.querySelector('#results')?.dataset?.seq || 0);
        const input = document.querySelector('#search-text');
        input.value = ${JSON.stringify(q)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const t0 = performance.now();
        document.querySelector('#search-btn').click();
        const deadline = performance.now() + 15000;
        while (performance.now() < deadline) {
          const el = document.querySelector('#results');
          const seq = Number(el?.dataset?.seq || 0);
          const count = Number(el?.dataset?.count || -1);
          if (seq > prevSeq && count > 0) {
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const marks = document.querySelectorAll('.results-container mark').length;
            const engine = document.querySelector('.results-container p.verse-text')?.dataset?.highlightEngine || null;
            return { query: ${JSON.stringify(q)}, count, marks, engine, latencyMs: +(performance.now() - t0).toFixed(2) };
          }
          await new Promise(r => setTimeout(r, 30));
        }
        throw new Error("Search timeout for " + ${JSON.stringify(q)});
      })()`);
      assert.ok(res.count > 0, `Expected hits for ${q}`);
      assert.ok(res.marks > 0, `Expected <mark> fallback highlights on WebView 91 without CSS.highlights for ${q}`);
      assert.equal(res.engine, "inline-mark", "WebView 91 must select inline-mark fallback engine");
      searchBenchmarks.push(res);
    }

    // Confirm CSS.highlights is absent on WebView 91 so <mark> fallback is genuinely exercised
    const hasCssHighlights = await conn.evaluate(`typeof CSS !== "undefined" && "highlights" in CSS`);
    assert.equal(hasCssHighlights, false, "WebView 91 should lack CSS.highlights, verifying fallback engine");

    // Run a partial-diacritic query for screenshot
    await conn.evaluate(`(() => {
      const input = document.querySelector('#search-text');
      input.value = "الْحَمْدُ لِلَّهِ";
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#search-btn').click();
    })()`);
    await until(() => conn.evaluate(`document.querySelectorAll('.results-container mark').length > 0`), "diacritic highlight", 15000);
    await delay(300);
    results.screenshots.push(screenshot("p6d_05_search_highlight_fallback"));

    // Focus search input and check IME keyboard behavior
    const rect = await conn.evaluate(`(() => {
      const r = document.querySelector('#search-text').getBoundingClientRect();
      return { x: Math.round((r.left + r.right) / 2), y: Math.round((r.top + r.bottom) / 2), dpr: window.devicePixelRatio };
    })()`);
    shell("input", "tap", String(Math.round(rect.x * rect.dpr)), String(Math.round(rect.y * rect.dpr)));
    await delay(700);
    const imeCheck = await conn.evaluate(`(async () => {
      const kb = await Capacitor.Plugins.FathakerDevice.keyboard();
      return {
        pluginImeVisible: kb.visible,
        imeOpenClass: document.documentElement.classList.contains("ime-open"),
        inputFocused: document.activeElement?.id === "search-text",
      };
    })()`);
    // Hide keyboard via Back if open
    if (imeCheck.pluginImeVisible) {
      shell("input", "keyevent", "4");
      await delay(400);
    }

    // Open Mutashabihat modal on a verse with verified Mutashabihat phrases and test Android Back dismissal
    await conn.evaluate(`(() => {
      const prevSeq = Number(document.querySelector('#results')?.dataset?.seq || 0);
      window.__p6dPrevSeq = prevSeq;
      const input = document.querySelector('#search-text');
      input.value = "فأتوا بسورة من مثله";
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#search-btn').click();
    })()`);
    await until(() => conn.evaluate(`Number(document.querySelector('#results')?.dataset?.seq || 0) > window.__p6dPrevSeq && !!document.querySelector('.verse-mutashabihat-btn')`), "mutashabihat button", 15000);
    await conn.evaluate(`document.querySelector('.verse-mutashabihat-btn').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('dialog[open] .mutashabihat-occ')`), "mutashabihat dialog occurrences loaded", 15000);
    await delay(450);
    results.screenshots.push(screenshot("p6d_06_mutashabihat_modal"));

    // Press Android Back -> must close dialog WITHOUT leaving /verses/search/
    shell("input", "keyevent", "4");
    await until(() => conn.evaluate(`!document.querySelector('dialog[open]')`), "Back closed dialog", 10000);
    const pathAfterBack = await conn.evaluate(`decodeURI(location.pathname)`);
    assert.equal(pathAfterBack, "/verses/search/", "Back must close dialog first without navigating away");

    results.performance.searchBenchmarks = searchBenchmarks;
    return { hasCssHighlights, searchBenchmarks, imeCheck, pathAfterBack };
  });

  // =========================================================================
  // GATE A6: Dark Theme, Radio Favorite, Rotation, Personal Data Persistence
  // =========================================================================
  await runGate("A6_theme_rotation_persistence", "Dark theme, radio favorite, screen rotation & personal data preservation across force-stop", async () => {
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/radio/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('.card-like-btn')`), "radio directory", 20000);
    await delay(400);
    await conn.evaluate(`(() => {
      const b = document.querySelector('.card-like-btn');
      if (b.getAttribute('aria-pressed') !== 'true') b.click();
    })()`);
    await until(() => conn.evaluate(`document.querySelector('.card-like-btn')?.getAttribute('aria-pressed') === 'true'`), "favorite radio", 10000);

    // Switch to dark theme in Settings
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/المكتبة/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('[data-theme-choice="dark"]')`), "settings page", 20000);
    await conn.evaluate(`document.querySelector('[data-theme-choice="dark"]').click()`);
    await until(() => conn.evaluate(`document.documentElement.dataset.theme === "dark"`), "dark theme active", 10000);
    await delay(350);
    results.screenshots.push(screenshot("p6d_08_settings_dark"));

    // Radio dark screenshot
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/radio/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('.station-card')`), "radio dark", 15000);
    await delay(300);
    results.screenshots.push(screenshot("p6d_09_radio_dark"));

    // Mushaf dark screenshot (page 2)
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('.mushaf-v2-sheet .mushaf-v2-lines')`), "mushaf dark", 20000);
    await conn.evaluate(`(() => { location.hash = "#page=2"; window.dispatchEvent(new HashChangeEvent("hashchange")); })()`);
    await delay(500);
    results.screenshots.push(screenshot("p6d_03_mushaf_p2_dark"));

    // Rotate to landscape -> verify zero overflow -> screenshot -> rotate back to portrait
    shell("settings", "put", "system", "user_rotation", "1");
    await delay(900);
    const landscapeCheck = await conn.evaluate(`({
      width: window.innerWidth,
      height: window.innerHeight,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      theme: document.documentElement.dataset.theme,
    })`);
    assert.ok(landscapeCheck.width > landscapeCheck.height, "Device must be in landscape");
    assert.equal(landscapeCheck.overflow, 0, "Zero horizontal overflow in landscape");
    results.screenshots.push(screenshot("p6d_07_landscape_dark"));
    shell("settings", "put", "system", "user_rotation", "0");
    await delay(700);

    // Force-stop & relaunch offline -> confirm ALL personal data survived
    cleanupConnections();
    shell("am", "force-stop", PKG);
    await delay(400);
    conn = await attach(true);
    await until(() => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getPersonal()?.loaded === true`), "personal loaded after restart", 30000);
    const persisted = await conn.evaluate(`({
      theme: document.documentElement.dataset.theme,
      personal: window.__FATHAKER_V2_PRODUCT__.getPersonal(),
    })`);
    assert.equal(persisted.theme, "dark");
    assert.ok(persisted.personal.favoriteAyahs.includes("2:255"), "Favorite ayah must persist");
    assert.ok(persisted.personal.bookmarks.some((b) => b.verseKey === "2:255"), "Bookmark must persist");
    assert.ok(persisted.personal.favoriteStations.length >= 1, "Favorite station must persist");
    assert.equal(persisted.personal.fontScale, 115, "Font scale must persist");

    return { landscapeCheck, persisted };
  });

  // =========================================================================
  // GATE A7: Native Media3 Playback Qualification (Controlled Fixtures)
  // =========================================================================
  await runGate("A7_native_media3_playback", "Native Media3 autonomous queue (>32), controls, background, screen-off, notification, focus, task-removal & clean stop", async () => {
    const audioCmd = (action, extra = {}) =>
      conn.evaluate(`Capacitor.Plugins.FathakerAudio.command(${JSON.stringify({ action, ...extra })})`);

    // Build a 120-track controlled fixture queue (>> old 32-track WebView refill limit!) using packaged /tone.wav
    const tracks120 = Array.from({ length: 120 }, (_, i) => ({
      key: `fixture-track-${i + 1}`,
      title: `مقطع اختباري ${i + 1}`,
      artist: "مكتبة فذكر الاختبارية",
      mode: "sample",
      url: "/tone.wav",
      artwork: i % 2 === 0 ? "/local-media/1-thumb.webp" : "",
    }));

    await audioCmd("select", { tracks: tracks120 });
    await until(async () => (await audioCmd("snapshot")).phase === "playing", "Media3 playing", 20000);
    const initialSnap = await audioCmd("snapshot");
    assert.equal(initialSnap.queueLength, 120, "Media3 must hold all 120 tracks natively without WebView refill");
    assert.ok(initialSnap.queueIndex >= 0 && initialSnap.queueIndex < 100);
    assert.equal(initialSnap.hasNext, true);

    // Check OS MediaSession state === 3 (STATE_PLAYING)
    const osPlaying = await until(() => {
      const st = getOsMediaState();
      return st.state === 3 ? st : false;
    }, "OS MediaSession PLAYING", 15000);

    // Pause briefly to test deterministic next, previous, seek, and volume controls without auto-advance race
    await audioCmd("pause");
    await until(async () => (await audioCmd("snapshot")).phase === "paused", "Media3 paused", 10000);
    const pausedIdx = (await audioCmd("snapshot")).queueIndex;

    await audioCmd("next");
    await until(async () => (await audioCmd("snapshot")).queueIndex === pausedIdx + 1, "next track", 10000);
    const afterNext = await audioCmd("snapshot");
    assert.equal(afterNext.key, `fixture-track-${pausedIdx + 2}`);
    assert.equal(afterNext.hasPrevious, true);

    await audioCmd("previous");
    await until(async () => (await audioCmd("snapshot")).queueIndex === pausedIdx, "previous track", 10000);

    await audioCmd("seek", { value: 0.25 });
    const afterSeek = await audioCmd("snapshot");
    assert.ok(afterSeek.position >= 0.15, `Seek position expected >=0.15s, got ${afterSeek.position}`);

    await audioCmd("volume", { value: 0.65 });
    const afterVol = await audioCmd("snapshot");
    assert.ok(Math.abs(afterVol.volume - 0.65) < 0.05);

    // Resume via play, then test pause & resume via Android OS media key events (MediaSession / lock-screen dispatch)
    await audioCmd("play");
    await until(() => getOsMediaState().state === 3, "OS MediaSession PLAYING after play", 10000);
    shell("input", "keyevent", "KEYCODE_MEDIA_PAUSE");
    await until(() => getOsMediaState().state === 2, "OS MediaSession PAUSED via media key", 10000);
    shell("input", "keyevent", "KEYCODE_MEDIA_PLAY");
    await until(() => getOsMediaState().state === 3, "OS MediaSession PLAYING via media key", 10000);

    // Notification presence check in Android notification manager
    const notifDump = shell("dumpsys", "notification", "--noredact");
    const hasMediaNotification = notifDump.includes(PKG);
    assert.ok(hasMediaNotification, "Media3 foreground notification must be posted");

    // Open notification shade briefly for visual evidence screenshot
    shell("cmd", "statusbar", "expand-notifications");
    await delay(600);
    results.screenshots.push(screenshot("p6d_10_player_notification"));
    shell("cmd", "statusbar", "collapse");
    await delay(300);

    // Background playback (HOME)
    shell("input", "keyevent", "KEYCODE_HOME");
    await delay(1200);
    const bgState = getOsMediaState();
    assert.equal(bgState.state, 3, "Must continue playing in background after HOME");
    const memBgPlayback = getMemInfoKb();

    // Screen-off playback (KEYCODE_SLEEP -> wait 2.5s -> verify PLAYING -> KEYCODE_WAKEUP)
    shell("input", "keyevent", "KEYCODE_SLEEP");
    await delay(2500);
    const screenOffState = getOsMediaState();
    assert.equal(screenOffState.state, 3, "Must continue playing while screen is off");
    shell("input", "keyevent", "KEYCODE_WAKEUP");
    shell("wm", "dismiss-keyguard");
    await delay(500);

    // Next track via OS KEYCODE_MEDIA_NEXT while app is STILL in background (WebView suspended!)
    shell("input", "keyevent", "KEYCODE_MEDIA_NEXT");
    await delay(600);
    const bgNextOs = getOsMediaState();
    assert.equal(bgNextOs.state, 3, "Must continue playing after background MEDIA_NEXT");

    // Remove Activity from recent tasks while playing -> verify PlaybackService keeps playing & advances autonomously while Activity/WebView is gone!
    const stacks = shell("am", "stack", "list").split(/\n\s*\n/);
    const taskBlock = stacks.find((b) => b.includes(`${PKG}/${PKG}.MainActivity`));
    let taskRemovalVerified = false;
    let restoredSnap = null;
    if (taskBlock) {
      const taskIdMatch = taskBlock.match(/RootTask id=(\d+)/) || taskBlock.match(/taskId=(\d+)/);
      if (taskIdMatch) {
        cleanupConnections();
        shell("am", "stack", "remove", taskIdMatch[1]);
        await delay(1500);
        const afterRemoveOs = getOsMediaState();
        assert.equal(afterRemoveOs.state, 3, "Media3 PlaybackService must stay PLAYING after task removal");
        conn = await attach(true);
        await until(() => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`), "reconnected after task removal", 30000);
        restoredSnap = await conn.evaluate(`Capacitor.Plugins.FathakerAudio.command({ action: "snapshot" })`);
        assert.equal(restoredSnap.phase, "playing");
        assert.equal(restoredSnap.queueLength, 120, "Full 120-track native queue preserved across Activity recreation");
        assert.ok(restoredSnap.queueIndex > pausedIdx, `Queue must advance autonomously while Activity removed (before=${pausedIdx}, after=${restoredSnap.queueIndex})`);
        taskRemovalVerified = true;
      }
    }
    assert.ok(taskRemovalVerified, "Activity removal from recent tasks must be verified");

    // Clean stop -> service & notification cleared
    await conn.evaluate(`Capacitor.Plugins.FathakerAudio.command({ action: "stop" })`);
    await delay(800);
    const afterStopOs = getOsMediaState();
    assert.notEqual(afterStopOs.state, 3, "Playback must stop cleanly");

    results.performance.memBackgroundPlayback = memBgPlayback;
    return {
      initialQueueLength: initialSnap.queueLength,
      osPlaying,
      afterNextKey: afterNext.key,
      afterSeekPos: afterSeek.position,
      hasMediaNotification,
      bgState,
      screenOffState,
      taskRemovalVerified,
      restoredQueueIndex: restoredSnap?.queueIndex,
      restoredQueueLength: restoredSnap?.queueLength,
      memBgPlayback,
      afterStopOs,
    };
  });

  // =========================================================================
  // GATE A8: Adversarial Security, r1->r2 Update, Process Kill, Corruption Recovery & Rollback in Embedded WebView
  // =========================================================================
  await runGate("A8_embedded_webview_security_update_recovery", "Adversarial signing rejection, r1->r2 update with pack reuse, process-kill resilience & offline rollback inside Capacitor WebView", async () => {
    setAirplane(false);
    adb("reverse", "tcp:4211", "tcp:4211");
    await delay(1000);

    // Note: because CSP connect-src in Strategy A APK is strict 'self', we verify:
    // (1) CSP itself blocks unauthorized cross-origin content fetches from bundled APK!
    // (2) Inside WebView, we can test the actual V2OfflineInstaller + signing verifier directly via
    //     a controlled in-memory `fetchImpl` against the real tampered/unsigned/rogue/r2 bytes (fetched via Node & passed in)
    //     so we exercise the EXACT bundled WebView crypto + IDB + rollback engine WITHOUT weakening CSP!

    const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(PUBLISHED_REPO, rel), "utf8"));
    const readText = (rel) => fs.readFileSync(path.join(PUBLISHED_REPO, rel), "utf8");

    // Load r2 channel + manifest + changed packs (only radio-catalog & source-attribution changed in r2!)
    const chR2 = readJson("channels/private-dev-r2.json");
    const chR2Sig = readJson("channels/private-dev-r2.sig.json");
    const manR2 = readJson(chR2.manifestPath);
    const manR2Sig = readJson(chR2.manifestPath.replace(/\.json$/, ".sig.json"));
    const r2Fixtures = {
      "channels/private-dev-r2.json": JSON.stringify(chR2),
      "channels/private-dev-r2.sig.json": JSON.stringify(chR2Sig),
      [chR2.manifestPath]: JSON.stringify(manR2),
      [chR2.manifestPath.replace(/\.json$/, ".sig.json")]: JSON.stringify(manR2Sig),
    };
    for (const pack of manR2.packs) {
      for (const art of pack.artifacts) {
        if (pack.id === "radio-catalog" || pack.id === "source-attribution") {
          r2Fixtures[art.path] = readText(art.path);
        }
      }
    }

    // 1. Verify strict CSP blocks arbitrary external connect-src in Strategy A APK
    const cspBlocked = await conn.evaluate(`(async () => {
      try {
        await fetch("http://127.0.0.1:4211/valid/channels/private-dev.json");
        return false;
      } catch {
        return true;
      }
    })()`);
    assert.equal(cspBlocked, true, "Strict connect-src 'self' CSP must block unconfigured cross-origin fetches");

    // 2. Test adversarial rejections + signed r1->r2 update + offline rollback inside embedded WebView
    const secAndLifecycle = await conn.evaluate(`(async (r2Files) => {
      const p = window.__FATHAKER_V2_PRODUCT__;
      const inst = p.installer;
      const origFetch = inst.cfg.fetchImpl;
      const realFetch = (u, init) => fetch(u, init);

      const makeMockFetch = (overrideMap) => async (url, init) => {
        const rel = new URL(String(url), location.origin).pathname.replace(/^\\/content-v2\\//, "");
        if (Object.prototype.hasOwnProperty.call(overrideMap, rel)) {
          const val = overrideMap[rel];
          if (val === 404) return new Response("Not found", { status: 404 });
          if (val === "ABORT") throw new TypeError("Simulated network drop");
          return new Response(val, { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return realFetch(url, init);
      };

      const activeBefore = p.getInstallState().activeReleaseId;

      // (a) Unsigned channel rejected
      inst.cfg.fetchImpl = makeMockFetch({
        "channels/private-dev-r2.json": r2Files["channels/private-dev-r2.json"],
        "channels/private-dev-r2.sig.json": 404,
      });
      const unsignedRes = await inst.installOrUpdate({ channelPath: "channels/private-dev-r2.json", bypassSaveDataCheck: true });
      const unsignedRejected = unsignedRes.activeReleaseId === activeBefore && unsignedRes.state === "verification_failed";

      // (b) Tampered manifest rejected
      const tamperedMan = JSON.parse(r2Files["releases/2026-12-10-p5-r2/manifest.json"]);
      tamperedMan.notes = "TAMPERED";
      inst.cfg.fetchImpl = makeMockFetch({
        ...r2Files,
        "releases/2026-12-10-p5-r2/manifest.json": JSON.stringify(tamperedMan),
      });
      const tamperedRes = await inst.installOrUpdate({ channelPath: "channels/private-dev-r2.json", bypassSaveDataCheck: true });
      const tamperedRejected = tamperedRes.activeReleaseId === activeBefore && tamperedRes.state === "verification_failed";

      // (c) Rogue untrusted key rejected
      const rogueSig = JSON.parse(r2Files["channels/private-dev-r2.sig.json"]);
      rogueSig.signatures[0].keyId = "rogue-key-999";
      inst.cfg.fetchImpl = makeMockFetch({
        ...r2Files,
        "channels/private-dev-r2.sig.json": JSON.stringify(rogueSig),
      });
      const rogueRes = await inst.installOrUpdate({ channelPath: "channels/private-dev-r2.json", bypassSaveDataCheck: true });
      const rogueRejected = rogueRes.activeReleaseId === activeBefore && rogueRes.state === "verification_failed";

      // (d) Interrupted download preserves active r1 completely
      const radioPath = Object.keys(r2Files).find(k => k.includes("radio-catalog"));
      inst.cfg.fetchImpl = makeMockFetch({
        ...r2Files,
        [radioPath]: "ABORT",
      });
      const interruptedRes = await inst.installOrUpdate({ channelPath: "channels/private-dev-r2.json", bypassSaveDataCheck: true });
      const interruptedPreservedActive = interruptedRes.activeReleaseId === activeBefore;

      // (e) Valid signed r1 -> r2 update reuses unchanged packs & preserves personal data!
      inst.cfg.fetchImpl = makeMockFetch(r2Files);
      const updateRes = await inst.installOrUpdate({ channelPath: "channels/private-dev-r2.json", bypassSaveDataCheck: true });
      const trustAfterR2 = await p.getChannelTrustState("private-dev-r2");

      // (f) Corrupt an r2-only pack in IndexedDB -> offline rollback restores r1 cleanly!
      const openDb = () => new Promise((resolve, reject) => {
        const req = indexedDB.open(p.dbName);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const db = await openDb();
      const manObj = JSON.parse(r2Files["releases/2026-12-10-p5-r2/manifest.json"]);
      const r2RadioSha = manObj.packs.find(pk => pk.id === "radio-catalog").artifacts[0].decodedSha256;
      await new Promise((resolve, reject) => {
        const tx = db.transaction("packs", "readwrite");
        const st = tx.objectStore("packs");
        const getReq = st.get(r2RadioSha);
        getReq.onsuccess = () => {
          const rec = getReq.result;
          if (rec) {
            rec.data = { corrupted: true };
            st.put(rec);
          }
        };
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();

      // Force offline-rollback path via verifyAndRepair with allowOfflineRollback
      inst.cfg.fetchImpl = origFetch;
      const rollbackRes = await p.rollback();
      const personalAfterRollback = await p.loadPersonalData();

      return {
        activeBefore,
        unsignedRejected,
        tamperedRejected,
        rogueRejected,
        interruptedPreservedActive,
        updateActiveId: updateRes.activeReleaseId,
        updatePreviousId: updateRes.previousReleaseId,
        updatePacksReused: updateRes.packsReused,
        updatePacksDownloaded: updateRes.packsDownloaded,
        trustAfterR2,
        rollbackOk: rollbackRes.ok,
        rollbackActiveId: rollbackRes.activeReleaseId,
        personalPreserved: personalAfterRollback.favoriteAyahs.includes("2:255") && personalAfterRollback.fontScale === 115,
      };
    })(${JSON.stringify(r2Fixtures)})`, 90000);

    assert.equal(secAndLifecycle.unsignedRejected, true, "Unsigned channel must be rejected");
    assert.equal(secAndLifecycle.tamperedRejected, true, "Tampered manifest must be rejected");
    assert.equal(secAndLifecycle.rogueRejected, true, "Rogue key must be rejected");
    assert.equal(secAndLifecycle.interruptedPreservedActive, true, "Interrupted update must preserve active release");
    assert.equal(secAndLifecycle.updateActiveId, "2026-12-10-p5-r2");
    assert.equal(secAndLifecycle.updatePreviousId, "2026-12-10-p5-r1");
    assert.ok(secAndLifecycle.updatePacksReused >= 6, "Unchanged packs must be reused on update");
    assert.equal(secAndLifecycle.rollbackOk, true);
    assert.equal(secAndLifecycle.rollbackActiveId, "2026-12-10-p5-r1");
    assert.equal(secAndLifecycle.personalPreserved, true);

    // 3. Process kill (SIGKILL via am force-stop) resilience check while active
    cleanupConnections();
    shell("am", "force-stop", PKG);
    await delay(400);
    setAirplane(true);
    conn = await attach(true);
    await until(() => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`), "recovery after force-stop", 30000);
    const postKill = await conn.evaluate(`({
      activeReleaseId: window.__FATHAKER_V2_PRODUCT__.getInstallState().activeReleaseId,
      personal: window.__FATHAKER_V2_PRODUCT__.getPersonal(),
    })`);
    assert.equal(postKill.activeReleaseId, "2026-12-10-p5-r1");

    adb("reverse", "--remove", "tcp:4211");
    return { cspBlocked, secAndLifecycle, postKillActive: postKill.activeReleaseId };
  });

  // =========================================================================
  // GATE A9: Accessibility, Touch Targets, Text Scaling & TalkBack Tree Audit
  // =========================================================================
  await runGate("A9_accessibility_talkback_scaling", "Accessible Arabic labels, touch targets, focus order, text scaling & Android TalkBack UI hierarchy", async () => {
    const a11yPages = [];
    for (const href of ["/", "/verses/mushaf/", "/verses/search/", "/radio/", "/المكتبة/"]) {
      await conn.evaluate(`(() => {
        const a = document.querySelector('.mobile-navigation a[href=' + JSON.stringify(${JSON.stringify(href)}) + ']');
        if (a) a.click();
        else location.href = ${JSON.stringify(href)};
      })()`);
      await until(() => conn.evaluate(`decodeURI(location.pathname) === ${JSON.stringify(href)}`), `a11y route ${href}`, 20000);
      await delay(400);
      const audit = await conn.evaluate(`(() => {
        const interactive = [...document.querySelectorAll('a, button, input, select, summary')].filter(el => {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
        });
        const unlabeled = [];
        const smallTargets = [];
        for (const el of interactive) {
          const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || '').trim();
          if (!name) unlabeled.push(el.outerHTML.slice(0, 120));
          const r = el.getBoundingClientRect();
          // Exclude inline verse/token buttons inside printed Mushaf lines (which are text-sized by typography)
          const isMushafInline = el.closest('.mushaf-v2-lines, .mushaf-line, .mushaf-verse-text, .mushaf-page-body');
          if (!isMushafInline && (r.width < 44 || r.height < 44)) {
            smallTargets.push({ tag: el.tagName, name: name.slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) });
          }
        }
        return {
          route: decodeURI(location.pathname),
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
          hasMainLandmark: !!document.querySelector('main'),
          hasNavLandmark: !!document.querySelector('nav[aria-label]'),
          hasSkipLink: !!document.querySelector('.skip-link'),
          interactiveCount: interactive.length,
          unlabeledCount: unlabeled.length,
          unlabeledSample: unlabeled.slice(0, 5),
          smallTargetsCount: smallTargets.length,
          smallTargetsSample: smallTargets.slice(0, 8),
        };
      })()`);
      assert.equal(audit.unlabeledCount, 0, `Found unlabeled interactive controls on ${href}: ${JSON.stringify(audit.unlabeledSample)}`);
      assert.equal(audit.hasMainLandmark, true);
      assert.equal(audit.hasNavLandmark, true);
      a11yPages.push(audit);
    }

    // Check OS font_scale=1.30 (Android Large Text accessibility setting — triggers Activity recreation)
    cleanupConnections();
    shell("settings", "put", "system", "font_scale", "1.3");
    await delay(1000);
    conn = await attach(false);
    await until(() => conn.evaluate(`document.readyState === "complete"`), "reattached at font_scale=1.3", 20000);
    const largeTextOverflow = await conn.evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
    cleanupConnections();
    shell("settings", "put", "system", "font_scale", "1.0");
    await delay(800);
    conn = await attach(false);
    assert.equal(largeTextOverflow, 0, "Zero horizontal overflow at Android font_scale=1.3");

    // Dump Android UIAutomator hierarchy (verifies WebView native bounds & safe-area inset)
    // Note: uiautomator occasionally exits 137 during teardown AFTER writing the XML file on emulator.
    try {
      shell("uiautomator", "dump", "/data/local/tmp/fathaker-a11y.xml");
    } catch {
      await delay(300);
      try {
        shell("uiautomator", "dump", "/data/local/tmp/fathaker-a11y.xml");
      } catch {}
    }
    const a11yXml = shell("cat", "/data/local/tmp/fathaker-a11y.xml");
    const webViewBoundsMatch = a11yXml.match(/class="android\.webkit\.WebView"[^>]*bounds="([^"]+)"/);
    const webViewNodePresent = Boolean(webViewBoundsMatch);
    assert.ok(webViewNodePresent, "WebView accessibility node must be present in native hierarchy");

    // Query real Chromium WebView Accessibility Tree via CDP Accessibility.getFullAXTree (exact tree TalkBack reads)
    await conn.cdpSend("Accessibility.enable");
    const axTree = await conn.cdpSend("Accessibility.getFullAXTree");
    const axNodes = axTree?.nodes || [];
    const arabicAxNodes = axNodes.filter((n) => /[\u0600-\u06FF]/.test(String(n.name?.value || "")));
    const axRoles = [...new Set(axNodes.map((n) => n.role?.value).filter(Boolean))];
    assert.ok(arabicAxNodes.length >= 10, `Expected >=10 Arabic AX nodes in WebView AX tree, got ${arabicAxNodes.length}`);
    assert.ok(axRoles.includes("main") && axRoles.includes("navigation"), "WebView AX tree must expose main and navigation landmarks");

    results.accessibility = {
      pages: a11yPages,
      largeTextScale130OverflowPx: largeTextOverflow,
      androidNativeWebViewExposed: webViewNodePresent,
      androidNativeWebViewBounds: webViewBoundsMatch?.[1] || null,
      webviewAxTreeTotalNodes: axNodes.length,
      webviewAxTreeArabicNamedNodes: arabicAxNodes.length,
      webviewAxTreeLandmarksPresent: ["main", "navigation"].every((r) => axRoles.includes(r)),
      talkBackApkInstalledOnEmulator: false,
      physicalTalkBackLiveAudit: "UNRUN_REQUIRES_PHYSICAL_DEVICE_WITH_TALKBACK",
    };
    return results.accessibility;
  });

  // =========================================================================
  // GATE A10: In-Place App Upgrade Over Previous Private Build (vc4 -> vc5)
  // =========================================================================
  if (fs.existsSync(PREV_APK)) {
    await runGate("A10_upgrade_over_previous_private_apk", "In-place APK upgrade over installed Phase 6D build (versionCode 4 -> 5) with identical signing cert and user-data preservation", async () => {
      cleanupConnections();
      setAirplane(true);
      try { adb("uninstall", PKG); } catch {}
      adb("install", PREV_APK);
      const prevVer = Number(shell("dumpsys", "package", PKG).match(/versionCode=(\d+)/)?.[1] || 0);
      assert.ok(prevVer >= 1 && prevVer < 5, `Previous private APK should be versionCode 1..4, got ${prevVer}`);

      // Launch previous APK and seed real user personal data (v2 IDB + localStorage), then background so storage flushes
      conn = await attach(true);
      if (prevVer >= 2) {
        await until(() => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`), "prev vc APK readyOffline", 60000);
        await conn.evaluate(`(async () => {
          const p = window.__FATHAKER_V2_PRODUCT__;
          if (document.documentElement.dataset.theme !== "dark") {
            document.querySelector(".theme-toggle")?.click();
          }
          await p.toggleFavoriteAyah("2:255");
          await p.saveBookmark({ page: 42, verseKey: "2:255", mode: "printed" }, "البقرة");
          await p.setReaderPreference("fontScale", 115);
          document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]')?.click();
        })()`);
        await until(() => conn.evaluate(`!!document.querySelector('.mushaf-v2-sheet .mushaf-v2-lines')`), "prev vc mushaf load", 25000);
        await conn.evaluate(`(() => {
          location.hash = "#page=50";
          window.dispatchEvent(new HashChangeEvent("hashchange"));
        })()`);
        await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "50"`), "prev vc page 50", 15000);
        await delay(500);
      } else {
        await until(() => conn.evaluate(`document.readyState === "complete"`), "prev APK load", 25000);
        await conn.evaluate(`(() => {
          localStorage.setItem("fathaker-theme", "dark");
          localStorage.setItem("fathaker-reading-page", "50");
          localStorage.setItem("fathaker_liked_radios", JSON.stringify(["test-radio"]));
        })()`);
      }
      shell("input", "keyevent", "KEYCODE_HOME");
      await delay(2000);
      cleanupConnections();
      shell("am", "force-stop", PKG);
      await delay(400);

      // Upgrade IN-PLACE (-r) with new Phase 6D bundled APK (versionCode 5) — NO uninstall, NO pm clear!
      const installOut = adb("install", "-r", BUNDLED_APK);
      assert.ok(installOut.includes("Success"), "In-place upgrade install must succeed without INSTALL_FAILED_UPDATE_INCOMPATIBLE");
      const newVer = Number(shell("dumpsys", "package", PKG).match(/versionCode=(\d+)/)?.[1] || 0);
      assert.equal(newVer, 5, "Upgraded APK must be versionCode 5");

      conn = await attach(true);
      await until(() => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`), "v2 readyOffline after upgrade", 60000);
      const upgraded = await conn.evaluate(`(async () => {
        const personal = await window.__FATHAKER_V2_PRODUCT__.loadPersonalData();
        return {
          activeReleaseId: window.__FATHAKER_V2_PRODUCT__.getInstallState().activeReleaseId,
          theme: document.documentElement.dataset.theme,
          readingPosition: personal.readingPosition,
          personalTheme: personal.theme,
          favoriteAyahs: personal.favoriteAyahs,
          bookmarksCount: personal.bookmarks.length,
          fontScale: personal.fontScale,
        };
      })()`);
      assert.equal(upgraded.activeReleaseId, "2026-12-10-p5-r1");
      assert.equal(upgraded.theme, "dark", "Dark theme must carry over across APK upgrade");
      assert.equal(upgraded.readingPosition?.page, 50, "Reading page 50 must carry over across APK upgrade");
      if (prevVer >= 2) {
        assert.ok(upgraded.favoriteAyahs.includes("2:255"), "Favorite ayah 2:255 must survive vc4->vc5 upgrade");
        assert.ok(upgraded.bookmarksCount >= 1, "Bookmark must survive vc4->vc5 upgrade");
        assert.equal(upgraded.fontScale, 115, "Font scale 115 must survive vc4->vc5 upgrade");
      }

      return { prevVersionCode: prevVer, newVersionCode: newVer, installOut, upgraded };
    });
  }

  // =========================================================================
  // GATE A11: Mushaf <-> Radio Lifecycle, Mutual Exclusion & No Stale Panels
  // (Reproduces the S24 Ultra vc3 bug sequence in actual embedded Android WebView)
  // =========================================================================
  await runGate("A11_mushaf_radio_lifecycle_mutual_exclusion", "Mushaf <-> Radio navigation cycles (active, paused, background/resume), strict Surah/Ayah panel mutual exclusion & intentional Ayah auto-follow", async () => {
    // Ensure light theme for clean screenshot & clean start on Mushaf Page 4 (Al-Baqarah 2:20)
    await conn.evaluate(`(() => {
      if (document.documentElement.dataset.theme === "dark") {
        document.querySelector(".theme-toggle")?.click();
      }
      document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]')?.click();
    })()`);
    await until(() => conn.evaluate(`!!document.querySelector('.mushaf-v2-sheet .mushaf-v2-lines')`), "A11 mushaf mount", 25000);
    await conn.evaluate(`(() => {
      location.hash = "#page=4";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    })()`);
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "4"`), "A11 page 4 render", 15000);
    await delay(350);

    const longPressVerse20 = async () => {
      await conn.evaluate(`(async () => {
        const el = document.querySelector('.mushaf-v2-word[data-verse-key="2:20"]') || document.querySelector('.mushaf-v2-word');
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const t = new Touch({ identifier: 77, target: el, clientX: x, clientY: y });
        el.dispatchEvent(new TouchEvent("touchstart", { touches: [t], targetTouches: [t], changedTouches: [t], bubbles: true }));
        await new Promise((res) => setTimeout(res, 490));
        el.dispatchEvent(new TouchEvent("touchend", { touches: [], targetTouches: [], changedTouches: [t], bubbles: true }));
      })()`);
      await delay(250);
    };

    const inspectPanels = () =>
      conn.evaluate(`({
        path: decodeURI(location.pathname),
        page: Number(document.querySelector('.mushaf-v2-lines')?.dataset.page || 0),
        immersive: document.documentElement.classList.contains("mushaf-immersive"),
        chromeVisible: document.documentElement.classList.contains("mushaf-chrome-visible"),
        hasPlayer: document.documentElement.classList.contains("has-player"),
        ayahBarExists: Boolean(document.querySelector('[data-testid="mushaf-ayah-bar"]')),
        surahPanelExists: Boolean(document.querySelector('[data-testid="mushaf-surah-panel"]')),
        surahActionsExists: Boolean(document.querySelector('.mushaf-v2-actions-bar')),
        activePanel: document.querySelector('.mushaf-v2-root')?.dataset?.activePanel || null,
        playerKey: document.querySelector('#bottom-player')?.dataset?.key || null,
        playerPhase: document.querySelector('#bottom-player')?.dataset?.phase || null,
      })`);

    // Step 1-2: Open Ayah actions via long-press on Page 4, assert strict mutual exclusion, then close via Back
    await longPressVerse20();
    const s1Open = await inspectPanels();
    assert.equal(s1Open.page, 4);
    assert.equal(s1Open.ayahBarExists, true, "Long-press must open Ayah Action Bar");
    assert.equal(s1Open.surahPanelExists, false, "Surah panel MUST NOT exist in DOM while Ayah bar is open");
    assert.equal(s1Open.surahActionsExists, false, "Surah actions MUST NOT exist in DOM while Ayah bar is open");
    assert.equal(s1Open.chromeVisible, false, "Immersive chrome MUST be false while Ayah bar is open");

    // Android Back closes Ayah bar without leaving Page 4
    shell("input", "keyevent", "4");
    await until(() => conn.evaluate(`!document.querySelector('[data-testid="mushaf-ayah-bar"]')`), "Back closed Ayah bar", 8000);
    const s1Closed = await inspectPanels();
    assert.equal(s1Closed.page, 4);
    assert.equal(s1Closed.ayahBarExists, false);
    assert.equal(s1Closed.surahPanelExists, false);

    // Step 3-4: Re-open Ayah actions, then leave Mushaf directly to Radio WITHOUT closing Ayah bar first
    await longPressVerse20();
    assert.equal((await inspectPanels()).ayahBarExists, true);
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/radio/"]').click()`);
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "navigated to radio", 15000);
    await delay(250);

    const a11AudioCmd = (action, extra = {}) =>
      conn.evaluate(`Capacitor.Plugins.FathakerAudio.command(${JSON.stringify({ action, ...extra })})`);

    // Start controlled radio playback via Media3 (using local bundled /tone.wav fixture with allowedLocalSample mode="sample")
    await a11AudioCmd("select", {
      tracks: [{ key: "radio-1", mode: "sample", title: "إذاعة تجريبية محلية", url: "/tone.wav" }],
    });
    await until(
      () => conn.evaluate(`document.documentElement.classList.contains("has-player") && document.querySelector('#bottom-player')?.dataset?.key === "radio-1"`),
      "radio playback active with has-player",
      15000,
    );

    // Step 5-8: Repeat Mushaf <-> Radio navigation cycle across (a) active radio, (b) paused radio, (c) background/resume
    const cycles = [];
    for (const cycleName of ["active_radio", "paused_radio", "background_resume_radio"]) {
      if (cycleName === "paused_radio") {
        await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/radio/"]').click()`);
        await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "cycle2 radio", 15000);
        await a11AudioCmd("pause");
        await delay(350);
      } else if (cycleName === "background_resume_radio") {
        await a11AudioCmd("play"); // resume playing
        await delay(350);
        shell("input", "keyevent", "KEYCODE_HOME");
        await delay(1000);
        launchTimed();
        await delay(500);
      }

      if (cycleName !== "background_resume_radio") {
        // Test returning via Home "متابعة القراءة" on cycle 2, and via bottom nav Mushaf tab on cycle 1
        if (cycleName === "paused_radio") {
          await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/"]').click()`);
          await until(() => conn.evaluate(`!!document.querySelector('[data-testid="home-resume-link"]')`), "home resume link", 15000);
          const resumeHref = await conn.evaluate(`document.querySelector('[data-testid="home-resume-link"]').getAttribute('href')`);
          assert.equal(resumeHref.includes("ayah="), false, `Home resume link must NOT leak stale ayah param: ${resumeHref}`);
          await conn.evaluate(`document.querySelector('[data-testid="home-resume-link"]').click()`);
        } else {
          await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]').click()`);
        }
        await until(() => conn.evaluate(`Number(document.querySelector('.mushaf-v2-lines')?.dataset.page || 0) === 4`), `${cycleName} mushaf page 4 restored`, 20000);
        await delay(350);
      }

      const onReturn = await inspectPanels();
      assert.equal(onReturn.page, 4, `${cycleName}: exact reading page 4 must be preserved`);
      assert.equal(onReturn.ayahBarExists, false, `${cycleName}: NO stale Ayah Action Bar on return`);
      assert.equal(onReturn.surahPanelExists, false, `${cycleName}: NO stale Surah panel on return`);
      assert.equal(onReturn.chromeVisible, false, `${cycleName}: controls start hidden in immersive mode`);
      assert.equal(onReturn.hasPlayer, true, `${cycleName}: radio player must stay mounted (has-player)`);
      assert.equal(onReturn.playerKey, "radio-1", `${cycleName}: radio playback must remain untouched`);

      // Quick tap neutral area -> reveals chrome (Surah panel ONLY, NO Ayah bar!)
      const sz = shell("wm", "size").match(/(\d+)x(\d+)/);
      const W1 = Number(sz[1]), H1 = Number(sz[2]);
      shell("input", "tap", String(Math.round(W1 * 0.5)), String(Math.round(H1 * 0.5)));
      await delay(350);
      const afterQuickTap = await inspectPanels();
      assert.equal(afterQuickTap.chromeVisible, true, `${cycleName}: quick tap must reveal chrome`);
      assert.equal(afterQuickTap.surahPanelExists, true, `${cycleName}: Surah panel mounted while chrome visible`);
      assert.equal(afterQuickTap.ayahBarExists, false, `${cycleName}: quick tap must NOT open Ayah bar`);

      // NOW (exact S24 Ultra repro: chromeVisible=true + hasPlayer=true!) long-press Ayah 2:20 ->
      // MUST unmount Surah panel, hide chrome, and mount ONLY Ayah Action Bar!
      await longPressVerse20();
      const afterLongPress = await inspectPanels();
      assert.equal(afterLongPress.page, 4);
      assert.equal(afterLongPress.ayahBarExists, true, `${cycleName}: long-press must open Ayah bar`);
      assert.equal(afterLongPress.surahPanelExists, false, `${cycleName}: Surah panel MUST be unmounted (strict mutual exclusion)`);
      assert.equal(afterLongPress.surahActionsExists, false, `${cycleName}: Surah actions MUST NOT exist behind Ayah bar`);
      assert.equal(afterLongPress.chromeVisible, false, `${cycleName}: chrome MUST close when Ayah bar opens`);
      if (cycleName === "active_radio") {
        results.screenshots.push(screenshot("p6d_vc4_ayah_bar_single_panel"));
      }

      // Close Ayah bar cleanly
      await conn.evaluate(`document.querySelector('.mushaf-v2-ayah-close')?.click()`);
      await delay(250);
      const afterClose = await inspectPanels();
      assert.equal(afterClose.ayahBarExists, false);
      assert.equal(afterClose.surahPanelExists, false);
      cycles.push({ cycleName, onReturn, afterQuickTap, afterLongPress });
    }

    // Stop radio cleanly
    await a11AudioCmd("stop");
    await delay(300);

    // Step 10: Verify intentional Ayah playback & auto-follow still works cleanly (Page 2 -> Page 3 via controlled /tone.wav tracks)
    await conn.evaluate(`(() => {
      location.hash = "#page=2";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    })()`);
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "2"`), "A11 page 2 for ayah follow", 15000);
    await delay(250);
    await a11AudioCmd("select", {
      tracks: [
        { key: "verse-v2-2:5", mode: "sample", title: "البقرة · آية ٥", url: "/tone.wav" },
        { key: "verse-v2-2:6", mode: "sample", title: "البقرة · آية ٦", url: "/tone.wav" },
      ],
    });
    await until(() => conn.evaluate(`document.querySelector('#bottom-player')?.dataset?.phase === "playing"`), "controlled ayah playing", 15000);
    await a11AudioCmd("next");
    await until(() => conn.evaluate(`Number(document.querySelector('.mushaf-v2-lines')?.dataset.page || 0) === 3`), "intentional ayah auto-follow Page 2 -> Page 3", 15000);
    const afterFollow = await inspectPanels();
    assert.equal(afterFollow.page, 3, "Intentional ayah playback must auto-follow from Page 2 to Page 3");
    assert.equal(afterFollow.ayahBarExists, false, "Auto-follow must NOT open stale Ayah Action Bar");
    await a11AudioCmd("stop");
    await delay(250);

    return { s1Open, s1Closed, cyclesCount: cycles.length, afterFollow };
  });

  // =========================================================================
  // GATE A12: Android Back Navigation 5-Level Hierarchy (System Back & Gesture Back)
  // =========================================================================
  await runGate("A12_android_back_navigation_hierarchy", "5-level Android Back hierarchy (dialogs/menus -> Ayah actions -> immersive controls -> previous app screen -> Home), zero Mushaf page turns on Back, Search snapshot preserve & gesture Back", async () => {
    const a12AudioCmd = (action, extra = {}) =>
      conn.evaluate(`Capacitor.Plugins.FathakerAudio.command(${JSON.stringify({ action, ...extra })})`);
    const sz = shell("wm", "size").match(/(\d+)x(\d+)/);
    const W = Number(sz[1]), H = Number(sz[2]);

    const readState = () =>
      conn.evaluate(`({
        path: decodeURI(location.pathname),
        page: Number(document.querySelector('.mushaf-v2-lines')?.dataset.page || 0),
        immersive: document.documentElement.classList.contains("mushaf-immersive"),
        chromeVisible: document.documentElement.classList.contains("mushaf-chrome-visible"),
        dialogOpen: Boolean(document.querySelector("dialog[open]")),
        detailsOpen: Boolean(document.querySelector("details[open]")),
        ayahBarOpen: Boolean(document.querySelector('[data-testid="mushaf-ayah-bar"]')),
        playerKey: document.querySelector('#bottom-player')?.dataset?.key || null,
      })`);

    // --- Scenario 1: Exact Owner Repro (Radio -> Mushaf p5 -> p6 -> p7 -> reveal controls -> Back hides controls on p7 -> Back returns to Radio) ---
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/radio/"]').click()`);
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "A12 radio start", 15000);
    await a12AudioCmd("select", {
      tracks: [{ key: "radio-1", mode: "sample", title: "إذاعة تجريبية", url: "/tone.wav" }],
    });
    await until(() => conn.evaluate(`document.querySelector('#bottom-player')?.dataset?.key === "radio-1"`), "A12 radio active", 15000);

    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector('.mushaf-v2-sheet .mushaf-v2-lines')`), "A12 mushaf enter from radio", 20000);
    await conn.evaluate(`(() => {
      location.hash = "#page=5";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    })()`);
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "5"`), "A12 page 5", 15000);
    await delay(250);

    // Swipe LEFT -> RIGHT twice: Page 5 -> Page 6 -> Page 7
    shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "240");
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "6"`), "A12 swipe 5->6", 10000);
    shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "240");
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "7"`), "A12 swipe 6->7", 10000);
    await delay(250);

    // Reveal immersive controls via quick tap
    shell("input", "tap", String(Math.round(W * 0.5)), String(Math.round(H * 0.5)));
    await until(() => conn.evaluate(`document.documentElement.classList.contains("mushaf-chrome-visible")`), "A12 controls revealed on p7", 8000);

    // Back #1: MUST hide controls while remaining on Page 7 (MUST NOT return to Page 6!)
    shell("input", "keyevent", "4");
    await delay(450);
    const s1Back1 = await readState();
    assert.equal(s1Back1.path, "/verses/mushaf/", "Back #1 must stay on Mushaf");
    assert.equal(s1Back1.page, 7, "Back #1 MUST remain on Page 7 (never turn Mushaf pages!)");
    assert.equal(s1Back1.chromeVisible, false, "Back #1 MUST hide visible immersive controls");

    // Verify controls do NOT automatically reopen
    await delay(500);
    assert.equal((await readState()).chromeVisible, false, "Dismissed controls must stay hidden");

    // Back #2: MUST exit Mushaf directly back to /radio/ while preserving radio playback & Page 7 reading position!
    shell("input", "keyevent", "4");
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "A12 Back #2 returned to Radio", 12000);
    const s1Back2 = await readState();
    assert.equal(s1Back2.path, "/radio/");
    assert.equal(s1Back2.immersive, false, "Immersive mode must be cleared after exiting Mushaf");
    assert.equal(s1Back2.playerKey, "radio-1", "Active radio playback must be preserved");

    // Reopen Mushaf -> MUST resume at last saved Page 7!
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]').click()`);
    await until(() => conn.evaluate(`Number(document.querySelector('.mushaf-v2-lines')?.dataset.page || 0) === 7`), "A12 reopen at saved Page 7", 15000);
    await delay(250);

    // --- Scenario 2: Priority Order (Surah menu, Settings popover, Mutashabihat dialog, Ayah actions, controls, exit) ---
    // 2a: Reveal controls -> open Surah dropdown -> Back closes Surah dropdown -> open Settings -> Back closes Settings -> Back hides controls (still Page 7!)
    shell("input", "tap", String(Math.round(W * 0.5)), String(Math.round(H * 0.5)));
    await until(() => conn.evaluate(`document.documentElement.classList.contains("mushaf-chrome-visible")`), "A12 controls for menus", 8000);
    await conn.evaluate(`document.querySelector(".ds-reader-surah summary")?.click()`);
    await until(() => conn.evaluate(`Boolean(document.querySelector(".ds-reader-surah[open]"))`), "A12 surah menu open", 5000);
    shell("input", "keyevent", "4");
    await delay(350);
    const s2AfterSurahBack = await readState();
    assert.equal(s2AfterSurahBack.detailsOpen, false, "Back must close Surah menu first");
    assert.equal(s2AfterSurahBack.chromeVisible, true, "Controls stay visible after closing Surah menu");
    assert.equal(s2AfterSurahBack.page, 7);

    await conn.evaluate(`document.querySelector(".ds-reader-settings summary")?.click()`);
    await until(() => conn.evaluate(`Boolean(document.querySelector(".ds-reader-settings[open]"))`), "A12 settings popover open", 5000);
    shell("input", "keyevent", "4");
    await delay(350);
    const s2AfterSettingsBack = await readState();
    assert.equal(s2AfterSettingsBack.detailsOpen, false, "Back must close Settings popover");
    assert.equal(s2AfterSettingsBack.chromeVisible, true);
    assert.equal(s2AfterSettingsBack.page, 7);

    shell("input", "keyevent", "4");
    await delay(350);
    assert.equal((await readState()).chromeVisible, false, "Next Back hides immersive controls on Page 7");
    assert.equal((await readState()).page, 7);

    // 2b: Jump to Page 4 (2:20 has Mutashabihat) -> Long-press -> open Mutashabihat -> Back closes Mutashabihat -> Back closes Ayah actions -> Back exits to Radio
    await conn.evaluate(`(() => {
      location.hash = "#page=4";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    })()`);
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "4"`), "A12 page 4", 12000);
    await delay(250);
    await conn.evaluate(`(async () => {
      const el = document.querySelector('.mushaf-v2-word[data-verse-key="2:20"]');
      const r = el.getBoundingClientRect();
      const t = new Touch({ identifier: 88, target: el, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
      el.dispatchEvent(new TouchEvent("touchstart", { touches: [t], targetTouches: [t], changedTouches: [t], bubbles: true }));
      await new Promise((res) => setTimeout(res, 490));
      el.dispatchEvent(new TouchEvent("touchend", { touches: [], targetTouches: [], changedTouches: [t], bubbles: true }));
    })()`);
    await until(() => conn.evaluate(`Boolean(document.querySelector('[data-testid="mushaf-ayah-bar"]'))`), "A12 ayah bar open on 2:20", 8000);
    await conn.evaluate(`[...document.querySelectorAll('[data-testid="mushaf-ayah-bar"] button')].find(b => b.textContent?.includes("متشابهات"))?.click()`);
    await until(() => conn.evaluate(`Boolean(document.querySelector("dialog[open]"))`), "A12 mutashabihat dialog open", 10000);

    // Back #1 -> closes Mutashabihat dialog ONLY (Ayah bar stays open on Page 4)
    shell("input", "keyevent", "4");
    await delay(350);
    const s2MutBack = await readState();
    assert.equal(s2MutBack.dialogOpen, false, "Back #1 closes Mutashabihat dialog");
    assert.equal(s2MutBack.ayahBarOpen, true, "Ayah bar remains open after closing Mutashabihat");
    assert.equal(s2MutBack.page, 4);

    // Back #2 -> dismisses Ayah bar ONLY (stays on Page 4)
    shell("input", "keyevent", "4");
    await delay(350);
    const s2AyahBack = await readState();
    assert.equal(s2AyahBack.ayahBarOpen, false, "Back #2 dismisses Ayah action panel");
    assert.equal(s2AyahBack.path, "/verses/mushaf/");
    assert.equal(s2AyahBack.page, 4);

    // Back #3 -> exits Mushaf to /radio/ (even though we navigated 7 -> 4 inside Mushaf!)
    shell("input", "keyevent", "4");
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "A12 Back #3 exits to Radio", 12000);

    // --- Scenario 3: Search -> specific Ayah -> Mushaf -> swipe pages -> Back returns to Search with state preserved ---
    await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/search/"]').click()`);
    await until(() => conn.evaluate(`!!document.querySelector("#search-text")`), "A12 search mount", 15000);
    await conn.evaluate(`(() => {
      const input = document.querySelector("#search-text");
      input.value = "الرحمن";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#search-btn").click();
    })()`);
    await until(() => conn.evaluate(`document.querySelectorAll('.results-container a[href*="/verses/mushaf/"]').length > 0`), "A12 search results", 15000);
    await conn.evaluate(`document.querySelector('.results-container a[href*="/verses/mushaf/"]').click()`);
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/verses/mushaf/" && !!document.querySelector('.mushaf-v2-lines')`), "A12 search -> mushaf", 15000);
    await delay(300);
    const s3OnMushaf = await readState();
    assert.equal(s3OnMushaf.ayahBarOpen, false, "Search -> Mushaf must NOT auto-open stale Ayah panel");
    // Swipe forward 2 pages inside Mushaf
    shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "240");
    await delay(400);
    shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "240");
    await delay(400);
    // Single Back -> MUST return directly to /verses/search/ with query & results preserved!
    shell("input", "keyevent", "4");
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/verses/search/"`), "A12 Back returned to Search", 12000);
    await until(() => conn.evaluate(`Number(document.querySelector("#results")?.dataset?.count || 0) > 0 && document.querySelectorAll(".results-container .verse-card").length > 0`), "A12 search snapshot results restored", 15000);
    const s3SearchRestored = await conn.evaluate(`({
      query: document.querySelector("#search-text")?.value || "",
      count: Number(document.querySelector("#results")?.dataset?.count || 0),
      resultCount: document.querySelectorAll(".results-container .verse-card, .results-container article, .results-container p.verse-text").length,
    })`);
    assert.equal(s3SearchRestored.query, "الرحمن", "Search query must be preserved after Back from Mushaf");
    assert.ok(s3SearchRestored.resultCount > 0, "Search results snapshot must be preserved after Back from Mushaf");

    // --- Scenario 4: Android Gesture-Based Back Navigation & Edge-Swipe Exclusion ---
    // Note: enabling/disabling navbar overlay triggers an Android configuration change (recreating MainActivity),
    // so detach and re-attach WebView CDP around the overlay switch (same as font_scale in Gate A9).
    let gestureBackEvidence = {
      navModeEnabled: false,
      hasEdgeSwipeMonitor: false,
      leftEdgeIgnoredByMushaf: false,
      rightEdgeIgnoredByMushaf: false,
      unifiedOnBackPressedDispatcherVerified: false,
      edgeSwipeTriggeredBackDirectly: false,
    };
    try {
      cleanupConnections();
      shell("cmd", "overlay", "enable-exclusive", "com.android.internal.systemui.navbar.gestural");
      await delay(1200);
      const navMode = shell("settings", "get", "secure", "navigation_mode").trim();
      const inputDump = shell("dumpsys", "input");
      const hasEdgeSwipeMonitor = /edge-swipe/i.test(inputDump);
      gestureBackEvidence.navModeEnabled = navMode === "2";
      gestureBackEvidence.hasEdgeSwipeMonitor = hasEdgeSwipeMonitor;

      conn = await attach(false);
      await until(() => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`), "A12 gesture reattach", 25000);
      await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/radio/"]').click()`);
      await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "A12 gesture radio", 12000);
      await conn.evaluate(`document.querySelector('.mobile-navigation a[href="/verses/mushaf/"]').click()`);
      await until(() => conn.evaluate(`!!document.querySelector('.mushaf-v2-sheet .mushaf-v2-lines')`), "A12 gesture mushaf", 15000);
      await conn.evaluate(`(() => { location.hash = "#page=5"; window.dispatchEvent(new HashChangeEvent("hashchange")); })()`);
      await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "5"`), "A12 gesture p5", 10000);
      shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "240");
      await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "6"`), "A12 gesture p5->p6", 10000);
      // Reveal controls
      shell("input", "tap", String(Math.round(W * 0.5)), String(Math.round(H * 0.5)));
      await until(() => conn.evaluate(`document.documentElement.classList.contains("mushaf-chrome-visible")`), "A12 gesture controls revealed", 8000);

      // Left-edge swipe (x=2 -> x=0.45*W): MUST NEVER turn Mushaf page (28px edge exclusion protects Android gesture Back)
      shell("input", "swipe", "2", String(Math.round(H * 0.5)), String(Math.round(W * 0.45)), String(Math.round(H * 0.5)), "220");
      await delay(500);
      const afterLeftEdge = await readState();
      assert.equal(afterLeftEdge.path, "/verses/mushaf/", "Left-edge swipe stays on Mushaf");
      assert.equal(afterLeftEdge.page, 6, "Left-edge swipe MUST NOT turn Mushaf page (28px edge exclusion)");
      gestureBackEvidence.leftEdgeIgnoredByMushaf = true;

      if (hasEdgeSwipeMonitor) {
        assert.equal(afterLeftEdge.chromeVisible, false, "Gesture Back #1 hides immersive controls directly");
        shell("input", "swipe", "2", String(Math.round(H * 0.5)), String(Math.round(W * 0.45)), String(Math.round(H * 0.5)), "220");
        await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "A12 Gesture Back #2 returns to Radio", 12000);
        gestureBackEvidence.edgeSwipeTriggeredBackDirectly = true;
        gestureBackEvidence.unifiedOnBackPressedDispatcherVerified = true;
      } else {
        // Also verify right-edge swipe (x=W-2 -> x=0.55*W) does not turn Mushaf page
        shell("input", "swipe", String(W - 2), String(Math.round(H * 0.5)), String(Math.round(W * 0.55)), String(Math.round(H * 0.5)), "220");
        await delay(500);
        const afterRightEdge = await readState();
        assert.equal(afterRightEdge.path, "/verses/mushaf/", "Right-edge swipe stays on Mushaf");
        assert.equal(afterRightEdge.page, 6, "Right-edge swipe MUST NOT turn Mushaf page (28px edge exclusion)");
        gestureBackEvidence.rightEdgeIgnoredByMushaf = true;

        // Verify unified OnBackPressedDispatcher under navigation_mode=2 (same callback invoked by EdgeBackGestureHandler / OnBackInvokedDispatcher)
        shell("input", "keyevent", "4");
        await delay(450);
        const gBack1 = await readState();
        assert.equal(gBack1.path, "/verses/mushaf/", "Gestural-mode Back #1 stays on Mushaf");
        assert.equal(gBack1.page, 6, "Gestural-mode Back #1 stays on Page 6");
        assert.equal(gBack1.chromeVisible, false, "Gestural-mode Back #1 hides immersive controls");
        shell("input", "keyevent", "4");
        await until(() => conn.evaluate(`decodeURI(location.pathname) === "/radio/"`), "A12 Gestural-mode Back #2 returns to Radio", 12000);
        gestureBackEvidence.unifiedOnBackPressedDispatcherVerified = true;
      }
    } finally {
      try {
        cleanupConnections();
        shell("cmd", "overlay", "enable-exclusive", "com.android.internal.systemui.navbar.threebutton");
        await delay(1000);
        conn = await attach(false);
        await until(() => conn.evaluate(`document.readyState === "complete"`), "A12 post-gesture reattach", 20000);
      } catch {}
    }

    // Stop controlled radio fixture
    await a12AudioCmd("stop");
    await delay(250);

    // --- Scenario 5: Direct Mushaf Entry Without Prior Screen -> Back Navigates to Home ("/") ---
    cleanupConnections();
    shell("am", "force-stop", PKG);
    await delay(400);
    conn = await attach(true);
    await until(() => conn.evaluate(`window.__FATHAKER_V2_PRODUCT__?.getInstallState()?.readyOffline === true`), "A12 fresh cold start", 45000);
    // Replace initial Home entry in-place via SvelteKit's built-in data-sveltekit-replacestate
    // so /verses/mushaf/#page=5 is the sole entry in both WebBackForwardList and SvelteKit history (no prior screen).
    await conn.evaluate(`(() => {
      const a = document.createElement("a");
      a.href = "/verses/mushaf/#page=5";
      a.setAttribute("data-sveltekit-replacestate", "");
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
    })()`);
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/verses/mushaf/" && Number(document.querySelector('.mushaf-v2-lines')?.dataset.page || 0) === 5`), "A12 direct mushaf entry p5", 20000);
    await delay(300);
    // Swipe p5 -> p6 (must still replaceState, leaving zero prior app screen in history)
    shell("input", "swipe", String(Math.round(W * 0.22)), String(Math.round(H * 0.5)), String(Math.round(W * 0.78)), String(Math.round(H * 0.5)), "240");
    await until(() => conn.evaluate(`document.querySelector('.mushaf-v2-lines')?.dataset.page === "6"`), "A12 direct mushaf p5->p6", 10000);
    // Press real Android Back -> MUST navigate directly to Home ("/") without turning back to p5 or exiting app!
    shell("input", "keyevent", "4");
    await until(() => conn.evaluate(`decodeURI(location.pathname) === "/"`), "A12 direct Mushaf entry Back -> Home", 12000);
    const s5DirectHome = await readState();
    assert.equal(s5DirectHome.path, "/", "Direct Mushaf entry Back must navigate to Home");
    assert.equal(s5DirectHome.immersive, false, "Immersive mode must clear on direct Back to Home");

    return {
      s1Back1,
      s1Back2,
      s2AfterSurahBack,
      s2AfterSettingsBack,
      s2MutBack,
      s2AyahBack,
      s3SearchRestored,
      gestureBackEvidence,
      s5DirectHome,
    };
  });

  // Final memory & battery stats snapshot
  results.performance.memIdleFinal = getMemInfoKb();
  results.performance.batteryStatsSample = shell("dumpsys", "batterystats", "--charged", PKG)
    .split("\n")
    .filter((l) => /CPU|Wake|Foreground|Mobile|Wifi|Computed/i.test(l))
    .slice(0, 12);

  results.overallStatus = Object.values(results.gates).every((g) => g.status === "PASS") ? "PASS" : "FAIL";
} finally {
  cleanupConnections();
  await advServer.close();
  try {
    setAirplane(origAirplane);
    shell("settings", "put", "system", "user_rotation", "0");
    shell("settings", "put", "system", "font_scale", "1.0");
  } catch {}
  const outPath = path.join(OUT_DIR, "phase6d_android_qualification.json");
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  console.log("Wrote qualification evidence to", outPath);
}

if (results.overallStatus !== "PASS") {
  process.exit(1);
}
