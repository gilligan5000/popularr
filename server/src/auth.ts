import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DB } from './db.js';
import type { AppConfig } from './config.js';
import { getApiKey } from './settings.js';
import { log } from './log.js';

/**
 * Access protection:
 *  - Forms login (single admin account, scrypt-hashed password) with an HttpOnly, SameSite=Strict session cookie.
 *  - Popularr API key via "X-Api-Key" header for scripts.
 *  - Mutating requests authenticated by cookie must carry "X-Requested-With: popularr" (CSRF defence in depth).
 *  - Login attempts are rate limited per IP.
 *  - POPULARR_AUTH_DISABLED=true turns this off (only behind an authenticating reverse proxy).
 */
export const SESSION_COOKIE = 'popularr_session';
const SESSION_DAYS = 30;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function userCount(db: DB): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

export function validateCredentials(username: unknown, password: unknown): { username: string; password: string } {
  const u = String(username ?? '').trim();
  const p = String(password ?? '');
  if (!/^[\w.@-]{3,64}$/.test(u)) throw new Error('Username must be 3-64 characters (letters, digits, . _ - @)');
  if (p.length < 8) throw new Error('Password must be at least 8 characters');
  return { username: u, password: p };
}

export function createUser(db: DB, username: string, password: string): void {
  db.prepare('INSERT INTO users(username, password_hash) VALUES(?, ?)').run(username, hashPassword(password));
}

/** Seed the admin account from env (POPULARR_ADMIN_USER / POPULARR_ADMIN_PASSWORD) if none exists. */
export function seedAdminFromEnv(db: DB, env = process.env): void {
  if (userCount(db) > 0 || !env.POPULARR_ADMIN_USER || !env.POPULARR_ADMIN_PASSWORD) return;
  const c = validateCredentials(env.POPULARR_ADMIN_USER, env.POPULARR_ADMIN_PASSWORD);
  createUser(db, c.username, c.password);
  log.info(`Created admin user "${c.username}" from environment`);
}

export function createSession(db: DB, userId: number): string {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES(?,?,?)').run(sha256(token), userId, Date.now() + SESSION_DAYS * 86400_000);
  return token;
}

export function sessionUser(db: DB, token: string | undefined): { id: number; username: string } | undefined {
  if (!token) return undefined;
  return db
    .prepare('SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .get(sha256(token), Date.now()) as { id: number; username: string } | undefined;
}

export function destroySession(db: DB, token: string | undefined): void {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function sessionCookie(token: string, config: AppConfig, maxAgeSec = SESSION_DAYS * 86400): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${config.secureCookies ? '; Secure' : ''}`;
}

/** Simple fixed-window limiter for login attempts. */
const attempts = new Map<string, { count: number; reset: number }>();
export function loginRateLimited(ip: string): boolean {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < now) return false;
  return a.count >= 10;
}
export function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < now) attempts.set(ip, { count: 1, reset: now + 15 * 60_000 });
  else a.count++;
}
export function clearLoginFailures(ip: string): void {
  attempts.delete(ip);
}

export interface AuthedRequest extends Request {
  user?: { id: number; username: string; via: 'session' | 'apikey' | 'disabled' };
}

export function authMiddleware(db: DB, config: AppConfig) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (config.authDisabled) {
      req.user = { id: 0, username: 'admin', via: 'disabled' };
      return next();
    }
    const headerKey = req.header('x-api-key');
    if (headerKey) {
      if (safeEqual(headerKey, getApiKey(db))) {
        req.user = { id: 0, username: 'api', via: 'apikey' };
        return next();
      }
      return res.status(401).json({ error: 'Invalid API key' });
    }
    const user = sessionUser(db, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.header('x-requested-with') !== 'popularr') {
      return res.status(403).json({ error: 'Missing X-Requested-With header' });
    }
    req.user = { ...user, via: 'session' };
    next();
  };
}
