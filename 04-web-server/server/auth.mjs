// Entry Infinity · account store, session signing and login throttling.
// One instance per process; the file is shared with server/set-password.mjs,
// so mutations go through the cross-process lock in auth-lock.mjs.
import fs from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { acquireAuthLock } from './auth-lock.mjs';
import { isHttps } from './http.mjs';

export function createAuthStore({ authFile, sessionCookieName, sessionTtlSeconds, maxLoginFailures, loginWindowMs }) {
  const loginFailures = new Map();
  let authCache = { mtimeMs: 0, data: null };

  function readAuth() {
    const stat = fs.statSync(authFile);
    if (authCache.data && authCache.mtimeMs === stat.mtimeMs) return authCache.data;
    const parsed = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.users) || typeof parsed.sessionSecret !== 'string') {
      throw new Error('auth.json 格式不正确');
    }
    authCache = { mtimeMs: stat.mtimeMs, data: parsed };
    return parsed;
  }

  function findUser(username) {
    const users = readAuth().users;
    return users.find((user) => user.username === username)
      ?? users.find((user) => user.uid === username)
      ?? null;
  }

  function publicAccount(user) {
    return {
      username: user.username,
      uid: user.uid,
      role: user.role,
      disabled: user.disabled === true,
      createdAt: user.createdAt || null,
      passwordUpdatedAt: user.passwordUpdatedAt || null,
    };
  }

  function passwordRecord(password) {
    const salt = randomBytes(16);
    const N = 16384;
    const r = 8;
    const p = 1;
    const keylen = 64;
    return {
      algo: 'scrypt',
      N,
      r,
      p,
      keylen,
      salt: salt.toString('base64'),
      hash: scryptSync(password, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 }).toString('base64'),
    };
  }

  function writeAuth(auth) {
    const temporary = `${authFile}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, authFile);
    const stat = fs.statSync(authFile);
    authCache = { mtimeMs: stat.mtimeMs, data: auth };
  }

  // Locked read-modify-write for auth.json. writeAuth already replaces the file
  // atomically; the lock is what prevents two writers (this server and
  // server/set-password.mjs) from dropping each other's changes.
  function mutateAuth(mutate) {
    const release = acquireAuthLock(authFile);
    try {
      const parsed = JSON.parse(fs.readFileSync(authFile, 'utf8'));
      const result = mutate(parsed);
      writeAuth(parsed);
      return result;
    } finally {
      release();
    }
  }

  // Re-check the acting account inside the locked transaction. While the request
  // body was being awaited the session can be revoked, the account disabled, the
  // role changed, or the password reset (which bumps sessionVersion).
  function actorStillAuthorized(actor, auth, roles) {
    if (!actor) return false;
    const current = auth.users.find((user) => user.uid === actor.uid);
    if (!current || current.disabled === true) return false;
    if (!roles.has(current.role) || current.role !== actor.role) return false;
    if (!actor.viaToken && (current.sessionVersion ?? 0) !== (actor.sv ?? 0)) return false;
    return true;
  }

  function canManageAccount(actor, target) {
    if (!actor || !target || actor.uid === target.uid) return false;
    if (actor.role === 'owner') return target.role !== 'owner';
    if (actor.role === 'admin') return target.role === 'user' || target.role === 'viewer';
    return false;
  }

  function verifyPassword(user, password) {
    const record = user?.password;
    if (!record || record.algo !== 'scrypt') return false;
    try {
      const expected = Buffer.from(record.hash, 'base64');
      const actual = scryptSync(password, Buffer.from(record.salt, 'base64'), record.keylen, {
        N: record.N,
        r: record.r,
        p: record.p,
        maxmem: 64 * 1024 * 1024,
      });
      return expected.length === actual.length && timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  function signSession(payload, secret) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${signature}`;
  }

  function verifySession(value, secret) {
    if (typeof value !== 'string') return null;
    const parts = value.split('.');
    if (parts.length !== 2) return null;
    const [body, signature] = parts;
    const expected = createHmac('sha256', secret).update(body).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (!payload || typeof payload.uid !== 'string' || !Number.isFinite(payload.exp)) return null;
      if (payload.exp < Math.floor(Date.now() / 1000)) return null;
      const user = readAuth().users.find((item) => item.uid === payload.uid && item.username === payload.username);
      if (!user || user.disabled === true) return null;
      if ((payload.sv ?? 0) !== (user.sessionVersion ?? 0)) return null;
      return { username: user.username, uid: user.uid, role: user.role, sv: user.sessionVersion ?? 0 };
    } catch {
      return null;
    }
  }

  function readCookie(req, name) {
    const header = req.headers.cookie;
    if (!header) return null;
    for (const part of header.split(';')) {
      const index = part.indexOf('=');
      if (index < 0) continue;
      if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
    }
    return null;
  }

  function bearerToken(req) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return null;
    return header.slice(7).trim();
  }

  function tokenUser(req) {
    const token = bearerToken(req);
    if (!token) return null;
    const digest = createHash('sha256').update(token).digest('hex');
    const actual = Buffer.from(digest, 'hex');
    for (const user of readAuth().users) {
      if (!user.tokenHash || user.disabled === true) continue;
      const expected = Buffer.from(user.tokenHash, 'hex');
      if (expected.length === actual.length && timingSafeEqual(actual, expected)) {
        return { username: user.username, uid: user.uid, role: user.role, sv: user.sessionVersion ?? 0, viaToken: true };
      }
    }
    return null;
  }

  function authenticate(req) {
    const cookie = readCookie(req, sessionCookieName);
    if (cookie) {
      const user = verifySession(cookie, readAuth().sessionSecret);
      if (user) return user;
    }
    return tokenUser(req);
  }

  function isHttps(req) {
    return Boolean(req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https';
  }

  function sessionCookie(req, user) {
    const now = Math.floor(Date.now() / 1000);
    const value = signSession({
      username: user.username,
      uid: user.uid,
      role: user.role,
      sv: user.sessionVersion ?? 0,
      iat: now,
      exp: now + sessionTtlSeconds,
    }, readAuth().sessionSecret);
    return `${sessionCookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionTtlSeconds}${isHttps(req) ? '; Secure' : ''}`;
  }

  function clearCookie() {
    return `${sessionCookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }

  function loginAllowed(ip) {
    const entry = loginFailures.get(ip);
    if (!entry) return true;
    if (Date.now() > entry.resetAt) {
      loginFailures.delete(ip);
      return true;
    }
    return entry.count < maxLoginFailures;
  }

  function noteLoginFailure(ip) {
    const now = Date.now();
    const entry = loginFailures.get(ip);
    if (!entry || now > entry.resetAt) {
      loginFailures.set(ip, { count: 1, resetAt: now + loginWindowMs });
    } else {
      entry.count += 1;
    }
  }

  return {
    readAuth, findUser, publicAccount, passwordRecord, writeAuth, mutateAuth,
    actorStillAuthorized, canManageAccount, verifyPassword, signSession, verifySession,
    readCookie, bearerToken, tokenUser, authenticate, sessionCookie, clearCookie,
    loginAllowed, noteLoginFailure,
    clearLoginFailures: (ip) => loginFailures.delete(ip),
  };
}
