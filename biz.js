// Biz: partner paylaşımı ve destek notları
//
// Kanal = { id, key, ownerToken, partnerToken }
//   key (32 bayt) sadece iki telefonda durur. Davet bağlantısında # işaretinden sonra gider,
//   tarayıcılar bu kısmı sunucuya hiç göndermez.
//   Sunucu: şifreli özet, şifreli notlar ve jetonların özetlerini (hash) tutar.

import { API_BASE } from './config.js';
import { sealJson, openJson, b64u, fromB64u } from './seal.js';

const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));

export function newChannel() {
  return { id: b64u(rnd(16)), key: b64u(rnd(32)), ownerToken: b64u(rnd(18)), partnerToken: b64u(rnd(18)) };
}

export const inviteCode = (ch) => `${ch.id}.${ch.key}.${ch.partnerToken}`;
export const inviteLink = (ch) => `${location.origin}${location.pathname}#/biz?e=${inviteCode(ch)}`;

// Bağlantının tamamı ya da sadece kod yapıştırılabilir
export function parseInvite(text) {
  const m = String(text || '').match(/([A-Za-z0-9_-]{16,32})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{16,64})/);
  return m ? { id: m[1], key: m[2], token: m[3] } : null;
}

async function post(path, body) {
  const res = await fetch(API_BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(res.status === 403 ? 'Bağlantı geçersiz ya da paylaşım kapatılmış.' : `Sunucu yanıt vermedi (${res.status}).`);
  return res.json();
}

export const openChannel = (ch) => post('/api/share/open', { id: ch.id, ownerToken: ch.ownerToken, partnerToken: ch.partnerToken });

export function publish(ch, summary) {
  const box = sealJson(fromB64u(ch.key), summary, rnd(12));
  return post('/api/share/put', { id: ch.id, token: ch.ownerToken, box });
}

// Kanalı oku ve çöz. Paylaşım kapatıldıysa null döner.
export async function fetchChannel(id, keyB64, token) {
  const r = await post('/api/share/get', { id, token });
  if (!r) return null;
  const key = fromB64u(keyB64);
  let summary = null;
  if (r.summary) {
    try { summary = { ...openJson(key, r.summary), publishedAt: r.summary.at }; } catch { summary = null; }
  }
  const notes = (r.notes || []).map((n) => {
    try { const o = openJson(key, n); return { from: n.from, at: n.at, text: String(o.text || ''), name: String(o.name || '') }; } catch { return null; }
  }).filter(Boolean);
  return { role: r.role, summary, notes, joinedAt: r.joinedAt };
}

// push: isteğe bağlı, alerts.js sealAlert ile kanal anahtarından şifrelenmiş bildirim metni (hazır durum cümleleri için)
export function sendNote(id, keyB64, token, text, name, push) {
  const box = sealJson(fromB64u(keyB64), { text, name }, rnd(12));
  return post('/api/share/note', { id, token, box, ...(push ? { push } : {}) });
}

export const linkSub = (id, token, subId, subToken) => post('/api/share/link', { id, token, subId, subToken });
export const closeChannel = (ch) => post('/api/share/close', { id: ch.id, token: ch.ownerToken });
export const leaveChannel = (id, token) => post('/api/share/leave', { id, token });
export const setShareAlerts = (ch, alerts) => post('/api/share/alerts', { id: ch.id, token: ch.ownerToken, alerts });
