// Cihaz içi depolama. Ağa giden her şey (yedek, paylaşım) önce bu telefonda şifrelenir.
// IndexedDB kullanılıyor çünkü localStorage, iOS'ta kullanılmayan sitelerde silinebiliyor
// ve büyük veride yavaş. navigator.storage.persist() ile kalıcılık da isteniyor.
//
// Mağazalar:
//   periods  { start, end?, confirmed? }              anahtar: start
//   days     { date, mucus?: 0-3, bleeding?: 0-4, sym?: { belirti: 1-3 } }   anahtar: date
//   settings 'main' -> ayarlar, 'summary' -> service worker için tahmin özeti
import { SYMPTOM_KEYS } from './core.js';

// Yedekteki ayarlar.
// Bildirim kimlikleri ve yedek kodu cihaza özeldir, hiçbir yedeğe girmez.
// Paylaşım, widget ve partner kanallarının anahtarları indirilen dosyaya girmez. Dosya şifresizdir ve
// başkasına gönderilebilir. Anahtarı alan kişi paylaşılan özeti okuyabilir, senin adına yazabilir.
// Bulut yedeği yedek koduyla şifrelendiği için anahtarları taşır: yeni telefona geçince paylaşım sürer.
export const DEVICE_KEYS = ['notify', 'cloud'];
export const SECRET_KEYS = ['share', 'widget', 'partner'];
export function backupSettings(settings, { secrets = true } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(settings || {})) {
    if (DEVICE_KEYS.includes(k) || (!secrets && SECRET_KEYS.includes(k))) continue;
    out[k] = v;
  }
  return out;
}
// Geri yüklerken cihaza özel alanlar korunur. Dosyada anahtar yoksa bu cihazdaki paylaşım silinmez.
export function restoredSettings(current, incoming) {
  const clean = backupSettings(incoming && typeof incoming === 'object' ? incoming : {});
  const out = { ...clean, onboarded: true };
  for (const k of DEVICE_KEYS) out[k] = current ? current[k] : undefined;
  for (const k of SECRET_KEYS) if (!(k in clean) && current && k in current) out[k] = current[k];
  return out;
}

const DB_NAME = 'evre';
const DB_VERSION = 2;

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('periods')) db.createObjectStore('periods', { keyPath: 'start' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
      if (!db.objectStoreNames.contains('days')) db.createObjectStore('days', { keyPath: 'date' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // Yeni bir sürüm veritabanını yükseltmek isterse bu bağlantı kapanır, yoksa yükseltme bekler.
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    // Eski sürüm başka bir pencerede açıksa yükseltme bekler. Kullanıcıya söyle.
    req.onblocked = () => document.dispatchEvent(new CustomEvent('evre-db-blocked'));
  });
  return dbPromise;
}

function tx(stores, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        let result;
        Promise.resolve(fn(t)).then((r) => (result = r));
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const ISO = /^\d{4}-\d{2}-\d{2}$/;
// Belirti nesnesi: bilinen anahtarlar, 1..3 şiddet. Boş nesne "belirti yok" demek ve saklanır.
function cleanSym(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = {};
  for (const k of SYMPTOM_KEYS) if (Number.isInteger(v[k]) && v[k] >= 1 && v[k] <= 3) out[k] = v[k];
  return out;
}
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);

export const db = {
  periods: () => tx('periods', 'readonly', (t) => wrap(t.objectStore('periods').getAll())),
  savePeriod: (p) => tx('periods', 'readwrite', (t) => wrap(t.objectStore('periods').put(p))),
  deletePeriod: (start) => tx('periods', 'readwrite', (t) => wrap(t.objectStore('periods').delete(start))),

  days: () => tx('days', 'readonly', (t) => wrap(t.objectStore('days').getAll())),
  // Boş alan bırakılan kayıt silinir, böylece "kayıt var" bilgisi yanıltmaz.
  saveDay: (d) => tx('days', 'readwrite', (t) => {
    const s = t.objectStore('days');
    const clean = { date: d.date };
    if (int(d.mucus, 0, 3) !== undefined) clean.mucus = d.mucus;
    if (int(d.bleeding, 0, 4) !== undefined) clean.bleeding = d.bleeding;
    const sym = cleanSym(d.sym);
    if (sym) clean.sym = sym;
    return wrap(Object.keys(clean).length > 1 ? s.put(clean) : s.delete(d.date));
  }),

  settings: () => tx('settings', 'readonly', (t) => wrap(t.objectStore('settings').get('main'))).then((v) => v || {}),
  saveSettings: (v) => tx('settings', 'readwrite', (t) => wrap(t.objectStore('settings').put(v, 'main'))),
  saveSummary: (v) => tx('settings', 'readwrite', (t) => wrap(t.objectStore('settings').put(v, 'summary'))),

  // secrets: false indirilen dosya için. Paylaşım anahtarları dışarıda kalır.
  async exportAll(opts = {}) {
    const [periods, days, settings] = await Promise.all([this.periods(), this.days(), this.settings()]);
    return { app: 'evre', version: 2, exportedAt: new Date().toISOString(), periods, days, settings: backupSettings(settings, opts) };
  },

  async importAll(data) {
    if (!data || data.app !== 'evre' || !Array.isArray(data.periods)) throw new Error('Bu dosya bir Evre yedeği değil.');
    const periods = data.periods
      .filter((p) => p && ISO.test(p.start))
      .map((p) => {
        const clean = { start: p.start };
        if (typeof p.end === 'string' && ISO.test(p.end) && p.end >= p.start) clean.end = p.end;
        if (p.confirmed === true) clean.confirmed = true;
        return clean;
      });
    const days = (Array.isArray(data.days) ? data.days : [])
      .filter((d) => d && ISO.test(d.date))
      .map((d) => {
        const clean = { date: d.date };
        if (int(d.mucus, 0, 3) !== undefined) clean.mucus = d.mucus;
        if (int(d.bleeding, 0, 4) !== undefined) clean.bleeding = d.bleeding;
        const sym = cleanSym(d.sym);
        if (sym) clean.sym = sym;
        return clean;
      })
      .filter((d) => Object.keys(d).length > 1);
    await tx(['periods', 'days'], 'readwrite', (t) => {
      const ps = t.objectStore('periods');
      const ds = t.objectStore('days');
      ps.clear(); ds.clear();
      periods.forEach((p) => ps.put(p));
      days.forEach((d) => ds.put(d));
    });
    const current = await this.settings();
    await this.saveSettings(restoredSettings(current, data.settings));
    return periods.length;
  },

  async wipe() {
    await tx(['periods', 'days', 'settings'], 'readwrite', (t) => {
      t.objectStore('periods').clear();
      t.objectStore('days').clear();
      t.objectStore('settings').clear();
    });
  },

  async askPersistence() {
    if (navigator.storage && navigator.storage.persist) {
      try { return await navigator.storage.persist(); } catch { return false; }
    }
    return false;
  },
};

// ---------- gelen bildirimler (0.13.0) ----------
// Service worker gösterdiği her bildirimi buraya yazar (sw.js recordInbox). Uygulama sadece okur ve temizler.
// Ayrı veritabanı: ana veritabanının sürüm yükseltmesine bağlı değil, yedeğe girmez.
const INBOX_DB = 'evre-inbox';
function openInbox() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(INBOX_DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('items')) req.result.createObjectStore('items', { keyPath: 'id', autoIncrement: true }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export const inbox = {
  async list() {
    try {
      const d = await openInbox();
      return await new Promise((resolve) => {
        const g = d.transaction('items', 'readonly').objectStore('items').getAll();
        g.onsuccess = () => { d.close(); resolve((g.result || []).sort((a, b) => b.at - a.at)); };
        g.onerror = () => { d.close(); resolve([]); };
      });
    } catch { return []; }
  },
  async clear() {
    const d = await openInbox();
    await new Promise((resolve) => { const t = d.transaction('items', 'readwrite'); t.objectStore('items').clear(); t.oncomplete = resolve; t.onerror = resolve; });
    d.close();
  },
};
