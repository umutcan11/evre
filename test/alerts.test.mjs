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
