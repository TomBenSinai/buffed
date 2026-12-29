// Keeps the app itself on the phone, so it opens without a connection.
// The build fills in the version and the files. Data never goes through here: the app
// saves workouts on its own (see src/outbox.ts), and /api is always the real server.
const CACHE = "buffed-__VERSION__";
const FILES = __FILES__;

self.addEventListener("install", (event) => {
  const save = async () => {
    const cache = await caches.open(CACHE);
    // All or nothing: a half saved version would not start.
    await cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" })));
    await self.skipWaiting();
  };
  event.waitUntil(save());
});

self.addEventListener("activate", (event) => {
  const cleanUp = async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("buffed-") && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  };
  event.waitUntil(cleanUp());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  const answer = async () => {
    const cache = await caches.open(CACHE);
    const file = request.mode === "navigate" ? "/" : request;
    return (await cache.match(file, { ignoreSearch: true, ignoreVary: true })) ?? fetch(request);
  };
  event.respondWith(answer());
});
