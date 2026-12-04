import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { sealAlert, newAlertKey, planAlerts, localAt } from '../alerts.js';
import { predict, toDayNum } from '../core.js';

// sw.js'i sahte bir service worker ortamında çalıştırıp içindeki openAlert'i al
function loadSw() {
  const ctx = {
    self: { addEventListener() {}, registration: {}, navigator: {} },
    caches: {}, indexedDB: {}, location: { origin: 'https://x' },
    crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, Uint8Array, JSON, String, Math, Date, Promise, Error,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), ctx);
  return ctx;
}

test('uygulamanın şifrelediği uyarıyı service worker açıyor, yanlış anahtar açamıyor', async () => {
  const sw = loadSw();
  const key = newAlertKey();
  const box = await sealAlert(key, { title: 'Evre', body: 'Reglin 2 gün içinde başlayabilir.', url: './' });
  const m = await sw.openAlert(key, box);
  assert.equal(m.body, 'Reglin 2 gün içinde başlayabilir.');
  await assert.rejects(sw.openAlert(newAlertKey(), box));
  // Dışarıdan gelen adrese yönlendirme yapılmaz
  const evil = await sealAlert(key, { body: 'x', url: 'https://kotu.example' });
  assert.equal((await sw.openAlert(key, evil)).url, './');
});

test('uyarı planı: 2 gün önce ve aralık geçince, saat 10:00', () => {
  const periods = ['2026-09-22', '2026-10-20', '2026-11-18'].map((start) => ({ start }));
  const today = toDayNum('2026-12-02');
  const r = predict(periods, today);
  const now = localAt(today, 12);
  const plan = planAlerts(r, { own: true, partner: true, picks: { tahmin: true }, name: 'Ada', now });
  assert.equal(plan.own.length, 2);
  assert.equal(plan.own[0].at, localAt(r.current.next - 2, 10));
  assert.equal(plan.own[1].at, localAt(r.current.nextTo + 1, 10));
  assert.match(plan.partner[0].msg.body, /^Ada için regl 2 gün içinde bekleniyor/);
  // Tahmin paylaşılmıyorsa partnere uyarı yok
  assert.equal(planAlerts(r, { own: false, partner: true, picks: { tahmin: false }, now }).partner.length, 0);
  // Geçmişte kalanlar planlanmaz
  const late = planAlerts(r, { own: true, now: localAt(r.current.next, 12) });
  assert.equal(late.own.length, 1);
});

// ---------- service worker push yolları ----------
function swWithPush() {
  const shown = [];
  const listeners = {};
  const ctx = {
    self: { addEventListener: (t, f) => { listeners[t] = f; }, registration: { showNotification: async (title, o) => { shown.push({ title, body: o.body }); } }, navigator: {} },
    caches: {}, location: { origin: 'https://x' },
    indexedDB: { open: () => { const r = {}; setTimeout(() => r.onerror && r.onerror()); return r; } },
    crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, Uint8Array, JSON, String, Math, Date, Promise, Error, Set, setTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), ctx);
  const fire = async (ev) => { let p; listeners.push({ ...ev, waitUntil: (x) => { p = x; } }); await p; };
  return { shown, fire };
}

test('bildirime dayalı push: güncelleme olduğu gibi kalır, hatırlatma telefondaki veriye göre değişebilir', async () => {
  const sw = swWithPush();
  await sw.fire({ notification: { title: 'Evre güncellendi', body: 'Daha güvenilir bildirimler', data: { kind: 'update' } } });
  assert.equal(sw.shown.length, 0); // telefonun hazırladığı gösterilir
  await sw.fire({ notification: { title: 'Evre', body: 'Bugünkü kaydını girmeyi unutma.', data: { kind: 'reminder', k: 1 } } });
  assert.equal(sw.shown.length, 0); // veritabanı yok, metin aynı: değiştirmeye gerek yok
});

test('eski yol: bildirime dayalı biçim service worker’a veri olarak gelirse yine gösterilir', async () => {
  const sw = swWithPush();
  const payload = { web_push: 8030, notification: { title: 'Evre güncellendi', body: 'Yeni sürüm', navigate: 'https://x/', data: { kind: 'update', text: 'Yeni sürüm' } }, mutable: true };
  await sw.fire({ data: { json: () => payload } });
  assert.deepEqual(sw.shown, [{ title: 'Evre güncellendi', body: 'Yeni sürüm' }]);
  // Bozuk veri bile sessiz geçmez
  await sw.fire({ data: { json: () => { throw new Error('bozuk'); } } });
  assert.equal(sw.shown.length, 2);
});

test('doğurgan pencere başlangıcı sadece onaylı genişletilmiş paylaşımda ve doğurgan bilgi paylaşılıyorsa', async () => {
  const { peakMsg, symMsg } = await import('../alerts.js');
  const periods = ['2026-09-22', '2026-10-20', '2026-11-18'].map((start) => ({ start }));
  const today = toDayNum('2026-11-20');
  const r = predict(periods, today);
  const now = localAt(today, 12);
  const base = { own: false, partner: true, picks: { tahmin: true, dogurgan: true }, name: 'Ada', now };
  assert.equal(planAlerts(r, base).partner.length, 2);
  const ext = planAlerts(r, { ...base, extras: true }).partner;
  assert.equal(ext.length, 3);
  const f = ext.find((x) => /doğurgan/.test(x.msg.body));
  assert.equal(f.at, localAt(r.current.fertileFrom, 10));
  assert.equal(planAlerts(r, { ...base, extras: true, picks: { tahmin: true, dogurgan: false } }).partner.length, 2);
  assert.match(peakMsg('Ada', toDayNum('2026-12-04'), false).body, /Ada için yumurtlama büyük ihtimalle 4 Aralık günü oldu \(akıntı doruğuna göre, ±2 gün\)/);
  assert.equal(symMsg('Ada', 'Kramp').body, 'Ada: bugün şiddetli kramp.');
  assert.equal(symMsg('', 'İştah artışı').body, 'Partnerin bugün şiddetli iştah artışı işaretledi.');
});

// ---------- 0.13.0: kayıt bildirimleri ve bildirim paneli ----------
test('kayıt bildirimi metni: ne girildiği, gün adı, temizleme ve dönüş', async () => {
  const { logMsg, logKey, periodMsg } = await import('../alerts.js');
  const t = toDayNum('2026-12-04');
  assert.equal(logMsg('Ada', t, t, { date: '2026-12-04', bleeding: 3, mucus: 3, sym: { kramp: 3, yorgunluk: 1 } }).body,
    'Ada bugünün kaydını girdi: kanama orta, akıntı yumurta akı gibi, kramp şiddetli, yorgunluk hafif.');
  assert.equal(logMsg('', t - 1, t, { date: '2026-12-03', sym: {} }).body, 'Partnerin dünün kaydını girdi: belirti yok.');
  assert.equal(logMsg('Ada', t - 5, t, null).body, 'Ada 29 Kasım gününün kaydını temizledi.');
  // Sıra farkı değişiklik sayılmaz, değer farkı sayılır
  assert.equal(logKey({ date: 'x', sym: { a: 1, b: 2 } }), logKey({ sym: { b: 2, a: 1 }, date: 'y' }));
  assert.notEqual(logKey({ mucus: 1 }), logKey({ mucus: 2 }));
  assert.equal(logKey(null), '');
  assert.equal(periodMsg('Ada', 'end', t - 4, t).body, 'Ada reglinin 4 Aralık günü bittiğini girdi.');
  assert.equal(periodMsg('Ada', 'delete', t - 30).body, 'Ada 4 Kasım tarihli regl kaydını sildi.');
});

// Bellekte çalışan küçük bir IndexedDB: service worker'ın panel kaydı için yeterli kadarı
function fakeIdb() {
  const dbs = {};
  const later = (f) => setTimeout(f, 0);
  return {
    dbs,
    open(name) {
      const req = {};
      later(() => {
        const fresh = !dbs[name];
        if (fresh) dbs[name] = { stores: {} };
        const raw = dbs[name];
        const db = {
          objectStoreNames: { contains: (s) => s in raw.stores },
          createObjectStore: (s) => { raw.stores[s] = { rows: [], seq: 0 }; },
          close() {},
          transaction(s) {
            const st = raw.stores[s];
            const tx = {};
            const done = () => later(() => tx.oncomplete && tx.oncomplete());
            tx.objectStore = () => ({
              add(v) { st.seq += 1; st.rows.push({ ...v, id: st.seq }); },
              count() { const r = {}; later(() => { r.result = st.rows.length; r.onsuccess && r.onsuccess(); done(); }); return r; },
              getAll() { const r = {}; later(() => { r.result = [...st.rows]; r.onsuccess && r.onsuccess(); }); return r; },
            });
            return tx;
          },
        };
        req.result = db;
        if (fresh && req.onupgradeneeded) req.onupgradeneeded();
        req.onsuccess && req.onsuccess();
      });
      return req;
    },
  };
}

test('gösterilen her bildirim panele kaydediliyor: telefonun hazırladığı da, service worker’ın yazdığı da', async () => {
  const shown = [];
  const listeners = {};
  const posted = [];
  const idb = fakeIdb();
  const ctx = {
    self: { addEventListener: (t, f) => { listeners[t] = f; }, registration: { showNotification: async (title, o) => { shown.push({ title, body: o.body }); } }, navigator: {},
      clients: { matchAll: async () => [{ postMessage: (m) => posted.push(m) }] } },
    caches: {}, location: { origin: 'https://x' }, indexedDB: idb,
    crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, Uint8Array, JSON, String, Math, Date, Promise, Error, Set, setTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), ctx);
  const fire = async (ev) => { let p; listeners.push({ ...ev, waitUntil: (x) => { p = x; } }); await p; };
  await fire({ notification: { title: 'Evre güncellendi', body: 'Yeni sürüm', data: { kind: 'update' } } });
  await fire({ data: { json: () => ({ kind: 'test' }) } });
  const rows = idb.dbs['evre-inbox'].stores.items.rows;
  assert.deepEqual(rows.map((r) => [r.title, r.body, r.kind]), [['Evre güncellendi', 'Yeni sürüm', 'update'], ['Evre', 'Bildirimler çalışıyor.', 'test']]);
  assert.equal(posted.length, 2);
  assert.equal(posted[0].type, 'inbox');
});
