const CACHE_VERSION = "nexora-notes-v13";
const RUNTIME_CACHE = "nexora-runtime-v1";
const LOCAL_ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./sw.js",
];
const LIBRARY_ASSETS = [
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.min.mjs",
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.worker.min.mjs",
  "https://cdn.jsdelivr.net/npm/perfect-freehand@1.2.2/dist/esm/index.mjs",
  "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js",
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const localRequests = LOCAL_ASSETS.map(asset => new Request(new URL(asset, self.registration.scope), { cache: "reload" }));
    await cache.addAll(localRequests);
    const results = await Promise.allSettled(LIBRARY_ASSETS.map(async url => {
      const request = new Request(url, { mode: "cors", cache: "reload" });
      const response = await fetch(request);
      if (!response.ok) throw new Error(`تعذر تخزين مكتبة NEXORA: ${url}`);
      await cache.put(request, response);
    }));
    const failures = results.filter(result => result.status === "rejected");
    if (failures.length) {
      await caches.delete(CACHE_VERSION);
      throw new Error(`تعذر تخزين ${failures.length} مكتبة مطلوبة للعمل دون اتصال.`);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("nexora-") && key !== CACHE_VERSION && key !== RUNTIME_CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        const cache = await caches.open(CACHE_VERSION);
        cache.put(request, response.clone());
        return response;
      } catch {
        return (await caches.match(request)) || (await caches.match("./index.html"));
      }
    })());
    return;
  }
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok && (url.origin === self.location.origin || url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com")) {
        const runtime = await caches.open(RUNTIME_CACHE);
        runtime.put(request, response.clone());
      }
      return response;
    } catch (error) {
      const fallback = await caches.match(request, { ignoreSearch: false });
      if (fallback) return fallback;
      throw error;
    }
  })());
});
