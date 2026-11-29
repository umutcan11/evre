import { test } from 'node:test';
import assert from 'node:assert/strict';
import { predict, analyzeCycles, toDayNum, fromDayNum, median, stdev } from '../core.js';

const P = (...dates) => dates.map((start) => ({ start }));
const D = toDayNum;
const iso = fromDayNum;

test('tarih dönüşümü gidip geliyor', () => {
  for (const d of ['2026-01-01', '2026-03-29', '2026-10-25', '2024-02-29']) {
    assert.equal(iso(D(d)), d);
  }
  assert.equal(D('2026-03-30') - D('2026-03-28'), 2); // yaz saati geçişi
});

test('medyan ve sapma', () => {
  assert.equal(median([29, 28, 30, 29, 29]), 29);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(stdev([5]), null);
});

test('tasarımdaki örnek veri', () => {
  const periods = P('2026-05-12', '2026-06-10', '2026-07-25', '2026-08-23', '2026-09-22', '2026-10-20', '2026-11-18');
  const r = predict(periods, D('2026-11-29'));

  const byStart = Object.fromEntries(r.cycles.map((c) => [c.start, c.status]));
  assert.equal(byStart['2026-06-10'], 'aykiri'); // 45 gün
  assert.equal(r.stats.usedCycles, 5);
  assert.equal(r.cycleLength, 29);
  assert.equal(r.cycleDay, 12);
  assert.equal(iso(r.current.next), '2026-12-17');
  assert.equal(iso(r.current.nextFrom), '2026-12-16');
  assert.equal(iso(r.current.nextTo), '2026-12-18');
  assert.equal(iso(r.current.ovulation), '2026-12-04'); // 17 Ara - 13
  assert.equal(iso(r.current.fertileFrom), '2026-11-29');
  assert.equal(r.inFertile, true);
  assert.equal(r.phase, 'folikuler');
  assert.equal(r.stats.confidence, 'orta'); // 5 döngü, 6 olunca yüksek
});

test('unutulan regl tahmini bozmuyor', () => {
  // 28 günde bir, ama 4. regl girilmemiş: 56 günlük sahte döngü
  const periods = P('2026-01-01', '2026-01-29', '2026-02-26', '2026-04-23', '2026-05-21', '2026-06-18');
  const { cycles } = analyzeCycles(periods);
  assert.equal(cycles.find((c) => c.start === '2026-02-26').status, 'olasi_eksik');
  const r = predict(periods, D('2026-06-20'));
  assert.equal(r.cycleLength, 28);
});

test('onaylanan uzun döngü tahmine giriyor', () => {
  const periods = P('2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26');
  periods.push({ start: '2026-05-10', confirmed: false });
  const before = analyzeCycles(periods).cycles.find((c) => c.start === '2026-03-26');
  assert.equal(before.used, false);
  periods[3].confirmed = true;
  const after = analyzeCycles(periods).cycles.find((c) => c.start === '2026-03-26');
  assert.equal(after.used, true);
});

test('çift giriş kısa döngü sayılıyor', () => {
  const { cycles } = analyzeCycles(P('2026-01-01', '2026-01-03', '2026-01-30'));
  assert.equal(cycles[0].status, 'cok_kisa');
  assert.equal(cycles[0].used, false);
});

test('tek kayıtla varsayılan kullanılıyor ve güven düşük', () => {
  const r = predict(P('2026-11-01'), D('2026-11-10'));
  assert.equal(r.cycleLength, 28);
  assert.equal(r.stats.confidence, 'dusuk');
  assert.equal(r.current.nextTo - r.current.nextFrom, 8);
});

test('kullanıcının söylediği tipik döngü kullanılıyor', () => {
  const r = predict(P('2026-11-01'), D('2026-11-10'), { cycleLength: 32 });
  assert.equal(iso(r.current.next), '2026-12-03');
});

test('gecikme ve eksik kayıt şüphesi', () => {
  const periods = P('2026-07-01', '2026-07-29', '2026-08-26', '2026-09-23');
  const late = predict(periods, D('2026-10-25'));
  assert.equal(late.phase, 'gecikmis');
  assert.equal(late.lateDays, 4);
  assert.equal(late.withinRange, false);
  const lost = predict(periods, D('2026-11-15'));
  assert.equal(lost.missingSuspected, true);
});

test('regl süresi bitiş kayıtlarından öğreniliyor', () => {
  const periods = [
    { start: '2026-09-01', end: '2026-09-04' },
    { start: '2026-09-29', end: '2026-10-02' },
    { start: '2026-10-27' },
  ];
  const r = predict(periods, D('2026-10-29'));
  assert.equal(r.periodLength, 4);
  assert.equal(r.phase, 'regl');
});

test('boş veri', () => {
  assert.equal(predict([], D('2026-11-29')).state, 'bos');
});
