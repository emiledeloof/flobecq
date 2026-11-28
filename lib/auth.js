// Eenvoudige gedeelde gezinsaanmelding: één wachtwoord (APP_PASSWORD), daarna een ondertekende cookie.
// Zonder APP_PASSWORD staat de aanmelding uit (handig lokaal).
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const PASSWORD = process.env.APP_PASSWORD || '';
const COOKIE = 'tuin_sessie';
const MAX_AGE = 180 * 24 * 3600; // 180 dagen aangemeld blijven

export const authEnabled = !!PASSWORD;

// Sleutel hangt af van het wachtwoord: wachtwoord wijzigen = iedereen opnieuw aanmelden.
const key = createHash('sha256').update(`tuin-sessie:${process.env.SESSION_SECRET || ''}:${PASSWORD}`).digest();
const sign = (exp) => createHmac('sha256', key).update(String(exp)).digest('base64url');
const sha = (s) => createHash('sha256').update(String(s ?? '')).digest();

function readCookie(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

export function isLoggedIn(req) {
  if (!authEnabled) return true;
  const [exp, sig] = (readCookie(req) || '').split('.');
  if (!exp || !sig || !(Number(exp) > Date.now() / 1000)) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(exp));
  return a.length === b.length && timingSafeEqual(a, b);
}

export const checkPassword = (pw) => authEnabled && timingSafeEqual(sha(pw), sha(PASSWORD));

const secure = (req) => req.secure || req.headers['x-forwarded-proto'] === 'https';

export function setSession(req, res) {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  res.setHeader('Set-Cookie', `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${secure(req) ? '; Secure' : ''}`);
}

export function clearSession(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(req) ? '; Secure' : ''}`);
}

export function requireLogin(req, res, next) {
  if (isLoggedIn(req)) return next();
  res.status(401).json({ error: 'Niet aangemeld' });
}
