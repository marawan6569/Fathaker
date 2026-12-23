#!/usr/bin/env node
/**
 * What a built Fathaker V2 site may contain, and proof that a site or APK still contains it.
 *
 * `build-v2-product.mjs` writes `fathaker-build.json`: the client mode, the exact identity of any
 * bundled content and the hash of every other file. `verifyProductSite` checks a finished tree
 * against it, whichever way the tree was produced. The builder runs it before activating its output,
 * and `build-debug.sh` runs it on its private copy and then compares the finished APK with the
 * verified inventory. The record is not signed: it catches mix-ups, not someone who rewrites it.
 *
 * CLI usage (reads FATHAKER_CLIENT_MODE and FATHAKER_ALLOW_REMOTE_CONTENT):
 *   node scripts/v2-product-site.mjs site <siteDir> <inventoryOut.json>
 *   node scripts/v2-product-site.mjs apk <app.apk> <inventory.json>
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { PRODUCTION_WEB_ID } from "./analytics-config.mjs";
import { FRAME_PATHS, frameFiles } from "./analytics-frame.mjs";
import { STATIC_ASSET_PATHS } from "./static-sources.mjs";
import { isJsonDocument } from "./v2-publication-policy.mjs";
import {
  assertSameContentIdentity,
  collectRelativeFilesRecursive,
  normalizeClientMode,
  rejectionText,
  syntheticTrustOptionsFromEnv,
  verifyStagedContentDirectory,
} from "./verify-v2-bundle.mjs";

export const BUILD_METADATA_FILE = "fathaker-build.json";

/** Compiled into the shell, so it also identifies the mode a site was really built for. */
export const PRODUCT_DB_NAMES = Object.freeze({
  production: "fathaker-product-pub-v2",
  private_development: "fathaker-product-v2",
});
const PUBLICATION_MODES = { production: "public_eligible", private_development: "private_development" };

// Together with OTHER_PATHS, the only paths allowed outside content-v2/.
const PRECACHED_PATHS = [
  ...STATIC_ASSET_PATHS,
  /^(?:index\.html|station-shell\.html|__data\.json)$/,
  /^(?:المكتبة|المصادر|الخصوصية|radio|verses\/(?:mushaf|search|mutashabihat))\/index\.html$/,
  /^radio\/[-\p{L}\p{M}\p{N}_]+\/index\.html$/u,
  /^_app\/(?:version\.json|immutable\/[\w./-]+\.(?:js|css|woff2|svg|png|webp))$/,
  /^local-media\/(?:catalog\.json|\d+-thumb\.webp)$/,
  /^analytics\/frame\.(?:html|js)$/, // assertAnalytics() knows which build may have them
];
const OTHER_PATHS = [/^(?:sw\.js|fathaker-build\.json)$/, /^local-media\/\d+-artwork\.webp$/];

/** The service worker precaches exactly these paths, so it can never list release content. */
export const isPrecachedSitePath = (rel) => PRECACHED_PATHS.some((re) => re.test(rel));

// The only JSON file that is copied into a site from outside the sources.
const MEDIA_CATALOG = "local-media/catalog.json";
const MEDIA_CATALOG_KEYS = new Set(["revision", "navigation", "stations", "audio"]);
function isMediaCatalog(bytes) {
  const keys = isJsonDocument(bytes) ? Object.keys(JSON.parse(bytes.toString("utf8"))) : [];
  return keys.length > 0 && keys.every((key) => MEDIA_CATALOG_KEYS.has(key));
}

const FORBIDDEN_PRODUCTION_MARKERS = [
  "fathaker-dev-2026-k1",
  "fathaker-dev-2026-k2",
  "BEGIN PRIVATE KEY",
  "BEGIN RSA PRIVATE KEY",
  "quran-morphology",
];

function reject(code, message) {
  throw new Error(`${code}: ${message}`);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isContent = (rel) => rel.startsWith("content-v2/");
const readTree = (root) =>
  new Map(collectRelativeFilesRecursive(root).map((rel) => [rel, fs.readFileSync(path.join(root, rel))]));

/** The hash of every file outside the release, which has its own record. */
const shellHashes = (files) =>
  Object.fromEntries(
    [...files]
      .filter(([rel]) => !isContent(rel) && rel !== BUILD_METADATA_FILE)
      .map(([rel, bytes]) => [rel, sha256(bytes)]),
  );

/** Call this last, because it records every other file of the site. */
export function writeBuildMetadata(siteDir, { clientMode, syntheticTrustRoots, appVersion, analytics, bundledContent }) {
  const shellFiles = shellHashes(readTree(siteDir));
  const meta = { schema: 1, product: "fathaker-v2", clientMode, syntheticTrustRoots, appVersion, analytics, bundledContent, shellFiles };
  fs.writeFileSync(path.join(siteDir, BUILD_METADATA_FILE), JSON.stringify(meta) + "\n");
}

function readBuildMetadata(files) {
  const raw = files.get(BUILD_METADATA_FILE);
  if (!raw) return null;
  let meta;
  try {
    meta = JSON.parse(raw.toString("utf8"));
  } catch {
    reject("BUILD_METADATA_INVALID", `${BUILD_METADATA_FILE} is not JSON.`);
  }
  if (
    meta?.schema !== 1 ||
    meta.product !== "fathaker-v2" ||
    !Object.hasOwn(PRODUCT_DB_NAMES, meta.clientMode) ||
    typeof meta.syntheticTrustRoots !== "boolean" ||
    typeof meta.bundledContent !== "object" ||
    typeof meta.shellFiles !== "object" ||
    meta.shellFiles === null
  ) {
    reject("BUILD_METADATA_INVALID", `${BUILD_METADATA_FILE} does not describe a Fathaker V2 build.`);
  }
  const content = meta.bundledContent;
  if (
    content &&
    (content.trustDomain !== meta.clientMode || content.publicationMode !== PUBLICATION_MODES[meta.clientMode])
  ) {
    reject(
      "BUILD_METADATA_CONFLICT",
      `A ${meta.clientMode} build cannot bundle ${content.trustDomain}/${content.publicationMode} content.`,
    );
  }
  return meta;
}

/** Every file that the build of this site recorded, with its hash. Null without a record. */
export function recordedSiteFiles(siteDir) {
  const file = path.join(siteDir, BUILD_METADATA_FILE);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const raw = fs.readFileSync(file);
  const meta = readBuildMetadata(new Map([[BUILD_METADATA_FILE, raw]]));
  return new Map([
    [BUILD_METADATA_FILE, sha256(raw)],
    ...Object.entries(meta.shellFiles),
    ...(meta.bundledContent?.files ?? []).map((entry) => [`content-v2/${entry.path}`, entry.sha256]),
  ]);
}

/** Library data is JSON. It must not travel outside the release under a path that the policy allows. */
function assertNoDisguisedData(files) {
  for (const [rel, bytes] of files) {
    if (isContent(rel)) continue;
    if (rel === MEDIA_CATALOG && !isMediaCatalog(bytes)) {
      reject("UNEXPECTED_SITE_FILE", `'${rel}' is not a media catalog.`);
    }
    if (!/\.(?:json|webmanifest)$/.test(rel) && isJsonDocument(bytes)) {
      reject("UNEXPECTED_SITE_FILE", `'${rel}' holds JSON data under another name.`);
    }
  }
}

function assertCompiledMode(files, clientMode) {
  const other = clientMode === "production" ? "private_development" : "production";
  const compiled = [...files].filter(([rel]) => /^_app\/.+\.js$/.test(rel)).map(([, bytes]) => bytes);
  const has = (mode) => compiled.some((bytes) => bytes.includes(PRODUCT_DB_NAMES[mode]));
  const worker = files.get("sw.js")?.includes(`v2DbName=${JSON.stringify(PRODUCT_DB_NAMES[clientMode])}`);
  if (!has(clientMode) || has(other) || !worker) {
    reject("SHELL_MODE_MISMATCH", `The compiled shell was not built as ${clientMode}.`);
  }
}

/**
 * Only the website build that the record names may reach Google, only with the configuration in the record,
 * and only from the frame. Builds from before analytics have no such entry and must contain none of it.
 */
function assertAnalytics(files, meta) {
  const config = meta?.analytics ?? null;
  const expected = frameFiles(config);
  for (const rel of FRAME_PATHS) {
    if (files.get(rel)?.toString("utf8") !== expected[rel]) {
      reject("ANALYTICS_MISMATCH", `'${rel}' does not belong to a build with analytics ${JSON.stringify(config)}.`);
    }
  }
  const live = config?.environment === "production" && config.target === "web";
  for (const [rel, bytes] of files) {
    if (isContent(rel) || rel === BUILD_METADATA_FILE) continue;
    if (bytes.includes("googletagmanager.com") && !Object.hasOwn(expected, rel)) {
      reject("ANALYTICS_LEAK", `'${rel}' loads Google's tag outside the analytics frame.`);
    }
    if (bytes.includes(PRODUCTION_WEB_ID) && !live) {
      reject("ANALYTICS_LEAK", `'${rel}' names the live property, but this is not the public website.`);
    }
  }
}

/**
 * Verify a finished site. Returns its mode, bundled content identity and complete file inventory.
 *
 * A site without build metadata is a schema-v1 site, or a V2 site from before the metadata existed.
 * The latter is accepted only when private development is requested explicitly.
 */
export async function verifyProductSite(
  siteDir,
  { requestedMode, allowRemoteContent = false, overrideTrustRoots, syntheticPackagingTest = false } = {},
) {
  const root = path.resolve(siteDir);
  if (!fs.existsSync(path.join(root, "index.html"))) reject("MISSING_SITE", `No index.html in '${root}'.`);
  if (requestedMode !== undefined) normalizeClientMode(requestedMode);

  const files = readTree(root);
  const hasContentDir = fs.existsSync(path.join(root, "content-v2"));
  const meta = readBuildMetadata(files);
  const isV2 = Boolean(meta) || hasContentDir || Boolean(files.get("sw.js")?.includes("v2DbName="));

  if (meta && requestedMode !== undefined && requestedMode !== meta.clientMode) {
    reject("CLIENT_MODE_CONFLICT", `Requested ${requestedMode}, but the site was built as ${meta.clientMode}.`);
  }
  if (isV2 && !meta) {
    if (requestedMode === undefined) {
      reject(
        "CLIENT_MODE_UNSPECIFIED",
        `This V2 site has no ${BUILD_METADATA_FILE}. Rebuild it, or set FATHAKER_CLIENT_MODE=private_development.`,
      );
    }
    if (requestedMode === "production") {
      reject("BUILD_METADATA_REQUIRED", `A production V2 site must carry ${BUILD_METADATA_FILE}. Rebuild it.`);
    }
  }
  const clientMode = meta?.clientMode ?? requestedMode;
  if (isV2) assertCompiledMode(files, clientMode);
  if (isV2) assertAnalytics(files, meta);
  if (meta?.syntheticTrustRoots && !syntheticPackagingTest) {
    reject("SYNTHETIC_BUILD_REFUSED", "This site was compiled with synthetic test trust roots.");
  }

  if (clientMode === "production") {
    for (const [rel, bytes] of files) {
      if (isContent(rel)) continue;
      const marker = FORBIDDEN_PRODUCTION_MARKERS.find((needle) => bytes.includes(needle));
      if (marker) reject("PRODUCTION_BUNDLE_LEAK", `Forbidden marker '${marker}' in '${rel}'.`);
    }
  }

  let content = null;
  if (isV2) {
    const expected = meta?.bundledContent ?? null;
    if (meta && !expected && hasContentDir) {
      reject("UNEXPECTED_CONTENT_IN_SHELL", "A build without bundled content must not contain content-v2/.");
    }
    const stray = [...files.keys()].find(
      (rel) =>
        !isContent(rel) &&
        !isPrecachedSitePath(rel) &&
        !OTHER_PATHS.some((re) => re.test(rel)) &&
        // Sites from before the metadata existed also carry the neutral v1 corpus.
        (meta || !rel.startsWith("content/")),
    );
    if (stray) reject("UNEXPECTED_SITE_FILE", `'${stray}' is not part of the V2 site path policy.`);
    if (expected || hasContentDir) {
      const verified = await verifyStagedContentDirectory(path.join(root, "content-v2"), {
        clientMode,
        entryRelPath: expected?.entryPath,
        overrideTrustRoots,
        syntheticPackagingTest,
      });
      content = verified.identity;
      if (expected) assertSameContentIdentity(expected, content, "bundled content");
      const listed = new Map(content.files.map((file) => [`content-v2/${file.path}`, file.sha256]));
      for (const [rel, bytes] of files) {
        if (isContent(rel) && listed.get(rel) !== sha256(bytes)) {
          reject("UNEXPECTED_UNLISTED_FILE", `'${rel}' is not part of the verified release.`);
        }
      }
    }
  }
  if (meta) {
    const found = shellHashes(files);
    const changed = Object.keys({ ...meta.shellFiles, ...found }).find((rel) => meta.shellFiles[rel] !== found[rel]);
    if (changed) reject("SITE_CHANGED_SINCE_BUILD", `'${changed}' is not as it was built. Build the site again.`);
  }
  if (isV2) assertNoDisguisedData(files);
  if (!allowRemoteContent && !(isV2 ? content : files.has("content/manifest.json"))) {
    reject(
      "NO_BUNDLED_CONTENT",
      "The site bundles no library. Set FATHAKER_ALLOW_REMOTE_CONTENT=1 for a build that downloads it.",
    );
  }

  return {
    product: isV2 ? "fathaker-v2" : "fathaker-v1",
    clientMode: clientMode ?? null,
    analytics: meta?.analytics ?? null,
    bundledContent: content,
    files: [...files].map(([rel, bytes]) => ({ path: rel, bytes: bytes.length, sha256: sha256(bytes) })),
  };
}

/** Read an APK through its ZIP central directory, the same index Android uses. */
function readApkEntries(apkPath) {
  const apk = fs.readFileSync(apkPath);
  let end = apk.length - 22;
  while (end >= 0 && apk.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) reject("APK_UNREADABLE", `'${apkPath}' has no ZIP directory.`);
  const entries = new Map();
  let at = apk.readUInt32LE(end + 16);
  for (let left = apk.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (apk.readUInt32LE(at) !== 0x02014b50) reject("APK_UNREADABLE", "Damaged ZIP directory.");
    const method = apk.readUInt16LE(at + 10);
    const nameLength = apk.readUInt16LE(at + 28);
    const name = apk.toString("utf8", at + 46, at + 46 + nameLength);
    const local = apk.readUInt32LE(at + 42);
    const start = local + 30 + apk.readUInt16LE(local + 26) + apk.readUInt16LE(local + 28);
    const raw = apk.subarray(start, start + apk.readUInt32LE(at + 20));
    if (entries.has(name) || (method !== 0 && method !== 8)) reject("APK_UNREADABLE", `Unsupported entry '${name}'.`);
    entries.set(name, () => (method === 8 ? inflateRawSync(raw) : raw));
    at += 46 + nameLength + apk.readUInt16LE(at + 30) + apk.readUInt16LE(at + 32);
  }
  return entries;
}

/** Compare the web assets inside a finished APK with the inventory verified before packaging. */
export function verifyPackagedApk(apkPath, inventory) {
  const prefix = "assets/public/";
  // `capacitor sync` adds these two. They are empty, because the app has no Cordova plugins.
  const generated = new Set(["cordova.js", "cordova_plugins.js"]);
  const expected = new Map(inventory.files.map((file) => [file.path, file]));
  for (const [name, read] of readApkEntries(apkPath)) {
    if (name.endsWith("/")) continue;
    if (!name.startsWith(prefix)) {
      if (name.includes("content-v2/")) reject("APK_ASSET_UNEXPECTED", `'${name}' is outside the web assets.`);
      continue;
    }
    const rel = name.slice(prefix.length);
    const file = expected.get(rel);
    if (!file) {
      if (generated.has(rel) && read().length === 0) continue;
      reject("APK_ASSET_UNEXPECTED", `'${rel}' was not in the verified site.`);
    }
    const bytes = read();
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) {
      reject("APK_ASSET_CHANGED", `'${rel}' differs from the verified site.`);
    }
    expected.delete(rel);
  }
  if (expected.size > 0) reject("APK_ASSET_MISSING", `'${expected.keys().next().value}' is not in the APK.`);
  return { files: inventory.files.length, contentFiles: inventory.bundledContent?.files.length ?? 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const [command, target, inventoryPath] = process.argv.slice(2);
  if (!["site", "apk"].includes(command) || !target || !inventoryPath) {
    console.error("Usage: v2-product-site.mjs site <siteDir> <inventoryOut.json> | apk <app.apk> <inventory.json>");
    process.exit(1);
  }
  try {
    if (command === "site") {
      const result = await verifyProductSite(target, {
        requestedMode: process.env.FATHAKER_CLIENT_MODE || undefined,
        allowRemoteContent: process.env.FATHAKER_ALLOW_REMOTE_CONTENT === "1",
        ...syntheticTrustOptionsFromEnv(),
      });
      // This command is the first step of packaging an app.
      const analytics = result.analytics?.environment ?? "off";
      if (result.analytics?.target === "web") {
        reject("ANALYTICS_TARGET_CONFLICT", "This site reports as a website. Build it with FATHAKER_ANALYTICS_TARGET=android.");
      }
      fs.writeFileSync(inventoryPath, JSON.stringify(result), { mode: 0o600 });
      const content = result.bundledContent;
      console.log(
        `SITE_VERIFIED product=${result.product} mode=${result.clientMode} analytics=${analytics} files=${result.files.length} ` +
          `release=${content?.releaseId ?? "none"} manifest=${content?.manifestSha256 ?? "none"} contentFiles=${content?.files.length ?? 0}`,
      );
    } else {
      const result = verifyPackagedApk(target, JSON.parse(fs.readFileSync(inventoryPath, "utf8")));
      console.log(`APK_ASSETS_VERIFIED files=${result.files} contentFiles=${result.contentFiles}`);
    }
  } catch (err) {
    console.error(rejectionText(err));
    process.exit(1);
  }
}
