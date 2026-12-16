#!/usr/bin/env node
'use strict';
/**
 * agent-gate · 单活跃租户 + FIFO 排队 + 静默 30 分钟回收
 * 以 desk 身份运行，只通过 NOPASSWD 入口 sudo -n /usr/local/sbin/svcctl 操作 unit。
 * /gate/dsh 同时承担 /harness/ 的鉴权代理（先问站点 dsh-auth，再仲裁租户）。
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import { execFile } from 'node:child_process';

const PORT = Number(process.env.AGENT_GATE_PORT || 8095);
const HOST = '127.0.0.1';
const SITE = { host: '127.0.0.1', port: 8090, path: '/api/internal/dsh-auth' };
const TICK = 15000;
const IDLE_MS = Number(process.env.AGENT_IDLE_SECONDS || 1800) * 1000;
const QUIET_MS = Number(process.env.AGENT_QUIET_SECONDS || 120) * 1000;
const MIN_HOLD_MS = Number(process.env.AGENT_MIN_HOLD_SECONDS || 60) * 1000;
const CPU_IDLE_RATE = Number(process.env.AGENT_CPU_RATE || 0.02);
const SLICE = 'agent.slice';
const UNITS = { dsh: 'dsh-web', cli: 'doubao-agent' };
// 谁可以被"静默 30 分钟"自动回收。cli 目前没有 gate 前置面，回收会直接打断对话。
const RECLAIM = { dsh: true, cli: process.env.AGENT_RECLAIM_CLI === '1' };

const state = {
  active: null, since: 0,
  lastTouch: { dsh: 0, cli: 0 },
  cpu: { dsh: 0, cli: 0 }, rate: { dsh: 0, cli: 0 },
  queue: [], jobs: new Map(), seq: 0,
};
const log = (...a) => console.log(new Date().toISOString(), ...a);

function run(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      const code = !err ? 0 : (typeof err.code === 'number' ? err.code : 1);
      resolve({ code, out: String(stdout || ''), err: String(stderr || '') });
    });
  });
}
const svcctl = (args, timeout) => run('sudo', ['-n', '/usr/local/sbin/svcctl', ...args], timeout);
const unitActive = async (t) => (await run('systemctl', ['is-active', '--quiet', UNITS[t]], 5000)).code === 0;

function siteAuth(cookie) {
  return new Promise((resolve) => {
    const r = http.request({ ...SITE, method: 'GET', headers: { cookie: cookie || '' } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    r.on('error', () => resolve(0));
    r.setTimeout(5000, () => { r.destroy(); resolve(0); });
    r.end();
  });
}

async function refreshCgroup(t) {
  const r = await run('systemctl', ['show', UNITS[t], '-p', 'ControlGroup', '--value'], 5000);
  const cg = r.out.trim();
  if (!cg) { state.rate[t] = 0; return; }
  try {
    const m = /usage_usec (\d+)/.exec(fs.readFileSync('/sys/fs/cgroup' + cg + '/cpu.stat', 'utf8'));
    if (!m) { state.rate[t] = 0; return; }
    const now = Number(m[1]);
    const prev = state.cpu[t];
    state.cpu[t] = now;
    state.rate[t] = prev > 0 && now >= prev ? (now - prev) / 1e6 / (TICK / 1000) : 0;
    if (state.rate[t] > CPU_IDLE_RATE) state.lastTouch[t] = Date.now();
  } catch { state.rate[t] = 0; }
}

function busy(t) {
  const now = Date.now();
  if (state.active === t && now - state.since < MIN_HOLD_MS) return true;
  if (now - state.lastTouch[t] < QUIET_MS) return true;
  return state.rate[t] > CPU_IDLE_RATE;
}

const queueFind = (t) => state.queue.find((j) => j.tenant === t);
function enqueue(t) {
  const old = queueFind(t);
  if (old) return old;
  const job = { id: `j${++state.seq}`, tenant: t, at: Date.now(), tries: 0, state: 'queued' };
  state.queue.push(job);
  state.jobs.set(job.id, job);
  log(`enqueue ${job.id} tenant=${t}`);
  return job;
}

async function waitReady(t, ms = 40000) {
  if (t !== 'dsh') return true;
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const up = await new Promise((res) => {
      const s = net.connect(3000, '127.0.0.1');
      s.once('connect', () => { s.destroy(); res(true); });
      s.once('error', () => { s.destroy(); res(false); });
      s.setTimeout(1000, () => { s.destroy(); res(false); });
    });
    if (up) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function startTenant(t, { force = false } = {}) {
  const args = force ? ['up', t, '--force', '--wait', '0'] : ['up', t, '--wait', '0'];
  const r = await svcctl(args, 60000);
  if (r.code === 0) {
    state.active = t; state.since = Date.now(); state.lastTouch[t] = Date.now();
    await waitReady(t);
    return { ok: true };
  }
  if (r.code === 75) return { ok: false, busyOther: true, code: 75 };
  log(`start ${t} failed code=${r.code} ${r.err.trim()}`);
  return { ok: false, code: r.code || 1 };
}

async function stopTenant(t) {
  await svcctl(['down', t], 30000);
  if (state.active === t) state.active = null;
  log(`stop ${t}`);
}

const poolCurrent = () => { try { return Number(fs.readFileSync(`/sys/fs/cgroup/${SLICE}/memory.current`, 'utf8').trim()); } catch { return 0; } };

async function tick() {
  await refreshCgroup('dsh');
  await refreshCgroup('cli');
  const now = Date.now();
  // 外部 systemctl stop / 崩溃后，gate 不能继续把已消失的 unit 当作 active
  if (state.active && !(await unitActive(state.active))) {
    log(`active ${state.active} disappeared`);
    state.active = null;
    state.since = 0;
  }
  if (state.active) {
    const t = state.active;
    // cli 目前没有前置鉴权面，自动回收会打断进行中的对话 → 默认只回收 dsh
    if (RECLAIM[t] && !busy(t) && now - state.lastTouch[t] > IDLE_MS) await stopTenant(t);
  }
  const next = state.queue[0];
  if (next) {
    if (!state.active) {
      next.state = 'starting';
      const r = await startTenant(next.tenant);
      if (r.ok) { state.queue.shift(); next.state = 'ready'; log(`job ${next.id} ready`); }
      else if (r.busyOther) { next.state = 'queued'; next.tries++; }
      else { state.queue.shift(); next.state = 'failed'; next.error = `code ${r.code}`; }
    } else if (state.active !== next.tenant && !busy(state.active) && now - state.lastTouch[state.active] > IDLE_MS) {
      next.state = 'starting';
      const r = await startTenant(next.tenant, { force: true });
      if (r.ok) { state.queue.shift(); next.state = 'ready'; log(`job ${next.id} ready (rotation)`); }
      else if (r.busyOther) { next.state = 'queued'; next.tries++; if (next.tries > 60) { state.queue.shift(); next.state = 'failed'; } }
      else { state.queue.shift(); next.state = 'failed'; next.error = `code ${r.code}`; }
    }
  } else if (!state.active) {
    for (const t of ['dsh', 'cli']) {
      if (await unitActive(t)) { state.active = t; state.since = now; state.lastTouch[t] = now; break; }
    }
  }
  if (state.active) {
    const other = state.active === 'dsh' ? 'cli' : 'dsh';
    if (await unitActive(other)) await stopTenant(other);
  }
}

function json(res, code, obj, extra = {}) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(obj, null, 2));
}
function tokenOk(req) {
  let want = '';
  try { want = fs.readFileSync('/etc/agent-gate/token', 'utf8').trim(); } catch { return true; }
  return (req.headers['x-gate-token'] || '') === want;
}

async function ensure(t, res, meta = null, extra = {}) {
  // 只有"真在工作"的请求才刷新静默计时，也只由它们冷启动：
  // 写操作（POST/PUT/…）与页面导航本身；纯 GET 轮询、WebSocket 连接不算。
  // 这样遗留标签页的 11s 轮询/wss 重连不会把 600MB 租户拉起，用户重开页面才唤醒。
  const isWork = !meta || meta.method !== 'GET' ||
    meta.uri === '/harness' || meta.uri === '/harness/' || meta.uri === '/harness/index.html';
  if (isWork) state.lastTouch[t] = Date.now();
  if (state.active === t) return json(res, 200, { ok: true, active: t }, extra);
  if (!isWork) {
    // 非真请求：无论当前有没有别的租户，都只放行、不排队、不冷启动。
    // 否则一个遗留标签页的 11s 轮询会把 dsh 塞进队列，等 cli 空闲后把 cli 顶掉。
    return json(res, 200, { ok: true, cold: true, active: state.active }, extra);
  }
  const pending = queueFind(t);
  if (pending) return json(res, 403, { ok: false, queued: true, job: pending.id }, { ...extra, 'x-gate-job': pending.id });
  if (state.active && busy(state.active)) {
    const job = enqueue(t);
    return json(res, 403, { ok: false, queued: true, busy: state.active, job: job.id }, { ...extra, 'x-gate-job': job.id });
  }
  log(`cold-start ${t} by uri=${meta && meta.uri} method=${meta && meta.method || 'gate'} isWork=${meta ? isWork : 'n/a'} upgrade=${meta && meta.upgrade} active=${state.active}`);
  const r = await startTenant(t, { force: Boolean(state.active && !busy(state.active)) });
  if (r.ok) return json(res, 200, { ok: true, active: t }, extra);
  if (r.busyOther) {
    const job = enqueue(t);
    return json(res, 403, { ok: false, queued: true, job: job.id }, { ...extra, 'x-gate-job': job.id });
  }
  return json(res, 503, { ok: false, error: 'start failed' }, extra);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (!tokenOk(req)) return json(res, 403, { ok: false, error: 'bad token' });
  try {
    if (url.pathname === '/gate/status') {
      return json(res, 200, {
        active: state.active,
        since: state.active ? new Date(state.since).toISOString() : null,
        busy: { dsh: busy('dsh'), cli: busy('cli') },
        cpuRate: state.rate,
        idleSeconds: Math.round(IDLE_MS / 1000),
        queue: state.queue.map((j) => ({ id: j.id, tenant: j.tenant, at: new Date(j.at).toISOString() })),
        poolBytes: poolCurrent(),
        units: { dsh: await unitActive('dsh'), cli: await unitActive('cli') },
        debug: {
          now: new Date().toISOString(),
          lastTouch: { dsh: Math.round((Date.now() - state.lastTouch.dsh) / 1000), cli: Math.round((Date.now() - state.lastTouch.cli) / 1000) },
          held: state.active ? Math.round((Date.now() - state.since) / 1000) : null,
          idleSeconds: Math.round(IDLE_MS / 1000),
          quietSeconds: Math.round(QUIET_MS / 1000),
        },
      });
    }
    if (url.pathname === '/gate/dsh') {
      const code = await siteAuth(req.headers.cookie);
      if (code !== 204) return json(res, 401, { ok: false, error: 'unauthenticated' });
      return ensure('dsh', res, {
        method: String(req.headers['x-orig-method'] || req.method || 'GET').toUpperCase(),
        upgrade: req.headers['x-orig-upgrade'] || '',
        uri: String(req.headers['x-orig-uri'] || ''),
      });
    }
    if (url.pathname.startsWith('/gate/job/')) {
      const job = state.jobs.get(url.pathname.split('/').pop());
      if (!job) return json(res, 404, { ok: false, error: 'no such job' });
      return json(res, job.state === 'ready' ? 200 : job.state === 'failed' ? 410 : 202, job);
    }
    if (url.pathname === '/gate/ensure') {
      const t = url.searchParams.get('tenant');
      if (!UNITS[t]) return json(res, 400, { ok: false, error: 'tenant?dsh|cli' });
      return ensure(t, res);
    }
    if (url.pathname === '/gate/force' && req.method === 'POST') {
      const t = url.searchParams.get('tenant');
      if (!UNITS[t]) return json(res, 400, { ok: false });
      const r = await startTenant(t, { force: true });
      return json(res, r.ok ? 200 : 503, r);
    }
    if (url.pathname === '/gate/release' && req.method === 'POST') {
      const t = url.searchParams.get('tenant');
      if (!UNITS[t]) return json(res, 400, { ok: false });
      if (state.active === t) await stopTenant(t);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    log('handler error', e.message);
    return json(res, 500, { ok: false, error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  log(`agent-gate on ${HOST}:${PORT} idle=${IDLE_MS / 1000}s quiet=${QUIET_MS / 1000}s`);
  tick().catch((e) => log('tick error', e.message));
  setInterval(() => tick().catch((e) => log('tick error', e.message)), TICK);
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { log('shutdown'); server.close(() => process.exit(0)); });
