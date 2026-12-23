#!/usr/bin/env node
/**
 * Loopback-only HTTP server for the Integrated Fathaker V2 Private Product Preview (Phase 6A).
 *
 * Strictly binds to 127.0.0.1 (default port 4200, preserving 4195, 4196, 4197).
 * Serves:
 * - Built SvelteKit product application (`siteDir`, including `sw.js`, `/brand/*`, `/local-media/*`)
 * - Published schema-v2 content repository (`/content-v2/*` -> `contentRepoDir`)
 *   with transparent precompressed `.br` / `.gz` negotiation.
 * - With a loopback API origin such as http://127.0.0.1:8000: forwards everything below `/radio/api/` to
 *   that Django, so that a build with FATHAKER_RADIO_API=same-origin has its live radio. `/radio/api/`
 *   itself is the page of a station whose address is "api".
 * - Hard HTTP 403 block on `QCF_SurahHeader_COLOR`.
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const siteDir = path.resolve(process.argv[2] || "");
const contentRepoDir = path.resolve(process.argv[3] || "");
const port = Number(process.argv[4] || 4200);
const apiOrigin = process.argv[5] ? new URL(process.argv[5]) : null;
if (apiOrigin && !(apiOrigin.protocol === "http:" && ["127.0.0.1", "localhost"].includes(apiOrigin.hostname))) {
  console.error("The API origin must be an http loopback address.");
  process.exit(1);
}

if (!siteDir || !contentRepoDir) {
  console.error("Usage: serve-v2-product.mjs <siteDir> <contentRepoDir> [port] [apiOrigin]");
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
  ".wav": "audio/wav",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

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

  if (apiOrigin && /^\/radio\/api\/./.test(rawPath)) {
    const { hostname, port: apiPort } = apiOrigin;
    const forward = http.request(
      { hostname, port: apiPort, path: req.url, method: req.method, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    forward.on("error", () => res.destroy());
    req.pipe(forward);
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
    const candidate = safeResolve(siteDir, rawPath.slice(1));
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      const idx = path.join(candidate, "index.html");
      if (fs.existsSync(idx)) filePath = idx;
    } else if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      filePath = candidate;
    }
    // Hosting needs the same rule: a station without a generated page opens the station shell.
    if (!filePath && /^\/radio\/[^/]+\/?$/.test(rawPath)) filePath = path.join(siteDir, "station-shell.html");
    isImmutable = rawPath.startsWith("/_app/immutable/");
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
    "X-Frame-Options": rawPath === "/analytics/frame.html" ? "SAMEORIGIN" : "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Cache-Control":
      rawPath === "/sw.js"
        ? "no-cache"
        : isImmutable
          ? "public, max-age=31536000, immutable"
          : "no-cache",
  };
  if (ext === ".html") {
    headers["Content-Security-Policy"] =
      `frame-ancestors ${rawPath === "/analytics/frame.html" ? "'self'" : "'none'"}; ` +
      "object-src 'none'; base-uri 'self'; form-action 'self'";
  }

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
  console.log(`Fathaker V2 Integrated Private Product Preview listening on http://127.0.0.1:${port}/`);
});
