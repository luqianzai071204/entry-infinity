// Service registry: single source of truth for the main site + sub-services.
// Reads <data-dir>/services.json and probes real state (systemd + port),
// so the UI never contradicts what the host is actually running.
import fs from 'node:fs';
import net from 'node:net';
import { execFile } from 'node:child_process';

const CONFIG = process.env.EI_SERVICES_REGISTRY || '<data-dir>/services.json';
const PUBLIC_STATUS = '<data-dir>/status.json';
const MAINT_FLAG = '/run/dsh-maintenance';

function unitState(unit) {
  return new Promise((resolve) => {
    if (!unit) return resolve('unknown');
    execFile('/usr/bin/systemctl', ['is-active', unit], { timeout: 3000 }, (err, stdout) => {
      resolve(String(stdout || '').trim() || (err ? 'unknown' : 'unknown'));
    });
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    if (!port) return resolve(false);
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(1200, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function classify(item, activeState, open) {
  if (item.activation === 'off') return 'off';
  if (activeState === 'active' || open) return 'running';
  if (item.activation === 'always') return 'down';
  return 'dormant';
}

export async function readServices() {
  let config = { services: [], idle_seconds: 3600 };
  try {
    config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  } catch (error) {
    return { ok: false, error: '服务清单不可读', services: [] };
  }
  const maintenance = fs.existsSync(MAINT_FLAG);
  let system = null;
  try { system = JSON.parse(fs.readFileSync(PUBLIC_STATUS, 'utf8')); } catch { system = null; }

  const items = [];
  for (const item of config.services || []) {
    const activeState = await unitState(item.unit);
    const open = item.port ? await portOpen(item.port) : false;
    items.push({
      name: item.name,
      label: item.label,
      prefix: item.prefix || null,
      unit: item.unit || null,
      activation: item.activation || 'always',
      port: item.port || null,
      portOpen: open,
      state: classify(item, activeState, open),
      activeState,
      auth: item.auth || 'ei',
      note: item.note || '',
      wakeByRequest: item.activation === 'socket' || item.activation === 'idle',
    });
  }
  return {
    ok: true,
    at: new Date().toISOString(),
    idleSeconds: Number(config.idle_seconds) || 3600,
    maintenance,
    system,
    services: items,
  };
}
