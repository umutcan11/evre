// Cihaz içi depolama. Hiçbir veri ağa gönderilmez.
// IndexedDB kullanılıyor çünkü localStorage, iOS'ta kullanılmayan sitelerde silinebiliyor
// ve büyük veride yavaş. navigator.storage.persist() ile kalıcılık da isteniyor.

const DB_NAME = 'evre';
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Anahtar başlangıç tarihi: aynı güne iki regl girilemez.
      if (!db.objectStoreNames.contains('periods')) db.createObjectStore('periods', { keyPath: 'start' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let result;
        Promise.resolve(fn(s)).then((r) => (result = r));
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export const db = {
  async periods() {
    return tx('periods', 'readonly', (s) => wrap(s.getAll()));
  },
  async savePeriod(p) {
    return tx('periods', 'readwrite', (s) => wrap(s.put(p)));
  },
  async deletePeriod(start) {
    return tx('periods', 'readwrite', (s) => wrap(s.delete(start)));
  },
  async settings() {
    return tx('settings', 'readonly', (s) => wrap(s.get('main'))).then((v) => v || {});
  },
  async saveSettings(v) {
    return tx('settings', 'readwrite', (s) => wrap(s.put(v, 'main')));
  },
  async exportAll() {
    const [periods, settings] = await Promise.all([this.periods(), this.settings()]);
    return { app: 'evre', version: 1, exportedAt: new Date().toISOString(), periods, settings };
  },
  async importAll(data) {
    if (!data || data.app !== 'evre' || !Array.isArray(data.periods)) throw new Error('Bu dosya bir Evre yedeği değil.');
    const ISO = /^\d{4}-\d{2}-\d{2}$/;
    const valid = data.periods
      .filter((p) => p && ISO.test(p.start))
      .map((p) => {
        const clean = { start: p.start };
        if (typeof p.end === 'string' && ISO.test(p.end) && p.end >= p.start) clean.end = p.end;
        if (p.confirmed === true) clean.confirmed = true;
        return clean;
      });
    await tx('periods', 'readwrite', (s) => { s.clear(); valid.forEach((p) => s.put(p)); });
    await this.saveSettings(data.settings || {});
    return valid.length;
  },
  async wipe() {
    await tx('periods', 'readwrite', (s) => wrap(s.clear()));
    await tx('settings', 'readwrite', (s) => wrap(s.clear()));
  },
  async askPersistence() {
    if (navigator.storage && navigator.storage.persist) {
      try { return await navigator.storage.persist(); } catch { return false; }
    }
    return false;
  },
};
