/**
 * Fathaker V2 Schema-V2 Offline Service Worker (`sw-v2.js`).
 *
 * Responsibilities:
 * - Stages and SHA-256-verifies the exact static application shell inventory (`shell`, `hashes`)
 *   into `cacheName` (versioned per shell build) with `credentials: "omit"` and `redirect: "error"`.
 * - Respects persisted `personal.paused` policy in `fathaker-library-v2` IndexedDB.
 * - Serves verified immutable font binaries (`/content-v2/assets/*`) offline from `assetCacheName`
 *   (populated and SHA-256-verified by the schema-v2 installer; never duplicated in IndexedDB).
 * - Serves Arabic/Unicode SPA navigation routes (`/`, `/مصحف`, `/بحث`, `/إذاعات`, `/المصادر`, `/المكتبة`)
 *   offline from the verified cached shell without requiring prior visits to each route!
 * - Never calls skipWaiting unconditionally; protects active audio playback and IDB transactions.
 */

const OFFLINE_ROUTES = new Set([
  "/",
  "/مصحف",
  "/بحث",
  "/إذاعات",
  "/المصادر",
  "/المكتبة",
]);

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

async function stageShell() {
  const cache = await caches.open(cacheName);
  let complete = 0;
  for (const path of shell) {
    if (await isInstallPaused()) throw new Error("paused");
    if (!(await cache.match(path))) {
      const res = await fetch(
        new Request(path, {
          cache: "reload",
          credentials: "omit",
          redirect: "error",
        }),
      );
      if (!res.ok || /(?:^|,)\s*private\b/i.test(res.headers.get("cache-control") || "")) {
        throw new Error(`Shell asset unavailable: ${path}`);
      }
      const bytes = await res.clone().arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const actual = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
      if (actual !== hashes[path]) {
        throw new Error(`Shell asset SHA-256 mismatch for ${path}`);
      }
      await cache.put(path, res);
    }
    complete += 1;
    const pct = Math.floor((complete * 100) / shell.length);
    for (const client of await clients.matchAll({ includeUncontrolled: true, type: "window" })) {
      client.postMessage({ kind: "v2-shell-progress", percent: pct });
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    stageShell().catch(async (err) => {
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
        if (key.startsWith("fathaker-v2-shell-") && key !== cacheName) {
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
  if (!["check", "repair"].includes(event.data) || !event.ports[0]) return;
  event.waitUntil(
    (async () => {
      try {
        if (event.data === "repair") await stageShell();
        const cache = await caches.open(cacheName);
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

  // 1. Serve immutable verified font assets offline from assetCacheName
  if (url.pathname.startsWith("/content-v2/assets/")) {
    event.respondWith(
      (async () => {
        const assetCache = await caches.open(assetCacheName);
        const cached = await assetCache.match(url.pathname);
        if (cached) return cached;
        return fetch(req);
      })(),
    );
    return;
  }

  // 2. Serve verified shell files directly from cacheName
  if (shell.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(cacheName);
        const cached = await cache.match(url.pathname);
        if (cached) return cached;
        return fetch(req);
      })(),
    );
    return;
  }

  // 3. Offline navigation fallback for known Arabic/Unicode routes (even if never visited online!)
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    decodedPath = url.pathname;
  }
  const normalizedRoute = decodedPath.length > 1 && decodedPath.endsWith("/")
    ? decodedPath.slice(0, -1)
    : decodedPath;

  if (req.mode === "navigate" && OFFLINE_ROUTES.has(normalizedRoute)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(cacheName);
        const cachedShell = await cache.match("/");
        if (cachedShell) return cachedShell;
        try {
          return await fetch(req);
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
