// Evre bildirim sunucusu (Cloudflare Worker)
//
// Bildiği tek şeyler: push aboneliği, saat dilimi, hatırlatma saatleri ve "bugün kayıt girildi mi".
// Döngü ve sağlık verisi buraya hiç gelmez. Bildirim metnini telefondaki service worker yazar.
//
// KV anahtarları. Her bilgi ayrı anahtarda: KV'de işlem (transaction) yok, aynı kaydı oku-değiştir-yaz
// yapan iki istek birbirinin yazdığını silebilir. Ayrı anahtarlarda her yazan sadece kendi parçasını yazar.
//   vapid          { publicKey, privateJwk }   ilk istekte üretilir
//   sub:<id>       { tokenHash, subscription, tz, times }    sadece abone olurken yazılır
//   lg:<id>        'YYYY-MM-DD'  bugün kayıt girildi (telefon yazar)
//   snt:<id>       { date, ks }  bugün gönderilen hatırlatmalar (cron yazar)
//   al:<id>        [{ at, box }] telefonun şifrelediği uyarılar (telefon yazar)
//   als:<id>       son gönderilen uyarının zamanı (cron yazar)
//   dl:<id>        son 15 gönderim ve push servisinin yanıtı (teşhis için, uygulamada görünür)
//   sh:<id>        partner kanalı: { ownerHash, partnerHash, created }
//   sh:<id>:s      şifreli özet          sh:<id>:n  şifreli notlar      sh:<id>:j  partnerin katıldığı an
//   sh:<id>:o/:p   tarafların bildirim aboneliği    sh:<id>:a  partnere uyarılar    sh:<id>:as  son gönderilen uyarı
//
// Uyarılar: sunucu sadece gönderme anını bilir, içeriği açamaz.

import { generateVapid, sendPush } from './webpush.js';
import { VERSION, CHANGES } from '../../changelog.js';

const SUBJECT = 'https://umutcan11.github.io/evre/';
const ORIGINS = new Set(['https://umutcan11.github.io', 'http://localhost:8765', 'http://localhost:8766']);
// Sadece bilinen push servislerine istek atılır (başka adreslere istek attırılamasın diye).
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
// Cron gecikse bile hatırlatma bu pencere içinde gönderilir (dakika).
const WINDOW = 25;
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_BACKUP = 400000; // base64 karakter, yaklaşık 300 KB
const BACKUP_TTL = 400 * 24 * 3600; // kullanılmayan yedek 400 gün sonra silinir
const MAX_ALERTS = 12;
const ALERT_AHEAD = 120 * 24 * 3600 * 1000; // en fazla 120 gün sonrası
const ALERT_STALE = 6 * 3600 * 1000; // cron 6 saatten fazla geciktiyse eski uyarı gönderilmez

const json = (data, status = 200, origin) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json', ...cors(origin) },
});
function cors(origin) {
  return origin && ORIGINS.has(origin)
    ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' }
    : {};
}

async function sha256(s) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getVapid(env) {
  let v = await env.EVRE_KV.get('vapid', 'json');
  if (!v) {
    v = await generateVapid();
    await env.EVRE_KV.put('vapid', JSON.stringify(v));
  }
  return v;
}

function validSubscription(s) {
  if (!s || typeof s.endpoint !== 'string' || !s.keys || typeof s.keys.p256dh !== 'string' || typeof s.keys.auth !== 'string') return false;
  let u;
  try { u = new URL(s.endpoint); } catch { return false; }
  return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname)) && s.keys.p256dh.length < 200 && s.keys.auth.length < 64;
}

function validTz(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return typeof tz === 'string' && tz.length < 64; } catch { return false; }
}

// 0.8.0 öncesi tek kayıtta duran alanları ayrı anahtarlara taşı
const LEGACY_SUB = ['logged', 'sent', 'alerts', 'lastTest'];
async function migrateSub(env, id, rec) {
  if (!rec || !LEGACY_SUB.some((k) => k in rec)) return rec;
  const { logged, sent, alerts, lastTest, ...clean } = rec;
  if (logged && !(await env.EVRE_KV.get(`lg:${id}`))) await env.EVRE_KV.put(`lg:${id}`, logged);
  if (sent && !(await env.EVRE_KV.get(`snt:${id}`))) await env.EVRE_KV.put(`snt:${id}`, JSON.stringify(sent));
  if (alerts && alerts.length && !(await env.EVRE_KV.get(`al:${id}`))) await env.EVRE_KV.put(`al:${id}`, JSON.stringify(alerts));
  await env.EVRE_KV.put(`sub:${id}`, JSON.stringify(clean));
  return clean;
}

async function authed(env, body) {
  if (!body || !ID.test(body.id || '') || typeof body.token !== 'string') return null;
  const rec = await env.EVRE_KV.get(`sub:${body.id}`, 'json');
  if (!rec || rec.tokenHash !== await sha256(body.token)) return null;
  return migrateSub(env, body.id, rec);
}

async function dropSub(env, id) {
  await Promise.all(['sub', 'lg', 'snt', 'al', 'als'].map((p) => env.EVRE_KV.delete(`${p}:${id}`)));
}

// ---------- bildirim içeriği ----------
// iOS 18.4+ "bildirime dayalı" (declarative) push: telefon bildirimi service worker'ı beklemeden kendisi gösterir.
// mutable: true ile service worker yine çalışır ve bildirimi zenginleştirebilir (durum satırı, şifreli uyarının metni).
// Service worker yetişemezse ya da hata verirse buradaki metin gösterilir. Sessiz push riski kalmaz.
// Bu biçimi sadece onu anlayan service worker sürümüne (0.9.0, swv 900) gönderiyoruz. Eski sürüm eski biçimi alır.
export const DECLARATIVE_SWV = 900;
const APP_URL = 'https://umutcan11.github.io/evre/';
export const REMINDERS = [
  'Bugünkü kaydını girmeyi unutma.',
  'Bugünkü kayıt hâlâ bekliyor. Bir dokunuş yeter.',
  'Günü kaçırma, kayıt 10 saniye sürer.',
  'Son hatırlatma: bugünkü kayıt eksik.',
];
function fallbackText(p) {
  switch (p.kind) {
    case 'update': return { title: 'Evre güncellendi', body: p.text ? String(p.text).slice(0, 120) : 'Yeni sürümde neler değiştiğini görmek için aç.', path: '' };
    case 'note': return { title: 'Evre', body: 'Yeni bir notun var.', path: '#/biz' };
    case 'test': return { title: 'Evre', body: 'Bildirimler çalışıyor.', path: '' };
    case 'alert': return { title: 'Evre', body: 'Evre’de yeni bir bilgi var.', path: '' };
    case 'closed': return { title: 'Evre', body: 'Partnerin paylaşımı kapattı.', path: '' };
    default: return { title: 'Evre', body: REMINDERS[Math.min(REMINDERS.length - 1, Math.max(0, (p.k || 1) - 1))], path: '' };
  }
}
export function pushBody(rec, payload) {
  if (!(rec.swv >= DECLARATIVE_SWV)) return payload;
  const f = fallbackText(payload);
  return { web_push: 8030, notification: { title: f.title, body: f.body, navigate: APP_URL + f.path, silent: false, data: payload }, mutable: true };
}

const KIND_TTL = { update: 3 * 86400, note: 86400, alert: 6 * 3600 };

// Saat dilimine göre yerel tarih ve gece yarısından beri geçen dakika
export function localNow(tz, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

// Hangi hatırlatma şimdi gönderilmeli? Yoksa null. Kaçırılanlar atlanır, sadece en son vadesi gelen gider.
export function dueReminder(rec, now = new Date()) {
  const { date, minutes } = localNow(rec.tz, now);
  if (rec.logged === date) return null;
  const sent = rec.sent && rec.sent.date === date ? rec.sent.ks : [];
  let due = null;
  rec.times.forEach((t, i) => {
    const [h, m] = t.split(':').map(Number);
    const at = h * 60 + m;
    if (minutes >= at && minutes < at + WINDOW && !sent.includes(i)) due = i;
  });
  if (due === null) return null;
  const ks = [...new Set([...sent, ...rec.times.map((_, i) => i).filter((i) => i <= due)])];
  return { date, k: due + 1, n: rec.times.length, ks };
}

// İstemciden gelen uyarı listesi: sıralı, sınırlı, geçmişte kalmış olanlar atılır
export function cleanAlerts(list, now = Date.now()) {
  if (!Array.isArray(list) || list.length > MAX_ALERTS) return null;
  const out = [];
  for (const a of list) {
    if (!a || !Number.isFinite(a.at) || !validBox(a.box, 1500)) return null;
    if (a.at > now + ALERT_AHEAD) return null;
    if (a.at < now - ALERT_STALE) continue;
    out.push({ at: Math.round(a.at), box: { n: a.box.n, ct: a.box.ct } });
  }
  return out.sort((x, y) => x.at - y.at);
}

// Şimdi gönderilecekler: vakti gelmiş, daha önce gönderilmemiş (son gönderilenden sonra), çok da eskimemiş.
// Liste telefonun malı, cron ona dokunmaz. Gönderildiği sadece "son gönderilen an" ile işaretlenir.
export function dueAlerts(alerts, lastSent, now = Date.now()) {
  return (alerts || []).filter((a) => a.at <= now && a.at > (lastSent || 0) && now - a.at <= ALERT_STALE);
}

async function deliver(env, id, rec, payload) {
  const vapid = await getVapid(env);
  let status = 0;
  try {
    const res = await sendPush(rec.subscription, pushBody(rec, payload), vapid, SUBJECT, { ttl: KIND_TTL[payload.kind] || 3600 });
    status = res.status;
  } catch (e) {
    console.log('push gönderilemedi', e && e.message); // status 0 olarak kaydedilir
  } finally {
    // Teşhis kaydı: ne zaman, ne gönderildi, push servisi ne dedi (içerik yok)
    try {
      const log = (await env.EVRE_KV.get(`dl:${id}`, 'json')) || [];
      log.push({ at: Date.now(), k: payload.kind || 'reminder', s: status, d: rec.swv >= DECLARATIVE_SWV ? 1 : 0 });
      await env.EVRE_KV.put(`dl:${id}`, JSON.stringify(log.slice(-15)), { expirationTtl: 30 * 86400 });
    } catch { /* kayıt tutulamazsa gönderim yine geçerli */ }
  }
  if (status === 404 || status === 410) {
    await dropSub(env, id);
    return 'silindi';
  }
  return status;
}

// Yeni sürüm yayına girince bildirimi açık herkese bir kez haber ver
export async function announceUpdate(env) {
  const done = await env.EVRE_KV.get('announced');
  if (done === VERSION) return 0;
  await env.EVRE_KV.put('announced', VERSION);
  const c = CHANGES.find((x) => x.v === VERSION);
  // İlk kurulumda (hiç duyuru yapılmamışsa) da duyurulur; notify:false sürümler sessiz geçer
  if (!c || !c.notify) return 0;
  let sent = 0;
  let cursor;
  do {
    const page = await env.EVRE_KV.list({ prefix: 'sub:', cursor });
    for (const key of page.keys) {
      const rec = await env.EVRE_KV.get(key.name, 'json');
      if (!rec) continue;
      try { await deliver(env, key.name.slice(4), rec, { kind: 'update', v: VERSION, text: c.title }); sent++; } catch (e) { console.log('duyuru hatası', e && e.message); }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return sent;
}

async function runReminders(env, now = new Date()) {
  let cursor;
  do {
    const page = await env.EVRE_KV.list({ prefix: 'sub:', cursor });
    for (const key of page.keys) {
      const id = key.name.slice(4);
      const rec = await migrateSub(env, id, await env.EVRE_KV.get(key.name, 'json'));
      if (!rec) continue;
      const [logged, sent, alerts, lastSent] = await Promise.all([
        env.EVRE_KV.get(`lg:${id}`), env.EVRE_KV.get(`snt:${id}`, 'json'), env.EVRE_KV.get(`al:${id}`, 'json'), env.EVRE_KV.get(`als:${id}`),
      ]);
      const due = dueReminder({ ...rec, logged, sent }, now);
      const dueA = dueAlerts(alerts, Number(lastSent) || 0, now.getTime());
      if (due) await env.EVRE_KV.put(`snt:${id}`, JSON.stringify({ date: due.date, ks: due.ks }));
      if (dueA.length) await env.EVRE_KV.put(`als:${id}`, String(Math.max(...dueA.map((a) => a.at))));
      for (const a of dueA) {
        try { await deliver(env, id, rec, { kind: 'alert', c: 'o', box: a.box }); } catch (e) { console.log('uyarı hatası', e && e.message); }
      }
      if (due) {
        try {
          await deliver(env, id, rec, { kind: 'reminder', k: due.k, n: due.n });
        } catch (e) {
          console.log('push hatası', e && e.message);
        }
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

// Partner kanallarındaki vadesi gelen uyarılar partnerin aboneliğine gider
async function runShareAlerts(env, now = new Date()) {
  let cursor;
  do {
    const page = await env.EVRE_KV.list({ prefix: 'sh:', cursor });
    for (const key of page.keys) {
      if (!key.name.endsWith(':a')) continue;
      const base = key.name.slice(0, -2);
      const [alerts, lastSent] = await Promise.all([env.EVRE_KV.get(key.name, 'json'), env.EVRE_KV.get(`${base}:as`)]);
      const dueA = dueAlerts(alerts, Number(lastSent) || 0, now.getTime());
      if (!dueA.length) continue;
      await env.EVRE_KV.put(`${base}:as`, String(Math.max(...dueA.map((a) => a.at))), { expirationTtl: SHARE_TTL });
      const pid = await env.EVRE_KV.get(`${base}:p`);
      const sub = pid ? await env.EVRE_KV.get(`sub:${pid}`, 'json') : null;
      if (!sub) continue;
      for (const a of dueA) {
        try { await deliver(env, pid, sub, { kind: 'alert', c: 'p', box: a.box }); } catch (e) { console.log('partner uyarısı', e && e.message); }
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

const SHARE_ID = /^[A-Za-z0-9_-]{16,32}$/;
const SHARE_TTL = 120 * 24 * 3600;
const validBox = (b, max) => b && typeof b.n === 'string' && b.n.length <= 20 && typeof b.ct === 'string' && b.ct.length <= max;

// 0.8.0 öncesi kanallar tek kayıttı: parçalarını ayrı anahtarlara taşı
async function migrateShare(env, key, rec) {
  if (!rec || !['summary', 'notes', 'subs', 'joinedAt', 'alerts'].some((k) => k in rec)) return rec;
  const { summary, notes, subs, joinedAt, alerts, ...clean } = rec;
  const put = (k, v) => env.EVRE_KV.put(`${key}:${k}`, typeof v === 'string' ? v : JSON.stringify(v), { expirationTtl: SHARE_TTL });
  if (summary) await put('s', summary);
  if (notes && notes.length) await put('n', notes);
  if (subs && subs.o) await put('o', subs.o);
  if (subs && subs.p) await put('p', subs.p);
  if (joinedAt) await put('j', String(joinedAt));
  if (alerts && alerts.length) await put('a', alerts);
  await env.EVRE_KV.put(key, JSON.stringify(clean), { expirationTtl: SHARE_TTL });
  return clean;
}

const SHARE_PARTS = ['s', 'n', 'j', 'o', 'p', 'a', 'as'];

async function share(env, action, body, origin) {
  if (!SHARE_ID.test(body.id || '')) return json({ error: 'kimlik' }, 400, origin);
  const key = `sh:${body.id}`;
  const kv = env.EVRE_KV;
  const put = (part, v) => kv.put(part ? `${key}:${part}` : key, typeof v === 'string' ? v : JSON.stringify(v), { expirationTtl: SHARE_TTL });

  if (action === 'open') {
    if (typeof body.ownerToken !== 'string' || typeof body.partnerToken !== 'string' || body.ownerToken.length < 16 || body.partnerToken.length < 16) return json({ error: 'jeton' }, 400, origin);
    const ownerHash = await sha256(body.ownerToken);
    const existing = await kv.get(key, 'json');
    if (existing && existing.ownerHash !== ownerHash) return json({ error: 'dolu' }, 409, origin);
    if (!existing) await put('', { ownerHash, partnerHash: await sha256(body.partnerToken), created: Date.now() });
    return json({ ok: true }, 200, origin);
  }

  const rec = await migrateShare(env, key, await kv.get(key, 'json'));
  if (!rec) return json({ error: 'kapalı' }, 404, origin);
  const h = typeof body.token === 'string' ? await sha256(body.token) : '';
  const role = h === rec.ownerHash ? 'o' : h === rec.partnerHash ? 'p' : null;
  if (!role) return json({ error: 'yetki' }, 403, origin);

  if (action === 'get') {
    let [summary, notes, joinedAt] = await Promise.all([kv.get(`${key}:s`, 'json'), kv.get(`${key}:n`, 'json'), kv.get(`${key}:j`)]);
    if (role === 'p' && !joinedAt) { joinedAt = String(Date.now()); await put('j', joinedAt); }
    return json({ role, summary: summary || null, notes: notes || [], joinedAt: joinedAt ? Number(joinedAt) : null }, 200, origin);
  }
  if (action === 'put') {
    // Özet artık geçmiş kayıtları da taşıyor (yaklaşık 400 gün): sınır buna göre
    if (role !== 'o' || !validBox(body.box, 400000)) return json({ error: 'geçersiz' }, 400, origin);
    await put('s', { n: body.box.n, ct: body.box.ct, at: Date.now() });
    // Sahibi düzenli yazdıkça kanal ve parçaları canlı kalır (kullanılmayan kanal 120 gün sonra silinir)
    await put('', rec);
    for (const part of ['j', 'o', 'p', 'n']) {
      const v = await kv.get(`${key}:${part}`);
      if (v !== null) await put(part, v);
    }
    return json({ ok: true }, 200, origin);
  }
  if (action === 'note') {
    if (!validBox(body.box, 4000)) return json({ error: 'geçersiz' }, 400, origin);
    const notes = (await kv.get(`${key}:n`, 'json')) || [];
    await put('n', [...notes, { from: role, n: body.box.n, ct: body.box.ct, at: Date.now() }].slice(-40));
    const other = await kv.get(`${key}:${role === 'o' ? 'p' : 'o'}`);
    if (other) {
      const sub = await kv.get(`sub:${other}`, 'json');
      // Hazır durum cümleleri metniyle bildirilir: metin kanal anahtarıyla telefonda şifrelendi (push), sunucu açamaz
      const payload = validBox(body.push, 1500) ? { kind: 'note', c: 'ch', box: { n: body.push.n, ct: body.push.ct } } : { kind: 'note' };
      if (sub) { try { await deliver(env, other, sub, payload); } catch (e) { console.log('not bildirimi', e && e.message); } }
    }
    return json({ ok: true }, 200, origin);
  }
  if (action === 'alerts') {
    if (role !== 'o') return json({ error: 'yetki' }, 403, origin);
    const alerts = cleanAlerts(body.alerts);
    if (!alerts) return json({ error: 'geçersiz' }, 400, origin);
    await put('a', alerts);
    return json({ ok: true }, 200, origin);
  }
  if (action === 'link') {
    // Bu cihazın bildirim aboneliğini kanala bağla, böylece karşı taraf not yazınca haber gelir
    const sub = await authed(env, { id: body.subId, token: body.subToken });
    if (!sub) return json({ error: 'abonelik' }, 403, origin);
    await put(role, body.subId);
    return json({ ok: true }, 200, origin);
  }
  if (action === 'leave') {
    if (role === 'p') await Promise.all([kv.delete(`${key}:p`), kv.delete(`${key}:j`)]);
    return json({ ok: true }, 200, origin);
  }
  if (action === 'close') {
    if (role !== 'o') return json({ error: 'yetki' }, 403, origin);
    // Partner habersiz kalmasın: kapatıldığını bildir (içerik yok)
    const pid = await kv.get(`${key}:p`);
    const psub = pid ? await kv.get(`sub:${pid}`, 'json') : null;
    if (psub) { try { await deliver(env, pid, psub, { kind: 'closed' }); } catch (e) { console.log('kapatma bildirimi', e && e.message); } }
    await Promise.all([kv.delete(key), ...SHARE_PARTS.map((p) => kv.delete(`${key}:${p}`))]);
    return json({ ok: true }, 200, origin);
  }
  return json({ error: 'bulunamadı' }, 404, origin);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('origin');
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });

    if (req.method === 'GET' && url.pathname === '/api/vapid') {
      return json({ publicKey: (await getVapid(env)).publicKey }, 200, origin);
    }
    if (req.method !== 'POST') return json({ error: 'bulunamadı' }, 404, origin);

    let body;
    try { body = await req.json(); } catch { return json({ error: 'geçersiz istek' }, 400, origin); }

    if (url.pathname === '/api/subscribe') {
      if (!ID.test(body.id || '') || typeof body.token !== 'string' || body.token.length < 16 || body.token.length > 64) return json({ error: 'kimlik' }, 400, origin);
      if (!validSubscription(body.subscription)) return json({ error: 'abonelik' }, 400, origin);
      if (!validTz(body.tz)) return json({ error: 'saat dilimi' }, 400, origin);
      const times = Array.isArray(body.times) ? body.times.filter((t) => TIME.test(t)).slice(0, 4) : [];
      // Partner modunda hatırlatma yok: saat listesi boş olabilir (sadece not ve güncelleme bildirimleri)
      const key = `sub:${body.id}`;
      const existing = await migrateSub(env, body.id, await env.EVRE_KV.get(key, 'json'));
      const tokenHash = await sha256(body.token);
      if (existing && existing.tokenHash !== tokenHash) return json({ error: 'yetki' }, 403, origin);
      const s = body.subscription;
      await env.EVRE_KV.put(key, JSON.stringify({
        ...(existing || {}),
        tokenHash,
        subscription: { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } },
        tz: body.tz,
        times,
        swv: Number.isInteger(body.swv) && body.swv >= 0 && body.swv < 1000000 ? body.swv : 0,
      }));
      return json({ ok: true }, 200, origin);
    }

    // ---------- Biz: partner paylaşımı ve notlar (içerik şifreli, anahtar sunucuya gelmez) ----------
    if (url.pathname.startsWith('/api/share/')) return share(env, url.pathname.slice(11), body, origin);

    // ---------- şifreli yedek: sunucu içeriği okuyamaz ----------
    if (url.pathname.startsWith('/api/backup/')) {
      if (!HEX64.test(body.k || '')) return json({ error: 'anahtar' }, 400, origin);
      const bk = `bk:${body.k}`;
      if (url.pathname === '/api/backup/put') {
        if (typeof body.iv !== 'string' || body.iv.length > 24 || typeof body.ct !== 'string' || body.ct.length > MAX_BACKUP) return json({ error: 'boyut' }, 400, origin);
        const at = Date.now();
        await env.EVRE_KV.put(bk, JSON.stringify({ iv: body.iv, ct: body.ct, at }), { expirationTtl: BACKUP_TTL });
        return json({ ok: true, at }, 200, origin);
      }
      if (url.pathname === '/api/backup/get') {
        const v = await env.EVRE_KV.get(bk, 'json');
        return v ? json(v, 200, origin) : json({ error: 'yok' }, 404, origin);
      }
      if (url.pathname === '/api/backup/delete') {
        await env.EVRE_KV.delete(bk);
        return json({ ok: true }, 200, origin);
      }
      return json({ error: 'bulunamadı' }, 404, origin);
    }

    const rec = await authed(env, body);
    if (!rec) return json({ error: 'yetki' }, 403, origin);
    if (url.pathname === '/api/logged') {
      if (!DATE.test(body.date || '')) return json({ error: 'tarih' }, 400, origin);
      await env.EVRE_KV.put(`lg:${body.id}`, body.date);
      return json({ ok: true }, 200, origin);
    }
    if (url.pathname === '/api/alerts') {
      const alerts = cleanAlerts(body.alerts);
      if (!alerts) return json({ error: 'geçersiz' }, 400, origin);
      await env.EVRE_KV.put(`al:${body.id}`, JSON.stringify(alerts));
      return json({ ok: true }, 200, origin);
    }
    if (url.pathname === '/api/log') {
      const [log, announced] = await Promise.all([env.EVRE_KV.get(`dl:${body.id}`, 'json'), env.EVRE_KV.get('announced')]);
      return json({ log: log || [], swv: rec.swv || 0, times: rec.times, announced, version: VERSION }, 200, origin);
    }
    if (url.pathname === '/api/unsubscribe') {
      await dropSub(env, body.id);
      return json({ ok: true }, 200, origin);
    }
    if (url.pathname === '/api/test') {
      const nowMs = Date.now();
      const last = Number(await env.EVRE_KV.get(`tst:${body.id}`)) || 0;
      if (nowMs - last < 30000) return json({ error: 'çok sık' }, 429, origin);
      await env.EVRE_KV.put(`tst:${body.id}`, String(nowMs), { expirationTtl: 3600 });
      const status = await deliver(env, body.id, rec, { kind: 'test' });
      return json({ ok: true, status }, 200, origin);
    }
    return json({ error: 'bulunamadı' }, 404, origin);
  },

  async scheduled(event, env, ctx) {
    const now = new Date(event.scheduledTime);
    ctx.waitUntil(Promise.all([runReminders(env, now), runShareAlerts(env, now), announceUpdate(env)]));
  },
};
