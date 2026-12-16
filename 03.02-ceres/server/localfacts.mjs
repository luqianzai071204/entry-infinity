// Entry Infinity · 本地服务器事实接收（本地推、云端只收不回拉）
//
// 设计约束（2026-12-16 与用户确认）：
//   * 方向固定：本地 → 云端。云主机按流量计费只收公网出方向，入方向免费。
//   * 云端永远不主动回拉：离线判定只依赖"最后一次心跳到达时间"。
//   * 只收记录，不收快照：本地上传的是几十 KB 的状态 JSON，备份本体不经过这里。
//
// 落盘：
//   data/local-facts.json      全量事实（每 5 分钟一次）
//   data/local-heartbeat.json  心跳（每 30 秒一次，约 200 字节）
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';

const HEARTBEAT_STALE_MS = 90 * 1000;   // 连丢 3 个心跳即判离线
const FACTS_STALE_MS = 15 * 60 * 1000;  // 全量超过 15 分钟视为偏旧

function digest(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest();
}

export function createLocalFacts({ dataDir, tokenFile }) {
  const factsFile = path.join(dataDir, 'local-facts.json');
  const beatFile = path.join(dataDir, 'local-heartbeat.json');

  async function readToken() {
    try {
      const raw = (await fsp.readFile(tokenFile, 'utf8')).trim();
      return raw || null;
    } catch {
      return null;
    }
  }

  async function authorize(header) {
    const expected = await readToken();
    if (!expected) return { ok: false, code: 'NOT_CONFIGURED' };
    const match = /^Bearer\s+(.+)$/i.exec(String(header || '').trim());
    if (!match) return { ok: false, code: 'NO_TOKEN' };
    const got = digest(match[1].trim());
    const want = digest(expected);
    return timingSafeEqual(got, want) ? { ok: true } : { ok: false, code: 'BAD_TOKEN' };
  }

  async function writeAtomic(file, value) {
    const tmp = `${file}.tmp-${process.pid}`;
    await fsp.writeFile(tmp, JSON.stringify(value), 'utf8');
    await fsp.rename(tmp, file);
  }

  async function stash(kind, payload) {
    const now = Date.now();
    if (kind === 'heartbeat') {
      await writeAtomic(beatFile, { epoch: now, host: payload?.host ?? null });
      return;
    }
    const doc = { ...payload, _received_epoch: now };
    delete doc._received_iso;
    await writeAtomic(factsFile, doc);
    await writeAtomic(beatFile, { epoch: now, host: payload?.host ?? null });
  }

  async function readJson(file) {
    try {
      return JSON.parse(await fsp.readFile(file, 'utf8'));
    } catch {
      return null;
    }
  }

  // 给 /api/overview 用：一次读两个文件，算出"在线与否"与"数据新旧"。
  async function summary() {
    const [facts, beat] = await Promise.all([readJson(factsFile), readJson(beatFile)]);
    if (!facts && !beat) {
      return { available: false, online: false, code: 'NEVER_RECEIVED' };
    }
    const now = Date.now();
    const beatAgeMs = beat?.epoch ? now - beat.epoch : null;
    const factsAgeMs = facts?._received_epoch ? now - facts._received_epoch : null;
    const online = beatAgeMs !== null && beatAgeMs < HEARTBEAT_STALE_MS;
    const ageSeconds = (ms) => (ms === null ? null : Math.max(0, Math.round(ms / 1000)));
    return {
      available: Boolean(facts),
      online,
      code: online ? 'ONLINE' : (beatAgeMs === null ? 'NEVER_RECEIVED' : 'LOCAL_OFFLINE'),
      heartbeatAgeSeconds: ageSeconds(beatAgeMs),
      factsAgeSeconds: ageSeconds(factsAgeMs),
      factsStale: factsAgeMs === null ? true : factsAgeMs > FACTS_STALE_MS,
      host: facts?.host ?? beat?.host ?? null,
      // 离线时依然把最后一次收到的事实给前端：显示"离线 4 分钟 · 以下为最后已知值"
      facts: facts || null,
    };
  }

  return { authorize, stash, summary, factsFile, beatFile };
}
