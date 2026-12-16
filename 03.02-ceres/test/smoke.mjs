// Smoke test: mounts the plugin on a plain Node HTTP server with a fake DSH
// context and exercises the routes. Run with: node test/smoke.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../plugin/server.js';

// This test exercises the DSH host plugin, which serves the prototype-era
// public/ tree (workspace.js, light.css, ...). The independent site release
// ships public/ for server.mjs instead, so the plugin would not serve the same
// assets there. Run it only in a tree that actually carries the plugin assets.
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
if (!fs.existsSync(path.join(root, 'public', 'workspace.js'))) {
  console.log('smoke test skipped: plugin host assets are not part of this tree');
  process.exit(0);
}

function createHarness({ rejection } = {}) {
  let route = null;
  const disposers = [];

  const effect = (fn) => {
    const dispose = fn();
    if (typeof dispose === 'function') disposers.push(dispose);
    return dispose;
  };

  const fakeWebServer = {
    register(candidate) {
      if (route) throw new Error('route already registered');
      route = candidate;
      return () => { route = null; };
    },
  };

  const ctx = {
    effect,
    inject(services, callback) {
      assert.deepEqual(services, ['webServer']);
      callback({
        effect,
        webServer: fakeWebServer,
      });
    },
    get(name) {
      if (name !== 'connection') return undefined;
      return {
        requestRejection() { return rejection; },
      };
    },
    logger: { warn(message) { console.error('[warn]', message); } },
  };

  apply(ctx);
  assert.ok(route, 'route should be registered');

  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/entry-infinity')) {
      res.writeHead(404).end();
      return;
    }
    Promise.resolve(route.handler(req, res)).catch((error) => {
      if (!res.headersSent) res.writeHead(500).end(String(error));
    });
  });

  return { server, disposers };
}

async function withServer(harness, fn) {
  await new Promise((resolve) => harness.server.listen(0, '127.0.0.1', resolve));
  const { port } = harness.server.address();
  try {
    await fn(port);
  } finally {
    await new Promise((resolve) => harness.server.close(resolve));
    for (const dispose of harness.disposers) dispose?.();
  }
}

const authed = createHarness({ rejection: undefined });

await withServer(authed, async (port) => {
  const base = `http://127.0.0.1:${port}`;

  const page = await fetch(`${base}/entry-infinity/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'none'/);
  const html = await page.text();
  assert.match(html, /Entry Infinity · 服务器与 AI 工作台/);
  assert.match(html, /workspace\.js/);
  assert.match(html, /page-overview/);

  const css = await fetch(`${base}/entry-infinity/workspace.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const theme = await fetch(`${base}/entry-infinity/initial-theme.css`);
  assert.equal(theme.status, 200);
  assert.match(theme.headers.get('content-type'), /text\/css/);

  const light = await fetch(`${base}/entry-infinity/light.css`);
  assert.equal(light.status, 200);
  assert.match(light.headers.get('content-type'), /text\/css/);

  const js = await fetch(`${base}/entry-infinity/workspace.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.match(await js.text(), /api\/overview/);

  const missing = await fetch(`${base}/entry-infinity/../plugin/server.js`);
  assert.equal(missing.status, 404);

  // 复制/输入产生的杂字符不应落到 404
  for (const variant of ['//', '/%20', '/%E3%80%82', '/%E2%80%8B']) {
    const tolerant = await fetch(`${base}/entry-infinity${variant}`);
    assert.equal(tolerant.status, 200, `variant ${variant}`);
    assert.match(tolerant.headers.get('content-type'), /text\/html/);
  }

  const favicon = await fetch(`${base}/entry-infinity/favicon.ico`);
  assert.equal(favicon.status, 200);

  // 带扩展名的缺失资源仍然 404，避免把脚本错误地当成页面
  const missingAsset = await fetch(`${base}/entry-infinity/nope.js`);
  assert.equal(missingAsset.status, 404);

  const overview = await fetch(`${base}/entry-infinity/api/overview`, {
    headers: { Accept: 'application/json' },
  });
  assert.equal(overview.status, 200);
  assert.match(overview.headers.get('content-type'), /application\/json/);
  const data = await overview.json();

  assert.equal(data.pluginVersion, 3);
  assert.ok(typeof data.sampledAt === 'string');
  assert.ok(Number.isFinite(data.uptimeSeconds));
  assert.ok(Array.isArray(data.loadAverage));
  assert.ok(data.cpu && Number.isFinite(data.cpu.cores));
  assert.ok(data.memory && data.memory.totalBytes > 0);
  assert.ok(data.disk && data.disk.totalBytes > 0);
  assert.ok(data.network && Array.isArray(data.network.interfaces));
  assert.ok(Array.isArray(data.processes));
  assert.ok(Number.isFinite(data.processCount));
  assert.ok(Array.isArray(data.latency.results));
  assert.ok(data.host?.hostname);

  const balance = await fetch(`${base}/entry-infinity/api/balance`, {
    headers: { Accept: 'application/json' },
  });
  assert.equal(balance.status, 200);
  const balanceValue = await balance.json();
  assert.equal(typeof balanceValue.ok, 'boolean');
  assert.equal(typeof balanceValue.threshold, 'number');
  if (balanceValue.ok) {
    assert.ok(Number.isFinite(balanceValue.total));
    assert.ok(['CNY', 'USD'].includes(balanceValue.currency));
  }

  const wrongMethod = await fetch(`${base}/entry-infinity/api/overview`, { method: 'POST' });
  assert.equal(wrongMethod.status, 405);

  const network = await fetch(`${base}/entry-infinity/api/network`, {
    method: 'POST',
    headers: { Origin: base, 'X-Requested-With': 'EntryInfinity' },
  });
  assert.equal(network.status, 200);
  const latency = await network.json();
  assert.ok(latency.at && latency.results.length >= 3);

  const noOrigin = await fetch(`${base}/entry-infinity/api/network`, { method: 'POST' });
  assert.equal(noOrigin.status, 200);

  console.log('authenticated routes: ok');
});

const denied = createHarness({ rejection: 401 });
await withServer(denied, async (port) => {
  const base = `http://127.0.0.1:${port}`;
  const page = await fetch(`${base}/entry-infinity/`);
  assert.equal(page.status, 401);
  const api = await fetch(`${base}/entry-infinity/api/overview`);
  assert.equal(api.status, 401);
  console.log('unauthenticated requests: 401');
});

const crossSite = createHarness({ rejection: undefined });
await withServer(crossSite, async (port) => {
  const base = `http://127.0.0.1:${port}`;
  const response = await fetch(`${base}/entry-infinity/api/network`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(response.status, 403);
  console.log('cross-site POST: 403');
});

console.log('smoke test passed');
