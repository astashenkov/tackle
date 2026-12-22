import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { NewApiToken, TokenAccess, User } from '../shared/types';
import { config } from './config';
import { toApiToken, toUser, type DB } from './db';
import { HttpError, newId, newToken, now } from './util';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const SESSION_COOKIE = 'tackle_session';

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT);
  return timingSafeEqual(expected, actual);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function isSecure(c: Context): boolean {
  if (config.secureCookies !== 'auto') return config.secureCookies === 'true';
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  return proto === 'https' || new URL(c.req.url).protocol === 'https:';
}

/** Creates a session for the user and sets the cookie. Only a hash of the token is stored. */
export function startSession(c: Context, db: DB, userId: string) {
  const token = newToken();
  const expires = now() + config.sessionDays * 86_400_000;
  db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(token), userId, now(), expires);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isSecure(c),
    path: '/',
    maxAge: config.sessionDays * 86_400,
  });
}

export function endSession(c: Context, db: DB) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

export function sessionUser(c: Context, db: DB): User | null {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const row = db.get(
    `SELECT u.*, s.expires_at AS s_expires FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND u.active = 1`,
    sha256(token),
  );
  if (!row) return null;
  if ((row.s_expires as number) < now()) {
    db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
    return null;
  }
  return toUser(row);
}

/* ------------------------------- API tokens ------------------------------- */

/** Makes tokens easy to recognize, for people and for secret scanners. */
const TOKEN_PREFIX = 'tackle_';
/** "Last used" is precise enough to the minute: a busy script shouldn't cost a write per request. */
const LAST_USED_STEP_MS = 60_000;

/** Creates a token that acts as the user. Only its hash is stored, so this is the one time it can be shown. */
export function createApiToken(db: DB, userId: string, input: { name: string; access: TokenAccess; expiresInDays: number | null }): NewApiToken {
  const token = TOKEN_PREFIX + newToken();
  const tokenId = newId();
  const t = now();
  db.run(
    'INSERT INTO api_tokens (id, token_hash, user_id, name, access, hint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    tokenId,
    sha256(token),
    userId,
    input.name,
    input.access,
    token.slice(-4),
    t,
    input.expiresInDays === null ? null : t + input.expiresInDays * 86_400_000,
  );
  return { ...toApiToken(db.get('SELECT * FROM api_tokens WHERE id = ?', tokenId)!), token };
}

/** Signs a user out everywhere: browsers and scripts. */
export function revokeAccess(db: DB, userId: string) {
  db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  db.run('DELETE FROM api_tokens WHERE user_id = ?', userId);
}

/** The Tackle token a request carries. Other bearer tokens (say, from a sign-in proxy) are not ours to judge. */
function bearerToken(c: Context): string | null {
  const token = /^Bearer\s+(\S+)\s*$/i.exec(c.req.header('authorization') ?? '')?.[1];
  return token?.startsWith(TOKEN_PREFIX) ? token : null;
}

const LIVE_TOKEN = 'u.active = 1 AND (k.expires_at IS NULL OR k.expires_at > ?)';

function tokenUser(db: DB, token: string): { user: User; token: RequestToken } | null {
  const row = db.get(
    `SELECT u.*, k.id AS k_id, k.access AS k_access, k.last_used_at AS k_used FROM api_tokens k JOIN users u ON u.id = k.user_id
     WHERE k.token_hash = ? AND ${LIVE_TOKEN}`,
    sha256(token),
    now(),
  );
  if (!row) return null;
  if (now() - ((row.k_used as number | null) ?? 0) >= LAST_USED_STEP_MS) db.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', now(), row.k_id);
  return { user: toUser(row), token: { id: row.k_id as string, access: row.k_access as TokenAccess } };
}

/** Whether a token that has signed in earlier still works (for connections that stay open). */
export function isTokenLive(db: DB, tokenId: string): boolean {
  return !!db.get(`SELECT 1 FROM api_tokens k JOIN users u ON u.id = k.user_id WHERE k.id = ? AND ${LIVE_TOKEN}`, tokenId, now());
}

/* ------------------------------- middleware ------------------------------- */

interface RequestToken {
  id: string;
  access: TokenAccess;
}

/** `token` is the API token the request came with, null for a signed-in browser. */
export type AppEnv = { Variables: { user: User; token: RequestToken | null; clientId: string } };

/** Rejects unauthenticated requests and exposes the current user as c.get('user'). */
export function requireUser(db: DB): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const bearer = bearerToken(c);
    if (bearer) {
      const auth = tokenUser(db, bearer);
      if (!auth) throw new HttpError(401, 'invalid_token', 'This API token is wrong, expired or revoked');
      if (auth.token.access === 'read' && c.req.method !== 'GET' && c.req.method !== 'HEAD') {
        throw new HttpError(403, 'read_only', 'This API token can only read');
      }
      c.set('user', auth.user);
      c.set('token', auth.token);
    } else {
      const user = sessionUser(c, db);
      if (!user) throw new HttpError(401, 'unauthorized', 'Please sign in');
      c.set('user', user);
      c.set('token', null);
    }
    c.set('clientId', c.req.header('x-client-id') ?? c.req.query('clientId') ?? '');
    await next();
  };
}

export function requireAdmin(c: Context<AppEnv>) {
  if (c.get('user').role !== 'admin') throw new HttpError(403, 'forbidden', 'Only workspace admins can do that');
}

/**
 * For everything that grants access: tokens, passwords, invite and reset links. An API token must
 * not reach these, or whoever got hold of it could keep their access after it is revoked.
 */
export function requireSession(c: Context<AppEnv>) {
  if (c.get('token')) throw new HttpError(403, 'session_required', 'API tokens can’t do that, sign in to Tackle instead');
}

/** Tiny fixed-window rate limiter for sign-in style endpoints. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  check(key: string) {
    const t = now();
    const entry = this.hits.get(key);
    if (!entry || entry.reset < t) {
      this.hits.set(key, { count: 1, reset: t + this.windowMs });
      if (this.hits.size > 10_000) this.prune(t);
      return;
    }
    entry.count++;
    if (entry.count > this.limit) throw new HttpError(429, 'rate_limited', 'Too many attempts, please try again in a few minutes');
  }

  private prune(t: number) {
    for (const [k, v] of this.hits) if (v.reset < t) this.hits.delete(k);
  }
}
