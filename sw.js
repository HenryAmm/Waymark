/* Waymark service worker: app shell offline + map tile cache */
const SHELL = 'waymark-shell-v1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'geo.js', 'leaflet.js', 'leaflet.css',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
const SEEN = 'tiles-seen', SEEN_MAX = 4000;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('waymark-shell-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isTile = url => /\/\d+\/\d+\/\d+(@2x)?\.(png|jpe?g|webp)$/i.test(url.pathname);

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    e.respondWith(shell(req));
  } else if (isTile(url) && !url.searchParams.has('wmsave')) {
    e.respondWith(tile(req));
  }
});

// Stale-while-revalidate for the app's own files; navigations fall back to index.html offline.
async function shell(req) {
  const c = await caches.open(SHELL);
  const key = req.mode === 'navigate' ? 'index.html' : req;
  const hit = await c.match(key, { ignoreSearch: true });
  const net = fetch(req).then(r => { if (r.ok) c.put(key, r.clone()); return r; }).catch(() => null);
  return hit || (await net) || new Response('Offline', { status: 503 });
}

// Cache-first for map tiles. Saved route tiles live in "tiles-saved"; tiles you browse go to "tiles-seen" (capped).
let puts = 0;
async function tile(req) {
  const hit = await caches.match(req.url);
  if (hit) return hit;
  let res;
  try { res = await fetch(req.url, { mode: 'cors', credentials: 'omit' }); if (!res.ok) throw 0; }
  catch (e) {
    try { res = await fetch(req); } catch (e2) { return new Response('', { status: 504 }); }
  }
  if (res.ok || res.type === 'opaque') {
    const c = await caches.open(SEEN);
    await c.put(req.url, res.clone());
    if (++puts % 100 === 0) trim(c);
  }
  return res;
}
async function trim(c) {
  const keys = await c.keys();
  if (keys.length > SEEN_MAX) for (const k of keys.slice(0, keys.length - SEEN_MAX + 500)) await c.delete(k);
}
