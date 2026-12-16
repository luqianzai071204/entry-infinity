import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DB_PATH = process.env.CHAT_DB_PATH || '<data-dir>/chat-infinity.sqlite'
const FILE_DIR = process.env.CHAT_FILE_DIR || '<data-dir>/files'

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true })
fs.mkdirSync(FILE_DIR, { recursive: true })

const db = new DatabaseSync(DB_PATH)

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA wal_autocheckpoint = 1000;
PRAGMA journal_size_limit = 33554432;

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL DEFAULT 'owner',
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  path TEXT NOT NULL,
  purpose TEXT,
  upstream_id TEXT,
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_owner_updated ON sessions(owner, updated_at DESC);
`)

const getSessionStmt = db.prepare('SELECT payload, updated_at, deleted FROM sessions WHERE id = ? AND owner = ?')
const putSessionStmt = db.prepare(`
  INSERT INTO sessions (id, owner, payload, updated_at, deleted)
  VALUES (?, ?, ?, ?, 0)
  ON CONFLICT(id) DO UPDATE SET
    owner = excluded.owner,
    payload = excluded.payload,
    updated_at = excluded.updated_at,
    deleted = 0
  WHERE excluded.updated_at >= sessions.updated_at
`)
const listSessionStmt = db.prepare(`
  SELECT id, payload, updated_at FROM sessions
  WHERE owner = ? AND deleted = 0
  ORDER BY updated_at DESC
`)
const tombstoneStmt = db.prepare('UPDATE sessions SET deleted = 1, updated_at = ? WHERE id = ? AND owner = ?')
const getFileStmt = db.prepare('SELECT * FROM files WHERE id = ?')
const putFileStmt = db.prepare(`
  INSERT INTO files (id, sha256, name, mime, size, path, purpose, created_at, deleted)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    mime = excluded.mime,
    size = excluded.size,
    path = excluded.path,
    purpose = excluded.purpose,
    deleted = 0
`)
const putUpstreamStmt = db.prepare('UPDATE files SET upstream_id = ? WHERE id = ?')
const deleteFileStmt = db.prepare('UPDATE files SET deleted = 1 WHERE id = ?')
const listFilesStmt = db.prepare(`
  SELECT id, name, mime, size, created_at FROM files
  WHERE deleted = 0 ORDER BY created_at DESC
`)

const isSession = (session) =>
  session &&
  typeof session.id === 'string' &&
  session.id.length > 0 &&
  typeof session.title === 'string' &&
  typeof session.createdAt === 'number' &&
  typeof session.updatedAt === 'number' &&
  Array.isArray(session.messages)

/** Upsert a full session only when it is newer than the stored copy. */
export const upsertSession = (session, owner = 'owner') => {
  if (!isSession(session)) {
    throw Object.assign(new Error('invalid session'), { status: 400 })
  }
  const current = getSessionStmt.get(session.id, owner)
  if (current && Number(current.updated_at) > Number(session.updatedAt)) {
    return false
  }
  putSessionStmt.run(session.id, owner, JSON.stringify(session), Math.round(session.updatedAt))
  return true
}

export const getSession = (id, owner = 'owner') => {
  const row = getSessionStmt.get(id, owner)
  if (!row || row.deleted) return null
  try {
    return JSON.parse(row.payload)
  } catch {
    return null
  }
}

export const listSessions = (owner = 'owner') =>
  listSessionStmt.all(owner).flatMap((row) => {
    try {
      return [{ session: JSON.parse(row.payload), updatedAt: Number(row.updated_at) }]
    } catch {
      return []
    }
  })

export const deleteSession = (id, owner = 'owner') =>
  tombstoneStmt.run(Date.now(), id, owner).changes > 0

export const putFile = ({ id, sha256, name, mime = '', size = 0, filePath, purpose = null }) => {
  putFileStmt.run(id, sha256, name, mime, size, filePath, purpose, Date.now())
  return getFile(id)
}

export const getFile = (id) => getFileStmt.get(id) || null

export const deleteFile = (id) => deleteFileStmt.run(id).changes > 0

export const setFileUpstream = (id, upstreamId) => {
  putUpstreamStmt.run(upstreamId, id)
}

export const listFiles = () => listFilesStmt.all()

export const getStats = () => {
  const sessions = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE deleted = 0').get()
  const files = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS bytes FROM files WHERE deleted = 0').get()
  return {
    sessions: Number(sessions?.n || 0),
    files: Number(files?.n || 0),
    bytes: Number(files?.bytes || 0),
    dbPath: DB_PATH,
    fileDir: FILE_DIR,
  }
}

export const fileRoot = FILE_DIR

export function checkpointStore(mode = 'PASSIVE') {
  const allowed = ['PASSIVE', 'FULL', 'TRUNCATE', 'RESTART']
  const safeMode = allowed.includes(String(mode).toUpperCase()) ? String(mode).toUpperCase() : 'PASSIVE'
  try {
    const row = db.prepare(`PRAGMA wal_checkpoint(${safeMode})`).get()
    return { mode: safeMode, busy: row?.busy ?? null, log: row?.log ?? null, checkpointed: row?.checkpointed ?? null }
  } catch (error) {
    return { mode: safeMode, error: error?.message || String(error) }
  }
}
