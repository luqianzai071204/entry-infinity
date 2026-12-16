import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const DIR = process.env.EI_SHARE_DIR || '<data-dir>/share';
const DB_FILE = path.join(DIR, 'share.sqlite');
const SNAP_DIR = path.join(DIR, 'snapshots');
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.log', '.csv', '.json', '.html', '.htm', '.xml', '.yaml', '.yml']);

let db = null;

export function shareStore() {
  if (db) return db;
  fs.mkdirSync(SNAP_DIR, { recursive: true });
  db = new DatabaseSync(DB_FILE);
  try { db.exec('PRAGMA journal_mode=WAL'); } catch { /* 只读挂载时忽略 */ }
  db.exec(`
    CREATE TABLE IF NOT EXISTS share_links (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      file_id TEXT,
      file_name TEXT NOT NULL,
      kind TEXT NOT NULL,
      mime TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      days INTEGER NOT NULL,
      max_views INTEGER NOT NULL DEFAULT 0,
      views INTEGER NOT NULL DEFAULT 0,
      last_view TEXT,
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS share_token ON share_links(token_hash);
    CREATE INDEX IF NOT EXISTS share_expires ON share_links(expires_at);
  `);
  return db;
}

/** 外链内容必须默认脱敏：手机号、身份证、邮箱、银行卡、IP 都只保留可识别的一小段。 */
function sanitizeText(input) {
  return String(input)
    .replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, (m) => m.slice(0, 3) + '****' + m.slice(7))
    .replace(/(?<!\d)(\d{17}[0-9Xx])(?!\d)/g, (m) => m.slice(0, 6) + '********' + m.slice(14))
    .replace(/([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (m, local, domain) => local.slice(0, 2) + '***@' + domain)
    .replace(/(?<!\d)(\d{16,19})(?!\d)/g, (m) => m.slice(0, 4) + ' **** **** ' + m.slice(-4))
    .replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (m, a, b, c, d) => a + '.*.*.' + d);
}

export async function createShare(row, options = {}) {
  if (!row || !row.id) throw new Error('文件不存在');
  shareStore(); // 确保 snapshots 目录和表已就绪，再写快照
  const ext = String(row.ext || '').toLowerCase();
  const days = Math.max(1, Math.min(30, Number(options.days) || 7));
  const maxViews = Math.max(0, Math.min(10000, Number(options.maxViews) || 0));
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(16).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const created = new Date();
  const expires = new Date(created.getTime() + days * 86400000);

  let kind;
  let mime;
  let snapshot;
  let fileName = String(row.name || '未命名');

  if (IMAGE_EXT.has(ext)) {
    if (!options.blobPath || !fs.existsSync(options.blobPath)) throw new Error('原图不存在');
    const out = path.join(SNAP_DIR, id + '.png');
    const helper = process.env.EI_SHARE_IMAGE_HELPER || '/usr/local/libexec/share-image.py';
    const result = spawnSync('/usr/bin/python3', [helper, options.blobPath, out], { timeout: 90_000, encoding: 'utf8' });
    if (result.status !== 0 || !fs.existsSync(out)) throw new Error('图片脱敏失败：' + String(result.stderr || '').slice(0, 120));
    kind = 'image';
    mime = 'image/png';
    snapshot = out;
  } else {
    let text = '';
    if (options.parsedPath && fs.existsSync(options.parsedPath)) text = fs.readFileSync(options.parsedPath, 'utf8');
    if (!text && TEXT_EXT.has(ext) && options.blobPath && fs.existsSync(options.blobPath)) {
      text = fs.readFileSync(options.blobPath, 'utf8');
    }
    if (!text) {
      const error = new Error('这种格式暂时不能脱敏展示；可以下载后自己决定怎么发');
      error.status = 415;
      throw error;
    }
    const clean = sanitizeText(text);
    if (clean.length > 400_000) throw new Error('正文超过 40 万字符，暂不支持外链分享');
    snapshot = path.join(SNAP_DIR, id + '.txt');
    fs.writeFileSync(snapshot, clean, { mode: 0o600 });
    kind = 'text';
    mime = 'text/plain; charset=utf-8';
    if (ext === '.pdf') fileName = fileName.replace(/\.pdf$/i, '') + '（文本版）';
  }

  shareStore().prepare(`
    INSERT INTO share_links (id, owner, file_id, file_name, kind, mime, snapshot, token_hash, created, expires_at, days, max_views)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, String(row.owner || ''), row.id, fileName, kind, mime, snapshot, tokenHash,
    created.toISOString(), expires.toISOString(), days, maxViews);

  return {
    ok: true,
    id,
    token,
    path: '/share/' + token,
    url: 'https://entryinfinity.xyz/share/' + token,
    expiresAt: expires.toISOString(),
    days,
    kind,
    name: fileName,
  };
}

export function revokeShare(owner, shareId) {
  const result = shareStore().prepare('UPDATE share_links SET revoked=1 WHERE id=? AND owner=?').run(String(shareId), String(owner));
  return Boolean(result.changes);
}
