// Evre bildirim sunucusu (Cloudflare Worker)
//
// Bildiği tek şeyler: push aboneliği, saat dilimi, hatırlatma saatleri ve "bugün kayıt girildi mi".
// Döngü ve sağlık verisi buraya hiç gelmez. Bildirim metnini telefondaki service worker yazar.
//
// KV anahtarları:
//   vapid          { publicKey, privateJwk }   ilk istekte üretilir
//   sub:<id>       { tokenHash, subscription, tz, times, logged, sent: { date, ks }, alerts: [{ at, box }] }
//   sh:<id>        partner kanalı: { ..., alerts: [{ at, box }] } partnerin aboneliğine gider
//
// alerts: telefonun kendi şifrelediği uyarılar. Sunucu sadece gönderme anını bilir, içeriği açamaz.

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
const MAX_ALERTS = 8;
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

async function authed(env, body) {
  if (!body || !ID.test(body.id || '') || typeof body.token !== 'string') return null;
  const rec = await env.EVRE_KV.get(`sub:${body.id}`, 'json');
  if (!rec || rec.tokenHash !== await sha256(body.token)) return null;
  return rec;
}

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

// Vadesi gelenleri ayır. Çok gecikmiş olanlar gönderilmeden atılır.
export function splitDue(alerts, now = Date.now()) {
  const due = [], rest = [];
  for (const a of alerts || []) {
    if (a.at > now) rest.push(a);
    else if (now - a.at <= ALERT_STALE) due.push(a);
  }
  return { due, rest };
}

async function deliver(env, id, rec, payload) {
  const vapid = await getVapid(env);
  const res = await sendPush(rec.subscription, payload, vapid, SUBJECT);
  if (res.status === 404 || res.status === 410) {
    await env.EVRE_KV.delete(`sub:${id}`);
    return 'silindi';
  }
  return res.status;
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
      const rec = await env.EVRE_KV.get(key.name, 'json');
      if (!rec) continue;
      const due = dueReminder(rec, now);
      const al = splitDue(rec.alerts, now.getTime());
      const alertsChanged = (rec.alerts || []).length !== al.rest.length;
      if (!due && !alertsChanged) continue;
      const next = { ...rec };
      if (due) next.sent = { date: due.date, ks: due.ks };
      if (alertsChanged) next.alerts = al.rest;
      await env.EVRE_KV.put(key.name, JSON.stringify(next));
      const id = key.name.slice(4);
      for (const a of al.due) {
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
      const rec = await env.EVRE_KV.get(key.name, 'json');
      if (!rec || !rec.alerts || !rec.alerts.length) continue;
      const al = splitDue(rec.alerts, now.getTime());
      if (al.rest.length === rec.alerts.length) continue;
      await env.EVRE_KV.put(key.name, JSON.stringify({ ...rec, alerts: al.rest }), { expirationTtl: SHARE_TTL });
      const pid = rec.subs && rec.subs.p;
      const sub = pid ? await env.EVRE_KV.get(`sub:${pid}`, 'json') : null;
      if (!sub) continue;
      for (const a of al.due) {
        try { await deliver(env, pid, sub, { kind: 'alert', c: 'p', box: a.box }); } catch (e) { console.log('partner uyarısı', e && e.message); }
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

const SHARE_ID = /^[A-Za-z0-9_-]{16,32}$/;
const SHARE_TTL = 120 * 24 * 3600;
const validBox = (b, max) => b && typeof b.n === 'string' && b.n.length <= 20 && typeof b.ct === 'string' && b.ct.length <= max;

async function share(env, action, body, origin) {
  if (!SHARE_ID.test(body.id || '')) return json({ error: 'kimlik' }, 400, origin);
  const key = `sh:${body.id}`;
  const save = (rec) => env.EVRE_KV.put(key, JSON.stringify(rec), { expirationTtl: SHARE_TTL });

  if (action === 'open') {
    if (typeof body.ownerToken !== 'string' || typeof body.partnerToken !== 'string' || body.ownerToken.length < 16 || body.partnerToken.length < 16) return json({ error: 'jeton' }, 400, origin);
    const ownerHash = await sha256(body.ownerToken);
    const existing = await env.EVRE_KV.get(key, 'json');
    if (existing && existing.ownerHash !== ownerHash) return json({ error: 'dolu' }, 409, origin);
    if (!existing) await save({ ownerHash, partnerHash: await sha256(body.partnerToken), summary: null, notes: [], subs: {}, created: Date.now() });
    return json({ ok: true }, 200, origin);
  }

  const rec = await env.EVRE_KV.get(key, 'json');
  if (!rec) return json({ error: 'kapalı' }, 404, origin);
  const h = typeof body.token === 'string' ? await sha256(body.token) : '';
  const role = h === rec.ownerHash ? 'o' : h === rec.partnerHash ? 'p' : null;
  if (!role) return json({ error: 'yetki' }, 403, origin);

  if (action === 'get') {
    if (role === 'p' && !rec.joinedAt) { rec.joinedAt = Date.now(); await save(rec); }
    return json({ role, summary: rec.summary, notes: rec.notes, joinedAt: rec.joinedAt || null }, 200, origin);
  }
  if (action === 'put') {
    if (role !== 'o' || !validBox(body.box, 20000)) return json({ error: 'geçersiz' }, 400, origin);
    rec.summary = { n: body.box.n, ct: body.box.ct, at: Date.now() };
    await save(rec);
    return json({ ok: true }, 200, origin);
  }
  if (action === 'note') {
    if (!validBox(body.box, 4000)) return json({ error: 'geçersiz' }, 400, origin);
    rec.notes = [...(rec.notes || []), { from: role, n: body.box.n, ct: body.box.ct, at: Date.now() }].slice(-40);
    await save(rec);
    const other = rec.subs && rec.subs[role === 'o' ? 'p' : 'o'];
    if (other) {
      const sub = await env.EVRE_KV.get(`sub:${other}`, 'json');
      if (sub) { try { await deliver(env, other, sub, { kind: 'note' }); } catch (e) { console.log('not bildirimi', e && e.message); } }
    }
    return json({ ok: true }, 200, origin);
  }
  if (action === 'alerts') {
    if (role !== 'o') return json({ error: 'yetki' }, 403, origin);
    const alerts = cleanAlerts(body.alerts);
    if (!alerts) return json({ error: 'geçersiz' }, 400, origin);
    rec.alerts = alerts;
    await save(rec);
    return json({ ok: true }, 200, origin);
  }
  if (action === 'link') {
    // Bu cihazın bildirim aboneliğini kanala bağla, böylece karşı taraf not yazınca haber gelir
    const sub = await authed(env, { id: body.subId, token: body.subToken });
    if (!sub) return json({ error: 'abonelik' }, 403, origin);
    rec.subs = { ...(rec.subs || {}), [role]: body.subId };
    await save(rec);
    return json({ ok: true }, 200, origin);
  }
  if (action === 'leave') {
    if (role === 'p') { rec.subs = { ...(rec.subs || {}), p: undefined }; rec.joinedAt = null; await save(rec); }
    return json({ ok: true }, 200, origin);
  }
  if (action === 'close') {
    if (role !== 'o') return json({ error: 'yetki' }, 403, origin);
    await env.EVRE_KV.delete(key);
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
      const existing = await env.EVRE_KV.get(key, 'json');
      const tokenHash = await sha256(body.token);
      if (existing && existing.tokenHash !== tokenHash) return json({ error: 'yetki' }, 403, origin);
      const s = body.subscription;
      await env.EVRE_KV.put(key, JSON.stringify({
        ...(existing || {}),
        tokenHash,
        subscription: { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } },
        tz: body.tz,
        times,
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
    const key = `sub:${body.id}`;

    if (url.pathname === '/api/logged') {
      if (!DATE.test(body.date || '')) return json({ error: 'tarih' }, 400, origin);
      await env.EVRE_KV.put(key, JSON.stringify({ ...rec, logged: body.date }));
      return json({ ok: true }, 200, origin);
    }
    if (url.pathname === '/api/alerts') {
      const alerts = cleanAlerts(body.alerts);
      if (!alerts) return json({ error: 'geçersiz' }, 400, origin);
      await env.EVRE_KV.put(key, JSON.stringify({ ...rec, alerts }));
      return json({ ok: true }, 200, origin);
    }
    if (url.pathname === '/api/unsubscribe') {
      await env.EVRE_KV.delete(key);
      return json({ ok: true }, 200, origin);
    }
    if (url.pathname === '/api/test') {
      const nowMs = Date.now();
      if (rec.lastTest && nowMs - rec.lastTest < 30000) return json({ error: 'çok sık' }, 429, origin);
      await env.EVRE_KV.put(key, JSON.stringify({ ...rec, lastTest: nowMs }));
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
