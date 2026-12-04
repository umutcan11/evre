// Evre service worker
// 1) Uygulama dosyalarını önbelleğe alır, internetsiz de açılır.
// 2) Hatırlatma bildirimlerini gösterir. Sunucu sadece "hatırlatma zamanı" der.
//    Ne yazılacağına burada, telefondaki veriye bakarak karar verilir.
// Yeni sürüm yayınlarken VERSION'ı artır.

const VERSION = 'evre-v0.13.0';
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
  if (typeof s.fertileHighFrom === 'number' && t >= s.fertileHighFrom && t <= s.fertileHighTo) return `${day}. gün, doğurgan günler.`;
  if (t >= s.fertileFrom && t <= s.fertileTo) return s.fertileHighFrom === undefined ? `${day}. gün, doğurgan pencere.` : `${day}. gün, doğurgan olabilir.`;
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
  // o: bu telefonun kendi uyarı anahtarı, p: partner olarak bağlandığın kanal, ch: hangi taraftaysan paylaşım kanalı
  const chKey = st && ((st.share && st.share.on && st.share.key) || (st.partner && st.partner.key));
  const keyB64 = data.c === 'p' ? st && st.partner && st.partner.key : data.c === 'ch' ? chKey : st && st.notify && st.notify.alertKey;
  try {
    if (!keyB64 || !data.box) throw new Error('anahtar yok');
    return openAlert(keyB64, data.box);
  } catch {
    return { title: 'Evre', body: 'Evre’de yeni bir bilgi var.', url: './' };
  }
}

const REMINDERS = [
  'Bugünkü kaydını girmeyi unutma.',
  'Bugünkü kayıt hâlâ bekliyor. Bir dokunuş yeter.',
  'Günü kaçırma, kayıt 10 saniye sürer.',
  'Son hatırlatma: bugünkü kayıt eksik.',
];

async function updateBadge(s, t) {
  if (!s || !('setAppBadge' in self.navigator)) return;
  try {
    if (s.badge === 'kapali' || typeof s.start !== 'number') await self.navigator.clearAppBadge();
    else await self.navigator.setAppBadge(s.badge === 'kalan' ? Math.max(0, s.next - t) : t - s.start + 1);
  } catch { /* yok say */ }
}

// Telefondaki veriye bakmadan yazılabilenler önce: hızlı ve veritabanına bağlı değil
async function compose(data) {
  if (data.kind === 'update') return { title: 'Evre güncellendi', body: data.text ? String(data.text).slice(0, 120) : 'Yeni sürümde neler değiştiğini görmek için aç.' };
  if (data.kind === 'note') {
    if (!data.box) return { title: 'Evre', body: 'Yeni bir notun var.', url: './#/biz' };
    const m = await composeAlert(data);
    return m.body === 'Evre’de yeni bir bilgi var.' ? { title: 'Evre', body: 'Yeni bir notun var.', url: './#/biz' } : { ...m, url: './#/biz' };
  }
  if (data.kind === 'closed') return { title: 'Evre', body: 'Partnerin paylaşımı kapattı.' };
  if (data.kind === 'alert') return composeAlert(data);
  if (data.kind === 'test') return { title: 'Evre', body: 'Bildirimler çalışıyor.' };
  const t = todayNum();
  const [s, logged] = await Promise.all([idbGet('settings', 'summary'), idbGet('days', isoOf(t))]);
  let body = logged ? 'Bugünkü kaydın tamam.' : REMINDERS[Math.min(REMINDERS.length - 1, Math.max(0, (data.k || 1) - 1))];
  if (s && s.detail) { const st = statusLine(s, t); if (st) body = `${st} ${body}`; }
  updateBadge(s, t);
  return { title: 'Evre', body };
}

// Gösterilen her bildirim "Bildirimler" paneli için kaydedilir (db.js inbox). En fazla 300, eskiler silinir.
function recordInbox(m, d) {
  return new Promise((resolve) => {
    const req = indexedDB.open('evre-inbox', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('items')) req.result.createObjectStore('items', { keyPath: 'id', autoIncrement: true }); };
    req.onerror = () => resolve();
    req.onsuccess = () => {
      const db = req.result;
      const t = db.transaction('items', 'readwrite');
      const st = t.objectStore('items');
      st.add({ at: Date.now(), title: String(m.title || 'Evre').slice(0, 60), body: String(m.body || '').slice(0, 200), url: m.url || './', kind: (d && d.kind) || 'reminder', c: (d && d.c) || '' });
      const cnt = st.count();
      cnt.onsuccess = () => {
        let extra = cnt.result - 300;
        if (extra <= 0) return;
        st.openCursor().onsuccess = (ev) => { const c = ev.target.result; if (c && extra-- > 0) { c.delete(); c.continue(); } };
      };
      t.oncomplete = () => { db.close(); resolve(); };
      t.onerror = () => { db.close(); resolve(); };
    };
  }).then(() => self.clients.matchAll({ type: 'window' })).then((cs) => cs.forEach((c) => c.postMessage({ type: 'inbox' }))).catch(() => {});
}
// Bildirimi zenginleştirmek gerekiyor mu? Sadece telefondaki veriyle değişecek olanlar.
const ENRICH = new Set(['reminder', 'alert', 'note', undefined]);

const show = ({ title, body, url }) => self.registration.showNotification(title, {
  body,
  icon: './icons/evre-192.png',
  badge: './icons/evre-192.png',
  data: { url: url || './' },
});

self.addEventListener('push', (e) => {
  // 1) iOS 18.4+ bildirime dayalı push: telefon bildirimi zaten hazırladı (e.notification).
  //    Bu yolda sessiz push cezası yok. Gerekirse daha iyi metinle değiştiririz, gerekmezse hazır olan görünür.
  if (e.notification) {
    const d = (e.notification.data && typeof e.notification.data === 'object') ? e.notification.data : {};
    e.waitUntil((async () => {
      const t = todayNum();
      updateBadge(await idbGet('settings', 'summary'), t);
      const ready = { title: e.notification.title, body: e.notification.body, url: d.url };
      if (!ENRICH.has(d.kind)) { await recordInbox(ready, d); return; }
      let m = null;
      try { m = await compose(d); } catch { m = null; }
      if (m && m.body && m.body !== e.notification.body) { await show(m); await recordInbox(m, d); } else await recordInbox(ready, d);
    })().catch(() => {}));
    return;
  }
  // 2) Eski yol: metni service worker yazar. iOS sessiz bildirime izin vermez, her push'ta mutlaka bir bildirim gösterilir.
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = {}; }
  let fallback = { title: 'Evre', body: REMINDERS[0] };
  if (data && data.web_push === 8030 && data.notification) {
    // Bildirime dayalı biçim, bu tarayıcı onu kendisi göstermedi
    fallback = { title: data.notification.title || 'Evre', body: data.notification.body || REMINDERS[0] };
    data = data.notification.data || {};
  }
  e.waitUntil(
    compose(data)
      .catch(() => fallback)
      .then((m) => { const f = m && m.body ? m : fallback; return show(f).then(() => recordInbox(f, data)); }),
  );
});

// Uygulama, telefondaki service worker sürümünü sorar. Sunucu yeni bildirim biçimini sadece bunu anlayan sürüme gönderir.
self.addEventListener('message', (e) => {
  if (e.data && e.data.q === 'ver' && e.ports && e.ports[0]) e.ports[0].postMessage(VERSION);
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
