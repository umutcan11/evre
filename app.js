import { predict, analyzeCycles, toDayNum, fromDayNum, todayNum, DAY_MS, DEFAULTS } from './core.js';
import { db } from './db.js';

// ---------- durum ----------

const state = {
  periods: [],
  settings: {},
  calMonth: null, // { y, m } (m: 0-11)
  sheet: null,
  ob: 1,
  obCycle: null,
};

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

const PHASE = { regl: 'Regl', folikuler: 'Foliküler evre', luteal: 'Luteal evre', gecikmis: 'Regl gecikti', gelecek: 'Kayıt gelecekte' };
const CONF = { dusuk: 'Düşük güven', orta: 'Orta güven', yuksek: 'Yüksek güven' };
const COLORS = { regl: '#B5432C', folikuler: '#C7C8EE', dogurgan: '#1F6F5C', luteal: '#8F92D8', gec: '#E9C4BA' };

const coreSettings = () => ({
  cycleLength: Number(state.settings.cycleLength) || DEFAULTS.cycleLength,
  lutealLength: Number(state.settings.lutealLength) || DEFAULTS.lutealLength,
});

// ---------- veri ----------

async function load() {
  [state.periods, state.settings] = await Promise.all([db.periods(), db.settings()]);
}

async function addStart(iso) {
  await db.savePeriod({ start: iso });
  await load();
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

// ---------- grafikler ----------

function ringSvg(r) {
  const c = r.current;
  const L = r.cycleLength;
  const T = Math.max(L, r.cycleDay);
  const day = (n) => n - c.start + 1;
  const pl = Math.min(r.periodLength, L);
  const fF = Math.max(pl + 1, day(c.fertileFrom));
  const fT = Math.min(L, day(c.fertileTo));
  const segs = [
    ['regl', 1, pl],
    ['folikuler', pl + 1, fF - 1],
    ['dogurgan', fF, fT],
    ['luteal', Math.max(fT + 1, pl + 1), L],
  ];
  if (T > L) segs.push(['gec', L + 1, T]);

  const R = 110;
  const C = 2 * Math.PI * R;
  const gap = 3;
  const arcs = segs
    .filter(([, a, b]) => a <= b)
    .map(([k, a, b]) => {
      const len = Math.max(1, ((b - a + 1) / T) * C - gap);
      const off = -((a - 1) / T) * C;
      return `<circle cx="130" cy="130" r="${R}" fill="none" stroke="${COLORS[k]}" stroke-width="18" stroke-dasharray="${len.toFixed(1)} ${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 130 130)"></circle>`;
    })
    .join('');
  const at = (dayCenter) => {
    const a = (dayCenter / T) * 2 * Math.PI;
    return [130 + R * Math.sin(a), 130 - R * Math.cos(a)].map((v) => v.toFixed(1));
  };
  const [ox, oy] = at(day(c.ovulation) - 0.5);
  const [tx, ty] = at(Math.min(r.cycleDay, T) - 0.5);
  const label = `${T} günlük döngünün ${r.cycleDay}. günü`;
  return `<svg width="260" height="260" viewBox="0 0 260 260" role="img" aria-label="${label}">
    <circle cx="130" cy="130" r="${R}" fill="none" stroke="#ECECE7" stroke-width="18"></circle>
    ${arcs}
    <circle cx="${ox}" cy="${oy}" r="8" fill="#fff" stroke="${COLORS.dogurgan}" stroke-width="3"></circle>
    <circle cx="${tx}" cy="${ty}" r="14" fill="#fff" stroke="#18181B" stroke-width="4"></circle>
  </svg>`;
}

// Tipik hormon seyri. Ölçüm değil. Yumurtlama gününe göre hizalanır.
function hormoneSvg(r) {
  const c = r.current;
  const T = Math.max(r.cycleLength, r.cycleDay);
  const ov = c.ovulation - c.start + 1;
  const W = 320, H = 110;
  const x = (d) => ((d - 1) / (T - 1)) * W;
  const y = (v) => H - 6 - v * (H - 16);
  const g = (d, m, s) => Math.exp(-((d - m) ** 2) / (2 * s * s));
  const sig = (d) => 1 / (1 + Math.exp(-(d - ov) * 1.5));
  const series = [
    ['#3B3FA8', '', (d) => 0.1 + 0.82 * g(d, ov - 1, 2.6) + 0.36 * g(d, ov + 7, 4)],
    ['#1F6F5C', '', (d) => 0.04 + 0.92 * g(d, ov - 0.5, 0.9)],
    ['#B5432C', '5 4', (d) => 0.03 + 0.85 * g(d, ov + 7, 3.6) * sig(d)],
  ];
  const lines = series
    .map(([col, dash, f]) => {
      const pts = [];
      for (let d = 1; d <= T; d += 0.25) pts.push(`${x(d).toFixed(1)},${y(f(d)).toFixed(1)}`);
      return `<polyline points="${pts.join(' ')}" fill="none" stroke="${col}" stroke-width="2.5" ${dash ? `stroke-dasharray="${dash}"` : ''}></polyline>`;
    })
    .join('');
  const fF = c.fertileFrom - c.start + 1, fT = c.fertileTo - c.start + 1;
  const todayX = x(Math.min(r.cycleDay, T));
  return `<svg viewBox="0 0 ${W} ${H + 16}" style="width:100%;height:auto" role="img" aria-label="Tipik hormon seyri: östrojen yumurtlamadan hemen önce, LH yumurtlama gününde, progesteron yumurtlamadan yaklaşık bir hafta sonra zirve yapar.">
    <rect x="0" y="0" width="${x(r.periodLength + 1)}" height="${H}" fill="#F7E3DE"></rect>
    <rect x="${x(fF)}" y="0" width="${Math.max(0, x(fT + 1) - x(fF))}" height="${H}" fill="#E8F4EF"></rect>
    <line x1="0" y1="${H}" x2="${W}" y2="${H}" stroke="#DCDCD6"></line>
    ${lines}
    <line x1="${todayX}" y1="0" x2="${todayX}" y2="${H}" stroke="#18181B" stroke-width="1.5"></line>
    <text x="${Math.min(W - 18, Math.max(18, todayX))}" y="${H + 13}" text-anchor="middle" font-size="10" fill="#18181B">bugün</text>
    <text x="2" y="${H + 13}" font-size="10" fill="#5F6068">1</text>
    <text x="${W - 2}" y="${H + 13}" text-anchor="end" font-size="10" fill="#5F6068">${T}</text>
  </svg>`;
}

function hormoneText(r) {
  switch (r.phase) {
    case 'regl': return 'Östrojen ve progesteron en düşük seviyede. Rahim iç zarı dökülüyor. Bu sırada yumurtalıkta yeni bir folikül büyümeye başlar.';
    case 'folikuler': return r.inFertile
      ? 'Östrojen zirveye yaklaşıyor. Yumurtlamadan 1–2 gün önce LH ani bir zirve yapar ve yumurtayı serbest bırakır.'
      : 'Östrojen yükseliyor. Yumurtalıkta bir folikül olgunlaşıyor. Döngü uzunluğundaki farkların çoğu bu evreden gelir.';
    case 'luteal': return 'Yumurtlamadan sonra progesteron yükseliyor. Sabah sıcaklığı bu yüzden 0,2–0,5 °C artar. Gebelik olmazsa iki hormon da düşer ve regl başlar.';
    case 'gecikmis': return 'Progesteron düşmeden regl başlamaz. Gecikmelerin çoğu yumurtlamanın geç olmasından kaynaklanır. Luteal evre çoğu kişide pek değişmez.';
    default: return '';
  }
}

// ---------- ekranlar ----------

const ICON = {
  bugun: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle><path d="M12 4a8 8 0 0 1 0 16a4 8 0 0 0 0-16z" fill="currentColor"></path></svg>',
  takvim: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path></svg>',
  ayarlar: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"></path></svg>',
  logo: '<svg width="56" height="56" viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="28" fill="none" stroke="#18181B" stroke-width="6"></circle><path d="M36 8 A28 28 0 0 1 36 64 A16 28 0 0 0 36 8 Z" fill="#3B3FA8"></path></svg>',
};

function renderNav(route) {
  if (!route) { nav.innerHTML = ''; return; }
  const item = (r, label, icon) => `<a href="#/${r}" ${route === r ? 'aria-current="page"' : ''}>${icon}${label}</a>`;
  nav.innerHTML = `<div class="nav-inner">${item('', 'Bugün', ICON.bugun)}${item('takvim', 'Takvim', ICON.takvim)}${item('ayarlar', 'Ayarlar', ICON.ayarlar)}</div>`;
}

function viewOnboarding() {
  const today = fromDayNum(todayNum());
  if (state.ob === 1) {
    return `<div class="col" style="gap:20px;padding-top:40px">
      ${ICON.logo}
      <h1 style="font-size:32px">Evre’ye hoş geldin</h1>
      <p class="muted">Döngünü takip eder ve sonraki reglini tahmin eder. Verilerin sadece bu telefonda durur. Hesap açman gerekmez.</p>
      <button class="btn primary big" data-act="ob-next">Başla</button>
    </div>`;
  }
  if (state.ob === 2) {
    const opts = [24, 26, 28, 30, 32, 34, 36];
    return `<div class="col" style="gap:20px;padding-top:40px">
      <span class="xs muted">1 / 2</span>
      <h1>Döngün genelde kaç gün sürer?</h1>
      <p class="muted">Bir reglin başladığı günden bir sonrakinin başladığı güne kadar. Birkaç döngü girdikten sonra Evre bunu senin verinden kendisi hesaplar.</p>
      <div class="seg" role="group" aria-label="Döngü uzunluğu">
        ${opts.map((o) => `<button data-act="ob-cycle" data-v="${o}" aria-pressed="${state.obCycle === o}">${o} gün</button>`).join('')}
        <button data-act="ob-cycle" data-v="0" aria-pressed="${state.obCycle === 0}">Bilmiyorum</button>
      </div>
      <button class="btn primary big" data-act="ob-next" ${state.obCycle === null ? 'disabled' : ''}>Devam</button>
    </div>`;
  }
  return `<div class="col" style="gap:20px;padding-top:40px">
    <span class="xs muted">2 / 2</span>
    <h1>Son reglin hangi gün başladı?</h1>
    <p class="muted">Tam emin değilsen yaklaşık bir gün seç. Daha eski regllerini de sonra Takvim’den ekleyebilirsin.</p>
    <label class="field">Başlangıç günü<input type="date" id="ob-date" max="${today}" value="${today}"></label>
    <button class="btn primary big" data-act="ob-finish">Kaydet</button>
    <button class="btn link" data-act="ob-skip">Hatırlamıyorum, sonra eklerim</button>
  </div>`;
}

function viewHome(r) {
  const today = todayNum();
  const head = `<div class="row between"><div class="col" style="gap:2px"><span class="small muted">${F.wd.format(d2(today))}</span><h1>Bugün</h1></div></div>`;

  if (r.state === 'bos') {
    return `${head}
      <div class="card"><h2>Henüz kayıt yok</h2><p class="small muted">Son reglinin başladığı günü gir. Tahminler buradan başlar.</p></div>
      <button class="btn kil big" data-act="open-start">Regl başladı</button>`;
  }

  const c = r.current;
  const s = r.stats;
  const notices = [];
  if (r.missingSuspected) {
    notices.push(`<div class="notice warn col" style="gap:8px"><span>Son kayıttan bu yana <b>${r.cycleDay} gün</b> geçti. Arada bir regli girmeyi unutmuş olabilir misin?</span><a class="btn" href="#/takvim">Takvimde ekle</a></div>`);
  } else if (r.phase === 'gecikmis') {
    notices.push(r.withinRange
      ? `<div class="notice info">Regl ${r.lateDays === 0 ? 'bugün bekleniyordu' : `${r.lateDays} gün gecikti`}. Bu, senin döngülerinin normal aralığında.</div>`
      : `<div class="notice warn">Regl beklenen aralıktan geç kaldı (${r.lateDays} gün). Stres, hastalık, uyku ve seyahat döngüyü kaydırabilir. Hamilelik ihtimali varsa bir test kesin bilgi verir. Gecikme sık oluyorsa doktora danışmak iyi olur.</div>`);
  }

  const ovPast = today > c.fertileTo;
  const pl = r.periodLength;
  const day = (n) => n - c.start + 1;
  const fF = day(c.fertileFrom), fT = day(c.fertileTo);
  const lastP = state.periods.slice().sort((a, b) => (a.start < b.start ? 1 : -1))[0];
  const canEnd = r.phase === 'regl' && lastP && !lastP.end;

  return `${head}
    <div class="ring-wrap">${ringSvg(r)}
      <div class="ring-center">
        <span class="day-big">${r.cycleDay}. gün</span>
        <span class="small muted">${PHASE[r.phase]}</span>
        ${r.inFertile ? '<span class="chip yesil" style="align-self:center;margin-top:4px">Doğurgan pencerede</span>' : ''}
      </div>
    </div>
    <div class="legend">
      <span><i class="sw" style="background:${COLORS.regl}"></i>Regl · 1–${pl}</span>
      <span><i class="sw" style="background:${COLORS.folikuler}"></i>Foliküler · ${pl + 1}–${Math.max(pl + 1, fF - 1)}</span>
      <span><i class="sw" style="background:${COLORS.dogurgan}"></i>Doğurgan · ${fF}–${fT}</span>
      <span><i class="sw" style="background:${COLORS.luteal}"></i>Luteal · ${fT + 1}–${r.cycleLength}</span>
    </div>
    ${notices.join('')}
    <div class="grid2">
      <div class="card tile" style="gap:6px">
        <span class="xs muted">Yumurtlama (tahmini)</span>
        <span class="big">${dm(c.ovulation)}</span>
        <span class="xs muted">±${c.ovulationHalf} gün · ${ovPast ? 'geçti' : rel(c.ovulation, today)}</span>
        <span class="chip dusuk">Takvim tahmini</span>
      </div>
      <div class="card tile" style="gap:6px">
        <span class="xs muted">Sonraki regl</span>
        <span class="big">${range(c.nextFrom, c.nextTo)}</span>
        <span class="xs muted">En olası ${dm(c.next)} · ${rel(c.next, today)}</span>
        <span class="chip ${s.confidence}">${CONF[s.confidence]}</span>
      </div>
    </div>
    <p class="small muted">${s.usedCycles
      ? `Son ${s.usedCycles} döngünün ortası ${r.cycleLength} gün${s.stdev !== null ? `, döngülerin ±${Math.max(1, Math.round(s.stdev))} gün oynuyor` : ''}.`
      : `Henüz tamamlanmış döngü yok. Şimdilik ${r.cycleLength} günlük varsayım kullanılıyor.`}
      ${s.usedCycles < 3 ? ' Kayıt girdikçe aralık daralacak.' : ''}</p>
    <div class="card">
      <div class="row between"><h2>Hormonlar bu döngüde</h2><span class="xs muted">tipik seyir</span></div>
      ${hormoneSvg(r)}
      <div class="row xs muted" style="flex-wrap:wrap;gap:12px">
        <span class="key"><i class="sw" style="height:3px;width:14px;background:#3B3FA8"></i>Östrojen</span>
        <span class="key"><i class="sw" style="height:3px;width:14px;background:#1F6F5C"></i>LH</span>
        <span class="key"><i class="sw" style="height:0;width:14px;border-top:3px dashed #B5432C;border-radius:0"></i>Progesteron</span>
      </div>
      <p class="small" style="color:#3F4047">${hormoneText(r)}</p>
    </div>
    <div class="notice dashed small"><b style="color:#18181B">Yumurtlama sadece tarihle tahmin ediliyor.</b> Bu yüzden güveni düşük. Sabah sıcaklığı ve LH testi bir sonraki sürümde gelecek. Onlar girilince yumurtlama “doğrulandı” olacak.</div>
    <div class="row">
      <button class="btn kil big" data-act="open-start">Regl başladı</button>
      ${canEnd ? '<button class="btn big" data-act="open-end">Regl bitti</button>' : ''}
    </div>
    <p class="xs muted" style="text-align:center">Evre bir takip aracıdır. Doğurgan pencere tahmini doğum kontrolü için kullanılamaz.</p>`;
}

// Takvim günlerinin sınıfları. Kayıt tahminden, regl doğurgan günden önce gelir.
function dayMarks(r) {
  const marks = new Map();
  const set = (n, cls) => { if (!marks.has(n)) marks.set(n, cls); };
  const ps = analyzeCycles(state.periods).periods;
  const pl = r.state === 'tamam' ? r.periodLength : DEFAULTS.periodLength;
  for (const p of ps) {
    if (p.e !== null) for (let n = p.s; n <= p.e; n++) set(n, 'period');
    else { set(p.s, 'period'); for (let n = p.s + 1; n < p.s + pl; n++) set(n, 'period-assumed'); }
  }
  if (r.state !== 'tamam') return marks;
  const wins = [r.current, ...r.upcoming];
  for (const w of wins) {
    set(w.next, 'pred-peak');
    for (let n = w.nextFrom; n <= w.nextTo; n++) set(n, 'pred');
  }
  for (const w of wins) {
    set(w.ovulation, 'ov');
    for (let n = w.fertileFrom; n <= w.fertileTo; n++) set(n, 'fertile');
  }
  return marks;
}

function viewCalendar(r) {
  const today = todayNum();
  if (!state.calMonth) { const t = d2(today); state.calMonth = { y: t.getUTCFullYear(), m: t.getUTCMonth() }; }
  const { y, m } = state.calMonth;
  const first = Math.floor(Date.UTC(y, m, 1) / DAY_MS);
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const lead = (d2(first).getUTCDay() + 6) % 7; // pazartesi başlangıç
  const marks = dayMarks(r);
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<span class="day empty" aria-hidden="true"></span>');
  for (let i = 0; i < days; i++) {
    const n = first + i;
    const cls = [marks.get(n) || '', n === today ? 'today' : ''].join(' ');
    cells.push(`<button class="day ${cls}" data-act="day" data-n="${n}" aria-label="${dm(n)}">${i + 1}</button>`);
  }

  const cyc = r.state === 'tamam' ? r.cycles : [];
  const STATUS = {
    aykiri: (c) => `${c.length} gün, diğerlerinden çok farklı. Doğru mu? Doğruysa hesaba katarım.`,
    olasi_eksik: (c) => `${c.length} gün, normalin yaklaşık iki katı. Arada bir regli girmeyi unutmuş olabilir misin?`,
    cok_kisa: (c) => `${c.length} gün çok kısa. Aynı regl iki kez girilmiş olabilir.`,
  };
  const ps = analyzeCycles(state.periods).periods;
  const maxLen = Math.max(35, ...cyc.map((c) => c.length), r.state === 'tamam' ? r.cycleDay : 0);
  const rows = [];
  if (r.state === 'tamam') {
    rows.push(`<div class="row small"><span style="width:62px" class="muted">${shortStart(ps[ps.length - 1].start, today)}</span><div class="bar"><div style="width:${(r.cycleDay / maxLen) * 100}%;background:#ECD3CC"></div></div><span style="width:64px;text-align:right" class="muted">şu an ${r.cycleDay}.</span></div>`);
  }
  cyc.slice().reverse().forEach((c) => {
    const bad = !c.used;
    const color = c.used ? (c.status === 'ok' ? COLORS.regl : '#D9A066') : '#C9C9C3';
    rows.push(`<div class="row small"><span style="width:62px" class="muted">${shortStart(c.start, today)}</span><div class="bar"><div style="width:${(c.length / maxLen) * 100}%;background:${color}"></div></div><span style="width:64px;text-align:right;font-weight:600">${c.length} gün</span></div>`);
    if (bad && STATUS[c.status]) {
      const idx = ps.findIndex((p) => p.start === c.start);
      const nextStart = ps[idx + 1] && ps[idx + 1].start;
      const ref = r.cycleLength;
      const actions = {
        aykiri: `<button class="btn" data-act="confirm" data-start="${c.start}">Doğru, hesaba kat</button>`,
        olasi_eksik: `<button class="btn" data-act="open-start" data-preset="${fromDayNum(toDayNum(c.start) + ref)}">Arada regl ekle</button><button class="btn" data-act="confirm" data-start="${c.start}">Doğru</button>`,
        cok_kisa: `<button class="btn danger" data-act="ask-delete" data-start="${nextStart}">${shortStart(nextStart, today)} kaydını sil</button>`,
      }[c.status];
      rows.push(`<div class="notice warn col small" style="gap:8px"><span>${STATUS[c.status](c)}</span><div class="row" style="flex-wrap:wrap">${actions}</div></div>`);
    } else if (c.confirmed && c.status !== 'ok') {
      rows.push(`<div class="row xs muted" style="padding-left:72px"><span>Onayladın, hesaba katılıyor.</span><button class="btn link" data-act="unconfirm" data-start="${c.start}">Geri al</button></div>`);
    }
  });

  return `<div class="row between">
      <button class="btn" data-act="month" data-d="-1" aria-label="Önceki ay" style="width:44px;padding:0">‹</button>
      <h1 style="font-size:22px;text-transform:capitalize">${F.my.format(d2(first))}</h1>
      <button class="btn" data-act="month" data-d="1" aria-label="Sonraki ay" style="width:44px;padding:0">›</button>
    </div>
    <div class="card">
      <div class="cal-head"><span>Pt</span><span>Sa</span><span>Ça</span><span>Pe</span><span>Cu</span><span>Ct</span><span>Pz</span></div>
      <div class="cal">${cells.join('')}</div>
      <div class="row xs muted" style="flex-wrap:wrap;gap:12px;padding-top:4px">
        <span class="key"><i class="sw" style="background:#B5432C"></i>Regl</span>
        <span class="key"><i class="sw" style="background:#E4E4F5"></i>Regl tahmini</span>
        <span class="key"><i class="sw" style="background:#DCEFE8"></i>Doğurgan</span>
        <span class="key"><i class="sw" style="background:#1F6F5C"></i>Yumurtlama</span>
      </div>
      <span class="xs muted">Bir güne dokunarak regl ekleyebilir ya da değiştirebilirsin.</span>
    </div>
    <div class="row between"><h2>Geçmiş döngüler</h2>${r.state === 'tamam' && r.stats.usedCycles ? `<span class="xs muted">Ortası ${r.cycleLength} gün</span>` : ''}</div>
    <div class="col" style="gap:10px">${rows.length ? rows.join('') : '<p class="small muted">İki regl girince ilk döngü burada görünür.</p>'}</div>`;
}

function viewSettings() {
  const st = state.settings;
  return `<h1>Ayarlar</h1>
    <div class="card">
      <h2>Tahmin</h2>
      <label class="field">Tipik döngü uzunluğu
        <input type="number" inputmode="numeric" min="20" max="45" data-setting="cycleLength" value="${st.cycleLength || DEFAULTS.cycleLength}">
      </label>
      <span class="xs muted">Sadece henüz tamamlanmış döngü yokken kullanılır. Sonra kendi verin geçer.</span>
      <label class="field">Luteal süre (gün)
        <input type="number" inputmode="numeric" min="9" max="17" data-setting="lutealLength" value="${st.lutealLength || DEFAULTS.lutealLength}">
      </label>
      <span class="xs muted">Yumurtlamadan regle kadar geçen süre. Büyük bir çalışmada ortalaması 12,4 gün çıktı. Sıcaklık takibi gelince kişisel değerin otomatik hesaplanacak.</span>
    </div>
    <div class="card">
      <h2>Partner paylaşımı</h2>
      <p class="small muted">Bir sonraki sürümde. Kapalı başlayacak ve sadece sen açıp kapatabileceksin.</p>
    </div>
    <div class="card">
      <h2>Verim</h2>
      <p class="small muted">Tüm kayıtların bu telefonda duruyor. Telefonu değiştirmeden önce yedek al.</p>
      <div class="row" style="flex-wrap:wrap">
        <button class="btn" data-act="export">Yedeği indir</button>
        <label class="btn" style="cursor:pointer">Yedeği yükle<input type="file" accept="application/json,.json" data-act="import" class="visually-hidden"></label>
      </div>
      <button class="btn danger" data-act="ask-wipe">Tüm verileri sil</button>
    </div>
    <div class="card">
      <h2>Tahmin nasıl yapılıyor?</h2>
      <p class="small" style="color:#3F4047">Son 6 döngünün ortanca uzunluğu alınır. Normalden çok sapan bir döngü, sen onaylayana kadar hesaba katılmaz. Çoğu zaman unutulmuş bir kayıttır. Aralığın genişliği senin döngülerinin ne kadar oynadığına göre ayarlanır. Yumurtlama, sonraki regl tarihinden luteal süre kadar geriye gidilerek bulunur. Doğurgan pencere yumurtlamadan 5 gün önce başlar, 1 gün sonra biter.</p>
    </div>
    <p class="xs muted" style="text-align:center">Evre 0.1</p>`;
}

// ---------- alt sayfalar (sheet) ----------

function sheetHtml(s) {
  const today = todayNum();
  const todayIso = fromDayNum(today);
  if (s.type === 'start') {
    const v = s.value || todayIso;
    return `<h2 id="sheet-title">Regl hangi gün başladı?</h2>
      <div class="seg"><button data-act="sheet-set" data-v="${todayIso}" aria-pressed="${v === todayIso}">Bugün</button><button data-act="sheet-set" data-v="${fromDayNum(today - 1)}" aria-pressed="${v === fromDayNum(today - 1)}">Dün</button></div>
      <label class="field">Tarih<input type="date" id="sheet-date" max="${todayIso}" value="${v}"></label>
      ${s.conflict ? `<div class="notice warn small">Bu gün, ${dm(toDayNum(s.conflict))} tarihli reglin hemen sonrası. Aynı reglin devamı olabilir. Yine de yeni regl olarak kaydedeyim mi?</div>` : ''}
      <button class="btn primary big" data-act="save-start">${s.conflict ? 'Yine de kaydet' : 'Kaydet'}</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'end') {
    return `<h2 id="sheet-title">Regl hangi gün bitti?</h2>
      <label class="field">Son kanama günü<input type="date" id="sheet-date" min="${s.start}" max="${todayIso}" value="${todayIso}"></label>
      <button class="btn primary big" data-act="save-end" data-start="${s.start}">Kaydet</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'day') {
    const n = s.n;
    const ps = analyzeCycles(state.periods).periods;
    const exact = ps.find((p) => p.s === n);
    const inside = ps.slice().reverse().find((p) => p.s < n && n <= (p.e !== null ? p.e : p.s + 9));
    const parts = [`<h2 id="sheet-title">${F.wd.format(d2(n))}</h2>`];
    if (n > today) {
      parts.push('<p class="small muted">Gelecek bir gün. Tahminler kayıtlarına göre kendiliğinden güncellenir.</p>');
    } else if (exact) {
      parts.push(`<p class="small muted">Bu gün bir regl başlangıcı kayıtlı${exact.e !== null ? `, ${dm(exact.e)} bitmiş` : ''}.</p>`);
      parts.push(`<button class="btn" data-act="open-end" data-start="${exact.start}">${exact.e !== null ? 'Bitiş gününü değiştir' : 'Bitiş gününü gir'}</button>`);
      parts.push(`<button class="btn danger" data-act="ask-delete" data-start="${exact.start}">Bu kaydı sil</button>`);
    } else {
      if (inside) parts.push(`<button class="btn" data-act="set-end" data-start="${inside.start}" data-n="${n}">Regl bu gün bitti</button>`);
      parts.push(`<button class="btn kil" data-act="quick-start" data-n="${n}">Bu gün regl başladı</button>`);
    }
    parts.push('<button class="btn link" data-act="close">Kapat</button>');
    return parts.join('');
  }
  if (s.type === 'delete') {
    return `<h2 id="sheet-title">${dm(toDayNum(s.start))} kaydı silinsin mi?</h2>
      <p class="small muted">Bu regl başlangıcı ve bitişi silinir. Tahmin buna göre yeniden hesaplanır.</p>
      <button class="btn kil big" data-act="do-delete" data-start="${s.start}">Sil</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  if (s.type === 'wipe') {
    return `<h2 id="sheet-title">Tüm veriler silinsin mi?</h2>
      <p class="small muted">Bütün regl kayıtların ve ayarların bu telefondan silinir. Geri alınamaz. Önce yedek almak isteyebilirsin.</p>
      <button class="btn kil big" data-act="do-wipe">Hepsini sil</button>
      <button class="btn link" data-act="close">Vazgeç</button>`;
  }
  return '';
}

function renderSheet() {
  if (!state.sheet) { sheetRoot.innerHTML = ''; return; }
  sheetRoot.innerHTML = `<div class="sheet-bg" data-act="close-bg"><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">${sheetHtml(state.sheet)}</div></div>`;
  const first = sheetRoot.querySelector('input, button');
  if (first) first.focus();
}

function openSheet(s) { state.sheet = s; renderSheet(); }
function closeSheet() { state.sheet = null; renderSheet(); }

// ---------- yönlendirme ----------

function route() {
  const h = location.hash.replace(/^#\/?/, '');
  return ['takvim', 'ayarlar'].includes(h) ? h : '';
}

function render() {
  if (!state.periods.length && !state.settings.onboarded) {
    renderNav(null);
    app.innerHTML = viewOnboarding();
    return;
  }
  const r = predict(state.periods, todayNum(), coreSettings());
  const rt = route();
  renderNav(rt);
  app.innerHTML = rt === 'takvim' ? viewCalendar(r) : rt === 'ayarlar' ? viewSettings() : viewHome(r);
}

// ---------- olaylar ----------

function conflictFor(iso) {
  const n = toDayNum(iso);
  const ps = analyzeCycles(state.periods).periods;
  const near = ps.find((p) => p.s !== n && Math.abs(n - p.s) < 10);
  return near ? near.start : null;
}

async function onAct(el, ev) {
  const a = el.dataset.act;
  const today = todayNum();
  switch (a) {
    case 'ob-next':
      if (state.ob === 2 && state.obCycle) { state.settings.cycleLength = state.obCycle; }
      state.ob += 1; render(); break;
    case 'ob-cycle':
      state.obCycle = Number(el.dataset.v); render(); break;
    case 'ob-finish': {
      const v = document.getElementById('ob-date').value;
      if (!v || toDayNum(v) > today) { toast('Geçerli bir gün seç.'); return; }
      state.settings.onboarded = true;
      await db.saveSettings(state.settings);
      await addStart(v);
      db.askPersistence();
      render(); break;
    }
    case 'ob-skip':
      state.settings.onboarded = true;
      await db.saveSettings(state.settings);
      db.askPersistence();
      render(); break;
    case 'open-start':
      openSheet({ type: 'start', value: el.dataset.preset || null }); break;
    case 'sheet-set':
      openSheet({ ...state.sheet, value: el.dataset.v, conflict: null }); break;
    case 'save-start': {
      const v = document.getElementById('sheet-date').value;
      if (!v || toDayNum(v) > today) { toast('Gelecek bir gün seçilemez.'); return; }
      if (state.periods.some((p) => p.start === v)) { toast('Bu gün zaten kayıtlı.'); closeSheet(); return; }
      const c = conflictFor(v);
      if (c && state.sheet.conflict !== c) { openSheet({ type: 'start', value: v, conflict: c }); return; }
      await addStart(v); closeSheet(); render(); toast('Kaydedildi.'); break;
    }
    case 'quick-start': {
      const v = fromDayNum(Number(el.dataset.n));
      const c = conflictFor(v);
      if (c) { openSheet({ type: 'start', value: v, conflict: c }); return; }
      await addStart(v); closeSheet(); render(); toast('Kaydedildi.'); break;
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
      await db.savePeriod({ ...p, end: v }); await load(); closeSheet(); render(); toast('Kaydedildi.'); break;
    }
    case 'day': openSheet({ type: 'day', n: Number(el.dataset.n) }); break;
    case 'ask-delete': openSheet({ type: 'delete', start: el.dataset.start }); break;
    case 'do-delete': await db.deletePeriod(el.dataset.start); await load(); closeSheet(); render(); toast('Silindi.'); break;
    case 'confirm': case 'unconfirm': {
      const p = state.periods.find((x) => x.start === el.dataset.start);
      const next = { ...p };
      if (a === 'confirm') next.confirmed = true; else delete next.confirmed;
      await db.savePeriod(next); await load(); render(); break;
    }
    case 'month': {
      let { y, m } = state.calMonth; m += Number(el.dataset.d);
      if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
      state.calMonth = { y, m }; render(); break;
    }
    case 'export': {
      const data = await db.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = `evre-yedek-${fromDayNum(today)}.json`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      break;
    }
    case 'ask-wipe': openSheet({ type: 'wipe' }); break;
    case 'do-wipe': await db.wipe(); await load(); state.ob = 1; state.obCycle = null; closeSheet(); location.hash = '#/'; render(); break;
    case 'close': closeSheet(); break;
    case 'close-bg': if (ev.target === el) closeSheet(); break;
  }
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT') return;
  onAct(el, ev).catch((e) => { console.error(e); toast('Bir şeyler ters gitti. Tekrar dener misin?'); });
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset.setting) {
    const v = Number(el.value);
    const [lo, hi] = [Number(el.min), Number(el.max)];
    if (!Number.isFinite(v) || v < lo || v > hi) { toast(`${lo} ile ${hi} arasında bir değer gir.`); render(); return; }
    state.settings[el.dataset.setting] = v;
    await db.saveSettings(state.settings);
    toast('Kaydedildi.');
  }
  if (el.dataset.act === 'import' && el.files[0]) {
    try {
      const data = JSON.parse(await el.files[0].text());
      const n = await db.importAll(data);
      await load(); render(); toast(`${n} kayıt yüklendi.`);
    } catch (e) {
      toast(e.message || 'Dosya okunamadı.');
    }
  }
});

sheetRoot.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeSheet(); });
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });

// Gece yarısı geçince ya da uygulama arka plandan dönünce "bugün" değişmiş olabilir.
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

await load();
render();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
