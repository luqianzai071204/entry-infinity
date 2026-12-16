// Entry Infinity · DSH Web host plugin
//
// Serves a read-only server console at /entry-infinity on the DSH Web origin.
// Authentication reuses the DSH browser session: every request passes through
// the Connection service's Host/Origin fence before any data is read.
//
// No shell is executed, no file is written, and no third-party service is
// contacted except the fixed TCP latency targets below.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'entry-infinity';

const ROUTE = '/entry-infinity';
const PLUGIN_VERSION = 3;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SAMPLE_MS = 2000;
const MAX_PROCESSES = 10;
const HISTORY_POINTS = 60;
const LATENCY_TTL_MS = 30_000;
const CLOCK_TICKS = 100;
const PAGE_SIZE = 4096;
const MAX_BODY_BYTES = 1024;
const BALANCE_TTL_MS = 60_000;
const BALANCE_TIMEOUT_MS = 8_000;
const LOW_BALANCE_CNY = 10;

const ASSETS = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/style.css', { file: 'style.css', type: 'text/css; charset=utf-8' }],
  ['/workspace.js', { file: 'workspace.js', type: 'text/javascript; charset=utf-8' }],
  ['/workspace.css', { file: 'workspace.css', type: 'text/css; charset=utf-8' }],
  ['/initial-theme.css', { file: 'initial-theme.css', type: 'text/css; charset=utf-8' }],
  ['/light.css', { file: 'light.css', type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
  ['/favicon.ico', { file: 'favicon.svg', type: 'image/svg+xml' }],
]);

const CSP = [
  "default-src 'none'",
  // The uploaded original page intentionally contains inline bootstrap CSS/JS.
  // Keep the original artifact intact; the same-origin route still blocks network,
  // frames, forms, and arbitrary external script/style sources.
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

const LATENCY_TARGETS = [
  { id: 'alidns', label: '公共 DNS（阿里）', host: '223.5.5.5', port: 443 },
  { id: 'deepseek', label: 'DeepSeek API', host: 'api.deepseek.com', port: 443 },
  { id: 'github', label: 'GitHub', host: 'github.com', port: 443 },
];

/* ------------------------------------------------------------------ */
/* 采样                                                                */
/* ------------------------------------------------------------------ */

function readCpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function readMemory() {
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    const value = (key) => {
      const match = text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'));
      return match ? Number(match[1]) * 1024 : null;
    };
    const total = value('MemTotal');
    const available = value('MemAvailable');
    if (Number.isFinite(total) && Number.isFinite(available) && total > 0) {
      const used = Math.max(0, total - available);
      return {
        totalBytes: total,
        availableBytes: available,
        usedBytes: used,
        percent: (used / total) * 100,
      };
    }
  } catch {
    // 回退到 Node 的近似值
  }
  const total = os.totalmem();
  const free = os.freemem();
  const used = Math.max(0, total - free);
  return {
    totalBytes: total,
    availableBytes: free,
    usedBytes: used,
    percent: total > 0 ? (used / total) * 100 : null,
  };
}

function readDisk() {
  try {
    const stats = fs.statfsSync('/');
    const total = stats.blocks * stats.bsize;
    const free = stats.bavail * stats.bsize;
    const used = Math.max(0, total - free);
    return {
      totalBytes: total,
      usedBytes: used,
      availableBytes: free,
      percent: total > 0 ? (used / total) * 100 : null,
    };
  } catch {
    return null;
  }
}

function readNetworkCounters() {
  try {
    const text = fs.readFileSync('/proc/net/dev', 'utf8');
    const interfaces = [];
    let rxBytes = 0;
    let txBytes = 0;

    for (const line of text.split('\n').slice(2)) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const iface = line.slice(0, colon).trim();
      if (!iface || iface === 'lo') continue;
      const fields = line.slice(colon + 1).trim().split(/\s+/).map(Number);
      const rx = Number(fields[0]);
      const tx = Number(fields[8]);
      if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
      interfaces.push({ name: iface, rxBytes: rx, txBytes: tx });
      rxBytes += rx;
      txBytes += tx;
    }

    return { rxBytes, txBytes, interfaces };
  } catch {
    return { rxBytes: 0, txBytes: 0, interfaces: [] };
  }
}

function readProcesses(previous, elapsedMs) {
  const next = new Map();
  const rows = [];
  const seconds = Math.max(elapsedMs, 1) / 1000;

  let entries;
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return { rows: [], count: 0, next };
  }

  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;

    let stat;
    try {
      stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
    } catch {
      continue;
    }

    const open = stat.indexOf('(');
    const close = stat.lastIndexOf(')');
    if (open < 0 || close < 0) continue;

    const processName = stat.slice(open + 1, close);
    const fields = stat.slice(close + 2).split(' ');
    const ticks = Number(fields[11]) + Number(fields[12]);
    const rssPages = Number(fields[21]);
    if (!Number.isFinite(ticks)) continue;

    next.set(entry, ticks);

    const before = previous.get(entry);
    const cpu = before === undefined
      ? 0
      : Math.max(0, ((ticks - before) / (seconds * CLOCK_TICKS)) * 100);

    rows.push({
      pid: Number(entry),
      name: processName,
      cpu,
      rssBytes: Number.isFinite(rssPages) ? rssPages * PAGE_SIZE : null,
    });
  }

  rows.sort((a, b) => b.cpu - a.cpu);
  return { rows: rows.slice(0, MAX_PROCESSES), count: rows.length, next };
}

function probeLatency(target, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    let socket;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (socket) socket.destroy();
      resolve(value);
    };

    try {
      socket = net.connect({ host: target.host, port: target.port });
    } catch {
      finish(null);
      return;
    }

    socket.setTimeout(timeoutMs, () => finish(null));
    socket.once('connect', () => {
      const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
      finish(Math.max(1, Math.round(elapsed)));
    });
    socket.once('error', () => finish(null));
  });
}

/* ------------------------------------------------------------------ */
/* 页面与接口                                                          */
/* ------------------------------------------------------------------ */


/**
 * 宽容处理复制/输入产生的杂字符：首尾空白、中文标点、零宽字符、
 * 重复斜杠和尾斜杠。返回以 / 开头的路径。
 */
function normalizeRelative(raw) {
  let value = raw;
  try {
    value = decodeURIComponent(value);
  } catch {
    // 保留原始编码
  }
  value = value.replace(/[\u200B-\u200D\uFEFF]/g, '');
  value = value.replace(/^\s+/, '').replace(/\s+$/, '');
  value = value.replace(/[。，、！？；：'"”’]+$/u, '');
  value = value.replace(/\/{2,}/g, '/');
  if (value.length > 1) value = value.replace(/\/+$/u, '');
  if (!value.startsWith('/')) value = `/${value}`;
  return value === '' ? '/' : value;
}

function wantsHtml(req) {
  return String(req.headers.accept ?? '').includes('text/html');
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
}

function respondText(res, status, message) {
  const body = Buffer.from(message, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function respondJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  securityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * DeepSeek 账户余额只读查询。密钥留在 Host 进程里，浏览器只拿到金额。
 * 复用已经存在的 DEEPSEEK_API_KEY 凭据；没有密钥时明确返回未配置。
 */
export function createBalance() {
  let cache = null;
  let inFlight = null;

  async function read(force = false) {
    if (!force && cache && Date.now() - cache.at < BALANCE_TTL_MS) return cache.value;
    if (inFlight) return inFlight;

    const key = process.env.DEEPSEEK_API_KEY;
    if (!key) {
      return { ok: false, code: 'NO_KEY', at: new Date().toISOString(), threshold: LOW_BALANCE_CNY };
    }

    inFlight = (async () => {
      try {
        const response = await fetch('https://api.deepseek.com/user/balance', {
          headers: {
            Authorization: `Bearer ${key}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(BALANCE_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const payload = await response.json();
        const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : [];
        const info = infos.find((item) => item?.currency === 'CNY') ?? infos[0] ?? null;
        const total = Number(info?.total_balance);
        if (!Number.isFinite(total)) throw new Error('余额字段缺失');

        const value = {
          ok: true,
          at: new Date().toISOString(),
          available: payload?.is_available !== false,
          currency: String(info?.currency ?? 'CNY'),
          total,
          granted: Number(info?.granted_balance) || 0,
          toppedUp: Number(info?.topped_up_balance) || 0,
          threshold: LOW_BALANCE_CNY,
          low: total < LOW_BALANCE_CNY,
        };
        cache = { at: Date.now(), value };
        return value;
      } catch (error) {
        const value = {
          ok: false,
          code: 'QUERY_FAILED',
          at: new Date().toISOString(),
          threshold: LOW_BALANCE_CNY,
          error: String(error?.message ?? error).slice(0, 160),
        };
        cache = { at: Date.now(), value };
        return value;
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  return { read };
}

async function serveAsset(res, asset, method) {
  let body;
  try {
    body = await fsp.readFile(path.join(PUBLIC_DIR, asset.file));
  } catch {
    respondText(res, 404, '资源不存在。');
    return;
  }

  securityHeaders(res);
  res.setHeader('X-Entry-Infinity-Version', String(PLUGIN_VERSION));
  res.writeHead(200, {
    'Content-Type': asset.type,
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': CSP,
  });
  res.end(method === 'HEAD' ? undefined : body);
}

/**
 * Re-use the DSH browser session. The Connection service owns the Host and
 * Origin fence and the signed session cookie, so this route inherits exactly
 * the same audience as the rest of the Web GUI.
 */
function authorized(ctx, req, res) {
  const connection = ctx.get('connection');
  if (!connection || typeof connection.requestRejection !== 'function') {
    respondText(res, 503, '控制台暂不可用：DSH 连接服务尚未就绪。');
    return false;
  }

  const rejection = connection.requestRejection(req);
  if (rejection) {
    respondText(res, rejection, rejection === 401
      ? '需要先登录 DSH。刷新 DSH 页面后重新打开此控制台。'
      : '请求未通过 DSH 的同源校验。');
    return false;
  }

  if (req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = null;
      }
      if (!originHost || originHost !== req.headers.host) {
        respondText(res, 403, '跨站请求已拒绝。');
        return false;
      }
    }
  }

  return true;
}

export function createMonitor() {
  const bootedAt = new Date(Date.now() - os.uptime() * 1000).toISOString();

  let previousCpu = readCpuTimes();
  let previousNetwork = readNetworkCounters();
  let previousNetworkAt = Date.now();
  let previousProcesses = new Map();

  const stats = {
    cpu: null,
    cpuHistory: [],
    processRows: [],
    processCount: 0,
    network: { rxBps: 0, txBps: 0, interfaces: [] },
    latency: { at: null, results: [] },
    sampledAt: new Date().toISOString(),
  };

  let latencyInFlight = null;
  let latencyAt = 0;

  function sample() {
    const now = Date.now();

    // CPU
    const cpu = readCpuTimes();
    const totalDelta = cpu.total - previousCpu.total;
    const idleDelta = cpu.idle - previousCpu.idle;
    if (totalDelta > 0) {
      stats.cpu = Math.min(100, Math.max(0, (1 - idleDelta / totalDelta) * 100));
      stats.cpuHistory.push({ t: now, v: Math.round(stats.cpu * 10) / 10 });
      if (stats.cpuHistory.length > HISTORY_POINTS) stats.cpuHistory.shift();
    }
    previousCpu = cpu;

    // 进程
    const processes = readProcesses(previousProcesses, now - previousNetworkAt);
    previousProcesses = processes.next;
    stats.processRows = processes.rows;
    stats.processCount = processes.count;

    // 网络
    const network = readNetworkCounters();
    const elapsed = Math.max(now - previousNetworkAt, 1) / 1000;
    stats.network = {
      rxBps: Math.max(0, (network.rxBytes - previousNetwork.rxBytes) / elapsed),
      txBps: Math.max(0, (network.txBytes - previousNetwork.txBytes) / elapsed),
      interfaces: network.interfaces.map((iface) => {
        const before = previousNetwork.interfaces.find((item) => item.name === iface.name);
        return {
          name: iface.name,
          rxBytes: iface.rxBytes,
          txBytes: iface.txBytes,
          rxBps: before ? Math.max(0, (iface.rxBytes - before.rxBytes) / elapsed) : 0,
          txBps: before ? Math.max(0, (iface.txBytes - before.txBytes) / elapsed) : 0,
        };
      })
        .sort((a, b) => (b.rxBps + b.txBps) - (a.rxBps + a.txBps))
        .slice(0, 8),
    };
    previousNetwork = network;
    previousNetworkAt = now;
    stats.sampledAt = new Date(now).toISOString();

    // 延迟探测在后台刷新，失败不影响采样
    if (now - latencyAt > LATENCY_TTL_MS && latencyInFlight === null) {
      refreshLatency().catch(() => { /* 结果为空即可 */ });
    }
  }

  function refreshLatency(force = false) {
    if (latencyInFlight) return latencyInFlight;
    if (!force && Date.now() - latencyAt < 5000) return Promise.resolve(stats.latency);

    latencyInFlight = (async () => {
      const results = await Promise.all(LATENCY_TARGETS.map(async (target) => ({
        id: target.id,
        label: target.label,
        host: target.host,
        port: target.port,
        ms: await probeLatency(target),
      })));

      stats.latency = { at: new Date().toISOString(), results };
      latencyAt = Date.now();
      return stats.latency;
    })().finally(() => {
      latencyInFlight = null;
    });

    return latencyInFlight;
  }

  sample();
  refreshLatency().catch(() => {});

  function snapshot() {
    return {
      pluginVersion: PLUGIN_VERSION,
      sampledAt: stats.sampledAt,
      uptimeSeconds: os.uptime(),
      loadAverage: os.loadavg(),
      cpu: {
        percent: stats.cpu,
        cores: os.cpus().length,
        history: stats.cpuHistory,
      },
      memory: readMemory(),
      disk: readDisk(),
      network: stats.network,
      latency: stats.latency,
      processes: stats.processRows,
      processCount: stats.processCount,
      host: {
        hostname: os.hostname(),
        platform: os.type(),
        release: os.release(),
        arch: os.arch(),
        node: process.version,
        bootedAt,
      },
    };
  }

  return { sample, snapshot, refreshLatency };
}

/* ------------------------------------------------------------------ */
/* 插件入口                                                            */
/* ------------------------------------------------------------------ */

export function apply(ctx) {
  const monitor = createMonitor();
  const balance = createBalance();

  ctx.effect(() => {
    const timer = setInterval(() => {
      try {
        monitor.sample();
      } catch {
        // 采样失败时保留上一份数据，不让异常逃逸到进程
      }
    }, SAMPLE_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, 'entry-infinity: sampler');

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: ROUTE,
      handler: async (req, res) => {
        try {
          if (!authorized(ctx, req, res)) return;

          const pathname = new URL(req.url ?? '/', 'http://entry-infinity.local').pathname;

          if (pathname === ROUTE) {
            res.writeHead(308, { Location: `${ROUTE}/`, 'Cache-Control': 'no-store' });
            res.end();
            return;
          }

          const relative = normalizeRelative(pathname.slice(ROUTE.length) || '/');

          if (relative === '/api/overview') {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              respondText(res, 405, '只支持 GET。');
              return;
            }
            const body = Buffer.from(JSON.stringify(monitor.snapshot()), 'utf8');
            securityHeaders(res);
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': body.length,
              'Cache-Control': 'no-store',
            });
            res.end(req.method === 'HEAD' ? undefined : body);
            return;
          }

          if (relative === '/api/balance') {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              respondText(res, 405, '只支持 GET。');
              return;
            }
            const force = new URL(req.url ?? '/', 'http://entry-infinity.local').searchParams.get('refresh') === '1';
            const value = await balance.read(force);
            if (req.method === 'HEAD') {
              securityHeaders(res);
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
              res.end();
              return;
            }
            respondJson(res, 200, value);
            return;
          }

          if (relative === '/api/network') {
            if (req.method !== 'POST') {
              respondText(res, 405, '只支持 POST。');
              return;
            }

            let received = 0;
            req.on('data', (chunk) => {
              received += chunk.length;
              if (received > MAX_BODY_BYTES) req.destroy();
            });
            req.on('end', () => { /* 探测器不接受任何指令参数 */ });

            const latency = await monitor.refreshLatency(true);
            respondJson(res, 200, latency);
            return;
          }

          let asset = ASSETS.get(relative);
          if (!asset && wantsHtml(req) && !path.extname(relative)) {
            // 浏览器导航到 /entry-infinity 下的任意路径时都回到控制台
            asset = ASSETS.get('/');
          }
          if (!asset) {
            const shown = relative.slice(0, 160);
            respondText(res, 404, `页面不存在：${shown}`);
            return;
          }

          if (req.method !== 'GET' && req.method !== 'HEAD') {
            respondText(res, 405, '只支持 GET。');
            return;
          }

          await serveAsset(res, asset, req.method);
        } catch (error) {
          ctx.logger?.warn?.(`entry-infinity: ${String(error?.message ?? error)}`);
          if (!res.headersSent) {
            respondText(res, 500, '控制台读取失败。');
          } else {
            res.destroy();
          }
        }
      },
    }), 'entry-infinity: console route');
  });
}
