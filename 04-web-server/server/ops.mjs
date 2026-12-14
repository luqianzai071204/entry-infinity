import fs from 'node:fs/promises';
const SNAPSHOT = process.env.EI_OPS_SNAPSHOT || '<data-dir>/snapshot.json';
export async function readOperations() {
  try {
    const value = JSON.parse(await fs.readFile(SNAPSHOT, 'utf8'));
    if (value.version !== 1 || !Array.isArray(value.services)) throw new Error('invalid snapshot');
    return { ...value, stale: !Number.isFinite(Date.parse(value.sampledAt)) || Date.now() - Date.parse(value.sampledAt) > 90000 };
  } catch { return { ok: false, code: 'NOT_CONFIGURED', services: [], sessions: [], automations: [] }; }
}
export async function readSessions() {
  const snapshot = await readOperations();
  return { ok: snapshot.ok, stale: snapshot.stale, at: snapshot.sampledAt, count: snapshot.sessions?.length || 0, sessions: snapshot.sessions || [] };
}
