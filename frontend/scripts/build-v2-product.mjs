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

const outDirArg = process.argv[2];
const contentRepoArg = process.argv[3];
const legacyMediaArg = process.argv[4] || "";
const clientMode = process.argv[5] === "production" ? "production" : "private_development";
const channelPath =
  process.argv[6] ||
  (clientMode === "production" ? "channels/public.json" : "channels/private-dev.json");

if (!outDirArg || !contentRepoArg) {
  console.error(
    "Usage: build-v2-product.mjs <privateOutDir> <publishedV2RepoDir> [legacyMediaDir] [clientMode] [channelPath]",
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

// 1. Ensure generated v1 + v2 contracts/validators are up to date
execFileSync(process.execPath, [path.join(frontendRoot, "scripts/prepare.mjs")], {
  cwd: frontendRoot,
  stdio: "inherit",
});

// 2. Read station & navigation entries from the verified schema-v2 radio-catalog pack
let stationEntries = [];
let navEntries = [];
let mediaCatalog = null;

if (legacyMediaArg) {
  const mediaCatalogPath = path.join(path.resolve(legacyMediaArg), "catalog.json");
  if (fs.existsSync(mediaCatalogPath)) {
    mediaCatalog = JSON.parse(fs.readFileSync(mediaCatalogPath, "utf8"));
  }
}

const channelFile = path.join(contentRepoDir, channelPath);
if (fs.existsSync(channelFile)) {
  const channel = JSON.parse(fs.readFileSync(channelFile, "utf8"));
  const manifestPath = path.join(contentRepoDir, channel.manifestPath);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const radioPackMeta = manifest.packs.find((p) => p.id === "radio-catalog");
  if (radioPackMeta && radioPackMeta.artifacts?.[0]?.path) {
    const radioFile = path.join(contentRepoDir, radioPackMeta.artifacts[0].path);
    const radioPack = JSON.parse(fs.readFileSync(radioFile, "utf8"));
    stationEntries = [...radioPack.stations]
      .sort((a, b) => a.rank - b.rank)
      .map(({ slug, name }) => ({ slug, name }));
    if (mediaCatalog?.navigation) {
      navEntries = radioPack.navigation
        .map((link) => ({
          name: link.displayName,
          type: link.linkType,
          href: mediaCatalog.navigation[link.id],
        }))
        .filter((l) => l.href);
    }
  }
}

const dbName = clientMode === "production" ? "fathaker-product-pub-v2" : "fathaker-product-v2";
const assetCacheName =
  clientMode === "production" ? "fathaker-product-pub-v2-assets" : "fathaker-product-v2-assets";
const bundleV2Content = process.env.FATHAKER_BUNDLE_V2_CONTENT === "1";
const v2ContentBase = process.env.FATHAKER_V2_CONTENT_BASE || "/content-v2";

const env = {
  ...process.env,
  FATHAKER_CONTENT_SCHEMA: "v2",
  FATHAKER_CLIENT_MODE: clientMode,
  FATHAKER_V2_CHANNEL: channelPath,
  FATHAKER_V2_CONTENT_BASE: v2ContentBase,
  FATHAKER_BUNDLE_V2_CONTENT: bundleV2Content ? "1" : "0",
  FATHAKER_V2_DB_NAME: dbName,
  FATHAKER_V2_ASSET_CACHE: assetCacheName,
  FATHAKER_STATION_ENTRIES: JSON.stringify(stationEntries),
  FATHAKER_NAVIGATION: JSON.stringify(navEntries),
  FATHAKER_BUILD_DIR: outDir,
};

const identity = createHash("sha256")
  .update(env.FATHAKER_CONTENT_SCHEMA)
  .update(env.FATHAKER_CLIENT_MODE)
  .update(env.FATHAKER_V2_CHANNEL)
  .update(env.FATHAKER_V2_CONTENT_BASE)
  .update(env.FATHAKER_BUNDLE_V2_CONTENT)
  .update(env.FATHAKER_STATION_ENTRIES)
  .update(env.FATHAKER_NAVIGATION);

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

// 3. Build the actual SvelteKit product with adapter-static
execFileSync(process.execPath, [path.join(frontendRoot, "node_modules/vite/bin/vite.js"), "build"], {
  cwd: frontendRoot,
  env,
  stdio: "inherit",
});

// 4. Mount optional legacy local-media (station thumbs/artwork + 18,708 ayah audio links)
const localMediaDir = path.join(outDir, "local-media");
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

// 4b. Optionally bundle the exact verified signed schema-v2 core release into `<outDir>/content-v2/`
// for native Capacitor offline bootstrap (Strategy A). The app still runs full Ed25519 signature,
// SHA-256, schema, compatibility, and atomic-activation checks on every bundled artifact.
let bundledContentSummary = null;
if (bundleV2Content) {
  if (!fs.existsSync(channelFile)) {
    throw new Error(`Cannot bundle V2 content: channel pointer missing at ${channelFile}`);
  }
  const channel = JSON.parse(fs.readFileSync(channelFile, "utf8"));
  const channelSigPath = channelPath.replace(/\.json$/, ".sig.json");
  const manifestRel = channel.manifestPath;
  const manifestSigRel = manifestRel.replace(/\.json$/, ".sig.json");
  const manifestAbs = path.join(contentRepoDir, manifestRel);
  if (!fs.existsSync(manifestAbs)) {
    throw new Error(`Cannot bundle V2 content: manifest missing at ${manifestAbs}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestAbs, "utf8"));
  if (clientMode === "production" && manifest.publicationMode !== "public_eligible") {
    throw new Error(
      `Refusing to bundle non-public release (${manifest.publicationMode}) into a production build.`,
    );
  }
  const relPaths = new Set([channelPath, channelSigPath, manifestRel, manifestSigRel]);
  for (const pack of manifest.packs || []) {
    for (const art of pack.artifacts || []) {
      if (art?.path) relPaths.add(art.path);
    }
  }
  for (const asset of manifest.assets || []) {
    if (asset?.path) relPaths.add(asset.path);
  }
  const bundledRoot = path.join(outDir, "content-v2");
  fs.rmSync(bundledRoot, { recursive: true, force: true });
  let bundledBytes = 0;
  const copied = [];
  for (const rel of [...relPaths].sort()) {
    if (rel.includes("..") || rel.includes("QCF_SurahHeader_COLOR")) {
      throw new Error(`Refusing unsafe/excluded bundled content path: ${rel}`);
    }
    const src = path.resolve(contentRepoDir, rel);
    if (!src.startsWith(contentRepoDir + path.sep) || !fs.existsSync(src)) {
      throw new Error(`Missing required signed content artifact for bundling: ${rel}`);
    }
    const dst = path.resolve(bundledRoot, rel);
    if (!dst.startsWith(bundledRoot + path.sep)) {
      throw new Error(`Bundled destination escapes content-v2 root: ${rel}`);
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    bundledBytes += fs.statSync(dst).size;
    copied.push(rel);
  }
  bundledContentSummary = {
    releaseId: manifest.releaseId,
    publicationMode: manifest.publicationMode,
    channelPath,
    fileCount: copied.length,
    uncompressedBytes: bundledBytes,
  };
}

// 5. Generate verified Product Service Worker (`sw.js`) covering full SvelteKit shell + `/content-v2/assets/*`
const files = fs
  .readdirSync(outDir, { recursive: true })
  .map((f) => String(f).replace(/\\/g, "/"))
  .filter(
    (f) =>
      fs.statSync(path.join(outDir, f)).isFile() &&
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
  const raw = fs.readFileSync(path.join(outDir, f));
  shellTotalBytes += raw.length;
  shellHash.update(f).update(raw);
  const urlPath = new URL("/" + f.replace(/(^|\/)index\.html$/, "$1"), "https://localhost").pathname;
  urls.push(urlPath);
  hashes[urlPath] = createHash("sha256").update(raw).digest("hex");
}

const cacheName = "fathaker-product-v2-shell-" + shellHash.digest("hex").slice(0, 24);
fs.writeFileSync(
  path.join(outDir, "sw.js"),
  `const hashes=${JSON.stringify(hashes)}, shell=${JSON.stringify(urls)}, ` +
    `cacheName=${JSON.stringify(cacheName)}, assetCacheName=${JSON.stringify(assetCacheName)}, ` +
    `v2DbName=${JSON.stringify(dbName)}, appSchemaVersion=2, readerContractVersion="fathaker-v2.0";\n` +
    swCode,
  "utf8",
);

console.log(
  JSON.stringify(
    {
      status: "PASS",
      outDir,
      clientMode,
      channelPath,
      dbName,
      assetCacheName,
      cacheName,
      stationRoutes: stationEntries.length,
      shellAssetCount: urls.length,
      shellTotalBytes,
      bundledContent: bundledContentSummary,
    },
    null,
    2,
  ),
);
