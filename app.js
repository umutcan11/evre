import { predict, analyzeCycles, toDayNum, fromDayNum, todayNum, median, DAY_MS, DEFAULTS, MUCUS_LABELS, BLEEDING_LABELS, SYMPTOMS, SEVERITY_LABELS, symptomPatterns, symptomMap } from './core.js';
import { db, inbox } from './db.js';
import { VERSION, CHANGES, newer } from './changelog.js';
import * as cloud from './cloud.js';
import * as biz from './biz.js';
import { API_BASE } from './config.js';
import { DEFAULT_NOTIFY, pushSupported, isStandalone, serverReady, enablePush, updatePush, disablePush, markLogged, testPush, setAlerts, swVersion, pushLog } from './notify.js';
import { planAlerts, sealAlert, newAlertKey, startedMsg, peakMsg, symMsg, logMsg, logKey, periodMsg } from './alerts.js';

// ---------- durum ----------

const state = { periods: [], days: [], dayIdx: new Map(), settings: {}, readOnly: false, ownerCfg: {}, calMonth: null, sheet: null, ob: 1, obCycle: null, lastSummary: '', showAllLogs: false, bizData: null, bizFetchedAt: 0, bizBusy: false, bizErr: '', publishBusy: false };

const app = document.getElementById('app');
const nav = document.getElementById('nav');
const sheetRoot = document.getElementById('sheet');

// ---------- biçimlendirme ----------

const tr = (opts) => new Intl.DateTimeFormat('tr-TR', { timeZone: 'UTC', ...opts });
const F = {
  dm: tr({ day: 'numeric', month: 'long' }),
  dms: tr({ day: 'numeric', month: 'short' }),
  dmy: tr({ day: 'numeric', month: 'short', year: 'numeric' }),
  wd: tr({ weekday: 'long', day: 'numeric', month: 'long' }),
  wds: tr({ weekday: 'short' }),
  my: tr({ month: 'long', year: 'numeric' }),
};
const d2 = (n) => new Date(n * DAY_MS);
const dm = (n) => F.dm.format(d2(n));
const dms = (n) => F.dms.format(d2(n));
const sameMonth = (a, b) => d2(a).getUTCMonth() === d2(b).getUTCMonth();
const range = (a, b) => (a === b ? dm(a) : sameMonth(a, b) ? `${d2(a).getUTCDate()}–${dm(b)}` : `${dms(a)} – ${dms(b)}`);
const shortStart = (iso, today) => {
  const n = toDayNum(iso);
  return d2(n).getUTCFullYear() === d2(today).getUTCFullYear() ? dms(n) : F.dmy.format(d2(n));
};
function rel(n, today) {
  const k = n - today;
  if (k === 0) return 'bugün';
  if (k === 1) return 'yarın';
  if (k === -1) return 'dün';
  return k > 0 ? `${k} gün sonra` : `${-k} gün önce`;
}

const PHASE = { regl: 'Regl dönemi', folikuler: 'Foliküler evre', luteal: 'Luteal evre', gecikmis: 'Regl gecikti', gelecek: 'Kayıt gelecekte' };
const CONF = { dusuk: 'düşük güven', orta: 'orta güven', yuksek: 'yüksek güven' };
const DOT = { regl: '#E0725A', folikuler: '#7E74C9', dogurgan: '#5CC5AE', olasi: '#3B8B7C', luteal: '#A99CF0', gec: '#F0BE7A' };

// Partner Takvim'i: sahibin paylaştığı geçmiş, aynı görünümlerle ama salt okunur gösterilir.
// Çizim sırasında state'in veri alanları geçici olarak sahibin verisiyle değiştirilir.
function withOwnerData(fn) {
  const h = state.bizData && state.bizData.summary && state.bizData.summary.hist;
  if (!h || !Array.isArray(h.periods) || !Array.isArray(h.days)) return null;
  const saved = { periods: state.periods, days: state.days, dayIdx: state.dayIdx, readOnly: state.readOnly, ownerCfg: state.ownerCfg };
  state.periods = h.periods.filter((p) => p && typeof p.start === 'string');
  state.days = h.days.filter((d) => d && typeof d.date === 'string');
  state.dayIdx = new Map(state.days.map((d) => [d.date, d]));
  state.readOnly = true;
  state.ownerCfg = h.cfg || {};
  try { return fn(); } finally { Object.assign(state, saved); }
}

const coreSettings = () => (state.readOnly ? { cyclePrior: Number(state.ownerCfg.cyclePrior) || null, lutealLength: Number(state.ownerCfg.lutealLength) || DEFAULTS.lutealLength, rangeLevel: state.ownerCfg.rangeLevel || 'standart' } : {
  // Kullanıcının kendi söylediği tipik döngü. Söylemediyse nüfus ortalaması kullanılır.
  cyclePrior: Number(state.settings.cycleLength) || null,
  lutealLength: Number(state.settings.lutealLength) || DEFAULTS.lutealLength,
  rangeLevel: state.settings.rangeLevel || 'standart',
});
const notifyCfg = () => ({ ...DEFAULT_NOTIFY, ...(state.settings.notify || {}) });

// ---------- ikonlar ----------

const DROP = 'M12 3.2c3.4 4.4 6 7.9 6 10.8a6 6 0 0 1-12 0c0-2.9 2.6-6.4 6-10.8z';
const svg = (inner, label) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${inner}</svg>`;
const ICON = {
  logo: (s = 30) => `<svg width="${s}" height="${s}" viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="27" fill="none" stroke="currentColor" stroke-width="7"></circle><path d="M36 9 A27 27 0 0 1 36 63 A15 27 0 0 0 36 9 Z" fill="#7E74C9"></path></svg>`,
  mucus: [
    svg('<circle cx="12" cy="12" r="7.5" stroke-dasharray="2.2 3"></circle>'),
    svg('<path d="M7 12c0-3 2-5 5-5s5 2 5 5-2 5-5 5-5-2-5-5z"></path><circle cx="10" cy="11" r="1" fill="currentColor"></circle><circle cx="13.5" cy="13.5" r="1" fill="currentColor"></circle><circle cx="14" cy="10" r=".8" fill="currentColor"></circle>'),
    svg(`<path d="${DROP}"></path><path d="M7.2 14.5c1.6 1 3.2 1 4.8 0s3.2-1 4.8 0" ></path><path d="M6.6 15.8a6 6 0 0 0 10.8 0" fill="currentColor" stroke="none" opacity=".35"></path>`),
    svg('<path d="M8 3.5c2 2.6 3.4 4.6 3.4 6.3a3.4 3.4 0 0 1-6.8 0c0-1.7 1.4-3.7 3.4-6.3z" fill="currentColor" fill-opacity=".25"></path><path d="M8 13.2v2.6c0 2.6 2 3.7 4 3.7s4-1.1 4-3.7"></path><circle cx="16" cy="13.6" r="2.4" fill="currentColor" fill-opacity=".25"></circle>'),
  ],
  bleed: [
    svg(`<path d="${DROP}"></path><path d="M5 5l14 14"></path>`),
    svg('<circle cx="12" cy="13" r="2.2" fill="currentColor" stroke="none"></circle><circle cx="12" cy="13" r="6.5" stroke-dasharray="1.6 2.6"></circle>'),
    svg(`<path d="${DROP}" fill="currentColor" fill-opacity=".85" stroke="none"></path>`),
    svg('<path d="M8 5c2.4 3.1 4.2 5.6 4.2 7.6a4.2 4.2 0 0 1-8.4 0C3.8 10.6 5.6 8.1 8 5z" fill="currentColor" stroke="none"></path><path d="M16.5 7c2.2 2.9 3.8 5.2 3.8 7a3.8 3.8 0 0 1-7.6 0c0-1.8 1.6-4.1 3.8-7z" fill="currentColor" stroke="none" opacity=".75"></path>'),
    svg('<path d="M6.5 4c2 2.6 3.4 4.6 3.4 6.2a3.4 3.4 0 0 1-6.8 0c0-1.6 1.4-3.6 3.4-6.2z" fill="currentColor" stroke="none"></path><path d="M17.5 4c2 2.6 3.4 4.6 3.4 6.2a3.4 3.4 0 0 1-6.8 0c0-1.6 1.4-3.6 3.4-6.2z" fill="currentColor" stroke="none"></path><path d="M12 11.5c2 2.6 3.4 4.6 3.4 6.2a3.4 3.4 0 0 1-6.8 0c0-1.6 1.4-3.6 3.4-6.2z" fill="currentColor" stroke="none" opacity=".75"></path>'),
  ],
  biz: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"></circle><circle cx="16.5" cy="9.5" r="2.5"></circle><path d="M3.5 19.5c0-3.1 2.5-5.5 5.5-5.5s5.5 2.4 5.5 5.5M15 14.3c3 0 5.5 2 5.5 5"></path></svg>',
  check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>',
  alert: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 7v6M12 17h.01"></path></svg>',
  bugun: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle><path d="M12 4a8 8 0 0 1 0 16a4 8 0 0 0 0-16z" fill="currentColor"></path></svg>',
  takvim: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3"></rect><path d="M4 10h16M9 3v4M15 3v4"></path></svg>',
  zil: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"></path><path d="M10 20.5a2 2 0 0 0 4 0"></path></svg>',
  ayarlar: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"></path><circle cx="16" cy="7" r="2"></circle><circle cx="10" cy="17" r="2"></circle></svg>',
};

// ---------- veri ----------

async function load() {
  const [periods, days, settings] = await Promise.all([db.periods(), db.days(), db.settings()]);
  state.periods = periods;
  state.days = days;
  state.dayIdx = new Map(days.map((d) => [d.date, d]));
  state.settings = settings;
  state.inbox = await inbox.list();
  if (settings.onboarded) scheduleBackup();
}

// ---------- şifreli bulut yedeği ----------

let backupTimer = null;
let backupBusy = false;
function scheduleBackup(force) {
  const c = state.settings.cloud;
  if (!c || !c.on || !c.code || !serverReady()) return;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => runBackup(force), force ? 0 : 2500);
}
async function runBackup(force) {
  if (backupBusy) return;
  backupBusy = true;
  try {
    const data = await db.exportAll();
    delete data.exportedAt;
    const text = JSON.stringify(data);
    const h = await cloud.hashText(text);
    const c = state.settings.cloud;
    if (!force && h === c.lastHash) return;
    const at = await cloud.upload(c.code, text);
    await saveSettings({ cloud: { ...state.settings.cloud, lastAt: at || Date.now(), lastHash: h, err: '' } });
    if (force) toast('Yedeklendi.');
  } catch (e) {
    await saveSettings({ cloud: { ...state.settings.cloud, err: e.message || 'Yedek alınamadı.' } });
    if (force) toast(e.message || 'Yedek alınamadı.');
  } finally {
    backupBusy = false;
    if (route() === 'ayarlar' && !state.sheet) render();
  }
}
function ago(ms) {
  if (!ms) return 'henüz yok';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'az önce';
  if (m < 60) return `${m} dakika önce`;
  if (m < 24 * 60) return `${Math.round(m / 60)} saat önce`;
  return F.dmy.format(new Date(ms));
}

function applyTheme() {
  const t = state.settings.theme || 'sistem';
  document.documentElement.dataset.theme = t;
  const dark = t === 'koyu' || (t === 'sistem' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.setAttribute('content', dark ? '#13112A' : '#F1F0F6'); m.removeAttribute('media'); });
}

async function saveSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  await db.saveSettings(state.settings);
}

// undo verilirse yanında "Geri al" düğmesi çıkar ve 6 saniye durur
function toast(msg, undo) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  const span = document.createElement('span');
  span.textContent = msg;
  t.appendChild(span);
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Geri al';
    b.onclick = async () => {
      t.remove();
      try { await undo(); await load(); closeSheet(); render(); toast('Geri alındı.'); } catch (e) { console.error(e); toast('Geri alınamadı.'); }
    };
    t.appendChild(b);
  }
  document.body.appendChild(t);
  setTimeout(() => t.remove(), undo ? 6000 : 2600);
}

// Bir regl kaydını eski haline döndürmek için
const restorePeriod = (prev, currentStart) => async () => {
  if (currentStart && currentStart !== (prev && prev.start)) await db.deletePeriod(currentStart);
  if (prev) await db.savePeriod(prev);
};

const runPrediction = () => predict(state.periods, todayNum(), coreSettings(), state.days);

// ---------- ay kadranı ----------

// Döngü ay evresi gibi çizilir: regl yeni ay, yumurtlama dolunay.
function moonPath(f, waxing, r) {
  const rx = Math.max(0.01, Math.abs(1 - 2 * f)) * r;
  const outer = waxing ? 1 : 0;
  const term = waxing ? (f < 0.5 ? 0 : 1) : (f < 0.5 ? 1 : 0);
  return `M 0 ${-r} A ${r} ${r} 0 0 ${outer} 0 ${r} A ${rx.toFixed(2)} ${r} 0 0 ${term} 0 ${-r} Z`;
}

function starsSvg() {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let out = '';
  for (let i = 0; i < 38; i++) {
    out += `<circle cx="${(rnd() * 100).toFixed(1)}%" cy="${(rnd() * 100).toFixed(1)}%" r="${(0.4 + rnd() * 1.1).toFixed(2)}" fill="#fff" opacity="${(0.15 + rnd() * 0.5).toFixed(2)}"></circle>`;
  }
  return `<svg class="stars" aria-hidden="true">${out}</svg>`;
}

function phaseOfDay(d, r) {
  const c = r.current;
  const fF = c.fertileFrom - c.start + 1;
  const fT = c.fertileTo - c.start + 1;
  if (d > r.cycleLength) return 'gec';
  if (d <= r.periodLength) return 'regl';
  // Eski özetlerde yüksek kademe alanı hiç yok: bütün pencere doğurgan gösterilir
  if (c.fertileHighFrom === undefined) { if (d >= fF && d <= fT) return 'dogurgan'; }
  else if (c.fertileHighFrom !== null && d >= c.fertileHighFrom - c.start + 1 && d <= c.fertileHighTo - c.start + 1) return 'dogurgan';
  if (d >= fF && d <= fT) return 'olasi';
  return d < fF ? 'folikuler' : 'luteal';
}

function dialSvg(r) {
  const S = 300, C = S / 2, R = 128, moonR = 60;
  if (!r || r.state !== 'tamam') {
    return `<svg viewBox="0 0 ${S} ${S}" aria-hidden="true">
      <circle cx="${C}" cy="${C}" r="${R}" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="1.5" stroke-dasharray="2 7"></circle>
      <circle cx="${C}" cy="${C}" r="${moonR}" fill="rgba(255,255,255,.07)"></circle></svg>`;
  }
  const T = Math.max(r.cycleLength, r.cycleDay);
  const ovD = Math.min(T - 1, Math.max(2, r.current.ovulation - r.current.start + 1));
  const day = Math.min(r.cycleDay, T);
  const theta = day <= ovD ? Math.PI * (day - 0.5) / ovD : Math.PI + Math.PI * (day - ovD) / (T - ovD + 0.5);
  const f = (1 - Math.cos(theta)) / 2;
  const waxing = theta < Math.PI;

  const dots = [];
  for (let d = 1; d <= T; d++) {
    const a = ((d - 0.5) / T) * 2 * Math.PI;
    const x = (C + R * Math.sin(a)).toFixed(1);
    const y = (C - R * Math.cos(a)).toFixed(1);
    const ph = phaseOfDay(d, r);
    const past = d < day;
    if (d === day) continue;
    if (d === ovD) {
      dots.push(`<circle cx="${x}" cy="${y}" r="8.5" fill="none" stroke="${DOT.dogurgan}" stroke-width="2" opacity="${past ? 1 : 0.8}"></circle>`);
    }
    dots.push(`<circle cx="${x}" cy="${y}" r="${d === ovD ? 4.5 : 5}" fill="${DOT[ph]}" opacity="${past ? 1 : 0.42}"></circle>`);
  }
  const ta = ((day - 0.5) / T) * 2 * Math.PI;
  const tx = (C + R * Math.sin(ta)).toFixed(1);
  const ty = (C - R * Math.cos(ta)).toFixed(1);
  const label = `${T} günlük döngünün ${r.cycleDay}. günü, ${PHASE[r.phase].toLowerCase()}`;
  return `<svg viewBox="0 0 ${S} ${S}" role="img" aria-label="${label}">
    <defs><radialGradient id="glow"><stop offset="0" stop-color="#F1E6C8" stop-opacity=".32"></stop><stop offset="1" stop-color="#F1E6C8" stop-opacity="0"></stop></radialGradient></defs>
    <circle cx="${C}" cy="${C}" r="${moonR + 46}" fill="url(#glow)" opacity="${(0.25 + 0.75 * f).toFixed(2)}"></circle>
    <g transform="translate(${C} ${C})">
      <circle r="${moonR}" fill="rgba(255,255,255,.08)"></circle>
      <path d="${moonPath(f, waxing, moonR)}" fill="#F1E6C8"></path>
    </g>
    ${dots.join('')}
    <circle cx="${tx}" cy="${ty}" r="15" fill="rgba(255,255,255,.18)"></circle>
    <circle cx="${tx}" cy="${ty}" r="9" fill="#fff"></circle>
  </svg>`;
}

// ---------- hormon grafiği (tipik seyir, ölçüm değil) ----------

function hormoneSvg(r) {
  const c = r.current;
  const T = Math.max(r.cycleLength, r.cycleDay);
  const ov = c.ovulation - c.start + 1;
  const W = 320, H = 104;
  const x = (d) => ((d - 1) / (T - 1)) * W;
  const y = (v) => H - 6 - v * (H - 16);
  const g = (d, m, s) => Math.exp(-((d - m) ** 2) / (2 * s * s));
  const sig = (d) => 1 / (1 + Math.exp(-(d - ov) * 1.5));
  const series = [
    ['var(--lavanta)', '', (d) => 0.1 + 0.82 * g(d, ov - 1, 2.6) + 0.36 * g(d, ov + 7, 4)],
    ['var(--deniz)', '', (d) => 0.04 + 0.92 * g(d, ov - 0.5, 0.9)],
    ['var(--kil)', '5 4', (d) => 0.03 + 0.85 * g(d, ov + 7, 3.6) * sig(d)],
  ];
  const lines = series.map(([col, dash, fn]) => {
    const pts = [];
    for (let d = 1; d <= T; d += 0.25) pts.push(`${x(d).toFixed(1)},${y(fn(d)).toFixed(1)}`);
    return `<polyline points="${pts.join(' ')}" fill="none" style="stroke:${col}" stroke-width="2.5" ${dash ? `stroke-dasharray="${dash}"` : ''}></polyline>`;
  }).join('');
  const todayX = x(Math.min(r.cycleDay, T));
  return `<svg viewBox="0 0 ${W} ${H + 16}" style="width:100%;height:auto" role="img" aria-label="Tipik hormon seyri: östrojen yumurtlamadan hemen önce, LH yumurtlama sırasında, progesteron yumurtlamadan yaklaşık bir hafta sonra zirve yapar.">
    <line x1="0" y1="${H}" x2="${W}" y2="${H}" style="stroke:var(--cizgi)"></line>
    ${lines}
    <line x1="${todayX}" y1="0" x2="${todayX}" y2="${H}" style="stroke:var(--murekkep)" stroke-width="1.5" stroke-dasharray="2 3"></line>
    <text x="${Math.min(W - 18, Math.max(18, todayX))}" y="${H + 13}" text-anchor="middle" font-size="10.5" style="fill:var(--murekkep)" font-family="Figtree, sans-serif">bugün</text>
  </svg>`;
}

function hormoneText(r) {
  switch (r.phase) {
    case 'regl': return 'Östrojen ve progesteron en düşük seviyede. Rahim iç zarı dökülüyor. Bu sırada yumurtalıkta yeni bir folikül büyümeye başlar.';
    case 'folikuler': return (r.fertile ? r.fertile.level === 'yuksek' : r.inFertile)
      ? 'Östrojen zirveye yaklaşıyor. Yumurtlamadan 1–2 gün önce LH ani bir zirve yapar ve yumurtayı serbest bırakır.'
      : 'Östrojen yükseliyor ve bir folikül olgunlaşıyor. Döngü uzunluğundaki farkların çoğu bu evreden gelir.';
    case 'luteal': return 'Yumurtlamadan sonra progesteron yükselir, akıntı azalır ve sabah sıcaklığı biraz artar. Gebelik olmazsa iki hormon da düşer ve regl başlar.';
    case 'gecikmis': return 'Progesteron düşmeden regl başlamaz. Gecikmelerin çoğu yumurtlamanın geç olmasından kaynaklanır.';
    default: return '';
  }
}

// ---------- gün işaretleri ----------

function dayMarks(r) {
  const marks = new Map();
  const set = (n, cls) => { if (!marks.has(n)) marks.set(n, cls); };
  const ps = analyzeCycles(state.periods).periods;
  const pl = r && r.state === 'tamam' ? r.periodLength : DEFAULTS.periodLength;
  for (const p of ps) {
    if (p.e !== null) for (let n = p.s; n <= p.e; n++) set(n, 'm-period');
    else { set(p.s, 'm-period'); for (let n = p.s + 1; n < p.s + pl; n++) set(n, 'm-period-assumed'); }
  }
  // Kanama girilen günler de regl gibi işaretlenir
  for (const d of state.days) if (d.bleeding >= 2) set(toDayNum(d.date), 'm-period');
  if (!r || r.state !== 'tamam') return marks;
  const wins = [r.current, ...r.upcoming];
  // Regl gecikmişse eski aralık değil, bugünden başlayan güncel tahmin işaretlenir
  const preds = r.late ? [{ next: r.late.mode, nextFrom: r.late.from, nextTo: r.late.to }, ...r.upcoming] : wins;
  for (const w of preds) {
    set(w.next, 'm-pred-peak');
    for (let n = w.nextFrom; n <= w.nextTo; n++) set(n, 'm-pred');
  }
  for (const w of wins) {
    set(w.ovulation, 'm-ov');
    const hi = (n) => w.fertileHighFrom !== null && n >= w.fertileHighFrom && n <= w.fertileHighTo;
    for (let n = w.fertileFrom; n <= w.fertileTo; n++) set(n, hi(n) ? 'm-fertile' : 'm-fertile-maybe');
  }
  return marks;
}

// ---------- ekran parçaları ----------

function renderNav(route) {
  if (route === null) { nav.innerHTML = ''; return; }
  const item = (r, label, icon, dot) => `<a href="#/${r}" ${route === r ? 'aria-current="page"' : ''}>${icon}<span>${label}</span>${dot ? '<i class="ndot" aria-label="yeni not"></i>' : ''}</a>`;
  const unread = unreadNotes() > 0;
  nav.innerHTML = isPartner()
    ? `<div class="nav-inner">${item('', 'Bugün', ICON.bugun)}${item('takvim', 'Takvim', ICON.takvim)}${item('biz', 'Notlar', ICON.biz, unread)}${item('ayarlar', 'Ayarlar', ICON.ayarlar)}</div>`
    : `<div class="nav-inner">${item('', 'Bugün', ICON.bugun)}${item('takvim', 'Takvim', ICON.takvim)}${item('biz', 'Biz', ICON.biz, unread)}${item('ayarlar', 'Ayarlar', ICON.ayarlar)}</div>`;
}

// Bildirimler paneli: telefona gelen her bildirim (service worker kaydeder). Okunmamışlar zilde nokta olarak görünür.
const unreadInbox = () => (state.inbox || []).filter((x) => x.at > (state.settings.inboxSeen || 0)).length;
const topBar = (today) => {
  const n = unreadInbox();
  return `<header class="top"><a class="brand" href="#/" aria-label="Evre, ana sayfa">${ICON.logo(30)}<span>evre</span></a><span class="top-r"><span class="date">${F.wd.format(d2(today))}</span><a class="bell" href="#/bildirimler" aria-label="Bildirimler${n ? `, ${n} yeni` : ''}">${ICON.zil}${n ? `<i class="ndot"></i>` : ''}</a></span></header>`;
};

function viewInbox(seen) {
  const today = todayNum();
  const items = state.inbox || [];
  const hm = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const groups = [];
  for (const x of items) {
    const d = new Date(x.at);
    const n = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
    const head = n === today ? 'Bugün' : n === today - 1 ? 'Dün' : dm(n);
    if (!groups.length || groups[groups.length - 1].head !== head) groups.push({ head, rows: [] });
    groups[groups.length - 1].rows.push(`<a class="item inbox-row${x.at > seen ? ' new' : ''}" href="${esc(x.url && x.url.startsWith('./') ? x.url : './')}"><span class="t"><span>${esc(x.body)}</span><span class="xs muted">${hm.format(d)}</span></span></a>`);
  }
  const body = groups.length
    ? groups.map((g) => `<section class="section"><h3>${g.head}</h3><div class="group">${g.rows.join('')}</div></section>`).join('')
    : `<p class="small muted" style="padding:16px 4px">Henüz bildirim yok. Bu telefona gelen her bildirim burada listelenir${isPartner() ? ': regl, doğurgan günler, kayıtlar ve notlar' : ''}.</p>`;
  return `${topBar(today)}<h2 class="inbox-h">Bildirimler</h2>${body}${items.length ? '<button class="btn link" data-act="inbox-clear">Listeyi temizle</button>' : ''}<p class="xs muted" style="padding:10px 6px">Liste bu telefonda tutulur, son 300 bildirim. Bu sürümden önce gelenler görünmez.</p>`;
}

// En olası gün geçti, regl başlamadı: koşullu olasılıkla güncellenmiş tahmin
const pct = (x) => `%${Math.round(100 * x)}`;
function lateLines(late, head, today) {
  return `<span class="hero-next">${head}</span>
    <span class="hero-next" style="font-size:15px">Güncel tahmin <b>${late.from === late.to ? dm(late.from) : range(late.from, late.to)}</b></span>
    <span class="xs" style="color:#BDB5E8">Bugün başlama ihtimali ${pct(late.pToday)}, 3 gün içinde ${pct(late.p3)}</span>`;
}

// Takvime dayanıyorsa bugünün doğurganlık ihtimali yazılır. Akıntıya dayanıyorsa kademe yazılır.
function fertilePillText(r, today) {
  const c = r.current;
  if (r.fertileSign && !(today >= c.fertileFrom && today <= c.fertileTo)) return 'Doğurgan belirti';
  // Pencere akıntı yüzünden erken açıldıysa takvim ihtimali düşük kalır, o zaman yüzde yazılmaz
  if (r.fertile && r.fertile.p !== null && r.fertile.p >= 0.05 && !r.fertileSign) return `Doğurganlık ihtimali ${pct(r.fertile.p)}`;
  return r.fertile && r.fertile.level === 'olasi' ? 'Doğurgan olabilir' : 'Doğurgan günler';
}

function heroHtml(r, today) {
  if (r.state !== 'tamam') {
    return `<section class="hero">${starsSvg()}
      <div class="dial">${dialSvg(null)}</div>
      <div class="hero-text"><span class="hero-day">Hoş geldin</span><span class="hero-phase">Son reglinin başladığı günü gir, tahminler oradan başlar.</span></div>
      <div class="hero-actions"><button class="btn moon" data-act="open-start">Regl başladı</button></div></section>`;
  }
  const c = r.current;
  const lastP = state.periods.slice().sort((a, b) => (a.start < b.start ? 1 : -1))[0];
  const canEnd = r.phase === 'regl' && lastP && !lastP.end;
  let next;
  if (r.late) {
    next = lateLines(r.late, r.withinRange ? 'Henüz başlamadı' : `Regl <b>${r.lateDays} gün</b> gecikti`, today);
  } else if (r.phase === 'gecikmis') {
    next = `<span class="hero-next">Regl bugün bekleniyordu</span>`;
  } else {
    next = `<span class="hero-next">Sonraki regl <b>${range(c.nextFrom, c.nextTo)}</b></span>
      <span class="xs" style="color:#BDB5E8">En olası ${dm(c.next)}, ${rel(c.next, today)}</span>`;
  }
  const ovPast = today > c.ovulation + 1;
  const ovLine = r.stats.ovulationSource === 'akinti'
    ? `Yumurtlama ${dm(c.ovulation)} ±${c.ovulationHalf} gün, akıntıya göre`
    : r.stats.ovulationSource === 'akinti-olasi'
      ? `Yumurtlama ${dm(c.ovulation)} ±${c.ovulationHalf} gün, kremsi akıntıya göre`
      : `Yumurtlama ${ovPast ? 'büyük ihtimalle geçti' : `tahmini ${dm(c.ovulation)}, ±${c.ovulationHalf} gün`}`;
  next += `<span class="hero-ov">${ovLine}</span>`;
  const pills = [];
  const fz = r.fertile || { level: r.inFertile ? 'yuksek' : null, p: null };
  if (fz.level) pills.push(`<span class="pill fertile${fz.level === 'yuksek' ? '' : ' maybe'}">${fertilePillText(r, today)}</span>`);
  if (r.phase === 'gecikmis' && !r.withinRange) pills.push('<span class="pill late">Beklenen aralığın dışında</span>');
  return `<section class="hero" aria-label="Döngü durumu">${starsSvg()}
    <div class="dial">${dialSvg(r)}</div>
    <div class="hero-text">
      <span class="hero-day">${r.cycleDay}. gün</span>
      <span class="hero-phase">${PHASE[r.phase]}</span>
      ${pills.length ? `<div class="row" style="justify-content:center;flex-wrap:wrap;margin-top:4px">${pills.join('')}</div>` : ''}
      ${next}
    </div>
    <div class="hero-actions">
      <button class="btn moon" data-act="open-start">Regl başladı</button>
      ${canEnd ? '<button class="btn ghost-dark" data-act="open-end">Regl bitti</button>' : ''}
    </div>
  </section>`;
}

function stripHtml(r, today) {
  const marks = dayMarks(r);
  const out = [];
  for (let n = today - 10; n <= today + 10; n++) {
    const iso = fromDayNum(n);
    const cls = marks.get(n) || '';
    const logged = state.dayIdx.has(iso);
    const wn = n === today ? 'Bugün' : F.wds.format(d2(n));
    out.push(`<button class="wd ${n === today ? 'today' : ''} ${logged ? 'logged' : ''}" data-act="day" data-n="${n}" aria-label="${F.wd.format(d2(n))}">
      <span class="wn">${wn}</span><span class="dn ${cls}">${d2(n).getUTCDate()}</span><span class="dot"></span></button>`);
  }
  return `<div class="strip" id="strip" aria-label="Önceki ve sonraki günler">${out.join('')}</div>`;
}

function chipsHtml(iso, log) {
  const mucus = log && typeof log.mucus === 'number' ? log.mucus : null;
  const bleed = log && typeof log.bleeding === 'number' ? log.bleeding : null;
  const m = MUCUS_LABELS.map((l, i) => `<button class="chip-btn mucus" data-act="log" data-f="mucus" data-v="${i}" data-date="${iso}" aria-pressed="${mucus === i}">${ICON.mucus[i]}<span>${l}</span></button>`).join('');
  const b = BLEEDING_LABELS.map((l, i) => `<button class="chip-btn bleed" data-act="log" data-f="bleeding" data-v="${i}" data-date="${iso}" aria-pressed="${bleed === i}">${ICON.bleed[i]}<span>${l}</span></button>`).join('');
  return `<div class="log-group"><h3>Akıntı</h3><div class="chips c4" role="group" aria-label="Akıntı">${m}</div>
      <span class="xs muted">Gün içinde gördüğün en kaygan kıvamı seç. Doruk günü bulmak için en önemli bilgi bu.</span></div>
    <div class="log-group"><h3>Kanama</h3><div class="chips c5" role="group" aria-label="Kanama">${b}</div>
      <span class="xs muted">Yanlış seçtiysen doğrusuna dokun. Seçili olana tekrar dokunursan kaldırılır.</span></div>
    ${symChipsHtml(iso, log)}`;
}

function symChipsHtml(iso, log) {
  const sym = log && log.sym ? log.sym : null;
  const lv = (v) => `<span class="lv" aria-hidden="true">${[1, 2, 3].map((k) => `<i class="${v >= k ? 'on' : ''}"></i>`).join('')}</span>`;
  const btns = SYMPTOMS.map(([k, label]) => {
    const v = (sym && sym[k]) || 0;
    return `<button class="sym-btn" data-act="sym" data-k="${k}" data-date="${iso}" aria-pressed="${v > 0}" aria-label="${label}: ${SEVERITY_LABELS[v].toLowerCase()}">${label}${lv(v)}</button>`;
  }).join('');
  const none = !!sym && Object.keys(sym).length === 0;
  return `<div class="log-group"><h3>Belirtiler</h3><div class="chips sym" role="group" aria-label="Belirtiler">${btns}
      <button class="sym-btn none" data-act="sym-none" data-date="${iso}" aria-pressed="${none}">Belirti yok</button></div>
      <span class="xs muted">Dokundukça şiddet artar: hafif, orta, şiddetli. Dördüncü dokunuş kaldırır. Hiçbir şey yoksa “Belirti yok”u seç. Örüntü hesabı için o da önemli.</span></div>`;
}

function symTags(sym, tag) {
  if (!sym) return [];
  const ks = Object.keys(sym);
  if (!ks.length) return [tag('t-s', 'Belirti yok')];
  return SYMPTOMS.filter(([k]) => sym[k]).map(([k, l]) => tag('t-s', `${l} (${SEVERITY_LABELS[sym[k]].toLowerCase()})`));
}

// Örüntüyü tek cümleye çevir
function patternText(p) {
  const lead = `${p.label} son ${p.cycles} döngünün ${p.hits}’${suffix(p.hits)}`;
  if (p.when === 'regl') return `${lead} reglin ilk günlerinde belirgin arttı.`;
  return `${lead} reglden önceki günlerde belirgin arttı.${p.onset ? ` Genelde reglden ${p.onset} gün önce başlıyor.` : ''}`;
}
// Sayıdan sonra gelen Türkçe bulunma/ayrılma eki yerine iyelik: "3’ünde", "2’sinde"
function suffix(n) {
  const last = n % 10;
  const tens = n % 100 - last;
  const map = { 0: (tens ? { 10: 'unda', 20: 'sinde', 30: 'unda', 40: 'ında', 50: 'sinde', 60: 'ında', 70: 'inde', 80: 'inde', 90: 'ında' }[tens] : 'ında'), 1: 'inde', 2: 'sinde', 3: 'ünde', 4: 'ünde', 5: 'inde', 6: 'sında', 7: 'sinde', 8: 'inde', 9: 'unda' };
  return map[last];
}

function logHtml(today) {
  const iso = fromDayNum(today);
  const log = state.dayIdx.get(iso);
  return `<section class="section" aria-labelledby="log-h">
    <div class="row between"><h2 id="log-h">Bugünkü kayıt</h2>
      <span class="saved">${log ? `${ICON.check}Kaydedildi` : '<span class="muted" style="font-weight:500">Henüz girilmedi</span>'}</span></div>
    <div class="log">${chipsHtml(iso, log)}</div>
  </section>`;
}

function insightsHtml(r, today) {
  const cards = [];
  const c = r.current;
  const todayLog = state.dayIdx.get(fromDayNum(today));
  if (r.peak && r.peak.confirmed && r.stats.ovulationSource === 'akinti') {
    cards.push(['t-deniz', 'Doruk gün doğrulandı', `Akıntın ${dm(toDayNum(r.peak.date))} günü en kaygan haline ulaştı ve sonra azaldı. Yumurtlama büyük ihtimalle bu günün ±${c.ovulationHalf} gün yakınında oldu. Doğurgan dönem doruktan sonraki 3. günün sonunda kapanır. Sonraki regl tahmini buna göre güncellendi.`]);
  } else if (r.peak && r.peak.confirmed && r.stats.ovulationSource === 'akinti-olasi') {
    cards.push(['t-deniz', 'Olası doruk gün', `Bu döngüde yumurta akı kıvamı işaretlenmedi. En kaygan akıntı ${dm(toDayNum(r.peak.date))} günü kremsiydi ve sonra azaldı. Yumurtlama büyük ihtimalle o günlerde oldu, ±${c.ovulationHalf} gün. Bazı kadınlarda en doğurgan akıntı yumurta akı gibi görünmez. Kaygan ya da ıslak hissettiren günlerde “Yumurta akı gibi”yi seçmek tahmini daraltır.`]);
  } else if (todayLog && todayLog.mucus === 3) {
    cards.push(['t-deniz', 'En doğurgan işaret', 'Yumurta akı kıvamı yumurtlamanın çok yakın olduğunu gösterir. Kıvam azaldıktan 3 gün sonra doruk gün doğrulanır.']);
  } else if (r.fertileSign) {
    cards.push(['t-deniz', 'Doğurgan belirti', 'Kremsi ya da kaygan akıntı, östrojenin yükseldiğini ve doğurgan pencerenin açıldığını gösterir.']);
  }
  const left = c.next - today;
  if (r.phase !== 'gecikmis' && left >= 0 && left <= 3) {
    cards.push(['t-kil', 'Regl yaklaşıyor', `En olası gün ${dm(c.next)}, ${rel(c.next, today)}. Aralık ${range(c.nextFrom, c.nextTo)}.`]);
  }
  if (r.phase === 'gecikmis') {
    cards.push(['t-amber', r.withinRange ? 'Normal aralıkta' : 'Gecikme uzadı', r.withinRange
      ? 'Bu gecikme senin döngülerinin olağan oynama aralığında.'
      : 'Stres, hastalık, uyku ve seyahat döngüyü kaydırabilir. Hamilelik ihtimali varsa bir test kesin bilgi verir. Sık oluyorsa doktora danışmak iyi olur.']);
  }
  if (r.missingSuspected) {
    cards.push(['t-amber', 'Bir kayıt eksik olabilir', `Son reglden bu yana ${r.cycleDay} gün geçti. Arada bir regli girmeyi unuttuysan takvimden ekleyebilirsin.`]);
  }
  if (r.luteal.learned) {
    cards.push(['t-lavanta', `Luteal süren ${r.luteal.days} gün`, `${r.luteal.samples} döngüdeki doruk günlerinden ölçüldü. Tahminler artık bu kişisel değeri kullanıyor.`]);
  }
  const b = r.stats.bias;
  if (b) {
    cards.push(['t-lavanta', b.shift > 0 ? 'Regllerin tahminden geç geliyor' : 'Regllerin tahminden erken geliyor',
      `Son ${b.cycles} tahminin ${b.same}’${suffix(b.same)} regl tahminden ${b.shift > 0 ? 'sonra' : 'önce'} başladı. Bu kadar tek yönlü bir sapmanın tesadüf olma ihtimali %5’ten az. Tahmin ${Math.abs(b.shift)} gün ${b.shift > 0 ? 'ileri' : 'geri'} alındı. Döngülerin zamanla ${b.shift > 0 ? 'uzuyor' : 'kısalıyor'} olabilir.`]);
  }
  const pats = symptomPatterns(state.periods, state.days);
  if (pats.length) {
    const once = pats.filter((p) => p.when === 'once');
    const near = r.phase !== 'gecikmis' && r.phase !== 'regl' ? once.find((p) => left >= 1 && left <= (p.onset || 3)) : null;
    if (near) cards.push(['t-lavanta', 'Önceki döngülerinden', `${patternText(near)} Şu an o günlere giriyorsun.`]);
    else cards.push(['t-lavanta', 'Belirti örüntüsü', `${patternText(pats[0])}${pats.length > 1 ? ` ${pats.length - 1} örüntü daha var.` : ''} Ayrıntısı Takvim’de.`]);
  }
  const cycleLogs = state.days.filter((d) => typeof d.mucus === 'number' && toDayNum(d.date) >= c.start).length;
  if (cycleLogs === 0 && (r.phase === 'folikuler' || r.phase === 'regl')) {
    cards.push(['t-lavanta', 'Akıntıyı takip et', 'Doğurgan pencere yaklaşırken akıntı değişir. Her gün bir dokunuş, yumurtlama tahminini takvim tahmininden çok daha keskin yapar.']);
  }
  if (!state.days.some((d) => d.sym) && r.cycleDay >= 3) {
    cards.push(['t-lavanta', 'Belirtileri de işaretle', 'Kramp, baş ağrısı ya da keyifsizlik gibi belirtileri her gün işaretlersen iki döngü sonra reglden önce neyin arttığını gösteririm.']);
  }
  cards.push(['t-lavanta', PHASE[r.phase], hormoneText(r)]);
  return `<section class="section" aria-labelledby="ins-h"><h2 id="ins-h">Senin için</h2>
    <div class="insights">${cards.slice(0, 4).map(([t, h, p]) => `<article class="insight ${t}"><h3>${h}</h3><p>${p}</p></article>`).join('')}</div></section>`;
}

// FIGO (2018) normal aralıkları: sıklık 24–38 gün, en kısa ile en uzun döngü farkı ≤7–9 gün, kanama ≤8 gün.
function statsHtml(r) {
  const used = r.cycles.filter((c) => c.used).slice(-6);
  if (used.length < 2) {
    return `<section class="section"><h2>Döngün</h2><div class="stats"><p class="small muted" style="padding:12px 0">İki döngü tamamlanınca burada döngü uzunluğunun, düzeninin ve regl süresinin normal aralıkta olup olmadığını göreceksin.</p></div></section>`;
  }
  const lens = used.map((c) => c.length);
  const spread = Math.max(...lens) - Math.min(...lens);
  const ended = state.periods.filter((p) => p.end).map((p) => toDayNum(p.end) - toDayNum(p.start) + 1);
  const ok = (t) => `<span class="badge ok">${ICON.check}${t}</span>`;
  const warn = (t) => `<span class="badge warn">${ICON.alert}${t}</span>`;
  const rows = [
    ['Döngü uzunluğu', 'normal aralık 24–38 gün', `${r.cycleLength} gün`, r.cycleLength >= 24 && r.cycleLength <= 38 ? ok('Normal') : warn('Aralık dışı')],
    ['Düzen', 'en kısa ile en uzun arası fark', `${spread} gün`, spread <= 7 ? ok('Düzenli') : spread <= 9 ? warn('Sınırda') : warn('Düzensiz')],
  ];
  if (ended.length) {
    const pl = Math.round(median(ended));
    rows.push(['Regl süresi', 'normal aralık en fazla 8 gün', `${pl} gün`, pl <= 8 ? ok('Normal') : warn('Uzun')]);
  }
  const bt = r.stats.backtest;
  if (bt && bt.m >= 2) {
    const mae = bt.mae < 0.5 ? 'tam' : `±${bt.mae.toFixed(1).replace('.', ',')} gün`;
    rows.push(['Tahmin isabeti', `son ${bt.m} tahminin ortalama sapması`, mae, bt.hits / bt.m >= 0.7 ? ok(`${bt.hits}/${bt.m} aralıkta`) : warn(`${bt.hits}/${bt.m} aralıkta`)]);
  }
  const maxL = Math.max(45, ...lens, r.cycleDay);
  const h = (v) => `${(v / maxL) * 100}%`;
  const bars = used.map((c) => `<div class="b ${c.length < 24 || c.length > 38 ? 'out' : ''}"><span>${c.length}</span><i style="height:${h(c.length)}"></i></div>`).join('')
    + `<div class="b now"><span>${r.cycleDay}</span><i style="height:${h(r.cycleDay)}"></i></div>`;
  return `<section class="section" aria-labelledby="st-h"><h2 id="st-h">Döngün</h2>
    <div class="stats">
      ${rows.map(([a, b, v, s]) => `<div class="stat"><div class="lbl"><span>${a}</span><span class="xs muted">${b}</span></div><span class="val">${v}</span>${s}</div>`).join('')}
      <div class="bars" role="img" aria-label="Son döngü uzunlukları: ${lens.join(', ')} gün. Şu anki döngü ${r.cycleDay}. gününde.">
        <div class="band" style="bottom:calc(${h(24)} - 18px);height:calc(${h(38)} - ${h(24)})"></div>${bars}</div>
      <p class="xs muted" style="padding-top:8px">Yeşil bant 24–38 gün. Normal aralıklar FIGO'nun (Uluslararası Jinekoloji ve Obstetrik Federasyonu) tanımlarına göre. Taralı sütun şu anki döngü.</p>
    </div></section>`;
}

function hormonesHtml(r) {
  return `<section class="hormones" aria-labelledby="ho-h">
    <div class="row between"><h2 id="ho-h">Hormonlar</h2><span class="xs muted">tipik seyir, ölçüm değil</span></div>
    ${hormoneSvg(r)}
    <div class="row xs muted" style="flex-wrap:wrap;gap:14px">
      <span class="key"><i class="sw" style="background:var(--lavanta)"></i>Östrojen</span>
      <span class="key"><i class="sw" style="background:var(--deniz)"></i>LH</span>
      <span class="key"><i class="sw" style="background:transparent;border-top:3px dashed var(--kil);height:0"></i>Progesteron</span>
    </div></section>`;
}

// ---------- ekranlar ----------

function viewOnboarding() {
  const today = fromDayNum(todayNum());
  const steps = {
    1: `<span class="hero-day" style="font-size:34px">Evre’ye hoş geldin</span>
        <span class="hero-phase">Döngünü ay evreleri gibi izler, sonraki reglini tahmin eder. Verilerin sadece bu telefonda durur. Hesap açman gerekmez.</span>
        <div class="hero-actions" style="width:100%"><button class="btn moon" data-act="ob-next">Başla</button></div>
        ${serverReady() ? '<button class="btn link" data-act="open-restore" style="color:#CFC8F2">Yedeğim var, geri yükle</button><button class="btn link" data-act="open-join" style="color:#CFC8F2;margin-top:-12px">Partnerimin paylaşımını görmek istiyorum</button>' : ''}`,
    2: `<span class="hero-day" style="font-size:28px">Döngün genelde kaç gün sürer?</span>
        <span class="hero-phase">Bir reglin başladığı günden bir sonrakine kadar. Birkaç döngüden sonra Evre bunu kendisi hesaplar.</span>
        <div class="seg" role="group" aria-label="Döngü uzunluğu" style="justify-content:center;margin-top:10px">
          ${[24, 26, 28, 30, 32, 35].map((o) => `<button data-act="ob-cycle" data-v="${o}" aria-pressed="${state.obCycle === o}">${o} gün</button>`).join('')}
          <button data-act="ob-cycle" data-v="0" aria-pressed="${state.obCycle === 0}">Bilmiyorum</button>
        </div>
        <div class="hero-actions" style="width:100%"><button class="btn moon" data-act="ob-next" ${state.obCycle === null ? 'disabled' : ''}>Devam</button></div>`,
    3: `<span class="hero-day" style="font-size:28px">Son reglin hangi gün başladı?</span>
        <span class="hero-phase">Tam emin değilsen yaklaşık bir gün seç. Daha eskileri sonra takvimden ekleyebilirsin.</span>
        <label class="field" style="width:100%;margin-top:10px;color:#fff;text-align:left">Başlangıç günü<input type="date" id="ob-date" max="${today}" value="${today}" style="color:var(--murekkep)"></label>
        <div class="hero-actions" style="width:100%"><button class="btn moon" data-act="ob-finish">Kaydet</button></div>
        <button class="btn link" data-act="ob-skip" style="color:#CFC8F2">Hatırlamıyorum, sonra eklerim</button>`,
  };
  return `<div class="section welcome"><section class="hero">${starsSvg()}<div class="dial">${dialSvg(null)}</div>
    <div class="hero-text" style="gap:10px">${steps[state.ob]}</div></section></div>`;
}

function shareAskHtml() {
  if (legacyShare()) return `<section class="section">${legacyNoticeHtml()}</section>`;
  if (!serverReady() || isSharing() || state.settings.shareAsked) return '';
  return `<section class="group" style="padding:18px;display:flex;flex-direction:column;gap:12px" aria-labelledby="sa-h">
    <div class="row" style="gap:10px;color:var(--mor)">${ICON.biz}<h2 id="sa-h" style="font-size:19px;color:var(--murekkep)">Partnerinle paylaşmak ister misin?</h2></div>
    <p class="small muted">Partnerin kendi telefonunda döngünü, regl tahminini, doğurgan pencereni, tüm takvimini, akıntı ve belirti kayıtlarını görür. Regl yaklaşınca, başlayınca, gecikince, doğurgan pencere başlayınca ve şiddetli bir belirti girince ona da haber gider. Birbirinize not yazabilirsiniz. Her şey uçtan uca şifreli. İstediğin an kapatabilirsin.</p>
    <div class="row"><button class="btn primary" style="flex:1" data-act="share-quick">Paylaş</button><button class="btn" style="flex:1" data-act="share-later">Şimdilik hayır</button></div>
  </section>`;
}

function viewHome(r) {
  const today = todayNum();
  if (r.state !== 'tamam') {
    return `${topBar(today)}${heroHtml(r, today)}${logHtml(today)}`;
  }
  return `${topBar(today)}
    ${heroHtml(r, today)}
    ${stripHtml(r, today)}
    ${logHtml(today)}
    ${shareAskHtml()}
    ${insightsHtml(r, today)}
    ${statsHtml(r)}
    ${hormonesHtml(r)}
    <p class="note">Evre bir takip aracıdır. Yumurtlama ve doğurgan pencere tahminleri doğum kontrolü için kullanılamaz.</p>`;
}

function viewCalendar(r) {
  const today = todayNum();
  if (!state.calMonth) { const t = d2(today); state.calMonth = { y: t.getUTCFullYear(), m: t.getUTCMonth() }; }
  const { y, m } = state.calMonth;
  const first = Math.floor(Date.UTC(y, m, 1) / DAY_MS);
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const lead = (d2(first).getUTCDay() + 6) % 7;
  const marks = dayMarks(r);
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<span class="day empty" aria-hidden="true"></span>');
  for (let i = 0; i < days; i++) {
    const n = first + i;
    const logged = state.dayIdx.has(fromDayNum(n));
    cells.push(`<button class="day ${marks.get(n) || ''} ${n === today ? 'today' : ''} ${logged ? 'logged' : ''}" data-act="${state.readOnly ? 'pday' : 'day'}" data-n="${n}" aria-label="${dm(n)}">${i + 1}</button>`);
  }

  const ok = r.state === 'tamam';
  const cyc = ok ? r.cycles : [];
  const ps = analyzeCycles(state.periods).periods;
  const STATUS = {
    aykiri: (c) => `${c.length} gün, diğerlerinden çok farklı. Doğruysa hesaba katarım.`,
    olasi_eksik: (c) => `${c.length} gün, normalin yaklaşık iki katı. Arada bir regli girmeyi unutmuş olabilir misin?`,
    cok_kisa: (c) => `${c.length} gün çok kısa. Aynı regl iki kez girilmiş olabilir.`,
  };
  const maxLen = Math.max(35, ...cyc.map((c) => c.length), ok ? r.cycleDay : 0);
  const rows = [];
  // Salt okunur görünümde satırlar düğme değil
  const rowOpen = (start, label) => (state.readOnly ? '<div class="hist-row">' : `<button class="hist-row" data-act="edit-period" data-start="${start}" aria-label="${label}">`);
  const rowClose = state.readOnly ? '</div>' : '</button>';
  if (ok) {
    rows.push(`${rowOpen(ps[ps.length - 1].start, 'Son regl kaydını düzenle')}<span class="when">${shortStart(ps[ps.length - 1].start, today)}</span><div class="bar"><i style="width:${(r.cycleDay / maxLen) * 100}%;background:repeating-linear-gradient(135deg,var(--lavanta) 0 3px,transparent 3px 7px)"></i></div><span class="len muted" style="font-weight:600">şu an</span>${rowClose}`);
  }
  const btBy = new Map((ok ? r.backtest : []).map((b) => [b.start, b]));
  const btText = (b) => {
    const e = b.shownError ?? b.error;
    return e === 0 ? 'tahmin tam tuttu' : `regl tahminden ${Math.abs(e)} gün ${e > 0 ? 'geç' : 'erken'} geldi`;
  };
  cyc.slice().reverse().forEach((c) => {
    const color = c.used ? (c.status === 'ok' ? 'var(--lavanta)' : 'var(--amber)') : '#C9C4DC';
    const b = btBy.get(c.start);
    const bits = [];
    if (c.peak) bits.push(`${c.peakProbable ? 'olası doruk' : 'doruk'} ${dms(toDayNum(c.peak))}${c.luteal ? `, luteal ${c.luteal} gün` : ''}`);
    if (b) bits.push(btText(b));
    // Ek bilgi dar tarih sütununa değil, satırın altına tam genişlikte yazılır
    const extra = bits.length ? `<span class="xs muted sub">${bits.map((b) => b[0].toUpperCase() + b.slice(1)).join('. ')}.</span>` : '';
    rows.push(`${rowOpen(c.start, `${dm(toDayNum(c.start))} başlayan regl kaydını düzenle`)}<span class="when">${shortStart(c.start, today)}</span><div class="bar"><i style="width:${(c.length / maxLen) * 100}%;background:${color}"></i></div><span class="len">${c.length} gün</span>${extra}${rowClose}`);
    if (state.readOnly) return;
    if (!c.used && STATUS[c.status]) {
      const idx = ps.findIndex((p) => p.start === c.start);
      const nextStart = ps[idx + 1] && ps[idx + 1].start;
      const actions = {
        aykiri: `<button class="btn" data-act="confirm" data-start="${c.start}">Doğru, hesaba kat</button>`,
        olasi_eksik: `<button class="btn" data-act="open-start" data-preset="${fromDayNum(toDayNum(c.start) + r.cycleLength)}">Arada regl ekle</button><button class="btn" data-act="confirm" data-start="${c.start}">Doğru</button>`,
        cok_kisa: `<button class="btn danger" data-act="ask-delete" data-start="${nextStart}">${shortStart(nextStart, today)} kaydını sil</button>`,
      }[c.status];
      rows.push(`<div class="notice warn" style="margin:4px 0 10px"><p class="small">${STATUS[c.status](c)}</p><div class="row" style="flex-wrap:wrap;margin-top:8px">${actions}</div></div>`);
    } else if (c.confirmed && c.status !== 'ok') {
      rows.push(`<div class="row xs muted" style="justify-content:flex-end"><span>Onayladın, hesaba katılıyor.</span><button class="btn link" data-act="unconfirm" data-start="${c.start}">Geri al</button></div>`);
    }
  });

  const lg = (cls, t) => `<span class="key"><span class="lg ${cls}"></span>${t}</span>`;
  return `${topBar(today)}
    <div class="row between">
      <button class="btn" data-act="month" data-d="-1" aria-label="Önceki ay" style="width:48px;padding:0">‹</button>
      <h2 style="text-transform:capitalize;font-size:24px">${F.my.format(d2(first))}</h2>
      <button class="btn" data-act="month" data-d="1" aria-label="Sonraki ay" style="width:48px;padding:0">›</button>
    </div>
    <div class="cal-wrap">
      <div class="cal-head"><span>Pt</span><span>Sa</span><span>Ça</span><span>Pe</span><span>Cu</span><span>Ct</span><span>Pz</span></div>
      <div class="cal">${cells.join('')}</div>
      <div class="legend">${lg('m-period', 'Regl')}${lg('m-pred', 'Regl tahmini')}${lg('m-fertile', 'Doğurgan, yüksek ihtimal')}${lg('m-fertile-maybe', 'Doğurgan olabilir')}${lg('m-ov', 'Yumurtlama')}<span class="key">Altta nokta: kayıt var</span></div>
    </div>
    <p class="xs muted" style="margin-top:-14px;padding:0 6px">${state.readOnly ? 'Bir güne dokunarak o günün kaydını görebilirsin.' : 'Bir güne dokunarak o günün akıntı ve kanama kaydını girebilir, regl başlangıcı ekleyebilirsin.'}</p>
    <section class="section"><div class="row between"><h2>Geçmiş döngüler</h2>${ok && r.stats.usedCycles ? `<span class="xs muted">ortası ${r.cycleLength} gün</span>` : ''}</div>
      ${cycleChartHtml(r)}
      ${state.readOnly ? '' : '<p class="xs muted" style="margin-top:-4px">Bir satıra dokunarak o reglin başlangıç ve bitiş tarihini düzeltebilirsin.</p>'}
      <div class="hist">${rows.length ? rows.join('') : '<p class="small muted" style="padding:12px 0">İki regl girince ilk döngü burada görünür.</p>'}</div></section>
    ${symSectionHtml()}
    ${logListHtml(today)}`;
}

// Son 12 döngünün uzunluğu: zaman içinde nokta grafiği, FIGO 2018 normal aralığı (24-38 gün) bandıyla.
// Çubuk değil nokta: sıfırdan başlamayan bir eksende çubuk boyları yanıltır.
// Dolu nokta hesaba katılan döngü, halka hesaba katılmayan (aykırı, eksik kayıt şüphesi). Renk tek başına taşımaz.
function cycleChartHtml(r) {
  const cyc = (r.state === 'tamam' ? r.cycles : []).slice(-12);
  if (cyc.length < 2) return '';
  const W = 340, H = 168, L = 30, R = 60, T = 14, B = 24;
  const lens = cyc.map((c) => Math.min(60, c.length));
  const lo = Math.min(22, Math.min(...lens) - 2);
  const hi = Math.max(40, Math.max(...lens) + 2);
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const step = (W - L - R) / Math.max(1, cyc.length - 1);
  const x = (i) => (cyc.length === 1 ? (L + W - R) / 2 : L + i * step);
  const med = r.stats.usedCycles ? r.cycleLength : null;
  const mon = new Intl.DateTimeFormat('tr-TR', { timeZone: 'UTC', month: 'short' });
  const parts = [];
  parts.push(`<rect x="${L - 4}" y="${y(38)}" width="${W - L - R + 8}" height="${y(24) - y(38)}" rx="6" fill="var(--lavanta-acik)" opacity=".65"/>`);
  parts.push(`<text x="${L - 8}" y="${y(38) + 4}" text-anchor="end" font-size="10" fill="var(--ikincil)">38</text>`);
  parts.push(`<text x="${L - 8}" y="${y(24) + 4}" text-anchor="end" font-size="10" fill="var(--ikincil)">24</text>`);
  if (med) {
    parts.push(`<line x1="${L - 4}" x2="${W - R + 4}" y1="${y(med)}" y2="${y(med)}" stroke="var(--ikincil)" stroke-width="1" stroke-dasharray="3 4"/>`);
    parts.push(`<text x="${W - R + 8}" y="${y(med) + 4}" font-size="10" fill="var(--ikincil)">ortanca ${med}</text>`);
  }
  parts.push(`<polyline points="${lens.map((v, i) => `${x(i)},${y(v)}`).join(' ')}" fill="none" stroke="var(--cizgi)" stroke-width="2" stroke-linejoin="round"/>`);
  cyc.forEach((c, i) => {
    const cx = x(i), cy = y(lens[i]);
    const out = c.length < 24 || c.length > 38;
    if (c.used) parts.push(`<circle cx="${cx}" cy="${cy}" r="5.5" fill="${c.status === 'ok' ? 'var(--chart-ok)' : 'var(--chart-out)'}" stroke="var(--yuzey)" stroke-width="2"/>`);
    else parts.push(`<circle cx="${cx}" cy="${cy}" r="4.5" fill="var(--yuzey)" stroke="var(--chart-out)" stroke-width="2"/>`);
    // Seçici etiket: son döngü ve normal aralık dışındakiler ya da hesaba katılmayanlar
    if (i === cyc.length - 1 || out || !c.used) parts.push(`<text x="${cx}" y="${cy - 10}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--murekkep)">${c.length}${c.length > 60 ? '+' : ''}</text>`);
    const first = i === 0 || d2(toDayNum(c.start)).getUTCMonth() !== d2(toDayNum(cyc[i - 1].start)).getUTCMonth();
    if (first || cyc.length <= 8) parts.push(`<text x="${cx}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--ikincil)">${mon.format(d2(toDayNum(c.start)))}</text>`);
    const desc = `${dm(toDayNum(c.start))} başlayan döngü ${c.length} gün${out ? ', normal aralığın dışında' : ''}${c.used ? '' : ', tahminde hesaba katılmıyor'}`;
    parts.push(`<rect class="hit" x="${cx - Math.max(10, step / 2)}" y="${T - 6}" width="${Math.max(20, step)}" height="${H - T - B + 12}" data-act="cyc-dot" data-desc="${esc(desc)}" tabindex="0" role="button" aria-label="${esc(desc)}"><title>${esc(desc)}</title></rect>`);
  });
  const anyOut = cyc.some((c) => !c.used);
  return `<div class="cyc-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Son ${cyc.length} döngünün uzunluğu">${parts.join('')}</svg>
    <div class="cyc-key"><span><i style="background:var(--chart-ok)"></i>Döngü uzunluğu</span>${anyOut ? '<span><i style="background:var(--yuzey);box-shadow:inset 0 0 0 2px var(--chart-out)"></i>Tahminde hesaba katılmıyor</span>' : ''}<span><i style="background:var(--lavanta-acik);border-radius:3px"></i>Normal aralık, 24-38 gün (FIGO)</span></div></div>`;
}

function symSectionHtml() {
  if (!state.days.some((d) => d.sym)) return '';
  const m = symptomMap(state.periods, state.days);
  const pats = symptomPatterns(state.periods, state.days);
  const pre = m.cols.filter((c) => c < 0).length;
  const cell = (v) => (v === null ? '<td class="na"></td>' : `<td style="background:color-mix(in srgb, var(--mor) ${Math.round(8 + (v / 3) * 82)}%, var(--yuzey-2))" title="${v.toFixed(1)}"></td>`);
  const head = `<tr><th></th><th class="grp" colspan="${pre}">Reglden önce</th><th class="sep"></th><th class="grp" colspan="${m.cols.length - pre}">Döngünün günü</th></tr>
    <tr><th class="lbl"></th>${m.cols.map((c, i) => `${i === pre ? '<th class="sep"></th>' : ''}<th>${Math.abs(c)}</th>`).join('')}</tr>`;
  const body = m.rows.map((r) => `<tr><th class="lbl" scope="row">${r.label}</th>${r.cells.map((v, i) => `${i === pre ? '<td class="sep"></td>' : ''}${cell(v)}`).join('')}</tr>`).join('');
  const table = m.rows.length
    ? `<div class="heat" role="img" aria-label="Belirtilerin döngü içindeki dağılımı"><table>${head}${body}</table>
        <div class="heat-key"><i style="background:color-mix(in srgb, var(--mor) 8%, var(--yuzey-2))"></i>yok<i style="background:color-mix(in srgb, var(--mor) 35%, var(--yuzey-2))"></i>hafif<i style="background:color-mix(in srgb, var(--mor) 63%, var(--yuzey-2))"></i>orta<i style="background:var(--mor)"></i>şiddetli<i class="na" style="box-shadow:inset 0 0 0 1px var(--cizgi)"></i>kayıt yok</div></div>`
    : '<p class="small muted">Şimdiye kadar işaretlenen günlerde belirti yok.</p>';
  const list = pats.length
    ? pats.map((p) => `<div class="pattern small">${patternText(p).replace(p.label, `<b>${p.label}</b>`)}</div>`).join('')
    : '<p class="small muted">Henüz bir örüntü yok. Bir örüntü için en az iki döngüde hem reglden önceki günlerin hem de döngünün 6-10. günlerinin işaretlenmiş olması gerekiyor.</p>';
  return `<section class="section" aria-labelledby="sy-h"><h2 id="sy-h">Belirtiler</h2>
    ${table}
    ${list}
    <p class="xs muted">Bir belirtinin reglden önceki 5 gündeki ortalaması döngünün 6-10. günlerindekinden ölçeğin en az %30’u kadar yüksekse o döngüde artmış sayılır. Değerlendirilen döngülerin çoğunda tekrarlanırsa örüntü olarak gösterilir. Yöntem klinikte kullanılan DRSP günlüğüne dayanır ama teşhis koymaz.${state.readOnly ? '' : ' Belirtiler hayatını zorlaştırıyorsa bu kayıtları doktoruna göstermek işe yarar.'}</p></section>`;
}

function logListHtml(today) {
  const all = state.days.slice().sort((a, b) => (a.date < b.date ? 1 : -1));
  const shown = state.showAllLogs ? all : all.slice(0, 14);
  const tag = (cls, t) => `<span class="pill-s ${cls}">${t}</span>`;
  const rows = shown.map((d) => {
    const n = toDayNum(d.date);
    const tags = [];
    if (typeof d.mucus === 'number') tags.push(tag('t-m', `Akıntı: ${MUCUS_LABELS[d.mucus].toLowerCase()}`));
    if (typeof d.bleeding === 'number') tags.push(tag('t-b', `Kanama: ${BLEEDING_LABELS[d.bleeding].toLowerCase()}`));
    tags.push(...symTags(d.sym, tag));
    return `<button class="log-row" data-act="${state.readOnly ? 'pday' : 'day'}" data-n="${n}" aria-label="${dm(n)} kaydı"><span class="when">${n === today ? 'Bugün' : shortStart(d.date, today)}</span><span class="tags">${tags.join('')}</span><span class="chev" aria-hidden="true">›</span></button>`;
  });
  const more = all.length > shown.length ? `<button class="btn link" data-act="more-logs">${all.length - shown.length} kayıt daha göster</button>` : '';
  return `<section class="section" aria-labelledby="ll-h"><h2 id="ll-h">Günlük kayıtlar</h2>
    ${state.readOnly ? '' : '<p class="xs muted" style="margin-top:-4px">Düzeltmek için bir güne dokun. Takvimde de herhangi bir güne dokunarak kayıt ekleyip değiştirebilirsin.</p>'}
    <div class="hist">${rows.length ? rows.join('') : '<p class="small muted" style="padding:12px 0">Henüz günlük kayıt yok.</p>'}</div>${more}</section>`;
}

function pushLogItem(n) {
  return `<div class="item"><span class="t"><span>Son bildirimler</span><span class="xs muted">${n.err ? `<span style="color:var(--kil)">${esc(n.err)}</span>` : 'Sunucunun ne zaman ne gönderdiği ve Apple’ın teslim alıp almadığı.'}</span></span><button class="btn" data-act="push-log">Göster</button></div>`;
}

const PUSH_KIND = { reminder: 'Hatırlatma', update: 'Güncelleme duyurusu', note: 'Not', test: 'Deneme', alert: 'Regl uyarısı' };
function pushStatus(code) {
  if (code === 201 || code === 200) return ['ok', 'Apple’a teslim edildi'];
  if (code === 404 || code === 410) return ['warn', 'Abonelik geçersiz'];
  if (code === 0) return ['warn', 'Push servisine ulaşılamadı'];
  return ['warn', `Hata ${code}`];
}

function cloudSettingsHtml(st) {
  if (!serverReady()) return '<div class="item"><span class="t"><span>Sunucu kurulmadı</span></span></div>';
  const c = st.cloud || {};
  const sw = (on, act, label) => `<button class="switch" role="switch" aria-checked="${on}" data-act="${act}" aria-label="${label}"><span></span></button>`;
  const rows = [`<div class="item"><span class="t"><span>Otomatik şifreli yedek</span><span class="xs muted">Kayıtların bu telefonda şifrelenip sunucuya gönderilir. Sunucu içeriği okuyamaz. Telefon değişse ya da uygulama silinse bile kodunla geri gelir.</span></span>${sw(!!c.on, c.on ? 'cloud-ask-off' : 'cloud-on', 'Otomatik şifreli yedek')}</div>`];
  if (c.on && c.code) {
    rows.push(`<div class="item"><span class="t"><span>Yedek kodun</span><span class="xs muted">Bunu bir yere kaydet. Kod olmadan yedek açılamaz.</span></span><button class="btn" data-act="cloud-show">Göster</button></div>`);
    rows.push(`<div class="item"><span class="t"><span>Son yedek</span><span class="xs muted">${c.err ? `<span style="color:var(--kil)">${c.err}</span>` : ago(c.lastAt)}</span></span><button class="btn" data-act="cloud-now">Şimdi yedekle</button></div>`);
  }
  rows.push('<div class="item"><span class="t"><span>Koddan geri yükle</span><span class="xs muted">Başka bir telefondaki ya da silinen uygulamadaki yedeği getirir.</span></span><button class="btn" data-act="open-restore">Geri yükle</button></div>');
  return rows.join('');
}

function viewSettings(r) {
  if (isPartner()) return viewPartnerSettings();
  const st = state.settings;
  const n = notifyCfg();
  const today = todayNum();
  let notifyBody;
  if (!pushSupported()) {
    notifyBody = '<div class="item"><span class="t"><span>Bu tarayıcı bildirim desteklemiyor</span><span class="xs muted">iPhone’da iOS 16.4 ya da sonrası gerekir.</span></span></div>';
  } else if (!isStandalone()) {
    notifyBody = '<div class="item"><span class="t"><span>Önce ana ekrana ekle</span><span class="xs muted">iPhone bildirimleri sadece ana ekrandaki uygulamaya izin veriyor. Safari’de Paylaş düğmesine bas, Ana Ekrana Ekle’yi seç ve Evre’yi oradan aç.</span></span></div>';
  } else if (!serverReady()) {
    notifyBody = '<div class="item"><span class="t"><span>Bildirim sunucusu henüz kurulmadı</span><span class="xs muted">Bir sonraki güncellemede açılacak.</span></span></div>';
  } else {
    const sw = (on, act, label) => `<button class="switch" role="switch" aria-checked="${on}" data-act="${act}" aria-label="${label}"><span></span></button>`;
    notifyBody = `
      <div class="item"><span class="t"><span>Bildirimler</span><span class="xs muted">Günlük hatırlatma o gün kayıt girilmezse gelir. Girildiği an o günün kalanları iptal olur.</span></span>${sw(n.enabled, n.enabled ? 'notify-off' : 'notify-on', 'Bildirimler')}</div>
      ${n.enabled ? `
      <div class="item"><label class="t" for="ns-start"><span>İlk hatırlatma</span></label><input type="time" id="ns-start" data-nset="start" value="${n.start}"></div>
      <div class="item"><label class="t" for="ns-int"><span>Aralık</span></label><select id="ns-int" data-nset="interval">${[30, 60, 90, 120].map((v) => `<option value="${v}" ${n.interval === v ? 'selected' : ''}>${v} dk</option>`).join('')}</select></div>
      <div class="item"><span class="t"><span>En fazla</span><span class="xs muted">Gece yarısını geçen hatırlatma gönderilmez.</span></span><div class="seg">${[1, 2, 3, 4].map((v) => `<button data-act="notify-count" data-v="${v}" aria-pressed="${n.count === v}">${v}</button>`).join('')}</div></div>
      <div class="item"><span class="t"><span>Regl yaklaşınca haber ver</span><span class="xs muted">Reglden 2 gün önce ve beklenen aralık geçince, sabah 10’da. Kayıt girsen de gelir.</span></span>${sw(state.settings.alertsOn !== false, 'alerts-toggle', 'Regl yaklaşınca haber ver')}</div>
      <div class="item"><span class="t"><span>Kilit ekranında ayrıntı</span><span class="xs muted">Açıkken bildirimde döngü günü ve evre yazar. Kapalıyken sadece “Evre” ve hatırlatma görünür.</span></span>${sw(n.detail, 'notify-detail', 'Kilit ekranında ayrıntı')}</div>
      <div class="item"><span class="t"><span>Deneme</span><span class="xs muted">Birkaç saniye içinde bir bildirim gelir.</span></span><button class="btn" data-act="notify-test">Gönder</button></div>
      ${pushLogItem(n)}` : ''}`;
  }
  const badge = st.badge || 'gun';
  const lut = r && r.state === 'tamam' ? r.luteal : null;
  return `${topBar(today)}<h2 style="font-size:28px">Ayarlar</h2>
    <section class="section"><h3>Bildirimler</h3><div class="group">${notifyBody}</div></section>
    <section class="section"><h3>Görünüm</h3><div class="group"><div class="item"><span class="t"><span>Tema</span><span class="xs muted">Sistem seçiliyken telefonun ayarına uyar.</span></span>
      <div class="seg">${[['sistem', 'Sistem'], ['acik', 'Açık'], ['koyu', 'Koyu']].map(([v, t]) => `<button data-act="theme" data-v="${v}" aria-pressed="${(st.theme || 'sistem') === v}">${t}</button>`).join('')}</div></div></div></section>
    <section class="section"><h3>Simge rozeti</h3><div class="group"><div class="item"><span class="t"><span>Ana ekran simgesinde</span><span class="xs muted">Bildirim izni verildiğinde görünür.</span></span>
      <div class="seg">${[['gun', 'Döngü günü'], ['kalan', 'Regle kalan'], ['kapali', 'Kapalı']].map(([v, t]) => `<button data-act="badge" data-v="${v}" aria-pressed="${badge === v}">${t}</button>`).join('')}</div></div></div></section>
    <section class="section"><h3>Tahmin</h3><div class="group">
      <div class="item"><span class="t"><span>Tahmin aralığı</span><span class="xs muted">${(st.rangeLevel || 'standart') === 'dar' ? 'Dar: aralık daha kısa ama her 10 reglden yaklaşık 4’ü dışında başlar.' : 'Standart: her 10 reglden yaklaşık 8’i aralığın içinde başlar.'}</span></span>
        <div class="seg">${[['standart', 'Standart'], ['dar', 'Dar']].map(([v, t]) => `<button data-act="range-level" data-v="${v}" aria-pressed="${(st.rangeLevel || 'standart') === v}">${t}</button>`).join('')}</div></div>
      <div class="item"><label class="t" for="s-cycle"><span>Tipik döngü</span><span class="xs muted">${st.cycleLength ? 'Senin söylediğin değer. İlk döngülerde başlangıç noktası, döngü kaydı arttıkça etkisi azalır.' : 'Girmezsen 29 gün kullanılır (612 bin döngülük çalışmanın ortalaması). Döngü kaydı arttıkça etkisi azalır.'}</span></label><input type="number" id="s-cycle" inputmode="numeric" min="20" max="45" data-setting="cycleLength" value="${st.cycleLength || DEFAULTS.cycleLength}"></div>
      <div class="item"><label class="t" for="s-lut"><span>Luteal süre</span><span class="xs muted">${lut && lut.learned ? `Şu an ölçülen kişisel değer kullanılıyor: ${lut.days} gün.` : 'Varsayılan 13 gün. Akıntıyla iki döngü doğrulanınca kişisel değer otomatik kullanılır.'}</span></label><input type="number" id="s-lut" inputmode="numeric" min="9" max="17" data-setting="lutealLength" value="${st.lutealLength || DEFAULTS.lutealLength}"></div>
    </div></section>
    <section class="section"><h3>Partner paylaşımı</h3><div class="group"><div class="item"><span class="t"><span>${isSharing() ? 'Açık' : 'Kapalı'}</span><span class="xs muted">${isSharing() ? 'Neleri paylaştığını, bildirimleri ve notları Biz sekmesinden yönetirsin.' : 'Açınca partnerin döngünü kendi telefonunda görür. İstediğin an kapatabilirsin.'}</span></span><a class="btn" href="#/biz">Biz’e git</a></div></div></section>
    ${widgetSettingsHtml()}
    <section class="section"><h3>Bulut yedeği</h3><div class="group">${cloudSettingsHtml(st)}</div></section>
    <section class="section"><h3>Verim</h3><div class="group">
      <div class="item"><span class="t"><span>Yedek</span><span class="xs muted">Tüm kayıtların bu telefonda. Telefon değiştirmeden önce yedek al.</span></span>
        <div class="row"><button class="btn" data-act="export">İndir</button><label class="btn" style="cursor:pointer">Yükle<input type="file" accept="application/json,.json" data-act="import" class="visually-hidden"></label></div></div>
      <div class="item"><span class="t"><span>Tüm verileri sil</span></span><button class="btn danger" data-act="ask-wipe">Sil</button></div>
    </div></section>
    <section class="section"><h3>Tahmin nasıl yapılıyor?</h3><div class="group" style="padding:16px 18px"><p class="small muted">Sonraki regl, son 6 döngünün ortanca uzunluğundan hesaplanır. Az döngü varken bu değer 29 güne (ya da senin söylediğin tipik döngüye) doğru çekilir, çünkü bir iki döngü tek başına yanıltıcı olabilir. Döngü sayısı arttıkça kendi verin ağır basar. Tarih aralığı standart ayarda %80, dar ayarda %60 olasılıkla tutacak şekilde kurulur. En az 3 döngülük veriyle yapılmış 6 geçmiş tahmin olunca aralık, son 24 tahminin gerçek hatalarından %80'ini kapsayacak genişliğe ayarlanır. Kayıt arttıkça aralık onun gerçek düzenine göre daralır. Geçmiş tahminler çoğunlukla aynı yönde şaştıysa (işaret testi, p < 0,05) tahmin o yöne kaydırılır. En olası gün geçip regl başlamadıysa tahmin her gün yeniden hesaplanır: bugünden önceki ihtimaller atılır, kalanlar yeniden ölçeklenir. Bu hesapta geçmiş tahmin hataları da kullanılır, böylece arada bir uzun döngü oluyorsa bu da hesaba girer. Normalden çok sapan bir döngü, sen onaylayana kadar hesaba katılmaz. Akıntıda doruk gün doğrulanınca, yani en kaygan günden sonra 3 gün daha kuru ya da yapışkan geçince, yumurtlama o gün kabul edilir ve sonraki regl “doruk gün + luteal süre” olarak yeniden hesaplanır. Doğurgan pencere yumurtlamadan 5 gün önce başlar, 1 gün sonra biter.</p></div></section>
    <div class="row" style="justify-content:center"><span class="note" style="padding:0">Evre ${VERSION}</span><button class="btn link" data-act="whatsnew">Neler yeni?</button></div>`;
}

// ---------- alt sayfalar ----------

function sheetHtml(s) {
  const today = todayNum();
  const todayIso = fromDayNum(today);
  const grab = '<span class="grab" aria-hidden="true"></span>';
  if (s.type === 'start') {
    const v = s.value || todayIso;
    return `${grab}<h2 id="sheet-title">Regl hangi gün başladı?</h2>
      <div class="seg"><button data-act="sheet-set" data-v="${todayIso}" aria-pressed="${v === todayIso}">Bugün</button><button data-act="sheet-set" data-v="${fromDayNum(today - 1)}" aria-pressed="${v === fromDayNum(today - 1)}">Dün</button></div>
      <label class="field">Tarih<input type="date" id="sheet-date" max="${todayIso}" value="${v}"></label>
      ${s.conflict ? `<div class="notice warn small">Bu gün, ${dm(toDayNum(s.conflict))} tarihli reglin hemen sonrası. Aynı reglin devamı olabilir. Yine de yeni regl olarak kaydedeyim mi?</div>` : ''}
      <button class="btn primary big" data-act="save-start">${s.conflict ? 'Yine de kaydet' : 'Kaydet'}</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'end') {
    return `${grab}<h2 id="sheet-title">Regl hangi gün bitti?</h2>
      <label class="field">Son kanama günü<input type="date" id="sheet-date" min="${s.start}" max="${todayIso}" value="${todayIso}"></label>
      <button class="btn primary big" data-act="save-end" data-start="${s.start}">Kaydet</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'day') {
    const n = s.n;
    const iso = fromDayNum(n);
    const ps = analyzeCycles(state.periods).periods;
    const exact = ps.find((p) => p.s === n);
    const inside = ps.slice().reverse().find((p) => p.s < n && n <= (p.e !== null ? p.e : p.s + 9));
    const parts = [grab, `<h2 id="sheet-title" style="text-transform:capitalize">${F.wd.format(d2(n))}</h2>`];
    if (n > today) {
      parts.push('<p class="small muted">Gelecek bir gün. Kayıt ancak o gün ya da sonrasında girilebilir.</p>');
    } else {
      parts.push(`<div class="log" style="padding:16px">${chipsHtml(iso, state.dayIdx.get(iso))}</div>`);
      if (state.dayIdx.has(iso)) parts.push(`<button class="btn link" style="align-self:flex-start;margin-top:-8px" data-act="clear-day" data-date="${iso}">Bu günün kaydını temizle</button>`);
      if (exact) {
        parts.push(`<p class="small muted">Bu gün bir regl başlangıcı kayıtlı${exact.e !== null ? `, ${dm(exact.e)} bitmiş` : ''}.</p>`);
        parts.push(`<button class="btn" data-act="edit-period" data-start="${exact.start}">Regl kaydını düzenle</button>`);
      } else {
        const btns = [`<button class="btn kil" style="flex:1" data-act="quick-start" data-n="${n}">Bu gün regl başladı</button>`];
        if (inside) btns.push(`<button class="btn" style="flex:1" data-act="set-end" data-start="${inside.start}" data-n="${n}">Regl bu gün bitti</button>`);
        parts.push(`<div class="row">${btns.join('')}</div>`);
        if (inside) parts.push(`<button class="btn" data-act="edit-period" data-start="${inside.start}">${dm(inside.s)} reglinin kaydını düzenle</button>`);
      }
    }
    parts.push('<button class="btn link" data-act="close">Kapat</button>');
    return parts.join('');
  }
  if (s.type === 'pday') {
    const h = state.bizData && state.bizData.summary && state.bizData.summary.hist;
    const iso = fromDayNum(s.n);
    const log = h ? h.days.find((d) => d.date === iso) : null;
    const tag = (cls, t) => `<span class="pill-s ${cls}">${t}</span>`;
    const tags = [];
    if (log && typeof log.mucus === 'number') tags.push(tag('t-m', `Akıntı: ${MUCUS_LABELS[log.mucus].toLowerCase()}`));
    if (log && typeof log.bleeding === 'number') tags.push(tag('t-b', `Kanama: ${BLEEDING_LABELS[log.bleeding].toLowerCase()}`));
    if (log) tags.push(...symTags(log.sym, tag));
    const start = h && h.periods.some((p) => p.start === iso);
    return `${grab}<h2 id="sheet-title">${F.wd.format(d2(s.n))}</h2>
      ${start ? '<p class="small"><b>Regl bu gün başladı.</b></p>' : ''}
      ${tags.length ? `<div class="row" style="flex-wrap:wrap;gap:8px">${tags.join('')}</div>` : '<p class="small muted">Bu gün için kayıt yok.</p>'}
      <button class="btn primary big" data-act="close">Tamam</button>`;
  }
  if (s.type === 'push-log') {
    const head = `${grab}<h2 id="sheet-title">Son bildirimler</h2>`;
    if (s.loading) return `${head}<p class="small muted">Sunucudan alınıyor…</p>`;
    if (s.error) return `${head}<div class="notice warn small">${esc(s.error)}</div><button class="btn primary big" data-act="close">Tamam</button>`;
    const d = s.data;
    const fmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const rows = d.log.slice().reverse().map((x) => {
      const [cls, txt] = pushStatus(x.s);
      return `<div class="item"><span class="t"><span>${PUSH_KIND[x.k] || x.k}</span><span class="xs muted">${fmt.format(new Date(x.at))}</span></span><span class="badge ${cls}">${cls === 'ok' ? ICON.check : ICON.alert}${txt}</span></div>`;
    }).join('');
    const declarative = d.swv >= 900;
    return `${head}
      <div class="group">${rows || '<div class="item"><span class="t"><span>Henüz gönderim yok</span><span class="xs muted">Deneme düğmesiyle bir tane gönderebilirsin.</span></span></div>'}</div>
      <p class="xs muted">Bildirim biçimi: ${declarative ? 'yeni. iPhone bildirimi uygulamayı beklemeden kendisi gösteriyor.' : 'eski. Uygulamayı bir kez açıp kapatınca yenisine geçer.'} Sunucu sürümü ${esc(d.version || '')}, son duyurulan ${esc(d.announced || 'yok')}.</p>
      <p class="xs muted">“Apple’a teslim edildi” yazıyor ama telefonda görmediysen engel telefonda. iPhone Ayarlar > Bildirimler > Evre açık mı, bir Odak modu açık mı, ona bak.</p>
      <button class="btn primary big" data-act="close">Tamam</button>`;
  }
  if (s.type === 'widget-text') {
    return `${grab}<h2 id="sheet-title">Widget betiği</h2>
      <p class="small muted">Otomatik kopyalanamadı. Metne dokunup tümünü seç, kopyala ve Scriptable’a yapıştır.</p>
      <textarea readonly rows="10" style="width:100%;border-radius:14px;border:1px solid var(--cizgi);background:var(--yuzey);padding:10px;font-size:11px;font-family:ui-monospace,monospace" onfocus="this.select()">${esc(s.text)}</textarea>
      <button class="btn primary big" data-act="close">Tamam</button>`;
  }
  if (s.type === 'join') {
    const has = state.periods.length || state.days.length;
    return `${grab}<h2 id="sheet-title">Partnerinin paylaşımına bağlan</h2>
      <p class="small muted">Partnerinin gönderdiği davet bağlantısını buraya yapıştır.</p>
      <label class="field">Davet bağlantısı<textarea id="join-code" rows="3" autocomplete="off" spellcheck="false" style="border-radius:14px;border:1px solid var(--cizgi);background:var(--yuzey);padding:12px;font-size:14px">${esc(s.code || '')}</textarea></label>
      <label class="field">Adın<input id="join-name" maxlength="24" placeholder="Notlarında görünür"></label>
      ${has ? '<div class="notice warn small">Bu telefonda kendi döngü kayıtların var. Partner moduna geçince bu kayıtlar silinir. Önce yedek almak isteyebilirsin.</div>' : ''}
      <button class="btn primary big" data-act="do-join">Bağlan</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'biz-close') {
    return `${grab}<h2 id="sheet-title">Paylaşım kapatılsın mı?</h2>
      <p class="small muted">Partnerin artık hiçbir şey göremez. Sunucudaki şifreli özet ve tüm notlar silinir. Partnerine paylaşımın kapandığı bildirilir, içerik bildirilmez. Yeniden açarsan yeni bir davet bağlantısı gerekir.</p>
      <button class="btn kil big" data-act="biz-close">Kapat ve sil</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'cloud-code') {
    const code = (state.settings.cloud || {}).code || '';
    return `${grab}<h2 id="sheet-title">Yedek kodun</h2>
      <p class="small muted">Bu kodu güvenli bir yere kaydet: Notlar, şifre yöneticisi ya da bir kâğıt. Yedeği açmanın tek yolu bu kod. Kaybolursa yedek açılamaz, ben de açamam.</p>
      <div class="code" aria-label="Yedek kodu">${cloud.fmtCode(code)}</div>
      <div class="row"><button class="btn" style="flex:1" data-act="cloud-copy">Kopyala</button><button class="btn primary" style="flex:1" data-act="close">Kaydettim</button></div>`;
  }
  if (s.type === 'restore') {
    const has = state.periods.length || state.days.length;
    return `${grab}<h2 id="sheet-title">Yedekten geri yükle</h2>
      <label class="field">Yedek kodu<input id="restore-code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH-JKLM-NPQR" style="letter-spacing:.06em;text-transform:uppercase"></label>
      ${has ? '<div class="notice warn small">Bu telefondaki kayıtların yedektekilerle değiştirilecek.</div>' : ''}
      <button class="btn primary big" data-act="do-restore">Geri yükle</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'cloud-off') {
    return `${grab}<h2 id="sheet-title">Bulut yedeği kapatılsın mı?</h2>
      <p class="small muted">Sunucudaki şifreli yedek silinir. Telefondaki kayıtların olduğu gibi kalır. Sonra tekrar açarsan yeni bir kod verilir.</p>
      <button class="btn kil big" data-act="cloud-off">Kapat ve sunucudakini sil</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'whatsnew') {
    const list = s.list || CHANGES.slice(0, 3);
    return `${grab}<h2 id="sheet-title">Evre güncellendi</h2>
      ${list.map((c) => `<section class="whatsnew"><h3>${c.title} <span class="xs muted" style="font-weight:500">sürüm ${c.v}</span></h3><ul>${c.items.map((i) => `<li class="small">${i}</li>`).join('')}</ul></section>`).join('')}
      <button class="btn primary big" data-act="close">Tamam</button>`;
  }
  if (s.type === 'period') {
    const p = state.periods.find((x) => x.start === s.start);
    if (!p) return `${grab}<p class="small muted">Bu kayıt artık yok.</p><button class="btn link" data-act="close">Kapat</button>`;
    return `${grab}<h2 id="sheet-title">Regl kaydı</h2>
      <p class="small muted">Tarihleri değiştirebilir ya da kaydı silebilirsin. Tahminler hemen yeniden hesaplanır.</p>
      <label class="field">Başlangıç günü<input type="date" id="pe-start" max="${todayIso}" value="${p.start}"></label>
      <label class="field">Bitiş günü (son kanama günü)<input type="date" id="pe-end" min="${p.start}" max="${todayIso}" value="${p.end || ''}"></label>
      <span class="xs muted" style="margin-top:-8px">Bitiş boş kalabilir. Boşsa ${DEFAULTS.periodLength} gün sürdüğü varsayılır.</span>
      <button class="btn primary big" data-act="save-period" data-start="${p.start}">Kaydet</button>
      <div class="row"><button class="btn danger" style="flex:1" data-act="ask-delete" data-start="${p.start}">Kaydı sil</button><button class="btn" style="flex:1" data-act="close">Vazgeç</button></div>`;
  }
  if (s.type === 'bleed-start') {
    return `${grab}<h2 id="sheet-title">Regl başladı mı?</h2>
      <p class="small muted">${dm(toDayNum(s.date))} için kanama girdin. Yeni bir regl başladıysa kaydedeyim, tahminler buna göre güncellensin.</p>
      <button class="btn kil big" data-act="bleed-yes" data-date="${s.date}">Evet, regl başladı</button>
      <button class="btn big" data-act="close">Hayır, ara kanama</button>`;
  }
  if (s.type === 'delete') {
    return `${grab}<h2 id="sheet-title">${dm(toDayNum(s.start))} kaydı silinsin mi?</h2>
      <p class="small muted">Bu regl başlangıcı ve bitişi silinir. Günlük akıntı ve kanama kayıtları kalır. Tahmin yeniden hesaplanır.</p>
      <button class="btn kil big" data-act="do-delete" data-start="${s.start}">Sil</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'wipe') {
    return `${grab}<h2 id="sheet-title">Tüm veriler silinsin mi?</h2>
      <p class="small muted">Bütün regl kayıtların, günlük kayıtların ve ayarların bu telefondan silinir. Geri alınamaz. Önce yedek almak isteyebilirsin.</p>
      <button class="btn kil big" data-act="do-wipe">Hepsini sil</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  return '';
}

function renderSheet() {
  if (!state.sheet) { sheetRoot.innerHTML = ''; return; }
  sheetRoot.innerHTML = `<div class="sheet-bg" data-act="close-bg"><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">${sheetHtml(state.sheet)}</div></div>`;
  // Başlığa odaklan: iOS'ta tarih alanına odaklanmak seçiciyi kendiliğinden açıyor
  const title = sheetRoot.querySelector('#sheet-title');
  if (title) { title.setAttribute('tabindex', '-1'); title.focus({ preventScroll: true }); }
}
const openSheet = (s) => { state.sheet = s; renderSheet(); };
const closeSheet = () => { state.sheet = null; renderSheet(); };

// ---------- service worker özeti ve rozet ----------

// Service worker bildirim metnini bu özetten kurar. Özet cihazdan çıkmaz.
async function syncSummary(r) {
  const n = notifyCfg();
  const summary = r.state === 'tamam'
    ? { start: r.current.start, periodEnd: r.current.periodEnd, next: r.current.next, nextTo: r.current.nextTo, fertileFrom: r.current.fertileFrom, fertileTo: r.current.fertileTo, fertileHighFrom: r.current.fertileHighFrom, fertileHighTo: r.current.fertileHighTo, badge: state.settings.badge || 'gun', detail: !!n.detail }
    : { badge: state.settings.badge || 'gun', detail: !!n.detail };
  const key = JSON.stringify(summary);
  if (key !== state.lastSummary) {
    state.lastSummary = key;
    await db.saveSummary(summary).catch(() => {});
  }
  if (!('setAppBadge' in navigator)) return;
  try {
    const mode = state.settings.badge || 'gun';
    if (r.state !== 'tamam' || mode === 'kapali') await navigator.clearAppBadge();
    else await navigator.setAppBadge(mode === 'kalan' ? Math.max(0, r.current.next - todayNum()) : r.cycleDay);
  } catch { /* izin yoksa rozet görünmez */ }
}

// ---------- Biz: partner paylaşımı ----------

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isPartner = () => state.settings.mode === 'partner' && !!state.settings.partner;
const isSharing = () => !!(state.settings.share && state.settings.share.on);
const SHARE_PICKS = [
  ['tahmin', 'Sonraki regl tahmini', 'Tarih aralığı ve en olası gün'],
  ['evre', 'Döngünün günü ve evresi', 'Bugün döngünün kaçıncı günü olduğu'],
  ['dogurgan', 'Doğurgan pencere ve yumurtlama', 'Tahmini ya da akıntıyla doğrulanmış'],
  ['gunluk', 'Bugünkü kayıt', 'O günün akıntı, kanama ve belirti kaydı'],
];
// Paylaşım açıksa her şey görünür. Tek kontrol paylaşımı açıp kapatmak.
const DEFAULT_PICKS = { tahmin: true, evre: true, dogurgan: true, gunluk: true };
// Paylaşımın kapsamı zamanla genişledi. Daha dar kapsamla açılmış bir paylaşım, sahibi yeni kapsamı
// görüp onaylayana kadar eski kapsamında kalır. 2: tüm geçmiş ve ek bildirimler (0.10.0).
const SHARE_SCOPE = 2;
const legacyShare = () => {
  const s = state.settings.share;
  return !!(s && s.on && s.scope !== SHARE_SCOPE);
};
const oldPicksNarrow = (s) => !s.allAck && ((s.picks && Object.values(s.picks).some((v) => v === false)) || s.notifyPartner === false);
const effectivePicks = () => (legacyShare() && oldPicksNarrow(state.settings.share) ? { ...DEFAULT_PICKS, ...state.settings.share.picks } : { ...DEFAULT_PICKS });
// Her kayıtta partnere bildirim (0.13.0). Sahibi Biz sekmesinden kapatabilir.
const entryPushOn = () => isSharing() && !legacyShare() && state.settings.share.entryPush !== false;
const partnerAlertsOn = () => isSharing() && !(legacyShare() && oldPicksNarrow(state.settings.share) && state.settings.share.notifyPartner === false);

function channelRef() {
  if (isPartner()) { const p = state.settings.partner; return { id: p.id, key: p.key, token: p.token, me: 'p' }; }
  if (isSharing()) { const s = state.settings.share; return { id: s.id, key: s.key, token: s.ownerToken, me: 'o' }; }
  return null;
}

function unreadNotes() {
  const d = state.bizData;
  const ch = channelRef();
  if (!d || !ch) return 0;
  const seen = state.settings.notesSeenAt || 0;
  return d.notes.filter((n) => n.from !== ch.me && n.at > seen).length;
}
function markNotesSeen() {
  const d = state.bizData;
  if (!d || !d.notes.length) return;
  const last = Math.max(...d.notes.map((n) => n.at));
  if (last > (state.settings.notesSeenAt || 0)) saveSettings({ notesSeenAt: last });
}

async function refreshBiz(force) {
  const ch = channelRef();
  if (!ch || !serverReady() || state.bizBusy) return;
  if (!force && Date.now() - state.bizFetchedAt < 30000) return;
  state.bizBusy = true;
  try {
    const d = await biz.fetchChannel(ch.id, ch.key, ch.token);
    state.bizData = d || { closed: true, notes: [], summary: null };
    state.bizErr = '';
  } catch (e) {
    state.bizErr = e.message || 'Bağlanılamadı.';
  } finally {
    state.bizBusy = false;
    state.bizFetchedAt = Date.now();
    // Kullanıcı bir şey yazarken ekranı yeniden çizme, yazdığı kaybolmasın
    const typing = document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName);
    if (!state.sheet && !typing && !document.getElementById('note-text')?.value) render();
  }
}

// Partnerin göreceği özet: sadece seçilen bilgiler, tarih olarak (gün farkını partnerin telefonu hesaplar)
function shareSummary(r, all) {
  const s = state.settings.share || {};
  const picks = all ? { ...DEFAULT_PICKS } : effectivePicks();
  const out = { v: 1, name: all ? '' : s.myName || '', picks };
  if (r.state !== 'tamam') return out;
  const c = r.current;
  const iso = fromDayNum;
  if (picks.evre) Object.assign(out, { start: iso(c.start), cycleLength: r.cycleLength, periodLength: r.periodLength });
  if (picks.tahmin) Object.assign(out, { next: iso(c.next), nextFrom: iso(c.nextFrom), nextTo: iso(c.nextTo) });
  if (picks.dogurgan) Object.assign(out, { ovulation: iso(c.ovulation), ovulationHalf: c.ovulationHalf, ovSource: r.stats.ovulationSource, fertileFrom: iso(c.fertileFrom), fertileTo: iso(c.fertileTo), fertileHighFrom: c.fertileHighFrom === null ? null : iso(c.fertileHighFrom), fertileHighTo: c.fertileHighTo === null ? null : iso(c.fertileHighTo) });
  if (picks.gunluk) {
    const log = state.dayIdx.get(iso(todayNum()));
    if (log) out.log = { date: log.date, mucus: log.mucus, bleeding: log.bleeding, sym: log.sym };
  }
  // Tüm geçmiş: partner kendi telefonunda aynı takvimi, geçmiş döngüleri ve belirti haritasını görür.
  // Son 400 gün yeterli (örüntüler ve 12 döngülük grafik için). Widget için gönderilmez, orada gerekmez.
  if (!all && !legacyShare()) {
    const from = fromDayNum(todayNum() - 400);
    out.hist = {
      periods: state.periods.map((p) => ({ start: p.start, end: p.end, confirmed: p.confirmed })),
      days: state.days.filter((d) => d.date >= from).map((d) => ({ date: d.date, mucus: d.mucus, bleeding: d.bleeding, sym: d.sym })),
      cfg: coreSettings(),
    };
  }
  return out;
}

async function maybePublish(r) {
  if (!serverReady()) return;
  // Aynı anda iki gönderim olmasın: eskisi sonra varırsa sunucuda eski özet kalır.
  // Gönderim sürerken bir değişiklik olduysa bitince bir kez daha denenir.
  if (state.publishBusy) { state.publishAgain = true; return; }
  state.publishBusy = true;
  state.publishAgain = false;
  try {
    const sum = shareSummary(r);
    const h = await cloud.hashText(JSON.stringify(sum) + fromDayNum(todayNum()));
    if (!isSharing() || h === state.settings.share.lastHash) return;
    const s = state.settings.share;
    await biz.publish({ id: s.id, key: s.key, ownerToken: s.ownerToken }, { ...sum, at: Date.now() });
    if (isSharing() && state.settings.share.id === s.id) await saveSettings({ share: { ...state.settings.share, lastHash: h, lastAt: Date.now(), err: '' } });
  } catch (e) {
    if (isSharing()) await saveSettings({ share: { ...state.settings.share, err: e.message || 'Paylaşım güncellenemedi.' } });
  } finally {
    state.publishBusy = false;
    if (state.publishAgain && isSharing()) { state.publishAgain = false; maybePublish(runPrediction()); }
  }
}

// Widget kanalı: sadece bu telefonun widget'ı okur, tüm bilgiler
let widgetBusy = false;
async function maybePublishWidget(r, force) {
  const wd = state.settings.widget;
  if (!wd || !serverReady() || widgetBusy) return;
  widgetBusy = true;
  try {
    const sum = shareSummary(r, true);
    const h = await cloud.hashText(JSON.stringify(sum) + fromDayNum(todayNum()));
    if (!force && h === wd.lastHash) return;
    await biz.publish(wd, { ...sum, at: Date.now() });
    await saveSettings({ widget: { ...state.settings.widget, lastHash: h } });
  } catch { /* sonra tekrar denenir */ } finally { widgetBusy = false; }
}

async function widgetScript() {
  let cfg;
  if (isPartner()) {
    const p = state.settings.partner;
    cfg = { api: API_BASE, id: p.id, key: p.key, token: p.token, name: (state.bizData && state.bizData.summary && state.bizData.summary.name) || '' };
  } else {
    if (!state.settings.widget) {
      const ch = biz.newChannel();
      await biz.openChannel(ch);
      await saveSettings({ widget: { ...ch, lastHash: '' } });
    }
    await maybePublishWidget(runPrediction(), true);
    const wd = state.settings.widget;
    cfg = { api: API_BASE, id: wd.id, key: wd.key, token: wd.ownerToken, name: '' };
  }
  const [tpl, seal] = await Promise.all([fetch('./widget-template.js').then((r) => r.text()), fetch('./seal.js').then((r) => r.text())]);
  return tpl.replace('/*CFG*/{}', JSON.stringify(cfg)).replace('/*SEAL*/', seal.replace(/^export /gm, ''));
}

function widgetSettingsHtml() {
  if (!serverReady()) return '';
  return `<section class="section"><h3>Widget</h3><div class="group" style="padding:16px 18px;display:flex;flex-direction:column;gap:12px">
    <p class="small muted">iPhone web uygulamalarına widget izni vermiyor. Ücretsiz <b>Scriptable</b> uygulamasıyla ana ekrana ve kilit ekranına Evre widget'ı koyabilirsin.</p>
    <ol class="small" style="margin:0;padding-left:20px;line-height:1.6">
      <li>App Store’dan Scriptable’ı indir.</li>
      <li>Aşağıdaki düğmeyle betiği kopyala.</li>
      <li>Scriptable’da + ile yeni betik aç, yapıştır, adını “Evre” koy.</li>
      <li>Ana ekrana ya da kilit ekranına Scriptable widget’ı ekle, düzenleyip Script olarak Evre’yi seç.</li>
    </ol>
    <button class="btn primary" data-act="widget-copy">Widget betiğini kopyala</button>
    <span class="xs muted">Betikte senin şifre anahtarın var, kimseyle paylaşma. Widget parametresine “sade” yazarsan sadece döngü günü görünür.</span>
  </div></section>`;
}

// ---------- bildirim aboneliğini taze tut ----------
// iOS aboneliği zaman zaman değiştirebiliyor ya da silebiliyor. Service worker güncellenince de sunucunun
// hangi bildirim biçimini göndereceği değişiyor. Bu yüzden günde bir ve sürüm değişince yeniden kayıt olunur.
let resyncing = false;
async function resyncPush() {
  const n = notifyCfg();
  if (!n.enabled || !n.id || resyncing || !serverReady() || !pushSupported() || Notification.permission !== 'granted') return;
  resyncing = true;
  try {
    const swv = await swVersion();
    if (swv === n.swv && Date.now() - (n.regAt || 0) < 20 * 3600000) return;
    const cfg = await updatePush(n);
    // Sunucudaki kayıt yeniden kurulmuş olabilir: uyarı listesi de yeniden gönderilsin
    await saveSettings({ notify: { ...notifyCfg(), swv: cfg.swv, regAt: cfg.regAt, err: '', alertsHash: '' } });
  } catch (e) {
    await saveSettings({ notify: { ...notifyCfg(), err: e.message || 'Bildirim kaydı yenilenemedi.' } });
  } finally { resyncing = false; }
}

// ---------- zamanlanmış uyarılar ----------
// Plan değişince (yeni regl, tahmin kayması, ayar) liste baştan gönderilir. Sunucu eski listeyi siler.
let alertBusy = false;
// Anlık olaylar (yumurtlama doğrulandı, şiddetli belirti): birkaç dakika sonra partnere gider.
// Bu sürede geri alınırsa (belirti düşürüldü, kayıt silindi) koşulu tutmadığı için listeden düşer.
function addShareEvent(ev) {
  const sh = state.settings.share;
  if (!isSharing() || legacyShare()) return Promise.resolve();
  const old = (sh.events || []).find((e) => e.key === ev.key);
  // Henüz gitmemiş bir kayıt olayı varsa toplu bildirim olur: ilk önceki hal korunur, süre yeniden başlar
  if (old && 'before' in old && Date.now() < old.at) ev = { ...ev, before: old.before };
  const events = (sh.events || []).filter((e) => e.key !== ev.key && Date.now() < e.at + 10 * 60000);
  return saveSettings({ share: { ...sh, events: [...events, ev].slice(-8) } });
}

// Gün kaydı değişti: 2 dakika sonra partnere ne girildiği gider. Bu sürede başka dokunuşlar aynı bildirime eklenir.
function entryEvent(iso, prevLog) {
  if (!entryPushOn()) return Promise.resolve();
  return addShareEvent({ key: `log:${iso}`, type: 'log', iso, before: logKey(prevLog), at: Date.now() + 2 * 60000 });
}
// Regl kaydı değişti (bugünkü/dünkü başlangıç hariç: onun "regl başladı" bildirimi ayrı)
function periodEvent(what, start, end) {
  if (!entryPushOn()) return Promise.resolve();
  return addShareEvent({ key: `per:${what}:${start}`, type: 'period', what, start, end: end || null, at: Date.now() + 2 * 60000 });
}

function eventMsg(e, r, name) {
  if (e.type === 'peak') {
    return r.peak && r.peak.confirmed && r.peak.date === e.iso ? peakMsg(name, toDayNum(e.iso), r.peak.probable, r.current.ovulationHalf) : null;
  }
  if (e.type === 'log') {
    const d = state.dayIdx.get(e.iso) || null;
    // Geri alındıysa ya da aynı hale döndüyse gitmez
    if (logKey(d) === e.before) return null;
    return logMsg(name, toDayNum(e.iso), todayNum(), d);
  }
  if (e.type === 'period') {
    const p = state.periods.find((x) => x.start === e.start);
    if (e.what === 'delete') return p ? null : periodMsg(name, 'delete', toDayNum(e.start));
    if (!p) return null;
    if (e.what === 'end') return p.end === e.end ? periodMsg(name, 'end', toDayNum(e.start), toDayNum(e.end)) : null;
    return periodMsg(name, e.what, toDayNum(e.start));
  }
  if (e.type === 'sym') {
    const d = state.dayIdx.get(e.iso);
    const label = (SYMPTOMS.find(([k]) => k === e.k) || [])[1];
    return d && d.sym && d.sym[e.k] === 3 && label ? symMsg(name, label) : null;
  }
  return null;
}

let alertAgain = false;
async function syncAlerts(r) {
  if (isPartner() || !serverReady()) return;
  if (alertBusy) { alertAgain = true; return; }
  alertBusy = true;
  alertAgain = false;
  try {
    let n = notifyCfg();
    const ownOn = !!(n.enabled && n.id && state.settings.alertsOn !== false);
    const partnerOn = partnerAlertsOn();
    const picks = effectivePicks();
    const extras = partnerOn && !legacyShare();
    // Yumurtlama bu hafta doğrulandıysa bir kez haber ver
    if (extras && picks.dogurgan && r.peak && r.peak.confirmed && r.peak.date !== (state.settings.share.peakSent || '') && todayNum() - toDayNum(r.peak.date) <= 7) {
      await saveSettings({ share: { ...state.settings.share, peakSent: r.peak.date } });
      await addShareEvent({ key: `peak:${r.peak.date}`, type: 'peak', iso: r.peak.date, at: Date.now() + 60000 });
    }
    const sh = state.settings.share || {};
    const name = sh.myName || '';
    const plan = planAlerts(r, { own: ownOn, partner: partnerOn, picks, name, extras });
    // Yeni regl başlangıcı: birkaç dakika sonra partnere "başladı" gider. Geri alınırsa listeden düşer.
    const sa = sh.startAlert;
    if (partnerOn && sa && (picks.tahmin || picks.evre) && state.periods.some((p) => p.start === sa.iso) && Date.now() < sa.at + 10 * 60000) {
      plan.partner.push({ at: sa.at, msg: startedMsg(name) });
    }
    if (extras) {
      for (const e of sh.events || []) {
        if (Date.now() >= e.at + 10 * 60000) continue;
        const msg = eventMsg(e, r, name);
        if (msg) plan.partner.push({ at: e.at, msg });
      }
    }
    plan.partner = plan.partner.sort((x, y) => x.at - y.at).slice(0, 12);
    if (n.enabled && n.id) {
      const h = await cloud.hashText(JSON.stringify(plan.own));
      if (h !== n.alertsHash) {
        if (!n.alertKey) n = { ...n, alertKey: newAlertKey() };
        const boxes = await Promise.all(plan.own.map(async (x) => ({ at: x.at, box: await sealAlert(n.alertKey, x.msg) })));
        await setAlerts(n, boxes);
        await saveSettings({ notify: { ...notifyCfg(), alertKey: n.alertKey, alertsHash: h } });
      }
    }
    if (isSharing()) {
      const h = await cloud.hashText(JSON.stringify(plan.partner));
      if (h !== sh.alertsHash) {
        const boxes = await Promise.all(plan.partner.map(async (x) => ({ at: x.at, box: await sealAlert(sh.key, x.msg) })));
        await biz.setShareAlerts(sh, boxes);
        await saveSettings({ share: { ...state.settings.share, alertsHash: h } });
      }
    }
  } catch { /* çevrimdışı: bir sonraki açılışta tekrar denenir */ } finally {
    alertBusy = false;
    if (alertAgain) { alertAgain = false; syncAlerts(runPrediction()); }
  }
}

// Bildirimler açıksa, karşı taraf not yazınca bu telefona haber gelsin
let linking = false;
async function ensureLinks() {
  const n = notifyCfg();
  const ch = channelRef();
  if (!ch || !n.enabled || !n.id || linking) return;
  const holder = isPartner() ? 'partner' : 'share';
  if (state.settings[holder].linkedSub === n.id) return;
  linking = true;
  try {
    await biz.linkSub(ch.id, ch.token, n.id, n.token);
    await saveSettings({ [holder]: { ...state.settings[holder], linkedSub: n.id } });
  } catch { /* sonra tekrar denenir */ } finally { linking = false; }
}

// Tek dokunuşla durum: sahibi kendi hâlini, partner hazır bir cevabı gönderir.
// Not olarak saklanır ve karşı tarafa metniyle bildirim gider.
const QUICK_OWNER = ['Bugün halsizim', 'Kramp var, sıcak su torbası iyi gelir', 'Biraz yalnız kalmak istiyorum', 'Sarılmaya ihtiyacım var', 'Tatlı bir şey çok iyi olur', 'Bugün iyiyim'];
const QUICK_PARTNER = ['Yanındayım', 'Geliyorum', 'Bir şey getireyim mi?', 'Sen dinlen, ben hallederim', 'Seni seviyorum'];

function quickHtml() {
  const list = isPartner() ? QUICK_PARTNER : QUICK_OWNER;
  return `<section class="section" aria-labelledby="qk-h"><h2 id="qk-h">${isPartner() ? 'Hızlı cevap' : 'Durumunu gönder'}</h2>
    <div class="chips sym">${list.map((t, i) => `<button class="sym-btn" data-act="quick-note" data-i="${i}">${esc(t)}</button>`).join('')}</div>
    <span class="xs muted">Dokununca not olarak gider ve partnerine bildirimle ulaşır.</span></section>`;
}

function notesHtml(ch, d) {
  const myName = (isPartner() ? state.settings.partner.myName : state.settings.share.myName) || 'Sen';
  const notes = (d && d.notes) || [];
  const list = notes.length
    ? notes.slice(-30).map((n) => {
      const mine = n.from === ch.me;
      return `<div class="bubble ${mine ? 'me' : 'them'}"><p>${esc(n.text)}</p><span class="xs">${mine ? 'Sen' : esc(n.name || 'Partnerin')}, ${ago(n.at)}</span></div>`;
    }).join('')
    : '<p class="small muted" style="text-align:center;padding:8px 0">Henüz not yok. İlk notu sen yaz.</p>';
  return `<section class="section" aria-labelledby="nt-h"><h2 id="nt-h">Notlar</h2>
    <div class="notes">${list}</div>
    <div class="note-box"><label for="note-text" class="visually-hidden">Not</label><textarea id="note-text" rows="2" maxlength="500" placeholder="${esc(myName)} olarak kısa bir not yaz"></textarea>
      <button class="btn primary" data-act="biz-note">Gönder</button></div>
    <span class="xs muted">Notlar uçtan uca şifreli. Sunucu içeriğini okuyamaz.</span></section>`;
}

function legacyNoticeHtml() {
  const s = state.settings.share;
  const narrow = oldPicksNarrow(s);
  const hidden = narrow ? SHARE_PICKS.filter(([k]) => s.picks && s.picks[k] === false).map(([, t]) => t.toLowerCase()) : [];
  if (narrow && s.notifyPartner === false) hidden.push('regl bildirimleri');
  hidden.push('tüm geçmişin (takvim, döngüler, akıntı ve belirti kayıtları)', 'doğurgan pencere, yumurtlama ve şiddetli belirti bildirimleri');
  return `<div class="notice warn" style="display:flex;flex-direction:column;gap:10px">
    <p class="small"><b>Paylaşım artık her şeyi kapsıyor.</b> Şu an partnerin şunları görmüyor: ${hidden.join(', ')}. Devam edersen bunlar da paylaşılır. Paylaşımı kapatırsan partnerine kapandığı bildirilir.</p>
    <div class="row"><button class="btn primary" style="flex:1" data-act="share-ack">Devam et</button><button class="btn" style="flex:1" data-act="biz-ask-close">Paylaşımı kapat</button></div></div>`;
}

function viewBiz() {
  const today = todayNum();
  const head = `${topBar(today)}<h2 style="font-size:28px">${isPartner() ? 'Notlar' : 'Biz'}</h2>`;
  if (!serverReady()) return `${head}<p class="muted">Sunucu kurulmadı.</p>`;
  if (isPartner()) {
    const ch = channelRef();
    const d = state.bizData;
    if (d && d.closed) return `${head}<div class="notice warn">Paylaşım kapatılmış. Yeniden bağlanmak için yeni bir davet bağlantısı gerekiyor.</div><button class="btn" data-act="biz-leave">Bağlantıyı kaldır</button>`;
    return `${head}${state.bizErr ? `<div class="notice warn small">${esc(state.bizErr)}</div>` : ''}${d && d.summary ? quickHtml() : ''}${notesHtml(ch, d)}`;
  }
  const s = state.settings.share || {};
  if (!s.on) {
    return `${head}
      <section class="hero" style="padding:24px 22px">${starsSvg()}
        <div class="hero-text" style="align-items:flex-start;text-align:left;gap:10px">
          <span class="hero-day" style="font-size:28px">Partnerinle paylaş</span>
          <span class="hero-phase">Partnerin döngünü, tahminleri, tüm takvimini ve kayıtlarını kendi telefonunda görür. Birbirinize destek notu yazabilirsiniz. Her şey uçtan uca şifreli, sunucu içeriği okuyamaz.</span>
        </div></section>
      <div class="group">
        <div class="item"><label class="t" for="b-me"><span>Adın</span><span class="xs muted">Partnerin bunu görür.</span></label><input id="b-me" class="text-in" data-bset="myName" value="${esc(s.myName || '')}" maxlength="24"></div>
        <div class="item"><label class="t" for="b-p"><span>Partnerinin adı</span></label><input id="b-p" class="text-in" data-bset="partnerName" value="${esc(s.partnerName || '')}" maxlength="24"></div>
      </div>
      <button class="btn primary big" data-act="biz-open">Paylaşımı aç</button>
      <p class="note">Paylaşımı istediğin an kapatabilirsin. Kapatınca sunucudaki her şey silinir ve partnerine kapandığı bildirilir.</p>
      <button class="btn link" data-act="open-join">Partnerin seni davet ettiyse bağlantıyı yapıştır</button>`;
  }
  const d = state.bizData;
  const pname = esc(s.partnerName || 'Partnerin');
  const pnameMid = esc(s.partnerName || 'partnerin');
  const picks = effectivePicks();
  const status = d && d.joinedAt
    ? `<div class="item"><span class="t"><span>${pname} bağlandı</span><span class="xs muted">Son güncelleme ${ago(s.lastAt)}</span></span><span class="badge ok">${ICON.check}Açık</span></div>`
    : `<div class="item"><span class="t"><span>Bağlantı bekleniyor</span><span class="xs muted">Davet bağlantısını sadece ${pnameMid} ile paylaş. Bağlantıyı alan herkes aşağıdaki bilgileri görebilir.</span></span></div>
       <div class="item"><button class="btn" style="flex:1" data-act="biz-invite">Daveti gönder</button><button class="btn" style="flex:1" data-act="biz-copy">Bağlantıyı kopyala</button></div>`;
  return `${head}
    ${s.err ? `<div class="notice warn small">${esc(s.err)}</div>` : ''}
    <div class="group">${status}</div>
    ${legacyShare() ? legacyNoticeHtml() : ''}
    ${d && d.joinedAt ? quickHtml() : ''}
    <section class="section"><h3>${pname} neleri görüyor?</h3><div class="group">
      ${SHARE_PICKS.filter(([k]) => picks[k]).map(([, t, sub]) => `<div class="item"><span class="t"><span>${t}</span><span class="xs muted">${sub}</span></span><span class="badge ok">${ICON.check}</span></div>`).join('')}
      ${legacyShare() ? '' : `<div class="item"><span class="t"><span>Tüm geçmiş</span><span class="xs muted">Takvim, geçmiş döngüler, akıntı ve belirti kayıtları, belirti haritası</span></span><span class="badge ok">${ICON.check}</span></div>`}
      ${partnerAlertsOn() ? `<div class="item"><span class="t"><span>Bildirimler</span><span class="xs muted">Regl yaklaşınca, başlayınca ve gecikince${legacyShare() ? '' : ', doğurgan pencere başlayınca, yumurtlama doğrulanınca ve şiddetli bir belirti girince'} ${pnameMid} telefonundan haberdar olur.</span></span><span class="badge ok">${ICON.check}</span></div>` : ''}
      ${legacyShare() ? '' : `<div class="item"><span class="t"><span>Kayıt bildirimleri</span><span class="xs muted">Bir gün kaydı ya da regl kaydı girdiğinde ${pnameMid} telefonuna 2 dakika sonra ne girdiğin yazar. Art arda girdiklerin tek bildirimde toplanır.</span></span><button class="switch" role="switch" aria-checked="${entryPushOn()}" data-act="entry-push" aria-label="Kayıt bildirimleri"><span></span></button></div>`}
    </div><p class="xs muted" style="padding:8px 6px 0">Görmesini istemediğin bir şey olursa paylaşımı kapatabilirsin. Kapatınca sunucudaki her şey silinir.</p></section>
    <section class="section"><h3>Adlar</h3><div class="group">
      <div class="item"><label class="t" for="b-me"><span>Adın</span><span class="xs muted">Bildirimlerde ve notlarda görünür.</span></label><input id="b-me" class="text-in" data-bset="myName" value="${esc(s.myName || '')}" maxlength="24"></div>
      <div class="item"><label class="t" for="b-p"><span>Partnerinin adı</span></label><input id="b-p" class="text-in" data-bset="partnerName" value="${esc(s.partnerName || '')}" maxlength="24"></div>
    </div></section>
    ${notesHtml(channelRef(), d)}
    <button class="btn danger" data-act="biz-ask-close">Paylaşımı kapat</button>`;
}

function partnerPhase(s, today) {
  if (!s.start) return null;
  const start = toDayNum(s.start);
  const day = today - start + 1;
  const next = s.next ? toDayNum(s.next) : null;
  let phase = null;
  // En olası günün kendisi gecikme değil (tahmin motoruyla aynı kural)
  if (next !== null && today > next) phase = 'gecikmis';
  else if (day <= (s.periodLength || 5)) phase = 'regl';
  else if (s.ovulation) phase = today <= toDayNum(s.ovulation) ? 'folikuler' : 'luteal';
  return { day, phase };
}

// Paylaşılan özetteki yüksek ihtimalli doğurgan günler. Alan hiç yoksa (eski sürüm) undefined döner.
function highOf(s) {
  if (!('fertileHighFrom' in s)) return { fertileHighFrom: undefined, fertileHighTo: undefined };
  return { fertileHighFrom: s.fertileHighFrom ? toDayNum(s.fertileHighFrom) : null, fertileHighTo: s.fertileHighTo ? toDayNum(s.fertileHighTo) : null };
}

function viewPartnerHome() {
  const today = todayNum();
  const p = state.settings.partner;
  const d = state.bizData;
  if (!d) return `${topBar(today)}<section class="hero" style="padding:28px 22px">${starsSvg()}<div class="hero-text"><span class="hero-phase">Yükleniyor…</span></div></section>`;
  if (d.closed) return `${topBar(today)}<div class="notice warn">Paylaşım kapatılmış. Yeniden görmek için partnerinden yeni bir davet bağlantısı iste.</div><button class="btn" data-act="biz-leave">Bağlantıyı kaldır</button>`;
  const s = d.summary;
  const name = esc((s && s.name) || p.ownerName || 'Partnerin');
  if (!s) return `${topBar(today)}<section class="hero" style="padding:28px 22px">${starsSvg()}<div class="hero-text"><span class="hero-day" style="font-size:26px">Bağlandın</span><span class="hero-phase">${name} henüz bir şey paylaşmadı. Paylaşınca burada görünecek.</span></div></section>`;
  const ph = partnerPhase(s, today);
  // Kadran için tahmin nesnesi: sadece paylaşılan alanlarla
  let dial = '';
  if (ph && s.cycleLength) {
    const start = toDayNum(s.start);
    const L = s.cycleLength;
    const ov = s.ovulation ? toDayNum(s.ovulation) : start + Math.round(L / 2);
    const fake = {
      state: 'tamam', cycleLength: L, cycleDay: ph.day, periodLength: s.periodLength || 5, phase: ph.phase || 'folikuler',
      current: { start, ovulation: ov, fertileFrom: s.fertileFrom ? toDayNum(s.fertileFrom) : start + 999, fertileTo: s.fertileTo ? toDayNum(s.fertileTo) : start + 999, ...highOf(s), next: s.next ? toDayNum(s.next) : start + L },
    };
    dial = `<div class="dial">${dialSvg(fake)}</div>`;
  }
  const lines = [];
  if (ph) lines.push(`<span class="hero-day">${ph.day}. gün</span><span class="hero-phase">${ph.phase ? PHASE[ph.phase] : 'Döngünün günü'}</span>`);
  else lines.push(`<span class="hero-day" style="font-size:28px">${name}</span>`);
  // Geçmiş paylaşılıyorsa tahmin bugünün tarihiyle burada yapılır (özet eski kalmış olabilir)
  const rp = s.hist ? withOwnerData(() => runPrediction()) : null;
  const pill = (txt, maybe) => `<div class="row" style="justify-content:center;margin-top:4px"><span class="pill fertile${maybe ? ' maybe' : ''}">${txt}</span></div>`;
  if (s.fertileFrom && rp && rp.state === 'tamam' && rp.fertile) {
    // Sahibinin ekranındaki hapın aynısı
    if (rp.fertile.level) lines.push(pill(fertilePillText(rp, today), rp.fertile.level !== 'yuksek'));
  } else if (s.fertileFrom && today >= toDayNum(s.fertileFrom) && today <= toDayNum(s.fertileTo)) {
    // 0.12.0 öncesi özetlerde yüksek kademe yok
    const hi = highOf(s);
    const inHigh = hi.fertileHighFrom !== undefined && hi.fertileHighFrom !== null && today >= hi.fertileHighFrom && today <= hi.fertileHighTo;
    const txt = hi.fertileHighFrom === undefined ? 'Doğurgan pencere' : inHigh ? 'Doğurgan günler' : 'Doğurgan olabilir';
    lines.push(pill(txt, txt === 'Doğurgan olabilir'));
  }
  if (rp && rp.state === 'tamam' && rp.late) {
    lines.push(lateLines(rp.late, rp.withinRange ? 'Regl henüz başlamadı' : `Regl <b>${rp.lateDays} gün</b> gecikti`, today));
  } else if (s.nextFrom) {
    const nf = toDayNum(s.nextFrom), nt = toDayNum(s.nextTo), nx = toDayNum(s.next);
    lines.push(today > nt ? `<span class="hero-next">Regl beklenen aralığı geçti</span>` : `<span class="hero-next">Sonraki regl <b>${range(nf, nt)}</b></span><span class="xs" style="color:#BDB5E8">En olası ${dm(nx)}, ${rel(nx, today)}</span>`);
  }
  if (s.ovulation) lines.push(`<span class="hero-ov">Yumurtlama ${s.ovSource === 'akinti' ? `${dm(toDayNum(s.ovulation))} ±${s.ovulationHalf || 2} gün, akıntıya göre` : s.ovSource === 'akinti-olasi' ? `${dm(toDayNum(s.ovulation))} ±${s.ovulationHalf || 3} gün, kremsi akıntıya göre` : `tahmini ${dm(toDayNum(s.ovulation))}, ±${s.ovulationHalf || 3} gün`}</span>`);
  const hidden = SHARE_PICKS.filter(([k]) => s.picks && !s.picks[k]).map(([, t]) => t.toLowerCase());
  const log = s.log && s.log.date === fromDayNum(today) ? s.log : null;
  const logCard = log ? `<div class="group" style="padding:14px 18px"><div class="row" style="flex-wrap:wrap;gap:8px"><span class="small" style="font-weight:600">Bugünkü kayıt</span>${typeof log.mucus === 'number' ? `<span class="pill-s t-m">Akıntı: ${MUCUS_LABELS[log.mucus].toLowerCase()}</span>` : ''}${typeof log.bleeding === 'number' ? `<span class="pill-s t-b">Kanama: ${BLEEDING_LABELS[log.bleeding].toLowerCase()}</span>` : ''}${symTags(log.sym, (c, t) => `<span class="pill-s ${c}">${t}</span>`).join('')}</div></div>` : '';
  const ch = channelRef();
  const lastTheirs = d.notes.filter((n) => n.from !== ch.me).slice(-1)[0];
  return `${topBar(today)}
    <section class="hero" aria-label="${name} paylaşıyor">${starsSvg()}${dial}
      <div class="hero-text"><span class="xs" style="color:#BDB5E8">${name} paylaşıyor</span>${lines.join('')}</div>
    </section>
    ${logCard}
    ${lastTheirs ? `<a class="group" href="#/biz" style="display:block;padding:16px 18px;text-decoration:none"><span class="xs muted">${esc(lastTheirs.name || name)}, ${ago(lastTheirs.at)}</span><p style="margin-top:4px">${esc(lastTheirs.text)}</p></a>` : ''}
    <a class="btn big" href="#/biz">Not yaz</a>
    <p class="note">Son güncelleme ${ago(s.publishedAt || s.at)}.${hidden.length ? ` Paylaşılmayanlar: ${hidden.join(', ')}.` : ''}</p>`;
}

function viewPartnerCalendar() {
  const today = todayNum();
  const out = withOwnerData(() => viewCalendar(runPrediction()));
  if (out !== null) {
    const s = state.bizData.summary;
    const name = esc((s && s.name) || state.settings.partner.ownerName || 'Partnerin');
    return out.replace(topBar(today), `${topBar(today)}<p class="xs muted" style="margin-top:-8px">${name} paylaşıyor. Burada sadece görüntüleyebilirsin.</p>`);
  }
  const d = state.bizData;
  const msg = !d ? 'Yükleniyor…' : d.closed ? 'Paylaşım kapatılmış.' : 'Takvim henüz paylaşılmadı. Partnerin uygulamayı güncelleyip paylaşımı onaylayınca burada görünür.';
  return `${topBar(today)}<p class="muted" style="padding:20px 6px">${msg}</p>`;
}

function viewPartnerSettings() {
  const today = todayNum();
  const n = notifyCfg();
  const p = state.settings.partner;
  const sw = (on, act, label) => `<button class="switch" role="switch" aria-checked="${on}" data-act="${act}" aria-label="${label}"><span></span></button>`;
  let notifyBody;
  if (!pushSupported()) notifyBody = '<div class="item"><span class="t"><span>Bu tarayıcı bildirim desteklemiyor</span></span></div>';
  else if (!isStandalone()) notifyBody = '<div class="item"><span class="t"><span>Önce ana ekrana ekle</span><span class="xs muted">Safari’de Paylaş > Ana Ekrana Ekle. Sonra Evre’yi oradan aç.</span></span></div>';
  else notifyBody = `<div class="item"><span class="t"><span>Not bildirimleri</span><span class="xs muted">Partnerin not yazınca, regli yaklaşınca ya da başlayınca ve Evre güncellenince haber verir.</span></span>${sw(n.enabled, n.enabled ? 'notify-off' : 'notify-on', 'Not bildirimleri')}</div>
    ${n.enabled ? `<div class="item"><span class="t"><span>Deneme</span></span><button class="btn" data-act="notify-test">Gönder</button></div>${pushLogItem(n)}` : ''}`;
  return `${topBar(today)}<h2 style="font-size:28px">Ayarlar</h2>
    <section class="section"><h3>Bildirimler</h3><div class="group">${notifyBody}</div></section>
    <section class="section"><h3>Görünüm</h3><div class="group"><div class="item"><span class="t"><span>Tema</span></span>
      <div class="seg">${[['sistem', 'Sistem'], ['acik', 'Açık'], ['koyu', 'Koyu']].map(([v, t]) => `<button data-act="theme" data-v="${v}" aria-pressed="${(state.settings.theme || 'sistem') === v}">${t}</button>`).join('')}</div></div></div></section>
    ${widgetSettingsHtml()}
    <section class="section"><h3>Partner modu</h3><div class="group">
      <div class="item"><label class="t" for="pb-me"><span>Adın</span><span class="xs muted">Notlarında görünür.</span></label><input id="pb-me" class="text-in" data-pset="myName" value="${esc(p.myName || '')}" maxlength="24"></div>
      <div class="item"><span class="t"><span>Bağlantıyı kaldır</span><span class="xs muted">Bu telefon artık paylaşımı görmez.</span></span><button class="btn danger" data-act="biz-leave">Kaldır</button></div>
    </div></section>
    <div class="row" style="justify-content:center"><span class="note" style="padding:0">Evre ${VERSION}</span><button class="btn link" data-act="whatsnew">Neler yeni?</button></div>`;
}

// ---------- yönlendirme ----------

function route() {
  const h = location.hash.replace(/^#\/?/, '').split('?')[0];
  return ['takvim', 'ayarlar', 'biz', 'bildirimler'].includes(h) ? h : '';
}

function maybeWhatsNew() {
  if (!state.settings.onboarded || state.sheet) return;
  const seen = state.settings.seenVersion;
  if (seen === VERSION) return;
  const list = seen ? CHANGES.filter((c) => newer(c.v, seen)) : CHANGES.slice(0, 1);
  saveSettings({ seenVersion: VERSION });
  if (list.length) openSheet({ type: 'whatsnew', list });
}

function render() {
  applyTheme();
  if (!state.periods.length && !state.settings.onboarded) {
    renderNav(null);
    app.innerHTML = viewOnboarding();
    return;
  }
  const r = runPrediction();
  const rt = route();
  renderNav(rt);
  if (rt === 'bildirimler') {
    // Açılınca hepsi okunmuş sayılır. Yeni olanlar bu açılışta işaretli kalır.
    const seenBefore = state.settings.inboxSeen || 0;
    const last = (state.inbox || [])[0];
    if (last && last.at > seenBefore) { state.settings.inboxSeen = last.at; saveSettings({ inboxSeen: last.at }); }
    app.innerHTML = viewInbox(seenBefore);
    refreshInbox();
  } else if (isPartner()) app.innerHTML = rt === 'biz' ? viewBiz() : rt === 'ayarlar' ? viewSettings(r) : rt === 'takvim' ? viewPartnerCalendar() : viewPartnerHome();
  else app.innerHTML = rt === 'takvim' ? viewCalendar(r) : rt === 'ayarlar' ? viewSettings(r) : rt === 'biz' ? viewBiz() : viewHome(r);
  if (rt === 'biz') markNotesSeen();
  if (isPartner() || isSharing()) { if (rt === 'biz' || rt === '' || (isPartner() && rt === 'takvim')) refreshBiz(); }
  if (isSharing()) maybePublish(r);
  if (!isPartner() && state.settings.widget) maybePublishWidget(r);
  syncAlerts(r);
  ensureLinks();
  const strip = document.getElementById('strip');
  const t = strip && strip.querySelector('.wd.today');
  if (t) strip.scrollLeft = t.offsetLeft - strip.clientWidth / 2 + t.clientWidth / 2;
  syncSummary(r);
  maybeWhatsNew();
}

// ---------- olaylar ----------

function conflictFor(iso) {
  const n = toDayNum(iso);
  const near = analyzeCycles(state.periods).periods.find((p) => p.s !== n && Math.abs(n - p.s) < 10);
  return near ? near.start : null;
}

async function addStart(iso) {
  await db.savePeriod({ start: iso });
  // Bugün ya da dün başladıysa partnere birkaç dakika sonra haber gider (geri alma süresi bırakılır)
  if (isSharing() && toDayNum(iso) >= todayNum() - 1) {
    await saveSettings({ share: { ...state.settings.share, startAlert: { iso, at: Date.now() + 3 * 60000 } } });
  } else await periodEvent('start', iso);
  await load();
}

async function reportLogged(iso) {
  if (iso !== fromDayNum(todayNum())) return;
  const n = notifyCfg();
  if (!n.enabled) return;
  try {
    await markLogged(n, iso);
    if (n.pending) await saveSettings({ notify: { ...n, pending: null } });
  } catch {
    // Çevrimdışıysa sonra tekrar denenir
    await saveSettings({ notify: { ...n, pending: iso } });
  }
}

async function onAct(el, ev) {
  const a = el.dataset.act;
  const today = todayNum();
  switch (a) {
    case 'ob-next':
      if (state.ob === 2 && state.obCycle) state.settings.cycleLength = state.obCycle;
      state.ob += 1; render(); break;
    case 'ob-cycle': state.obCycle = Number(el.dataset.v); render(); break;
    case 'ob-finish': {
      const v = document.getElementById('ob-date').value;
      if (!v || toDayNum(v) > today) { toast('Geçerli bir gün seç.'); return; }
      await saveSettings({ onboarded: true, seenVersion: VERSION });
      await addStart(v);
      db.askPersistence();
      render(); break;
    }
    case 'ob-skip':
      await saveSettings({ onboarded: true, seenVersion: VERSION });
      db.askPersistence();
      render(); break;

    case 'log': {
      const iso = el.dataset.date;
      const field = el.dataset.f;
      const v = Number(el.dataset.v);
      const prevLog = state.dayIdx.get(iso) ? { ...state.dayIdx.get(iso) } : null;
      const cur = { ...(prevLog || { date: iso }) };
      if (cur[field] === v) delete cur[field]; else cur[field] = v;
      await db.saveDay(cur);
      await entryEvent(iso, prevLog);
      const label = field === 'mucus' ? 'Akıntı' : 'Kanama';
      toast(typeof cur[field] === 'number' ? `${label} kaydedildi.` : `${label} kaldırıldı.`, () => db.saveDay(prevLog || { date: iso }));
      await load();
      if (state.sheet && state.sheet.type === 'day') renderSheet();
      render();
      reportLogged(iso);
      // Kanama girildi ama yakında bir regl başlangıcı yoksa sor
      if (field === 'bleeding' && cur.bleeding >= 2) {
        const n = toDayNum(iso);
        const ps = analyzeCycles(state.periods).periods;
        const covered = ps.some((p) => n >= p.s && n <= p.s + 9);
        if (!covered) openSheet({ type: 'bleed-start', date: iso });
      }
      break;
    }
    case 'sym': case 'sym-none': {
      const iso = el.dataset.date;
      const prevLog = state.dayIdx.get(iso) ? { ...state.dayIdx.get(iso) } : null;
      const cur = { ...(prevLog || { date: iso }) };
      let msg;
      if (a === 'sym-none') {
        const isNone = cur.sym && Object.keys(cur.sym).length === 0;
        if (isNone) { delete cur.sym; msg = 'Kaldırıldı.'; } else { cur.sym = {}; msg = 'Belirti yok olarak kaydedildi.'; }
      } else {
        const k = el.dataset.k;
        const sym = { ...(cur.sym || {}) };
        const v = ((sym[k] || 0) + 1) % 4;
        if (v) sym[k] = v; else delete sym[k];
        if (Object.keys(sym).length) cur.sym = sym; else delete cur.sym;
        const label = SYMPTOMS.find(([x]) => x === k)[1];
        msg = v ? `${label}: ${SEVERITY_LABELS[v].toLowerCase()}.` : `${label} kaldırıldı.`;
        // Bugün şiddetli işaretlendiyse partnere birkaç dakika sonra haber gider (fikir değişirse gitmez)
        // Kayıt bildirimi kapalıysa en azından şiddetli belirti haber verilir
        if (!entryPushOn() && v === 3 && iso === fromDayNum(todayNum())) await addShareEvent({ key: `sym:${iso}:${k}`, type: 'sym', iso, k, at: Date.now() + 2 * 60000 });
      }
      await db.saveDay(cur);
      await entryEvent(iso, prevLog);
      toast(msg, () => db.saveDay(prevLog || { date: iso }));
      await load();
      if (state.sheet && state.sheet.type === 'day') renderSheet();
      render();
      reportLogged(iso);
      break;
    }
    case 'bleed-yes': await addStart(el.dataset.date); closeSheet(); render(); toast('Regl başlangıcı kaydedildi.', restorePeriod(null, el.dataset.date)); break;
    case 'clear-day': {
      const prevLog = state.dayIdx.get(el.dataset.date);
      await db.saveDay({ date: el.dataset.date }); await entryEvent(el.dataset.date, prevLog); await load(); renderSheet(); render();
      toast('Günün kaydı temizlendi.', () => db.saveDay(prevLog));
      break;
    }
    case 'more-logs': state.showAllLogs = true; render(); break;
    case 'edit-period': openSheet({ type: 'period', start: el.dataset.start }); break;
    case 'save-period': {
      const oldStart = el.dataset.start;
      const prev = state.periods.find((x) => x.start === oldStart);
      const start = document.getElementById('pe-start').value;
      const end = document.getElementById('pe-end').value;
      if (!start || toDayNum(start) > today) { toast('Başlangıç geçerli bir gün olmalı, gelecek olamaz.'); return; }
      if (end && (end < start || toDayNum(end) > today)) { toast('Bitiş, başlangıçtan önce ya da gelecekte olamaz.'); return; }
      if (end && toDayNum(end) - toDayNum(start) > 14) { toast('Bir regl 15 günden uzun olamaz. Tarihleri kontrol eder misin?'); return; }
      if (start !== oldStart && state.periods.some((x) => x.start === start)) { toast('Bu günde zaten bir regl kaydı var.'); return; }
      const next = { start };
      if (end) next.end = end;
      if (prev && prev.confirmed) next.confirmed = true;
      if (start !== oldStart) await db.deletePeriod(oldStart);
      await db.savePeriod(next);
      if (start !== oldStart || (prev && prev.end) !== next.end) await periodEvent('edit', start);
      await load(); closeSheet(); render();
      toast('Regl kaydı güncellendi.', restorePeriod(prev, start));
      break;
    }

    case 'open-start': openSheet({ type: 'start', value: el.dataset.preset || null }); break;
    case 'sheet-set': openSheet({ ...state.sheet, value: el.dataset.v, conflict: null }); break;
    case 'save-start': {
      const v = document.getElementById('sheet-date').value;
      if (!v || toDayNum(v) > today) { toast('Gelecek bir gün seçilemez.'); return; }
      if (state.periods.some((p) => p.start === v)) { toast('Bu gün zaten kayıtlı.'); closeSheet(); return; }
      const c = conflictFor(v);
      if (c && state.sheet.conflict !== c) { openSheet({ type: 'start', value: v, conflict: c }); return; }
      await addStart(v); closeSheet(); render(); toast('Regl başlangıcı kaydedildi.', restorePeriod(null, v));
      reportLogged(v);
      break;
    }
    case 'quick-start': {
      const v = fromDayNum(Number(el.dataset.n));
      const c = conflictFor(v);
      if (c) { openSheet({ type: 'start', value: v, conflict: c }); return; }
      await addStart(v); closeSheet(); render(); toast('Regl başlangıcı kaydedildi.', restorePeriod(null, v)); break;
    }
    case 'open-end': {
      const start = el.dataset.start || state.periods.slice().sort((x, y) => (x.start < y.start ? 1 : -1))[0].start;
      openSheet({ type: 'end', start }); break;
    }
    case 'save-end': case 'set-end': {
      const start = el.dataset.start;
      const v = a === 'set-end' ? fromDayNum(Number(el.dataset.n)) : document.getElementById('sheet-date').value;
      if (!v || v < start || toDayNum(v) > today) { toast('Bitiş, başlangıçtan önce ya da gelecekte olamaz.'); return; }
      const p = state.periods.find((x) => x.start === start);
      await db.savePeriod({ ...p, end: v }); await periodEvent('end', start, v); await load(); closeSheet(); render(); toast('Regl bitişi kaydedildi.', restorePeriod(p, start)); break;
    }
    case 'day': openSheet({ type: 'day', n: Number(el.dataset.n) }); break;
    case 'ask-delete': openSheet({ type: 'delete', start: el.dataset.start }); break;
    case 'do-delete': {
      const prev = state.periods.find((x) => x.start === el.dataset.start);
      await db.deletePeriod(el.dataset.start); await periodEvent('delete', el.dataset.start); await load(); closeSheet(); render();
      toast('Regl kaydı silindi.', restorePeriod(prev, null));
      break;
    }
    case 'confirm': case 'unconfirm': {
      const p = state.periods.find((x) => x.start === el.dataset.start);
      const next = { ...p };
      if (a === 'confirm') next.confirmed = true; else delete next.confirmed;
      await db.savePeriod(next); await load(); render(); break;
    }
    case 'inbox-clear':
      await inbox.clear(); state.inbox = []; render(); toast('Bildirim listesi temizlendi.'); break;
    case 'entry-push':
      await saveSettings({ share: { ...state.settings.share, entryPush: !entryPushOn() } });
      render(); break;
    case 'month': {
      let { y, m } = state.calMonth; m += Number(el.dataset.d);
      if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
      state.calMonth = { y, m }; render(); break;
    }

    case 'notify-on': {
      // iOS: izin isteği dokunuşun hemen ardından, başka bir beklemeden önce gelmeli
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast('Bildirim izni verilmedi. Ayarlar > Bildirimler’den açabilirsin.'); return; }
      try {
        const cfg = await enablePush(isPartner() ? { ...notifyCfg(), count: 0 } : notifyCfg());
        // Sunucudaki kayıt yeniden kuruldu: uyarı listesi de yeniden gönderilsin
        await saveSettings({ notify: { ...cfg, alertsHash: '' } });
        render(); toast('Hatırlatmalar açıldı.');
        if (state.dayIdx.has(fromDayNum(today))) reportLogged(fromDayNum(today));
      } catch (e) { toast(e.message || 'Bildirimler açılamadı.'); }
      break;
    }
    case 'notify-off': await saveSettings({ notify: await disablePush(notifyCfg()) }); render(); toast('Hatırlatmalar kapatıldı.'); break;
    case 'alerts-toggle': await saveSettings({ alertsOn: state.settings.alertsOn === false }); render(); break;
    case 'notify-detail': await saveSettings({ notify: { ...notifyCfg(), detail: !notifyCfg().detail } }); render(); break;
    case 'notify-count': {
      const cfg = { ...notifyCfg(), count: Number(el.dataset.v) };
      await saveSettings({ notify: cfg }); render();
      updatePush(cfg).catch(() => toast('Sunucuya ulaşılamadı, sonra tekrar dener misin?'));
      break;
    }
    case 'pday': openSheet({ type: 'pday', n: Number(el.dataset.n) }); break;
    case 'cyc-dot': toast(`${el.dataset.desc}.`); break;
    case 'push-log': {
      openSheet({ type: 'push-log', loading: true });
      try {
        const data = await pushLog(notifyCfg());
        if (state.sheet && state.sheet.type === 'push-log') openSheet({ type: 'push-log', data });
      } catch (e) {
        const msg = /403/.test(e.message || '') ? 'Sunucuda bu telefonun bildirim kaydı yok. Bildirimleri kapatıp yeniden aç.' : (e.message || 'Sunucuya ulaşılamadı.');
        if (state.sheet && state.sheet.type === 'push-log') openSheet({ type: 'push-log', error: msg });
      }
      break;
    }
    case 'notify-test': testPush(notifyCfg()).then(() => toast('Gönderildi.')).catch(() => toast('Sunucuya ulaşılamadı.')); break;
    case 'badge': await saveSettings({ badge: el.dataset.v }); render(); break;
    case 'theme': await saveSettings({ theme: el.dataset.v }); render(); break;
    case 'range-level': await saveSettings({ rangeLevel: el.dataset.v }); render(); break;
    case 'widget-copy': {
      // Kopyalama dokunuşun hemen ardından başlamalı (iOS). Betik hazırlanırken pano isteği bekler.
      const p = widgetScript();
      try {
        if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': p.then((t) => new Blob([t], { type: 'text/plain' })) })]);
        } else {
          await navigator.clipboard.writeText(await p);
        }
        toast('Betik kopyalandı. Scriptable’a yapıştır.');
      } catch {
        try { openSheet({ type: 'widget-text', text: await p }); } catch (e) { toast(e.message || 'Betik hazırlanamadı.'); }
      }
      break;
    }
    case 'share-later': await saveSettings({ shareAsked: true }); render(); break;
    case 'share-ack': {
      const s = state.settings.share;
      await saveSettings({ share: { ...s, picks: { ...DEFAULT_PICKS }, notifyPartner: true, allAck: true, scope: SHARE_SCOPE } });
      render(); toast('Paylaşım güncellendi.'); break;
    }
    case 'share-quick': case 'biz-open': {
      if (a === 'share-quick') await saveSettings({ shareAsked: true });
      const prev = state.settings.share || {};
      const me = document.getElementById('b-me')?.value.trim() || prev.myName || '';
      const pn = document.getElementById('b-p')?.value.trim() || prev.partnerName || '';
      const ch = biz.newChannel();
      try {
        await biz.openChannel(ch);
        await saveSettings({ share: { on: true, ...ch, myName: me, partnerName: pn, picks: { ...DEFAULT_PICKS }, allAck: true, scope: SHARE_SCOPE, lastHash: '', lastAt: 0 } });
        state.bizData = null; state.bizFetchedAt = 0;
        if (a === 'share-quick') location.hash = '#/biz';
        render(); toast('Paylaşım açıldı. Şimdi daveti gönder.');
      } catch (e) { toast(e.message || 'Paylaşım açılamadı.'); }
      break;
    }
    case 'biz-invite': {
      const s = state.settings.share;
      const link = biz.inviteLink(s);
      const text = `Evre’de seni ${s.myName ? `${s.myName} olarak ` : ''}partnerim olarak ekledim. Bağlantıyı aç ya da Evre’de “Partnerimin paylaşımını görmek istiyorum”a basıp yapıştır:`;
      if (navigator.share) { try { await navigator.share({ title: 'Evre daveti', text, url: link }); } catch { /* vazgeçildi */ } }
      else { await navigator.clipboard.writeText(`${text} ${link}`).catch(() => {}); toast('Davet kopyalandı.'); }
      break;
    }
    case 'biz-copy': await navigator.clipboard.writeText(biz.inviteLink(state.settings.share)).then(() => toast('Bağlantı kopyalandı.')).catch(() => toast('Kopyalanamadı.')); break;
    case 'biz-note': {
      const ta = document.getElementById('note-text');
      const text = ta.value.trim();
      if (!text) return;
      const ch = channelRef();
      const myName = isPartner() ? state.settings.partner.myName : state.settings.share.myName;
      el.disabled = true;
      try {
        await biz.sendNote(ch.id, ch.key, ch.token, text.slice(0, 500), myName || '');
        ta.value = '';
        await refreshBiz(true);
        toast('Not gönderildi.');
      } catch (e) { toast(e.message || 'Not gönderilemedi.'); } finally { el.disabled = false; }
      break;
    }
    case 'quick-note': {
      const list = isPartner() ? QUICK_PARTNER : QUICK_OWNER;
      const text = list[Number(el.dataset.i)];
      if (!text || el.disabled) return;
      const ch = channelRef();
      const myName = (isPartner() ? state.settings.partner.myName : state.settings.share.myName) || '';
      el.disabled = true;
      try {
        const push = await sealAlert(ch.key, { title: 'Evre', body: myName ? `${myName}: ${text}` : text, url: './#/biz' });
        await biz.sendNote(ch.id, ch.key, ch.token, text, myName, push);
        await refreshBiz(true);
        toast('Gönderildi.');
      } catch (e) { toast(e.message || 'Gönderilemedi.'); } finally { el.disabled = false; }
      break;
    }
    case 'biz-ask-close': openSheet({ type: 'biz-close' }); break;
    case 'biz-close': {
      const s = state.settings.share;
      try { await biz.closeChannel(s); } catch { /* sunucu kaydı 120 gün sonra kendiliğinden silinir */ }
      await saveSettings({ share: { on: false, myName: s.myName, partnerName: s.partnerName } });
      state.bizData = null; closeSheet(); render(); toast('Paylaşım kapatıldı.'); break;
    }
    case 'open-join': openSheet({ type: 'join', code: el.dataset.code || '' }); break;
    case 'do-join': {
      const inv = biz.parseInvite(document.getElementById('join-code').value);
      if (!inv) { toast('Bağlantı tanınmadı. Mesajdaki bağlantının tamamını yapıştır.'); return; }
      if (isSharing() && state.settings.share.id === inv.id) { toast('Bu senin kendi davet bağlantın. Partnerine gönder.'); return; }
      const myName = document.getElementById('join-name').value.trim();
      el.disabled = true; el.textContent = 'Bağlanıyor…';
      try {
        const d = await biz.fetchChannel(inv.id, inv.key, inv.token);
        if (!d) throw new Error('Bu paylaşım kapatılmış. Partnerinden yeni bir davet iste.');
        if (state.periods.length || state.days.length) {
          const keep = { theme: state.settings.theme, notify: state.settings.notify };
          await db.wipe(); await load(); await saveSettings(keep);
        }
        await saveSettings({ mode: 'partner', onboarded: true, seenVersion: VERSION, partner: { ...inv, myName } });
        state.bizData = d; state.bizFetchedAt = Date.now();
        closeSheet(); location.hash = '#/'; render(); toast('Bağlandın.');
      } catch (e) { el.disabled = false; el.textContent = 'Bağlan'; toast(e.message || 'Bağlanılamadı.'); }
      break;
    }
    case 'biz-leave': {
      const p = state.settings.partner;
      if (p) { try { await biz.leaveChannel(p.id, p.token); } catch { /* yok say */ } }
      const keep = { theme: state.settings.theme, notify: state.settings.notify };
      await db.wipe(); await load(); await saveSettings(keep);
      state.bizData = null; state.ob = 1; location.hash = '#/'; render(); toast('Bağlantı kaldırıldı.'); break;
    }
    case 'cloud-on': {
      await saveSettings({ cloud: { on: true, code: cloud.newCode(), lastAt: 0, lastHash: '', err: '' } });
      render(); openSheet({ type: 'cloud-code' }); scheduleBackup(true); break;
    }
    case 'cloud-show': openSheet({ type: 'cloud-code' }); break;
    case 'cloud-copy': {
      try { await navigator.clipboard.writeText(cloud.fmtCode(state.settings.cloud.code)); toast('Kod kopyalandı.'); } catch { toast('Kopyalanamadı, kodu elle yaz.'); }
      break;
    }
    case 'cloud-now': scheduleBackup(true); toast('Yedekleniyor…'); break;
    case 'cloud-ask-off': openSheet({ type: 'cloud-off' }); break;
    case 'cloud-off': {
      const c = state.settings.cloud || {};
      try { if (c.code) await cloud.remove(c.code); } catch { /* sunucuya ulaşılamazsa yedek 400 gün sonra kendiliğinden silinir */ }
      await saveSettings({ cloud: { on: false } }); closeSheet(); render(); toast('Bulut yedeği kapatıldı.'); break;
    }
    case 'open-restore': openSheet({ type: 'restore' }); break;
    case 'do-restore': {
      const code = cloud.normCode(document.getElementById('restore-code').value);
      if (code.length !== 16) { toast('Kod 16 karakter olmalı.'); return; }
      el.disabled = true; el.textContent = 'Getiriliyor…';
      try {
        const { text, at } = await cloud.download(code);
        const n = await db.importAll(JSON.parse(text));
        await load();
        await saveSettings({ cloud: { on: true, code, lastAt: at, lastHash: '', err: '' }, seenVersion: VERSION, onboarded: true });
        closeSheet(); location.hash = '#/'; render(); toast(`Yedek geri yüklendi: ${n} regl kaydı.`);
      } catch (e) {
        el.disabled = false; el.textContent = 'Geri yükle'; toast(e.message || 'Geri yüklenemedi.');
      }
      break;
    }
    case 'whatsnew': openSheet({ type: 'whatsnew', list: CHANGES.slice(0, 3) }); break;

    case 'export': {
      const data = await db.exportAll({ secrets: false });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = `evre-yedek-${fromDayNum(today)}.json`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      break;
    }
    case 'ask-wipe': openSheet({ type: 'wipe' }); break;
    case 'do-wipe': {
      const n = notifyCfg();
      if (n.enabled) await disablePush(n).catch(() => {});
      await db.wipe(); await load(); state.ob = 1; state.obCycle = null; closeSheet(); location.hash = '#/'; render(); break;
    }
    case 'close': closeSheet(); render(); break;
    case 'close-bg': if (ev.target === el) closeSheet(); break;
  }
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT') return;
  onAct(el, ev).catch((e) => { console.error(e); toast('Bir şeyler ters gitti. Tekrar dener misin?'); });
});

// SVG içindeki role="button" öğeler klavyeyle de çalışsın (grafikteki noktalar)
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  const el = ev.target;
  if (!(el instanceof SVGElement) || el.getAttribute('role') !== 'button' || !el.dataset.act) return;
  ev.preventDefault();
  onAct(el, ev).catch(() => {});
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset.setting) {
    const v = Number(el.value);
    const [lo, hi] = [Number(el.min), Number(el.max)];
    if (!Number.isFinite(v) || v < lo || v > hi) { toast(`${lo} ile ${hi} arasında bir değer gir.`); render(); return; }
    await saveSettings({ [el.dataset.setting]: v });
    render(); toast('Kaydedildi.');
  }
  if (el.dataset.bset) {
    await saveSettings({ share: { ...(state.settings.share || {}), [el.dataset.bset]: el.value.trim() } });
    if (isSharing()) render();
  }
  if (el.dataset.pset) {
    await saveSettings({ partner: { ...state.settings.partner, [el.dataset.pset]: el.value.trim() } });
  }
  if (el.dataset.nset) {
    const val = el.dataset.nset === 'interval' ? Number(el.value) : el.value;
    if (!val) return;
    const cfg = { ...notifyCfg(), [el.dataset.nset]: val };
    await saveSettings({ notify: cfg });
    updatePush(cfg).then(() => toast('Kaydedildi.')).catch(() => toast('Sunucuya ulaşılamadı, sonra tekrar dener misin?'));
  }
  if (el.dataset.act === 'import' && el.files[0]) {
    try {
      const n = await db.importAll(JSON.parse(await el.files[0].text()));
      await load(); render(); toast(`${n} regl kaydı yüklendi.`);
    } catch (e) { toast(e.message || 'Dosya okunamadı.'); }
  }
});

sheetRoot.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeSheet(); });
function checkInvite() {
  const m = location.hash.match(/[?&]e=([^&]+)/);
  if (!m) return;
  const code = decodeURIComponent(m[1]);
  history.replaceState(null, '', `${location.pathname}#/biz`);
  if (isSharing() && biz.parseInvite(code)?.id === state.settings.share.id) return;
  if (isPartner()) return;
  setTimeout(() => openSheet({ type: 'join', code }), 50);
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); checkInvite(); render(); });
// Uygulama arka plandan dönünce gün değişmiş olabilir. Bekleyen "kayıt girildi" bildirimi de tekrar denenir.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  await load();
  render();
  const n = notifyCfg();
  if (n.pending) reportLogged(n.pending);
  refreshBiz(true);
  resyncPush();
});

document.addEventListener('evre-db-blocked', () => {
  app.innerHTML = `${topBar(todayNum())}<div class="notice warn">Evre’nin eski bir sürümü başka bir pencerede açık. O pencereyi kapatınca bu sayfa kendiliğinden açılacak.</div>`;
});

await load();
render();
checkInvite();
resyncPush();

// Uygulama açıkken bildirim gelirse panel ve zil hemen güncellensin
async function refreshInbox() {
  const list = await inbox.list();
  const sig = (l) => `${l.length}:${l[0] ? l[0].id : ''}`;
  if (sig(list) === sig(state.inbox || [])) return;
  state.inbox = list;
  if (!document.hidden) render();
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'inbox') refreshInbox(); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // Yeni sürüm devreye girince sayfayı bir kez yenile. İlk kurulumda yenileme yapma.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
