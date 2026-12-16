// ei-cli-bridge · 8096：把 doubao CLI 的 -p 流式输出转成 SSE（以 <user> 用户运行）
// 2.0：新增 model / effort 透传；Work 默认 ask_risky；限制请求体与 prompt 长度。
// 2.1：每个请求独立工作目录 + bwrap 沙箱；转发真实 tool_use/tool_result；产出独立存档与下载。
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const CLI_CWD = process.env.EI_CLI_CWD || (process.platform === 'win32' ? process.cwd() : '<user-home>');
const CLI_ENV = { ...process.env, HOME: CLI_CWD, TERM: 'dumb' };

const runCliOnce = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', ['-lc', 'exec "$@"', '_', CLI, ...args], {
      cwd: CLI_CWD,
      env: CLI_ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`CLI probe 超时（${timeoutMs}ms）`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 4 * 1024 * 1024) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 1024 * 1024) stderr = stderr.slice(0, 1024 * 1024);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else {
        const error = new Error(`CLI probe 退出码 ${code}`);
        error.code = code;
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      }
    });
  });

const PORT = Number(process.env.EI_CLI_PORT || 8096);
const CLI = process.env.EI_CLI_BIN || '<user-home>/.local/share/doubao_cli/app/current/doubao';
const TOKEN = process.env.EI_CLI_TOKEN || '';
const MAXQ = Number(process.env.EI_CLI_MAXQ || 12000);
const BODY_LIMIT = Number(process.env.EI_CLI_BODY_LIMIT || 512 * 1024);
const GATE = process.env.EI_GATE_URL || 'http://127.0.0.1:8095';
const GATE_WAIT_MS = Number(process.env.EI_GATE_WAIT_MS || 45000);
const BWRAP = process.env.EI_BWRAP || '/usr/bin/bwrap';
const JOB_ROOT = process.env.EI_CLI_JOB_ROOT || path.join(CLI_CWD, 'ei-jobs');
const JOB_TTL_MS = Number(process.env.EI_CLI_JOB_TTL_MS || 7 * 24 * 60 * 60 * 1000);
const MAX_ARTIFACTS = Number(process.env.EI_CLI_MAX_ARTIFACTS || 100);
const MAX_ARTIFACT_SIZE = Number(process.env.EI_CLI_MAX_ARTIFACT_BYTES || 50 * 1024 * 1024);

const log = (...a) => console.log(new Date().toISOString(), ...a);
const MAX_CONC = Number(process.env.EI_CLI_CONC || 2);
let ACTIVE = 0;
const WAIT = [];
const ACTIVE_JOBS = new Set();
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function gateRequest(path, method = 'GET') {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: 8095, path, method }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c.toString('utf8'); });
      res.on('end', () => {
        let data = {};
        try { data = JSON.parse(body); } catch {}
        resolve({ code: res.statusCode, data });
      });
    });
    req.on('error', (e) => resolve({ code: 0, data: { error: e.message } }));
    req.setTimeout(5000, () => { req.destroy(); resolve({ code: 0, data: { error: 'gate timeout' } }); });
    req.end();
  });
}
async function gateEnsure() {
  const r = await gateRequest('/gate/ensure?tenant=cli', 'POST');
  return { ok: r.code === 200, code: r.code, data: r.data };
}
async function gateWait(job) {
  const deadline = Date.now() + GATE_WAIT_MS;
  while (Date.now() < deadline) {
    const r = await gateRequest('/gate/job/' + encodeURIComponent(job));
    if (r.code === 200) return { ok: true };
    if (r.code === 410 || r.code === 404) return { ok: false, error: r.data.error || '排队任务失败' };
    await sleep(2000);
  }
  return { ok: false, error: 'agent-gate 排队超时' };
}

function readBody(req) {
  return new Promise((ok, no) => {
    let n = 0, b = [];
    req.on('data', (c) => { n += c.length; if (n > BODY_LIMIT) { req.destroy(); no(new Error('too large')); } b.push(c); });
    req.on('end', () => ok(Buffer.concat(b).toString('utf8')));
  });
}

const cleanArg = (value, max = 64) => {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, max);
};

const validJobId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
const newJobId = () => 'job_' + Date.now().toString(36) + '_' + crypto.randomBytes(6).toString('hex');

function resolveJobDir(jobId) {
  const dir = path.resolve(JOB_ROOT, jobId);
  if (!dir.startsWith(path.resolve(JOB_ROOT) + path.sep)) throw new Error('invalid job path');
  return dir;
}

async function ensureJob(jobId, meta) {
  const dir = resolveJobDir(jobId);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = {
    jobId,
    createdAt: meta.createdAt || new Date().toISOString(),
    model: meta.model || '',
    mode: meta.mode || 'chat',
    effort: meta.effort || '',
    promptChars: meta.promptChars || 0,
    sandbox: bwrapAvailable() ? 'bwrap:root-ro,home-rw,work-rw' : 'none',
    files: [],
  };
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  return dir;
}

function bwrapAvailable() {
  try { return fs.existsSync(BWRAP); } catch { return false; }
}

const MIME = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

async function collectFiles(dir) {
  const out = [];
  async function walk(current, depth) {
    if (depth > 6 || out.length >= MAX_ARTIFACTS) return;
    let entries;
    try { entries = await fsp.readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= MAX_ARTIFACTS) break;
      if (entry.name === 'manifest.json' || entry.name === '.DS_Store') continue;
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      let stat;
      try { stat = await fsp.stat(full); } catch { continue; }
      if (stat.size > MAX_ARTIFACT_SIZE) continue;
      out.push({ path: rel, size: stat.size, modifiedAt: stat.mtime.toISOString() });
    }
  }
  await walk(dir, 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

async function writeManifest(dir, meta, files) {
  const manifestPath = path.join(dir, 'manifest.json');
  let previous = {};
  try { previous = JSON.parse(await fsp.readFile(manifestPath, 'utf8')); } catch {}
  const manifest = {
    jobId: path.basename(dir),
    createdAt: previous.createdAt || meta.createdAt || new Date().toISOString(),
    completedAt: new Date().toISOString(),
    model: meta.model || previous.model || '',
    mode: meta.mode || previous.mode || 'chat',
    effort: meta.effort || previous.effort || '',
    promptChars: meta.promptChars || previous.promptChars || 0,
    sandbox: bwrapAvailable() ? 'bwrap:root-ro,home-rw,work-rw' : 'none',
    files,
  };
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

async function pruneJobs() {
  let entries;
  try { entries = await fsp.readdir(JOB_ROOT, { withFileTypes: true }); } catch { return; }
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const entry of entries) {
    if (!entry.isDirectory() || ACTIVE_JOBS.has(entry.name)) continue;
    const full = path.join(JOB_ROOT, entry.name);
    try {
      const stat = await fsp.stat(full);
      if (stat.mtimeMs < cutoff) await fsp.rm(full, { recursive: true, force: true });
    } catch {}
  }
}

function spawnCli(args, jobDir) {
  const env = { ...process.env, HOME: CLI_CWD, TERM: 'dumb', EI_CLI_SANDBOX: jobDir };
  if (bwrapAvailable()) {
    const bwrapArgs = [
      '--ro-bind', '/', '/',
      '--bind', CLI_CWD, CLI_CWD,
      '--chdir', jobDir,
      '--proc', '/proc',
      '--dev', '/dev',
      '--tmpfs', '/tmp',
      '--die-with-parent',
      '--setenv', 'HOME', CLI_CWD,
      '--setenv', 'TERM', 'dumb',
      '--setenv', 'EI_CLI_SANDBOX', jobDir,
      CLI, ...args,
    ];
    return spawn(BWRAP, bwrapArgs, { cwd: jobDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  return spawn(CLI, args, { cwd: jobDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
}

const toolText = (value) => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => item?.text || (typeof item === 'string' ? item : '')).join('\n');
  try { return JSON.stringify(value); } catch { return ''; }
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  log('req', req.method, url.pathname, 'tok-ok=' + (TOKEN ? req.headers['x-cli-token'] === TOKEN : 'no-token'));
  try {
    if (url.pathname === '/health') return json(res, 200, { ok: true, service: 'ei-cli-bridge', bin: CLI, jobRoot: JOB_ROOT });
    if (TOKEN && req.headers['x-cli-token'] !== TOKEN) return json(res, 403, { ok: false, error: 'bad token' });
    if (url.pathname === '/probe' && req.method === 'GET') {
      const started = Date.now();
      try {
        const { stdout: versionOut } = await runCliOnce(['--version'], 10_000);
        const { stdout: modelsOut } = await runCliOnce(['model', 'list', '--json'], 20_000);
        const parsed = JSON.parse(modelsOut.trim().split('\n').filter(Boolean).pop() || '{}');
        const models = Array.isArray(parsed?.result?.models) ? parsed.result.models : [];
        return json(res, 200, {
          ok: true,
          service: 'ei-cli-bridge',
          bin: CLI,
          version: versionOut.trim(),
          models,
          modelCount: models.length,
          transport: {
            streamingText: true,
            thinkingDelta: false,
            toolEvents: true,
            finalToolCalls: false,
          },
          sandbox: { bwrap: bwrapAvailable(), root: JOB_ROOT, ttlDays: Math.round(JOB_TTL_MS / 86400000) },
          checkedAt: new Date().toISOString(),
          elapsedMs: Date.now() - started,
        });
      } catch (error) {
        return json(res, 502, {
          ok: false,
          service: 'ei-cli-bridge',
          bin: CLI,
          error: error?.message || String(error),
          stderr: typeof error?.stderr === 'string' ? error.stderr.slice(0, 500) : '',
          code: error?.code || null,
          elapsedMs: Date.now() - started,
        });
      }
    }

    // 产物存档：独立 job 目录，按 jobId 查询/下载/打包。
    if (url.pathname.startsWith('/jobs/') && req.method === 'GET') {
      const parts = url.pathname.split('/').filter(Boolean);
      const jobId = parts[1] || '';
      if (!validJobId(jobId)) return json(res, 400, { ok: false, error: 'invalid job id' });
      let dir;
      try { dir = resolveJobDir(jobId); } catch { return json(res, 400, { ok: false, error: 'invalid job path' }); }
      try { await fsp.access(dir); } catch { return json(res, 404, { ok: false, error: 'job not found' }); }

      if (parts.length === 2) {
        let manifest;
        try { manifest = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8')); } catch {}
        const files = await collectFiles(dir);
        return json(res, 200, { ok: true, jobId, manifest: manifest || null, files });
      }
      if (parts.length === 3 && parts[2] === 'archive') {
        const archiveName = `${jobId}.tar.gz`;
        res.writeHead(200, {
          'content-type': 'application/gzip',
          'content-disposition': `attachment; filename="${archiveName}"`,
          'cache-control': 'no-store',
        });
        const tar = spawn('tar', ['-czf', '-', '-C', dir, '.'], { stdio: ['ignore', 'pipe', 'ignore'] });
        tar.stdout.pipe(res);
        tar.on('error', () => { if (!res.writableEnded) res.destroy(); });
        return;
      }
      if (parts.length === 3 && parts[2] === 'files') {
        const rel = url.searchParams.get('path') || '';
        const full = path.resolve(dir, rel);
        if (!full.startsWith(dir + path.sep)) return json(res, 400, { ok: false, error: 'invalid file path' });
        let stat;
        try { stat = await fsp.stat(full); } catch { return json(res, 404, { ok: false, error: 'file not found' }); }
        if (!stat.isFile()) return json(res, 400, { ok: false, error: 'not a file' });
        res.writeHead(200, {
          'content-type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
          'content-length': stat.size,
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(full))}`,
          'cache-control': 'no-store',
        });
        fs.createReadStream(full).pipe(res);
        return;
      }
      return json(res, 404, { ok: false, error: 'not found' });
    }

    if (url.pathname !== '/messages' || req.method !== 'POST') return json(res, 404, { ok: false });

    const body = JSON.parse(await readBody(req));
    const prompt = String(body.prompt || '').slice(0, MAXQ);
    if (!prompt) return json(res, 400, { ok: false, error: 'prompt 为空' });
    const mode = body.mode === 'work' ? 'work' : 'chat';
    const model = cleanArg(body.model);
    const effort = cleanArg(body.effort, 16);
    const jobId = validJobId(body.jobId) ? body.jobId : newJobId();
    const jobDir = await ensureJob(jobId, { model, mode, effort, promptChars: prompt.length });
    ACTIVE_JOBS.add(jobId);
    const args = ['-p', prompt, '--output-format', 'stream-json', '--permission-mode', 'ask_risky'];
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (body.sessionId) args.push('--resume', cleanArg(body.sessionId, 80));

    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const send = (o) => { if (!res.writableEnded) res.write('data: ' + JSON.stringify(o) + '\n\n'); };
    let doneSent = false;
    let finishing = false;
    const finish = async (o) => {
      if (doneSent || finishing) return;
      finishing = true;
      let files = [];
      try {
        files = await collectFiles(jobDir);
        await writeManifest(jobDir, { model, mode, effort, promptChars: prompt.length }, files);
        send({ type: 'artifacts', jobId, files, sandbox: bwrapAvailable() ? 'bwrap' : 'none' });
      } catch (error) {
        log('artifact scan failed', error?.message || error);
      }
      doneSent = true;
      ACTIVE_JOBS.delete(jobId);
      if (!res.writableEnded) {
        send({ ...o, jobId });
        res.end();
      }
    };

    const gate = await gateEnsure();
    if (!gate.ok) {
      if (gate.code === 403 && gate.data.job) {
        send({ type: 'queued', job: gate.data.job, ahead: 1, note: '内存池正在切换租户，排队中' });
        const ready = await gateWait(gate.data.job);
        if (!ready.ok) return finish({ type: 'error', error: ready.error });
      } else {
        return finish({ type: 'error', error: gate.data.error || ('agent-gate 启动失败 code=' + gate.code) });
      }
    }
    if (ACTIVE >= MAX_CONC) {
      const ahead = ACTIVE - MAX_CONC + WAIT.length + 1;
      log('queued', 'ahead=' + ahead);
      send({ type: 'queued', ahead, note: '服务器上已有任务在跑，排队中（2C2G 内存池限制）' });
      await new Promise((ok) => WAIT.push(ok));
    }
    ACTIVE += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      ACTIVE -= 1;
      const next = WAIT.shift();
      if (next) next();
    };

    const child = spawnCli(args, jobDir);
    log('spawn', bwrapAvailable() ? 'bwrap' : 'direct', CLI, 'job=' + jobId, 'mode=' + mode, 'model=' + (model || 'default'), 'effort=' + (effort || 'default'), 'promptChars=' + prompt.length);
    let finished = false;
    const timer = setTimeout(() => {
      if (!finishing) {
        send({ type: 'error', error: 'CLI 超时（180s）' });
        child.kill('SIGKILL');
        void finish({ type: 'error', error: 'CLI 超时（180s）' });
      }
    }, 180000);

    let buf = '', answer = '', sid = '';
    let toolEvents = 0;
    const emitToolUse = (block) => {
      if (!block || block.type !== 'tool_use' || !block.id || toolEvents >= 40) return;
      toolEvents += 1;
      send({
        type: 'tool_use',
        tool: {
          id: String(block.id).slice(0, 120),
          name: String(block.name || 'tool').slice(0, 80),
          input: String(JSON.stringify(block.input || {})).slice(0, 2000),
          status: 'running',
        },
      });
    };
    const emitToolResult = (block) => {
      if (!block || block.type !== 'tool_result' || !block.tool_use_id) return;
      send({
        type: 'tool_result',
        id: String(block.tool_use_id).slice(0, 120),
        isError: !!block.is_error,
        content: toolText(block.content).slice(0, 3000),
        status: block.is_error ? 'error' : 'done',
      });
    };
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('{')) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'system' && ev.session_id) { sid = ev.session_id; send({ type: 'session', sessionId: sid }); }
        else if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
          for (const block of ev.message.content) emitToolUse(block);
        } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
          for (const block of ev.message.content) emitToolResult(block);
        } else if (ev.type === 'stream_event' && ev.event?.type === 'content_block_delta' && ev.event.delta?.type === 'text_delta') {
          answer += ev.event.delta.text; send({ type: 'text', text: ev.event.delta.text });
        } else if (ev.type === 'result') {
          const text = ev.result?.content || ev.result?.text || '';
          if (text && !answer) { answer = text; send({ type: 'text', text }); }
          void finish({ type: 'done', sessionId: ev.session_id || sid, isError: !!ev.is_error, toolCallsTruncated: !!ev.tool_calls_truncated });
        } else if (ev.type === 'error') {
          void finish({ type: 'error', error: ev.error?.message || 'CLI 报错' });
        }
      }
    });
    child.stderr.on('data', (c) => { const s = c.toString(); if (s.includes('level=error') || s.includes('"level":"error"')) log('cli stderr', s.slice(0, 200)); });
    child.on('close', (code) => {
      clearTimeout(timer); finished = true; release(); log('cli exit', code, 'job=' + jobId, 'active=' + ACTIVE);
      void finish({ type: 'done', code });
    });
    child.on('error', (e) => {
      clearTimeout(timer); release(); log('spawn error', e.message);
      void finish({ type: 'error', error: '启动 CLI 失败: ' + e.message });
    });
    res.on('close', () => { if (!finished && !finishing) { log('client abort, kill child'); child.kill('SIGKILL'); } });
  } catch (e) {
    if (!res.headersSent) json(res, 500, { ok: false, error: e.message }); else res.end();
  }
});

server.listen(PORT, '127.0.0.1', () => log(`ei-cli-bridge on 127.0.0.1:${PORT} bin=${CLI} jobRoot=${JOB_ROOT} bwrap=${bwrapAvailable()}`));
void pruneJobs();
