#!/usr/bin/env node
/**
 * Build the integrated Fathaker V2 SvelteKit product (Phase 6A) consuming
 * verified schema-v2 content packs + legacy media/audio catalog.
 *
 * Strictly refuses to emit private product builds inside the Git repository.
 *
 * Usage:
 *   node scripts/build-v2-product.mjs <privateOutDir> <publishedV2RepoDir> [legacyMediaDir] [clientMode] [entryPath]
 *
 * - `clientMode` is `production` or `private_development` (the default when omitted).
 * - `entryPath` is a channel pointer or a direct release manifest. The runtime installs through
 *   whichever one the build was given.
 * - FATHAKER_BUNDLE_V2_CONTENT=1 ships the release inside the site. Otherwise the site has no
 *   content-v2/ directory at all.
 *
 * Content consistency: the repository is read once. The station list, the bundled files and
 * `fathaker-build.json` all come from the bytes that were verified in that read, and the finished
 * tree is verified again before it replaces the previous output.
 *
 * Failure behaviour: an ordinary error leaves the previous output in place. Replacement takes two
 * renames, so it is not atomic across a crash or power loss. After one, look for the previous
 * output in the sibling `.<name>.bak-*` directory and rename it back. If only deleting that copy
 * fails, the new output is already in place: the build succeeds and warns where the copy is.
 *
 * Replacing an output deletes it, so an existing <privateOutDir> must be empty or an earlier
 * Fathaker V2 site. Anything else is refused and left alone.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
// Loading the verifier also generates the git-ignored contract files that the build itself needs.
import {
  entryTypeOf,
  normalizeClientMode,
  syntheticTrustOptionsFromEnv,
  verifyV2BundleForPackaging,
} from "./verify-v2-bundle.mjs";
import { assertStaticSources } from "./static-sources.mjs";
import {
  isPrecachedSitePath,
  PRODUCT_DB_NAMES,
  verifyProductSite,
  writeBuildMetadata,
} from "./v2-product-site.mjs";

const outDirArg = process.argv[2];
const contentRepoArg = process.argv[3];
const legacyMediaArg = process.argv[4] || "";
const clientMode = normalizeClientMode(process.argv[5] || "private_development");
const defaultChannel = clientMode === "production" ? "channels/public.json" : "channels/private-dev.json";
const entryPath = process.argv[6] || defaultChannel;
const entryType = entryTypeOf(entryPath);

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

/** True if an output exists that may be replaced, false if there is none. */
function hasReplaceableOutput() {
  const current = fs.lstatSync(outDir, { throwIfNoEntry: false });
  if (!current) return false;
  const worker = path.join(outDir, "sw.js");
  const owned = !process.getuid || current.uid === process.getuid();
  const isEmptyOrSite = () =>
    fs.readdirSync(outDir).length === 0 ||
    (fs.existsSync(worker) && fs.readFileSync(worker).includes("v2DbName="));
  if (!current.isDirectory() || !owned || !isEmptyOrSite()) {
    throw new Error(
      `OUTPUT_NOT_REPLACEABLE: '${outDir}' exists and is not an earlier Fathaker V2 site. Choose another directory.`,
    );
  }
  return true;
}
hasReplaceableOutput(); // before the build, and again just before the replacement

const bundleV2Content = process.env.FATHAKER_BUNDLE_V2_CONTENT === "1";
const trustOptions = syntheticTrustOptionsFromEnv();
const { syntheticPackagingTest, overrideTrustRoots: rawSyntheticRoots } = trustOptions;

// Vite compiles this variable into the shell, which must trust exactly the keys that verification used.
if (process.env.FATHAKER_V2_TRUST_ROOTS_JSON) {
  throw new Error("TRUST_ROOT_OVERRIDE_FORBIDDEN: Only this script may set FATHAKER_V2_TRUST_ROOTS_JSON. Unset it.");
}

// 1. Cryptographically authenticate channel/direct-manifest BEFORE reading metadata or emitting any files
let verifiedBundle = null;
if (bundleV2Content || fs.existsSync(path.join(contentRepoDir, entryPath))) {
  verifiedBundle = await verifyV2BundleForPackaging(contentRepoDir, entryPath, { clientMode, ...trustOptions });
}

// 2. Extract station & navigation entries strictly from the VERIFIED radio-catalog pack
let stationEntries = [];
let navEntries = [];

// Read once, so that the compiled navigation and the shipped catalog come from the same bytes.
const mediaDir = legacyMediaArg && fs.existsSync(legacyMediaArg) ? path.resolve(legacyMediaArg) : null;
const mediaCatalogBytes = mediaDir && fs.readFileSync(path.join(mediaDir, "catalog.json"));
const mediaCatalog = mediaCatalogBytes && JSON.parse(mediaCatalogBytes.toString("utf8"));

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

const dbName = PRODUCT_DB_NAMES[clientMode];
const assetCacheName = `${dbName}-assets`;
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
  FATHAKER_V2_CHANNEL: entryType === "channel" ? entryPath : defaultChannel,
  FATHAKER_V2_MANIFEST: entryType === "manifest" ? entryPath : "",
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
  .update(env.FATHAKER_V2_MANIFEST)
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
  // 3. Build the actual SvelteKit product with adapter-static into isolated stageDir
  execFileSync(process.execPath, [path.join(frontendRoot, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: frontendRoot,
    env,
    stdio: "inherit",
  });

  // Vite copies all of static/. V2 never reads the neutral v1 corpus that prepare.mjs puts there.
  fs.rmSync(path.join(stageDir, "content"), { recursive: true, force: true });

  // 4. Mount optional legacy local-media (station thumbs/artwork + 18,708 ayah audio links)
  const localMediaDir = path.join(stageDir, "local-media");
  fs.mkdirSync(localMediaDir, { recursive: true });
  if (mediaDir) {
    fs.writeFileSync(path.join(localMediaDir, "catalog.json"), mediaCatalogBytes);
    for (const entry of fs.readdirSync(mediaDir, { withFileTypes: true })) {
      if (entry.isFile() && /^\d+-(thumb|artwork)\.webp$/.test(entry.name)) {
        fs.copyFileSync(path.join(mediaDir, entry.name), path.join(localMediaDir, entry.name));
      }
    }
  } else {
    fs.writeFileSync(
      path.join(localMediaDir, "catalog.json"),
      JSON.stringify({ revision: null, navigation: {}, stations: {}, audio: {} }),
    );
  }

  // 5. Write the verified bytes themselves. The repository may have changed since it was read.
  if (bundleV2Content) {
    for (const [rel, bytes] of verifiedBundle.files) {
      const dst = path.join(stageDir, "content-v2", rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, bytes);
    }
    const { identity } = verifiedBundle;
    bundledContentSummary = {
      releaseId: identity.releaseId,
      publicationMode: identity.publicationMode,
      entryType,
      entryPath,
      channelSequence: identity.channel?.sequence ?? null,
      manifestSha256: identity.manifestSha256,
      fileCount: identity.files.length,
      uncompressedBytes: identity.files.reduce((sum, file) => sum + file.bytes, 0),
      verifiedPacks: verifiedBundle.verifiedPackIds.length,
    };
  }

  // 6. Generate verified Product Service Worker (`sw.js`) covering full SvelteKit shell
  const files = fs
    .readdirSync(stageDir, { recursive: true })
    .map((f) => String(f).replace(/\\/g, "/"))
    .filter((f) => isPrecachedSitePath(f) && fs.statSync(path.join(stageDir, f)).isFile())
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
shellTotalBytes = 0;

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

  // 7. Record the finished tree and verify it, whatever produced it: exact paths, compiled mode,
  // production leak scan, and bundled content identical to what was authenticated in step 1. A path
  // does not show where a file came from, so also check what Vite copied from static/.
  writeBuildMetadata(stageDir, {
    clientMode,
    syntheticTrustRoots: syntheticPackagingTest,
    appVersion: env.FATHAKER_APP_VERSION,
    bundledContent: bundleV2Content ? verifiedBundle.identity : null,
  });
  await verifyProductSite(stageDir, { requestedMode: clientMode, allowRemoteContent: true, ...trustOptions });
  assertStaticSources(path.join(frontendRoot, "static"));

  // 8. Replace the previous output. An ordinary failure restores it (see the header about crashes).
  if (hasReplaceableOutput()) {
    fs.renameSync(outDir, backupDir);
    try {
      fs.renameSync(stageDir, outDir);
    } catch (swapErr) {
      fs.renameSync(backupDir, outDir);
      throw swapErr;
    }
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      console.warn(`The replaced output could not be deleted. It remains in '${backupDir}': ${cleanupErr.message}`);
    }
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
      entryType,
      entryPath,
      channelPath: env.FATHAKER_V2_CHANNEL,
      manifestPath: env.FATHAKER_V2_MANIFEST || null,
      syntheticTrustRoots: syntheticPackagingTest,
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
