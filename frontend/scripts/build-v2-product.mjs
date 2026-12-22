#!/usr/bin/env node
/**
 * Build the integrated Fathaker V2 SvelteKit product (Phase 6A) consuming
 * verified schema-v2 content packs + legacy media/audio catalog.
 *
 * Strictly refuses to emit private product builds inside the Git repository.
 *
 * Usage:
 *   node scripts/build-v2-product.mjs <privateOutDir> <publishedV2RepoDir> [legacyMediaDir] [clientMode]
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  verifyStagedContentDirectory,
  verifyV2BundleForPackaging,
} from "./verify-v2-bundle.mjs";

const outDirArg = process.argv[2];
const contentRepoArg = process.argv[3];
const legacyMediaArg = process.argv[4] || "";
const clientMode = process.argv[5] === "production" ? "production" : "private_development";
const entryPath =
  process.argv[6] ||
  (clientMode === "production" ? "channels/public.json" : "channels/private-dev.json");

if (!outDirArg || !contentRepoArg) {
  console.error(
    "Usage: build-v2-product.mjs <privateOutDir> <publishedV2RepoDir> [legacyMediaDir] [clientMode] [entryPath]",
  );
  process.exit(1);
}

const outDir = path.resolve(outDirArg);
const contentRepoDir = path.resolve(contentRepoArg);
const frontendRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(frontendRoot, "..");

if (outDir === repoRoot || outDir.startsWith(repoRoot + path.sep)) {
  throw new Error(`Refusing to build private V2 product inside Git repository: ${outDir}`);
}

const bundleV2Content = process.env.FATHAKER_BUNDLE_V2_CONTENT === "1";
const syntheticPackagingTest = process.env.FATHAKER_SYNTHETIC_PACKAGING_TEST === "1";
const rawSyntheticRoots =
  syntheticPackagingTest && process.env.FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON
    ? JSON.parse(process.env.FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON)
    : undefined;

if (clientMode === "production" && !syntheticPackagingTest && process.env.FATHAKER_V2_TRUST_ROOTS_JSON) {
  throw new Error(
    "PRODUCTION_TRUST_ROOT_OVERRIDE_FORBIDDEN: FATHAKER_V2_TRUST_ROOTS_JSON is prohibited on real production builds.",
  );
}

// 1. Ensure generated v1 + v2 contracts/validators are up to date
execFileSync(process.execPath, [path.join(frontendRoot, "scripts/prepare.mjs")], {
  cwd: frontendRoot,
  stdio: "inherit",
});

// 2. Cryptographically authenticate channel/direct-manifest BEFORE reading metadata or emitting any files
const entryFile = path.join(contentRepoDir, entryPath);
const entryExists = fs.existsSync(entryFile);
let verifiedBundle = null;

if (bundleV2Content || entryExists) {
  verifiedBundle = await verifyV2BundleForPackaging(contentRepoDir, entryPath, {
    clientMode,
    overrideTrustRoots: rawSyntheticRoots,
    syntheticPackagingTest,
  });
}

// 3. Extract station & navigation entries strictly from the VERIFIED radio-catalog pack
let stationEntries = [];
let navEntries = [];
let mediaCatalog = null;

if (legacyMediaArg) {
  const mediaCatalogPath = path.join(path.resolve(legacyMediaArg), "catalog.json");
  if (fs.existsSync(mediaCatalogPath)) {
    mediaCatalog = JSON.parse(fs.readFileSync(mediaCatalogPath, "utf8"));
  }
}

const radioPack = verifiedBundle?.radioCatalogPack;
if (radioPack && Array.isArray(radioPack.stations)) {
  stationEntries = [...radioPack.stations]
    .sort((a, b) => a.rank - b.rank)
    .map(({ slug, name }) => ({ slug, name }));
  if (mediaCatalog?.navigation && Array.isArray(radioPack.navigation)) {
    navEntries = radioPack.navigation
      .map((link) => ({
        name: link.displayName,
        type: link.linkType,
        href: mediaCatalog.navigation[link.id],
      }))
      .filter((l) => l.href);
  }
}

const dbName = clientMode === "production" ? "fathaker-product-pub-v2" : "fathaker-product-v2";
const assetCacheName =
  clientMode === "production" ? "fathaker-product-pub-v2-assets" : "fathaker-product-v2-assets";
const v2ContentBase = process.env.FATHAKER_V2_CONTENT_BASE || "/content-v2";

// Isolate build into a fresh sibling staging directory so failures NEVER leave partial or stale output
fs.mkdirSync(path.dirname(outDir), { recursive: true });
const stageDir = path.join(
  path.dirname(outDir),
  `.${path.basename(outDir)}.stage-${process.pid}-${Date.now()}`,
);
const backupDir = path.join(
  path.dirname(outDir),
  `.${path.basename(outDir)}.bak-${process.pid}-${Date.now()}`,
);

const env = {
  ...process.env,
  FATHAKER_CONTENT_SCHEMA: "v2",
  FATHAKER_CLIENT_MODE: clientMode,
  FATHAKER_V2_CHANNEL: entryPath,
  FATHAKER_V2_CONTENT_BASE: v2ContentBase,
  FATHAKER_BUNDLE_V2_CONTENT: bundleV2Content ? "1" : "0",
  FATHAKER_V2_DB_NAME: dbName,
  FATHAKER_V2_ASSET_CACHE: assetCacheName,
  FATHAKER_STATION_ENTRIES: JSON.stringify(stationEntries),
  FATHAKER_NAVIGATION: JSON.stringify(navEntries),
  FATHAKER_BUILD_DIR: stageDir,
};
if (syntheticPackagingTest && rawSyntheticRoots !== undefined) {
  env.FATHAKER_V2_TRUST_ROOTS_JSON = JSON.stringify(rawSyntheticRoots);
}

const identity = createHash("sha256")
  .update(env.FATHAKER_CONTENT_SCHEMA)
  .update(env.FATHAKER_CLIENT_MODE)
  .update(env.FATHAKER_V2_CHANNEL)
  .update(env.FATHAKER_V2_CONTENT_BASE)
  .update(env.FATHAKER_BUNDLE_V2_CONTENT)
  .update(env.FATHAKER_STATION_ENTRIES)
  .update(env.FATHAKER_NAVIGATION)
  .update(env.FATHAKER_V2_TRUST_ROOTS_JSON || "");

for (const root of ["src", "scripts", "static", "../shared/contracts/v2"]) {
  const absRoot = path.join(frontendRoot, root);
  if (!fs.existsSync(absRoot)) continue;
  for (const file of fs.readdirSync(absRoot, { recursive: true }).sort()) {
    const full = path.join(absRoot, String(file));
    if (fs.statSync(full).isFile()) {
      identity.update(String(file)).update(fs.readFileSync(full));
    }
  }
}
env.FATHAKER_APP_VERSION = identity.digest("hex");

let bundledContentSummary = null;
let stationRoutes = stationEntries.length;
let shellAssetCount = 0;
let shellTotalBytes = 0;
let cacheName = "";

try {
  // 4. Build the actual SvelteKit product with adapter-static into isolated stageDir
  execFileSync(process.execPath, [path.join(frontendRoot, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: frontendRoot,
    env,
    stdio: "inherit",
  });

  // 4a. Audit compiled production JS bundle to ensure ZERO dev trust roots, private keys, or morphology refs
  if (clientMode === "production") {
    const appDir = path.join(stageDir, "_app");
    if (fs.existsSync(appDir)) {
      const forbiddenNeedles = [
        "fathaker-dev-2026-k1",
        "fathaker-dev-2026-k2",
        "BEGIN PRIVATE KEY",
        "BEGIN RSA PRIVATE KEY",
        "quran-morphology",
      ];
      for (const entry of fs.readdirSync(appDir, { recursive: true })) {
        const full = path.join(appDir, String(entry));
        if (!fs.statSync(full).isFile() || !/\.(?:js|mjs|css|json)$/i.test(String(entry))) continue;
        const text = fs.readFileSync(full, "utf8");
        for (const needle of forbiddenNeedles) {
          if (text.includes(needle)) {
            throw new Error(
              `PRODUCTION_BUNDLE_LEAK: Forbidden marker '${needle}' found in compiled production asset '${entry}'.`,
            );
          }
        }
      }
    }
  }

  // 5. Mount optional legacy local-media (station thumbs/artwork + 18,708 ayah audio links)
  const localMediaDir = path.join(stageDir, "local-media");
  fs.mkdirSync(localMediaDir, { recursive: true });
  if (legacyMediaArg && fs.existsSync(path.resolve(legacyMediaArg))) {
    const from = path.resolve(legacyMediaArg);
    fs.copyFileSync(path.join(from, "catalog.json"), path.join(localMediaDir, "catalog.json"));
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.isFile() && /^\d+-(thumb|artwork)\.webp$/.test(entry.name)) {
        fs.copyFileSync(path.join(from, entry.name), path.join(localMediaDir, entry.name));
      }
    }
  } else {
    fs.writeFileSync(
      path.join(localMediaDir, "catalog.json"),
      JSON.stringify({ revision: null, navigation: {}, stations: {}, audio: {} }),
    );
  }

  // 5b. Copy ONLY cryptographically verified content-v2 files into stageDir/content-v2/
  if (bundleV2Content) {
    if (!verifiedBundle) {
      throw new Error("VERIFICATION_MISSING: Cannot bundle V2 content without a verified bundle result.");
    }
    const bundledRoot = path.join(stageDir, "content-v2");
    fs.mkdirSync(bundledRoot, { recursive: true });
    let bundledBytes = 0;
    for (const rel of verifiedBundle.relPaths) {
      if (rel.includes("..") || rel.includes("QCF_SurahHeader_COLOR")) {
        throw new Error(`Refusing unsafe/excluded bundled content path: ${rel}`);
      }
      const src = path.resolve(contentRepoDir, rel);
      if (!src.startsWith(contentRepoDir + path.sep) || !fs.existsSync(src)) {
        throw new Error(`Missing required verified content artifact for bundling: ${rel}`);
      }
      const dst = path.resolve(bundledRoot, rel);
      if (!dst.startsWith(bundledRoot + path.sep)) {
        throw new Error(`Bundled destination escapes content-v2 root: ${rel}`);
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      bundledBytes += fs.statSync(dst).size;
    }

    // Re-verify the exact staged directory with strict recursive unlisted-file rejection
    await verifyStagedContentDirectory(bundledRoot, {
      clientMode,
      entryRelPath: entryPath,
      overrideTrustRoots: rawSyntheticRoots,
      syntheticPackagingTest,
    });

    bundledContentSummary = {
      releaseId: verifiedBundle.manifest.releaseId,
      publicationMode: verifiedBundle.manifest.publicationMode,
      entryType: verifiedBundle.entryType,
      entryPath,
      fileCount: verifiedBundle.relPaths.length,
      uncompressedBytes: bundledBytes,
      verifiedPacks: verifiedBundle.verifiedPackIds.length,
    };
  }

  // 6. Generate verified Product Service Worker (`sw.js`) covering full SvelteKit shell
  const files = fs
    .readdirSync(stageDir, { recursive: true })
    .map((f) => String(f).replace(/\\/g, "/"))
    .filter(
      (f) =>
        fs.statSync(path.join(stageDir, f)).isFile() &&
      (/^radio\/[-\p{L}\p{M}\p{N}_]+\/(?:index\.html|__data\.json)$/u.test(f) ||
        /^(?:_app\/|brand\/)/.test(f) ||
        /^local-media\/\d+-thumb\.webp$/.test(f) ||
        [
          "local-media/catalog.json",
          "manifest.webmanifest",
          "tone.wav",
          "index.html",
          "__data.json",
          "المكتبة/index.html",
          "المصادر/index.html",
          "radio/index.html",
          "verses/mushaf/index.html",
          "verses/search/index.html",
          "verses/mutashabihat/index.html",
        ].includes(f)),
  )
  .sort();

const swCode = `
async function isInstallPaused() {
  try {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(v2DbName, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains("packs")) d.createObjectStore("packs", { keyPath: "packSha256" });
        if (!d.objectStoreNames.contains("releases")) d.createObjectStore("releases", { keyPath: "releaseId" });
        if (!d.objectStoreNames.contains("indexes")) d.createObjectStore("indexes", { keyPath: "releaseId" });
        if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
        if (!d.objectStoreNames.contains("personal")) d.createObjectStore("personal");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const req = db.transaction("personal", "readonly").objectStore("personal").get("paused");
        req.onsuccess = () => resolve(Boolean(req.result || self.navigator.connection?.saveData));
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

async function verifyCachedShellEntry(cache, p) {
  const existing = await cache.match(p);
  if (!existing || !existing.ok) return false;
  const bytes = await existing.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const actual = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  return actual === hashes[p];
}

async function stageShell(verifyExisting = false) {
  const cache = await caches.open(cacheName);
  let complete = 0;
  const interval = Math.max(1, Math.ceil(shell.length / 20));
  for (const p of shell) {
    if (await isInstallPaused()) throw new Error("paused");
    const okExisting = verifyExisting
      ? await verifyCachedShellEntry(cache, p)
      : Boolean(await cache.match(p));
    if (!okExisting) {
      await cache.delete(p).catch(() => {});
      const res = await fetch(
        new Request(p, { cache: "reload", credentials: "omit", redirect: "error" }),
      );
      if (
        !res.ok ||
        res.status !== 200 ||
        res.type !== "basic" ||
        /(?:^|,)\\s*(?:private|no-store)\\b/i.test(res.headers.get("cache-control") || "")
      ) {
        throw new Error("Shell asset unavailable or non-cacheable: " + p);
      }
      const bytes = await res.clone().arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const actual = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
      if (actual !== hashes[p]) throw new Error("Shell SHA-256 mismatch: " + p);
      await cache.put(p, res);
    }
    complete += 1;
    if (complete % interval === 0 || complete === shell.length) {
      const pct = Math.floor((complete * 100) / shell.length);
      for (const client of await clients.matchAll({ includeUncontrolled: true, type: "window" })) {
        client.postMessage({ kind: "v2-shell-progress", percent: pct });
      }
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    stageShell(false).catch(async (err) => {
      await caches.delete(cacheName);
      throw err;
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await clients.claim();
      for (const key of await caches.keys()) {
        if (key.startsWith("fathaker-product-v2-shell-") && key !== cacheName) {
          await caches.delete(key);
        }
      }
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "claim") {
    event.waitUntil(clients.claim());
    return;
  }
  if (event.data === "meta" && event.ports[0]) {
    event.ports[0].postMessage({
      cacheName,
      assetCacheName,
      v2DbName,
      appSchemaVersion,
      readerContractVersion,
      shellCount: shell.length,
    });
    return;
  }
  if (!["check", "verify", "repair"].includes(event.data) || !event.ports[0]) return;
  event.waitUntil(
    (async () => {
      try {
        if (event.data === "repair") await stageShell(true);
        const cache = await caches.open(cacheName);
        if (event.data === "verify") {
          let allValid = true;
          for (const p of shell) {
            if (!(await verifyCachedShellEntry(cache, p))) {
              allValid = false;
              break;
            }
          }
          event.ports[0].postMessage(allValid);
          return;
        }
        const present = new Set((await cache.keys()).map((req) => new URL(req.url).pathname));
        event.ports[0].postMessage(shell.every((p) => present.has(p)));
      } catch {
        event.ports[0].postMessage(false);
      }
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;

  // Never intercept or cache admin, API, auth, channel, release manifest, or JSON pack fetches!
  if (
    url.pathname.startsWith("/admin/") ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/accounts/") ||
    url.pathname.startsWith("/content-v2/channels/") ||
    url.pathname.startsWith("/content-v2/releases/") ||
    url.pathname.startsWith("/content-v2/packs/")
  ) {
    return;
  }

  // 1. Serve immutable verified V2 font assets offline from assetCacheName (strict path allowlist; never caches unverified network fallback)
  if (url.pathname.startsWith("/content-v2/assets/")) {
    if (
      url.pathname.includes("QCF_SurahHeader_COLOR") ||
      !/^\\/content-v2\\/assets\\/[a-zA-Z0-9._-]+$/.test(url.pathname)
    ) {
      event.respondWith(new Response("Forbidden", { status: 403 }));
      return;
    }
    event.respondWith(
      (async () => {
        const assetCache = await caches.open(assetCacheName);
        const cached = await assetCache.match(url.pathname);
        if (cached) return cached;
        return fetch(new Request(url.pathname, { credentials: "omit", redirect: "error" }));
      })(),
    );
    return;
  }

  // 2. Serve verified shell files (exact pathname match — query strings cannot poison cached shell entries)
  let target = url.pathname;
  if (!shell.includes(target) && req.mode === "navigate" && !target.endsWith("/") && shell.includes(target + "/")) {
    target = target + "/";
  }
  if (shell.includes(target)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(cacheName);
        const cached = await cache.match(target);
        if (cached) return cached;
        try {
          return await fetch(new Request(req, { credentials: "omit", redirect: "error" }));
        } catch {
          return new Response("تعذر فتح الصفحة دون اتصال. أعد الاتصال لاستكمال التثبيت.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
      })(),
    );
  }
});
`;

const shellHash = createHash("sha256").update(swCode);
const urls = [];
const hashes = {};
let shellTotalBytes = 0;

for (const f of files) {
  const raw = fs.readFileSync(path.join(stageDir, f));
  shellTotalBytes += raw.length;
  shellHash.update(f).update(raw);
  const urlPath = new URL("/" + f.replace(/(^|\/)index\.html$/, "$1"), "https://localhost").pathname;
  urls.push(urlPath);
  hashes[urlPath] = createHash("sha256").update(raw).digest("hex");
}

  shellAssetCount = urls.length;
  cacheName = "fathaker-product-v2-shell-" + shellHash.digest("hex").slice(0, 24);
  fs.writeFileSync(
    path.join(stageDir, "sw.js"),
    `const hashes=${JSON.stringify(hashes)}, shell=${JSON.stringify(urls)}, ` +
      `cacheName=${JSON.stringify(cacheName)}, assetCacheName=${JSON.stringify(assetCacheName)}, ` +
      `v2DbName=${JSON.stringify(dbName)}, appSchemaVersion=2, readerContractVersion="fathaker-v2.0";\n` +
      swCode,
    "utf8",
  );

  // 7. Atomic activation: preserve any prior valid outDir until the replacement is completely ready
  if (fs.existsSync(outDir)) {
    fs.renameSync(outDir, backupDir);
    try {
      fs.renameSync(stageDir, outDir);
    } catch (swapErr) {
      fs.renameSync(backupDir, outDir);
      throw swapErr;
    }
    fs.rmSync(backupDir, { recursive: true, force: true });
  } else {
    fs.renameSync(stageDir, outDir);
  }
} catch (err) {
  fs.rmSync(stageDir, { recursive: true, force: true });
  if (fs.existsSync(backupDir) && !fs.existsSync(outDir)) {
    fs.renameSync(backupDir, outDir);
  }
  throw err;
}

console.log(
  JSON.stringify(
    {
      status: "PASS",
      outDir,
      clientMode,
      entryPath,
      channelPath: entryPath,
      dbName,
      assetCacheName,
      cacheName,
      stationRoutes,
      shellAssetCount,
      shellTotalBytes,
      bundledContent: bundledContentSummary,
    },
    null,
    2,
  ),
);
