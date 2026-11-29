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

// settings: kullanıcının girdiği tipik döngü gibi değerler. Bilinmeyenler DEFAULTS'tan gelir.
export function predict(periods, today, settings = {}) {
  const cfg = { ...DEFAULTS, ...settings };
  const { periods: ps, cycles } = analyzeCycles(periods);
  if (!ps.length) return { state: 'bos' };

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
  const w = cycleWindow(last.s, length, half, cfg, periodLen);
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
    upcoming.push(cycleWindow(s, length, half + k, cfg, periodLen));
    s += length;
  }

  return {
    state: 'tamam',
    today,
    cycleDay,
    cycleLength: length,
    periodLength: periodLen,
    phase,
    inFertile: today >= w.fertileFrom && today <= w.fertileTo,
    lateDays,
    withinRange: today <= w.nextTo,
    missingSuspected,
    current: w,
    upcoming,
    stats: {
      usedCycles: n,
      stdev: sd,
      confidence: confidenceLabel(n, sd),
      // Sadece takvimle yapılan yumurtlama tahmini her zaman düşük güvenlidir.
      ovulationConfidence: 'dusuk',
    },
    cycles,
  };
}
