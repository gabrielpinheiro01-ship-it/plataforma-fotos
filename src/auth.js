import crypto from 'node:crypto';

export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
export const newToken = () => `ilce_${crypto.randomBytes(24).toString('base64url')}`;
export const randomSlug = (n = 9) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, 'x').slice(0, n).toLowerCase();

function sign(secret, value) { return crypto.createHmac('sha256', secret).update(value).digest('base64url'); }
export function makeCookie(secret, payload, ttlSec) {
  const v = `${payload}.${Math.floor(Date.now() / 1000) + ttlSec}`;
  return `${v}.${sign(secret, v)}`;
}
export function readCookie(secret, raw, payload) {
  if (!raw) return false;
  const i = raw.lastIndexOf('.'); if (i < 0) return false;
  const v = raw.slice(0, i), sig = raw.slice(i + 1);
  const exp = sign(secret, v);
  if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return false;
  const j = v.lastIndexOf('.');
  if (v.slice(0, j) !== payload) return false;
  return Number(v.slice(j + 1)) > Date.now() / 1000;
}
export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
// Senha de galeria: scrypt com sal.
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(pw), salt, 32).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  if (!stored) return false;
  const [salt, h] = stored.split(':');
  const got = crypto.scryptSync(String(pw), salt, 32);
  return crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}

// Origem aceita no CORS da API da câmera: http:// em IP privado (Wi-Fi de casa, Acesso Pessoal do iPhone) ou localhost.
export function isPrivateHttpOrigin(origin) {
  let u; try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== 'http:') return false;
  const h = u.hostname;
  if (h === 'localhost' || h.endsWith('.local')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [+m[1], +m[2]];
  if ([+m[1], +m[2], +m[3], +m[4]].some((x) => x > 255)) return false;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}
