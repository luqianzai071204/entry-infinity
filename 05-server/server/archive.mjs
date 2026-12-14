import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { expandQuery, bigramScore, mergeExpansion, rerank } from './semantics.mjs'

const DB_PATH = process.env.ARCHIVE_DB_PATH || '<data-dir>/archive.sqlite'
const LIBRARY_ROOT = process.env.GPT_LIBRARY_ROOT || '<home>/Documents/archives/chatgpt/library'
const RAW_ROOT = process.env.GPT_RAW_ROOT || '<home>/Documents/archives/chatgpt/raw/chatgpt-export-20261128'
const ARCHIVE_DB_SRC = process.env.GPT_ARCHIVE_DB || path.join(LIBRARY_ROOT, '00_档案馆/_data/archive.db')
const LIBRARY_DB_SRC = process.env.GPT_LIBRARY_DB || path.join(LIBRARY_ROOT, '_search/library.sqlite')
const SESSION_DB_PATH = process.env.SESSION_DB_PATH || '<data-dir>/chat-infinity.sqlite'

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true })
const db = new DatabaseSync(DB_PATH)
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA wal_autocheckpoint = 1000;
PRAGMA journal_size_limit = 33554432;
`)

const now = () => Date.now()
const sha1 = (value) => crypto.createHash('sha1').update(String(value)).digest('hex')
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex')

const all = (sql, ...args) => db.prepare(sql).all(...args)
const get = (sql, ...args) => db.prepare(sql).get(...args)

function createSchema() {
  db.exec(`
CREATE TABLE IF NOT EXISTS archive_series (
  series_id TEXT PRIMARY KEY, name TEXT NOT NULL, scope TEXT, access TEXT, item_count INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS archive_cases (
  case_id TEXT PRIMARY KEY, series_id TEXT, title TEXT, scope TEXT, source_zones TEXT,
  access TEXT, item_count INTEGER DEFAULT 0, conversation_count INTEGER DEFAULT 0,
  attachment_count INTEGER DEFAULT 0, book_count INTEGER DEFAULT 0,
  archive_doc_count INTEGER DEFAULT 0, metadata_count INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS archive_sources (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, root TEXT NOT NULL, manifest_hash TEXT,
  snapshot_at INTEGER, verified_at INTEGER, meta TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS archive_items (
  item_id TEXT PRIMARY KEY,
  item_type TEXT NOT NULL,
  title TEXT NOT NULL,
  series_id TEXT,
  case_id TEXT,
  parent_id TEXT,
  source_id TEXT,
  source_dat TEXT,
  source_root_id TEXT,
  source_path TEXT,
  text_path TEXT,
  fulltext_path TEXT,
  analysis_path TEXT,
  status TEXT,
  version_of TEXT,
  duplicate_of TEXT,
  hash TEXT,
  truncated INTEGER DEFAULT 0,
  original_chars INTEGER DEFAULT 0,
  page_count INTEGER DEFAULT 0,
  access TEXT,
  tags TEXT,
  created TEXT,
  updated TEXT,
  note TEXT,
  pending_reason TEXT,
  review_by TEXT,
  see_also TEXT,
  assign_rule TEXT,
  confidence REAL DEFAULT 0.7,
  sensitivity TEXT NOT NULL DEFAULT 'L2',
  authority TEXT NOT NULL DEFAULT 'evidence',
  imported_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS archive_items_type ON archive_items(item_type);
CREATE INDEX IF NOT EXISTS archive_items_series ON archive_items(series_id);
CREATE INDEX IF NOT EXISTS archive_items_case ON archive_items(case_id);
CREATE INDEX IF NOT EXISTS archive_items_source ON archive_items(source_dat);
CREATE INDEX IF NOT EXISTS archive_items_sensitivity ON archive_items(sensitivity);

CREATE TABLE IF NOT EXISTS archive_docs (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  doc_type TEXT NOT NULL,
  authority TEXT NOT NULL DEFAULT 'evidence',
  title TEXT NOT NULL,
  source_path TEXT,
  source_id TEXT,
  conv_id TEXT,
  role TEXT,
  seq INTEGER,
  doc_date TEXT,
  text TEXT NOT NULL,
  chars INTEGER NOT NULL DEFAULT 0,
  hash TEXT NOT NULL,
  sensitivity TEXT NOT NULL DEFAULT 'L2',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS archive_docs_item ON archive_docs(item_id);
CREATE INDEX IF NOT EXISTS archive_docs_conv ON archive_docs(conv_id);

CREATE TABLE IF NOT EXISTS archive_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  item_id TEXT,
  ordinal INTEGER NOT NULL,
  heading TEXT,
  text TEXT NOT NULL,
  char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL,
  hash TEXT NOT NULL,
  authority TEXT NOT NULL DEFAULT 'evidence',
  sensitivity TEXT NOT NULL DEFAULT 'L2',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS archive_chunks_doc ON archive_chunks(doc_id);
CREATE INDEX IF NOT EXISTS archive_chunks_item ON archive_chunks(item_id);
CREATE INDEX IF NOT EXISTS archive_chunks_sensitivity ON archive_chunks(sensitivity);

CREATE TABLE IF NOT EXISTS archive_assets (
  source_dat TEXT PRIMARY KEY,
  item_id TEXT,
  filename TEXT,
  source_root_id TEXT,
  relative_path TEXT,
  exists_local INTEGER DEFAULT 1,
  size_bytes INTEGER DEFAULT 0,
  mime TEXT,
  state TEXT NOT NULL DEFAULT 'mapped',
  referenced INTEGER DEFAULT 0,
  sensitivity TEXT NOT NULL DEFAULT 'L1',
  note TEXT
);
CREATE INDEX IF NOT EXISTS archive_assets_state ON archive_assets(state);
CREATE INDEX IF NOT EXISTS archive_assets_item ON archive_assets(item_id);

CREATE TABLE IF NOT EXISTS archive_entities (
  entity_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  aliases TEXT,
  entry TEXT,
  sensitivity TEXT NOT NULL DEFAULT 'L2'
);
CREATE TABLE IF NOT EXISTS archive_entity_mentions (
  entity_id TEXT NOT NULL,
  doc_id TEXT,
  hits INTEGER NOT NULL DEFAULT 1,
  sensitivity TEXT NOT NULL DEFAULT 'L2'
);
CREATE INDEX IF NOT EXISTS archive_entity_mentions_doc ON archive_entity_mentions(doc_id);

CREATE TABLE IF NOT EXISTS archive_terms (
  term TEXT NOT NULL,
  item_id TEXT NOT NULL,
  weight REAL DEFAULT 1,
  term_type TEXT,
  PRIMARY KEY (term, item_id)
);
CREATE TABLE IF NOT EXISTS archive_links (
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  pred TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (src, dst, pred)
);
CREATE TABLE IF NOT EXISTS archive_import_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  stats TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE VIRTUAL TABLE IF NOT EXISTS archive_fts USING fts5(
  text,
  title,
  chunk_id UNINDEXED,
  doc_id UNINDEXED,
  item_id UNINDEXED,
  sensitivity UNINDEXED,
  tokenize='trigram'
);
`)
}

let schemaReady = false
export function initArchive() {
  if (!schemaReady) {
    createSchema()
    schemaReady = true
  }
  return true
}

export function resetArchive() {
  db.exec(`
DROP TABLE IF EXISTS archive_fts;
DROP TABLE IF EXISTS archive_chunks;
DROP TABLE IF EXISTS archive_docs;
DROP TABLE IF EXISTS archive_items;
DROP TABLE IF EXISTS archive_assets;
DROP TABLE IF EXISTS archive_entities;
DROP TABLE IF EXISTS archive_entity_mentions;
DROP TABLE IF EXISTS archive_terms;
DROP TABLE IF EXISTS archive_links;
DROP TABLE IF EXISTS archive_series;
DROP TABLE IF EXISTS archive_cases;
DROP TABLE IF EXISTS archive_sources;
DROP TABLE IF EXISTS archive_import_runs;
`)
  schemaReady = false
  createSchema()
  schemaReady = true
}

function textOfFile(filePath) {
  if (!filePath) return ''
  const candidates = path.isAbsolute(filePath)
    ? [filePath]
    : [path.join(LIBRARY_ROOT, '00_档案馆', filePath), path.join(LIBRARY_ROOT, filePath)]
  for (const absolute of candidates) {
    try {
      const stat = fs.statSync(absolute)
      if (!stat.isFile() || stat.size > 80 * 1024 * 1024) continue
      return fs.readFileSync(absolute, 'utf8')
    } catch {}
  }
  return ''
}

function sensitivityFor(itemType, access) {
  if (itemType === 'metadata') return 'L4'
  if (String(access || '').toLowerCase().includes('private')) return 'L2'
  if (itemType === 'book') return 'L2'
  return 'L1'
}

function authorityFor(itemType) {
  if (itemType === 'book') return 'derived'
  if (itemType === 'formal') return 'formal'
  return 'evidence'
}

/**
 * 按「码点」切块。数据库里的 chars / char_start / char_end 与 SQLite 的
 * length()、substr() 一样按码点计数，若用 JS 的 UTF-16 length 会与库内语义错位
 * （带 emoji 的文档会出现 chars 与 length(text) 不一致、char_end 越界）。
 */
function chunkText(text, { maxChars = 1200, overlap = 120 } = {}) {
  const source = String(text || '').replace(/\r\n/g, '\n')
  if (!source.trim()) return []
  const points = Array.from(source)
  const chunks = []
  let cursor = 0
  let heading = ''
  while (cursor < points.length) {
    const end = Math.min(points.length, cursor + maxChars)
    let slice = points.slice(cursor, end).join('')
    if (end < points.length) {
      const lastBreak = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('\n'))
      if (lastBreak > 0 && codePointLength(slice.slice(0, lastBreak)) > maxChars * 0.55) {
        slice = slice.slice(0, lastBreak)
      }
    }
    const rawLength = codePointLength(slice)
    const lead = rawLength - codePointLength(slice.trimStart())
    const value = slice.trim()
    const headingMatch = value.match(/(?:^|\n)#{1,4}\s+([^\n]{1,80})/)
    if (headingMatch) heading = headingMatch[1].trim()
    if (value) {
      chunks.push({
        heading,
        text: value,
        charStart: cursor + lead,
        charEnd: cursor + lead + codePointLength(value),
      })
    }
    if (cursor + rawLength >= points.length || rawLength <= overlap) break
    cursor += Math.max(1, rawLength - overlap)
  }
  return chunks
}

function insertChunkFts(chunk) {
  db.prepare('INSERT INTO archive_fts (text, title, chunk_id, doc_id, item_id, sensitivity) VALUES (?, ?, ?, ?, ?, ?)')
    .run(chunk.text, chunk.title || '', chunk.id, chunk.doc_id, chunk.item_id || '', chunk.sensitivity || 'L2')
}

function insertDocWithChunks(doc) {
  const inserted = get('SELECT id FROM archive_docs WHERE id = ?', doc.id)
  if (inserted) return 0
  // 先统一换行再切片：否则 chunk 的码点偏移是基于「\n 归一化后的文本」，
  // 而 docs.text 还是原始 \r\n，substr 校验必然对不上。
  const text = String(doc.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  db.prepare(`
    INSERT INTO archive_docs (id, item_id, doc_type, authority, title, source_path, source_id, conv_id, role, seq, doc_date, text, chars, hash, sensitivity, metadata, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    doc.id, doc.item_id || null, doc.doc_type, doc.authority || 'evidence', doc.title || '',
    doc.source_path || '', doc.source_id || '', doc.conv_id || '', doc.role || '',
    Number(doc.seq || 0), doc.doc_date || '', text, codePointLength(text), sha1(text),
    doc.sensitivity || 'L2', JSON.stringify(doc.metadata || {}), now()
  )
  let count = 0
  for (const chunk of chunkText(text)) {
    const chunkId = `chk_${sha1(`${doc.id}|${chunk.charStart}|${chunk.text}`).slice(0, 24)}`
    db.prepare(`
      INSERT INTO archive_chunks (id, doc_id, item_id, ordinal, heading, text, char_start, char_end, hash, authority, sensitivity, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      chunkId, doc.id, doc.item_id || null, count, chunk.heading || '', chunk.text,
      chunk.charStart, chunk.charEnd, sha1(chunk.text), doc.authority || 'evidence',
      doc.sensitivity || 'L2', now()
    )
    insertChunkFts({
      id: chunkId, doc_id: doc.id, item_id: doc.item_id || null,
      text: chunk.text, title: doc.title || '', sensitivity: doc.sensitivity || 'L2',
    })
    count += 1
  }
  return count
}

function readManifestHash() {
  try {
    const file = path.join(RAW_ROOT, '_manifest/source_manifest.json')
    return sha256(fs.readFileSync(file))
  } catch {
    return ''
  }
}

function scanRawReferences() {
  const refs = new Set()
  try {
    for (const file of fs.readdirSync(RAW_ROOT)) {
      if (!/^conversations-\d+\.json$/.test(file)) continue
      const text = fs.readFileSync(path.join(RAW_ROOT, file), 'utf8')
      for (const match of text.matchAll(/file_[0-9a-f]{20,}\.(?:dat|png|jpg|jpeg|webp|gif|pdf|docx?|xlsx?|zip|txt)/gi)) {
        refs.add(match[0])
      }
    }
  } catch {}
  return refs
}

export function importArchive({ reset = false, scanReferences = true } = {}) {
  if (reset) resetArchive()
  initArchive()
  const startedAt = now()
  const stats = {
    items: 0, docs: 0, chunks: 0, sources: 0, assets: 0, extraAssets: 0,
    entities: 0, mentions: 0, series: 0, cases: 0, terms: 0, errors: [],
  }
  let archiveSource
  let librarySource
  try {
    archiveSource = new DatabaseSync(ARCHIVE_DB_SRC, { readOnly: true })
    librarySource = new DatabaseSync(LIBRARY_DB_SRC, { readOnly: true })
  } catch (error) {
    return { ...stats, error: error.message, startedAt, finishedAt: now() }
  }

  db.exec('BEGIN')
  try {
    const itemRows = archiveSource.prepare('SELECT * FROM items').all()
    const insertItem = db.prepare(`
      INSERT OR REPLACE INTO archive_items (
        item_id, item_type, title, series_id, case_id, parent_id, source_id, source_dat,
        source_root_id, source_path, text_path, fulltext_path, analysis_path, status,
        version_of, duplicate_of, hash, truncated, original_chars, page_count, access, tags,
        created, updated, note, pending_reason, review_by, see_also, assign_rule, confidence,
        sensitivity, authority, imported_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const itemById = new Map()
    for (const row of itemRows) {
      const sensitivity = sensitivityFor(row.item_type, row.access)
      const authority = authorityFor(row.item_type)
      insertItem.run(
        row.item_id, row.item_type, row.title || row.item_id, row.series_id || null, row.case_id || null,
        row.parent_id || null, row.source_id || null, row.source_dat || null, row.source_root_id || null,
        row.source_path || null, row.text_path || null, row.fulltext_path || null, row.analysis_path || null,
        row.status || null, row.version_of || null, row.duplicate_of || null, row.hash || null,
        String(row.truncated).toLowerCase() === 'true' || row.truncated === '1' ? 1 : 0,
        Number(row.original_chars || 0), Number(row.page_count || 0), row.access || null, row.tags || null,
        row.created || null, row.updated || null, row.note || null, row.pending_reason || null,
        row.review_by || null, row.see_also || null, row.assign_rule || null, Number(row.confidence || 0.7),
        sensitivity, authority, now()
      )
      itemById.set(row.item_id, { ...row, sensitivity, authority })
      stats.items += 1
    }

    for (const row of archiveSource.prepare('SELECT * FROM series').all()) {
      db.prepare('INSERT OR REPLACE INTO archive_series (series_id, name, scope, access, item_count) VALUES (?, ?, ?, ?, ?)')
        .run(row.series_id, row.name || row.series_id, row.scope || '', row.access || '', Number(row.item_count || 0))
      stats.series += 1
    }
    for (const row of archiveSource.prepare('SELECT * FROM cases').all()) {
      db.prepare(`INSERT OR REPLACE INTO archive_cases (case_id, series_id, title, scope, source_zones, access, item_count, conversation_count, attachment_count, book_count, archive_doc_count, metadata_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        row.case_id, row.series_id || null, row.title || row.case_id, row.scope || '', row.source_zones || '',
        row.access || '', Number(row.item_count || 0), Number(row.conversation_count || 0),
        Number(row.attachment_count || 0), Number(row.book_count || 0), Number(row.archive_doc_count || 0),
        Number(row.metadata_count || 0)
      )
      stats.cases += 1
    }
    for (const row of archiveSource.prepare('SELECT * FROM sources').all()) {
      const item = itemById.get(row.item_id)
      db.prepare(`INSERT OR REPLACE INTO archive_assets (source_dat, item_id, filename, source_root_id, relative_path, exists_local, size_bytes, mime, state, referenced, sensitivity, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        row.source_dat, row.item_id || null, row.filename || '', row.source_root_id || '',
        row.relative_path || '', row.exists_local === 'true' || row.exists_local === '1' ? 1 : 0,
        Number(row.size_bytes || 0), '', 'mapped', 0,
        item?.sensitivity || 'L1', row.note || ''
      )
      stats.assets += 1
      stats.sources += 1
    }
    for (const row of archiveSource.prepare('SELECT * FROM terms').all()) {
      const result = db.prepare('INSERT OR IGNORE INTO archive_terms (term, item_id, weight, term_type) VALUES (?, ?, ?, ?)')
        .run(row.term, row.item_id, Number(row.weight || 1), row.term_type || '')
      if (result.changes) stats.terms += 1
    }

    const convItem = new Map()
    const attachmentItemByTitle = new Map()
    for (const item of itemById.values()) {
      if (item.item_type === 'conversation' && item.source_id) convItem.set(item.source_id, item)
      if (item.item_type === 'attachment') attachmentItemByTitle.set(String(item.title || '').trim(), item)
    }

    const docs = librarySource.prepare('SELECT * FROM docs').all()
    for (const row of docs) {
      if (!row.text || !String(row.text).trim()) continue
      const item = row.source_type === 'conversation'
        ? convItem.get(row.conv_id) || convItem.get(row.source_id)
        : attachmentItemByTitle.get(String(row.title || '').trim()) || null
      const insertedChunks = insertDocWithChunks({
        id: `gpt_doc_${row.id}`,
        item_id: item?.item_id || null,
        doc_type: row.source_type === 'attachment' ? 'attachment_text' : 'conversation_message',
        authority: 'evidence',
        title: row.title || '',
        source_path: '',
        source_id: row.source_id || '',
        conv_id: row.conv_id || '',
        role: row.role || '',
        seq: Number(row.seq || 0),
        doc_date: row.date || '',
        text: row.text,
        sensitivity: item?.sensitivity || 'L1',
        metadata: { sourceType: row.source_type, chars: row.chars },
      })
      stats.docs += 1
      stats.chunks += insertedChunks
    }

    for (const item of itemById.values()) {
      if (item.text_path && ['book', 'archive_doc'].includes(item.item_type)) {
        const text = textOfFile(item.text_path)
        if (!text.trim()) continue
        const docType = item.item_type === 'book' ? 'book_text' : 'archive_doc_text'
        stats.chunks += insertDocWithChunks({
          id: `item_${item.item_id}`,
          item_id: item.item_id,
          doc_type: docType,
          authority: item.authority,
          title: item.title,
          source_path: item.text_path,
          source_id: item.source_id || '',
          text,
          sensitivity: item.sensitivity,
          metadata: { itemType: item.item_type, originalChars: item.original_chars },
        })
        stats.docs += 1
      }
      if (item.item_type === 'conversation' && item.analysis_path) {
        const text = textOfFile(item.analysis_path)
        if (!text.trim()) continue
        stats.chunks += insertDocWithChunks({
          id: `analysis_${item.item_id}`,
          item_id: item.item_id,
          doc_type: 'analysis',
          authority: 'derived',
          title: `${item.title}（精读分析）`,
          source_path: item.analysis_path,
          source_id: item.source_id || '',
          text,
          sensitivity: 'L2',
          metadata: { itemType: item.item_type, derived: true },
        })
        stats.docs += 1
      }
    }

    try {
      const entities = librarySource.prepare('SELECT * FROM entities').all()
      for (const row of entities) {
        db.prepare('INSERT OR REPLACE INTO archive_entities (entity_id, name, category, aliases, entry, sensitivity) VALUES (?, ?, ?, ?, ?, ?)')
          .run(row.entity_id, row.name, row.category || 'unknown', row.aliases || '[]', row.entry || '', row.sensitivity || 'L2')
        stats.entities += 1
      }
      const mentions = librarySource.prepare('SELECT * FROM entity_mentions').all()
      for (const row of mentions) {
        db.prepare('INSERT INTO archive_entity_mentions (entity_id, doc_id, hits, sensitivity) VALUES (?, ?, ?, ?)')
          .run(row.entity_id, `gpt_doc_${row.doc_id}`, Number(row.hits || 1), 'L2')
        stats.mentions += 1
      }
    } catch (error) {
      stats.errors.push(`entities: ${error.message}`)
    }

    const references = scanReferences ? scanRawReferences() : new Set()
    try {
      const datFiles = fs.readdirSync(RAW_ROOT).filter((file) => file.endsWith('.dat'))
      for (const file of datFiles) {
        const exists = get('SELECT source_dat FROM archive_assets WHERE source_dat = ?', file)
        if (exists) {
          db.prepare('UPDATE archive_assets SET referenced = ? WHERE source_dat = ?')
            .run(references.has(file) ? 1 : 0, file)
          continue
        }
        const stat = fs.statSync(path.join(RAW_ROOT, file))
        db.prepare(`INSERT INTO archive_assets (source_dat, filename, exists_local, size_bytes, state, referenced, sensitivity, note)
          VALUES (?, ?, 1, ?, 'cold_orphan', ?, 'L1', 'raw extra DAT, not in curated sources')`).run(
          file, file, stat.size, references.has(file) ? 1 : 0
        )
        stats.extraAssets += 1
      }
    } catch (error) {
      stats.errors.push(`assets: ${error.message}`)
    }

    db.prepare(`INSERT INTO archive_sources (id, kind, root, manifest_hash, snapshot_at, verified_at, meta)
      VALUES ('gpt_library', 'curated', ?, ?, ?, ?, ?)`).run(
      LIBRARY_ROOT, readManifestHash(), now(), now(), JSON.stringify({ sourceDb: ARCHIVE_DB_SRC, libraryDb: LIBRARY_DB_SRC })
    )
    db.prepare(`INSERT INTO archive_sources (id, kind, root, snapshot_at, meta)
      VALUES ('gpt_raw', 'raw', ?, ?, ?)`).run(RAW_ROOT, now(), JSON.stringify({ manifest: '_manifest/source_manifest.json' }))

    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    stats.errors.push(error.message)
  }
  try { archiveSource.close() } catch {}
  try { librarySource.close() } catch {}
  const finishedAt = now()
  db.prepare('INSERT OR REPLACE INTO archive_import_runs (id, kind, status, stats, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`run_${finishedAt}`, 'gpt-archive', stats.errors.length ? 'partial' : 'ok', JSON.stringify(stats), startedAt, finishedAt)
  return { ...stats, startedAt, finishedAt }
}

function snippetFor(text, query, max = 300) {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  const index = value.toLowerCase().indexOf(String(query || '').toLowerCase())
  if (index < 0) return value.slice(0, max)
  const start = Math.max(0, index - 100)
  return `${start > 0 ? '…' : ''}${value.slice(start, start + max)}${start + max < value.length ? '…' : ''}`
}

function codePointLength(value) {
  return Array.from(String(value || '')).length
}

function queryTerms(query) {
  const raw = String(query || '').trim()
  if (!raw) return []
  const stripped = raw
    .replace(/(?:请问|请帮我|帮我|我想知道|我想问|之前|上次|以前|说过|说的|是什么|什么|怎么|如何|为什么|哪个|哪些|吗|呢|吧|的|了|一下|关于|这个|那个|还有|以及)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  const parts = stripped.split(/\s+/).filter((part) => part.length >= 2)
  const terms = []
  const push = (value) => {
    if (value && value.length >= 2 && !terms.includes(value)) terms.push(value)
  }
  for (const part of parts) {
    push(part)
    if (part.length >= 4) {
      for (let index = 0; index <= part.length - 3; index += 1) push(part.slice(index, index + 3))
    }
    if (part.length > 6) {
      for (let index = 0; index <= part.length - 4; index += 2) push(part.slice(index, index + 4))
    }
  }
  if (!terms.length && raw.length >= 3) push(raw)
  if (!terms.length && raw.length === 1) terms.push(raw)
  return terms.slice(0, 10)
}

export function searchArchive(query, { limit = 6, includeSensitive = false, extraTerms = [] } = {}) {
  initArchive()
  const q = String(query || '').trim()
  if (!q) return []
  const safeLimit = Math.min(Math.max(Number(limit) || 6, 1), 30)
  const out = []
  const seen = new Set()
  const add = (row) => {
    if (!row.itemId) return
    const key = row.itemId
    if (seen.has(key)) return
    seen.add(key)
    out.push(row)
  }
  const terms = queryTerms(q)
  const compactQuery = q.replace(/\s+/g, '')
  // 精确 ID / 前缀命中：搜 "C033" 或 "ATT-" 时先直接落到档案项，
  // 否则 tri-gram 会把 ID 当成普通词，返回一堆无关片段。
  const idLike = /^[A-Z]{1,4}-[0-9A-Z-]*$/i.test(q) || /^C\d{2,4}$/i.test(q)
  if (idLike) {
    const upper = q.toUpperCase()
    const exact = get('SELECT * FROM archive_items WHERE item_id = ?', upper)
    if (exact) {
      const first = get(`
        SELECT c.id AS chunkId, c.doc_id AS docId, c.item_id AS itemId, c.text, c.authority, c.sensitivity,
               d.title AS docTitle
        FROM archive_chunks c JOIN archive_docs d ON d.id = c.doc_id
        WHERE c.item_id = ? ORDER BY c.doc_id, c.ordinal LIMIT 1`, exact.item_id)
      add({
        chunkId: first?.chunkId || '', docId: first?.docId || '', itemId: exact.item_id,
        title: exact.title || exact.item_id, docTitle: first?.docTitle || '',
        text: first?.text || '', snippet: snippetFor(first?.text || '', q),
        authority: first?.authority || exact.authority || 'evidence',
        sensitivity: exact.sensitivity || 'L2', itemType: exact.item_type || '',
        score: 3, titleMatch: true, idMatch: true,
      })
    } else if (upper.endsWith('-')) {
      for (const item of all('SELECT item_id, title, item_type, sensitivity, authority FROM archive_items WHERE item_id LIKE ? ORDER BY item_id LIMIT ?', `${upper}%`, safeLimit)) {
        add({
          chunkId: '', docId: '', itemId: item.item_id, title: item.title || item.item_id, docTitle: '',
          text: '', snippet: '', authority: item.authority || 'evidence',
          sensitivity: item.sensitivity || 'L2', itemType: item.item_type || '',
          score: 2.5, titleMatch: true, idMatch: true,
        })
      }
    }
  }
  if (compactQuery.length >= 1) {
    try {
      for (const row of all(`
        SELECT c.id AS chunkId, c.doc_id AS docId, c.item_id AS itemId, c.text, c.authority, c.sensitivity,
               d.title AS docTitle, i.title AS itemTitle, i.item_type AS itemType
        FROM archive_docs d
        JOIN archive_chunks c ON c.doc_id = d.id
        LEFT JOIN archive_items i ON i.item_id = d.item_id
        WHERE (REPLACE(d.title, ' ', '') LIKE ? OR REPLACE(COALESCE(i.title, ''), ' ', '') LIKE ?)
          AND d.item_id IS NOT NULL AND d.item_id != ''
          AND (? = 1 OR c.sensitivity != 'L4')
        GROUP BY COALESCE(c.item_id, c.doc_id)
        ORDER BY d.item_id
        LIMIT ?
      `, `%${compactQuery}%`, `%${compactQuery}%`, includeSensitive ? 1 : 0, safeLimit)) {
        add({
          chunkId: row.chunkId, docId: row.docId, itemId: row.itemId || '',
          title: row.itemTitle || row.docTitle || row.itemId || '档案',
          docTitle: row.docTitle || '',
          text: row.text, snippet: snippetFor(row.text, q),
          authority: row.authority, sensitivity: row.sensitivity,
          itemType: row.itemType || '', score: 1, titleMatch: true,
        })
      }
    } catch (error) {
      console.warn('[archive] title search failed:', error.message)
    }
  }
  for (const term of terms) {
    if (codePointLength(term) >= 3) {
      try {
        for (const row of all(`
          SELECT c.id AS chunkId, c.doc_id AS docId, c.item_id AS itemId, c.text, c.authority, c.sensitivity,
                 d.title AS docTitle, i.title AS itemTitle, i.item_type AS itemType, bm25(archive_fts) AS rank
          FROM archive_fts
          JOIN archive_chunks c ON c.id = archive_fts.chunk_id
          JOIN archive_docs d ON d.id = c.doc_id
          LEFT JOIN archive_items i ON i.item_id = c.item_id
          WHERE archive_fts MATCH ? AND c.item_id IS NOT NULL AND c.item_id != ''
            AND (? = 1 OR c.sensitivity != 'L4')
          ORDER BY rank LIMIT ?
        `, `"${term.replace(/"/g, '""')}"`, includeSensitive ? 1 : 0, safeLimit)) {
          add({
            chunkId: row.chunkId, docId: row.docId, itemId: row.itemId || '',
            title: row.itemTitle || row.docTitle || row.itemId || '档案',
            docTitle: row.docTitle || '',
            text: row.text, snippet: snippetFor(row.text, term),
            authority: row.authority, sensitivity: row.sensitivity,
            itemType: row.itemType || '', score: Math.max(0.05, 1 / (1 + Math.abs(Number(row.rank) || 0))), titleMatch: false,
          })
        }
      } catch (error) {
        console.warn('[archive] fts search failed, fallback to like:', error.message)
      }
    }
    if (!out.length || codePointLength(term) < 3) {
      for (const row of all(`
        SELECT c.id AS chunkId, c.doc_id AS docId, c.item_id AS itemId, c.text, c.authority, c.sensitivity,
               d.title AS docTitle, i.title AS itemTitle, i.item_type AS itemType
        FROM archive_chunks c JOIN archive_docs d ON d.id = c.doc_id
        LEFT JOIN archive_items i ON i.item_id = c.item_id
        WHERE c.text LIKE ? AND c.item_id IS NOT NULL AND c.item_id != ''
          AND (? = 1 OR c.sensitivity != 'L4')
        ORDER BY c.created_at DESC LIMIT ?
      `, `%${term.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`, includeSensitive ? 1 : 0, safeLimit)) {
        add({
          chunkId: row.chunkId, docId: row.docId, itemId: row.itemId || '',
          title: row.itemTitle || row.docTitle || row.itemId || '档案',
          docTitle: row.docTitle || '', text: row.text, snippet: snippetFor(row.text, term),
          authority: row.authority, sensitivity: row.sensitivity, itemType: row.itemType || '', score: 0.3, titleMatch: false,
        })
      }
    }
  }
  // 语义补齐：字面召回不足时才补同义说法，并要求与原词共享至少一个字。
  for (const alt of mergeExpansion(q, extraTerms, { max: 8 })) {
    if (out.length >= safeLimit) break
    try {
      for (const row of all(`
        SELECT c.id AS chunkId, c.doc_id AS docId, c.item_id AS itemId, c.text, c.authority, c.sensitivity,
               d.title AS docTitle, i.title AS itemTitle, i.item_type AS itemType
        FROM archive_chunks c JOIN archive_docs d ON d.id = c.doc_id
        LEFT JOIN archive_items i ON i.item_id = c.item_id
        WHERE c.text LIKE ? AND c.item_id IS NOT NULL AND c.item_id != ''
          AND (? = 1 OR c.sensitivity != 'L4')
        ORDER BY c.created_at DESC LIMIT 3
      `, `%${alt.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`, includeSensitive ? 1 : 0)) {
        const semanticTitle = `${row.itemTitle || ''} ${row.docTitle || ''}`.toLowerCase()
        const semanticTitleMatch = Boolean(alt) && semanticTitle.includes(String(alt).toLowerCase())
        add({
          chunkId: row.chunkId, docId: row.docId, itemId: row.itemId || '',
          title: row.itemTitle || row.docTitle || row.itemId || '档案',
          docTitle: row.docTitle || '', text: row.text, snippet: snippetFor(row.text, alt),
          authority: row.authority, sensitivity: row.sensitivity, itemType: row.itemType || '',
          score: semanticTitleMatch ? 0.55 : 0.18, titleMatch: semanticTitleMatch, semantic: true, semanticTerm: alt,
        })
      }
    } catch (error) {
      console.warn('[archive] semantic fill failed:', error.message)
    }
  }
  const ranked = rerank(out, q, { weight: 0.25, limit: safeLimit })
  const hasTitleMatch = ranked.some((item) => item.titleMatch)
  // 防止“共享一个泛词”把无关条目带回：保留精确 ID/标题命中、至少两个原查询词命中，
  // 或由同义扩展命中的条目。短查询（<=4 字）允许一个完整原词命中。
  const originalTerms = queryTerms(q).filter((term) => codePointLength(term) >= 2)
  return ranked.filter((item) => {
    if (hasTitleMatch && !item.titleMatch) return false
    if (item.idMatch || item.titleMatch) return true
    const hay = `${item.title || ''} ${item.docTitle || ''} ${item.text || ''} ${item.snippet || ''}`.toLowerCase()
    const compactHay = hay.replace(/\s+/g, '')
    const compactQuery = q.toLowerCase().replace(/\s+/g, '')
    const exactHits = originalTerms.filter((term) => hay.includes(term.toLowerCase()) || compactHay.includes(term.toLowerCase().replace(/\s+/g, '')))
    if (exactHits.length >= 2) return true
    const shortQuery = codePointLength(q) <= 4
    const fullTermHit = exactHits.some((term) => compactQuery === term.toLowerCase().replace(/\s+/g, ''))
    if (exactHits.length >= 1 && (shortQuery || fullTermHit)) {
      return true
    }
    if (item.semantic && !item.titleMatch && item.score < 0.3) return false
    return Boolean(item.semantic && item.semanticTerm && hay.includes(String(item.semanticTerm).toLowerCase()))
  })
}

export function getArchiveItem(itemId) {
  initArchive()
  const item = get('SELECT * FROM archive_items WHERE item_id = ?', itemId)
  if (!item) return null
  const docs = all('SELECT id, doc_type, authority, title, source_path, role, seq, chars, sensitivity FROM archive_docs WHERE item_id = ? ORDER BY seq ASC LIMIT 30', itemId)
  const chunks = all('SELECT id, doc_id, ordinal, heading, text, char_start, char_end, authority, sensitivity FROM archive_chunks WHERE item_id = ? ORDER BY doc_id, ordinal LIMIT 100', itemId)
  const assets = all('SELECT source_dat, filename, state, referenced, size_bytes, note FROM archive_assets WHERE item_id = ? LIMIT 30', itemId)
  const mentions = all('SELECT entity_id, hits FROM archive_entity_mentions WHERE doc_id IN (SELECT id FROM archive_docs WHERE item_id = ?) LIMIT 50', itemId)
  const chunkCount = Number(get('SELECT count(*) AS c FROM archive_chunks WHERE item_id = ?', itemId)?.c || 0)
  return { item, docs, chunks, assets, mentions, hasDoc: docs.length > 0, docCount: docs.length, chunkCount }
}

export function exportArchiveItem(itemId) {
  const data = getArchiveItem(itemId)
  if (!data) return null
  const item = data.item
  const lines = [
    `# ${item.title}`,
    '',
    `- item_id: ${item.item_id}`,
    `- 类型: ${item.item_type}`,
    `- 权威层: ${item.authority}`,
    `- 敏感级: ${item.sensitivity}`,
    `- 来源: ${item.source_id || item.source_dat || '未知'}`,
    `- 原始路径: ${item.source_path || item.text_path || '未知'}`,
    `- 状态: ${item.status || 'unknown'}`,
    '',
    '> 本文件为 Chat Infinity 档案库导出；evidence 为原始证据，derived 为分析/整理，formal 为人工确认的正式档案。',
    '',
  ]
  for (const doc of data.docs) {
    lines.push(`## ${doc.title || doc.doc_type}`, '', `<!-- doc_id=${doc.id} authority=${doc.authority} -->`, '')
    const docChunks = data.chunks.filter((chunk) => chunk.doc_id === doc.id)
    if (docChunks.length) {
      for (const chunk of docChunks) lines.push(chunk.text, '')
    } else {
      lines.push('_该文档暂无投影正文，请回读原始路径。_', '')
    }
  }
  if (data.assets.length) {
    lines.push('## 资产', '')
    for (const asset of data.assets) lines.push(`- ${asset.source_dat} (${asset.state}, ${asset.size_bytes} bytes)`)
    lines.push('')
  }
  return lines.join('\n')
}

export function createFormalArchive({ title, content, sourceItemId = '', tags = [], note = '' }) {
  initArchive()
  const value = String(content || '').trim()
  if (!value) throw Object.assign(new Error('content is required'), { status: 400 })
  const itemId = `FRM-${sha1(`${title}|${value}|${now()}`).slice(0, 12).toUpperCase()}`
  const sensitivity = 'L2'
  db.prepare(`INSERT INTO archive_items (item_id, item_type, title, source_id, status, tags, note, sensitivity, authority, imported_at)
    VALUES (?, 'formal', ?, ?, 'active', ?, ?, ?, 'formal', ?)`).run(
    itemId, String(title || '未命名正式档案').slice(0, 200), sourceItemId || null,
    JSON.stringify(tags || []), note || '', sensitivity, now()
  )
  const chunks = insertDocWithChunks({
    id: `formal_${itemId}`, item_id: itemId, doc_type: 'formal_text', authority: 'formal',
    title: title || '未命名正式档案', source_path: '', text: value, sensitivity,
    metadata: { sourceItemId, createdBy: 'owner' },
  })
  return { itemId, chunks }
}

export function promoteArchiveItem(itemId, { title, note = '' } = {}) {
  const data = getArchiveItem(itemId)
  if (!data) throw Object.assign(new Error('archive item not found'), { status: 404 })
  const text = data.chunks.map((chunk) => chunk.text).join('\n\n')
  return createFormalArchive({
    title: title || `${data.item.title}（正式副本）`,
    content: text || `原始证据：${data.item.source_path || data.item.source_dat || itemId}`,
    sourceItemId: itemId,
    note,
  })
}

export function getArchiveStats() {
  initArchive()
  const counts = {}
  for (const table of ['archive_items', 'archive_docs', 'archive_chunks', 'archive_assets', 'archive_entities', 'archive_entity_mentions', 'archive_series', 'archive_cases', 'archive_terms', 'archive_links']) {
    counts[table.replace('archive_', '')] = Number(get(`SELECT count(*) AS c FROM ${table}`)?.c || 0)
  }
  const itemTypes = {}
  for (const row of all('SELECT item_type, count(*) AS c FROM archive_items GROUP BY item_type')) itemTypes[row.item_type] = row.c
  const authorities = {}
  for (const row of all('SELECT authority, count(*) AS c FROM archive_items GROUP BY authority')) authorities[row.authority] = row.c
  const assetStates = {}
  for (const row of all('SELECT state, count(*) AS c FROM archive_assets GROUP BY state')) assetStates[row.state] = row.c
  const lastRun = get('SELECT * FROM archive_import_runs ORDER BY finished_at DESC LIMIT 1')
  let sizeBytes = 0
  try { sizeBytes = fs.statSync(DB_PATH).size } catch {}
  return {
    dbPath: DB_PATH,
    sizeBytes,
    counts,
    itemTypes,
    authorities,
    assetStates,
    lastRun: lastRun ? { ...lastRun, stats: JSON.parse(lastRun.stats || '{}') } : null,
  }
}

export function getArchiveItemList({ limit = 20, offset = 0, type = '', seriesId = '', caseId = '', parentId = '', q = '' } = {}) {
  initArchive()
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  const clauses = []
  const params = []
  if (type) { clauses.push('i.item_type = ?'); params.push(type) }
  if (seriesId) { clauses.push('i.series_id = ?'); params.push(seriesId) }
  if (caseId) { clauses.push('i.case_id = ?'); params.push(caseId) }
  if (parentId === 'root') clauses.push("(i.parent_id IS NULL OR trim(i.parent_id) = '')")
  else if (parentId) { clauses.push('i.parent_id = ?'); params.push(parentId) }
  if (String(q || '').trim()) {
    clauses.push("i.title LIKE ? ESCAPE '\\'")
    params.push(`%${String(q).replace(/%/g, '\\%').replace(/_/g, '\\_')}%`)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const columns = `i.item_id, i.item_type, i.title, i.series_id, i.case_id, i.parent_id,
    i.text_path, i.authority, i.sensitivity, i.status, i.updated,
    (SELECT count(*) FROM archive_docs d WHERE d.item_id = i.item_id) AS docCount,
    (SELECT count(*) FROM archive_chunks c WHERE c.item_id = i.item_id) AS chunkCount,
    (SELECT count(*) FROM archive_docs d WHERE d.item_id = i.item_id) > 0 AS hasDoc,
    (SELECT count(*) FROM archive_items c WHERE c.parent_id = i.item_id) AS childCount`
  return all(`SELECT ${columns} FROM archive_items i ${where} ORDER BY i.item_id LIMIT ? OFFSET ?`, ...params, safeLimit, safeOffset)
}

/** 档案树顶层：系列 → 案件；不一次性把 793 个条目塞进响应。 */
export function getArchiveTree() {
  initArchive()
  const series = all(`SELECT s.series_id, s.name, s.scope, s.access,
    (SELECT count(*) FROM archive_cases c WHERE c.series_id = s.series_id) AS caseCount,
    (SELECT count(*) FROM archive_items i WHERE i.series_id = s.series_id) AS itemCount
    FROM archive_series s ORDER BY s.series_id`)
  const cases = all(`SELECT c.case_id, c.series_id, c.title, c.scope, c.access,
    (SELECT count(*) FROM archive_items i WHERE i.case_id = c.case_id) AS itemCount
    FROM archive_cases c ORDER BY c.series_id, c.case_id`)
  const roots = all(`SELECT i.item_id, i.item_type, i.title, i.series_id, i.case_id, i.parent_id,
    i.authority, i.sensitivity,
    (SELECT count(*) FROM archive_items c WHERE c.parent_id = i.item_id) AS childCount
    FROM archive_items i
    WHERE i.parent_id IS NULL OR trim(i.parent_id) = ''
    ORDER BY i.item_id LIMIT 100`)
  return { series, cases, roots }
}

export function getArchiveSeries(seriesId = '') {
  initArchive()
  if (seriesId) {
    const row = get('SELECT * FROM archive_series WHERE series_id = ?', seriesId)
    return row ? { series: row, cases: all('SELECT * FROM archive_cases WHERE series_id = ? ORDER BY case_id', seriesId) } : null
  }
  return { series: all('SELECT * FROM archive_series ORDER BY series_id') }
}

export function getArchiveCases({ seriesId = '', limit = 100, offset = 0 } = {}) {
  initArchive()
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  if (seriesId) return all('SELECT * FROM archive_cases WHERE series_id = ? ORDER BY case_id LIMIT ? OFFSET ?', seriesId, safeLimit, safeOffset)
  return all('SELECT * FROM archive_cases ORDER BY series_id, case_id LIMIT ? OFFSET ?', safeLimit, safeOffset)
}

/** 只读文件树：某个档案项的直接子项，支持懒加载。 */
export function getArchiveChildren(itemId, { limit = 50, offset = 0 } = {}) {
  initArchive()
  const parent = get('SELECT item_id, title, item_type, parent_id, series_id, case_id, text_path FROM archive_items WHERE item_id = ?', itemId)
  if (!parent) throw Object.assign(new Error('archive item not found'), { status: 404 })
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  const children = all(`SELECT item_id, item_type, title, parent_id, series_id, case_id, text_path, authority, sensitivity,
    (SELECT count(*) FROM archive_items c WHERE c.parent_id = i.item_id) AS childCount
    FROM archive_items i WHERE i.parent_id = ? ORDER BY i.item_id LIMIT ? OFFSET ?`, itemId, safeLimit, safeOffset)
  return { parent, children }
}

export function getArchiveAssets({ limit = 50, offset = 0, state = '' } = {}) {
  initArchive()
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  if (state) return all('SELECT * FROM archive_assets WHERE state = ? ORDER BY source_dat LIMIT ? OFFSET ?', state, safeLimit, safeOffset)
  return all('SELECT * FROM archive_assets ORDER BY source_dat LIMIT ? OFFSET ?', safeLimit, safeOffset)
}

/**
 * 档案治理（M4）：重复归并、删除、FTS 一致性维护。
 * 原则：只改重复项的 duplicate_of / see_also 指针，不删证据、不改原文，
 * 任何一步都可回滚；FTS 与正文的删除统一从这里走。
 */

/** 按 item.hash 归并重复档案：保留正文最全的一条为主项，其余打 duplicate_of。 */
export function mergeDuplicateItems() {
  initArchive()
  const groups = all(`
    SELECT hash, count(*) AS c, group_concat(item_id) AS ids
    FROM archive_items
    WHERE hash IS NOT NULL AND trim(hash) != ''
    GROUP BY hash HAVING c > 1`)
  let merged = 0
  let alreadyMarked = 0
  const touched = []
  const updateDup = db.prepare('UPDATE archive_items SET duplicate_of = ?, updated = COALESCE(updated, ?) WHERE item_id = ?')
  const updateSee = db.prepare('UPDATE archive_items SET see_also = ? WHERE item_id = ?')
  for (const group of groups) {
    const ids = String(group.ids || '').split(',').filter(Boolean)
    const rows = ids.map((id) => {
      const item = get('SELECT item_id, see_also, duplicate_of, imported_at FROM archive_items WHERE item_id = ?', id)
      const docs = Number(get('SELECT count(*) AS c FROM archive_docs WHERE item_id = ?', id)?.c || 0)
      const chars = Number(get('SELECT COALESCE(sum(chars),0) AS c FROM archive_docs WHERE item_id = ?', id)?.c || 0)
      return { id, seeAlso: item?.see_also || '', dupOf: (item?.duplicate_of || '').trim(), importedAt: Number(item?.imported_at || 0), docs, chars }
    })
    // 只处理尚未标记的项：历史导入已写过 duplicate_of 的不再动，避免形成 A→B→A 的环。
    const clean = rows.filter((row) => !row.dupOf)
    alreadyMarked += rows.length - clean.length
    if (clean.length < 2) continue
    clean.sort((a, b) => (b.docs - a.docs) || (b.chars - a.chars) || (a.importedAt - b.importedAt))
    const primary = clean[0]
    const duplicates = clean.slice(1)
    for (const dup of duplicates) {
      updateDup.run(primary.id, now(), dup.id)
      merged += 1
      touched.push({ duplicate: dup.id, primary: primary.id })
    }
    const existing = String(primary.seeAlso || '')
    const mergedIds = duplicates.map((dup) => dup.id)
    const next = existing
      ? `${existing}${/[;|,\s]$/.test(existing) ? '' : ' | '}${mergedIds.join(' | ')}`
      : mergedIds.join(' | ')
    updateSee.run(next.slice(0, 2000), primary.id)
  }
  return { groups: groups.length, merged, alreadyMarked, touched }
}

/** 删除一个档案项及其文档/切片/FTS/资产/实体提及，事务内完成。 */
export function deleteArchiveItem(itemId) {
  initArchive()
  const item = get('SELECT item_id FROM archive_items WHERE item_id = ?', itemId)
  if (!item) throw Object.assign(new Error('archive item not found'), { status: 404 })
  const docs = all('SELECT id FROM archive_docs WHERE item_id = ?', itemId)
  const docIds = docs.map((doc) => doc.id)
  const chunks = all('SELECT id FROM archive_chunks WHERE item_id = ?', itemId)
  const chunkIds = chunks.map((chunk) => chunk.id)
  const stats = { docs: docIds.length, chunks: chunkIds.length, fts: 0, assets: 0, mentions: 0 }
  const delFtsByChunk = db.prepare('DELETE FROM archive_fts WHERE chunk_id = ?')
  const delFtsByItem = db.prepare('DELETE FROM archive_fts WHERE item_id = ?')
  const delChunk = db.prepare('DELETE FROM archive_chunks WHERE id = ?')
  const delDoc = db.prepare('DELETE FROM archive_docs WHERE id = ?')
  const delMention = db.prepare('DELETE FROM archive_entity_mentions WHERE doc_id = ?')
  db.exec('BEGIN')
  try {
    for (const chunkId of chunkIds) stats.fts += Number(delFtsByChunk.run(chunkId).changes || 0)
    stats.fts += Number(delFtsByItem.run(itemId).changes || 0)
    for (const chunkId of chunkIds) delChunk.run(chunkId)
    for (const docId of docIds) {
      stats.mentions += Number(delMention.run(docId).changes || 0)
      delDoc.run(docId)
    }
    stats.assets = Number(db.prepare('DELETE FROM archive_assets WHERE item_id = ?').run(itemId).changes || 0)
    db.prepare('DELETE FROM archive_terms WHERE item_id = ?').run(itemId)
    db.prepare('DELETE FROM archive_links WHERE src = ? OR dst = ?').run(itemId, itemId)
    db.prepare('DELETE FROM archive_items WHERE item_id = ?').run(itemId)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { itemId, ...stats }
}

/** 清掉正文已不存在的 FTS 残留行（历史删除留下的孤儿索引）。 */
export function pruneArchiveFts() {
  initArchive()
  const result = db.prepare('DELETE FROM archive_fts WHERE chunk_id NOT IN (SELECT id FROM archive_chunks)').run()
  return { removed: Number(result.changes || 0), remaining: Number(get('SELECT count(*) AS c FROM archive_fts')?.c || 0) }
}

/** 全量重建档案 FTS（与 archive_chunks 对齐）。 */
export function rebuildArchiveFts() {
  initArchive()
  db.exec('DELETE FROM archive_fts')
  const insert = db.prepare('INSERT INTO archive_fts (text, title, chunk_id, doc_id, item_id, sensitivity) VALUES (?, ?, ?, ?, ?, ?)')
  const rows = all(`
    SELECT c.text, COALESCE(d.title,'') AS title, c.id AS chunk_id, c.doc_id, COALESCE(c.item_id,'') AS item_id, c.sensitivity
    FROM archive_chunks c JOIN archive_docs d ON d.id = c.doc_id`)
  db.exec('BEGIN')
  try {
    for (const row of rows) insert.run(row.text, row.title, row.chunk_id, row.doc_id, row.item_id, row.sensitivity)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { indexed: rows.length }
}

export const archiveDb = db

/** 生产维护：checkpoint 后按 journal_size_limit 收缩 WAL，避免 100MB 级 WAL 常驻。 */
export function checkpointArchive(mode = 'PASSIVE') {
  const allowed = ['PASSIVE', 'FULL', 'TRUNCATE', 'RESTART']
  const safeMode = allowed.includes(String(mode).toUpperCase()) ? String(mode).toUpperCase() : 'PASSIVE'
  try {
    const row = db.prepare(`PRAGMA wal_checkpoint(${safeMode})`).get()
    return { mode: safeMode, busy: row?.busy ?? null, log: row?.log ?? null, checkpointed: row?.checkpointed ?? null }
  } catch (error) {
    return { mode: safeMode, error: error?.message || String(error) }
  }
}

/**
 * 档案库体检：把「文档字符数不符 / chunk 偏移非法 / 孤儿文档 / 空文档」这些
 * 之前只能手写 SQL 才能发现的问题，收敛成一个只读接口。
 */
export function auditArchive() {
  initArchive()
  const c = (sql) => Number(get(sql)?.c || 0)
  const issue = {
    docsCharsMismatch: c('SELECT count(*) AS c FROM archive_docs WHERE chars != length(text)'),
    docsEmpty: c("SELECT count(*) AS c FROM archive_docs WHERE trim(text) = ''"),
    chunksEmpty: c("SELECT count(*) AS c FROM archive_chunks WHERE trim(text) = ''"),
    chunksOffsetInvalid: c(`
      SELECT count(*) AS c FROM archive_chunks ch JOIN archive_docs d ON d.id = ch.doc_id
      WHERE ch.char_start < 0 OR ch.char_end <= ch.char_start
         OR ch.char_end > length(d.text)
         OR substr(d.text, ch.char_start + 1, ch.char_end - ch.char_start) != ch.text`),
    docsOrphan: c(`
      SELECT count(*) AS c FROM archive_docs d
      WHERE d.item_id IS NOT NULL AND d.item_id != ''
        AND NOT EXISTS (SELECT 1 FROM archive_items i WHERE i.item_id = d.item_id)`),
    itemsMissingId: c("SELECT count(*) AS c FROM archive_items WHERE trim(item_id) = ''"),
  }
  // 这两项是「已知形态」而非缺陷：附件类 item 本来就可能没有正文文档；
  // 同一份正文出现在多个 item 下也属正常，仅作参考。
  const info = {
    itemsWithoutDocs: c(`
      SELECT count(*) AS c FROM archive_items i
      WHERE NOT EXISTS (SELECT 1 FROM archive_docs d WHERE d.item_id = i.item_id)`),
    duplicateDocHashes: c('SELECT count(*) AS c FROM (SELECT hash FROM archive_docs GROUP BY hash HAVING count(*) > 1)'),
  }
  const stats = getArchiveStats()
  return {
    ok: Object.values(issue).every((value) => value === 0),
    issue,
    info,
    counts: stats.counts,
    lastRun: stats.lastRun,
  }
}
