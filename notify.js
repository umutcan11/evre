// Bildirim aboneliği. Sunucuya giden tek bilgiler:
//   - push aboneliği (Apple'ın verdiği adres ve şifreleme anahtarı)
//   - saat dilimi ve hatırlatma saatleri
//   - "bu gün kayıt girildi" (sadece tarih, içerik yok)
//   - şifreli uyarılar: gönderilme anı ve sadece bu telefonun açabileceği kapalı kutu (alerts.js)
// Döngü tarihleri ve kayıtların içeriği açık hâliyle hiçbir zaman gönderilmez.

import { API_BASE } from './config.js';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
export const serverReady = () => !!API_BASE;

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s) => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(p + '='.repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const randomId = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64u(a); };

export const DEFAULT_NOTIFY = Object.freeze({ enabled: false, start: '20:00', interval: 60, count: 4, detail: false });

// '20:00', 60 dk, 4 adet -> ['20:00','21:00','22:00','23:00']. Gece yarısını geçen saatler atlanır.
export function reminderTimes(start, interval, count) {
  const [h, m] = String(start || '20:00').split(':').map(Number);
  const out = [];
  for (let k = 0; k < count; k++) {
    const t = h * 60 + m + k * interval;
    if (t >= 24 * 60) break;
    out.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
  }
  return out;
}

async function api(path, body) {
  const res = await fetch(API_BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Sunucu yanıt vermedi (${res.status}).`);
  return res.json().catch(() => ({}));
}

// Telefondaki service worker'ın sürümü: 'evre-v0.9.0' -> 900. Bilinmiyorsa 0.
// Sunucu yeni bildirim biçimini sadece bunu anlayan sürüme gönderir.
export async function swVersion() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sw = reg.active;
    if (!sw) return 0;
    const v = await new Promise((res) => {
      const ch = new MessageChannel();
      const t = setTimeout(() => res(''), 1500);
      ch.port1.onmessage = (e) => { clearTimeout(t); res(String(e.data)); };
      sw.postMessage({ q: 'ver' }, [ch.port2]);
    });
    const m = v.match(/v(\d+)\.(\d+)\.(\d+)/);
    return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : 0;
  } catch { return 0; }
}

async function register(cfg) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { publicKey } = await api('/api/vapid');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(publicKey) });
  }
  const id = cfg.id || randomId(16);
  const token = cfg.token || randomId(24);
  const swv = await swVersion();
  await api('/api/subscribe', {
    id,
    token,
    subscription: sub.toJSON(),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    times: reminderTimes(cfg.start, cfg.interval, cfg.count),
    swv,
  });
  return { ...cfg, id, token, enabled: true, swv, regAt: Date.now(), err: '' };
}

// İzin isteği bir dokunuşun hemen ardından gelmeli (iOS kuralı). Bu yüzden izni çağıran taraf ister.
export async function enablePush(cfg) {
  if (Notification.permission !== 'granted') throw new Error('Bildirim izni verilmedi.');
  return register(cfg);
}

export const updatePush = (cfg) => (cfg.enabled ? register(cfg) : Promise.resolve(cfg));

export async function disablePush(cfg) {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch { /* abonelik zaten yoksa sorun değil */ }
  if (cfg.id) await api('/api/unsubscribe', { id: cfg.id, token: cfg.token }).catch(() => {});
  return { ...cfg, enabled: false };
}

export async function markLogged(cfg, date) {
  if (!cfg || !cfg.enabled || !serverReady()) return;
  await api('/api/logged', { id: cfg.id, token: cfg.token, date });
}

export const testPush = (cfg) => api('/api/test', { id: cfg.id, token: cfg.token });

export const setAlerts = (cfg, alerts) => api('/api/alerts', { id: cfg.id, token: cfg.token, alerts });
export const pushLog = (cfg) => api('/api/log', { id: cfg.id, token: cfg.token });
