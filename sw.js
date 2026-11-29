// Uygulama dosyalarını önbelleğe alır, böylece Evre internetsiz de açılır.
// Kullanıcı verisi burada değil, IndexedDB'de durur. Service worker veriye dokunmaz.
// Yeni sürüm yayınlarken VERSION'ı artır.

const VERSION = 'evre-v0.1.0';
const APP_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './core.js',
  './db.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];
const FONT_CACHE = 'evre-fonts';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== FONT_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // Yazı tipleri: önce önbellek, yoksa ağdan alıp sakla.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(
      caches.open(FONT_CACHE).then(async (c) => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        try {
          const res = await fetch(e.request);
          if (res.ok || res.type === 'opaque') c.put(e.request, res.clone());
          return res;
        } catch {
          return new Response('', { status: 504 });
        }
      }),
    );
    return;
  }

  if (url.origin !== location.origin) return;

  // Uygulama dosyaları: önce önbellek. Sayfa gezinmelerinde index.html döner.
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).catch(() => (e.request.mode === 'navigate' ? caches.match('./index.html') : undefined))),
  );
});
