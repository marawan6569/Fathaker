async function paused() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("fathaker-library-v1", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("content");
      request.result.createObjectStore("personal");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const req = db
        .transaction("personal")
        .objectStore("personal")
        .get("paused");
      req.onsuccess = () =>
        resolve(req.result || self.navigator.connection?.saveData);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}
async function stage() {
  const cache = await caches.open(cacheName);
  for (const path of shell) {
    if (await paused()) throw Error("paused");
    if (await cache.match(path)) continue;
    const response = await fetch(
      new Request(path, {
        cache: "reload",
        credentials: "omit",
        redirect: "error",
      }),
    );
    if (
      !response.ok ||
      /(?:^|,)\s*private\b/i.test(response.headers.get("cache-control") || "")
    )
      throw Error("Shell asset unavailable");
    const digest = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        await response.clone().arrayBuffer(),
      ),
    );
    const actual = Array.from(digest, (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    if (actual !== hashes[path]) throw Error("Shell asset integrity mismatch");
    await cache.put(path, response);
  }
  if (await paused()) throw Error("paused");
}
self.addEventListener("install", (event) =>
  event.waitUntil(
    stage().catch(async (error) => {
      await caches.delete(cacheName);
      throw error;
    }),
  ),
);
// Native waiting lifecycle protects clients doing playback or a content transaction.
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      await clients.claim();
      for (const key of await caches.keys())
        if (key.startsWith("fathaker-shell-") && key !== cacheName)
          await caches.delete(key);
    })(),
  ),
);
self.addEventListener("message", (event) => {
  if (event.data === "claim") {
    event.waitUntil(clients.claim());
    return;
  }
  if (!["check", "repair"].includes(event.data) || !event.ports[0]) return;
  event.waitUntil(
    (async () => {
      try {
        if (event.data === "repair") await stage();
        const cache = await caches.open(cacheName);
        const present = await Promise.all(
          shell.map((path) => cache.match(path)),
        );
        event.ports[0].postMessage(present.every(Boolean));
      } catch {
        event.ports[0].postMessage(false);
      }
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (
    req.method !== "GET" ||
    url.origin !== location.origin ||
    !shell.includes(url.pathname)
  )
    return;
  event.respondWith(
    (async () => {
      const cached = await (await caches.open(cacheName)).match(url.pathname);
      if (cached) return cached;
      try {
        return await fetch(req);
      } catch {
        return new Response(
          "تعذر فتح الملف دون اتصال. أعد الاتصال لإصلاح المكتبة.",
          {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          },
        );
      }
    })(),
  );
});
