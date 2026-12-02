// Cihaz içi depolama. Ağa giden her şey (yedek, paylaşım) önce bu telefonda şifrelenir.
// IndexedDB kullanılıyor çünkü localStorage, iOS'ta kullanılmayan sitelerde silinebiliyor
// ve büyük veride yavaş. navigator.storage.persist() ile kalıcılık da isteniyor.
//
// Mağazalar:
//   periods  { start, end?, confirmed? }              anahtar: start
//   days     { date, mucus?: 0-3, bleeding?: 0-4, sym?: { belirti: 1-3 } }   anahtar: date
//   settings 'main' -> ayarlar, 'summary' -> service worker için tahmin özeti
import { SYMPTOM_KEYS } from './core.js';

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

  async exportAll() {
    const [periods, days, settings] = await Promise.all([this.periods(), this.days(), this.settings()]);
    // Bildirim kimlikleri cihaza özeldir, yedeğe girmez.
    // Bildirim kimlikleri ve yedek kodu cihaza özeldir, yedeğe girmez.
    const { notify, cloud, ...rest } = settings;
    return { app: 'evre', version: 2, exportedAt: new Date().toISOString(), periods, days, settings: rest };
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
    const incoming = data.settings && typeof data.settings === 'object' ? data.settings : {};
    const { notify: _n, cloud: _c, ...clean } = incoming;
    await this.saveSettings({ ...clean, notify: current.notify, cloud: current.cloud, onboarded: true });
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
