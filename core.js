// Evre tahmin motoru.
// Tarayıcıya ve Node'a bağımlılığı yok. Tüm tarihler "gün numarası" (1970'ten beri gün) olarak işlenir.
// Böylece saat dilimi ve yaz saati kaymaları hesabı bozmaz.

export const DAY_MS = 86400000;

// Varsayılanlar ve nedenleri:
// cycleLength 29: hiç döngü verisi yokken başlangıç. Bull ve ark. (2019) ortalaması 29,3 gün.
//   Kullanıcı kendi tipik döngüsünü girdiyse (cyclePrior) o kullanılır. Veri geldikçe etkisi azalır (aşağıda lengthModel).
// periodLength 5: kullanıcı regl bitişini girmediyse.
// lutealLength 13: yumurtlamadan sonraki regle kadar geçen süre. Bull ve ark. (2019, 612 bin döngü) ortalaması 12,4 gün.
// lutealSd 2: yumurtlama belirsizliğine eklenen luteal sapma. Henry ve ark. (2024, 53 kadın, 676 döngü) toplam
//   luteal varyansı 4,3 gün², sapma 2,1 gün. Kişi içi luteal oynamanın bir kısmı zaten döngü uzunluğunun sapmasında
//   olduğu için gereken ek bundan küçüktür. Simülasyonda 2,5 ile yumurtlama aralığı %86-96 kapsıyordu (hedef %80),
//   2 ile %82-95. 0.11.0'a kadar 2,5 idi (Bull 2019, %95 aralık 7-17 gün).
// maxCycles 6: tahminde kullanılan son geçerli döngü sayısı. Eski döngüler bugünkü durumu temsil etmeyebilir.
export const DEFAULTS = Object.freeze({
  cycleLength: 29,
  periodLength: 5,
  lutealLength: 13,
  lutealSd: 2,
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
  // 3 döngüden az veride ortanca güvenilmez. Kısa döngü (21-38 gün aralığına çekilerek) ölçü alınır.
  // Ondan 1,8 kat ve en az 45 gün uzun bir döngü büyük ihtimalle unutulmuş bir regldir (28 + 29 = 57 gibi).
  // 0.11.0'a kadar bu durumda her döngü kabul ediliyordu. 28 ve 57 günlük iki döngü ±10 günlük aralık veriyordu.
  const fewRef = ref === null && plausible.length ? clamp(Math.min(...plausible), 21, 38) : null;

  for (const c of cycles) {
    if (c.length < 15) c.status = 'cok_kisa';
    else if (ref === null) c.status = c.length > 90 ? 'aykiri' : c.length >= Math.max(45, 1.8 * fewRef) ? 'olasi_eksik' : 'ok';
    else if (Math.abs(c.length - ref) <= tol) c.status = 'ok';
    else if (c.length >= 1.7 * ref) c.status = 'olasi_eksik';
    else c.status = 'aykiri';
    // 15 günden kısa döngü onaylansa da kullanılmaz: FIGO'ya göre regl döngüsü olamaz, ara kanamadır.
    // 0.12.0'a kadar onaylı 1 günlük bir döngü tahmini 10 güne çekebiliyordu.
    c.used = c.status === 'ok' || (c.confirmed && c.status !== 'cok_kisa');
  }
  return { periods: ps, cycles, reference: ref };
}

// ---------- döngü uzunluğu modeli ----------

// Az veride tek bir döngünün medyanı çok oynaktır. Kişinin ortalaması nüfus ortalamasına doğru
// "büzülür" (normal-normal model, ampirik Bayes):
//   döngüler ~ N(μ, σ²), μ ~ N(μ0, τ²)
//   μ0 = 29,3 gün, τ ≈ 4,5 gün: Bull ve ark. (2019) döngülerin yayılımı yaklaşık 5,5 gün,
//        kişi içi değişim ortalaması 2,9 gün. Kişiler arası kısım √(5,5² − 2,9²) ≈ 4,6.
//   Kullanıcı kendi tipik döngüsünü verdiyse μ0 o olur, τ = 3 (kendi beyanı daha bilgili).
//   σ: kişinin kendi sapması, 1 sanal gözlemle 3 güne doğru düzeltilir (2 döngüyle sapma güvenilmez).
// Tahmin aralığı %80 öngörü aralığıdır: ±1,28 × √(σ² + μ'nün belirsizliği).
export const POP = Object.freeze({ mean: 29.3, tau: 4.5, sigma: 3, userTau: 3, nu0: 1 });
// Aralık seviyesi: standart %80, dar %60. Dar aralıkta her 10 reglden yaklaşık 4'ü aralık dışında başlar.
export const RANGE_LEVELS = Object.freeze({ standart: { q: 0.8, z: 1.2816 }, dar: { q: 0.6, z: 0.8416 } });
const levelOf = (settings) => RANGE_LEVELS[settings && settings.rangeLevel] || RANGE_LEVELS.standart;

// spreadXs: sapmayı tahmin etmek için daha uzun geçmiş (son 12 döngü). Merkez son 6 döngüden,
// çünkü ortalama zamanla kayabilir. Sapma ise 6 döngüyle çok gürültülü ve öncül ona fazla ağır basıyordu.
export function lengthModel(xs, priorMean, spreadXs = xs) {
  const mu0 = priorMean || POP.mean;
  const tau2 = (priorMean ? POP.userTau : POP.tau) ** 2;
  const n = xs.length;
  const m = spreadXs.length;
  const sig2 = m >= 2 ? ((m - 1) * stdev(spreadXs) ** 2 + POP.nu0 * POP.sigma ** 2) / (m - 1 + POP.nu0) : POP.sigma ** 2;
  const center = n ? median(xs) : mu0;
  const prec = n / sig2 + 1 / tau2;
  const mean = (n * center / sig2 + mu0 / tau2) / prec;
  return { mean, sigma: Math.sqrt(sig2), predSd: Math.sqrt(sig2 + 1 / prec), weight: n / sig2 / prec };
}

// Gün olarak tam sayı aralık: ±h gün, sürekli dağılımda |x| ≤ h + 0,5 demek.
const halfFor = (sd, z) => clamp(Math.ceil(z * sd - 0.5), 1, 10);

// Geriye dönük sınama: her geçmiş döngünün başında, o güne kadarki veriyle ne tahmin edilirdi?
// Sadece güvenilen döngüler (normal ya da onaylanmış) sınanır. Unutulmuş kayıt şüphesi olanlar sınanmaz.
export function backtest(periods, settings = {}, days = []) {
  const { periods: ps, cycles } = analyzeCycles(periods);
  const out = [];
  for (let j = 0; j < cycles.length; j++) {
    if (!cycles[j].used) continue;
    const before = days.filter((d) => d && typeof d.date === 'string' && toDayNum(d.date) < ps[j].s);
    const r = predict(ps.slice(0, j + 1), ps[j].s, { ...settings, calibrate: false }, before);
    if (r.state !== 'tamam') continue;
    const actual = ps[j + 1].s;
    out.push({
      start: ps[j].start,
      predicted: r.current.next,
      from: r.current.nextFrom,
      to: r.current.nextTo,
      actual,
      error: actual - r.current.next,
      inRange: actual >= r.current.nextFrom && actual <= r.current.nextTo,
      cyclesBefore: r.stats.usedCycles,
    });
  }
  return out;
}

// Geçmiş en az 6 tahminin hataları varsa aralık bunlardan kurulur: son 24 mutlak hatanın %80'lik dilimi
// (⌈0,8·m⌉. küçük). Böylece aralık bu kişinin gerçek isabetine göre ayarlanır.
// Not: 0.10.0'a kadar son 8 hata ve ⌈0,8·(m+1)⌉ kullanılıyordu. m ≤ 8 için bu hep en büyük hataya denk geliyor,
// tek bir kötü döngü aralığı aylarca şişiriyordu. Simülasyonda uzun vadede %80 yerine %90-95 kapsıyor
// ve kayıt arttıkça aralık daralacağına genişliyordu.
const CONFORMAL_MIN = 6;
const CONFORMAL_WINDOW = 24;
const SPREAD_CYCLES = 12;
function conformalHalf(errors, q) {
  const res = errors.map(Math.abs).sort((a, b) => a - b);
  const idx = Math.min(res.length - 1, Math.ceil(q * res.length) - 1);
  return clamp(res[idx], 1, 10);
}

// ---------- sistematik sapma: hep geç ya da hep erken ----------
// Geçmiş tahminlerin hataları çoğunlukla aynı yöndeyse (işaret testi, çift yönlü p < 0,05) tahmin
// o yöne kaydırılır. Kayma, hataların ortancası kadardır (en fazla ±5 gün). Döngüler zamanla uzuyor ya da
// kısalıyorsa ortanca geride kalır. Bu düzeltme onu yakalar. Rastlantısal dalgalanmada tetiklenmez.
const BIAS_WINDOW = 12;
const BIAS_MIN = 5;
function binomTail(k, m) {
  // P(X >= k), X ~ Binom(m, 1/2)
  let c = 1, sum = 0;
  for (let i = 0; i <= m; i++) {
    if (i >= k) sum += c;
    c = (c * (m - i)) / (i + 1);
  }
  return sum / 2 ** m;
}
export function biasOf(errors) {
  const e = errors.slice(-BIAS_WINDOW);
  const pos = e.filter((x) => x > 0).length, neg = e.filter((x) => x < 0).length;
  const m = pos + neg, k = Math.max(pos, neg);
  if (m < BIAS_MIN) return null;
  const p = Math.min(1, 2 * binomTail(k, m));
  const shift = clamp(Math.round(median(e)), -5, 5);
  if (p >= 0.05 || shift === 0) return null;
  return { shift, same: k, cycles: e.length, p };
}

// Her geçmiş tahmin için o gün ekranda gösterilen tahmini yeniden kurar: o tarihe kadar sonucu belli olmuş
// olgun hatalarla aynı kayma ve aralık hesabı. Böylece isabet ve sapma kullanıcının gördüğüyle ölçülür.
function withShown(bt, level) {
  return bt.map((b, i) => {
    const prior = bt.slice(0, i).filter((x) => x.cyclesBefore >= 3).slice(-CONFORMAL_WINDOW);
    const bi = biasOf(prior.map((x) => x.error));
    const shift = bi ? bi.shift : 0;
    const next = b.predicted + shift;
    const h = prior.length >= CONFORMAL_MIN ? conformalHalf(prior.map((x) => x.error - shift), level.q) : (b.to - b.from) / 2;
    return { ...b, shownNext: next, shownFrom: next - h, shownTo: next + h, shownError: b.actual - next, shownHit: b.actual >= next - h && b.actual <= next + h };
  });
}

// ---------- gecikince güncel tahmin ----------
// "En olası gün" geçtiyse ve regl başlamadıysa, başlangıç günü dağılımı bugünden öncesi kesilerek
// yeniden normalleştirilir (koşullu olasılık).
// Dağılım iki parçalı:
//   1) Model: %90 normal + %10 geniş (en az 7 gün sapma). Döngü uzunlukları sağa çarpıktır, uzun döngüler
//      normal dağılımın söylediğinden sık görülür.
//   2) Kişinin kendi geçmiş tahmin hataları (çekirdek yoğunluk kestirimi, Silverman bant genişliği).
//      Bazı kadınlarda arada bir döngü belirgin uzun olur. Bu kalıp sadece onun verisinden öğrenilebilir.
//   Ağırlık: kendi verisi m hata varken m/(m+8). 24 hatada %75 onun verisi.
// Simülasyonda (40 sanal kadın, 18 döngü) sabit bir kuyruk ya normal kadınlarda %95+ kapsıyordu ya da
// arada uzun döngüsü olanlarda %53'te kalıyordu. Kendi hatalarını katınca ikisi de hedefe yaklaştı.
const normCdf = (x) => {
  // Abramowitz-Stegun 7.1.26 ile erf
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
};
export function lateUpdate(next, sd, today, level, residuals = []) {
  const wide = Math.max(7, 3 * sd);
  const bin = (d, mu, s) => normCdf((d + 0.5 - mu) / s) - normCdf((d - 0.5 - mu) / s);
  const param = (d) => 0.9 * bin(d, next, sd) + 0.1 * bin(d, next, wide);
  const m = residuals.length;
  const lam = m >= 6 ? m / (m + 8) : 0;
  const h = m >= 6 ? Math.max(1, 1.06 * Math.max(stdev(residuals), 0.5) * m ** -0.2) : 1;
  const kde = (d) => residuals.reduce((a, e) => a + bin(d, next + e, h), 0) / m;
  const mass = (d) => (1 - lam) * param(d) + (lam ? lam * kde(d) : 0);
  const ps = [];
  let total = 0;
  for (let d = today; d <= today + 90; d++) { const m = mass(d); ps.push(m); total += m; }
  if (!(total > 0)) return null;
  let acc = 0, to = today;
  for (let i = 0; i < ps.length; i++) { acc += ps[i] / total; if (acc >= level.q) { to = today + i; break; } }
  let mode = today, best = -1;
  ps.forEach((m, i) => { if (m > best) { best = m; mode = today + i; } });
  return {
    from: today,
    to,
    mode,
    pToday: ps[0] / total,
    p3: (ps[0] + ps[1] + ps[2]) / total,
  };
}

// ---------- doruk ile takvimin birleşimi ----------
// Model (döngü = folikül + luteal):
//   t = sonraki reglin takvim tahmininden sapması = ε_F + ε_w
//   y = doruğun takvimin beklediği yumurtlama gününden sapması = −b + ε_F + δ
//   ε_F: bu döngünün folikül sapması. Ağır kuyruklu: %80 N(0, σ_F²) + %18 N(0, en az 7²) + %2 N(0, 30²).
//        Yumurtlama bazen stres, hastalık gibi nedenlerle bir hafta ve daha fazla gecikir.
//   ε_w: kişi içi luteal oynama (1,2 gün), b: kişinin luteal ortalamasının bilinmeyen kısmı, δ: doruk-yumurtlama farkı.
//   Her bileşen için koşullu normal: E[t|y] = σ_F²/V·y, Var[t|y] = σ_F² + σ_w² − σ_F⁴/V, V = σ_b² + σ_F² + σ_δ².
// Doruk takvimle uyumluysa ikisi birleşir. Çok uzaksa geniş bileşen kazanır ve tahmin doruğu izler.
// Geniş bileşenin payı %20: Fehring 2006'da kadınların %42,5'inde döngüler arası fark 7 günü aşıyor.
// 0.12.0'da basit ters varyans birleşimi vardı: 29 günlük düzenli döngüde doruk 25. günde görülünce regli
// 31. güne, yani doruktan 6 gün sonraya koyuyordu. Simülasyonda gecikmeli döngülerde isabet %41-69'du.
const SIG_W = 1.2;
const WIDE_P = 0.2;
function peakPosterior({ calNext, sdCal, peakDay, luteal, lutealSd, nLut, sdPeak }) {
  const sw2 = SIG_W ** 2;
  const sb2 = nLut >= 2 ? lutealSd ** 2 / nLut : Math.max(1, lutealSd ** 2 - sw2);
  const y = peakDay - (calNext - luteal);
  // Üçüncü, çok geniş bileşen (%2, 30 gün): aylarca süren gecikmede (emzirme, PKOS, yoğun stres) doruğun tam izlenmesi için.
  const comps = [[1 - WIDE_P, Math.max(1, sdCal ** 2 - sw2)], [WIDE_P - 0.02, Math.max(49, 9 * sdCal ** 2)], [0.02, 900]].map(([pi, sF2]) => {
    const V = sb2 + sF2 + sdPeak ** 2;
    return { w: pi * Math.exp(-(y * y) / (2 * V)) / Math.sqrt(V), m: calNext + (sF2 / V) * y, v: sF2 + sw2 - (sF2 * sF2) / V };
  });
  const tot = comps.reduce((a, c) => a + c.w, 0);
  comps.forEach((c) => { c.w /= tot; });
  const mean = comps.reduce((a, c) => a + c.w * c.m, 0);
  const sd = Math.sqrt(comps.reduce((a, c) => a + c.w * (c.v + c.m * c.m), 0) - mean * mean);
  const bin = (d, mu, s) => normCdf((d + 0.5 - mu) / s) - normCdf((d - 0.5 - mu) / s);
  return { mass: (d) => comps.reduce((a, c) => a + c.w * bin(d, c.m, Math.sqrt(c.v)), 0), mean, sd, comps };
}
// Gün ızgarasında dağılım özeti: en olası gün, ortadaki q aralık, standart sapma.
function massSummary(mass, lo, hi, q) {
  const ps = [];
  let total = 0;
  for (let d = lo; d <= hi; d++) { const m = mass(d); ps.push(m); total += m; }
  const a = (1 - q) / 2;
  let acc = 0, from = null, to = hi, mode = lo, best = -1;
  for (let i = 0; i < ps.length; i++) {
    if (ps[i] > best) { best = ps[i]; mode = lo + i; }
  }
  for (let i = 0; i < ps.length; i++) {
    acc += ps[i] / total;
    if (from === null && acc >= a) from = lo + i;
    if (acc >= 1 - a) { to = lo + i; break; }
  }
  return { from, to, mode };
}
// Gecikmede: bugünden öncesi atılır, kalan yeniden normalleştirilir (lateUpdate ile aynı çıktı).
function lateFromMass(mass, today, level) {
  const ps = [];
  let total = 0;
  for (let d = today; d <= today + 90; d++) { const m = mass(d); ps.push(m); total += m; }
  if (!(total > 1e-12)) return null;
  let acc = 0, to = today;
  for (let i = 0; i < ps.length; i++) { acc += ps[i] / total; if (acc >= level.q) { to = today + i; break; } }
  let mode = today, best = -1;
  ps.forEach((m, i) => { if (m > best) { best = m; mode = today + i; } });
  return { from: today, to, mode, pToday: ps[0] / total, p3: (ps[0] + ps[1] + ps[2]) / total };
}

// ---------- tahmin ----------

function confidenceLabel(n, sd) {
  if (n >= 6 && sd !== null && sd <= 2) return 'yuksek';
  if (n >= 3 && sd !== null && sd <= 4) return 'orta';
  return 'dusuk';
}

// ---------- doğurgan günler ----------
// Wilcox ve ark. (1995): gebelikler sadece yumurtlamadan önceki 5 gün ile yumurtlama günündeki ilişkiden oldu.
// Takvimle yumurtlama günü kesin bilinmez, bir dağılımdır: N(μ, σ).
//   μ = sonraki regl tahmini − luteal süre
//   σ² = (sonraki regl tahmininin belirsizliği)² + (luteal sürenin belirsizliği)²
// Bir günün doğurgan olma ihtimali, yumurtlamanın o gün ile 5 gün sonrası arasına düşme ihtimalidir:
//   P(d) = Φ((d + 5,5 − μ)/σ) − Φ((d − 0,5 − μ)/σ)
// İki kademe gösterilir: ihtimal %50 ve üstü "yüksek", %5 ve üstü "olası".
// 0.11.0'a kadar pencere hep 7 gündü (yumurtlama −5 … +1). Belirsizlik hesaba katılmadığı için simülasyonda
// gerçek doğurgan günlerin %24-48'i pencerenin dışında kalıyordu. Yeni pencerede %0,2-3,2 (README'deki tablo).
export const FERTILE_P = Object.freeze({ high: 0.5, possible: 0.05 });
export function fertileProb(d, mu, sd) {
  return normCdf((d + 5.5 - mu) / sd) - normCdf((d - 0.5 - mu) / sd);
}
function fertileSpan(mu, sd, p) {
  let from = null, to = null;
  for (let d = Math.floor(mu - 6 - 5 * sd); d <= Math.ceil(mu + 1 + 5 * sd); d++) {
    if (fertileProb(d, mu, sd) >= p) { if (from === null) from = d; to = d; }
  }
  return from === null ? null : { from, to };
}

// Bir döngü başlangıcından itibaren o döngünün tahmini takvimi.
// half: regl aralığının yarı genişliği (seçili seviyede), sdNext: sonraki regl tahmininin standart sapması.
function cycleWindow(startNum, length, half, cfg, periodLen, sdNext, z) {
  const next = startNum + length;
  const ov = next - cfg.lutealLength;
  const sdOv = Math.hypot(sdNext, cfg.lutealSd);
  const hi = fertileSpan(ov, sdOv, FERTILE_P.high);
  const lo = fertileSpan(ov, sdOv, FERTILE_P.possible) || { from: ov - 5, to: ov };
  return {
    start: startNum,
    periodEnd: startNum + periodLen - 1,
    next,
    nextFrom: next - half,
    nextTo: next + half,
    ovulation: ov,
    // 0.11.0'a kadar √(yarı genişlik² + luteal sapma²) idi: aralık ile standart sapma toplanıyordu.
    ovulationHalf: halfFor(sdOv, z),
    ovulationSd: sdOv,
    fertileFrom: lo.from,
    fertileTo: lo.to,
    // Hiçbir günün ihtimali %50'ye ulaşmıyorsa (çok düzensiz döngü) yüksek kademe boştur
    fertileHighFrom: hi ? hi.from : null,
    fertileHighTo: hi ? hi.to : null,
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
// Doruk gün (Billings): en doğurgan kalitedeki akıntının son günü. Ardından 5 gün içinde
// daha düşük en az 3 kayıt gelirse doğrulanır ("doruk + 3").
// Bazı kadınlarda en doğurgan akıntı yumurta akı gibi görünmez, kaygan ve kremsi kalır.
// O döngüde hiç 3 puan yoksa en yüksek puanlı (2, kremsi) son gün "olası doruk" sayılır.
// Olası doruk daha az kesindir: aralıklar 1 gün geniş tutulur, kişisel luteal süre öğrenilirken kullanılmaz.
// Regl sonrasındaki erken kremsi günler yanıltmasın diye olası doruk en erken döngünün 9. günü olabilir
// (Bull 2019: folikül evresi %95 aralığı 10-30 gün).
const PROBABLE_MIN_DAY = 9;
// Doruk ile yumurtlama arasındaki farkın standart sapması. ±1 gün %58 ve ±2 gün %84 oranlarına
// uyan normal dağılımın sapması yaklaşık 1,8 gün.
const PEAK_OV_SD = 1.8;
export function findPeak(map, from, to) {
  const scan = (level, minDay) => {
    let day = null;
    for (let n = from + minDay - 1; n <= to; n++) {
      const d = map.get(n);
      if (d && d.mucus === level) day = n;
    }
    if (day === null) return null;
    let lower = 0;
    for (let n = day + 1; n <= Math.min(to, day + 5); n++) {
      const d = map.get(n);
      if (d && typeof d.mucus === 'number' && d.mucus < level) lower++;
    }
    return { day, confirmed: lower >= 3, probable: level < 3 };
  };
  return scan(3, 1) || scan(2, PROBABLE_MIN_DAY);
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
      cycles[i].peakProbable = pk.probable;
      const lut = ps[i + 1].s - pk.day;
      if (lut >= 7 && lut <= 19 && !pk.probable) cycles[i].luteal = lut;
    }
  }
  const luteals = cycles.filter((c) => c.luteal).map((c) => c.luteal).slice(-cfg.maxCycles);
  // Tek bir ölçüm gürültülü olabilir. Kişisel değere en az 2 döngüden sonra geçilir.
  const learned = luteals.length >= 2;
  const luteal = learned ? Math.round(median(luteals)) : cfg.lutealLength;
  const lutealSd = learned && luteals.length >= 3 ? Math.max(1, stdev(luteals)) : cfg.lutealSd;
  const lcfg = { ...cfg, lutealLength: luteal, lutealSd };

  const allUsed = cycles.filter((c) => c.used).map((c) => c.length);
  const usedLengths = allUsed.slice(-cfg.maxCycles);
  const n = usedLengths.length;
  const sd = stdev(usedLengths);
  // Kullanıcının kendi söylediği tipik döngü (varsa) başlangıç noktasıdır. Yoksa nüfus ortalaması.
  const priorMean = Number(settings.cyclePrior || settings.cycleLength) > 0 ? Number(settings.cyclePrior || settings.cycleLength) : null;
  const lm = lengthModel(usedLengths, priorMean, allUsed.slice(-SPREAD_CYCLES));
  const level = levelOf(settings);
  let length = Math.round(lm.mean);

  // Aralığın yarı genişliği: önce modelden, yeterli geçmiş tahmin varsa gerçek hatalardan.
  let half = halfFor(lm.predSd, level.z);
  let sdEff = lm.predSd;
  let rangeSource = 'model';
  let bias = null;
  let residuals = [];
  let bt = [];
  if (settings.calibrate !== false) {
    bt = backtest(periods, settings, days);
    // Aralık sadece en az 3 döngülük veriyle yapılmış tahminlerin hatalarından kurulur.
    // İlk tahminler az veriyle yapıldığı için daha kötüdür, bugünkü durumu temsil etmez.
    const mature = bt.filter((b) => b.cyclesBefore >= 3).slice(-CONFORMAL_WINDOW);
    bias = biasOf(mature.map((b) => b.error));
    const shift = bias ? bias.shift : 0;
    length += shift;
    residuals = mature.map((b) => b.error - shift);
    if (mature.length >= CONFORMAL_MIN) {
      const errs = residuals;
      half = conformalHalf(errs, level.q);
      sdEff = (conformalHalf(errs, 0.8) + 0.5) / 1.2816;
      rangeSource = 'gecmis';
    }
    bt = withShown(bt, level);
  }
  // İsabet, o gün ekranda gerçekten gösterilen tahminle ölçülür (shown*). 0.11.0'a kadar kalibrasyonsuz
  // model aralığıyla ölçülüyordu. Düzenli döngüde ekranda %97 yazarken gösterilen aralıkların isabeti %89'du.
  const recentBt = bt.slice(-8);
  const btStats = recentBt.length ? {
    m: recentBt.length,
    mae: recentBt.reduce((a, b) => a + Math.abs(b.shownError ?? b.error), 0) / recentBt.length,
    bias: recentBt.reduce((a, b) => a + (b.shownError ?? b.error), 0) / recentBt.length,
    hits: recentBt.filter((b) => b.shownHit ?? b.inRange).length,
  } : null;

  const ended = ps.filter((p) => p.e !== null && p.e >= p.s).map((p) => p.e - p.s + 1);
  const periodLen = ended.length ? Math.round(median(ended)) : cfg.periodLength;

  const last = ps[ps.length - 1];
  let w = cycleWindow(last.s, length, half, lcfg, periodLen, sdEff, level.z);
  // Sonraki regl tahmininin standart sapması (doruk gün görülürse daralır)
  let sdNow = sdEff;
  // Doruk görüldüyse sonraki reglin gün gün dağılımı (gecikme hesabında da kullanılır)
  let peakMass = null;
  let confidence = confidenceLabel(n, sd);
  let ovulationSource = 'takvim';
  let ovulationConfidence = 'dusuk';

  // Bu döngüde akıntı sinyalleri
  const peak = today >= last.s ? findPeak(map, last.s, today) : null;
  let firstWet = null;
  for (let k = last.s; k <= today; k++) {
    const d = map.get(k);
    // Billings: kuru günlerden sonraki ilk değişim (yapışkan dahil) olası doğurgan dönemi açar.
    // 0.12.0'a kadar sadece kremsi ve üstü sayılıyordu.
    if (d && d.mucus >= 1) { firstWet = k; break; }
  }

  if (peak && peak.confirmed) {
    // Doruk gün yumurtlamaya yakındır ama aynı gün değildir. LH ölçümüyle karşılaştırmada doruk, yumurtlamaya
    // ±1 gün içinde %58, ±2 gün içinde %84 oranında denk geliyor. Olası doruk (kremsi) 1 gün daha belirsiz sayılır.
    const extra = peak.probable ? 1 : 0;
    // Takvim doruğun rakibi değil, ön bilgisidir. Doruk takvimle uyumluysa ikisi birleşir. Çok uzaksa bu döngü
    // olağan dışı sayılır ve tahmin doruğu izler (peakPosterior).
    const post = peakPosterior({ calNext: w.next, sdCal: sdEff, peakDay: peak.day, luteal, lutealSd, nLut: learned ? luteals.length : 0, sdPeak: PEAK_OV_SD + extra });
    const S = massSummary(post.mass, peak.day + 5, peak.day + 45, level.q);
    const next = S.mode;
    sdNow = post.sd;
    peakMass = post.mass;
    w = {
      ...w,
      next,
      nextFrom: S.from,
      nextTo: S.to,
      ovulation: peak.day,
      // Standart %80 seviyede ±2 gün (%84), dar seviyede ±1 gün (%58)
      ovulationHalf: (level === RANGE_LEVELS.dar ? 1 : 2) + extra,
      ovulationSd: PEAK_OV_SD + extra,
      // Billings: doğurgan dönem akıntı değişince açılır, doruktan sonraki 3. günün sonunda kapanır.
      // Doruk yumurtlamadan 2 gün sonra da olabildiği için pencere 7 gün geriye uzanır.
      fertileFrom: Math.min(peak.day - 7, firstWet ?? Infinity),
      fertileTo: peak.day + 3 + extra,
      fertileHighFrom: peak.day - 5,
      fertileHighTo: peak.day,
    };
    ovulationSource = peak.probable ? 'akinti-olasi' : 'akinti';
    ovulationConfidence = peak.probable ? 'dusuk' : 'orta';
    confidence = !peak.probable && learned && lutealSd <= 1.5 ? 'yuksek' : 'orta';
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
  // En olası günün kendisi henüz gecikme değildir. 0.12.0'a kadar o gün "Regl gecikti" yazıyordu.
  else if (today <= w.next) phase = 'luteal';
  else phase = 'gecikmis';

  const lateDays = today >= w.next ? today - w.next : 0;
  // Döngü normalin 1,7 katını geçtiyse büyük ihtimalle bir regl girilmemiştir.
  const missingSuspected = cycleDay > Math.round(1.7 * length);

  // En olası gün geçti ve regl başlamadı: güncel tahmin
  let late = null;
  if (today > w.next && !missingSuspected) {
    // Doruk görüldüyse aynı birleşik dağılım bugünden itibaren yeniden normalleştirilir
    late = peakMass ? lateFromMass(peakMass, today, level) : lateUpdate(w.next, Math.max(0.8, sdNow), today, level, residuals);
  }

  // Sonraki döngüler: her döngü kendi belirsizliğini ekler. k. döngünün sonu için
  // σ² = σ(şimdiki)² + (k + 1)·σ(döngü)². 0.11.0'a kadar ilk gelecek döngü şimdikiyle aynı genişlikteydi.
  const upcoming = [];
  let s = late ? late.mode : w.next;
  for (let k = 0; k < 3; k++) {
    const sdK = Math.sqrt(sdNow ** 2 + (k + 1) * sdEff ** 2);
    upcoming.push(cycleWindow(s, length, halfFor(sdK, level.z), lcfg, periodLen, sdK, level.z));
    s += length;
  }

  // Bugün doğurgan mı: yüksek, olası ya da değil. Takvime dayanıyorsa ihtimali de verilir.
  const inHigh = w.fertileHighFrom !== null && today >= w.fertileHighFrom && today <= w.fertileHighTo;
  const inWindow = today >= w.fertileFrom && today <= w.fertileTo;
  const fertile = {
    level: inHigh || (todayLog && todayLog.mucus === 3 && !(peak && peak.confirmed)) ? 'yuksek' : inWindow || fertileSign ? 'olasi' : null,
    p: peak && peak.confirmed ? null : Math.round(100 * fertileProb(today, w.ovulation, w.ovulationSd)) / 100,
  };

  return {
    state: 'tamam',
    today,
    cycleDay,
    cycleLength: length,
    periodLength: periodLen,
    phase,
    inFertile: fertile.level !== null,
    fertile,
    fertileSign: !!fertileSign,
    lateDays,
    withinRange: today <= w.nextTo,
    missingSuspected,
    current: w,
    late,
    upcoming,
    peak: peak ? { date: fromDayNum(peak.day), confirmed: peak.confirmed, probable: peak.probable } : null,
    luteal: { days: luteal, learned, samples: luteals.length },
    stats: {
      usedCycles: n,
      stdev: sd,
      personalWeight: lm.weight,
      rangeSource,
      rangeLevel: level === RANGE_LEVELS.dar ? 'dar' : 'standart',
      bias,
      backtest: btStats,
      confidence,
      ovulationConfidence,
      ovulationSource,
    },
    cycles,
    backtest: bt,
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
