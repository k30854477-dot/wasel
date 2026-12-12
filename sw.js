// WASEL service worker: the whole app (page, Firebase libraries, QR libraries, fonts) is cached so it starts with NO internet.
// Same-origin files: serve from cache instantly, refresh in the background. Libraries on CDNs: cache first.
// Firestore / Auth network calls are never touched here (Firestore keeps its own offline cache and upload queue).
const V = 'wasel-v3';
const SHELL = ['./', 'index.html', 'fb.js', 'firebase-config.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];
const FIREBASE = ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map(x => 'https://www.gstatic.com/firebasejs/10.12.2/' + x);
const CDN = ['https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/jsQR/1.4.0/jsQR.min.js'];
const CROSS = /^https:\/\/(www\.gstatic\.com\/firebasejs\/|cdnjs\.cloudflare\.com\/|fonts\.googleapis\.com\/|fonts\.gstatic\.com\/)/;

// Cache a JS module AND every module it imports (found by reading its import statements).
async function warm(cache, url, seen) {
  if (seen.has(url) || seen.size > 60) return;
  seen.add(url);
  let res;
  try { res = await fetch(url, { mode: 'cors' }); } catch (e) { return; }
  if (!res || !res.ok) return;
  await cache.put(url, res.clone());
  const text = await res.text(), re = /(?:from|import)\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(text))) {
    let u; try { u = new URL(m[1], url).href; } catch (e) { continue; }
    if (u.startsWith('https://www.gstatic.com/firebasejs/')) await warm(cache, u, seen);
  }
}

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(V).then(async c => {
    await c.addAll(SHELL).catch(() => {});
    const seen = new Set();
    await Promise.all([...FIREBASE.map(u => warm(c, u, seen)), ...CDN.map(u => fetch(u, { mode: 'cors' }).then(r => r.ok && c.put(u, r)).catch(() => {}))]);
  }).catch(() => {}));
});

self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin === self.location.origin) {                                  // the app itself
    e.respondWith(caches.open(V).then(async c => {
      const hit = await c.match(r);
      const net = fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }).catch(() => null);
      return hit || (await net) || (await c.match('index.html'));
    }));
  } else if (CROSS.test(r.url)) {                                           // libraries and fonts
    e.respondWith(caches.open(V).then(async c => {
      const hit = await c.match(r);
      if (hit) return hit;
      try { const res = await fetch(r); if (res.ok || res.type === 'opaque') c.put(r, res.clone()); return res; }
      catch (err) { return (await c.match(r.url)) || Response.error(); }
    }));
  }
});
