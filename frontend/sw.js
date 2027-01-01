const STATIC_CACHE = "cliko-static-v2";
const STATIC_PREFIXES = ["/css/", "/js/", "/img/", "/fonts/"];
const NETWORK_FIRST_PREFIXES = ["/js/", "/css/"];

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (req.mode === "navigate") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isStaticAsset = STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
  if (!isStaticAsset) return;

  const isNetworkFirst = NETWORK_FIRST_PREFIXES.some((prefix) =>
    url.pathname.startsWith(prefix)
  );

  event.respondWith(
    caches.open(STATIC_CACHE).then((cache) => {
      if (isNetworkFirst) {
        return fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === "basic") {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => cache.match(req));
      }

      return cache.match(req).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === "basic") {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);

        return cached || networkFetch;
      });
    })
  );
});
