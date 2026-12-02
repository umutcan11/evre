// Evre tahmin motoru.
// Tarayıcıya ve Node'a bağımlılığı yok. Tüm tarihler "gün numarası" (1970'ten beri gün) olarak işlenir.
// Böylece saat dilimi ve yaz saati kaymaları hesabı bozmaz.

export const DAY_MS = 86400000;

// Varsayılanlar ve nedenleri:
// cycleLength 28: hiç döngü verisi yokken başlangıç değeri. İlk gerçek döngüden sonra kullanılmaz.
// periodLength 5: kullanıcı regl bitişini girmediyse.
// lutealLength 13: yumurtlamadan sonraki regle kadar geçen süre. Bull ve ark. (2019, 612 bin döngü) ortalaması 12,4 gün.
// lutealSd 2.5: aynı çalışmada %95 aralık 7-17 gün. Yumurtlama belirsizliğine eklenir.
// maxCycles 6: tahminde kullanılan son geçerli döngü sayısı. Eski döngüler bugünkü durumu temsil etmeyebilir.
export const DEFAULTS = Object.freeze({
  cycleLength: 28,
  periodLength: 5,
  lutealLength: 13,
  lutealSd: 2.5,
  maxCycles: 6,
});

// ---------- tarih yardımcıları ----------

export function toDayNum(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

export function fromDayNum(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

// Kullanıcının yerel takvimindeki "bugün".
export function todayNum(now = new Date()) {
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS);
}

// ---------- istatistik ----------

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function stdev(xs) {
  if (xs.length < 2) return null;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
  return Math.sqrt(v);
}

// Medyan mutlak sapma: tek bir uç değerden etkilenmeyen yayılım ölçüsü.
export function mad(xs) {
  const m = median(xs);
  if (m === null) return null;
  return median(xs.map((x) => Math.abs(x - m)));
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// ---------- döngüler ----------

// periods: [{ start: 'YYYY-MM-DD', end?: 'YYYY-MM-DD', confirmed?: true }]
// Her ardışık iki başlangıç bir döngüdür. Döngü, başladığı regl kaydına aittir.
export function normalizePeriods(periods) {
  const seen = new Set();
  return periods
    .filter((p) => p && typeof p.start === 'string')
    .map((p) => ({ ...p, s: toDayNum(p.start), e: p.end ? toDayNum(p.end) : null }))
    .sort((a, b) => a.s - b.s)
    .filter((p) => (seen.has(p.s) ? false : (seen.add(p.s), true)));
}

// Döngü durumları:
// ok          tahmine girer
// cok_kisa    15 günden kısa. Genelde aynı reglin iki kez girilmesi ya da ara kanama.
// olasi_eksik normalin yaklaşık 2 katı. Arada bir regl girilmemiş olabilir (Li ve ark. 2021).
// aykiri      normalden belirgin sapıyor. Kullanıcıya "doğru mu?" diye sorulur.
// Kullanıcı bir döngüyü onaylarsa (confirmed) durumu ne olursa olsun tahmine girer.
export function analyzeCycles(periods) {
  const ps = normalizePeriods(periods);
  const cycles = [];
  for (let i = 0; i < ps.length - 1; i++) {
    cycles.push({
      start: ps[i].start,
      length: ps[i + 1].s - ps[i].s,
      confirmed: !!ps[i].confirmed,
    });
  }

  const plausible = cycles.map((c) => c.length).filter((l) => l >= 15);
  const ref = plausible.length >= 3 ? median(plausible) : null;
  const spread = ref !== null ? mad(plausible) : null;
  const tol = ref !== null ? Math.max(7, 3 * spread) : null;

  for (const c of cycles) {
    if (c.length < 15) c.status = 'cok_kisa';
    else if (ref === null) c.status = c.length > 90 ? 'aykiri' : 'ok';
    else if (Math.abs(c.length - ref) <= tol) c.status = 'ok';
    else if (c.length >= 1.7 * ref) c.status = 'olasi_eksik';
    else c.status = 'aykiri';
    c.used = c.status === 'ok' || c.confirmed;
  }
  return { periods: ps, cycles, reference: ref };
}

// ---------- tahmin ----------

function confidenceLabel(n, sd) {
  if (n >= 6 && sd !== null && sd <= 2) return 'yuksek';
  if (n >= 3 && sd !== null && sd <= 4) return 'orta';
  return 'dusuk';
}

// Bir döngü başlangıcından itibaren o döngünün tahmini takvimi.
function cycleWindow(startNum, length, half, cfg, periodLen) {
  const next = startNum + length;
  const ov = next - cfg.lutealLength;
  const ovHalf = Math.round(Math.sqrt(half * half + cfg.lutealSd * cfg.lutealSd));
  return {
    start: startNum,
    periodEnd: startNum + periodLen - 1,
    next,
    nextFrom: next - half,
    nextTo: next + half,
    ovulation: ov,
    ovulationHalf: ovHalf,
    // Sperm 5 güne kadar, yumurta yaklaşık 1 gün yaşar (Wilcox ve ark. 1995).
    fertileFrom: ov - 5,
    fertileTo: ov + 1,
  };
}

// ---------- akıntı (servikal mukus) ----------

// Skorlar: 0 kuru, 1 yapışkan, 2 kremsi, 3 yumurta akı gibi (kaygan, esnek).
// Östrojen yükseldikçe skor artar. Yumurtlamadan sonra progesteron akıntıyı aniden keser.
export const MUCUS_LABELS = ['Kuru', 'Yapışkan', 'Kremsi', 'Yumurta akı gibi'];
export const BLEEDING_LABELS = ['Yok', 'Lekelenme', 'Hafif', 'Orta', 'Yoğun'];

export function dayMap(days) {
  const m = new Map();
  for (const d of days || []) if (d && typeof d.date === 'string') m.set(toDayNum(d.date), d);
  return m;
}

// Doruk gün: [from, to] aralığında "yumurta akı" skorunun görüldüğü son gün.
// Doğrulama: doruktan sonraki 5 gün içinde, daha düşük skorlu en az 3 kayıt (Billings "doruk + 3" kuralı).
// Doruk gün yumurtlamaya çok yakındır: ortalama 0,3 gün sonrasına denk gelir (Hilgers ve ark. 1978).
export function findPeak(map, from, to) {
  let day = null;
  for (let n = from; n <= to; n++) {
    const d = map.get(n);
    if (d && d.mucus === 3) day = n;
  }
  if (day === null) return null;
  let lower = 0;
  for (let n = day + 1; n <= Math.min(to, day + 5); n++) {
    const d = map.get(n);
    if (d && typeof d.mucus === 'number' && d.mucus < 3) lower++;
  }
  return { day, confirmed: lower >= 3 };
}

// ---------- tahmin ----------

// settings: kullanıcının girdiği tipik döngü gibi değerler. Bilinmeyenler DEFAULTS'tan gelir.
// days: [{ date, mucus?: 0-3, bleeding?: 0-4 }] günlük kayıtlar. Verilmezse sadece takvim kullanılır.
export function predict(periods, today, settings = {}, days = []) {
  const cfg = { ...DEFAULTS, ...settings };
  const { periods: ps, cycles } = analyzeCycles(periods);
  if (!ps.length) return { state: 'bos' };
  const map = dayMap(days);

  // Geçmiş döngülerde doğrulanmış doruk gün varsa luteal süre ölçülür.
  for (let i = 0; i < cycles.length; i++) {
    const pk = findPeak(map, ps[i].s, ps[i + 1].s - 1);
    if (pk && pk.confirmed) {
      cycles[i].peak = fromDayNum(pk.day);
      const lut = ps[i + 1].s - pk.day;
      if (lut >= 7 && lut <= 19) cycles[i].luteal = lut;
    }
  }
  const luteals = cycles.filter((c) => c.luteal).map((c) => c.luteal).slice(-cfg.maxCycles);
  // Tek bir ölçüm gürültülü olabilir. Kişisel değere en az 2 döngüden sonra geçilir.
  const learned = luteals.length >= 2;
  const luteal = learned ? Math.round(median(luteals)) : cfg.lutealLength;
  const lutealSd = learned && luteals.length >= 3 ? Math.max(1, stdev(luteals)) : cfg.lutealSd;
  const lcfg = { ...cfg, lutealLength: luteal, lutealSd };

  const usedLengths = cycles.filter((c) => c.used).map((c) => c.length).slice(-cfg.maxCycles);
  const n = usedLengths.length;
  const sd = stdev(usedLengths);
  const length = n ? Math.round(median(usedLengths)) : cfg.cycleLength;

  // Aralığın yarı genişliği. Az veride bilerek geniş tutulur.
  let half;
  if (n >= 3) half = clamp(Math.ceil(sd), 1, 7);
  else if (n >= 1) half = 3;
  else half = 4;

  const ended = ps.filter((p) => p.e !== null && p.e >= p.s).map((p) => p.e - p.s + 1);
  const periodLen = ended.length ? Math.round(median(ended)) : cfg.periodLength;

  const last = ps[ps.length - 1];
  let w = cycleWindow(last.s, length, half, lcfg, periodLen);
  let confidence = confidenceLabel(n, sd);
  let ovulationSource = 'takvim';
  let ovulationConfidence = 'dusuk';

  // Bu döngüde akıntı sinyalleri
  const peak = today >= last.s ? findPeak(map, last.s, today) : null;
  let firstWet = null;
  for (let k = last.s; k <= today; k++) {
    const d = map.get(k);
    if (d && d.mucus >= 2) { firstWet = k; break; }
  }

  if (peak && peak.confirmed) {
    // Sinyal sıralaması: doğrulanmış doruk gün takvim tahmininin yerine geçer.
    const lHalf = clamp(Math.round(lutealSd), 1, 3);
    const next = peak.day + luteal;
    w = {
      ...w,
      next,
      nextFrom: next - lHalf,
      nextTo: next + lHalf,
      ovulation: peak.day,
      ovulationHalf: 1,
      fertileFrom: Math.min(peak.day - 5, firstWet ?? Infinity),
      fertileTo: peak.day + 1,
    };
    ovulationSource = 'akinti';
    ovulationConfidence = 'orta';
    confidence = learned && lutealSd <= 1.5 ? 'yuksek' : 'orta';
  } else if (firstWet !== null && firstWet < w.fertileFrom) {
    // Akıntı takvimden önce başladıysa doğurgan pencere de erken açılır.
    w = { ...w, fertileFrom: firstWet };
  }

  const todayLog = map.get(today);
  // Henüz doğrulanmamış ama gözlenen doğurgan akıntı: bugün kremsi ya da yumurta akı, veya son 3 günde doruk adayı.
  const fertileSign = !(peak && peak.confirmed) && (
    (todayLog && todayLog.mucus >= 2) || (peak && !peak.confirmed && today - peak.day <= 3)
  );

  const cycleDay = today - last.s + 1;
  let phase;
  if (today < last.s) phase = 'gelecek';
  else if (today <= w.periodEnd) phase = 'regl';
  else if (today <= w.ovulation) phase = 'folikuler';
  else if (today < w.next) phase = 'luteal';
  else phase = 'gecikmis';

  const lateDays = today >= w.next ? today - w.next : 0;
  // Döngü normalin 1,7 katını geçtiyse büyük ihtimalle bir regl girilmemiştir.
  const missingSuspected = cycleDay > Math.round(1.7 * length);

  const upcoming = [];
  let s = w.next;
  for (let k = 0; k < 3; k++) {
    upcoming.push(cycleWindow(s, length, half + k, lcfg, periodLen));
    s += length;
  }

  return {
    state: 'tamam',
    today,
    cycleDay,
    cycleLength: length,
    periodLength: periodLen,
    phase,
    inFertile: (today >= w.fertileFrom && today <= w.fertileTo) || !!fertileSign,
    fertileSign: !!fertileSign,
    lateDays,
    withinRange: today <= w.nextTo,
    missingSuspected,
    current: w,
    upcoming,
    peak: peak ? { date: fromDayNum(peak.day), confirmed: peak.confirmed } : null,
    luteal: { days: luteal, learned, samples: luteals.length },
    stats: {
      usedCycles: n,
      stdev: sd,
      confidence,
      ovulationConfidence,
      ovulationSource,
    },
    cycles,
  };
}

// ---------- belirtiler ----------

// Günlük kayıtta sym: { anahtar: 1..3 }. Boş nesne {} "o gün belirti yok" demektir ve gözlem sayılır.
// sym alanı hiç yoksa o gün belirti gözlenmemiş kabul edilir (ne var ne yok bilinmiyor).
export const SYMPTOMS = [
  ['kramp', 'Kramp'],
  ['bas', 'Baş ağrısı'],
  ['gogus', 'Göğüs hassasiyeti'],
  ['siskinlik', 'Şişkinlik'],
  ['sivilce', 'Sivilce'],
  ['yorgunluk', 'Yorgunluk'],
  ['gerginlik', 'Gerginlik'],
  ['keyifsizlik', 'Keyifsizlik'],
  ['kaygi', 'Kaygı'],
  ['istah', 'İştah artışı'],
];
export const SYMPTOM_KEYS = SYMPTOMS.map(([k]) => k);
export const SEVERITY_LABELS = ['Yok', 'Hafif', 'Orta', 'Şiddetli'];

// Örüntü kuralı DRSP'nin (Endicott ve ark. 2006) mantığına dayanır, ama teşhis aracı değildir:
//   reglden önceki 5 günün ortalaması, döngünün 6-10. günlerinin ortalamasından
//   ölçek aralığının en az %30'u kadar yüksekse o döngüde "reglden önce artıyor" denir.
//   Aynı karşılaştırma regl günleri (1-3) için de yapılır, kramp gibi regl sırası belirtileri için.
// Bir pencere ancak en az 3 gün gözlemle değerlendirilir. Örüntü için en az 2 döngü ve
// değerlendirilen döngülerin çoğunluğu gerekir (klinikte de en az 2 döngü ileriye dönük kayıt istenir).
const RISE = 0.3 * 3;
const MIN_OBS = 3;

function windowMean(byDay, from, to, key) {
  let sum = 0, n = 0;
  for (let d = from; d <= to; d++) {
    const rec = byDay.get(d);
    if (!rec || !rec.sym) continue;
    sum += rec.sym[key] || 0;
    n++;
  }
  return n >= MIN_OBS ? sum / n : null;
}

export function symptomPatterns(periods, days) {
  const ps = normalizePeriods(periods);
  const byDay = new Map(days.filter((d) => d && d.sym).map((d) => [toDayNum(d.date), d]));
  const out = [];
  if (!byDay.size) return out;
  for (const key of SYMPTOM_KEYS) {
    const res = { once: { n: 0, hit: 0, onset: [] }, regl: { n: 0, hit: 0 } };
    for (let i = 0; i < ps.length - 1; i++) {
      const s = ps[i].s, next = ps[i + 1].s;
      if (next - s < 15 || next - s > 60) continue;
      const fol = windowMean(byDay, s + 5, s + 9, key);
      if (fol === null) continue;
      const pre = windowMean(byDay, next - 5, next - 1, key);
      if (pre !== null) {
        res.once.n++;
        if (pre - fol >= RISE) {
          res.once.hit++;
          // Belirti reglden kaç gün önce başladı: geriye doğru kesintisiz kayıtlı günler
          let k = 0;
          while (k < 7) { const r = byDay.get(next - 1 - k); if (!r || !(r.sym[key] > 0)) break; k++; }
          if (k) res.once.onset.push(k);
        }
      }
      const men = windowMean(byDay, s, s + 2, key);
      if (men !== null) {
        res.regl.n++;
        if (men - fol >= RISE) res.regl.hit++;
      }
    }
    const label = SYMPTOMS.find(([k]) => k === key)[1];
    const ok = (w) => w.n >= 2 && w.hit >= 2 && w.hit / w.n > 0.5;
    if (ok(res.once)) out.push({ key, label, when: 'once', cycles: res.once.n, hits: res.once.hit, onset: res.once.onset.length ? Math.round(median(res.once.onset)) : null });
    if (ok(res.regl)) out.push({ key, label, when: 'regl', cycles: res.regl.n, hits: res.regl.hit });
  }
  // Reglden önce artanlar önce gelir (en çok merak edilen), sonra tekrar oranı
  return out.sort((a, b) => (a.when === b.when ? b.hits / b.cycles - a.hits / a.cycles : a.when === 'once' ? -1 : 1));
}

// Isı haritası: her belirti için reglden önceki 5 gün (-5..-1) ve döngünün ilk 10 günü (1..10).
// Bunlar örüntü kuralının karşılaştırdığı pencereler: -5..-1, regl 1-3 ve folikül 6-10.
// Değer, o güne denk gelen gözlemlerin ortalaması. Gözlem yoksa null.
export function symptomMap(periods, days) {
  const ps = normalizePeriods(periods);
  const byDay = new Map(days.filter((d) => d && d.sym).map((d) => [toDayNum(d.date), d]));
  const cols = [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const rows = [];
  for (const [key, label] of SYMPTOMS) {
    const acc = cols.map(() => ({ sum: 0, n: 0 }));
    let any = false;
    for (let i = 0; i < ps.length; i++) {
      const s = ps[i].s;
      const next = i + 1 < ps.length ? ps[i + 1].s : null;
      cols.forEach((c, j) => {
        const d = c > 0 ? s + c - 1 : next !== null ? next + c : null;
        if (d === null || (c > 0 && next !== null && d >= next)) return;
        const r = byDay.get(d);
        if (!r) return;
        const v = r.sym[key] || 0;
        acc[j].sum += v; acc[j].n++;
        if (v > 0) any = true;
      });
    }
    if (any) rows.push({ key, label, cells: acc.map((a) => (a.n ? a.sum / a.n : null)) });
  }
  return { cols, rows };
}
