/* Service worker : coquille de l'appli + tuiles cartographiques IGN en cache. */
var VER = 'v1';
var SHELL = 'shell-' + VER;
var TILES = 'tiles-v1';
var FILES = [
  './', './index.html', './app.js', './geo.js', './style.css', './manifest.webmanifest',
  './leaflet/leaflet.js', './leaflet/leaflet.css',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'
];
var TILE_HOST = 'data.geopf.fr';
var MAX_TILES = 7000;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf('shell-') === 0 && k !== SHELL; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function trim(cache) {
  return cache.keys().then(function (keys) {
    if (keys.length <= MAX_TILES) return;
    return Promise.all(keys.slice(0, keys.length - MAX_TILES + 1000).map(function (k) { return cache.delete(k); }));
  });
}

function tile(req) {
  return caches.open(TILES).then(function (cache) {
    return cache.match(req.url).then(function (hit) {
      if (hit) return hit;
      // 1) requête CORS (réponse lisible, cache léger) ; 2) repli no-cors (réponse opaque)
      return fetch(req.url, { mode: 'cors' }).catch(function () {
        return fetch(req.url, { mode: 'no-cors' });
      }).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) {
          cache.put(req.url, res.clone());
          if (Math.random() < 0.02) trim(cache);
        }
        return res;
      });
    });
  }).catch(function () { return Response.error(); });
}

function shell(req) {
  return caches.open(SHELL).then(function (cache) {
    return cache.match(req, { ignoreSearch: true }).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      }).catch(function () { return null; });
      if (hit) return hit;               // cache d'abord (hors-ligne), mise à jour en arrière-plan
      return net.then(function (res) {
        if (res) return res;
        if (req.mode === 'navigate') return cache.match('./index.html');
        return Response.error();
      });
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.hostname === TILE_HOST) { e.respondWith(tile(req)); return; }
  if (url.origin === self.location.origin) { e.respondWith(shell(req)); }
});
