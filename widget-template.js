// Evre widget'ı (Scriptable)
// Bu betik Evre uygulamasından kopyalandı. İçindeki anahtar sadece senin döngü özetini çözer, kimseyle paylaşma.
// Kullanım: Scriptable'da yeni betik oluştur, bunu yapıştır, adını "Evre" koy.
// Ana ekrana ya da kilit ekranına Scriptable widget'ı ekle, Script olarak "Evre"yi seç.
// Widget parametresine "sade" yazarsan sadece döngü günü görünür.

const CFG = /*CFG*/{};

/*SEAL*/

const MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const PHASE = { regl: 'Regl dönemi', folikuler: 'Foliküler evre', luteal: 'Luteal evre', gecikmis: 'Regl gecikti' };
const C = {
  bg1: new Color('#3B2F86'), bg2: new Color('#211C47'), ay: new Color('#F1E6C8'), soft: new Color('#CFC8F2'),
  regl: new Color('#E0725A'), fol: new Color('#7E74C9'), dog: new Color('#5CC5AE'), lut: new Color('#A99CF0'), gec: new Color('#F0BE7A'),
  white: Color.white(), dim: new Color('#FFFFFF', 0.18),
};

const DAY = 86400000;
const dayNum = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d) / DAY); };
const todayNum = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };
const dm = (n) => { const d = new Date(n * DAY); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const range = (a, b) => (a === b ? dm(a) : new Date(a * DAY).getUTCMonth() === new Date(b * DAY).getUTCMonth() ? `${new Date(a * DAY).getUTCDate()}–${dm(b)}` : `${dm(a)} – ${dm(b)}`);

async function load() {
  const fm = FileManager.local();
  const cache = fm.joinPath(fm.documentsDirectory(), `evre-${CFG.id}.json`);
  try {
    const req = new Request(`${CFG.api}/api/share/get`);
    req.method = 'POST';
    req.headers = { 'content-type': 'application/json' };
    req.body = JSON.stringify({ id: CFG.id, token: CFG.token });
    const r = await req.loadJSON();
    if (req.response && req.response.statusCode === 404) return { closed: true };
    if (r && r.summary) {
      const s = openJson(fromB64u(CFG.key), r.summary);
      s.publishedAt = r.summary.at;
      fm.writeString(cache, JSON.stringify(s));
      return s;
    }
  } catch (e) { /* çevrimdışı: son bilinen veri */ }
  try { if (fm.fileExists(cache)) return JSON.parse(fm.readString(cache)); } catch (e) { /* yok */ }
  return null;
}

function state(s) {
  const t = todayNum();
  if (!s || !s.start) return null;
  const start = dayNum(s.start);
  const L = s.cycleLength || 28;
  const day = t - start + 1;
  const pl = s.periodLength || 5;
  const next = s.next ? dayNum(s.next) : start + L;
  const ov = s.ovulation ? dayNum(s.ovulation) : null;
  const fF = s.fertileFrom ? dayNum(s.fertileFrom) : null;
  const fT = s.fertileTo ? dayNum(s.fertileTo) : null;
  // 0.12.0: yüksek ihtimalli günler ayrıca gelir. Eski özetlerde alan yok, o zaman bütün pencere tek kademe.
  const hF = s.fertileHighFrom ? dayNum(s.fertileHighFrom) : null;
  const hT = s.fertileHighTo ? dayNum(s.fertileHighTo) : null;
  let phase = null;
  if (t >= next) phase = 'gecikmis';
  else if (day <= pl) phase = 'regl';
  else if (ov !== null) phase = t <= ov ? 'folikuler' : 'luteal';
  const fertile = fF !== null && t >= fF && t <= fT;
  const high = hF !== null && t >= hF && t <= hT;
  const fertileText = !fertile ? '' : !('fertileHighFrom' in s) ? 'Doğurgan pencere' : high ? 'Doğurgan günler' : 'Doğurgan olabilir';
  return { t, start, L, day, pl, next, ov, fF, fT, phase, fertile, fertileText };
}

function ring(st, size) {
  const dc = new DrawContext();
  dc.size = new Size(size, size);
  dc.opaque = false;
  dc.respectScreenScale = true;
  const T = Math.max(st.L, st.day);
  const R = size / 2 - size * 0.07;
  const r = size * 0.032;
  for (let d = 1; d <= T; d++) {
    const a = ((d - 0.5) / T) * 2 * Math.PI;
    const x = size / 2 + R * Math.sin(a), y = size / 2 - R * Math.cos(a);
    const n = st.start + d - 1;
    let col = C.lut;
    if (d > st.L) col = C.gec;
    else if (d <= st.pl) col = C.regl;
    else if (st.fF !== null && n >= st.fF && n <= st.fT) col = C.dog;
    else if (st.ov !== null ? n < st.ov : d < st.L / 2) col = C.fol;
    const isToday = d === Math.min(st.day, T);
    const rr = isToday ? r * 2.1 : r;
    dc.setFillColor(isToday ? C.white : new Color(col.hex, d < st.day ? 1 : 0.45));
    dc.fillEllipse(new Rect(x - rr, y - rr, rr * 2, rr * 2));
  }
  // ortada ay: doluluk döngünün ortasına doğru artar
  const f = 1 - Math.abs(1 - (2 * Math.min(st.day, T)) / T);
  const mr = size * 0.2;
  dc.setFillColor(new Color(C.ay.hex, 0.12 + 0.88 * f));
  dc.fillEllipse(new Rect(size / 2 - mr, size / 2 - mr, mr * 2, mr * 2));
  return dc.getImage();
}

function text(stack, s, font, color) {
  const t = stack.addText(s);
  t.font = font;
  t.textColor = color;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.6;
  return t;
}

async function build() {
  const s = await load();
  const fam = config.widgetFamily || 'medium';
  const plain = String(args.widgetParameter || '').toLowerCase().includes('sade');
  const st = state(s);
  const w = new ListWidget();
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);
  const lock = fam.startsWith('accessory');
  if (!lock) {
    const g = new LinearGradient();
    g.colors = [C.bg1, C.bg2];
    g.locations = [0, 1];
    w.backgroundGradient = g;
  }

  if (!st) {
    text(w, s && s.closed ? 'Paylaşım kapalı' : 'Veri yok', Font.semiboldRoundedSystemFont(14), C.white);
    return w;
  }
  const phase = st.phase ? PHASE[st.phase] : '';
  const nextLine = s.nextFrom ? (st.t > dayNum(s.nextTo) ? 'Regl aralığı geçti' : `Regl ${range(dayNum(s.nextFrom), dayNum(s.nextTo))}`) : '';

  if (fam === 'accessoryInline') { w.addText(plain ? `Evre ${st.day}` : `${st.day}. gün${nextLine ? `, ${nextLine[0].toLowerCase()}${nextLine.slice(1)}` : ''}`); return w; }
  if (fam === 'accessoryCircular') {
    w.addAccessoryWidgetBackground = true;
    const v = w.addStack(); v.layoutVertically(); v.centerAlignContent();
    text(v, String(st.day), Font.boldRoundedSystemFont(22), Color.white()).centerAlignText();
    if (!plain) text(v, 'gün', Font.mediumRoundedSystemFont(10), Color.white()).centerAlignText();
    return w;
  }
  if (fam === 'accessoryRectangular') {
    text(w, plain ? `${st.day}. gün` : `${st.day}. gün${phase ? `, ${phase.toLowerCase()}` : ''}`, Font.boldRoundedSystemFont(14), Color.white());
    if (!plain && nextLine) text(w, nextLine, Font.mediumRoundedSystemFont(12), Color.white());
    if (!plain && st.fertile) text(w, st.fertileText, Font.mediumRoundedSystemFont(12), Color.white());
    return w;
  }

  w.setPadding(14, 14, 14, 14);
  if (fam === 'small') {
    const img = w.addImage(ring(st, 120));
    img.imageSize = new Size(64, 64);
    img.centerAlignImage();
    w.addSpacer(6);
    text(w, `${st.day}. gün`, Font.boldRoundedSystemFont(22), C.white).centerAlignText();
    if (!plain) {
      if (phase) text(w, phase, Font.mediumRoundedSystemFont(12), C.soft).centerAlignText();
      if (nextLine) text(w, nextLine, Font.mediumRoundedSystemFont(11), C.soft).centerAlignText();
    }
    return w;
  }
  const row = w.addStack();
  row.centerAlignContent();
  const img = row.addImage(ring(st, 220));
  img.imageSize = new Size(118, 118);
  row.addSpacer(14);
  const col = row.addStack();
  col.layoutVertically();
  if (CFG.name) text(col, CFG.name, Font.mediumRoundedSystemFont(12), C.soft);
  text(col, `${st.day}. gün`, Font.boldRoundedSystemFont(30), C.white);
  if (!plain) {
    if (phase) text(col, phase, Font.mediumRoundedSystemFont(14), C.soft);
    col.addSpacer(6);
    if (nextLine) text(col, nextLine, Font.semiboldRoundedSystemFont(14), C.white);
    if (st.fertile) text(col, st.fertileText, Font.semiboldRoundedSystemFont(13), C.dog);
    else if (st.ov !== null && st.t <= st.ov) text(col, `Yumurtlama ${dm(st.ov)}`, Font.mediumRoundedSystemFont(13), C.dog);
  }
  return w;
}

const widget = await build();
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
