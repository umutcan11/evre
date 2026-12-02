import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import ece from 'http_ece';
import { encryptPayload, generateVapid, vapidHeader, b64u, fromB64u } from '../src/webpush.js';
import worker, { dueReminder, localNow, announceUpdate } from '../src/index.js';
import { VERSION } from '../../changelog.js';

// Tarayıcı tarafı (iPhone) gibi davranan anahtarlar
function userAgentKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth), authBuf: auth };
}

test('şifrelenen içerik RFC 8291 alıcısı tarafından çözülüyor', async () => {
  const ua = userAgentKeys();
  const msg = JSON.stringify({ kind: 'reminder', k: 2, n: 4 });
  const body = await encryptPayload(msg, ua.p256dh, ua.auth);
  const plain = ece.decrypt(Buffer.from(body), {
    version: 'aes128gcm',
    privateKey: ua.ecdh,
    authSecret: ua.authBuf,
  });
  assert.equal(plain.toString(), msg);
  assert.equal(body[20], 65); // keyid uzunluğu = gönderenin açık anahtarı
});

test('VAPID imzası doğrulanıyor ve alanlar doğru', async () => {
  const vapid = await generateVapid();
  const h = await vapidHeader('https://web.push.apple.com/abc', vapid, 'https://evre-bm1.pages.dev', 1_800_000_000_000);
  const [, t, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, vapid.publicKey);
  const [hd, cl, sig] = t.split('.');
  const claims = JSON.parse(Buffer.from(fromB64u(cl)).toString());
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, 'https://evre-bm1.pages.dev');
  assert.equal(claims.exp, 1_800_000_000 + 12 * 3600);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: vapid.privateJwk.x, y: vapid.privateJwk.y }, format: 'jwk' });
  const ok = crypto.verify('sha256', Buffer.from(`${hd}.${cl}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(fromB64u(sig)));
  assert.equal(ok, true);
});

test('yerel saat İstanbul için doğru', () => {
  const r = localNow('Europe/Istanbul', new Date('2026-11-29T17:05:00Z'));
  assert.deepEqual(r, { date: '2026-11-29', minutes: 20 * 60 + 5 });
});

const rec = (extra = {}) => ({ tz: 'Europe/Istanbul', times: ['20:00', '21:00', '22:00', '23:00'], ...extra });
const at = (hhmm) => new Date(`2026-11-29T${hhmm}:00+03:00`);

test('hatırlatma sırası: kayıt girilmezse 4 kez', () => {
  let r = rec();
  const sent = [];
  for (const t of ['19:55', '20:00', '20:05', '21:00', '21:20', '22:00', '23:00', '23:30']) {
    const d = dueReminder(r, at(t));
    if (d) { sent.push(`${t}#${d.k}`); r = { ...r, sent: { date: d.date, ks: d.ks } }; }
  }
  assert.deepEqual(sent, ['20:00#1', '21:00#2', '22:00#3', '23:00#4']);
});

test('kayıt girilince kalan hatırlatmalar gitmiyor', () => {
  const r = rec({ logged: '2026-11-29', sent: { date: '2026-11-29', ks: [0] } });
  assert.equal(dueReminder(r, at('21:00')), null);
  // Ertesi gün yeniden başlar
  assert.equal(dueReminder(r, new Date('2026-11-30T20:00:00+03:00')).k, 1);
});

test('cron gecikirse kaçırılanlar atlanıp sadece sonuncusu gidiyor', () => {
  const d = dueReminder(rec({ times: ['20:00', '20:10'] }), at('20:12'));
  assert.equal(d.k, 2);
  assert.deepEqual(d.ks.sort(), [0, 1]);
});

// ---------- uç noktalar (sahte KV ile) ----------

function fakeEnv() {
  const store = new Map();
  return {
    store,
    EVRE_KV: {
      async get(k, type) { const v = store.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; },
      async put(k, v) { store.set(k, v); },
      async delete(k) { store.delete(k); },
      async list({ prefix }) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
    },
  };
}
const call = (env, path, body, method = 'POST') => worker.fetch(new Request(`https://w.example${path}`, {
  method, headers: { 'content-type': 'application/json', origin: 'https://umutcan11.github.io' }, body: body ? JSON.stringify(body) : undefined,
}), env);

test('abonelik, kayıt bildirimi ve yetki', async () => {
  const env = fakeEnv();
  const ua = userAgentKeys();
  const sub = { endpoint: 'https://web.push.apple.com/QAbc', keys: { p256dh: ua.p256dh, auth: ua.auth } };
  const v = await call(env, '/api/vapid', null, 'GET');
  assert.equal(v.headers.get('access-control-allow-origin'), 'https://umutcan11.github.io');
  assert.equal(fromB64u((await v.json()).publicKey).length, 65);

  const base = { id: 'abcdefgh12345678', token: 'tok-tok-tok-tok-tok-123' };
  assert.equal((await call(env, '/api/subscribe', { ...base, subscription: sub, tz: 'Europe/Istanbul', times: ['20:00'] })).status, 200);
  const stored = JSON.parse(env.store.get('sub:abcdefgh12345678'));
  assert.notEqual(stored.tokenHash, base.token); // jeton düz saklanmıyor

  // Başka bir adres kabul edilmiyor
  assert.equal((await call(env, '/api/subscribe', { ...base, id: 'zzzzzzzz12345678', subscription: { ...sub, endpoint: 'https://evil.example/x' }, tz: 'Europe/Istanbul', times: ['20:00'] })).status, 400);
  // Yanlış jeton
  assert.equal((await call(env, '/api/logged', { ...base, token: 'yanlis-yanlis-yanlis', date: '2026-11-29' })).status, 403);
  assert.equal((await call(env, '/api/logged', { ...base, date: '2026-11-29' })).status, 200);
  assert.equal(env.store.get('lg:abcdefgh12345678'), '2026-11-29');
  assert.equal(JSON.parse(env.store.get('sub:abcdefgh12345678')).logged, undefined); // ayrı anahtarda
  assert.equal((await call(env, '/api/unsubscribe', base)).status, 200);
  assert.equal(env.store.has('sub:abcdefgh12345678'), false);
  assert.equal(env.store.has('lg:abcdefgh12345678'), false);
});

test('cron vadesi gelen aboneye şifreli push gönderiyor', async () => {
  const env = fakeEnv();
  env.store.set('announced', VERSION); // sürüm duyurusu bu testin konusu değil
  const ua = userAgentKeys();
  env.store.set('sub:abcdefgh12345678', JSON.stringify({ tokenHash: 'x', subscription: { endpoint: 'https://web.push.apple.com/QAbc', keys: { p256dh: ua.p256dh, auth: ua.auth } }, tz: 'Europe/Istanbul', times: ['20:00', '21:00'] }));
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 201 }); };
  try {
    const waits = [];
    await worker.scheduled({ scheduledTime: at('21:02').getTime() }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers['Content-Encoding'], 'aes128gcm');
  const plain = ece.decrypt(Buffer.from(calls[0].init.body), { version: 'aes128gcm', privateKey: ua.ecdh, authSecret: ua.authBuf });
  assert.deepEqual(JSON.parse(plain.toString()), { kind: 'reminder', k: 2, n: 2 });
  assert.deepEqual(JSON.parse(env.store.get('snt:abcdefgh12345678')).ks.sort(), [0, 1]);
});

test('yeni sürüm bir kez duyuruluyor', async () => {
  const env = fakeEnv();
  const ua = userAgentKeys();
  env.store.set('sub:abcdefgh12345678', JSON.stringify({ tokenHash: 'x', subscription: { endpoint: 'https://web.push.apple.com/QAbc', keys: { p256dh: ua.p256dh, auth: ua.auth } }, tz: 'Europe/Istanbul', times: ['20:00'] }));
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(init); return new Response(null, { status: 201 }); };
  try {
    assert.equal(await announceUpdate(env), 1);
    assert.equal(await announceUpdate(env), 0);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.length, 1);
  const plain = JSON.parse(ece.decrypt(Buffer.from(calls[0].body), { version: 'aes128gcm', privateKey: ua.ecdh, authSecret: ua.authBuf }).toString());
  assert.equal(plain.kind, 'update');
  assert.equal(plain.v, VERSION);
  assert.equal(env.store.get('announced'), VERSION);
});

test('yedek: koy, al, sil', async () => {
  const env = fakeEnv();
  const k = 'a'.repeat(64);
  assert.equal((await call(env, '/api/backup/get', { k })).status, 404);
  assert.equal((await call(env, '/api/backup/put', { k, iv: 'AAAAAAAAAAAAAAAA', ct: 'c2lmcmVsaQ==' })).status, 200);
  const g = await (await call(env, '/api/backup/get', { k })).json();
  assert.equal(g.ct, 'c2lmcmVsaQ==');
  assert.equal((await call(env, '/api/backup/put', { k: 'xyz', iv: 'a', ct: 'b' })).status, 400);
  assert.equal((await call(env, '/api/backup/put', { k, iv: 'a', ct: 'x'.repeat(400001) })).status, 400);
  assert.equal((await call(env, '/api/backup/delete', { k })).status, 200);
  assert.equal((await call(env, '/api/backup/get', { k })).status, 404);
});

test('Biz: kanal aç, özet koy, iki taraf not yazsın, kapat', async () => {
  const env = fakeEnv();
  const id = 'kanal-kimligi-1234';
  const o = { id, token: 'sahip-jetonu-1234567890' };
  const p = { id, token: 'partner-jetonu-123456789' };
  assert.equal((await call(env, '/api/share/open', { id, ownerToken: o.token, partnerToken: p.token })).status, 200);
  assert.equal((await call(env, '/api/share/open', { id, ownerToken: 'baskasi-baskasi-123', partnerToken: 'x'.repeat(20) })).status, 409);
  assert.equal((await call(env, '/api/share/put', { ...p, box: { n: 'a', ct: 'b' } })).status, 400); // partner yazamaz
  assert.equal((await call(env, '/api/share/put', { ...o, box: { n: 'nonce', ct: 'sifreli' } })).status, 200);
  const g = await (await call(env, '/api/share/get', p)).json();
  assert.equal(g.role, 'p');
  assert.equal(g.summary.ct, 'sifreli');
  assert.ok(g.joinedAt);
  assert.equal((await call(env, '/api/share/get', { id, token: 'yanlis-yanlis-yanlis' })).status, 403);

  // Sahibin bildirim aboneliğini bağla, partner not yazınca push gitsin
  const ua = userAgentKeys();
  await call(env, '/api/subscribe', { id: 'sahipcihaz123456', token: 'cihaz-jetonu-1234567', subscription: { endpoint: 'https://web.push.apple.com/X', keys: { p256dh: ua.p256dh, auth: ua.auth } }, tz: 'Europe/Istanbul', times: [] });
  assert.equal((await call(env, '/api/share/link', { ...o, subId: 'sahipcihaz123456', subToken: 'cihaz-jetonu-1234567' })).status, 200);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(init); return new Response(null, { status: 201 }); };
  try {
    assert.equal((await call(env, '/api/share/note', { ...p, box: { n: 'n1', ct: 'not1' } })).status, 200);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.length, 1);
  const pushed = JSON.parse(ece.decrypt(Buffer.from(calls[0].body), { version: 'aes128gcm', privateKey: ua.ecdh, authSecret: ua.authBuf }).toString());
  assert.deepEqual(pushed, { kind: 'note' });
  const g2 = await (await call(env, '/api/share/get', o)).json();
  assert.equal(g2.notes.length, 1);
  assert.equal(g2.notes[0].from, 'p');

  assert.equal((await call(env, '/api/share/close', p)).status, 403);
  assert.equal((await call(env, '/api/share/close', o)).status, 200);
  assert.equal((await call(env, '/api/share/get', p)).status, 404);
});

// ---------- zamanlanmış şifreli uyarılar ----------
import { cleanAlerts, dueAlerts } from '../src/index.js';

test('uyarı listesi doğrulanıyor', () => {
  const now = 1_800_000_000_000;
  const box = { n: 'AAAAAAAAAAAAAAAA', ct: 'abc' };
  assert.deepEqual(cleanAlerts([{ at: now + 5, box }, { at: now + 1, box }], now).map((a) => a.at), [now + 1, now + 5]);
  assert.equal(cleanAlerts([{ at: now + 200 * 86400000, box }], now), null); // çok ileri
  assert.equal(cleanAlerts([{ at: now, box: { n: 'x'.repeat(30), ct: 'a' } }], now), null);
  assert.equal(cleanAlerts(new Array(13).fill({ at: now, box }), now), null);
  assert.deepEqual(cleanAlerts([{ at: now - 7 * 3600000, box }], now), []); // geçmişte kalmış, atılır
  const list = [{ at: now - 8 * 3600000, box }, { at: now - 60000, box }, { at: now + 60000, box }];
  assert.equal(dueAlerts(list, 0, now).length, 1); // çok eski olan atlanır, gelecekteki bekler
  assert.equal(dueAlerts(list, now - 60000, now).length, 0); // zaten gönderilmiş
});

function subRec(ua, extra = {}) {
  return { tokenHash: 'x', subscription: { endpoint: 'https://web.push.apple.com/QAbc', keys: { p256dh: ua.p256dh, auth: ua.auth } }, tz: 'Europe/Istanbul', times: [], ...extra };
}

test('kendi uyarın vaktinde gidiyor, sonra listeden çıkıyor', async () => {
  const env = fakeEnv();
  env.store.set('announced', VERSION);
  const ua = userAgentKeys();
  const base = { id: 'abcdefgh12345678', token: 'tok-tok-tok-tok-tok-123' };
  env.store.set('sub:abcdefgh12345678', JSON.stringify({ ...subRec(ua), tokenHash: crypto.createHash('sha256').update(base.token).digest('hex') }));
  const box = { n: 'AAAAAAAAAAAAAAAA', ct: 'kutu' };
  const box2 = { n: 'BBBBBBBBBBBBBBBB', ct: 'kutu2' };
  // Bu test gerçek saate bağlı olmasın: uyarılar şu andan ileriye konur, cron o ana göre çalıştırılır
  const nowReal = Date.now();
  assert.equal((await call(env, '/api/alerts', { ...base, alerts: [{ at: nowReal + 3600000, box }, { at: nowReal + 2 * 86400000, box: box2 }] })).status, 200);
  assert.equal((await call(env, '/api/alerts', { ...base, token: 'yanlis-yanlis-yanlis', alerts: [] })).status, 403);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(init); return new Response(null, { status: 201 }); };
  try {
    const waits = [];
    await worker.scheduled({ scheduledTime: nowReal + 3600000 + 60000 }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.length, 1);
  const plain = JSON.parse(ece.decrypt(Buffer.from(calls[0].body), { version: 'aes128gcm', privateKey: ua.ecdh, authSecret: ua.authBuf }).toString());
  assert.deepEqual(plain, { kind: 'alert', c: 'o', box });
  // Liste telefonun malı, dokunulmuyor. Gönderildiği "son gönderilen an" ile işaretli.
  assert.equal(JSON.parse(env.store.get('al:abcdefgh12345678')).length, 2);
  assert.equal(Number(env.store.get('als:abcdefgh12345678')), nowReal + 3600000);
  // Telefon aynı listeyi yeniden gönderse de ikinci kez gitmez
  await call(env, '/api/alerts', { ...base, alerts: [{ at: nowReal + 3600000, box }, { at: nowReal + 2 * 86400000, box: box2 }] });
  const calls2 = [];
  globalThis.fetch = async (url, init) => { calls2.push(init); return new Response(null, { status: 201 }); };
  try {
    const waits = [];
    await worker.scheduled({ scheduledTime: nowReal + 3600000 + 6 * 60000 }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls2.length, 0);
});

test('partner kanalı uyarısı partnerin aboneliğine gidiyor, partner liste yazamıyor', async () => {
  const env = fakeEnv();
  env.store.set('announced', VERSION);
  const ua = userAgentKeys();
  const id = 'kanal-kimligi-1234';
  const o = { id, token: 'sahip-jetonu-1234567890' };
  const p = { id, token: 'partner-jetonu-123456789' };
  await call(env, '/api/share/open', { id, ownerToken: o.token, partnerToken: p.token });
  env.store.set('sub:partnerabonelik12', JSON.stringify(subRec(ua)));
  env.store.set(`sh:${id}:p`, 'partnerabonelik12');
  const box = { n: 'AAAAAAAAAAAAAAAA', ct: 'partner-kutusu' };
  const nowReal = Date.now();
  assert.equal((await call(env, '/api/share/alerts', { ...p, alerts: [{ at: nowReal, box }] })).status, 403);
  assert.equal((await call(env, '/api/share/alerts', { ...o, alerts: [{ at: nowReal + 120000, box }] })).status, 200);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(init); return new Response(null, { status: 201 }); };
  try {
    const waits = [];
    await worker.scheduled({ scheduledTime: nowReal + 60000 }, env, { waitUntil: (x) => waits.push(x) });
    await Promise.all(waits);
    assert.equal(calls.length, 0); // henüz vakti gelmedi
    await worker.scheduled({ scheduledTime: nowReal + 5 * 60000 }, env, { waitUntil: (x) => waits.push(x) });
    await Promise.all(waits);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.length, 1);
  const plain = JSON.parse(ece.decrypt(Buffer.from(calls[0].body), { version: 'aes128gcm', privateKey: ua.ecdh, authSecret: ua.authBuf }).toString());
  assert.deepEqual(plain, { kind: 'alert', c: 'p', box });
  assert.equal(Number(env.store.get(`sh:${id}:as`)), nowReal + 120000);
});

test('eşzamanlı yazımlar birbirini silmiyor: özet ve uyarılar ayrı anahtarda', async () => {
  const env = fakeEnv();
  const id = 'kanal-kimligi-5678';
  const o = { id, token: 'sahip-jetonu-1234567890' };
  await call(env, '/api/share/open', { id, ownerToken: o.token, partnerToken: 'partner-jetonu-123456789' });
  // Gerçek KV'deki gibi: okuma ile yazma arasına başka bir istek girsin
  const realGet = env.EVRE_KV.get.bind(env.EVRE_KV);
  let gate;
  const opened = new Promise((r) => { gate = r; });
  env.EVRE_KV.get = async (k, t) => { const v = await realGet(k, t); if (k === `sh:${id}`) await opened; return v; };
  const box = { n: 'AAAAAAAAAAAAAAAA', ct: 'yeni-ozet' };
  const p1 = call(env, '/api/share/put', { ...o, box });
  const p2 = call(env, '/api/share/alerts', { ...o, alerts: [{ at: Date.now() + 60000, box }] });
  await new Promise((r) => setTimeout(r, 10));
  gate();
  assert.equal((await p1).status, 200);
  assert.equal((await p2).status, 200);
  env.EVRE_KV.get = realGet;
  assert.equal(JSON.parse(env.store.get(`sh:${id}:s`)).ct, 'yeni-ozet');
  assert.equal(JSON.parse(env.store.get(`sh:${id}:a`)).length, 1);
});

test('eski tek kayıtlı kanal ve abonelik yeni düzene taşınıyor', async () => {
  const env = fakeEnv();
  const id = 'eski-kanal-123456789';
  const ownerToken = 'sahip-jetonu-1234567890';
  env.store.set(`sh:${id}`, JSON.stringify({ ownerHash: crypto.createHash('sha256').update(ownerToken).digest('hex'), partnerHash: 'x', summary: { n: 'a', ct: 'eski', at: 1 }, notes: [{ from: 'p', n: 'b', ct: 'not', at: 2 }], subs: { p: 'partnerabonelik12' }, joinedAt: 5, created: 1 }));
  const r = await (await call(env, '/api/share/get', { id, token: ownerToken })).json();
  assert.equal(r.summary.ct, 'eski');
  assert.equal(r.notes.length, 1);
  assert.equal(r.joinedAt, 5);
  assert.equal(env.store.get(`sh:${id}:p`), 'partnerabonelik12');
  assert.equal(JSON.parse(env.store.get(`sh:${id}`)).summary, undefined);
  const base = { id: 'eskiabonelik1234', token: 'tok-tok-tok-tok-tok-123' };
  env.store.set(`sub:${base.id}`, JSON.stringify({ tokenHash: crypto.createHash('sha256').update(base.token).digest('hex'), tz: 'Europe/Istanbul', times: [], logged: '2026-12-01', sent: { date: '2026-12-01', ks: [0] } }));
  assert.equal((await call(env, '/api/alerts', { ...base, alerts: [] })).status, 200);
  assert.equal(env.store.get(`lg:${base.id}`), '2026-12-01');
  assert.equal(JSON.parse(env.store.get(`sub:${base.id}`)).sent, undefined);
});

// ---------- bildirime dayalı push ve teşhis kaydı ----------
import { pushBody, DECLARATIVE_SWV } from '../src/index.js';

test('yeni service worker bildirime dayalı biçim alıyor, eski olan eski biçimi', () => {
  const p = { kind: 'update', v: '0.9.0', text: 'Daha güvenilir bildirimler' };
  assert.deepEqual(pushBody({ swv: 0 }, p), p);
  const d = pushBody({ swv: DECLARATIVE_SWV }, p);
  assert.equal(d.web_push, 8030);
  assert.equal(d.mutable, true);
  assert.equal(d.notification.title, 'Evre güncellendi');
  assert.equal(d.notification.body, 'Daha güvenilir bildirimler');
  assert.match(d.notification.navigate, /^https:\/\/umutcan11\.github\.io\/evre\//);
  assert.deepEqual(d.notification.data, p);
  // Şifreli uyarıda yedek metin içerik vermiyor
  const a = pushBody({ swv: 900 }, { kind: 'alert', c: 'o', box: { n: 'x', ct: 'y' } });
  assert.equal(a.notification.body, 'Evre’de yeni bir bilgi var.');
  assert.equal(pushBody({ swv: 900 }, { kind: 'reminder', k: 4, n: 4 }).notification.body, 'Son hatırlatma: bugünkü kayıt eksik.');
  assert.equal(pushBody({ swv: 900 }, { kind: 'note' }).notification.navigate.endsWith('#/biz'), true);
});

test('gönderimler teşhis kaydına düşüyor ve uygulama okuyabiliyor', async () => {
  const env = fakeEnv();
  const ua = userAgentKeys();
  const base = { id: 'teshisabonelik12', token: 'tok-tok-tok-tok-tok-123' };
  const sub = { endpoint: 'https://web.push.apple.com/QAbc', keys: { p256dh: ua.p256dh, auth: ua.auth } };
  await call(env, '/api/subscribe', { ...base, subscription: sub, tz: 'Europe/Istanbul', times: ['20:00'], swv: 900 });
  assert.equal(JSON.parse(env.store.get(`sub:${base.id}`)).swv, 900);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(init); return new Response(null, { status: 201 }); };
  try { assert.equal((await call(env, '/api/test', base)).status, 200); } finally { globalThis.fetch = realFetch; }
  assert.equal(calls[0].headers.Urgency, 'high');
  const plain = JSON.parse(ece.decrypt(Buffer.from(calls[0].body), { version: 'aes128gcm', privateKey: ua.ecdh, authSecret: ua.authBuf }).toString());
  assert.equal(plain.web_push, 8030);
  assert.equal(plain.notification.body, 'Bildirimler çalışıyor.');
  const log = await (await call(env, '/api/log', base)).json();
  assert.equal(log.log.length, 1);
  assert.deepEqual([log.log[0].k, log.log[0].s, log.log[0].d], ['test', 201, 1]);
  assert.equal(log.swv, 900);
});

test('hazır durum metniyle bildiriliyor, kapatınca partnere haber gidiyor', async () => {
  const env = fakeEnv();
  const ua = userAgentKeys();
  const id = 'kanal-kimligi-durum12';
  const o = { id, token: 'sahip-jetonu-1234567890' };
  await call(env, '/api/share/open', { id, ownerToken: o.token, partnerToken: 'partner-jetonu-123456789' });
  env.store.set('sub:partnerabonelik12', JSON.stringify({ tokenHash: 'x', subscription: { endpoint: 'https://web.push.apple.com/QAbc', keys: { p256dh: ua.p256dh, auth: ua.auth } }, tz: 'Europe/Istanbul', times: [], swv: 1000 }));
  env.store.set(`sh:${id}:p`, 'partnerabonelik12');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(init); return new Response(null, { status: 201 }); };
  try {
    const box = { n: 'AAAAAAAAAAAAAAAA', ct: 'not' };
    const push = { n: 'BBBBBBBBBBBBBBBB', ct: 'durum' };
    assert.equal((await call(env, '/api/share/note', { ...o, box, push })).status, 200);
    assert.equal((await call(env, '/api/share/close', o)).status, 200);
  } finally { globalThis.fetch = realFetch; }
  const dec = (c) => JSON.parse(ece.decrypt(Buffer.from(c.body), { version: 'aes128gcm', privateKey: ua.ecdh, authSecret: ua.authBuf }).toString());
  const a = dec(calls[0]);
  assert.deepEqual(a.notification.data, { kind: 'note', c: 'ch', box: { n: 'BBBBBBBBBBBBBBBB', ct: 'durum' } });
  const b = dec(calls[1]);
  assert.equal(b.notification.body, 'Partnerin paylaşımı kapattı.');
  assert.equal(env.store.has(`sh:${id}`), false);
});
