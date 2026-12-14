// ei-chat · /chatapp/api 后端（8094）
// 单文件、零依赖：鉴权复用站点 cookie，上游走 DeepSeek Anthropic 兼容口，自己再把事件压成极简 SSE。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const PORT = Number(process.env.EI_CHAT_PORT || 8094);
const HOST = process.env.EI_CHAT_HOST || '127.0.0.1';
const SITE = process.env.EI_CHAT_SITE || 'http://127.0.0.1:8090';
const UPSTREAM = process.env.EI_CHAT_UPSTREAM || 'https://api.deepseek.com';
const KEY = process.env.DEEPSEEK_API_KEY || '';
const SMOKE = process.env.EI_CHAT_SMOKE || '';
const CLI = process.env.EI_CHAT_CLI || '';
const CLI_TOKEN = process.env.EI_CHAT_CLI_TOKEN || '';
const TTS = process.env.EI_TTS || '';
const TTS_TOKEN = process.env.EI_TTS_TOKEN || '';
const SEARCH = process.env.EI_SEARCH_URL || '';
const ARCHIVE_ROOT = process.env.EI_ARCHIVE_ROOT || '<home>/Documents/archives/chatgpt/library';
const ARCHIVE_DB = path.join(ARCHIVE_ROOT, '_search/library.sqlite');
const ARCHIVE_INBOX = process.env.EI_ARCHIVE_INBOX || '<srv-dir>/_inbox';
const ARCHIVE_ROLES = (process.env.EI_ARCHIVE_ROLES || 'owner,admin').split(',');
const MAX_BODY = 256 * 1024;
const MAX_UPLOAD = 12 * 1024 * 1024;
const MAX_MSG = 80;
const MAX_TEXT = 32000;

const MODELS = [
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', desc: '1M 上下文，适合推理与长文', kind: 'ds', thinking: true },
  { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', desc: '低延迟，支持图片输入', kind: 'ds', thinking: true },
  { id: 'doubao-cli', name: '豆包 CLI', desc: '后台单任务 · Work 模式', kind: 'cli', ready: false }
];

const log = (...a) => console.log(new Date().toISOString(), ...a);

function json(res, code, obj, extra = {}) {
  const body = JSON.stringify(obj);
  const status = Number.isInteger(code) && code >= 200 && code <= 599 ? code : 500;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extra
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0, chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('请求体过大'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 站点 /api/internal/whoami：只认本机，成功时 body 就是 {ok,username,role}
function whoami(cookie) {
  return new Promise((resolve) => {
    const req = http.request(
      SITE + '/api/internal/whoami',
      { method: 'GET', headers: { cookie: cookie || '' }, timeout: 4000 },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve(null);
          try {
            const b = JSON.parse(data);
            resolve(b && b.username ? b : null);
          } catch { resolve(null); }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end();
  });
}

const MODE_PROMPT = {
  chat: '你是 Entry Infinity 的助手，当前是只读模式：可以阅读、检索、解释，但不要声称自己改动了服务器上的任何文件或配置；需要变更时，明确说明"这需要切到 Work 模式"。回答用中文，简洁，必要时给代码块。',
  work: '你是 Entry Infinity 的运维助手，当前是工作模式：可以给出可执行的命令与文件改动方案。涉及删除、重启服务、改 nginx、动系统目录时，先列出影响面再让用户确认。回答用中文，命令用代码块。'
};

function toUpstream(body, user) {
  const messages = (body.messages || []).slice(-MAX_MSG).map((m) => {
    const text = String(m.text || '').slice(0, MAX_TEXT);
    return {
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: [{ type: 'text', text }]
    };
  });
  if (!messages.length) throw Object.assign(new Error('没有消息'), { code: 400 });
  const model = MODELS.find((x) => x.id === body.model) || MODELS[0];
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  let system = MODE_PROMPT[body.mode === 'work' ? 'work' : 'chat'];
  let sources = [];
  if (body.archive && lastUser) {
    const ctx = archiveContext(lastUser.content[0].text, body.mode);
    if (ctx.block) system += ctx.block;
    sources = ctx.sources;
  }
  // 思考度：off/low/high/max → thinking budget（off 必须显式 disabled，否则上游默认开思考）
  const budgets = { off: 0, low: 1024, high: 4096, max: 6000 };
  const effort = String(body.effort || 'low');
  const budget = budgets[effort] ?? 1024;
  const maxTokens = Math.min(8192, Math.max(Number(body.maxTokens) || 2048, budget + 1536));
  const payload = {
    model: model.id,
    max_tokens: maxTokens,
    system,
    messages,
    stream: true
  };
  if (model.thinking) {
    payload.thinking = budget > 0
      ? { type: 'enabled', budget_tokens: budget }
      : { type: 'disabled' };
  }
  return { payload, model, sources };
}

async function streamMessages(req, res, user, body) {
  const { payload, model, sources } = toUpstream(body, user);
  // 用户点"停止"时把上游也掐掉，别让它继续烧 token
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 300000);
  let clientGone = false;
  const onClose = () => { if (!res.writableEnded) { clientGone = true; ctrl.abort(); } };
  res.on('close', onClose);

  let upstream;
  try {
    upstream = await fetch(UPSTREAM + '/anthropic/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': KEY,
        'content-type': 'application/json',
        accept: 'text/event-stream'
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
  } catch (e) {
    clearTimeout(timer); res.off('close', onClose);
    if (clientGone) { log('client aborted before headers'); return; }
    log('upstream fetch fail', e.message);
    return json(res, 502, { ok: false, error: '上游连接失败：' + e.message });
  }

  if (!upstream.ok || !upstream.body) {
    clearTimeout(timer); res.off('close', onClose);
    const text = await upstream.text().catch(() => '');
    let msg = text;
    try { msg = JSON.parse(text).error?.message || text; } catch {}
    log('upstream fail', upstream.status, msg.slice(0, 120));
    json(res, 502, { ok: false, error: '上游模型返回错误：' + String(msg).slice(0, 200) });
    return;
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
    connection: 'keep-alive'
  });
  const send = (obj) => { if (!res.writableEnded) res.write('data: ' + JSON.stringify(obj) + '\n\n'); };
  send({ type: 'start', model: model.id, user: user.username });
  if (sources.length) send({ type: 'sources', sources });

  const decoder = new TextDecoder();
  let buf = '';
  let stopped = false;
  let usage = null;
  let usageSent = false;
  try {
    for await (const chunk of upstream.body) {
      buf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') continue;
          let ev;
          try { ev = JSON.parse(raw); } catch { continue; }
          if (ev.type === 'message_start') {
            if (ev.message?.usage) usage = { ...ev.message.usage };
          } else if (ev.type === 'content_block_delta') {
            if (ev.delta?.type === 'text_delta') send({ type: 'text', text: ev.delta.text });
            else if (ev.delta?.type === 'thinking_delta') send({ type: 'thinking', text: ev.delta.thinking });
          } else if (ev.type === 'message_delta') {
            if (ev.usage) { usage = { ...(usage || {}), ...ev.usage }; send({ type: 'usage', usage: ev.usage }); usageSent = true; }
          } else if (ev.type === 'message_stop') {
            stopped = true;
          } else if (ev.type === 'error') {
            send({ type: 'error', error: ev.error?.message || '上游中断' });
            stopped = true;
          }
        }
      }
      if (stopped) break;
    }
  } catch (e) {
    if (clientGone) log('client aborted mid-stream');
    else send({ type: 'error', error: '流中断：' + e.message });
  } finally {
    clearTimeout(timer);
    res.off('close', onClose);
  }
  if (clientGone) return;
  if (usage && !usageSent) send({ type: 'usage', usage });
  send({ type: 'done' });
  res.end();
}

function readRaw(req, limit = MAX_UPLOAD) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('请求体过大'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Direct DeepSeek REST (OpenAI 口)：files / chat / vision
async function ds(path, init = {}) {
  const res = await fetch(UPSTREAM + path, {
    ...init,
    headers: { authorization: 'Bearer ' + KEY, ...(init.headers || {}) },
    signal: AbortSignal.timeout(90_000)
  });
  return res;
}

async function dsJson(path, init) {
  const r = await ds(path, init);
  const t = await r.text();
  let b;
  try { b = JSON.parse(t); } catch { b = { raw: t.slice(0, 200) }; }
  return { ok: r.ok, status: r.status, body: b };
}

async function uploadFile(buf, mime, filename) {
  const fd = new FormData();
  fd.set('purpose', 'user_data');
  fd.set('file', new Blob([buf], { type: mime }), filename);
  return dsJson('/files', { method: 'POST', body: fd });
}

async function visionAsk(imageUrl, prompt) {
  return dsJson('/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: imageUrl } }
      ] }],
      max_tokens: 2048
    })
  });
}

const pickText = (b) => (b?.choices?.[0]?.message?.content || '').trim();

/* ---------------- 档案馆（只读） ---------------- */
let _adb = null, _adbMtime = 0;
function adb() {
  const st = fs.statSync(ARCHIVE_DB);
  if (!_adb || st.mtimeMs !== _adbMtime) {
    if (_adb) { try { _adb.close(); } catch {} }
    _adb = new DatabaseSync(ARCHIVE_DB, { readOnly: true });
    _adbMtime = st.mtimeMs;
    log('archive db opened', ARCHIVE_DB);
  }
  return _adb;
}

const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

function archiveStats() {
  const db = adb();
  const docs = db.prepare('SELECT count(*) AS n FROM docs').get().n;
  const convs = db.prepare("SELECT count(DISTINCT conv_id) AS n FROM docs WHERE source_type='conversation'").get().n;
  const zones = db.prepare("SELECT zone, count(*) AS n FROM docs WHERE zone IS NOT NULL AND zone<>'' GROUP BY zone ORDER BY n DESC").all();
  const latest = db.prepare('SELECT max(date) AS d FROM docs').get().d;
  const st = fs.statSync(ARCHIVE_DB);
  return { docs, conversations: convs, latest, dbBytes: st.size, dbUpdated: new Date(st.mtimeMs).toISOString(), zones };
}

const ARCH_STOP = new Set(['的', '了', '吗', '呢', '吧', '啊', '我', '你', '他', '她', '它', '我们', '你们', '他们',
  '怎么', '什么', '为什么', '如何', '哪个', '哪些', '一句', '一下', '请', '帮我', '告诉', '之前', '上次', '记得',
  '笔记', '档案', '标题', '书名号', '说说', '看看', '查', '选型',
  'the', 'a', 'of', 'to', 'and', 'is', 'what', 'how']);

function ftsQuery(q, op) {
  const tokens = String(q).split(/[\s，。！？、；：""''（）()《》…,\.\?\!:;"'`]+/)
    .map((t) => t.trim()).filter((t) => t.length >= 2 && !ARCH_STOP.has(t)).slice(0, 4);
  return tokens.map((t) => '"' + t.replace(/"/g, '""') + '"').join(op);
}

function keywords(q) {
  const out = [];
  for (const run of String(q).match(/[\u4e00-\u9fa5]+/g) || []) {
    if (run.length <= 3) { if (!ARCH_STOP.has(run)) out.push(run); continue; }
    for (let i = 0; i + 2 <= run.length; i++) {
      const bi = run.slice(i, i + 2);
      if (!ARCH_STOP.has(bi)) out.push(bi);
    }
  }
  for (const w of String(q).toLowerCase().match(/[a-z0-9]{2,}/g) || []) {
    if (!ARCH_STOP.has(w)) out.push(w);
  }
  return [...new Set(out)].slice(0, 10);
}

function likeByKeywords(q, zone, limit, db) {
  const hits = new Map();
  for (const k of keywords(q)) {
    let df = 1;
    try { df = db.prepare('SELECT count(*) AS n FROM docs WHERE instr(lower(text), lower(?)) > 0').get(k).n || 1; } catch (e) {}
    const w = 1 / (1 + df);
    let sql = `SELECT d.id, d.source_type, d.conv_id, d.date, d.title, d.zone, d.role,
                 substr(d.text, max(1, instr(lower(d.text), lower(?)) - 40), 260) AS snip
               FROM docs d WHERE instr(lower(d.text), lower(?)) > 0`;
    const p = [k, k];
    if (zone) { sql += ' AND d.zone = ?'; p.push(zone); }
    sql += ' LIMIT ?';
    p.push(limit * 2);
    for (const r of db.prepare(sql).all(...p)) {
      const titleHit = String(r.title || '').toLowerCase().includes(k.toLowerCase()) ? 2 : 0;
      const cur = hits.get(r.id);
      if (cur) { cur.score += w + titleHit; } else hits.set(r.id, { ...r, snip: r.snip || '', score: w + titleHit });
    }
  }
  return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

function archiveSearch(q, opt = {}) {
  q = String(q || '').trim();
  const limit = Math.min(Math.max(Number(opt.limit) || 8, 1), 30);
  const zone = String(opt.zone || '').trim();
  const db = adb();
  const runFts = (query) => {
    if (!query) return [];
    let sql = `SELECT d.id, d.source_type, d.source_id, d.conv_id, d.seq, d.date, d.title, d.zone, d.role,
                 snippet(docs_fts, 0, '[', ']', ' … ', 44) AS snip,
                 bm25(docs_fts, 1.0, 8.0, 0.0, 0.0, 0.0, 0.0) AS score
               FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid
               WHERE docs_fts MATCH ?`;
    const p = [query];
    if (zone) { sql += ' AND d.zone = ?'; p.push(zone); }
    sql += ' ORDER BY score LIMIT ?';
    p.push(limit);
    try { return db.prepare(sql).all(...p); } catch (e) { return []; }
  };
  const andQ = ftsQuery(q, ' AND ');
  const nTok = andQ ? andQ.split(' AND ').length : 0;
  let rows = runFts(andQ);
  if (!rows.length && nTok > 0 && nTok <= 2) rows = runFts(ftsQuery(q, ' OR '));
  if (!rows.length && q.length >= 3 && nTok <= 1) rows = runFts('"' + q.replace(/"/g, '""') + '"');
  if (!rows.length) rows = likeByKeywords(q, zone, limit, db);
  return rows.map((r) => ({
    id: r.id, type: r.source_type, conv: r.conv_id, seq: r.seq, date: r.date,
    title: r.title, zone: r.zone, role: r.role,
    snippet: clip((r.snip || '').replace(/[\r\n]+/g, ' '), 240),
    score: r.score
  }));
}

function archiveDoc(id) {
  const db = adb();
  const r = db.prepare('SELECT id, source_type, source_id, conv_id, seq, date, title, zone, role, text FROM docs WHERE id = ?').get(Number(id));
  if (!r) return null;
  return { ...r, text: clip(r.text, 16000) };
}

function archiveConversations(limit = 40) {
  const db = adb();
  return db.prepare("SELECT conv_id, title, zone, max(date) AS last, count(*) AS msgs FROM docs WHERE source_type='conversation' AND conv_id IS NOT NULL GROUP BY conv_id ORDER BY last DESC LIMIT ?").all(limit);
}

function archiveContext(text, mode) {
  try {
    const hits = archiveSearch(String(text).slice(0, 180), { limit: 5 }).slice(0, 3);
    if (!hits.length) return { block: '', sources: [] };
    const body = hits.map((h, i) => `${i + 1}. 《${h.title || '未命名'}》 ${h.zone || ''} ${h.date || ''} [doc ${h.id}]\n   ${h.snippet}`).join('\n');
    const sources = hits.map((h) => ({ id: h.id, title: h.title || '未命名', zone: h.zone || '', date: h.date || '' }));
    return {
      block: `\n\n【档案馆检索（只读）】用户本次问题在个人档案馆命中以下片段。引用时写成《标题》(doc id) 的形式，例如《比较GPT套餐差异》(doc 2)；没有引用的片段不要编造标题，也不要假装读过未命中的内容：\n${body}`,
      sources
    };
  } catch (e) { log('archive ctx fail', e.message); return { block: '', sources: [] }; }
}

function readArchiveFile(rel) {
  const full = path.resolve(ARCHIVE_ROOT, rel);
  if (!full.startsWith(ARCHIVE_ROOT + path.sep)) throw Object.assign(new Error('路径越界'), { code: 400 });
  if (!/\.(md|markdown|txt|json|csv|yaml|yml)$/i.test(full)) throw Object.assign(new Error('只允许读文本类文件'), { code: 400 });
  const buf = fs.readFileSync(full);
  return { path: rel, bytes: buf.length, text: clip(buf.toString('utf8'), 20000) };
}

async function proxyCli(res, body, user) {
  const last = (body.messages || []).filter((m) => m.role !== 'assistant').pop() || {};
  let prompt = String(last.text || '').slice(0, 32000);
  if (body.archive && prompt) {
    const ctx = archiveContext(prompt.slice(0, 180), body.mode);
    if (ctx.block) prompt = ctx.block.trim() + '\n\n[用户问题]\n' + prompt;
  }
  const upstream = await fetch(CLI + '/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cli-token': CLI_TOKEN },
    body: JSON.stringify({
      prompt,
      mode: body.mode === 'work' ? 'work' : 'chat',
      sessionId: body.cliSession || ''
    })
  });
  if (!upstream.ok || !upstream.body) {
    const t = await upstream.text().catch(() => '');
    return json(res, 502, { ok: false, error: 'CLI 桥返回 ' + upstream.status + ' ' + t.slice(0, 120) });
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no'
  });
  for await (const chunk of upstream.body) res.write(chunk);
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/health') {
      return json(res, 200, { ok: true, service: 'ei-chat', upstream: UPSTREAM, key: KEY ? 'present' : 'missing' });
    }
    if (url.pathname === '/models') {
      const cliReady = !!CLI;
      return json(res, 200, { ok: true, models: MODELS.map((m) => (m.kind === 'cli'
        ? { ...m, ready: cliReady, desc: cliReady ? '后台单任务 · Work 模式可写文件' : '服务器上的豆包 agent（桥未就绪）' }
        : m)) });
    }

    if (url.pathname === '/capabilities') {
      const cliReady = !!CLI;
      return json(res, 200, {
        ok: true,
        chat: { ok: !!KEY, models: MODELS.map((m) => (m.kind === 'cli' ? { ...m, ready: cliReady } : m)) },
        files: { ok: !!KEY, purpose: 'user_data' },
        ocr: { ok: !!KEY, modes: ['ocr', 'files'] },
        tts: { ok: !!TTS, voices: ['baya', 'kseniya', 'xenia', 'aidar', 'eugene'], sampleRate: 48000, langs: ['ru'] },
        archive: { ok: fs.existsSync(ARCHIVE_DB), roles: ARCHIVE_ROLES },
        search: { ok: !!SEARCH }
      });
    }

    // 鉴权：cookie -> 站点 whoami；冒烟测试用临时令牌（仅 127.0.0.1 且 env 存在时生效）
    let user = await whoami(req.headers.cookie);
    if (!user && SMOKE && req.headers['x-smoke-token'] === SMOKE &&
        /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(String(req.socket.remoteAddress || ''))) {
      user = { username: 'smoke', role: 'admin' };
    }
    if (!user) return json(res, 401, { ok: false, error: '需要登录。' });

    if (url.pathname === '/me') return json(res, 200, { ok: true, user });

    // ---- 档案馆（只读）----
    if (url.pathname.startsWith('/archive')) {
      if (!ARCHIVE_ROLES.includes(String(user.role || ''))) {
        return json(res, 403, { ok: false, error: '档案馆仅对 ' + ARCHIVE_ROLES.join('/') + ' 开放。' });
      }
      try {
        if (url.pathname === '/archive/stats') return json(res, 200, { ok: true, ...archiveStats() });
        if (url.pathname === '/archive/search') {
          const q = url.searchParams.get('q') || '';
          if (!q.trim()) return json(res, 400, { ok: false, error: '缺少 q' });
          return json(res, 200, { ok: true, query: q, results: archiveSearch(q, { limit: url.searchParams.get('limit'), zone: url.searchParams.get('zone') }) });
        }
        if (url.pathname === '/archive/doc') {
          const d = archiveDoc(url.searchParams.get('id'));
          if (!d) return json(res, 404, { ok: false, error: '没有这条档案' });
          return json(res, 200, { ok: true, doc: d });
        }
        if (url.pathname === '/archive/conversations') {
          return json(res, 200, { ok: true, conversations: archiveConversations(Number(url.searchParams.get('limit') || 40)) });
        }
        if (url.pathname === '/archive/file') {
          return json(res, 200, { ok: true, file: readArchiveFile(String(url.searchParams.get('path') || '')) });
        }
        if (url.pathname === '/archive/upload' && req.method === 'POST') {
          const raw = await readRaw(req);
          if (!raw.length) return json(res, 400, { ok: false, error: '空文件' });
          const name = String(req.headers['x-filename'] || 'entry-chat-export.json').replace(/[^\w.\-]+/g, '_').slice(0, 120);
          fs.mkdirSync(ARCHIVE_INBOX, { recursive: true });
          const id = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
          const full = path.join(ARCHIVE_INBOX, `${id}-${name}`);
          if (!full.startsWith(ARCHIVE_INBOX + path.sep)) return json(res, 400, { ok: false, error: '文件名不合法' });
          fs.writeFileSync(full, raw);
          fs.appendFileSync(path.join(ARCHIVE_INBOX, 'manifest.jsonl'),
            JSON.stringify({ at: new Date().toISOString(), file: path.basename(full), bytes: raw.length, by: user.username, sha1: id }) + '\n');
          log('archive upload', path.basename(full), raw.length);
          return json(res, 200, { ok: true, staged: path.basename(full), bytes: raw.length, note: '已进邮袋，等 desk 用 archive-write 手工入库（AI 不改库）' });
        }
        return json(res, 404, { ok: false, error: '档案接口不存在' });
      } catch (e) {
        const code = Number.isInteger(e.status) ? e.status : (String(e.code || '').startsWith('E') ? 500 : (e.code || 500));
        return json(res, code, { ok: false, error: '档案读取失败：' + e.message });
      }
    }

    if (url.pathname === '/messages' && req.method === 'POST') {
      if (!KEY) return json(res, 503, { ok: false, error: '服务端没有配置 DEEPSEEK_API_KEY。' });
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw); } catch { return json(res, 400, { ok: false, error: '请求不是合法 JSON。' }); }
      if (String(body.model) === 'doubao-cli') {
        if (!CLI) return json(res, 503, { ok: false, error: '豆包 CLI 桥（8096）未配置。' });
        return await proxyCli(res, body, user);
      }
      await streamMessages(req, res, user, body);
      return;
    }

    // ---- 语音朗读 ----
    if (url.pathname === '/tts' && req.method === 'POST') {
      if (!TTS) return json(res, 503, { ok: false, error: 'TTS 服务未配置。' });
      const raw = await readBody(req);
      const up = await fetch(TTS + '/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tts-token': TTS_TOKEN },
        body: raw,
        signal: AbortSignal.timeout(180_000)
      }).catch((e) => null);
      if (!up || !up.ok) return json(res, 502, { ok: false, error: 'TTS 合成失败（' + (up ? up.status : '连接失败') + '）' });
      const buf = Buffer.from(await up.arrayBuffer());
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': String(buf.length), 'cache-control': 'public, max-age=86400' });
      res.end(buf);
      return;
    }

    // ---- 文件口（DeepSeek Files API）----
    if (url.pathname === '/files') {
      if (!KEY) return json(res, 503, { ok: false, error: '服务端没有配置 DEEPSEEK_API_KEY。' });
      if (req.method === 'GET') {
        const r = await dsJson('/files');
        return json(res, r.ok ? 200 : 502, r.ok ? { ok: true, files: r.body?.data || [] } : { ok: false, error: r.body });
      }
      if (req.method === 'POST') {
        const raw = await readRaw(req);
        const ct = req.headers['content-type'] || '';
        if (!ct.includes('multipart/form-data')) return json(res, 400, { ok: false, error: '要 multipart/form-data（字段 purpose + file）' });
        const up = await fetch(UPSTREAM + '/files', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': ct }, body: raw });
        const t = await up.text();
        let b; try { b = JSON.parse(t); } catch { b = { error: t.slice(0, 200) }; }
        return json(res, up.ok ? 200 : 502, up.ok ? { ok: true, file: b } : { ok: false, error: b });
      }
    }
    if (url.pathname.startsWith('/files/') && req.method === 'DELETE') {
      const id = url.pathname.slice(7);
      if (!/^file-[a-z0-9-]+$/.test(id)) return json(res, 400, { ok: false, error: 'id 不合法' });
      const r = await dsJson('/files/' + id, { method: 'DELETE' });
      return json(res, r.ok ? 200 : 502, r.ok ? { ok: true } : { ok: false, error: r.body });
    }

    // ---- 扫描：两种手动档位（OCR 直读 / Files API 落盘再读）----
    if (url.pathname === '/ocr' && req.method === 'POST') {
      if (!KEY) return json(res, 503, { ok: false, error: '服务端没有配置 DEEPSEEK_API_KEY。' });
      const raw = await readBody(req).catch(() => '{}');
      let body; try { body = JSON.parse(raw); } catch { return json(res, 400, { ok: false, error: 'JSON 不合法' }); }
      const image = String(body.image || '').trim();
      if (!image) return json(res, 400, { ok: false, error: '缺少 image（base64 或 dataURL）' });
      const mode = body.mode === 'files' ? 'files' : 'ocr';
      const mime = String(body.mime || 'image/jpeg');
      const prompt = String(body.prompt || '把图片里的文字原样提取出来：保留分段与标点，俄语保持俄语，不要翻译，不要解释。');
      const dataUrl = image.startsWith('data:') ? image : `data:${mime};base64,${image}`;
      try {
        if (mode === 'ocr') {
          const r = await visionAsk(dataUrl, prompt);
          if (!r.ok) return json(res, 502, { ok: false, error: r.body });
          return json(res, 200, { ok: true, mode, text: pickText(r.body), usage: r.body?.usage || null });
        }
        const buf = Buffer.from(image.replace(/^data:[^,]*,/, ''), 'base64');
        const up = await uploadFile(buf, mime, String(body.filename || ('scan-' + Date.now() + '.jpg')));
        if (!up.ok) return json(res, 502, { ok: false, error: up.body });
        const fid = up.body.id;
        const r2 = await dsJson('/chat/completions', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: [
            { type: 'text', text: prompt }, { type: 'file', file_id: fid }
          ] }], max_tokens: 2048 })
        });
        if (!r2.ok) return json(res, 502, { ok: false, error: r2.body, fileId: fid });
        return json(res, 200, { ok: true, mode, text: pickText(r2.body), fileId: fid });
      } catch (e) {
        return json(res, 500, { ok: false, error: '扫描失败：' + e.message });
      }
    }

    // ---- 检索口（接上服务商即生效）----
    if (url.pathname === '/search' && req.method === 'POST') {
      if (!SEARCH) return json(res, 501, { ok: false, error: '检索口已保留，但未配置服务商（EI_SEARCH_URL）。' });
      const raw = await readBody(req);
      const up = await fetch(SEARCH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (!up || !up.ok) return json(res, 502, { ok: false, error: '检索后端不可用' });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(Buffer.from(await up.arrayBuffer()));
      return;
    }

    return json(res, 404, { ok: false, error: '接口不存在。' });
  } catch (e) {
    if (!res.headersSent) json(res, e.code || 500, { ok: false, error: e.message });
    else res.end();
  }
});

server.listen(PORT, HOST, () => log(`ei-chat on ${HOST}:${PORT} upstream=${UPSTREAM} key=${KEY ? 'ok' : 'missing'}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
