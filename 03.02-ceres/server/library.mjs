import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { createShare, revokeShare } from './share.mjs';

const ROOT = process.env.EI_LIBRARY_DIR || '<data-dir>/library';
const MAX_UPLOAD = 100 * 1024 ** 2;
const QUOTA = Number(process.env.EI_LIBRARY_QUOTA || 5 * 1024 ** 3);
const PARSE_LIMIT = 20 * 1024 ** 2;
const TRASH_DAYS = Math.max(1, Number(process.env.EI_TRASH_DAYS || 30));
const INLINE = { '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.markdown': 'text/markdown; charset=utf-8', '.csv': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8' };
const FORMATS = new Set(['.pdf', '.docx', '.pptx', '.xlsx', '.xls', '.txt', '.md', '.csv', '.json', '.html', '.htm', '.epub']);
/* 单机部署里，机器账号（library-sync 之类的导入 feeder）写进来的文件必须归主账号，
   否则人打开资料库只看到自己手动传的几份，113 份镜像文档全部“消失”。 */
const OWNER_ALIAS = new Map(String(process.env.EI_LIBRARY_OWNER_ALIAS || '')
  .split(',').map(item => item.trim()).filter(Boolean)
  .map(item => { const at = item.indexOf(':'); return at > 0 ? [item.slice(0, at), item.slice(at + 1)] : null; })
  .filter(Boolean));
function effectiveOwner(user) { return OWNER_ALIAS.get(user.uid) || user.uid; }
let db;
let working = false;
let uploads = 0;
let reserved = 0;
function database() {
  if (db) return db;
  fs.mkdirSync(path.join(ROOT, 'blobs'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(ROOT, 'parsed'), { recursive: true, mode: 0o700 });
  db = new DatabaseSync(path.join(ROOT, 'index.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,owner TEXT NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,owner TEXT NOT NULL,project TEXT REFERENCES projects(id),folder TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,ext TEXT NOT NULL,created TEXT NOT NULL,deleted TEXT,parse_state TEXT NOT NULL DEFAULT 'none',parse_error TEXT);
    CREATE INDEX IF NOT EXISTS files_owner ON files(owner,deleted,project);
    CREATE VIRTUAL TABLE IF NOT EXISTS document_search USING fts5(id UNINDEXED, content, tokenize='trigram');
    CREATE TABLE IF NOT EXISTS document_search_meta(id TEXT PRIMARY KEY,mtime REAL NOT NULL,size INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS doc_read_state(owner TEXT NOT NULL,file_id TEXT NOT NULL,position_page INTEGER,position_scroll REAL,position_anchor TEXT,percent REAL NOT NULL DEFAULT 0,updated_at TEXT NOT NULL,PRIMARY KEY(owner,file_id));
    CREATE TABLE IF NOT EXISTS doc_annotations(id TEXT PRIMARY KEY,owner TEXT NOT NULL,file_id TEXT NOT NULL,page INTEGER,percent REAL NOT NULL DEFAULT 0,quote TEXT NOT NULL,note TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS doc_annotations_owner ON doc_annotations(owner,file_id,created);
  `);
  db.prepare("UPDATE files SET parse_state='queued' WHERE parse_state='running'").run();
  setTimeout(work, 50).unref();
  setTimeout(reindexPending, 800).unref();
  setTimeout(function () {
    sweepTrash().then(function (count) {
      if (count) console.log('library: purged ' + count + ' expired trash item(s) older than ' + TRASH_DAYS + ' days');
    }).catch(function () { /* 清理失败不影响主流程 */ });
  }, 4000).unref();
  return db;
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}
async function body(req) {
  let text = '';
  for await (const chunk of req) { text += chunk; if (Buffer.byteLength(text) > 8192) throw new Error('请求过大'); }
  return JSON.parse(text);
}
function blob(row) { return path.join(ROOT, 'blobs', row.id.slice(0, 2), row.id + row.ext); }
function parsed(row) { return path.join(ROOT, 'parsed', row.id + '.md'); }
function indexDocument(row) {
  const file = parsed(row);
  const stat = fs.statSync(file);
  const old = db.prepare('SELECT mtime,size FROM document_search_meta WHERE id=?').get(row.id);
  if (old && old.mtime === stat.mtimeMs && old.size === stat.size) return;
  if (stat.size > 32 * 1024 ** 2) throw Error('解析文本超过检索上限');
  const text = fs.readFileSync(file, 'utf8');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM document_search WHERE id=?').run(row.id);
    db.prepare('INSERT INTO document_search(id,content) VALUES(?,?)').run(row.id, text);
    db.prepare('INSERT OR REPLACE INTO document_search_meta VALUES(?,?,?)').run(row.id, stat.mtimeMs, stat.size);
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
/* 全文索引必须“解析完就有”，不能等某次搜索才惰性建立：否则 UI 一旦改走别的
   检索入口，document_search 就会永远是空表（这是 3.x 的真实故障）。 */
function reindexPending(chunk = 40) {
  if (!db || process.env.EI_RECOVERY_MODE === '1') return;
  const rows = db.prepare("SELECT id FROM files WHERE deleted IS NULL AND parse_state='ready' ORDER BY created").all();
  let at = 0;
  const step = function () {
    const end = Math.min(rows.length, at + chunk);
    for (; at < end; at++) {
      try { indexDocument(rows[at]); } catch (error) { /* 单个文件失败不影响其余；状态接口会如实显示 pending */ }
    }
    if (at < rows.length) setImmediate(step);
  };
  step();
}
function indexStats(owner) {
  if (!db) return { ready: 0, indexed: 0, pending: 0 };
  const tail = owner ? ' AND f.owner=?' : '';
  const args = owner ? [owner] : [];
  const ready = Number(db.prepare("SELECT COUNT(*) AS n FROM files f WHERE f.deleted IS NULL AND f.parse_state='ready'" + tail).get(...args).n);
  const indexed = Number(db.prepare("SELECT COUNT(*) AS n FROM document_search_meta m JOIN files f ON f.id=m.id WHERE f.deleted IS NULL AND f.parse_state='ready'" + tail).get(...args).n);
  return { ready, indexed, pending: Math.max(0, ready - indexed) };
}
// Ranking is deterministic and explainable, not FTS bm25: a file whose name is the
// query wins over one that merely mentions it, then folder matches, then body hits.
function countHits(haystack, needle) {
  if (!haystack || !needle) return 0;
  let hits = 0;
  let at = haystack.indexOf(needle);
  while (at >= 0 && hits < 100) { hits += 1; at = haystack.indexOf(needle, at + needle.length); }
  return hits;
}
function relevanceScore(name, folder, needle, hits) {
  let score = 0;
  if (name === needle) score += 1000;
  else if (name.startsWith(needle)) score += 600;
  else if (name.includes(needle)) score += 400;
  if (folder.includes(needle)) score += 80;
  score += Math.min(hits, 20) * 15;
  return score;
}
export function searchLibrary(user, query, limit = 40, options = {}) {
  const store = database(); const q = String(query || '').trim();
  const uid = effectiveOwner(user);
  if (!q || q.length > 100) return { results: [], indexed: 0, unavailable: 0 };
  let unavailable = 0;
  // 只补“还没索引”的行，不再每次搜索对全部 ready 文件做一遍 stat：解析完成时
  // 已即时索引，启动时 reindexPending 兜底，搜索只需自愈缺口。
  const pendingRows = store.prepare("SELECT f.id FROM files f LEFT JOIN document_search_meta m ON m.id=f.id WHERE f.owner=? AND f.deleted IS NULL AND f.parse_state='ready' AND m.id IS NULL").all(uid);
  for (const row of pendingRows) { try { indexDocument(row); } catch { unavailable++; } }
  const params = [uid];
  let conditions = 'f.owner=? AND f.deleted IS NULL';
  if (options.project) { conditions += ' AND f.project=?'; params.push(options.project); }
  if (options.folder) { conditions += ' AND f.folder=?'; params.push(options.folder); }
  // Bound parameters, quoted MATCH phrases, and a separate owner join prevent
  // query injection and cross-account snippets. Short CJK terms use instr.
  const text = [...q].length >= 3
    ? "f.id IN (SELECT id FROM document_search WHERE document_search MATCH ?)"
    : "instr(lower(COALESCE(s.content,'')),lower(?)) > 0";
  params.push(q, q, [...q].length >= 3 ? '"' + q.replaceAll('"', '""') + '"' : q);
  const found = store.prepare(`SELECT f.id,f.name,f.folder,f.project,f.parse_state,f.created,COALESCE(s.content,'') AS content FROM files f LEFT JOIN document_search s ON s.id=f.id AND f.parse_state='ready' WHERE ${conditions} AND (instr(lower(f.name),lower(?))>0 OR instr(lower(f.folder),lower(?))>0 OR ${text}) LIMIT 300`).all(...params);
  const needle = q.toLowerCase();
  const scored = found.map(row => {
    const content = String(row.content || '');
    const lower = content.toLowerCase();
    const hits = countHits(lower, needle);
    return { row, content, at: lower.indexOf(needle), hits, score: relevanceScore(String(row.name || '').toLowerCase(), String(row.folder || '').toLowerCase(), needle, hits) };
  });
  scored.sort((left, right) => right.score - left.score || String(right.row.created || '').localeCompare(String(left.row.created || '')));
  const results = scored.slice(0, Math.max(1, Math.min(100, limit))).map(({ row, content, at, hits, score }) => {
    const start = at >= 0 ? Math.max(0, at - 70) : 0;
    return {
      id: row.id, title: row.name, folder: row.folder, project: row.project, type: 'document',
      url: `/api/library/files/${row.id}/${row.parse_state === 'ready' ? 'text' : 'download'}`,
      excerpt: at >= 0 ? content.slice(start, start + 280) : String(row.folder || ''),
      hits, score,
    };
  });
  return { results, indexed: indexStats(uid).indexed, unavailable };
}
function folderName(input = '') {
  const parts = String(input).replaceAll('\\', '/').split('/').filter(Boolean);
  if (parts.length > 8 || parts.some(x => x === '.' || x === '..' || x.length > 80 || /[\x00-\x1f]/.test(x))) throw new Error('文件夹路径不合法');
  return parts.join('/');
}
async function removeFileRow(row) {
  for (const filename of [blob(row), parsed(row)]) await fsp.unlink(filename).catch(error => { if (error.code !== 'ENOENT') throw error; });
  db.prepare('DELETE FROM document_search WHERE id=?').run(row.id);
  db.prepare('DELETE FROM document_search_meta WHERE id=?').run(row.id);
  db.prepare('DELETE FROM doc_annotations WHERE file_id=?').run(row.id);
  db.prepare('DELETE FROM files WHERE id=?').run(row.id);
}

/* 回收站保留策略：默认 30 天，到期自动彻底删除（含解析结果、全文索引与批注）。 */
async function sweepTrash({ all = false } = {}) {
  if (!db) return 0;
  const cutoff = new Date(Date.now() - TRASH_DAYS * 86400000).toISOString();
  const rows = all
    ? db.prepare("SELECT * FROM files WHERE deleted IS NOT NULL AND parse_state != 'running'").all()
    : db.prepare("SELECT * FROM files WHERE deleted IS NOT NULL AND parse_state != 'running' AND deleted < ?").all(cutoff);
  for (const row of rows) await removeFileRow(row);
  return rows.length;
}

async function work() {
  if (working || !db || process.env.EI_RECOVERY_MODE === '1') return;
  const row = db.prepare("SELECT * FROM files WHERE parse_state='queued' AND deleted IS NULL ORDER BY created LIMIT 1").get();
  if (!row) return;
  working = true;
  db.prepare("UPDATE files SET parse_state='running',parse_error=NULL WHERE id=?").run(row.id);
  const proc = spawn('<srv-dir>/markitdown/venv/bin/python3', [new URL('./parse-document.py', import.meta.url).pathname, blob(row), parsed(row)], {
    env: { PATH: '/usr/bin:/bin', HOME: '/tmp', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let error = '';
  proc.stderr.on('data', chunk => { if (error.length < 2000) error += chunk; });
  const timeout = setTimeout(() => proc.kill('SIGKILL'), 65000);
  let finished = false;
  const finish = code => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    const state = code === 0 ? 'ready' : 'failed';
    db.prepare('UPDATE files SET parse_state=?,parse_error=? WHERE id=?').run(state, code === 0 ? null : '解析失败：文件可能损坏、不受支持、无文字层或超过资源限制', row.id);
    if (code === 0) { try { indexDocument(row); } catch (error) { /* 索引失败不回滚解析结果，pending 会在 /index/stats 暴露 */ } }
    working = false;
    setTimeout(work, 20).unref();
  };
  proc.once('error', () => finish(1));
  proc.once('exit', code => finish(code));
}
export async function handleLibrary(req, res, url, user) {
  const store = database();
  const owner = effectiveOwner(user);
  const route = url.pathname.slice('/api/library'.length);
  try {
    if (route === '/search' && req.method === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim();
      if (!q || q.length > 100) { json(res, 400, { ok: false, error: '关键词需为 1–100 字' }); return; }
      json(res, 200, { ok: true, ...searchLibrary(user, q, 100, { project: url.searchParams.get('project'), folder: url.searchParams.get('folder') }) }); return;
    }
    if (route === '/projects' && req.method === 'GET') {
      json(res, 200, { ok: true, projects: store.prepare('SELECT p.*,COUNT(f.id) AS fileCount FROM projects p LEFT JOIN files f ON f.project=p.id AND f.deleted IS NULL WHERE p.owner=? GROUP BY p.id ORDER BY p.created DESC').all(owner) }); return;
    }
    if (route === '/projects' && req.method === 'POST') {
      const value = await body(req); const name = String(value.name || '').trim();
      if (!name || name.length > 80) throw new Error('项目名称需为 1–80 字');
      const id = randomUUID();
      store.prepare('INSERT INTO projects VALUES(?,?,?,?,?)').run(id, owner, name, String(value.description || '').slice(0, 1000), new Date().toISOString());
      json(res, 201, { ok: true, id }); return;
    }
    if (/^\/projects\/[a-f0-9-]{36}$/.test(route)) {
      const projectId = route.slice('/projects/'.length);
      const project = store.prepare('SELECT id,name,description FROM projects WHERE id=? AND owner=?').get(projectId, owner);
      if (!project) { json(res, 404, { ok: false, error: '项目不存在' }); return; }
      if (req.method === 'POST') {
        const value = await body(req); const name = String(value.name || '').trim();
        if (!name || name.length > 80) throw new Error('项目名称需为 1–80 字');
        if (value.description === undefined || value.description === null) {
          store.prepare('UPDATE projects SET name=? WHERE id=? AND owner=?').run(name, projectId, owner);
        } else {
          const description = String(value.description).slice(0, 1000);
          store.prepare('UPDATE projects SET name=?,description=? WHERE id=? AND owner=?').run(name, description, projectId, owner);
        }
        json(res, 200, { ok: true }); return;
      }
      if (req.method === 'DELETE') {
        store.prepare('UPDATE files SET project=NULL WHERE project=? AND owner=?').run(projectId, owner);
        store.prepare('DELETE FROM projects WHERE id=? AND owner=?').run(projectId, owner);
        json(res, 200, { ok: true }); return;
      }
      json(res, 405, { ok: false, error: '只支持 POST 和 DELETE' }); return;
    }
    // Reader annotations: a note is either a selected quote, free text, or both, anchored
    // by page (PDF) and/or percent (text), so both reader modes share one store.
    if (/^\/annotations\/note\/[a-f0-9-]{36}$/.test(route) && req.method === 'DELETE') {
      const noteId = route.slice('/annotations/note/'.length);
      const result = store.prepare('DELETE FROM doc_annotations WHERE id=? AND owner=?').run(noteId, owner);
      if (!result.changes) { json(res, 404, { ok: false, error: '批注不存在' }); return; }
      json(res, 200, { ok: true }); return;
    }
    if (/^\/annotations\/[a-f0-9-]{36}$/.test(route)) {
      const fileId = route.slice('/annotations/'.length);
      if (!store.prepare('SELECT id FROM files WHERE id=? AND owner=? AND deleted IS NULL').get(fileId, owner)) { json(res, 404, { ok: false, error: '文件不存在' }); return; }
      if (req.method === 'GET') {
        const items = store.prepare('SELECT id,page,percent,quote,note,created,updated FROM doc_annotations WHERE owner=? AND file_id=? ORDER BY created DESC LIMIT 500').all(owner, fileId);
        json(res, 200, { ok: true, items }); return;
      }
      if (req.method === 'POST') {
        const value = await body(req);
        const quote = String(value.quote || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
        const note = String(value.note || '').trim().slice(0, 2000);
        if (!quote && !note) throw new Error('批注至少要有摘录或文字');
        const page = Number.isInteger(value.page) && value.page > 0 && value.page <= 100000 ? value.page : null;
        const rawPercent = Number(value.percent);
        const percent = Number.isFinite(rawPercent) ? Math.round(Math.max(0, Math.min(1, rawPercent)) * 10000) / 10000 : 0;
        const count = Number(store.prepare('SELECT COUNT(*) AS n FROM doc_annotations WHERE owner=? AND file_id=?').get(owner, fileId).n);
        if (count >= 500) { json(res, 429, { ok: false, error: '单个文件的批注已达 500 条上限' }); return; }
        const id = randomUUID(); const now = new Date().toISOString();
        store.prepare('INSERT INTO doc_annotations(id,owner,file_id,page,percent,quote,note,created,updated) VALUES(?,?,?,?,?,?,?,?,?)').run(id, owner, fileId, page, percent, quote, note, now, now);
        json(res, 201, { ok: true, item: { id, page, percent, quote, note, created: now, updated: now } }); return;
      }
      json(res, 405, { ok: false, error: '只支持 GET 和 POST' }); return;
    }
    if (route === '/reading/recent' && req.method === 'GET') {
      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 6));
      const rows = store.prepare("SELECT s.file_id,s.position_page,s.position_scroll,s.position_anchor,s.percent,s.updated_at,f.name,f.ext,f.folder,f.project,p.name AS projectName FROM doc_read_state s JOIN files f ON f.id=s.file_id AND f.owner=s.owner AND f.deleted IS NULL LEFT JOIN projects p ON p.id=f.project WHERE s.owner=? ORDER BY s.updated_at DESC LIMIT ?").all(owner, limit);
      json(res, 200, { ok: true, items: rows.map(row => ({ id: row.file_id, name: row.name, ext: row.ext, folder: row.folder, project: row.project, projectName: row.projectName || '', page: row.position_page, percent: row.percent, updatedAt: row.updated_at })) }); return;
    }
    if (/^\/reading\/[a-f0-9-]{36}$/.test(route)) {
      const fileId = route.slice('/reading/'.length);
      if (!store.prepare('SELECT id FROM files WHERE id=? AND owner=?').get(fileId, owner)) { json(res, 404, { ok: false, error: '文件不存在' }); return; }
      if (req.method === 'GET') {
        const state = store.prepare('SELECT position_page,position_scroll,position_anchor,percent,updated_at FROM doc_read_state WHERE owner=? AND file_id=?').get(owner, fileId);
        json(res, 200, { ok: true, state: state ? { page: state.position_page, scroll: state.position_scroll, anchor: state.position_anchor, percent: state.percent, updatedAt: state.updated_at } : null }); return;
      }
      if (req.method === 'PUT') {
        const value = await body(req); const position = value.position || {};
        const rawPercent = Number(position.percent);
        const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(1, rawPercent)) : 0;
        const page = Number.isInteger(position.page) && position.page > 0 ? position.page : null;
        const scroll = Number.isFinite(Number(position.scroll)) ? Number(position.scroll) : 0;
        const anchor = typeof position.anchor === 'string' ? position.anchor.slice(0, 200) : null;
        const now = new Date().toISOString();
        store.prepare('INSERT INTO doc_read_state(owner,file_id,position_page,position_scroll,position_anchor,percent,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner,file_id) DO UPDATE SET position_page=excluded.position_page,position_scroll=excluded.position_scroll,position_anchor=excluded.position_anchor,percent=excluded.percent,updated_at=excluded.updated_at').run(owner, fileId, page, scroll, anchor, percent, now);
        json(res, 200, { ok: true, updatedAt: now }); return;
      }
      json(res, 405, { ok: false, error: '只支持 GET 和 PUT' }); return;
    }
    if (route === '/inbox' && req.method === 'GET') {
      const files = store.prepare("SELECT id,project,folder,name,size,sha256,ext,created,deleted,parse_state,parse_error FROM files WHERE owner=? AND deleted IS NULL AND project IS NULL ORDER BY created DESC LIMIT 1000").all(owner);
      const used = Number(store.prepare('SELECT COALESCE(SUM(size),0) AS n FROM files').get().n);
      json(res, 200, { ok: true, files, used, quota: QUOTA, maxUpload: MAX_UPLOAD, parseLimit: PARSE_LIMIT, parseConcurrency: 1, trashDays: TRASH_DAYS }); return;
    }
    // 收件箱解析状态回查：APK 分享入库后只知道“上传成功”，不知道服务端
    // 解析成没成。这里按文件名回查最近一条记录的解析状态，只读、只查本人。
    if (route === '/files/status' && req.method === 'GET') {
      const name = String(url.searchParams.get('name') || '').normalize('NFC').trim();
      if (!name || name.length > 200) { json(res, 400, { ok: false, error: '请提供文件名' }); return; }
      const row = store.prepare(
        "SELECT id,name,parse_state,parse_error,size,created FROM files WHERE owner=? AND name=? AND deleted IS NULL ORDER BY created DESC LIMIT 1"
      ).get(owner, name);
      if (!row) { json(res, 200, { ok: true, found: false, name }); return; }
      const queue = store.prepare(
        "SELECT COALESCE(SUM(parse_state='queued'),0) AS queued, COALESCE(SUM(parse_state='running'),0) AS running FROM files WHERE owner=? AND deleted IS NULL"
      ).get(owner);
      json(res, 200, {
        ok: true, found: true, name: row.name,
        file: { id: row.id, name: row.name, size: row.size, created: row.created, parse_state: row.parse_state, parse_error: row.parse_error },
        queue: { queued: Number(queue.queued || 0), running: Number(queue.running || 0) },
      }); return;
    }
    if (route === '/index/stats' && req.method === 'GET') {
      json(res, 200, { ok: true, ...indexStats(owner), at: new Date().toISOString() }); return;
    }
    if (route === '/index/rebuild' && req.method === 'POST') {
      const before = indexStats();
      setTimeout(reindexPending, 0);
      json(res, 202, { ok: true, before, note: '后台重建已启动，稍后查询 /index/stats' }); return;
    }
    if (route === '/files' && req.method === 'GET') {
      const files = store.prepare('SELECT id,project,folder,name,size,sha256,ext,created,deleted,parse_state,parse_error FROM files WHERE owner=? AND deleted IS ' + (url.searchParams.get('trash') === '1' ? 'NOT NULL' : 'NULL') + ' ORDER BY created DESC LIMIT 1000').all(owner);
      const used = Number(store.prepare('SELECT COALESCE(SUM(size),0) AS n FROM files').get().n);
      json(res, 200, { ok: true, files, used, quota: QUOTA, maxUpload: MAX_UPLOAD, parseLimit: PARSE_LIMIT, parseConcurrency: 1, trashDays: TRASH_DAYS }); return;
    }
    // 收件箱解析状态回传：上传成功后客户端只知道“传上去了”，不知道服务端
    // 解析成没成。这是只读查询，按文件名精确匹配；没有精确命中时给出近似候选，
    // 让调用方自己决定是不是同一个文件，绝不猜。
    if (route === '/inbox/status' && req.method === 'GET') {
      const name = String(url.searchParams.get('name') || '').trim().slice(0, 200);
      if (!name) { json(res, 400, { ok: false, error: '缺少 name 参数' }); return; }
      const exact = store.prepare("SELECT id,name,folder,project,parse_state,parse_error,size,created FROM files WHERE owner=? AND deleted IS NULL AND name=? ORDER BY created DESC LIMIT 1").get(owner, name) || null;
      const candidates = exact ? [] : store.prepare("SELECT id,name,parse_state,created FROM files WHERE owner=? AND deleted IS NULL AND instr(name, ?)>0 ORDER BY created DESC LIMIT 5").all(owner, name);
      const meta = exact ? store.prepare('SELECT mtime,size FROM document_search_meta WHERE id=?').get(exact.id) : null;
      json(res, 200, {
        ok: true,
        exact: Boolean(exact),
        found: Boolean(exact),
        file: exact ? {
          id: exact.id,
          name: exact.name,
          parseState: exact.parse_state,
          parseError: exact.parse_error || '',
          size: exact.size,
          created: exact.created,
          inbox: !exact.project,
          indexed: Boolean(meta),
        } : null,
        candidates,
        at: new Date().toISOString(),
      });
      return;
    }
    if (route === '/trash' && req.method === 'DELETE') {
      const purged = await sweepTrash({ all: true });
      json(res, 200, { ok: true, purged }); return;
    }
    if (route === '/upload' && req.method === 'POST') {
      const length = Number(req.headers['content-length']);
      if (!Number.isSafeInteger(length) || length < 1 || length > MAX_UPLOAD) { json(res, 413, { ok: false, error: '单文件需在 1 字节至 100 MiB 之间' }); return; }
      const name = String(url.searchParams.get('name') || '').normalize('NFC');
      if (!name || name.length > 200 || /[\\/\x00-\x1f]/.test(name)) throw new Error('文件名不合法');
      const folder = folderName(url.searchParams.get('folder') || '');
      const project = url.searchParams.get('project') || null;
      if (project && !store.prepare('SELECT id FROM projects WHERE id=? AND owner=?').get(project, owner)) throw new Error('项目不存在');
      if (uploads >= 2) { json(res, 429, { ok: false, error: '最多同时上传 2 个文件' }); return; }
      const used = Number(store.prepare('SELECT COALESCE(SUM(size),0) AS n FROM files').get().n);
      const disk = fs.statfsSync(ROOT);
      if (used + reserved + length > QUOTA || Number(disk.bavail) * Number(disk.bsize) < length + 1024 ** 3) { json(res, 507, { ok: false, error: '空间不足；回收站也计入配额' }); return; }
      const id = randomUUID(); const rawExt = path.extname(name).toLowerCase(); const ext = /^\.[a-z0-9]{1,12}$/.test(rawExt) ? rawExt : '';
      const file = { id, ext }; const destination = blob(file); fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      const hash = createHash('sha256'); let count = 0; uploads++; reserved += length;
      try {
        const output = fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 });
        async function* bounded() { for await (const chunk of req) { count += chunk.length; if (count > length) throw new Error('上传大小不匹配'); hash.update(chunk); yield chunk; } }
        await pipeline(bounded(), output);
        if (count !== length) throw new Error('上传未完成');
        store.prepare('INSERT INTO files(id,owner,project,folder,name,size,sha256,ext,created) VALUES(?,?,?,?,?,?,?,?,?)').run(id, owner, project, folder, name, count, hash.digest('hex'), ext, new Date().toISOString());
        json(res, 201, { ok: true, id });
      } catch (error) { await fsp.unlink(destination).catch(() => {}); throw error; }
      finally { uploads--; reserved -= length; }
      return;
    }
    const shareRevoke = /^\/files\/([a-f0-9-]{36})\/share\/([a-f0-9-]{36})$/.exec(route);
    if (shareRevoke && req.method === 'DELETE') {
      if (!revokeShare(owner, shareRevoke[2])) { json(res, 404, { ok: false, error: '分享不存在' }); return; }
      json(res, 200, { ok: true }); return;
    }
    const match = /^\/files\/([a-f0-9-]{36})(?:\/(download|parse|text|restore|move|purge|raw|share))?$/.exec(route);
    if (match) {
      const row = store.prepare('SELECT * FROM files WHERE id=? AND owner=?').get(match[1], owner);
      if (!row) { json(res, 404, { ok: false, error: '文件不存在' }); return; }
      const action = match[2];
      if (req.method === 'GET' && !action) {
        const project = row.project ? store.prepare('SELECT name FROM projects WHERE id=?').get(row.project) : null;
        json(res, 200, { ok: true, file: { id: row.id, project: row.project, projectName: project ? project.name : '', folder: row.folder, name: row.name, size: row.size, ext: row.ext, sha256: row.sha256, created: row.created, deleted: row.deleted, parse_state: row.parse_state, parse_error: row.parse_error } }); return;
      }
      if (req.method === 'DELETE' && action === 'purge') {
        if (!row.deleted || row.parse_state === 'running') { json(res, 409, { ok: false, error: '请先移入回收站，并等待解析结束' }); return; }
        await removeFileRow(row); json(res, 200, { ok: true }); return;
      }
      if (req.method === 'DELETE' && !action) {
        store.prepare("UPDATE files SET deleted=?,parse_state=CASE WHEN parse_state='queued' THEN 'none' ELSE parse_state END WHERE id=?").run(new Date().toISOString(), row.id); json(res, 200, { ok: true }); return;
      }
      if (req.method === 'POST' && action === 'restore') { store.prepare('UPDATE files SET deleted=NULL WHERE id=?').run(row.id); json(res, 200, { ok: true }); return; }
      if (row.deleted) { json(res, 404, { ok: false, error: '文件位于回收站' }); return; }
      if (req.method === 'GET' && action === 'share') {
        // 旧接口曾经返回“打开本站再登录”的假链接；这里明确停掉，
        // 避免链接扫描器或旧客户端误打误撞创建分享。
        json(res, 405, { ok: false, error: '创建分享请用 POST /api/library/files/{id}/share' }); return;
      }
      if (req.method === 'POST' && action === 'share') {
        const payload = await body(req).catch(() => ({}));
        const result = await createShare(row, {
          days: payload.days,
          maxViews: payload.maxViews,
          blobPath: blob(row),
          parsedPath: parsed(row),
        });
        json(res, 200, result); return;
      }
      if (req.method === 'POST' && action === 'move') {
        const v = await body(req); const project = v.project || null;
        if (project && !store.prepare('SELECT id FROM projects WHERE id=? AND owner=?').get(project, owner)) throw new Error('项目不存在');
        store.prepare('UPDATE files SET project=?,folder=? WHERE id=?').run(project, folderName(v.folder), row.id); json(res, 200, { ok: true }); return;
      }
      if (req.method === 'POST' && action === 'parse') {
        if (!FORMATS.has(row.ext) || row.size > PARSE_LIMIT) { json(res, 422, { ok: false, error: '解析支持常见文本、PDF 和 Office 文档，最大 20 MiB；扫描件 OCR 未启用' }); return; }
        const queued = store.prepare("SELECT COUNT(*) AS n FROM files WHERE parse_state IN ('queued','running')").get().n;
        if (queued >= 20) { json(res, 429, { ok: false, error: '解析队列已满，请稍后重试' }); return; }
        if (!['queued', 'running'].includes(row.parse_state)) store.prepare("UPDATE files SET parse_state='queued',parse_error=NULL WHERE id=?").run(row.id);
        setTimeout(work, 0); json(res, 202, { ok: true }); return;
      }
      if (req.method === 'GET' && action === 'text') {
        if (row.parse_state !== 'ready') { json(res, 409, { ok: false, error: '解析尚未完成' }); return; }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': url.searchParams.has('download') ? `attachment; filename="${row.id}.md"` : 'inline', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        await pipeline(fs.createReadStream(parsed(row)), res); return;
      }
      if (req.method === 'GET' && action === 'download') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': row.size, 'Content-Disposition': `attachment; filename="download${row.ext}"; filename*=UTF-8''${encodeURIComponent(row.name)}`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        await pipeline(fs.createReadStream(blob(row)), res); return;
      }
      if (req.method === 'GET' && action === 'raw') {
        const inline = INLINE[row.ext];
        if (!inline) { json(res, 415, { ok: false, error: '该格式不支持在线预览，请下载后打开' }); return; }
        const file = blob(row);
        const stat = await fsp.stat(file).catch(() => null);
        if (!stat) { json(res, 404, { ok: false, error: '源文件缺失' }); return; }
        const headers = { 'Content-Type': inline, 'Cache-Control': 'private, max-age=0, must-revalidate', 'Accept-Ranges': 'bytes', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' };
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
        if (range && (range[1] || range[2])) {
          let start = range[1] ? Number(range[1]) : null;
          let end = range[2] ? Number(range[2]) : null;
          if (start === null) { start = Math.max(0, stat.size - Number(end)); end = stat.size - 1; }
          else if (end === null || end >= stat.size) end = stat.size - 1;
          if (start > end || start >= stat.size) {
            res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }); res.end(); return;
          }
          res.writeHead(206, { ...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size, 'Content-Length': end - start + 1 });
          await pipeline(fs.createReadStream(file, { start, end }), res); return;
        }
        res.writeHead(200, { ...headers, 'Content-Length': stat.size });
        await pipeline(fs.createReadStream(file), res); return;
      }
    }
    json(res, 404, { ok: false, error: '操作不存在' });
  } catch (error) {
    if (!res.headersSent) json(res, 400, { ok: false, error: error.code ? '存储操作失败，请稍后重试' : String(error.message).slice(0, 200) });
    else res.destroy();
  }
}
