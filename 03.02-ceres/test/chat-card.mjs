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
let sessionsCalls = 0;
let hidden = false;
const listeners = {};
const timers = new Map();
let nextTimer = 1;
const classListStub = () => {
  const set = new Set();
  return { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, on) => { if (on === undefined) { set.has(c) ? set.delete(c) : set.add(c); } else if (on) set.add(c); else set.delete(c); }, get value() { return [...set].join(' '); } };
};
const nodes = {
  dshCard: { innerHTML: '', insertAdjacentHTML() {}, classList: classListStub() },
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

// Clearing the timer map alone leaves chat.js's own dshTimer set, so the next
// case silently never re-schedules. Heal the card first, then drain: with a
// healthy status every fired timer stops instead of re-arming.
const settle = async () => {
  status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
  for (let i = 0; i < 40 && pending().length; i += 1) { pending()[0][1].fn(); await flush(); }
  assert.equal(pending().length, 0, 'settle must leave no pending retry');
};

// 1. Healthy: running, no polling scheduled.
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: true } };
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
await settle();
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: false, code: 'BRIDGE_DOWN', status: null } };
await render();
for (let attempt = 1; attempt <= 13; attempt += 1) {
  const entries = pending();
  assert.equal(entries.length, 1, 'exactly one retry may be pending at a time');
  assert.equal(entries[0][1].ms, attempt <= 12 ? 5000 : 15000, 'unexpected backoff at retry ' + attempt);
  entries[0][1].fn();
  await flush();
}

// 6. A bridge 5xx is classified on the card instead of being swallowed.
// （额度端点 2026-12-19 退役，这里改用同一套桥错误分类：BRIDGE_HTTP。）
await settle();
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: false, code: 'BRIDGE_HTTP', status: 502 } };
await render();
assert.match(nodes.dshCard.innerHTML, /DSH 暂时返回错误/);
assert.equal(pending().length, 1, 'a classified 5xx keeps polling until it heals');
// 让它自己愈合一次，把 chat.js 里的 dshTimer 归零，后面的用例才能干净地重新排期。
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
pending()[0][1].fn();
await flush();
assert.equal(pending().length, 0, 'healing stops the poll');

// 7. A plain network failure (fetch rejects without a payload) is transient.
await settle();
status = new TypeError('fetch failed');
await render();
assert.match(nodes.dshCard.innerHTML, /网络异常，正在自动重试/);
assert.equal(pending().length, 1, 'a network failure must schedule a retry');
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
pending()[0][1].fn();
await flush();
assert.match(nodes.dshCard.innerHTML, /运行中/);
assert.equal(pending().length, 0, 'recovery after a network failure must stop polling');

// 8. Recovering from an outage reloads the session list (it froze with the card).
await settle();
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:00.000Z', bridge: { ok: false, code: 'BRIDGE_DOWN', status: null } };
await render();
const afterDown = sessionsCalls;
status = { ok: true, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: true } };
pending()[0][1].fn();
await flush();
assert.equal(sessionsCalls, afterDown + 1, 'recovery must reload the session list');

// 9. A hidden tab pauses polling; becoming visible probes again immediately.
await settle();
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

// 10. A bridge error never leaks the raw upstream message to the reader.
await settle();
status = { ok: false, serviceActive: true, checkedAt: '2026-01-01T00:00:05.000Z', bridge: { ok: false, code: 'BRIDGE_HTTP', status: 502, detail: 'cannot get property "credentials" without inject' } };
await render();
assert.doesNotMatch(nodes.dshCard.innerHTML, /credentials/);

console.log('chat card UI tests passed');
