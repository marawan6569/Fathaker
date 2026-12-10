#!/usr/bin/env node
/**
 * Private loopback HTTP server for the Fathaker V2 Phase 5 Offline Integration Preview.
 *
 * Strictly binds to 127.0.0.1 (default port 4197, non-interfering with 4195 & 4196).
 * Serves:
 * - Isolated built offline preview app shell (`siteDir`, including `sw-v2.js` and `/brand/*`)
 * - Published schema-v2 content repository (`/content-v2/*` -> `contentRepoDir`),
 *   transparently negotiating precompressed `.br` / `.gz` sidecars when requested via Accept-Encoding
 *   so browsers measure real compressed HTTP transfer sizes while Web Crypto verifies exact decoded SHA-256.
 * - Clean Arabic/Unicode route fallback (`/مصحف`, `/بحث`, `/إذاعات`, `/المصادر`, `/المكتبة`) -> `index.html`.
 * - Hard HTTP 403 block on `QCF_SurahHeader_COLOR`.
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const siteDir = path.resolve(process.argv[2] || "");
const contentRepoDir = path.resolve(process.argv[3] || "");
const port = Number(process.argv[4] || 4197);

if (!siteDir || !contentRepoDir) {
  console.error("Usage: serve-offline-preview.mjs <siteDir> <contentRepoDir> [port]");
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
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

const SPA_ROUTES = new Set(["/", "/مصحف", "/بحث", "/إذاعات", "/المصادر", "/المكتبة"]);

function safeResolve(root, rel) {
  let clean;
  try {
    clean = decodeURIComponent(rel).replace(/^\/+/, "");
  } catch {
    return null;
  }
  const full = path.resolve(root, clean);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  const rawPath = reqUrl.pathname;

  if (rawPath.includes("QCF_SurahHeader_COLOR")) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden: QCF_SurahHeader_COLOR-Regular is permanently excluded.");
    return;
  }

  let filePath = null;
  let isImmutable = false;
  let allowPrecompressed = false;

  if (rawPath.startsWith("/content-v2/")) {
    const rel = rawPath.slice("/content-v2/".length);
    filePath = safeResolve(contentRepoDir, rel);
    isImmutable = rel.startsWith("packs/") || rel.startsWith("assets/");
    allowPrecompressed = rel.startsWith("packs/");
  } else {
    let decoded = rawPath;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      decoded = rawPath;
    }
    const normalized = decoded.length > 1 && decoded.endsWith("/") ? decoded.slice(0, -1) : decoded;
    if (SPA_ROUTES.has(normalized)) {
      filePath = safeResolve(siteDir, "index.html");
    } else {
      filePath = safeResolve(siteDir, rawPath.slice(1));
    }
    isImmutable = rawPath.startsWith("/assets/");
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
    "Cache-Control":
      rawPath === "/sw-v2.js"
        ? "no-cache"
        : isImmutable
          ? "public, max-age=31536000, immutable"
          : "no-cache",
  };

  let servePath = filePath;
  if (allowPrecompressed) {
    const ae = String(req.headers["accept-encoding"] || "");
    if (ae.includes("br") && fs.existsSync(filePath + ".br")) {
      servePath = filePath + ".br";
      headers["Content-Encoding"] = "br";
      headers["Vary"] = "Accept-Encoding";
    } else if (ae.includes("gzip") && fs.existsSync(filePath + ".gz")) {
      servePath = filePath + ".gz";
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
    }
  }

  headers["Content-Length"] = String(fs.statSync(servePath).size);
  res.writeHead(200, headers);
  fs.createReadStream(servePath).pipe(res);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Fathaker Phase 5 Private Offline Preview listening on http://127.0.0.1:${port}/`);
});
