#!/usr/bin/env node
// Entry Infinity · independent web server.
//
// Server-native authentication (scrypt + signed HttpOnly cookie), local
// static assets, read-only host metrics, and DeepSeek balance. DSH is not
// required for the site to boot; the optional /dsh link is only a shortcut.

import http from 'node:http';
import { readOperations, readSessions } from './ops.mjs';
import { handleServices } from './services.mjs';
import { readServices } from './svc-registry.mjs';
import { handleLibrary, searchLibrary } from './library.mjs';
import { readRecentBooks } from './calibre.mjs';
import { searchCorpusRemote, searchArchiveRemote } from './pdlm-corpus-client.mjs';
import { searchKnowledge } from './knowledge.mjs';
import { analyzeUnified, aiConfigured } from './ai.mjs';
import { acquireAuthLock } from './auth-lock.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual, X509Certificate } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

import { createBalance, createMonitor } from '../plugin/server.js';
import * as httpHelpers from './http.mjs';
import { createAuthStore } from './auth.mjs';
import { createHostFacts } from './hostfacts.mjs';
import { createDshBridge } from './dsh-bridge.mjs';
import { createLocalFacts } from './localfacts.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.EI_DATA_DIR || path.join(ROOT, 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const TRAFFIC_FILE = process.env.EI_TRAFFIC_FILE || '<data-dir>/traffic-summary.json';
// BK-04: the backup job's own health document (written by entry-backup-health).
const BACKUP_HEALTH_FILE = process.env.EI_BACKUP_HEALTH || '<data-dir>/backup-health.json';
const HOST = process.env.EI_HOST || '127.0.0.1';
const PORT = Number(process.env.EI_PORT || 8090);
const DSH_URL = process.env.DSH_URL || 'http://<server-host>:3000/';
// The bridge is served by DSH on this host's loopback listener.
const DSH_SERVICE_URL = process.env.DSH_SERVICE_URL || 'http://127.0.0.1:3000/dsh-readonly-v4';
const DSH_TOKEN_FILE = path.join(DATA_DIR, 'dsh-readonly-v4.token');
const DSH_LAUNCH_TOKEN_FILE = path.join(DATA_DIR, 'dsh-launch-v4.token');
// 本地服务器推送用的一次性令牌（本地写、云端只读比对；文件不存在即该端点关闭）
const LOCAL_FACTS_TOKEN_FILE = process.env.EI_LOCAL_FACTS_TOKEN_FILE || '/etc/entry-infinity/local-facts.token';
const LOCAL_FACTS_MAX_BYTES = 64 * 1024;
const SESSION_COOKIE = 'ei_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_LOGIN_BYTES = 8 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const ADMIN_ROLES = new Set(['admin', 'owner']);
const MONITOR_ROLES = new Set(['admin', 'owner', 'viewer']);
const ACCOUNT_ROLES = new Set(['user', 'viewer', 'admin']);

const { MIME, isHttps, securityHeaders, sendJson, sendText, readBody, sameOrigin, clientIp } = httpHelpers;
const localFacts = createLocalFacts({ dataDir: DATA_DIR, tokenFile: LOCAL_FACTS_TOKEN_FILE });
const authStore = createAuthStore({
  authFile: AUTH_FILE,
  sessionCookieName: SESSION_COOKIE,
  sessionTtlSeconds: SESSION_TTL_SECONDS,
  maxLoginFailures: LOGIN_MAX_FAILURES,
  loginWindowMs: LOGIN_WINDOW_MS,
});
const {
  readAuth, findUser, publicAccount, passwordRecord, mutateAuth, actorStillAuthorized,
  canManageAccount, verifyPassword, verifySession, readCookie, bearerToken, tokenUser,
  authenticate, sessionCookie, clearCookie, loginAllowed, noteLoginFailure, clearLoginFailures,
} = authStore;
const hostFacts = createHostFacts({
  dshServiceUrl: DSH_SERVICE_URL, dshTokenFile: DSH_TOKEN_FILE, trafficFile: TRAFFIC_FILE,
  backupHealthFile: BACKUP_HEALTH_FILE,
});
const { queryDsh, readTrafficSummary, readHostFacts, readBackupHealth } = hostFacts;

const { probeBridge, sendBridgeApiError, sendDshFailure } = createDshBridge({
  queryDsh, tokenFile: DSH_TOKEN_FILE, securityHeaders, sendJson,
});

function loadEnvFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      const match = /^(?:\s*)([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      if (process.env[match[1]] !== undefined) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[match[1]] = value;
    }
  } catch {
    // optional
  }
}

loadEnvFile(path.join(DATA_DIR, 'balance.env'));





async function serveFile(req, res, relative, { inline = false, public: isPublic = false } = {}) {
  const file = path.join(PUBLIC_DIR, relative);
  let body;
  try {
    body = await fsp.readFile(file);
  } catch {
    sendText(res, 404, '页面不存在。');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  securityHeaders(res, ext === '.html', inline);
  res.writeHead(200, {
    'Content-Type': MIME.get(ext) || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
    ...(isPublic ? {} : { 'X-Entry-Infinity-Auth': 'required' }),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// WOFF2 only: 4.3 MB vs 5.6 MB gzip TTF, and the ?v= hash lets it be cached for a year.
const FONT_ASSETS = new Map([
  ['/harmonyos-sans-sc-regular.woff2', '11584d27'],
  ['/harmonyos-sans-sc-medium.woff2', 'eb9cd5dd'],
]);
const UI_ASSETS = new Set(['/entry-ui.css', '/entry-ui.js', '/harmonyos-sans-license.txt', '/ei-type.css', '/showcase.css']);

async function servePublicFont(req, res, url) {
  const pathname = url.pathname;
  const isWoff2 = pathname.endsWith('.woff2');
  const acceptsGzip = !isWoff2 && String(req.headers['accept-encoding'] || '').split(',').some(value => {
    const [coding, ...parameters] = value.trim().toLowerCase().split(';');
    const quality = parameters.map(parameter => parameter.trim()).find(parameter => parameter.startsWith('q='));
    return coding === 'gzip' && (!quality || Number(quality.slice(2)) > 0);
  });
  const file = path.join(PUBLIC_DIR, pathname.slice(1) + (acceptsGzip ? '.gz' : ''));
  const stat = await fsp.stat(file).catch(() => null);
  if (!stat?.isFile()) { sendText(res, 404, '字体文件不存在。'); return; }
  securityHeaders(res);
  res.writeHead(200, {
    'Content-Type': isWoff2 ? 'font/woff2' : 'font/ttf',
    'Content-Length': stat.size,
    'Cache-Control': url.searchParams.get('v') === FONT_ASSETS.get(pathname)
      ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    ...(acceptsGzip ? { Vary: 'Accept-Encoding', 'Content-Encoding': 'gzip' } : {}),
  });
  if (req.method === 'HEAD') { res.end(); return; }
  await pipeline(fs.createReadStream(file), res);
}

async function handleLogin(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: '只支持 POST。' });
    return;
  }
  if (!sameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: '跨站请求已拒绝。' });
    return;
  }
  const ip = clientIp(req);
  if (!loginAllowed(ip)) {
    sendJson(res, 429, { ok: false, error: '尝试次数过多，请 15 分钟后再试。' });
    return;
  }

  let payload;
  try {
    payload = JSON.parse(await readBody(req, MAX_LOGIN_BYTES));
  } catch {
    sendJson(res, 400, { ok: false, error: '请求格式不正确。' });
    return;
  }

  const username = typeof payload?.username === 'string' ? payload.username.trim() : '';
  const password = typeof payload?.password === 'string' ? payload.password : '';
  const user = username ? findUser(username) : null;

  if (!user || user.disabled === true || !verifyPassword(user, password)) {
    noteLoginFailure(ip);
    sendJson(res, 401, { ok: false, error: '用户名或密码不正确。' });
    return;
  }

  clearLoginFailures(ip);
  sendJson(res, 200, {
    ok: true,
    user: { username: user.username, uid: user.uid, role: user.role },
  }, { 'Set-Cookie': sessionCookie(req, user) });
}

function requireUser(req, res) {
  const user = authenticate(req);
  if (!user) {
    if (req.headers.accept?.includes('text/html')) {
      const next = encodeURIComponent(req.url?.startsWith('/') && !req.url.startsWith('//') ? req.url : '/');
      res.writeHead(302, { Location: `/login?next=${next}`, 'Cache-Control': 'no-store' });
      res.end();
    } else {
      sendJson(res, 401, { ok: false, error: '需要登录。' });
    }
    return null;
  }
  return user;
}

function requireRole(req, res, roles) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (roles.has(user.role)) return user;
  sendJson(res, 403, { ok: false, error: '当前账户没有后台管理权限。' });
  return null;
}


async function route(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendText(res, 400, '请求路径不正确。');
    return;
  }

  // Old DSH-prefixed links keep working, but the independent site lives at /.
  if (pathname === '/entry-infinity' || pathname.startsWith('/entry-infinity/')) {
    const rest = '/' + (pathname.slice('/entry-infinity'.length) || '/').replaceAll('\\', '/').replace(/^\/+/, '');
    res.writeHead(308, { Location: `${rest}${url.search}`, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  // 单一版本口径：当前 release、主题文件与前端入口的时间戳
  if (pathname === '/api/version.json') {
    const rel = path.basename(ROOT);
    let stamp = 'n/a';
    try { stamp = fs.statSync(path.join(PUBLIC_DIR, 'index.html')).mtime.toISOString(); } catch { /* release not mounted */ }
    sendJson(res, 200, { ok: true, release: rel, entry: stamp, node: process.version });
    return;
  }

  if (pathname === '/healthz') {
    sendJson(res, 200, { ok: true, service: 'entry-infinity' });
    return;
  }
  // 仅供本机反向代理调用：返回当前站点登录用户名，供 /calibre/ 单点登录。
  if (pathname === '/api/internal/whoami') {
    const remote = String(req.socket.remoteAddress || '');
    const local = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!local) {
      sendJson(res, 403, { ok: false, error: 'forbidden' });
      return;
    }
    const who = authenticate(req);
    if (!who) {
      sendJson(res, 401, { ok: false, error: 'unauthenticated' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Auth-User': who.username,
      'X-Auth-Role': who.role,
    });
    res.end(JSON.stringify({ ok: true, username: who.username, role: who.role }));
    return;
  }

  // Nginx checks every DSH page, API, and WebSocket handshake against the
  // Entry Infinity browser session. API bearer tokens cannot grant DSH access.
  if (pathname === '/api/internal/dsh-auth') {
    const remote = String(req.socket.remoteAddress || '');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
      sendJson(res, 403, { ok: false });
      return;
    }
    const cookie = readCookie(req, SESSION_COOKIE);
    const user = cookie ? verifySession(cookie, readAuth().sessionSecret) : null;
    if (!user) {
      sendJson(res, 401, { ok: false });
      return;
    }
    if (!ADMIN_ROLES.has(user.role)) {
      sendJson(res, 403, { ok: false });
      return;
    }
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  // 运维已并入主站 SPA：旧入口（含历史上的拼写错误）统一回到 /#/ops，
  // 避免旧独立页与主站 UI 分叉。
  if (pathname === '/opreatingsatus' || pathname === '/opreatingsatus/'
      || pathname === '/operations' || pathname === '/operations/') {
    res.writeHead(302, { Location: '/#/ops', 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  // Old P1 share links used /library?file=...; the workbench is a hash-routed SPA.
  if (pathname === '/library') {
    const query = url.search || '';
    res.writeHead(302, { Location: `/${query}#/library`, 'Cache-Control': 'no-store' });
    res.end(); return;
  }

  if (pathname === '/api/login') {
    await handleLogin(req, res);
    return;
  }

  if (pathname === '/api/session') {
    const user = authenticate(req);
    sendJson(res, 200, { authenticated: Boolean(user), user });
    return;
  }

  if (pathname === '/api/admin/accounts') {
    const actor = requireRole(req, res, ADMIN_ROLES);
    if (!actor) return;
    if (req.method === 'GET' || req.method === 'HEAD') {
      const accounts = readAuth().users.map(publicAccount);
      sendJson(res, 200, {
        ok: true,
        accounts,
        capabilities: {
          create: actor.role === 'owner' || actor.role === 'admin',
          manage: accounts.some((target) => canManageAccount(actor, target)),
        },
      });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: '只支持 GET 或 POST。' });
      return;
    }
    if (actor.role !== 'owner' && actor.role !== 'admin') {
      sendJson(res, 403, { ok: false, error: '只有管理员可以创建账户。' });
      return;
    }
    if (!sameOrigin(req) || (!req.headers.origin && !bearerToken(req))) {
      sendJson(res, 403, { ok: false, error: '账户操作必须来自本站。' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req, MAX_LOGIN_BYTES));
    } catch {
      sendJson(res, 400, { ok: false, error: '请求格式不正确。' });
      return;
    }
    const username = typeof payload?.username === 'string' ? payload.username.trim() : '';
    const password = typeof payload?.password === 'string' ? payload.password : '';
    const role = typeof payload?.role === 'string' ? payload.role : '';
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) {
      sendJson(res, 400, { ok: false, error: '用户名需为 2–32 位字母、数字、点、横线或下划线。' });
      return;
    }
    if (password.length < 6 || password.length > 256) {
      sendJson(res, 400, { ok: false, error: '密码需为 6–256 位。' });
      return;
    }
    if (!ACCOUNT_ROLES.has(role)) {
      sendJson(res, 400, { ok: false, error: '只能创建 user、viewer 或 admin 账户。' });
      return;
    }
    if (role === 'admin' && actor.role !== 'owner') {
      sendJson(res, 403, { ok: false, error: '只有 owner 可以创建管理员账户。' });
      return;
    }
    // Duplicate check and insertion happen inside the auth lock: an unlocked
    // read/push/write could drop a concurrent PATCH or a set-password.mjs run.
    let created;
    try {
      created = mutateAuth((freshAuth) => {
        if (!actorStillAuthorized(actor, freshAuth, ADMIN_ROLES)) {
          return { status: 403, error: '当前账户已无权创建账户。' };
        }
        const normalized = username.toLowerCase();
        if (freshAuth.users.some((user) =>
          user.username.toLowerCase() === normalized || String(user.uid).toLowerCase() === normalized)) {
          return { status: 409, error: '用户名已存在。' };
        }
        const fresh = {
          username,
          uid: `acct-${randomUUID()}`,
          role,
          password: passwordRecord(password),
          disabled: false,
          sessionVersion: 0,
          createdAt: new Date().toISOString(),
          passwordUpdatedAt: new Date().toISOString(),
        };
        freshAuth.users.push(fresh);
        return { status: 201, account: fresh };
      });
    } catch (error) {
      sendJson(res, 503, { ok: false, error: String(error?.message ?? error) });
      return;
    }
    if (created.status !== 201) {
      sendJson(res, created.status, { ok: false, error: created.error });
      return;
    }
    sendJson(res, 201, { ok: true, account: publicAccount(created.account) });
    return;
  }

  const accountMatch = /^\/api\/admin\/accounts\/([A-Za-z0-9_.-]{2,32})$/.exec(pathname);
  if (accountMatch) {
    const actor = requireRole(req, res, ADMIN_ROLES);
    if (!actor) return;
    if (req.method !== 'PATCH') {
      sendJson(res, 405, { ok: false, error: '只支持 PATCH。' });
      return;
    }
    if (!sameOrigin(req) || (!req.headers.origin && !bearerToken(req))) {
      sendJson(res, 403, { ok: false, error: '账户操作必须来自本站。' });
      return;
    }
    const auth = readAuth();
    const target = auth.users.find((user) => user.username === accountMatch[1]);
    if (!target) {
      sendJson(res, 404, { ok: false, error: '账户不存在。' });
      return;
    }
    if (!canManageAccount(actor, target)) {
      sendJson(res, 403, { ok: false, error: '不能修改该账户。' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req, MAX_LOGIN_BYTES));
    } catch {
      sendJson(res, 400, { ok: false, error: '请求格式不正确。' });
      return;
    }
    const hasDisabled = typeof payload?.disabled === 'boolean';
    const hasPassword = typeof payload?.password === 'string';
    const hasRole = typeof payload?.role === 'string';
    if (!hasDisabled && !hasPassword && !hasRole) {
      sendJson(res, 400, { ok: false, error: '没有可更新的字段。' });
      return;
    }
    let nextPassword = null;
    let nextRole = null;
    if (hasRole) {
      if (!ACCOUNT_ROLES.has(payload.role)) {
        sendJson(res, 400, { ok: false, error: '角色只能是 user、viewer 或 admin。' });
        return;
      }
      if (actor.role !== 'owner') {
        sendJson(res, 403, { ok: false, error: '只有所有者可以调整账户角色。' });
        return;
      }
      nextRole = payload.role;
    }
    if (hasPassword) {
      if (payload.password.length < 6 || payload.password.length > 256) {
        sendJson(res, 400, { ok: false, error: '密码需为 6–256 位。' });
        return;
      }
      nextPassword = passwordRecord(payload.password);
    }
    // The body was awaited above, so re-read and re-authorize inside the lock:
    // the account may have changed since this branch started, and the web server
    // shares the file with server/set-password.mjs.
    let outcome;
    try {
      outcome = mutateAuth((freshAuth) => {
        if (!actorStillAuthorized(actor, freshAuth, ADMIN_ROLES)) {
          return { status: 403, error: '当前账户已无权修改账户。' };
        }
        const fresh = freshAuth.users.find((user) => user.username === accountMatch[1]);
        if (!fresh) return { status: 404, error: '账户不存在。' };
        if (!canManageAccount(actor, fresh)) return { status: 403, error: '不能修改该账户。' };
        if (hasDisabled) fresh.disabled = payload.disabled;
        if (nextPassword) {
          fresh.password = nextPassword;
          fresh.passwordUpdatedAt = new Date().toISOString();
        }
        if (hasRole) {
          // Keep the single-owner invariant even if the file changed between
          // the unlocked checks above and this locked write.
          if (actor.role !== 'owner' || fresh.role === 'owner' || fresh.uid === actor.uid) {
            return { status: 403, error: '不能调整该账户的角色。' };
          }
          fresh.role = nextRole;
        }
        fresh.sessionVersion = (fresh.sessionVersion ?? 0) + 1;
        return { status: 200, account: fresh };
      });
    } catch (error) {
      sendJson(res, 503, { ok: false, error: String(error?.message ?? error) });
      return;
    }
    if (outcome.status !== 200) {
      sendJson(res, outcome.status, { ok: false, error: outcome.error });
      return;
    }
    sendJson(res, 200, { ok: true, account: publicAccount(outcome.account) });
    return;
  }

  if (pathname === '/api/logout') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: '只支持 POST。' });
      return;
    }
    if (!sameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: '跨站请求已拒绝。' });
      return;
    }
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });
    return;
  }

  if (pathname === '/api/reading/recent') {
    const viewer = requireUser(req, res); if (!viewer) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: '只支持 GET。' });
      return;
    }
    const limit = Number(new URL(req.url, 'http://x').searchParams.get('limit')) || 6;
    try {
      sendJson(res, 200, { ok: true, ...readRecentBooks(viewer.username, limit) }, { 'Cache-Control': 'private, no-store' });
    } catch {
      sendJson(res, 503, { ok: false, error: '暂时无法读取阅读记录，请稍后重试。' }, { 'Cache-Control': 'private, no-store' });
    }
    return;
  }

  if (pathname === '/api/overview') {
    const viewer = requireUser(req, res); if (!viewer) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: '只支持 GET。' });
      return;
    }
    const snapshot = monitor.snapshot();
    snapshot.traffic = await readTrafficSummary();
    const ops = await readOperations();
    const canMonitor = MONITOR_ROLES.has(viewer.role);
    snapshot.ai = { tasks: canMonitor ? (ops.tasks?.length ? ops.tasks : ops.sessions || []) : [], models: canMonitor ? (ops.models || []) : [] };
    snapshot.automations = canMonitor ? (ops.automations || []) : [];
    snapshot.recentChats = canMonitor ? (ops.sessions || []).slice(0, 12) : [];
    snapshot.statusSource = { ok: ops.ok, stale: ops.stale, sampledAt: ops.sampledAt };
    // Backup health is shown exactly as published; a successful local job never implies healthy.
    if (canMonitor) snapshot.backup = await readBackupHealth();
    // 本地面板：本地推上来的事实 + 心跳新鲜度；离线时仍给最后已知值
    if (canMonitor) snapshot.local = await localFacts.summary();
    const body = Buffer.from(JSON.stringify(snapshot), 'utf8');
    securityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (pathname === '/api/ops/command') {
    if (!requireRole(req, res, MONITOR_ROLES)) return;
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: '只支持 POST。' });
      return;
    }
    if (!sameOrigin(req) || (!req.headers.origin && !bearerToken(req))) {
      sendJson(res, 403, { ok: false, error: '命令请求必须同源；无 Origin 时仅允许 bearer 客户端。' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req, 1024));
    } catch {
      sendJson(res, 400, { ok: false, error: '请求格式不正确。' });
      return;
    }
    const command = payload?.command;
    const snapshot = monitor.snapshot();
    let output;
    switch (command) {
      case 'help':
        output = { allowed: ['status', 'processes', 'memory', 'disk', 'network'], note: '只读诊断白名单；不执行系统 shell。' };
        break;
      case 'status':
        output = {
          sampledAt: snapshot.sampledAt,
          uptimeSeconds: snapshot.uptimeSeconds,
          loadAverage: snapshot.loadAverage,
          cpu: snapshot.cpu,
          memory: snapshot.memory,
          disk: snapshot.disk,
        };
        break;
      case 'processes':
        output = { sampledAt: snapshot.sampledAt, processCount: snapshot.processCount, processes: snapshot.processes };
        break;
      case 'memory':
        output = snapshot.memory;
        break;
      case 'disk':
        output = snapshot.disk;
        break;
      case 'network':
        output = await monitor.refreshLatency(true);
        break;
      default:
        sendJson(res, 400, { ok: false, error: '命令不在只读白名单中。' });
        return;
    }
    sendJson(res, 200, { ok: true, command, output });
    return;
  }

  if (pathname === '/api/balance') {
    if (!requireUser(req, res)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: '只支持 GET。' });
      return;
    }
    const force = url.searchParams.get('refresh') === '1';
    const value = await balance.read(force);
    if (req.method === 'HEAD') {
      securityHeaders(res);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    sendJson(res, 200, value);
    return;
  }

  if (pathname === '/api/network') {
    if (!requireUser(req, res)) return;
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: '只支持 POST。' });
      return;
    }
    if (!sameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: '跨站请求已拒绝。' });
      return;
    }
    sendJson(res, 200, await monitor.refreshLatency(true));
    return;
  }

  if (pathname === '/api/tasks') {
    if (!requireRole(req, res, MONITOR_ROLES)) return;
    if (!['GET', 'HEAD'].includes(req.method)) { sendJson(res, 405, { ok: false }); return; }
    const ops = await readOperations();
    sendJson(res, ops.ok ? 200 : 503, { ok: ops.ok, stale: ops.stale, sampledAt: ops.sampledAt, tasks: ops.tasks || [], policy: ops.taskPolicy, scheduleAudit: ops.scheduleAudit,
      recovery: { backup: ops.libraryBackup, restore: ops.libraryRestore, acceptance: ops.libraryAcceptance } }); return;
  }
  if (pathname === '/api/ai/analyze') {
    const user = requireUser(req, res); if (!user) return;
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: '只支持 POST' }); return; }
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: '操作必须来自本站' }); return; }
    if (!aiConfigured()) { sendJson(res, 503, { ok: false, code: 'AI_NOT_CONFIGURED', error: 'AI 未配置：服务端缺少 DeepSeek API key。' }); return; }
    let payload;
    try { payload = JSON.parse(await readBody(req, 16 * 1024)); } catch { sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' }); return; }
    const q = String(payload.q || '').trim();
    if (!q || q.length > 120) { sendJson(res, 400, { ok: false, error: '问题需为 1–120 字' }); return; }
    try {
      const result = await analyzeUnified(user, q, { cookie: req.headers.cookie });
      sendJson(res, result.ok ? 200 : 422, result);
    } catch (error) {
      sendJson(res, 502, { ok: false, code: 'AI_FAILED', error: String(error?.message || error).slice(0, 200) });
    }
    return;
  }
  if (pathname === '/api/ai/status') {
    const user = requireUser(req, res); if (!user) return;
    if (!['GET', 'HEAD'].includes(req.method)) { sendJson(res, 405, { ok: false }); return; }
    sendJson(res, 200, { ok: true, configured: aiConfigured(), mode: 'read-only',
      model: process.env.EI_DEEPSEEK_MODEL || 'deepseek-v4-pro' });
    return;
  }
  if (pathname === '/api/search/export') {
    const user = requireUser(req, res); if (!user) return;
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false }); return; }
    const q = String(url.searchParams.get('q') || '').trim();
    if (!q || q.length > 100) { sendJson(res, 400, { ok: false, error: '关键词需为 1–100 字' }); return; }
    const format = url.searchParams.get('format') === 'json' ? 'json' : 'md';
    const results = [];
    try { results.push(...searchLibrary(user, q, 100).results); } catch {}
    try {
      const arc = await searchArchiveRemote(req.headers.cookie, q, 100);
      if (arc.available) results.push(...arc.results);
    } catch {}
    const seen = new Set(), merged = [];
    for (const item of results) {
      const key = String(item.type || '') + ':' + String(item.id || item.url || '');
      if (seen.has(key)) continue;
      seen.add(key); merged.push(item);
    }
    const base = `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || 'entryinfinity.xyz'}`;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    if (format === 'json') {
      const body = JSON.stringify({ ok: true, q, exportedAt: new Date().toISOString(), count: merged.length, results: merged }, null, 2);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="entry-search-${stamp}.json"`, 'Cache-Control': 'no-store' });
      res.end(body); return;
    }
    const lines = ['# Entry Infinity 搜索导出', '', `- 关键词：${q}`, `- 导出时间：${new Date().toISOString()}`, `- 结果数：${merged.length}`, ''];
    merged.forEach((item, index) => {
      const title = String(item.title || '未命名').replace(/\s+/g, ' ').trim();
      const type = { document: '文件', archive: '档案', book: '书', chat: '会话' }[item.type] || '结果';
      let href = '';
      try { href = item.url ? new URL(item.url, base).href : ''; } catch {}
      lines.push(`## ${index + 1}. ${title}`, '', `- 类型：${type}`, href ? `- 链接：${href}` : '', item.excerpt ? `- 摘要：${String(item.excerpt).replace(/\s+/g, ' ').trim()}` : '', '');
    });
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="entry-search-${stamp}.md"`, 'Cache-Control': 'no-store' });
    res.end(lines.join('\n')); return;
  }
  if (pathname === '/api/search') {
    const user = requireUser(req, res); if (!user) return;
    if (req.method !== 'GET') { sendJson(res,405,{ok:false}); return; }
    const q = String(url.searchParams.get('q') || '').trim();
    if (!q || q.length > 100) { sendJson(res,400,{ok:false,error:'关键词需为 1–100 字'}); return; }
    const results = [], partial = [];
    try { const docs = searchLibrary(user,q); results.push(...docs.results); if(docs.unavailable) partial.push('部分文档正文'); } catch { partial.push('文档'); }
    let archiveOk = false;
    try {
      const arc = await searchArchiveRemote(req.headers.cookie, q, 100);
      archiveOk = !!arc.available;
      if (archiveOk) results.push(...arc.results);
      else partial.push('归档不可用');
    } catch { partial.push('归档'); }
    // 书库是独立来源（calibre 快照），不再挂在「归档索引是否建立」上。
    {
      try {
        const snapshot = JSON.parse(await fsp.readFile(process.env.EI_BOOK_SEARCH_FILE || '<data-dir>/books-search.json','utf8'));
        if (!snapshot.sampledAt || Date.now()-Date.parse(snapshot.sampledAt)>26*3600*1000) partial.push('书库索引过期');
        for(const book of snapshot.books || []) if((book.title+' '+book.authors+' '+(book.description||'')).toLowerCase().includes(q.toLowerCase())) {
          results.push({type:'book',title:book.title,excerpt:book.authors,url:'/calibre/book/'+Number(book.id)});
          if(results.filter(r=>r.type==='book').length>=30) break;
        }
      } catch { partial.push('书库'); }
    }
    try {
      const corpus = await searchCorpusRemote(req.headers.cookie, q, 12);
      if (corpus.available) results.push(...corpus.results);
      else partial.push('语料库');
    } catch { partial.push('语料'); }
    if (MONITOR_ROLES.has(user.role)) {
      const chats = await readSessions();
      if(!chats.ok || chats.stale) partial.push('聊天标题');
      else for(const chat of chats.sessions || []) if(String(chat.title||'').toLowerCase().includes(q.toLowerCase())) results.push({type:'chat',title:String(chat.title),excerpt:String(chat.project||''),url:'/dsh'});
    }
    sendJson(res,200,{ok:true,results:results.slice(0,100),partial}); return;
  }
  // 统一检索：一次请求把「文档 / 档案 / 书库 / 记忆 / 摘要 / 会话片段 / 会话标题」
  // 分组返回。打分体系各不相同，所以先分组，不做强行混排——跨源分数不可比。
  if (pathname === '/api/search/unified') {
    const user = requireUser(req, res); if (!user) return;
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false }); return; }
    const q = String(url.searchParams.get('q') || '').trim();
    if (!q || q.length > 100) { sendJson(res, 400, { ok: false, error: '关键词需为 1–100 字' }); return; }
    const limit = Math.max(3, Math.min(30, Number(url.searchParams.get('limit')) || 8));
    const scope = String(url.searchParams.get('scope') || 'all');
    const wants = (key) => scope === 'all' || scope === key;
    const groups = [];
    const partial = [];
    const push = (key, label, items) => {
      if (!items || !items.length) return;
      groups.push({ key, label, total: items.length, items });
    };

    if (wants('library')) {
      try {
        const docs = searchLibrary(user, q, limit);
        push('library', '文档', docs.results.map((row) => ({ ...row, type: 'document' })));
        if (docs.unavailable) partial.push('部分文档正文');
      } catch { partial.push('文档'); }
    }
    if (wants('archive') || scope === 'shelf') {
      try {
        const arc = await searchArchiveRemote(req.headers.cookie, q, limit);
        if (arc.available) push('archive', '档案', arc.results);
        else partial.push('归档不可用');
      } catch { partial.push('归档'); }
    }
    if (wants('book') || scope === 'shelf') {
      try {
        const snap = JSON.parse(await fsp.readFile(process.env.EI_BOOK_SEARCH_FILE || '<data-dir>/books-search.json', 'utf8'));
        if (!snap.sampledAt || Date.now() - Date.parse(snap.sampledAt) > 26 * 3600 * 1000) partial.push('书库索引过期');
        const hit = [];
        const needle = q.toLowerCase();
        for (const book of snap.books || []) {
          if ((book.title + ' ' + book.authors + ' ' + (book.description || '')).toLowerCase().includes(needle)) {
            hit.push({ id: 'book-' + book.id, type: 'book', title: book.title, excerpt: book.authors, url: '/calibre/book/' + Number(book.id) });
            if (hit.length >= limit) break;
          }
        }
        push('book', '书库', hit);
      } catch { partial.push('书库'); }
    }
    if (wants('corpus') || scope === 'all') {
      try {
        const corpus = await searchCorpusRemote(req.headers.cookie, q, Math.max(limit, 8));
        if (corpus.available) {
          if (corpus.results.length) push('corpus', '语料 · ' + corpus.route, corpus.results);
        } else partial.push('语料库不可用');
      } catch { partial.push('语料'); }
    }
    if (wants('memory')) {
      try {
        const mem = searchKnowledge(user, q, limit, { events: false });
        if (mem.available) {
          push('memory', '记忆', mem.memories);
          push('summary', '摘要', mem.summaries);
        } else partial.push('记忆索引不可用');
      } catch { partial.push('记忆'); }
    }
    if (wants('event')) {
      try {
        const ev = searchKnowledge(user, q, limit, { memories: false, summaries: false });
        if (ev.available) push('event', '会话片段', ev.events);
        else partial.push('会话片段索引不可用');
      } catch { partial.push('会话片段'); }
    }
    if (wants('chat') && MONITOR_ROLES.has(user.role)) {
      try {
        const chats = await readSessions();
        if (!chats.ok || chats.stale) partial.push('聊天标题');
        else push('chat', '会话', (chats.sessions || [])
          .filter((chat) => String(chat.title || '').toLowerCase().includes(q.toLowerCase()))
          .slice(0, limit)
          .map((chat, index) => ({ id: 'chat-' + index, type: 'chat', title: String(chat.title || '未命名会话'), excerpt: String(chat.project || ''), url: '/dsh' })));
      } catch { partial.push('聊天标题'); }
    }
    const total = groups.reduce((sum, group) => sum + group.items.length, 0);
    sendJson(res, 200, { ok: true, q, scope, total, groups, partial, at: new Date().toISOString() });
    return;
  }
  if (pathname === '/api/memos' || pathname.startsWith('/api/memos/')) {
    // 2026-12-09 memos 判定为废弃功能：后端与 wake socket 已关闭，接口留 410 墓碑
    sendJson(res, 410, { ok:false, error:'memos 已退役，笔记不再提供' });
    return;
  }

  if (pathname.startsWith('/api/library/')) {
    const user = requireUser(req, res);
    if (!user) return;
    if (user.role === 'viewer' && !['GET','HEAD'].includes(req.method)) { sendJson(res,403,{ok:false,error:'当前账户为只读'}); return; }
    if (!['GET', 'HEAD'].includes(req.method) && (!sameOrigin(req) || (!req.headers.origin && !bearerToken(req)))) {
      sendJson(res, 403, { ok: false, error: '操作必须来自本站' }); return;
    }
    await handleLibrary(req, res, url, user);
    return;
  }
  if (['/api/ops/logs', '/api/dsh/sessions'].includes(pathname)) {
    if (!requireRole(req, res, MONITOR_ROLES)) return;
    if (!['GET', 'HEAD'].includes(req.method)) { sendJson(res, 405, { ok: false }); return; }
    try {
      const data = pathname.endsWith('/sessions') ? await readSessions() : await readOperations();
      if (url.searchParams.get('download') === '1') {
        securityHeaders(res);
        res.writeHead(data.ok ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="server-logs.json"' });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(data, null, 2));
      } else sendJson(res, data.ok ? 200 : 503, { ...data, host: await readHostFacts() });
    } catch { sendJson(res, 503, { ok: false, error: '数据暂不可读' }); }
    return;
  }
  if (pathname === '/api/dsh/status') {
    if (!requireRole(req, res, MONITOR_ROLES)) return;
    if (!['GET', 'HEAD'].includes(req.method)) { sendJson(res, 405, { ok: false }); return; }
    const ops = await readOperations();
    const service = ops.services.find(item => item.unit === 'dsh-web.service');
    const serviceActive = service?.state?.ActiveState === 'active';
    // The unit can be "active" while the listener is still missing, and a
    // stopped unit can still be serving (stale snapshot), so the bridge probe is
    // the source of truth for ok; serviceActive only shapes the message.
    const bridge = await probeBridge();
    sendJson(res, 200, {
      ok: bridge.ok,
      at: ops.sampledAt,
      checkedAt: new Date().toISOString(),
      stale: ops.stale,
      serviceActive,
      bridge,
    });
    return;
  }
  if (pathname === '/api/services') {
    if (!requireRole(req, res, MONITOR_ROLES)) return;
    if (!['GET', 'HEAD'].includes(req.method)) { sendJson(res, 405, { ok: false }); return; }
    try { sendJson(res, 200, await readServices()); }
    catch { sendJson(res, 503, { ok: false, error: '服务清单不可读' }); }
    return;
  }
  // 本地服务器 → 云端 的单向推送口。云端永不回拉：离线只靠"最后一个心跳"判断。
  // 只接受带 Bearer 令牌的 POST，返回 204 空响应（云出方向只有响应头）。
  if (pathname === '/api/local-facts') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: '只支持 POST。' });
      return;
    }
    const auth = await localFacts.authorize(req.headers.authorization);
    if (!auth.ok) {
      sendJson(res, auth.code === 'NOT_CONFIGURED' ? 503 : 401,
        { ok: false, error: auth.code === 'NOT_CONFIGURED' ? '本地推送口未配置令牌。' : '令牌无效。', code: auth.code });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req, LOCAL_FACTS_MAX_BYTES));
    } catch {
      sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON 或超出大小上限。' });
      return;
    }
    const kind = payload?.kind === 'heartbeat' ? 'heartbeat' : 'facts';
    if (kind === 'facts' && !(typeof payload?.epoch === 'number' && String(payload?.schema || '').startsWith('local-facts/'))) {
      sendJson(res, 400, { ok: false, error: '事实体的 schema/epoch 不合法。' });
      return;
    }
    try {
      await localFacts.stash(kind, payload);
    } catch {
      sendJson(res, 500, { ok: false, error: '状态落盘失败，请稍后重试。' });
      return;
    }
    securityHeaders(res);
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { ok: false, error: '接口不存在。' });
    return;
  }

  if (pathname === '/knowledge' || pathname === '/knowledge/') {
    res.writeHead(301, { Location: '/pdlm/knowledge.html', 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  if (pathname === '/login' || pathname === '/login/' || pathname === '/login.html') {
    if (authenticate(req)) {
      res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    await serveFile(req, res, 'login.html', { public: true });
    return;
  }

  if (pathname === '/login.css') {
    await serveFile(req, res, 'login.css', { public: true });
    return;
  }

  if (pathname === '/login.js') {
    await serveFile(req, res, 'login.js', { public: true });
    return;
  }

  if (FONT_ASSETS.has(pathname) || UI_ASSETS.has(pathname)) {
    if (!['GET', 'HEAD'].includes(req.method)) { sendText(res, 405, '只支持 GET。'); return; }
    if (FONT_ASSETS.has(pathname)) await servePublicFont(req, res, url);
    else await serveFile(req, res, pathname.slice(1), { public: true });
    return;
  }

  // Android App Links verification: served without auth so the OS can fetch it.
  if (pathname === '/.well-known/assetlinks.json') {
    if (!['GET', 'HEAD'].includes(req.method)) { sendText(res, 405, '只支持 GET。'); return; }
    await serveFile(req, res, '.well-known/assetlinks.json', { public: true });
    return;
  }

  if (pathname === '/favicon.svg' || pathname === '/favicon.ico') {
    await serveFile(req, res, 'favicon.svg', { public: true });
    return;
  }

  // 公安备案徽章：登录页也要显示，必须无鉴权可读。
  if (pathname === '/beian-gongan.png') {
    await serveFile(req, res, 'beian-gongan.png', { public: true });
    return;
  }

  if (pathname === '/dsh') {
    const user = requireRole(req, res, ADMIN_ROLES);
    if (!user) return;
    if (user.viaToken) {
      sendJson(res, 403, { ok: false, error: '请使用浏览器登录后打开 DSH。' });
      return;
    }
    const rawRetry = Number(url.searchParams.get('bridge_retry'));
    const bridgeAttempt = Number.isFinite(rawRetry) ? Math.min(20, Math.max(1, Math.floor(rawRetry))) : 1;
    try {
      const data = await queryDsh('/login-url', DSH_LAUNCH_TOKEN_FILE);
      const target = new URL(data.url);
      if (target.origin !== new URL(DSH_URL).origin || target.pathname !== '/' || target.username || target.password) throw new Error('invalid DSH URL');
      const destination = '/harness/' + target.search;
      res.writeHead(302, {
        Location: destination,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      res.end();
    } catch (error) {
      console.error('entry-infinity: DSH launch failed:', error?.bridgeCode ?? 'BRIDGE_ERROR', String(error?.message ?? error), error?.detail ?? '');
      sendDshFailure(res, error, bridgeAttempt);
    }
    return;
  }

  const pageAssets = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/memos', 'services.html'], ['/memos/', 'services.html'],
    ['/search', 'services.html'], ['/search/', 'services.html'],
  ['/services', 'services.html'], ['/services/', 'services.html'], ['/services.html', 'services.html'],
    ['/services.js', 'services.js'], ['/services.css', 'services.css'],
    ['/status', 'status.html'], ['/status/', 'status.html'],
    ['/status.js', 'status.js'], ['/status.css', 'status.css'],
    ['/app.css', 'app.css'],
    ['/wi-skin.css', 'wi-skin.css'],
    ['/wi-console.js', 'wi-console.js'],
    ['/search.js', 'search.js'],
    ['/ui.js', 'ui.js'],
    ['/nav-model.js', 'nav-model.js'],
    ['/overview.js', 'overview.js'],
    ['/library.js', 'library.js'],
    ['/reader.js', 'reader.js'],
    ['/chat.js', 'chat.js'],
    ['/settings.js', 'settings.js'],
    ['/admin.js', 'admin.js'],
    ['/ops.js', 'ops.js'],
    ['/app.js', 'app.js'],
    ['/merged.css', 'merged.css'],
    ['/polish.css', 'polish.css'],
    ['/dual.css', 'dual.css'],
    ['/pdlm-page.js', 'pdlm-page.js'],
    ['/share-page.js', 'share-page.js'],
    ['/operations', 'operations.html'],
    ['/operations/', 'operations.html'],
    ['/operations.css', 'operations.css'],
    ['/operations.js', 'operations.js'],
  ]);

  if (pathname.startsWith('/vendor/pdfjs/')) {
    const viewer = requireUser(req, res);
    if (!viewer) return;
    if (!/^\/vendor\/pdfjs\/(?:pdf\.min\.mjs|pdf\.worker\.min\.mjs|cmaps\/[A-Za-z0-9._-]+\.bcmap|standard_fonts\/[A-Za-z0-9._-]+\.(?:pfb|ttf))$/.test(pathname)) {
      sendText(res, 404, '页面不存在。');
      return;
    }
    await serveFile(req, res, pathname.slice(1));
    return;
  }

  const asset = pageAssets.get(pathname);
  if (asset) {
    const viewer = requireUser(req, res);
    if (!viewer) return;
    if (['operations.html', 'operations.css', 'operations.js'].includes(asset) && !MONITOR_ROLES.has(viewer.role)) {
      sendText(res, 403, '当前账户没有运维查看权限。');
      return;
    }
    await serveFile(req, res, asset, { inline: asset === 'index.html' });
    return;
  }

  sendText(res, 404, '页面不存在。');
}

const monitor = createMonitor();
const balance = createBalance();

const timer = setInterval(() => {
  try {
    monitor.sample();
  } catch {
    // keep the last snapshot
  }
}, 2000);
timer.unref?.();

const server = http.createServer((req, res) => {
  route(req, res).catch((error) => {
    console.error('entry-infinity:', String(error?.message ?? error));
    if (!res.headersSent) sendText(res, 500, '服务器内部错误。');
    else res.destroy();
  });
});
server.listen(PORT, HOST, () => {
  console.log(`entry-infinity: listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
