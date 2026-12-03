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
