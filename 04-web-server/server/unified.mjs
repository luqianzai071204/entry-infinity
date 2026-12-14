import { DatabaseSync } from 'node:sqlite';

const DB = process.env.EI_UNIFIED_DB || '<data-dir>/unified.sqlite';
const ARCHIVE_ROLES = new Set(['owner', 'admin']);

function clip(value, limit) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

/**
 * Search the derived archive + Calibre index.
 * The caller passes the authenticated user object; archive rows are only
 * returned to owner/admin, books are global.
 */
export function searchUnified(user, query, limit = 30) {
  const q = String(query || '').trim();
  if (!q || q.length > 100 || !user) return { results: [], available: false };
  const canArchive = ARCHIVE_ROLES.has(String(user.role || ''));
  const limitN = Math.max(1, Math.min(50, Number(limit) || 30));

  let db;
  try {
    db = new DatabaseSync(DB, { readOnly: true });
  } catch (error) {
    return { results: [], available: false, error: String(error?.message || error) };
  }

  try {
    let rows;
    if ([...q].length >= 3) {
      const phrase = '"' + q.replaceAll('"', '""') + '"';
      rows = db.prepare(`
        SELECT d.id, d.source, d.title, d.meta, d.open_url, d.updated_at,
               snippet(documents_fts, 2, '[', ']', ' … ', 40) AS snip,
               bm25(documents_fts, 0.0, 8.0, 1.0) AS rank
        FROM documents_fts
        JOIN documents d ON d.id = documents_fts.id
        WHERE documents_fts MATCH ?
          AND (d.source = 'book' OR (d.source = 'archive' AND ? = 1))
        ORDER BY rank
        LIMIT ?`).all(phrase, canArchive ? 1 : 0, limitN);
    } else {
      rows = db.prepare(`
        SELECT d.id, d.source, d.title, d.meta, d.open_url, d.updated_at,
               substr(d.text, max(1, instr(lower(d.text), lower(?)) - 60), 240) AS snip,
               0 AS rank
        FROM documents d
        WHERE (d.source = 'book' OR (d.source = 'archive' AND ? = 1))
          AND (instr(lower(d.text), lower(?)) > 0 OR instr(lower(d.title), lower(?)) > 0)
        ORDER BY (instr(lower(d.title), lower(?)) > 0) DESC, length(d.text) ASC
        LIMIT ?`).all(q, canArchive ? 1 : 0, q, q, q, limitN);
    }

    const results = rows.map((row) => {
      let meta = {};
      try { meta = JSON.parse(row.meta || '{}'); } catch {}
      return {
        id: row.id,
        type: row.source,
        title: row.title || '未命名',
        excerpt: clip(row.snip, 240),
        url: row.open_url || '',
        meta,
        score: row.rank ? -Number(row.rank) : 0,
        updatedAt: row.updated_at || '',
      };
    });
    return { results, available: true };
  } catch (error) {
    return { results: [], available: false, error: String(error?.message || error) };
  } finally {
    try { db.close(); } catch {}
  }
}

/**
 * Read a bounded set of indexed documents for the read-only AI layer.
 * The caller must pass the authenticated user; archive rows stay owner/admin only.
 * This never returns Entry's own files, only the derived archive + book index.
 */
export function readUnifiedDocs(user, ids, maxChars = 6000) {
  if (!user || !Array.isArray(ids)) return [];
  const canArchive = ARCHIVE_ROLES.has(String(user.role || ''));
  const wanted = ids.map((x) => String(x || '')).filter(Boolean).slice(0, 8);
  if (!wanted.length) return [];
  const limit = Math.max(200, Math.min(12000, Number(maxChars) || 6000));
  let db;
  try {
    db = new DatabaseSync(DB, { readOnly: true });
  } catch {
    return [];
  }
  try {
    const marks = wanted.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT d.id,d.source,d.title,d.text,d.meta,d.open_url,d.updated_at
      FROM documents d
      WHERE d.id IN (${marks})
        AND (d.source = 'book' OR (d.source = 'archive' AND ? = 1))
    `).all(...wanted, canArchive ? 1 : 0);
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    return wanted.map((id) => byId.get(id)).filter(Boolean).map((row) => {
      let meta = {};
      try { meta = JSON.parse(row.meta || '{}'); } catch {}
      return {
        id: row.id,
        source: row.source,
        title: row.title || '未命名',
        text: String(row.text || '').replace(/\r/g, '').slice(0, limit),
        url: row.open_url || '',
        meta,
        updatedAt: row.updated_at || '',
      };
    });
  } catch {
    return [];
  } finally {
    try { db.close(); } catch {}
  }
}
