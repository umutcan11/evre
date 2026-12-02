// Evre service worker
// 1) Uygulama dosyalarını önbelleğe alır, internetsiz de açılır.
// 2) Hatırlatma bildirimlerini gösterir. Sunucu sadece "hatırlatma zamanı" der.
//    Ne yazılacağına burada, telefondaki veriye bakarak karar verilir.
// Yeni sürüm yayınlarken VERSION'ı artır.

const VERSION = 'evre-v0.8.0';
const APP_FILES = [
  './', './index.html', './styles.css', './app.js', './core.js', './db.js', './notify.js', './config.js', './changelog.js', './cloud.js', './biz.js', './seal.js', './alerts.js', './widget-template.js',
  './manifest.webmanifest', './icons/evre-180.png', './icons/evre-192.png', './icons/evre-512.png',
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
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(FONT_CACHE).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      try {
        const res = await fetch(e.request);
        if (res.ok || res.type === 'opaque') c.put(e.request, res.clone());
        return res;
      } catch { return new Response('', { status: 504 }); }
    }));
    return;
  }
  if (url.origin !== location.origin) return;
  // Önce ağ: güncellemeler hemen gelsin. İnternet yoksa önbellekteki sürüm açılır.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error())),
  );
});

// ---------- bildirimler ----------

function idbGet(store, key) {
  return new Promise((resolve) => {
    const req = indexedDB.open('evre');
    req.onerror = () => resolve(undefined);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(store)) { db.close(); resolve(undefined); return; }
      const g = db.transaction(store, 'readonly').objectStore(store).get(key);
      g.onsuccess = () => { resolve(g.result); db.close(); };
      g.onerror = () => { resolve(undefined); db.close(); };
    };
  });
}

const DAY_MS = 86400000;
const todayNum = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS); };
const isoOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);

function statusLine(s, t) {
  if (!s || typeof s.start !== 'number') return '';
  const day = t - s.start + 1;
  if (t >= s.next) { const late = t - s.next; return late === 0 ? 'Regl bugün bekleniyor.' : `Regl ${late} gün gecikti.`; }
  const left = s.next - t;
  if (left <= 3) return left === 1 ? 'Regl yarın bekleniyor.' : `Regl ${left} gün içinde bekleniyor.`;
  if (t <= s.periodEnd) return `${day}. gün, regl dönemi.`;
  if (t >= s.fertileFrom && t <= s.fertileTo) return `${day}. gün, doğurgan pencere.`;
  return `${day}. gün.`;
}

// Şifreli uyarı kutusunu aç (alerts.js'teki sealAlert'in tersi)
function fromB64u(s) {
  const p = String(s).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(p + '='.repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
async function openAlert(keyB64, box) {
  const label = new TextEncoder().encode('evre-uyari:');
  const raw = fromB64u(keyB64);
  const buf = new Uint8Array(label.length + raw.length);
  buf.set(label); buf.set(raw, label.length);
  const k = await crypto.subtle.digest('SHA-256', buf);
  const key = await crypto.subtle.importKey('raw', k, 'AES-GCM', false, ['decrypt']);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(box.n) }, key, fromB64u(box.ct));
  const m = JSON.parse(new TextDecoder().decode(pt));
  return { title: String(m.title || 'Evre').slice(0, 60), body: String(m.body || '').slice(0, 200), url: typeof m.url === 'string' && m.url.startsWith('./') ? m.url : './' };
}

async function composeAlert(data) {
  const st = await idbGet('settings', 'main');
  const keyB64 = data.c === 'p' ? st && st.partner && st.partner.key : st && st.notify && st.notify.alertKey;
  try {
    if (!keyB64 || !data.box) throw new Error('anahtar yok');
    return { ...(await openAlert(keyB64, data.box)), tag: 'evre-uyari' };
  } catch {
    return { title: 'Evre', body: 'Evre’de yeni bir bilgi var.', url: './', tag: 'evre-uyari' };
  }
}

const REMINDERS = [
  'Bugünkü kaydını girmeyi unutma.',
  'Bugünkü kayıt hâlâ bekliyor. Bir dokunuş yeter.',
  'Günü kaçırma, kayıt 10 saniye sürer.',
  'Son hatırlatma: bugünkü kayıt eksik.',
];

async function compose(data) {
  const t = todayNum();
  const [s, logged] = await Promise.all([idbGet('settings', 'summary'), idbGet('days', isoOf(t))]);
  const detail = s && s.detail;
  let body;
  if (data.kind === 'update') return { title: 'Evre güncellendi', body: data.text ? String(data.text).slice(0, 120) : 'Yeni sürümde neler değiştiğini görmek için aç.' };
  if (data.kind === 'note') return { title: 'Evre', body: 'Yeni bir notun var.', url: './#/biz', tag: 'evre-not' };
  if (data.kind === 'alert') return composeAlert(data);
  if (data.kind === 'test') body = 'Bildirimler çalışıyor.';
  else if (logged) body = 'Bugünkü kaydın tamam.';
  else body = REMINDERS[Math.min(REMINDERS.length - 1, Math.max(0, (data.k || 1) - 1))];
  if (detail) { const st = statusLine(s, t); if (st) body = `${st} ${body}`; }

  // Rozet
  if (s && 'setAppBadge' in self.navigator) {
    try {
      if (s.badge === 'kapali' || typeof s.start !== 'number') await self.navigator.clearAppBadge();
      else await self.navigator.setAppBadge(s.badge === 'kalan' ? Math.max(0, s.next - t) : t - s.start + 1);
    } catch { /* yok say */ }
  }
  return { title: 'Evre', body };
}

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = {}; }
  // iOS sessiz bildirime izin vermez: her push'ta mutlaka bir bildirim gösterilir.
  e.waitUntil(
    compose(data)
      .catch(() => ({ title: 'Evre', body: REMINDERS[0] }))
      .then(({ title, body, url, tag }) => self.registration.showNotification(title, {
        body,
        tag: tag || 'evre-gunluk',
        icon: './icons/evre-192.png',
        badge: './icons/evre-192.png',
        data: { url: url || './' },
      })),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
      const url = (e.notification.data && e.notification.data.url) || './';
      const c = cs.find((x) => 'focus' in x);
      if (c) { if ('navigate' in c && url !== './') c.navigate(url).catch(() => {}); return c.focus(); }
      return self.clients.openWindow(url);
    }),
  );
});
