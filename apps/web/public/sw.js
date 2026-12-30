// Flash Arcade minimal static-shell service worker.
// Strictly bypasses /api/*, /_fa/*, and *.play.* Title origins so auth & game traffic never caches stale state.
const CACHE_PREFIX = "flash-arcade-shell-";
const build = self.shellAssets ?? [];
const CACHE_NAME = CACHE_PREFIX + (build.join("|") || "dev");
const SHELL_ASSETS = ["/", "/manifest.webmanifest", "/icons/icon-192.svg", "/icons/icon-512.svg", ...build];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.hostname.includes(".play.")) return;
  if (/^\/(api|_fa)(\/|$)/.test(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match("/")) ?? new Response("Offline", { status: 503 });
      }),
    );
    return;
  }

  if (!url.search && SHELL_ASSETS.includes(url.pathname) && url.pathname !== "/") {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => (await cache.match(request)) ?? fetch(request)),
    );
  }
});
