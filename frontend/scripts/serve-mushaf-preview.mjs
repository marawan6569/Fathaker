#!/usr/bin/env node
/**
 * Private loopback HTTP server for the Fathaker V2 Phase 4 Mushaf Reader preview.
 * Strictly binds to 127.0.0.1, serves the isolated Svelte preview bundle + Fathaker brand assets +
 * private Reader Data Contract JSON + verified local fonts (explicitly excluding QCF_SurahHeader_COLOR).
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const siteDir = path.resolve(process.argv[2] || "");
const dataDir = path.resolve(process.argv[3] || "");
const fontsDir = path.resolve(process.argv[4] || "");
const port = Number(process.argv[5] || 4196);
const brandDir = path.resolve(import.meta.dirname, "../static/brand");

if (!siteDir || !dataDir || !fontsDir) {
  console.error("Usage: serve-mushaf-preview.mjs <siteDir> <dataDir> <fontsDir> [port]");
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
};

function safeResolve(root, rel) {
  const clean = decodeURIComponent(rel).replace(/^\/+/, "");
  const full = path.resolve(root, clean);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  const p = reqUrl.pathname;

  // Hard exclusion of restricted color header font
  if (p.includes("QCF_SurahHeader_COLOR")) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden: QCF_SurahHeader_COLOR-Regular is permanently excluded.");
    return;
  }

  let filePath = null;
  if (p.startsWith("/__mushaf-data/")) {
    filePath = safeResolve(dataDir, p.slice("/__mushaf-data/".length));
  } else if (p.startsWith("/__mushaf-fonts/")) {
    filePath = safeResolve(fontsDir, p.slice("/__mushaf-fonts/".length));
  } else if (p.startsWith("/brand/")) {
    filePath = safeResolve(brandDir, p.slice("/brand/".length));
  } else {
    const rel = p === "/" ? "index.html" : p.slice(1);
    filePath = safeResolve(siteDir, rel);
  }

  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": p.startsWith("/__mushaf-fonts/")
      ? "public, max-age=86400"
      : "no-cache",
  };
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Fathaker Phase 4 Private Mushaf Preview listening on http://127.0.0.1:${port}/`);
});
