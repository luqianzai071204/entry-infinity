// Chat Infinity v0.1 · same-origin DeepSeek proxy + static host.
// The browser never receives the DeepSeek key: it holds only the Entry Infinity
// session cookie, and this service injects the real key on the way to DeepSeek.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

const PORT = Number(process.env.PORT || 8097);
const DIST = path.resolve(process.env.CHAT_DIST || '<srv-dir>/chat-infinity/dist');
const LOGIN_PAGE = path.resolve(process.env.CHAT_LOGIN_PAGE || '<srv-dir>/chat-infinity/server/login.html');
const ENTRY_BASE = process.env.ENTRY_BASE_URL || 'http://127.0.0.1:8090';
const DEEPSEEK_BASE = (process.env.DEEPSEEK_BASE_URL || process.env.EI_DEEPSEEK_BASE || 'https://api.deepseek.com').replace(/\/+$/, '');
const DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY || process.env.EI_DEEPSEEK_API_KEY || '';
const MAX_BODY = Number(process.env.CHAT_MAX_BODY || 40 * 1024 * 1024);
const RATE_MAX = Number(process.env.CHAT_RATE_MAX || 60);
const RATE_WINDOW_MS = Number(process.env.CHAT_RATE_WINDOW_MS || 10 * 60 * 1000);
const REQUEST_TIMEOUT_MS = Number(process.env.CHAT_UPSTREAM_TIMEOUT_MS || 3600 * 1000);

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.map', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
]);

if (!DEEPSEEK_KEY) {
  console.error('chat-infinity: DEEPSEEK_API_KEY / EI_DEEPSEEK_API_KEY is missing');
  process.exit(1);
}

const rate = new Map();

function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function rateKey(req) {
  const cookie = String(req.headers.cookie || '');
  return crypto.createHash('sha256').update(`${clientIp(req)}|${cookie}`).digest('hex').slice(0, 24);
}

function takeRate(req) {
  const now = Date.now();
  const key = rateKey(req);
  const entry = rate.get(key);
  if (!entry || entry.reset <= now) {
    rate.set(key, { count: 1, reset: now + RATE_WINDOW_MS });
    return { ok: true, remaining: RATE_MAX - 1 };
  }
  if (entry.count >= RATE_MAX) {
    return { ok: false, remaining: 0, retryAfter: Math.ceil((entry.reset - now) / 1000) };
  }
  entry.count += 1;
  return { ok: true, remaining: RATE_MAX - entry.count };
}

function cleanupRate() {
  const now = Date.now();
  for (const [key, entry] of rate) {
    if (entry.reset <= now) rate.delete(key);
  }
  if (rate.size > 2000) rate.clear();
}

async function authenticated(req) {
  const cookie = req.headers.cookie;
  if (!cookie) return false;
  try {
    const response = await fetch(`${ENTRY_BASE}/api/session`, {
      headers: { cookie, accept: 'application/json' },
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.authenticated === true;
  } catch (error) {
    console.error('chat-infinity: auth check failed:', error?.message || error);
    return false;
  }
}

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const normalized = path.posix.normalize(decoded);
  if (!normalized.startsWith('/chat/')) return null;
  const relative = normalized.slice('/chat/'.length);
  if (!relative || relative.includes('\0')) return null;
  const full = path.resolve(DIST, relative);
  if (!full.startsWith(DIST + path.sep) && full !== DIST) return null;
  return full;
}

function sendFile(req, res, filePath, { noStore = false, inline = false } = {}) {
  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) {
      json(res, 404, { ok: false, error: '资源不存在' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME.get(ext) || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': noStore ? 'no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      ...(inline ? { 'Content-Disposition': 'inline' } : {}),
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });
}

function sendLogin(req, res) {
  fs.readFile(LOGIN_PAGE, 'utf8', (error, html) => {
    if (error) {
      json(res, 500, { ok: false, error: '登录页不可用' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? '' : html);
  });
}

async function readBody(req) {
  const length = Number(req.headers['content-length'] || 0);
  if (length > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const HOP_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'cookie',
  'authorization', 'x-api-key', 'content-length', 'accept-encoding',
]);

function upstreamHeaders(req, body, hasBody) {
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (HOP_HEADERS.has(name)) continue;
    if (Array.isArray(value)) headers[name] = value.join(', ');
    else if (value != null) headers[name] = String(value);
  }
  headers['x-api-key'] = DEEPSEEK_KEY;
  headers.authorization = `Bearer ${DEEPSEEK_KEY}`;
  headers['accept-encoding'] = 'identity';
  if (hasBody) headers['content-length'] = String(body.length);
  return headers;
}

async function proxy(req, res, targetPath, body) {
  const hasBody = body.length > 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClose);
  try {
    const target = `${DEEPSEEK_BASE}${targetPath}`;
    const upstream = await fetch(target, {
      method: req.method,
      headers: upstreamHeaders(req, body, hasBody),
      body: hasBody ? body : undefined,
      signal: controller.signal,
      redirect: 'error',
    });
    const responseHeaders = {};
    for (const [name, value] of upstream.headers) {
      if (name === 'transfer-encoding' || name === 'connection' || name === 'content-encoding' || name === 'content-length' || name === 'set-cookie') continue;
      responseHeaders[name] = value;
    }
    responseHeaders['cache-control'] = 'no-store';
    responseHeaders['x-content-type-options'] = 'nosniff';
    res.writeHead(upstream.status, responseHeaders);
    if (!upstream.body || req.method === 'HEAD') {
      res.end();
      return;
    }
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (error) {
    if (!res.headersSent) {
      const status = error?.name === 'AbortError' ? 504 : (error?.status || 502);
      json(res, status, { error: { message: status === 504 ? '上游请求超时' : '上游服务请求失败' } });
    } else {
      res.destroy();
    }
  } finally {
    clearTimeout(timer);
    res.off('close', onClose);
  }
}

async function route(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET,HEAD,POST,DELETE,OPTIONS', 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  if (pathname === '/health' || pathname === '/chat-api/health') {
    json(res, 200, {
      ok: true,
      service: 'chat-infinity',
      version: '0.1.0',
      auth: 'entry-session',
      upstream: DEEPSEEK_BASE,
      model: process.env.CHAT_MODEL || 'deepseek-flash',
    });
    return;
  }

  if (pathname === '/chat' || pathname === '/chat/') {
    const ok = await authenticated(req);
    if (!ok) { sendLogin(req, res); return; }
    sendFile(req, res, path.join(DIST, 'index.html'), { noStore: true, inline: true });
    return;
  }

  if (pathname === '/chat/login' || pathname === '/chat/login.html') {
    sendLogin(req, res);
    return;
  }

  if (pathname.startsWith('/chat/')) {
    const file = safePath(pathname);
    if (!file) { json(res, 404, { ok: false, error: '资源不存在' }); return; }
    sendFile(req, res, file, { noStore: pathname === '/chat/index.html' });
    return;
  }

  if (!pathname.startsWith('/chat-api/')) {
    json(res, 404, { ok: false, error: 'Not found' });
    return;
  }

  if (!(await authenticated(req))) {
    json(res, 401, { error: { message: '登录已过期，请重新登录 Chat Infinity' } }, {
      'WWW-Authenticate': 'Cookie realm="chat-infinity"',
    });
    return;
  }

  const targetPath = pathname.slice('/chat-api'.length) || '/';
  const allowed = targetPath === '/models'
    || targetPath.startsWith('/anthropic/v1/')
    || targetPath.startsWith('/v1/tools/');
  if (!allowed) {
    json(res, 404, { error: { message: '接口不存在' } });
    return;
  }

  if (req.method === 'POST') {
    const limit = takeRate(req);
    if (!limit.ok) {
      json(res, 429, { error: { message: '请求过于频繁，请稍后再试' } }, {
        'Retry-After': String(limit.retryAfter || 60),
      });
      return;
    }
  }

  let body = Buffer.alloc(0);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      body = await readBody(req);
    } catch (error) {
      json(res, error?.status || 400, { error: { message: error?.status === 413 ? '请求体过大' : '请求体读取失败' } });
      return;
    }
  }
  await proxy(req, res, targetPath, body);
}

const server = http.createServer((req, res) => {
  route(req, res).catch((error) => {
    console.error('chat-infinity: unhandled:', error?.message || error);
    if (!res.headersSent) json(res, 500, { ok: false, error: '服务器内部错误' });
    else res.destroy();
  });
});

setInterval(cleanupRate, 60_000).unref();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`chat-infinity v0.1 listening on http://127.0.0.1:${PORT}`);
  console.log(`dist=${DIST} upstream=${DEEPSEEK_BASE} auth=${ENTRY_BASE}/api/session`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
