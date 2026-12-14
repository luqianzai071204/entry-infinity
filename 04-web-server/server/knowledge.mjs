import { DatabaseSync } from 'node:sqlite';

const DB = process.env.EI_KNOW_MEMORY_DB || '<data-dir>/knowledge/memory.sqlite';
const KNOW_ROLES = new Set(['owner', 'admin']);

function clip(value, limit) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function iso(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n).toISOString();
}

/**
 * Search the owner's memory store: memories, summaries and raw session events.
 * This is deliberately read-only and owner/admin only — the knowledge DB is a
 * private journal, not a shared archive.
 */
export function searchKnowledge(user, query, limit = 8, parts = {}) {
  const wantMem = parts.memories !== false;
  const wantSum = parts.summaries !== false;
  const wantEv = parts.events !== false;
  const q = String(query || '').trim();
  if (!q || q.length > 100 || !user) return { available: true, memories: [], summaries: [], events: [] };
  if (!KNOW_ROLES.has(String(user.role || ''))) return { available: true, memories: [], summaries: [], events: [] };
  const n = Math.max(1, Math.min(20, Number(limit) || 8));

  let db;
  try {
    db = new DatabaseSync(DB, { readOnly: true });
  } catch (error) {
    return { available: false, error: String(error?.message || error), memories: [], summaries: [], events: [] };
  }

  const cjk = [...q].length >= 3;
  const phrase = '"' + q.replaceAll('"', '""') + '"';

  try {
    let memRows = [];
    if (wantMem) {
      if (cjk) {
      memRows = db.prepare(`
        SELECT m.id, m.text, m.category, m.status, m.created_at,
               snippet(memory_fts, 0, '[', ']', ' … ', 26) AS snip,
               bm25(memory_fts) AS rank
        FROM memory_fts
        JOIN memories m ON m.id = memory_fts.memory_id
        WHERE memory_fts MATCH ?
          AND m.status IN ('accepted', 'candidate')
        ORDER BY rank
        LIMIT ?`).all(phrase, n);
    } else {
      // 两字关键词走包含匹配。先只取 id（走 status+updated_at 索引，避免为
      // 全部命中行计算 substr 摘要），再按 id 取详情。
      const memIds = db.prepare(`
        SELECT m.id FROM memories m
        WHERE m.status IN ('accepted', 'candidate')
          AND instr(lower(m.text), lower(?)) > 0
        ORDER BY m.updated_at DESC
        LIMIT ?`).all(q, n).map((row) => row.id);
      const detail = db.prepare(`
        SELECT m.id, m.text, m.category, m.status, m.created_at,
               substr(m.text, max(1, instr(lower(m.text), lower(?)) - 40), 200) AS snip,
               0 AS rank
        FROM memories m WHERE m.id = ?`);
      memRows = memIds.map((id) => detail.get(q, id)).filter(Boolean);
      }
    }

    let sumRows = [];
    if (wantSum) {
      if (cjk) {
      sumRows = db.prepare(`
        SELECT s.id, s.title, s.level, s.summary, s.created_at,
               snippet(summary_fts, 0, '[', ']', ' … ', 26) AS snip,
               bm25(summary_fts) AS rank
        FROM summary_fts
        JOIN summaries s ON s.id = summary_fts.summary_id
        WHERE summary_fts MATCH ? AND s.status = 'active'
        ORDER BY rank
        LIMIT ?`).all(phrase, Math.min(4, n));
    } else {
      sumRows = db.prepare(`
        SELECT s.id, s.title, s.level, s.summary, s.created_at,
               substr(s.summary, 1, 200) AS snip, 0 AS rank
        FROM summaries s
        WHERE s.status = 'active'
          AND (instr(lower(s.title), lower(?)) > 0 OR instr(lower(s.summary), lower(?)) > 0)
        ORDER BY s.created_at DESC
        LIMIT ?`).all(q, q, Math.min(4, n));
      }
    }

    let evRows = [];
    if (wantEv) {
      if (cjk) {
      evRows = db.prepare(`
        SELECT e.id, e.session_id, e.session_title, e.role, e.created_at,
               snippet(event_fts, 0, '[', ']', ' … ', 26) AS snip,
               bm25(event_fts) AS rank
        FROM event_fts
        JOIN events e ON e.id = event_fts.event_id
        WHERE event_fts MATCH ?
        ORDER BY rank
        LIMIT ?`).all(phrase, Math.min(6, n));
    } else {
      evRows = db.prepare(`
        SELECT e.id, e.session_id, e.session_title, e.role, e.created_at,
               substr(e.body, max(1, instr(lower(e.body), lower(?)) - 30), 180) AS snip,
               0 AS rank
        FROM events e
        WHERE instr(lower(e.body), lower(?)) > 0
        ORDER BY e.created_at DESC
        LIMIT ?`).all(q, q, Math.min(6, n));
      }
    }

    const memories = memRows.map((row) => ({
      id: row.id,
      type: 'memory',
      title: clip(String(row.text || '').split('\n')[0], 60) || '记忆',
      excerpt: clip(row.snip, 240),
      url: '/pdlm/knowledge.html',
      ref: row.id,
      meta: { category: row.category, status: row.status },
      score: row.rank ? -Number(row.rank) : 0,
      updatedAt: iso(row.created_at),
    }));

    const summaries = sumRows.map((row) => ({
      id: row.id,
      type: 'summary',
      title: clip(row.title, 60) || '会话摘要',
      excerpt: clip(row.snip || row.summary, 240),
      url: '/pdlm/knowledge.html',
      ref: row.id,
      meta: { level: row.level },
      score: row.rank ? -Number(row.rank) : 0,
      updatedAt: iso(row.created_at),
    }));

    const events = evRows.map((row) => ({
      id: row.id,
      type: 'event',
      title: clip(row.session_title, 60) || (row.role === 'user' ? '你说过' : '会话片段'),
      excerpt: clip(row.snip, 240),
      url: '/dsh',
      ref: row.id,
      meta: { session: row.session_id, role: row.role },
      score: row.rank ? -Number(row.rank) : 0,
      updatedAt: iso(row.created_at),
    }));

    return { available: true, memories, summaries, events };
  } catch (error) {
    return { available: false, error: String(error?.message || error), memories: [], summaries: [], events: [] };
  } finally {
    try { db.close(); } catch { /* noop */ }
  }
}
