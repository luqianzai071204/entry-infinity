// Entry Infinity · read-only host facts, traffic snapshot and DSH bridge client.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';

// 内网主机名由环境变量注入，仓库内不保留真实地址（见 README「本地开发」与 THIRD-PARTY.md）
const DSH_HOST = process.env.EI_DSH_HOST || 'dsh-web.internal';

export const HOST_PORTS = [
  ['站点服务', '127.0.0.1', 8090],
  ['监控采集', '127.0.0.1', 19998],
  ['DSH Web', DSH_HOST, 3000],
];
export const CERT_PATH = '/etc/letsencrypt/live/entryinfinity.xyz/fullchain.pem';

export function createHostFacts({ dshServiceUrl, dshTokenFile, trafficFile, backupHealthFile }) {
  // DSH restarts leave a window where its listener is not up yet; Node's fetch
  // surfaces that as a connection failure (TypeError "fetch failed" with an
  // ECONNREFUSED cause). Retry a few times so a request that lands in the
  // window still succeeds instead of failing on the first refused connection.
  //
  // Every failure carries a stable `bridgeCode` so the HTTP layer can choose the
  // right page/response without matching error message text:
  //   BRIDGE_DOWN   listener not up yet (retryable)      BRIDGE_AUTH   401/403 from the bridge
  //   BRIDGE_HTTP   other non-2xx from the bridge        BRIDGE_CONFIG token file missing/empty
  //   BRIDGE_URL    malformed DSH service URL
  const BRIDGE_DOWN_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT']);

  function bridgeError(bridgeCode, message, extra = {}) {
    return Object.assign(new Error(message), { bridgeCode }, extra);
  }

  function connectionCode(error) {
    const cause = error?.cause;
    if (typeof cause?.code === 'string') return cause.code;
    if (typeof error?.code === 'string') return error.code;
    if (typeof cause?.cause?.code === 'string') return cause.cause.code;
    return null;
  }

  function isTimeout(error) {
    return error?.name === 'TimeoutError' || error?.name === 'AbortError';
  }

  function isBridgeDown(error) {
    const code = connectionCode(error);
    if (typeof code === 'string' && BRIDGE_DOWN_CODES.has(code)) return true;
    return error?.name === 'TypeError' && /fetch failed/i.test(String(error?.message ?? ''));
  }

  function isBadUrl(error) {
    return error?.name === 'TypeError' && /Failed to parse URL|Invalid URL/i.test(String(error?.message ?? ''));
  }

  // The bridge answers JSON errors; keep a short, bounded copy for diagnostics
  // and always drain the body so the socket is released for the next call.
  async function readBridgeDetail(response) {
    try {
      const text = (await response.text()).slice(0, 200).trim();
      if (!text) return null;
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed?.error === 'string') return parsed.error.slice(0, 200);
      } catch {
        // not JSON: keep the raw text
      }
      return text;
    } catch {
      return null;
    }
  }

  async function queryDsh(endpoint, tokenFile = dshTokenFile, { attempts = 4, delayMs = 750, timeoutMs = 5000 } = {}) {
    const tries = Number.isFinite(attempts) ? Math.max(1, Math.trunc(attempts)) : 1;
    const wait = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    const timeout = Number.isFinite(timeoutMs) ? Math.max(1, timeoutMs) : 5000;
    let token = '';
    try {
      token = fs.readFileSync(tokenFile, 'utf8').trim();
    } catch {
      throw bridgeError('BRIDGE_CONFIG', 'DSH read-only token is not configured');
    }
    if (!token) throw bridgeError('BRIDGE_CONFIG', 'DSH read-only token is empty');
    let lastError;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      try {
        let response;
        try {
          response = await fetch(`${dshServiceUrl}${endpoint}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(timeout),
          });
        } catch (error) {
          if (isBadUrl(error)) throw bridgeError('BRIDGE_URL', 'invalid DSH service URL', { detail: String(error?.message ?? error) });
          if (isTimeout(error)) throw bridgeError('BRIDGE_DOWN', 'DSH bridge did not answer before the timeout', { timedOut: true, detail: error?.name });
          if (isBridgeDown(error)) throw bridgeError('BRIDGE_DOWN', `DSH bridge is not reachable (${connectionCode(error) ?? 'connection failed'})`, { detail: connectionCode(error) });
          throw error;
        }
        if (!response.ok) {
          const detail = await readBridgeDetail(response);
          const auth = response.status === 401 || response.status === 403;
          throw bridgeError(auth ? 'BRIDGE_AUTH' : 'BRIDGE_HTTP', `DSH bridge HTTP ${response.status}`, { bridgeStatus: response.status, detail });
        }
        return await response.json();
      } catch (error) {
        lastError = error;
        // A timeout is already 5s of waiting; retrying would multiply the worst
        // case (up to 20s) for a listener that answers but is not ready yet.
        const retryable = error?.bridgeCode === 'BRIDGE_DOWN' && !error.timedOut;
        if (!retryable || attempt === tries - 1) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    throw lastError;
  }

  async function readTrafficSummary() {
    try {
      const value = JSON.parse(await fsp.readFile(trafficFile, 'utf8'));
      const bytes = Number(value?.bytes);
      const visits = Number(value?.requests);
      if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(visits) || visits < 0
        || typeof value?.date !== 'string' || typeof value?.sampledAt !== 'string') {
        return { ok: false, code: 'INVALID_SNAPSHOT' };
      }
      return { ok: true, date: value.date, sampledAt: value.sampledAt, bytes, visits };
    } catch (error) {
      return error?.code === 'ENOENT'
        ? { ok: false, code: 'NOT_CONFIGURED' }
        : { ok: false, code: 'UNAVAILABLE' };
    }
  }

  const HOST_PORTS = [
    ['站点服务', '127.0.0.1', 8090],
    ['监控采集', '127.0.0.1', 19998],
    ['DSH Web', DSH_HOST, 3000],
  ];
  const CERT_PATH = '/etc/letsencrypt/live/entryinfinity.xyz/fullchain.pem';

  function probePort(host, port, timeout = 800) {
    return new Promise((resolve) => {
      const socket = net.connect({ host, port });
      const settle = (value) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(value);
      };
      socket.setTimeout(timeout);
      socket.once('connect', () => settle(true));
      socket.once('timeout', () => settle(false));
      socket.once('error', () => settle(false));
    });
  }

  // Read-only host facts the operations page needs but the ops snapshot does not
  // carry: filesystem usage, uptime, certificate expiry and local port reachability.
  async function readHostFacts() {
    const facts = { checkedAt: new Date().toISOString(), disk: null, uptime: null, cert: null, ports: [] };
    try {
      const stat = await fsp.statfs('/');
      const total = stat.blocks * stat.bsize;
      const bfree = stat.bfree * stat.bsize;
      const free = stat.bavail * stat.bsize;
      const used = total - bfree;
      const reserved = bfree - free;
      facts.disk = {
        total,
        used,
        free,
        reserved,
        percent: used + free ? Math.round((used / (used + free)) * 100) : null,
      };
    } catch {
      // disk facts stay null
    }
    try {
      const text = await fsp.readFile('/proc/uptime', 'utf8');
      facts.uptime = Math.round(Number.parseFloat(text.split(' ')[0]) || 0);
    } catch {
      // uptime stays null
    }
    const readCertFile = async () => {
      const pem = await fsp.readFile(CERT_PATH, 'utf8');
      return new X509Certificate(pem).validTo;
    };
    const readCertViaTls = () => new Promise((resolve) => {
      const socket = tls.connect({
        host: DSH_HOST,
        port: 443,
        servername: 'entryinfinity.xyz',
        rejectUnauthorized: false,
        timeout: 2000,
      });
      const settle = (value) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(value);
      };
      socket.once('secureConnect', () => {
        const peer = socket.getPeerCertificate() || {};
        settle(peer.valid_to || null);
      });
      socket.once('timeout', () => settle(null));
      socket.once('error', () => settle(null));
    });
    try {
      let validToText = null;
      let source = 'file';
      try {
        validToText = await readCertFile();
      } catch {
        validToText = await readCertViaTls();
        source = 'tls';
      }
      if (validToText) {
        const validTo = new Date(validToText);
        if (!Number.isNaN(validTo.getTime())) {
          facts.cert = {
            validTo: validTo.toISOString(),
            days: Math.floor((validTo.getTime() - Date.now()) / 86400000),
            source,
          };
        }
      }
    } catch {
      // cert stays null
    }
    facts.ports = await Promise.all(
      HOST_PORTS.map(async ([label, host, port]) => ({ label, host, port, open: await probePort(host, port) })),
    );
    return facts;
  }

  /**
   * BK-04: the backup job publishes a health document that keeps "the job ran" apart from
   * "the data is fresh". The overview must display that document, never infer health from
   * the job's exit status (a local job can succeed while a source is stale).
   */
  async function readBackupHealth() {
    let raw;
    try {
      raw = JSON.parse(await fsp.readFile(backupHealthFile, 'utf8'));
    } catch (error) {
      return { available: false, code: error && error.code === 'ENOENT' ? 'NOT_CONFIGURED' : 'UNAVAILABLE' };
    }
    if (!raw || raw.schema !== 'backup-health/1' || typeof raw.health !== 'string') {
      return { available: false, code: 'INVALID_SNAPSHOT' };
    }
    const sources = Object.entries(raw.sources || {}).map(([key, value]) => ({
      key,
      job: typeof value?.job_status === 'string' ? value.job_status : 'unknown',
      status: typeof value?.source_status === 'string' ? value.source_status : 'unknown',
      snapshotAt: typeof value?.snapshot_at === 'string' ? value.snapshot_at : null,
      lastSuccessAt: typeof value?.last_success_at === 'string' ? value.last_success_at : null,
      restorePassedAt: typeof value?.restore_passed_at === 'string' ? value.restore_passed_at : null,
      error: typeof value?.error === 'string' ? value.error : null,
    }));
    /* 健康文件本身也会过期：聚合器一停，文件就永远停在最后一次 healthy。
       26 小时没更新时必须报 stale，而不是继续展示绿色。 */
    const computedMs = Date.parse(typeof raw.computed_at === 'string' ? raw.computed_at : '');
    const ageHours = Number.isFinite(computedMs) ? (Date.now() - computedMs) / 3600000 : null;
    const stale = ageHours === null || ageHours > 26;
    const reasons = Array.isArray(raw.reasons) ? raw.reasons.filter(item => typeof item === 'string').slice(0, 8) : [];
    if (stale) reasons.unshift(ageHours === null ? 'snapshot:unknown-age' : 'snapshot:' + Math.round(ageHours) + 'h-old');
    const health = stale && raw.health !== 'failed' ? 'stale' : raw.health;
    return {
      available: true,
      health,
      healthRaw: raw.health,
      stale,
      ageHours: ageHours === null ? null : Math.round(ageHours * 10) / 10,
      backupSetId: typeof raw.backup_set_id === 'string' ? raw.backup_set_id : null,
      computedAt: typeof raw.computed_at === 'string' ? raw.computed_at : null,
      reasons,
      sources,
    };
  }

  return { queryDsh, readTrafficSummary, readHostFacts, readBackupHealth };
}
