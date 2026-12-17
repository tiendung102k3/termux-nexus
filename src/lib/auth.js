import crypto from 'node:crypto';
import { constantTimeToken } from '../security.js';

const SESSION_COOKIE = 'nexus_sid';
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const LOCKOUT_MS = 5 * 60 * 1000;

export function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

/**
 * In-memory session registry with brute-force IP lockout for local and remote access.
 */
export function createAuthManager() {
  const sessions = new Map();
  const failures = new Map();

  function prune() {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (s.expiresAt <= now) sessions.delete(id);
    }
    for (const [ip, rec] of failures) {
      if (rec.lockUntil && rec.lockUntil <= now && now - rec.lastFail > LOCKOUT_MS) {
        failures.delete(ip);
      }
    }
  }

  function checkLockout(ip) {
    prune();
    const rec = failures.get(ip);
    if (!rec) return { locked: false, retryAfterSec: 0 };
    const now = Date.now();
    if (rec.lockUntil && rec.lockUntil > now) {
      return { locked: true, retryAfterSec: Math.ceil((rec.lockUntil - now) / 1000) };
    }
    return { locked: false, retryAfterSec: 0 };
  }

  function recordFailure(ip) {
    const now = Date.now();
    const rec = failures.get(ip) || { count: 0, lastFail: now, lockUntil: 0 };
    if (now - rec.lastFail > LOCKOUT_MS) {
      rec.count = 0;
      rec.lockUntil = 0;
    }
    rec.count += 1;
    rec.lastFail = now;
    if (rec.count >= MAX_FAILURES) {
      rec.lockUntil = now + LOCKOUT_MS;
    }
    failures.set(ip, rec);
    return rec;
  }

  function clearFailures(ip) {
    failures.delete(ip);
  }

  function loginWithToken(token, meta = {}) {
    const ip = meta.ip || 'local';
    const lock = checkLockout(ip);
    if (lock.locked) {
      const err = new Error(`Too many failed attempts. Retry in ${lock.retryAfterSec}s`);
      err.status = 429;
      throw err;
    }

    if (!constantTimeToken(token)) {
      const rec = recordFailure(ip);
      const remaining = Math.max(0, MAX_FAILURES - rec.count);
      const err = new Error(
        remaining > 0
          ? `Invalid Access Token (${remaining} attempt(s) left)`
          : 'Too many failed attempts. Locked for 5 minutes'
      );
      err.status = remaining > 0 ? 401 : 429;
      throw err;
    }

    clearFailures(ip);
    const id = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const session = {
      id,
      ip,
      ua: String(meta.ua || '').slice(0, 120),
      createdAt: now,
      lastSeen: now,
      expiresAt: now + DEFAULT_TTL_MS,
    };
    sessions.set(id, session);
    return {
      session,
      cookieHeader: buildSessionCookie(id, Boolean(meta.secure)),
    };
  }

  function buildSessionCookie(id, secure) {
    const parts = [
      `${SESSION_COOKIE}=${encodeURIComponent(id)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${Math.floor(DEFAULT_TTL_MS / 1000)}`,
    ];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  function clearSessionCookie() {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }

  function verifyRequest(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ') && constantTimeToken(authHeader.slice(7))) {
      return { ok: true, via: 'bearer', sessionId: null };
    }
    const cookies = parseCookies(req.headers.cookie || '');
    const sid = cookies[SESSION_COOKIE];
    if (sid && sessions.has(sid)) {
      const s = sessions.get(sid);
      if (s.expiresAt > Date.now()) {
        s.lastSeen = Date.now();
        return { ok: true, via: 'cookie', sessionId: sid };
      }
      sessions.delete(sid);
    }
    return { ok: false, via: null, sessionId: null };
  }

  function logout(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    const sid = cookies[SESSION_COOKIE];
    if (sid) sessions.delete(sid);
    return clearSessionCookie();
  }

  function listSessions(currentId = null) {
    prune();
    return [...sessions.values()].map((s) => ({
      idPrefix: s.id.slice(0, 8),
      id: s.id,
      ip: s.ip,
      ua: s.ua,
      createdAt: s.createdAt,
      lastSeen: s.lastSeen,
      expiresAt: s.expiresAt,
      current: Boolean(currentId && s.id === currentId),
    }));
  }

  function revokeSession(id) {
    return sessions.delete(id);
  }

  function revokeAllSessions() {
    const count = sessions.size;
    sessions.clear();
    return count;
  }

  return {
    SESSION_COOKIE,
    checkLockout,
    loginWithToken,
    verifyRequest,
    logout,
    listSessions,
    revokeSession,
    revokeAllSessions,
  };
}
