// Zamanlanmış uyarılar: "regl 2 gün içinde", "regl başladı", "beklenen aralık geçti".
//
// Metin bu telefonda AES-GCM ile şifrelenir. Sunucu sadece "şu saatte şu aboneliğe bu kapalı kutuyu gönder" bilgisini tutar.
// Kutuyu sadece alıcı telefonun service worker'ı açar:
//   kendi uyarıların: bildirim ayarındaki cihaza özel anahtar (notify.alertKey)
//   partnerin uyarıları: paylaşım kanalının anahtarı (davet bağlantısındaki)
// Aynı anahtar iki farklı şifrede kullanılmasın diye AES anahtarı SHA-256("evre-uyari:" + anahtar) ile türetilir.
// sw.js'deki openAlert bunun tersini yapar.

import { DAY_MS } from './core.js';

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s) => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(p + '='.repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0));
};

export const newAlertKey = () => b64u(crypto.getRandomValues(new Uint8Array(32)));

export async function alertAesKey(keyB64, usage) {
  const label = new TextEncoder().encode('evre-uyari:');
  const raw = fromB64u(keyB64);
  const buf = new Uint8Array(label.length + raw.length);
  buf.set(label); buf.set(raw, label.length);
  const k = await crypto.subtle.digest('SHA-256', buf);
  return crypto.subtle.importKey('raw', k, 'AES-GCM', false, [usage]);
}

export async function sealAlert(keyB64, msg) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await alertAesKey(keyB64, 'encrypt');
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(msg)));
  return { n: b64u(iv), ct: b64u(ct) };
}

export const ALERT_HOUR = 10;

// n gün numarasının yerel saatle hh:mm anı (ms)
export function localAt(n, hh, mm = 0) {
  const d = new Date(n * DAY_MS);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm).getTime();
}

const dm = (n) => new Intl.DateTimeFormat('tr-TR', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(new Date(n * DAY_MS));

// Hangi uyarılar hangi anda gitsin. Saf fonksiyon: test edilebilir.
// opts: { own, partner, picks, name, now, extras }
//   extras: doğurgan pencere başlangıcı da partnere bildirilsin (0.10.0 ile eklendi, sahibi onayladıysa)
export function planAlerts(r, opts) {
  const out = { own: [], partner: [] };
  if (!r || r.state !== 'tamam') return out;
  const now = opts.now ?? Date.now();
  const c = r.current;
  const soonAt = localAt(c.next - 2, ALERT_HOUR);
  const lateAt = localAt(c.nextTo + 1, ALERT_HOUR);
  const future = (at) => at > now;
  if (opts.own) {
    if (future(soonAt)) out.own.push({ at: soonAt, msg: { title: 'Evre', body: `Reglin 2 gün içinde başlayabilir. En olası gün ${dm(c.next)}.` } });
    if (future(lateAt)) out.own.push({ at: lateAt, msg: { title: 'Evre', body: 'Regl beklenen aralığı geçti. Başladıysa kaydetmeyi unutma.' } });
  }
  if (opts.partner && opts.picks && opts.picks.tahmin) {
    const who = opts.name ? `${opts.name} için regl` : 'Partnerinin regli';
    if (future(soonAt)) out.partner.push({ at: soonAt, msg: { title: 'Evre', body: `${who} 2 gün içinde bekleniyor. En olası gün ${dm(c.next)}.`, url: './' } });
    if (future(lateAt)) out.partner.push({ at: lateAt, msg: { title: 'Evre', body: `${who} beklenen aralığı geçti.`, url: './' } });
  }
  if (opts.partner && opts.extras && opts.picks && opts.picks.dogurgan && c.fertileFrom > (r.today ?? -Infinity)) {
    const at = localAt(c.fertileFrom, ALERT_HOUR);
    // 0.12.0: pencere ihtimali %5'i geçen ilk günde açılır. En yüksek ihtimalli günler de yazılır.
    const high = c.fertileHighFrom !== null && c.fertileHighFrom !== undefined ? ` En yüksek ihtimal ${dm(c.fertileHighFrom)} ile ${dm(c.fertileHighTo)} arası.` : '';
    const body = (opts.name ? `${opts.name} için doğurgan olabilecek günler bugün başlıyor.` : 'Partnerinin doğurgan olabileceği günler bugün başlıyor.') + high;
    if (future(at)) out.partner.push({ at, msg: { title: 'Evre', body, url: './' } });
  }
  return out;
}

export function peakMsg(name, n, probable, half) {
  const h = half || (probable ? 3 : 2);
  const how = probable ? `kremsi akıntıya göre, ±${h} gün` : `akıntı doruğuna göre, ±${h} gün`;
  return { title: 'Evre', body: `${name ? `${name} için yumurtlama` : 'Partnerinin yumurtlaması'} büyük ihtimalle ${dm(n)} günü oldu (${how}).`, url: './' };
}

export function symMsg(name, label) {
  return { title: 'Evre', body: name ? `${name}: bugün şiddetli ${label.toLocaleLowerCase('tr-TR')}.` : `Partnerin bugün şiddetli ${label.toLocaleLowerCase('tr-TR')} işaretledi.`, url: './' };
}

export function startedMsg(name) {
  return { title: 'Evre', body: name ? `${name} için regl başladı.` : 'Partnerinin regli başladı.', url: './' };
}
