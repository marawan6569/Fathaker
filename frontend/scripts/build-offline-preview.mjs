#!/usr/bin/env node
/**
 * Build the isolated Phase 5 private offline integration preview bundle + verified `sw-v2.js`.
 * Strictly refuses to emit output inside the Git repository.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const outDirArg = process.argv[2];
if (!outDirArg) {
  console.error("Usage: build-offline-preview.mjs <privateOutputDir>");
  process.exit(1);
}

const outDir = path.resolve(outDirArg);
const frontendRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(frontendRoot, "..");
if (outDir === repoRoot || outDir.startsWith(repoRoot + path.sep)) {
  throw new Error(`Refusing to build private offline preview inside Git repository: ${outDir}`);
}

// Ensure generated v2 contracts/validators are up to date
execFileSync(process.execPath, [path.join(frontendRoot, "scripts/prepare.mjs")], {
  cwd: frontendRoot,
  stdio: "inherit",
});

// Build standalone Vite bundle into private outDir
execFileSync(
  process.execPath,
  [
    path.join(frontendRoot, "node_modules/vite/bin/vite.js"),
    "build",
    "--config",
    path.join(frontendRoot, "private-offline-harness/vite.offline.config.js"),
  ],
  {
    cwd: frontendRoot,
    env: {
      ...process.env,
      FATHAKER_OFFLINE_PREVIEW_OUT_DIR: outDir,
    },
    stdio: "inherit",
  },
);

// Copy Fathaker brand assets (including brand/fonts/*) so shell works 100% offline with exact visual identity
const brandSrc = path.join(frontendRoot, "static/brand");
const brandDst = path.join(outDir, "brand");
fs.cpSync(brandSrc, brandDst, { recursive: true });

// Collect all built shell assets, hash them with SHA-256, and generate `sw-v2.js`
const files = fs
  .readdirSync(outDir, { recursive: true })
  .map((f) => String(f).replace(/\\/g, "/"))
  .filter((f) => fs.statSync(path.join(outDir, f)).isFile() && f !== "sw-v2.js")
  .sort();

const swTemplate = fs.readFileSync(path.join(frontendRoot, "scripts/sw-v2.js"), "utf8");
const shellHash = createHash("sha256").update(swTemplate);
const urls = [];
const hashes = {};
let shellTotalBytes = 0;

for (const f of files) {
  const raw = fs.readFileSync(path.join(outDir, f));
  shellTotalBytes += raw.length;
  shellHash.update(f).update(raw);
  const urlPath = f === "index.html" ? "/" : "/" + f;
  urls.push(urlPath);
  hashes[urlPath] = createHash("sha256").update(raw).digest("hex");
}

const cacheName = "fathaker-v2-shell-" + shellHash.digest("hex").slice(0, 24);
const swOut =
  `const hashes=${JSON.stringify(hashes)}, shell=${JSON.stringify(urls)}, ` +
  `cacheName=${JSON.stringify(cacheName)}, assetCacheName="fathaker-v2-assets", ` +
  `v2DbName="fathaker-library-v2";\n` +
  swTemplate;

fs.writeFileSync(path.join(outDir, "sw-v2.js"), swOut, "utf8");

console.log(
  JSON.stringify(
    {
      status: "PASS",
      outDir,
      cacheName,
      shellAssetCount: urls.length,
      shellTotalBytes,
      urls,
    },
    null,
    2,
  ),
);
