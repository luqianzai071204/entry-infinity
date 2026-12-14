// UI-logic test for the DSH card (public/chat.js) with a stubbed DOM.
// Covers the v22 fix where the card froze on a stale/failed status and never
// healed: it must poll while the bridge is down or unreachable, stop when it is
// back, back off after a minute, never poll for a permission error, pause in a
// hidden tab, and reload the session list when the bridge recovers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = fs.readFileSync(path.join(root, 'public', 'chat.js'), 'utf8');

let status = null;
let quota = null;
let sessionsCalls = 0;
let hidden = false;
const listeners = {};
const timers = new Map();
let nextTimer = 1;
const nodes = {
  dshCard: { innerHTML: '', insertAdjacentHTML() {} },
  chatSessions: { innerHTML: '' },
  chatMeta: { textContent: '' },
};

const windowStub = {
  setTimeout(fn, ms) {
    const id = nextTimer++;
    timers.set(id, { ms, fn: () => { timers.delete(id); fn(); } });
    return id;
  },
  clearTimeout(id) { timers.delete(id); },
};
const EI = {
  state: { user: { role: 'owner' } },
  pages: {},
  esc: (value) => String(value),
  icon: () => '',
  fmt: { when: (value) => String(value) },
  api(route) {
    if (route === '/api/dsh/sessions') { sessionsCalls += 1; return Promise.resolve({ ok: true, sessions: [] }); }
    if (route === '/api/dsh/status') return status instanceof Error ? Promise.reject(status) : Promise.resolve(status);
    if (route === '/api/dsh/codex-quota') return quota instanceof Error ? Promise.reject(quota) : Promise.resolve(quota);
    return Promise.reject(new Error('unexpected route ' + route));
  },
};
windowStub.EI = EI;
const documentStub = {
  get hidden() { return hidden; },
  addEventListener(name, fn) { listeners[name] = fn; },
  getElementById: (id) => nodes[id] || null,
};
const context = vm.createContext({
  window: windowStub,
  document: documentStub,
  Promise,
  console,
});
vm.runInContext(source, context);

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
const apiError = (data) => Object.assign(new Error(data.error || 'failed'), { data });
const render = async () => { EI.pages.chat.mount(); await flush(); };
const pending = () => [...timers.entries()];

// 1. Healthy: running, no polling scheduled.
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: true } };
quota = { ok: true, percent: 12 };
await render();
assert.match(nodes.dshCard.innerHTML, /运行中/);
assert.equal(pending().length, 0, 'a healthy card must not poll');

// 2. Bridge down: says so, and schedules a 5s retry.
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: false, code: 'BRIDGE_DOWN', status: null } };
await render();
assert.match(nodes.dshCard.innerHTML, /正在启动或暂不可用/);
assert.match(nodes.dshCard.innerHTML, /每 5 秒自动重试/);
assert.equal(pending().length, 1);
const first = pending()[0];
assert.equal(first[1].ms, 5000);
assert.equal(nodes.dshCard.innerHTML.includes('运行中'), false, 'down must not read as running');

// 3. The retry heals the card as soon as the bridge answers again.
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
first[1].fn();
await flush();
assert.match(nodes.dshCard.innerHTML, /运行中/);
assert.equal(pending().length, 0, 'recovery must stop the polling');

// 4. A permission error is not a transient outage: no polling, plain message.
status = apiError({ ok: false, error: '需要运维或管理员角色' });
await render();
assert.match(nodes.dshCard.innerHTML, /状态不可读/);
assert.match(nodes.dshCard.innerHTML, /需要运维或管理员角色/);
assert.equal(pending().length, 0, 'a permission error must not poll');

// 5. Down for a while: 5s for the first minute, then 15s, never two timers.
timers.clear();
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: false, code: 'BRIDGE_DOWN', status: null } };
await render();
for (let attempt = 1; attempt <= 13; attempt += 1) {
  const entries = pending();
  assert.equal(entries.length, 1, 'exactly one retry may be pending at a time');
  assert.equal(entries[0][1].ms, attempt <= 12 ? 5000 : 15000, 'unexpected backoff at retry ' + attempt);
  entries[0][1].fn();
  await flush();
}

// 6. The quota error from the bridge reaches the card instead of being swallowed.
timers.clear();
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: true } };
quota = apiError({ ok: false, code: 'BRIDGE_HTTP', error: 'DSH 服务暂时不可用，请稍后重试。' });
await render();
assert.match(nodes.dshCard.innerHTML, /DSH 服务暂时不可用/);

// 7. A plain network failure (fetch rejects without a payload) is transient.
timers.clear();
status = new TypeError('fetch failed');
quota = new TypeError('fetch failed');
await render();
assert.match(nodes.dshCard.innerHTML, /网络异常，正在自动重试/);
assert.equal(pending().length, 1, 'a network failure must schedule a retry');
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
pending()[0][1].fn();
await flush();
assert.match(nodes.dshCard.innerHTML, /运行中/);
assert.equal(pending().length, 0, 'recovery after a network failure must stop polling');

// 8. Recovering from an outage reloads the session list (it froze with the card).
timers.clear();
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: false, code: 'BRIDGE_DOWN', status: null } };
await render();
const afterDown = sessionsCalls;
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
pending()[0][1].fn();
await flush();
assert.equal(sessionsCalls, afterDown + 1, 'recovery must reload the session list');

// 9. A hidden tab pauses polling; becoming visible probes again immediately.
timers.clear();
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: false, code: 'BRIDGE_DOWN', status: null } };
await render();
assert.equal(pending().length, 1);
hidden = true;
listeners.visibilitychange();
assert.equal(pending().length, 0, 'a hidden tab must clear the pending retry');
await render();
assert.equal(pending().length, 0, 'a hidden tab must not schedule new retries');
hidden = false;
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
listeners.visibilitychange();
await flush();
assert.match(nodes.dshCard.innerHTML, /运行中/);
assert.equal(pending().length, 0, 'visible recovery must stop polling');

// 10. A raw upstream quota error is translated, never leaked verbatim.
timers.clear();
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
quota = { ok: false, code: 'BRIDGE_HTTP', error: 'DSH 服务暂时不可用，请稍后重试。', upstreamStatus: 502, detail: 'cannot get property "credentials" without inject' };
await render();
assert.match(nodes.dshCard.innerHTML, /配额暂不可读/);
assert.doesNotMatch(nodes.dshCard.innerHTML, /credentials/);

console.log('chat card UI tests passed');
