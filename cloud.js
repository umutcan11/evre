// Şifreli bulut yedeği
//
// 16 haneli kod sadece telefonda üretilir ve sunucuya hiç gitmez.
//   Arama anahtarı:   k   = SHA-256("evre-yedek-k:" + kod)          sunucu yedeği bununla bulur
//   Şifre anahtarı:   key = PBKDF2(kod, "evre-yedek-v1", 210000, SHA-256) -> AES-GCM 256
// Sunucu sadece k, rastgele iv ve şifreli metni görür. Kod olmadan yedek açılamaz.
// 16 hane x 32 harflik alfabe = 80 bit. PBKDF2 ile tahmin denemesi pratikte imkânsız.

import { API_BASE } from './config.js';

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // I, O, 0 ve 1 yok: karışmasın
const enc = new TextEncoder();
const dec = new TextDecoder();

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const toB64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => ALPHA[x & 31]).join('');
}
export const normCode = (c) => String(c || '').toUpperCase().split('').filter((ch) => ALPHA.includes(ch)).join('');
export const fmtCode = (c) => (c.match(/.{1,4}/g) || []).join('-');

async function keys(code) {
  const k = hex(await crypto.subtle.digest('SHA-256', enc.encode(`evre-yedek-k:${code}`)));
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('evre-yedek-v1'), iterations: 210000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  return { k, key };
}

export async function hashText(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function post(path, body) {
  const res = await fetch(API_BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Sunucu yanıt vermedi (${res.status}).`);
  return res.json();
}

export async function upload(code, text) {
  const { k, key } = await keys(code);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text)));
  const r = await post('/api/backup/put', { k, iv: toB64(iv), ct: toB64(ct) });
  return r && r.at;
}

export async function download(code) {
  const { k, key } = await keys(code);
  const r = await post('/api/backup/get', { k });
  if (!r) throw new Error('Bu koda ait bir yedek bulunamadı. Kodu kontrol eder misin?');
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(r.iv) }, key, fromB64(r.ct));
    return { text: dec.decode(plain), at: r.at };
  } catch {
    throw new Error('Yedek çözülemedi. Kod yanlış olabilir.');
  }
}

export async function remove(code) {
  const { k } = await keys(code);
  await post('/api/backup/delete', { k });
}
