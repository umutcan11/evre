import { test } from 'node:test';
import assert from 'node:assert/strict';
import { predict, analyzeCycles, toDayNum, fromDayNum, median, stdev, fertileProb, FERTILE_P } from '../core.js';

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
  // %80 öngörü aralığı: sapma 0,7 gün ama 5 döngü az, model ±2 veriyor
  assert.equal(iso(r.current.nextFrom), '2026-12-15');
  assert.equal(iso(r.current.nextTo), '2026-12-19');
  assert.equal(r.stats.rangeSource, 'model');
  assert.equal(iso(r.current.ovulation), '2026-12-04'); // 17 Ara - 13
  // Yumurtlama sapması √(1,62² + 2²) = 2,58 gün, %80 aralık ±3
  assert.equal(r.current.ovulationHalf, 3);
  // Doğurgan olma ihtimali %50 ve üstü: 29 Kas - 4 Ara. %5 ve üstü: 25 Kas - 8 Ara.
  assert.equal(iso(r.current.fertileHighFrom), '2026-11-29');
  assert.equal(iso(r.current.fertileHighTo), '2026-12-04');
  assert.equal(iso(r.current.fertileFrom), '2026-11-25');
  assert.equal(iso(r.current.fertileTo), '2026-12-08');
  assert.equal(r.inFertile, true);
  assert.equal(r.fertile.level, 'yuksek');
  assert.equal(r.fertile.p, 0.56);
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

test('tek kayıtla nüfus ortalaması kullanılıyor ve aralık geniş', () => {
  const r = predict(P('2026-11-01'), D('2026-11-10'));
  assert.equal(r.cycleLength, 29); // Bull 2019: 29,3
  assert.equal(r.stats.confidence, 'dusuk');
  assert.equal(r.current.nextTo - r.current.nextFrom, 14); // ±7: kişiler arası fark büyük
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

// ---------- akıntı ----------
import { findPeak, dayMap } from '../core.js';

const logs = (startIso, scores) => scores.map((m, i) => (m === null ? null : { date: iso(D(startIso) + i), mucus: m })).filter(Boolean);

test('doruk gün: yumurta akı sonrası 3 düşük gün doğrular', () => {
  // 1 Kasım'dan itibaren: 0,0,1,2,3,3,1,0,0
  const m = dayMap(logs('2026-11-01', [0, 0, 1, 2, 3, 3, 1, 0, 0]));
  const p = findPeak(m, D('2026-11-01'), D('2026-11-09'));
  assert.equal(iso(p.day), '2026-11-06');
  assert.equal(p.confirmed, true);
  const early = findPeak(m, D('2026-11-01'), D('2026-11-07'));
  assert.equal(early.confirmed, false);
});

test('doruk gün: unutulan bir gün doğrulamayı engellemiyor', () => {
  const m = dayMap(logs('2026-11-01', [3, null, 1, 0, 0]));
  assert.equal(findPeak(m, D('2026-11-01'), D('2026-11-05')).confirmed, true);
});

test('doğrulanan doruk gün sonraki regli belirliyor', () => {
  const periods = P('2026-09-01', '2026-09-29', '2026-10-27', '2026-11-24');
  // Bu döngü 24 Kasım başladı. Doruk 10 Aralık (17. gün), sonra 3 kuru gün.
  const days = logs('2026-12-06', [2, 2, 3, 3, 3, 1, 0, 0]);
  const r = predict(periods, D('2026-12-13'), {}, days);
  assert.equal(r.stats.ovulationSource, 'akinti');
  assert.equal(r.peak.confirmed, true);
  assert.equal(iso(r.current.ovulation), '2026-12-10');
  // Takvimin beklediği yumurtlama 9 Ara, doruk 10 Ara: uyumlu, ikisi birleşir. En olası 22 Ara.
  // Aralık sağa 1 gün uzun: olağan dışı döngü payı (%20) sağ kuyruğu kalınlaştırıyor.
  assert.equal(iso(r.current.next), '2026-12-22');
  assert.equal(iso(r.current.nextFrom), '2026-12-20');
  assert.equal(iso(r.current.nextTo), '2026-12-25');
  assert.equal(r.current.ovulationHalf, 2); // doruk yumurtlamaya ±2 gün içinde %84
  assert.equal(iso(r.current.fertileFrom), '2026-12-03'); // doruk - 7, ilk ıslak gün 6 Ara'dan önce
  assert.equal(iso(r.current.fertileTo), '2026-12-13'); // Billings: doruk + 3
  assert.equal(iso(r.current.fertileHighFrom), '2026-12-05');
  assert.equal(iso(r.current.fertileHighTo), '2026-12-10');
  assert.equal(r.fertile.level, 'olasi'); // 13 Ara doruk + 3, son doğurgan gün
  assert.equal(r.phase, 'luteal');
  const r2 = predict(periods, D('2026-12-14'), {}, days);
  assert.equal(r2.inFertile, false);
});

test('ölçülen luteal süre 2 döngüden sonra kişisel değer oluyor', () => {
  const periods = P('2026-08-01', '2026-08-30', '2026-09-28', '2026-10-27');
  // Her döngüde doruk, sonraki reglden 11 gün önce
  const days = [
    ...logs('2026-08-17', [3, 3, 3, 0, 0, 0]), // doruk 19 Ağu, sonraki regl 30 Ağu → 11
    ...logs('2026-09-15', [3, 3, 3, 0, 0, 0]), // doruk 17 Eyl, sonraki regl 28 Eyl → 11
  ];
  const r = predict(periods, D('2026-10-28'), {}, days);
  assert.equal(r.luteal.learned, true);
  assert.equal(r.luteal.days, 11);
  // Takvim tahmini: yumurtlama = sonraki regl - 11
  assert.equal(r.current.next - r.current.ovulation, 11);
});

test('doğrulanmamış ıslak akıntı doğurgan sinyal veriyor', () => {
  const periods = P('2026-10-01', '2026-10-29', '2026-11-26');
  const r = predict(periods, D('2026-11-28'), {}, logs('2026-11-28', [3]));
  assert.equal(r.fertileSign, true);
  assert.equal(r.inFertile, true);
  assert.equal(r.stats.ovulationSource, 'takvim');
});

// ---------- belirtiler ----------
import { symptomPatterns, symptomMap } from '../core.js';

// Üç döngü, her gün kayıt. Baş ağrısı reglden önceki 3 günde, kramp reglin ilk 2 gününde.
function symData({ headache = true, cramps = true, skipDays = [] } = {}) {
  const starts = ['2026-08-25', '2026-09-22', '2026-10-20', '2026-11-18'];
  const days = [];
  for (let n = D(starts[0]); n < D(starts[3]); n++) {
    if (skipDays.includes(n)) continue;
    const next = starts.map(D).find((s) => s > n);
    const start = starts.map(D).filter((s) => s <= n).pop();
    const sym = {};
    if (headache && next - n <= 3) sym.bas = 2;
    if (cramps && n - start <= 1) sym.kramp = 3;
    days.push({ date: iso(n), sym });
  }
  return { periods: P(...starts), days };
}

test('belirti: reglden önceki baş ağrısı ve regl krampı örüntü olarak bulunuyor', () => {
  const { periods, days } = symData();
  const r = symptomPatterns(periods, days);
  const once = r.find((x) => x.key === 'bas' && x.when === 'once');
  assert.ok(once, 'baş ağrısı örüntüsü bulunmalı');
  assert.equal(once.cycles, 3);
  assert.equal(once.hits, 3);
  assert.equal(once.onset, 3);
  assert.ok(r.find((x) => x.key === 'kramp' && x.when === 'regl'));
  // Kramp reglden önce değil
  assert.equal(r.find((x) => x.key === 'kramp' && x.when === 'once'), undefined);
});

test('belirti: her gün aynı olan belirti örüntü sayılmıyor, gözlemsiz günler 0 sayılmıyor', () => {
  const { periods } = symData();
  const flat = [];
  for (let n = D('2026-08-25'); n < D('2026-11-18'); n++) flat.push({ date: iso(n), sym: { yorgunluk: 2 } });
  assert.deepEqual(symptomPatterns(periods, flat), []);
  // Sadece reglden önceki günler kayıtlı: karşılaştıracak folikül günü yok, örüntü yok
  const onlyPre = symData().days.filter((d) => Object.keys(d.sym).length);
  assert.deepEqual(symptomPatterns(periods, onlyPre).filter((x) => x.when === 'once'), []);
});

test('belirti: tek döngü yetmiyor', () => {
  const { days } = symData();
  assert.deepEqual(symptomPatterns(P('2026-08-25', '2026-09-22'), days).filter((x) => x.key === 'bas'), []);
});

test('belirti haritası: reglden önceki günler ve ilk günler hizalanıyor', () => {
  const { periods, days } = symData();
  const m = symptomMap(periods, days);
  const bas = m.rows.find((x) => x.key === 'bas');
  const kramp = m.rows.find((x) => x.key === 'kramp');
  const col = (c) => m.cols.indexOf(c);
  assert.equal(bas.cells[col(-1)], 2);
  assert.equal(bas.cells[col(-4)], 0);
  assert.equal(kramp.cells[col(1)], 3);
  assert.equal(kramp.cells[col(3)], 0);
  assert.equal(m.rows.find((x) => x.key === 'sivilce'), undefined);
});

// ---------- uzunluk modeli ve geriye dönük sınama ----------
import { lengthModel, backtest } from '../core.js';

test('büzülme: az veride nüfus ortalamasına çekiyor, çok veride kişinin kendi değeri', () => {
  const one = lengthModel([35]);
  assert.ok(one.mean > 32 && one.mean < 34, `tek döngü 35 → ${one.mean}`);
  const six = lengthModel([35, 35, 35, 35, 35, 35]);
  assert.equal(Math.round(six.mean), 35);
  assert.ok(six.weight > 0.95);
  // Kullanıcının kendi beyanı daha güçlü bir başlangıç noktası
  assert.equal(Math.round(lengthModel([], 32).mean), 32);
  assert.ok(lengthModel([], 32).predSd < lengthModel([]).predSd);
});

test('geriye dönük sınama: düzenli döngüde gerçek hatalar ve aralık', () => {
  // 28, 29, 28, 30, 28, 29, 28, 29, 28 günlük döngüler
  const lens = [28, 29, 28, 30, 28, 29, 28, 29, 28];
  const starts = [D('2026-01-01')];
  for (const l of lens) starts.push(starts[starts.length - 1] + l);
  const periods = starts.map((n) => ({ start: iso(n) }));
  const bt = backtest(periods);
  assert.equal(bt.length, lens.length);
  assert.equal(bt[0].cyclesBefore, 0);
  // İlk tahmin nüfus ortalamasıyla (29), gerçek 28: 1 gün erken geldi
  assert.equal(bt[0].error, -1);
  const r = predict(periods, starts[starts.length - 1] + 3);
  assert.equal(r.stats.rangeSource, 'gecmis');
  // Olgun tahminlerin (3+ döngüyle) hataları 2, -1, 1, -1, 0, -1. %80'lik dilim 1 gün: ±1.
  // (Eski kural en büyük hatayı, 2'yi alıyordu.)
  assert.equal(r.current.nextTo - r.current.nextFrom, 2);
  assert.equal(r.stats.backtest.hits, 8);
  assert.ok(r.stats.backtest.mae < 1.5);
});

// ---------- olası doruk ----------
test('olası doruk: hiç yumurta akı yoksa son kremsi gün, sonra 3 kuru gün', () => {
  const periods = P('2026-09-01', '2026-09-29', '2026-10-27', '2026-11-24');
  // 24 Kasım başlangıç. 6-9 Aralık kremsi (13-16. gün), sonra kuru.
  const days = logs('2026-12-04', [1, 1, 2, 2, 2, 2, 0, 0, 0]);
  const r = predict(periods, D('2026-12-13'), {}, days);
  assert.equal(r.peak.probable, true);
  assert.equal(r.peak.confirmed, true);
  assert.equal(r.stats.ovulationSource, 'akinti-olasi');
  assert.equal(iso(r.current.ovulation), '2026-12-09');
  assert.equal(r.current.ovulationHalf, 3); // kesin dorukta ±2, olası dorukta 1 gün daha geniş
  assert.equal(iso(r.current.next), '2026-12-22'); // 9 Ara + 13 ve takvim aynı günü veriyor
  // Kremsi doruk daha belirsiz: aralık 19-25 Ara
  assert.equal(iso(r.current.nextFrom), '2026-12-19');
  assert.equal(iso(r.current.nextTo), '2026-12-25');
  assert.equal(iso(r.current.fertileTo), '2026-12-13'); // olası dorukta Billings sınırı 1 gün geç
});

test('olası doruk: regl sonrası erken kremsi günler sayılmıyor, yumurta akı her zaman önce', () => {
  const m = dayMap(logs('2026-11-01', [0, 0, 0, 0, 0, 2, 0, 0, 0, 0]));
  assert.equal(findPeak(m, D('2026-11-01'), D('2026-11-10')), null); // 6. gün kremsi, 9. günden önce
  const m2 = dayMap(logs('2026-11-01', [0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 2, 0, 0, 0]));
  const p = findPeak(m2, D('2026-11-01'), D('2026-11-15'));
  assert.equal(iso(p.day), '2026-11-11');
  assert.equal(p.probable, false);
});

test('olası doruklar kişisel luteal süreye katılmıyor', () => {
  const periods = P('2026-08-01', '2026-08-30', '2026-09-28', '2026-10-27');
  const days = [
    ...logs('2026-08-17', [2, 2, 2, 0, 0, 0]),
    ...logs('2026-09-15', [2, 2, 2, 0, 0, 0]),
  ];
  const r = predict(periods, D('2026-10-28'), {}, days);
  assert.equal(r.luteal.learned, false);
  assert.ok(r.cycles.filter((c) => c.peakProbable).length === 2);
});

test('aralık uzun vadede daralıyor: tek kötü döngü aralığı aylarca şişirmiyor', () => {
  // 20 döngü: hepsi 28-29, arada bir tane 33
  const lens = [28, 29, 28, 29, 28, 29, 28, 29, 28, 29, 28, 29, 28, 29, 28, 33, 29, 28, 29, 28];
  const starts = [D('2025-01-01')];
  for (const l of lens) starts.push(starts[starts.length - 1] + l);
  const r = predict(starts.map((n) => ({ start: iso(n) })), starts[starts.length - 1] + 2);
  assert.equal(r.stats.rangeSource, 'gecmis');
  assert.equal(r.current.nextTo - r.current.nextFrom, 2); // ±1
});

// ---------- hep geç / hep erken, gecikme güncellemesi, aralık seviyesi ----------
import { biasOf, lateUpdate } from '../core.js';

test('sistematik sapma: işaret testiyle, rastlantıda tetiklenmiyor', () => {
  assert.equal(biasOf([2, 1, 3, 2, 2, 1]).shift, 2); // 6/6 geç, p = 0,03
  assert.equal(biasOf([-1, -2, -1, -2, -1, -1]).shift, -1); // 6/6 erken
  assert.equal(biasOf([-1, -2, -1, -2, -1]), null); // 5/5: çift yönlü p = 0,06, yetmez
  assert.equal(biasOf([2, -1, 3, 2, -2, 1, 0, 1]), null); // 5/7, tesadüf olabilir
  assert.equal(biasOf([1, 1, 1, 1]), null); // 4 hata yetmez
});

test('döngüler düzenli uzuyorsa tahmin ileri kayıyor', () => {
  const starts = [D('2025-01-01')];
  for (let k = 0; k < 20; k++) starts.push(starts[starts.length - 1] + 24 + Math.floor(k / 2));
  const r = predict(starts.map((n) => ({ start: iso(n) })), starts[starts.length - 1] + 3);
  assert.ok(r.stats.bias && r.stats.bias.shift > 0, 'kayma bekleniyordu');
  // Son döngü 33 gün. Son 6'nın ortancası 31,5. Kaymayla tahmin gerçeğe yaklaşmalı.
  assert.ok(r.cycleLength >= 33, `tahmin ${r.cycleLength}`);
});

test('gecikme güncellemesi: bugünden önce kesiliyor, ihtimaller toplanıyor, kendi uzun döngüleri aralığı genişletiyor', () => {
  const lv = { q: 0.8 };
  const a = lateUpdate(100, 2, 102, lv);
  assert.equal(a.from, 102);
  assert.ok(a.pToday > 0.2 && a.pToday < 1);
  assert.ok(a.p3 > a.pToday && a.p3 <= 1);
  // Kendi geçmişinde arada bir 6 gün geç gelen regl varsa aralık uzar
  const skew = [0, 1, -1, 0, 6, 1, 0, -1, 7, 0, 1, 0];
  const b = lateUpdate(100, 2, 102, lv, skew);
  assert.ok(b.to > a.to, `${b.to} > ${a.to}`);
});

test('predict: en olası gün geçince güncel tahmin, dar seviye daha kısa aralık', () => {
  const periods = P('2026-09-22', '2026-10-20', '2026-11-18');
  const r = predict(periods, D('2026-12-02'));
  assert.equal(r.late, null);
  const late = predict(periods, r.current.next + 2);
  assert.ok(late.late && late.late.from === r.current.next + 2);
  const dar = predict(periods, D('2026-12-02'), { rangeLevel: 'dar' });
  assert.ok(dar.current.nextTo - dar.current.nextFrom < r.current.nextTo - r.current.nextFrom);
  assert.equal(dar.stats.rangeLevel, 'dar');
});

// ---------- 0.12.0: inceleme bulguları ----------
test('doğurganlık ihtimali: her yumurtlama 6 doğurgan gün verir, en yüksek gün yumurtlamadan 2-3 gün önce', () => {
  for (const sd of [1, 2.5, 4]) {
    let sum = 0;
    for (let d = -40; d <= 40; d++) sum += fertileProb(d, 0, sd);
    assert.ok(Math.abs(sum - 6) < 1e-3, `toplam ${sum}`);
    assert.ok(Math.abs(fertileProb(-2, 0, sd) - fertileProb(-3, 0, sd)) < 1e-6);
    assert.ok(fertileProb(-2, 0, sd) > fertileProb(0, 0, sd));
  }
  assert.ok(FERTILE_P.possible < FERTILE_P.high);
});

test('doğurgan pencere: olası kademe klasik 6 günü ve yüksek kademeyi kapsıyor, belirsizlikle genişliyor', () => {
  const regular = predict(P('2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26', '2026-04-23', '2026-05-21', '2026-06-18'), D('2026-06-19'));
  const irregular = predict(P('2026-01-01', '2026-01-25', '2026-02-27', '2026-03-24', '2026-04-29', '2026-05-24', '2026-06-27'), D('2026-06-28'));
  for (const r of [regular, irregular]) {
    const c = r.current;
    assert.ok(c.fertileFrom <= c.ovulation - 5 && c.fertileTo >= c.ovulation);
    if (c.fertileHighFrom !== null) assert.ok(c.fertileFrom <= c.fertileHighFrom && c.fertileHighTo <= c.fertileTo);
  }
  const len = (c) => c.fertileTo - c.fertileFrom;
  assert.ok(len(irregular.current) > len(regular.current));
});

test('az veride unutulan regl: 28 ve 57 günlük döngüde uzun olan tahmine girmiyor', () => {
  const r = predict(P('2026-01-01', '2026-01-29', '2026-03-27'), D('2026-04-05'));
  assert.deepEqual(r.cycles.map((c) => c.status), ['ok', 'olasi_eksik']);
  assert.equal(r.stats.usedCycles, 1);
  // İki normal döngü (21 ve 36 gün) birbirinin 1,8 katı olmadığı için ikisi de kabul
  const r2 = analyzeCycles(P('2026-01-01', '2026-01-22', '2026-02-27'));
  assert.deepEqual(r2.cycles.map((c) => c.status), ['ok', 'ok']);
});

test('tahmin isabeti ekranda o gün gösterilen aralıkla ölçülüyor', () => {
  const lens = [28, 29, 28, 30, 28, 27, 29, 28, 31, 28, 29, 28, 27, 29, 30, 28];
  const dates = ['2025-01-01'];
  for (const l of lens) dates.push(iso(D(dates[dates.length - 1]) + l));
  const periods = P(...dates);
  const r = predict(periods, D(dates[dates.length - 1]) + 3);
  assert.ok(r.backtest.length >= 10);
  // Her geçmiş tahmin, o günkü veriyle uygulamanın gerçekten gösterdiği aralığa eşit
  for (const b of r.backtest) {
    const j = dates.indexOf(b.start);
    const then = predict(periods.slice(0, j + 1), D(b.start));
    assert.equal(b.shownNext, then.current.next, b.start);
    assert.equal(b.shownFrom, then.current.nextFrom, b.start);
    assert.equal(b.shownTo, then.current.nextTo, b.start);
  }
  const last8 = r.backtest.slice(-8);
  assert.equal(r.stats.backtest.hits, last8.filter((b) => b.shownHit).length);
});

test('gelecek döngülerin aralığı her döngüde genişliyor', () => {
  const r = predict(P('2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26', '2026-04-23', '2026-05-21', '2026-06-18'), D('2026-06-19'));
  const widths = [r.current, ...r.upcoming].map((w) => w.nextTo - w.nextFrom);
  for (let k = 1; k < widths.length; k++) assert.ok(widths[k] >= widths[k - 1], widths.join(','));
  assert.ok(widths[3] > widths[0]);
});

test('doruk günde yumurtlama aralığı seviyeye göre: standart ±2, dar ±1', () => {
  const periods = P('2026-09-01', '2026-09-29', '2026-10-27', '2026-11-24');
  const days = logs('2026-12-06', [2, 2, 3, 3, 3, 1, 0, 0]);
  assert.equal(predict(periods, D('2026-12-13'), {}, days).current.ovulationHalf, 2);
  assert.equal(predict(periods, D('2026-12-13'), { rangeLevel: 'dar' }, days).current.ovulationHalf, 1);
});

// ---------- 0.12.1 ----------
test('yumurtlama gecikince regl tahmini doruğu izliyor, doruktan önceye düşmüyor', () => {
  const lens = [29, 28, 30, 29, 29, 28, 30, 29, 29, 28, 30, 29, 29, 28];
  const dates = ['2025-11-01'];
  for (const l of lens) dates.push(iso(D(dates[dates.length - 1]) + l));
  const periods = P(...dates);
  const start = D(dates[dates.length - 1]);
  for (const pkDay of [16, 22, 25, 28]) {
    const pk = start + pkDay - 1;
    const days = logs(iso(pk - 4), [1, 2, 3, 3, 3, 1, 0, 0]);
    const r = predict(periods, pk + 3, {}, days);
    assert.equal(r.peak.confirmed, true);
    assert.ok(r.current.nextFrom >= pk + 7, `doruk ${pkDay}. gün: aralık doruktan ${r.current.nextFrom - pk} gün sonra başlıyor`);
    if (pkDay >= 25) assert.ok(r.current.next >= pk + 10 && r.current.next <= pk + 15, `doruk ${pkDay}. gün: en olası doruk + ${r.current.next - pk}`);
    if (pkDay === 16) assert.ok(Math.abs(r.current.next - (start + 29)) <= 1);
  }
});

test('doruktan sonra gecikirse güncel tahmin aynı birleşik dağılımdan', () => {
  const periods = P('2026-09-01', '2026-09-29', '2026-10-27', '2026-11-24');
  const days = logs('2026-12-06', [2, 2, 3, 3, 3, 1, 0, 0]);
  const r = predict(periods, D('2026-12-27'), {}, days);
  assert.ok(r.late);
  assert.equal(r.late.from, D('2026-12-27'));
  assert.ok(r.late.mode >= r.late.from && r.late.to >= r.late.mode);
  assert.ok(r.late.pToday > 0 && r.late.p3 <= 1);
});

test('en olası günün kendisi gecikme sayılmıyor', () => {
  const periods = P('2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26', '2026-04-23', '2026-05-21', '2026-06-18');
  const next = predict(periods, D('2026-06-19')).current.next;
  assert.equal(predict(periods, next).phase, 'luteal');
  assert.equal(predict(periods, next).lateDays, 0);
  assert.equal(predict(periods, next + 1).phase, 'gecikmis');
});

test('15 günden kısa döngü onaylansa da tahmine girmiyor', () => {
  const r = predict([{ start: '2026-11-13', end: '2026-11-18', confirmed: true }, { start: '2026-11-18' }, { start: '2026-11-23' }], D('2026-11-25'));
  assert.equal(r.stats.usedCycles, 0);
  assert.ok(r.cycleLength >= 21, `döngü ${r.cycleLength} gün`);
});

test('yapışkan akıntı da olası doğurgan dönemi açıyor (Billings: kuru günlerden sonraki ilk değişim)', () => {
  const periods = P('2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26', '2026-04-23', '2026-05-21', '2026-06-18');
  const before = predict(periods, D('2026-06-23'));
  const r = predict(periods, D('2026-06-23'), {}, logs('2026-06-22', [1]));
  assert.ok(before.current.fertileFrom > D('2026-06-22'));
  assert.equal(iso(r.current.fertileFrom), '2026-06-22');
  assert.equal(r.inFertile, true);
});
