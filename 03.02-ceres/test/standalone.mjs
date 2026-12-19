// Standalone Entry Infinity HTTP test.
// Uses the local fixed API token; optionally tests password login when
// EI_TEST_PASSWORD is supplied by the caller (never stored here).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, scryptSync } from 'node:crypto';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const token = 'isolated-test-token';
async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const value = server.address().port;
      server.close(() => resolve(value));
    });
  });
}
const port = await freePort();
const bridgePort = await freePort();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-infinity-test-'));
const ownerPassword = randomBytes(18).toString('base64url');
const adminPassword = randomBytes(18).toString('base64url');
const userPassword = randomBytes(18).toString('base64url');
function passwordRecord(password) {
  const salt = randomBytes(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const keylen = 64;
  return { algo: 'scrypt', N, r, p, keylen, salt: salt.toString('base64'), hash: scryptSync(password, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 }).toString('base64') };
}
fs.writeFileSync(path.join(tempDir, 'auth.json'), JSON.stringify({
  version: 1,
  sessionSecret: 'isolated-test-secret',
  users: [
    { uid: 'owner', username: 'owner', role: 'owner', password: passwordRecord(ownerPassword), tokenHash: createHash('sha256').update(token).digest('hex'), sessionVersion: 0 },
    { uid: 'acct-admin-test', username: 'test', role: 'admin', password: passwordRecord(adminPassword), sessionVersion: 0 },
    { uid: 'acct-user-test', username: 'user', role: 'user', password: passwordRecord(userPassword), sessionVersion: 0 },
  ],
}));
for (const name of ['dsh-readonly-v4.token', 'dsh-launch-v4.token']) fs.writeFileSync(path.join(tempDir, name), 'mock-bridge-token');
const opsFile = path.join(tempDir, 'snapshot.json');
fs.writeFileSync(opsFile, JSON.stringify({ ok: true, version: 1, sampledAt: new Date().toISOString(), services: [{ unit: 'dsh-web.service', state: { ActiveState: 'active', SubState: 'running' } }], sessions: [], automations: [], models: [] }));
const trafficFile = path.join(tempDir, 'traffic-summary.json');
fs.writeFileSync(trafficFile, JSON.stringify({
  date: '2026-10-27',
  sampledAt: '2026-10-27T00:00:00.000Z',
  bytes: 4096,
  requests: 12,
}), { mode: 0o600 });
// BK-04: the server may only mirror the published health document; it must never
// derive health from a job exit code, so the fixture states one source stale.
const backupHealthFile = path.join(tempDir, 'backup-health.json');
fs.writeFileSync(backupHealthFile, JSON.stringify({
  schema: 'backup-health/1',
  health: 'degraded',
  backup_set_id: '20261115T034500Z',
  computed_at: new Date().toISOString(),
  reasons: ['source:offsite:stale'],
  sources: {
    library: { job_status: 'success', source_status: 'fresh', snapshot_at: '2026-11-15T03:45:00.000Z', last_success_at: '2026-11-15T03:45:00.000Z' },
    offsite: { job_status: 'success', source_status: 'stale', error: 'offsite copy is older than the latest bundle' },
    restore: { job_status: 'success', source_status: 'passed', restore_passed_at: '2026-11-15T04:45:00.000Z' },
  },
}), { mode: 0o600 });
// mode switches make the bridge misbehave the way the real one can:
//   ok        healthy
//   upstream  HTTP 502 with a DSH-internal error string (the real DSH-extension bug)
//   unauth    HTTP 401 (token no longer paired)
//   slow      accept the connection but never answer (listener present, not ready)
let bridgeMode = 'ok';
const bridgeHits = { status: 0, 'login-url': 0 };
const mockBridge = http.createServer((req, res) => {
  const pathname = new URL(req.url || '/', 'http://mock.local').pathname;
  const name = pathname.replace('/dsh-readonly-v4/', '');
  if (name in bridgeHits) bridgeHits[name] += 1;
  if (bridgeMode === 'slow') return; // hold the socket until the client times out
  const authorized = String(req.headers.authorization || '').startsWith('Bearer ');
  if (bridgeMode === 'unauth' || !authorized) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'read-only service token required' }));
    return;
  }
  if (bridgeMode === 'upstream') {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'cannot get property "credentials" without inject' }));
    return;
  }
  if (name === 'status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, at: '2026-01-01T00:00:00.000Z', version: 'test' }));
    return;
  }
  if (pathname === '/dsh-readonly-v4/login-url') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ url: `http://127.0.0.1:${bridgePort}/?token=test-launch` }));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'unknown mock endpoint' }));
});
await new Promise((resolve) => mockBridge.listen(bridgePort, '127.0.0.1', resolve));

const spawnOptions = {
  cwd: root,
  env: {
    ...process.env,
    EI_HOST: '127.0.0.1',
    EI_PORT: String(port),
    EI_TRAFFIC_FILE: trafficFile,
    EI_DATA_DIR: tempDir,
    EI_OPS_SNAPSHOT: opsFile,
    EI_LIBRARY_DIR: path.join(tempDir, 'library'),
    EI_BACKUP_HEALTH: backupHealthFile,
    DSH_SERVICE_URL: `http://127.0.0.1:${bridgePort}/dsh-readonly-v4`,
    DSH_URL: `http://127.0.0.1:${bridgePort}/`,
    // Keep the bridge-probe cache short so the status assertions do not sleep 5s.
    EI_BRIDGE_PROBE_TTL_MS: '150',
    EI_BRIDGE_PROBE_TIMEOUT_MS: '400',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
};
let child = spawn(process.execPath, ['server/server.mjs'], spawnOptions);
let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk; });

const base = `http://127.0.0.1:${port}`;
async function waitForHealth() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start: ${stderr}`);
}

try {
  await waitForHealth();

  const loginPage = await fetch(`${base}/login`);
  assert.equal(loginPage.status, 200);
  assert.match(loginPage.headers.get('content-security-policy') || '', /default-src 'none'/);
  assert.match(await loginPage.text(), /loginForm/);

  const rootUnauth = await fetch(`${base}/`, { headers: { Accept: 'text/html' }, redirect: 'manual' });
  assert.equal(rootUnauth.status, 302);
  assert.match(rootUnauth.headers.get('location') || '', /^\/login\?next=/);

  const legacy = await fetch(`${base}/entry-infinity/`, { redirect: 'manual' });
  assert.equal(legacy.status, 308);
  assert.equal(legacy.headers.get('location'), '/');

  async function passwordLogin(username, password) {
    const response = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username, password }),
    });
    return { response, cookie: (response.headers.get('set-cookie') || '').split(';')[0] };
  }
  const userLogin = await passwordLogin('user', userPassword);
  assert.equal(userLogin.response.status, 200);
  assert.equal((await userLogin.response.json()).user.role, 'user');
  assert.equal((await fetch(`${base}/api/overview`, { headers: { Cookie: userLogin.cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/ops/logs`, { headers: { Cookie: userLogin.cookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/admin/accounts`, { headers: { Cookie: userLogin.cookie } })).status, 403);

  const adminLogin = await passwordLogin('test', adminPassword);
  assert.equal(adminLogin.response.status, 200);
  assert.equal((await adminLogin.response.json()).user.role, 'admin');
  const adminAccountsResponse = await fetch(`${base}/api/admin/accounts`, { headers: { Cookie: adminLogin.cookie } });
  assert.equal(adminAccountsResponse.status, 200);
  const adminAccounts = await adminAccountsResponse.json();
  assert.equal(adminAccounts.accounts.length, 3);
  assert.equal(adminAccounts.accounts.every((account) => !Object.hasOwn(account, 'password') && !Object.hasOwn(account, 'tokenHash')), true);
  assert.equal(adminAccounts.capabilities.create, true);
  assert.equal((await fetch(`${base}/api/admin/accounts`, {
    method: 'POST',
    headers: { Cookie: adminLogin.cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'forbidden', password: 'not-allowed', role: 'user' }),
  })).status, 201);
  assert.equal((await fetch(`${base}/api/admin/accounts/owner`, {
    method: 'PATCH',
    headers: { Cookie: adminLogin.cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ disabled: true }),
  })).status, 403);
  assert.equal((await fetch(`${base}/api/admin/accounts/user`, {
    method: 'PATCH',
    headers: { Cookie: adminLogin.cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ disabled: true, password: 'x' }),
  })).status, 400);
  assert.equal((await fetch(`${base}/api/overview`, { headers: { Cookie: userLogin.cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/admin/accounts/user`, {
    method: 'PATCH',
    headers: { Cookie: adminLogin.cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ disabled: true }),
  })).status, 200);
  assert.equal((await fetch(`${base}/api/overview`, { headers: { Cookie: userLogin.cookie } })).status, 401);
  assert.equal((await passwordLogin('user', userPassword)).response.status, 401);

  const ownerLogin = await passwordLogin('owner', ownerPassword);
  assert.equal(ownerLogin.response.status, 200);
  assert.equal((await fetch(`${base}/api/admin/accounts`, {
    method: 'POST',
    headers: { Cookie: ownerLogin.cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'acct-user-test', password: randomBytes(18).toString('base64url'), role: 'user' }),
  })).status, 409);
  const createdAccount = await fetch(`${base}/api/admin/accounts`, {
    method: 'POST',
    headers: { Cookie: ownerLogin.cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'created-user', password: randomBytes(18).toString('base64url'), role: 'user' }),
  });
  assert.equal(createdAccount.status, 201);
  assert.equal((await createdAccount.json()).account.role, 'user');

  assert.ok(token, 'missing data/owner.token');
  const authHeaders = { Authorization: `Bearer ${token}` };
  const request = (route, method = 'GET', payload) => fetch(base + '/api/library' + route, { method, headers: { ...authHeaders, ...(payload && { 'Content-Type': 'application/json' }) }, ...(payload && { body: JSON.stringify(payload) }) });
  assert.equal((await fetch(base + '/api/library/files')).status, 401);
  const projectResponse = await request('/projects', 'POST', { name: '测试项目', description: '持久化验证' });
  assert.equal(projectResponse.status, 201); const projectId = (await projectResponse.json()).id;
  const fileBytes = Buffer.from('测试文档\nHello library');
  const upload = await fetch(base + '/api/library/upload?' + new URLSearchParams({ name: '测试.txt', project: projectId, folder: '资料/2026' }), { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' }, body: fileBytes });
  assert.equal(upload.status, 201); const fileId = (await upload.json()).id;
  const download = await request(`/files/${fileId}/download`); assert.equal(download.status, 200); assert.deepEqual(Buffer.from(await download.arrayBuffer()), fileBytes);
  const listing = await (await request('/files')).json(); assert.equal(listing.files[0].folder, '资料/2026'); assert.equal(listing.files[0].project, projectId);
  const renamedResponse = await request('/projects/' + projectId, 'POST', { name: '改名后的项目', description: '新说明' });
  assert.equal(renamedResponse.status, 200);
  const renamedProject = (await (await request('/projects')).json()).projects[0];
  assert.equal(renamedProject.name, '改名后的项目'); assert.equal(renamedProject.description, '新说明');
  // Real SQLite/HTTP integration: Chinese body matches, ownership, trash,
  // malformed FTS syntax, and the unified endpoint all share the same policy.
  const { DatabaseSync } = await import('node:sqlite');
  const fixtureDb = new DatabaseSync(path.join(tempDir,'library','index.sqlite'));
  fs.writeFileSync(path.join(tempDir,'library','parsed',fileId+'.md'),'正文独有词与跨设备资料\n<script>unsafe</script>');
  fixtureDb.prepare("UPDATE files SET parse_state='ready' WHERE id=?").run(fileId);
  for(const term of ['正文独有词','正文','设备']) {
    const found = await (await request('/search?q='+encodeURIComponent(term))).json();
    assert.equal(found.results.length,1);assert.equal(found.results[0].id,fileId);
  }
  const foreign = await fetch(base+'/api/library/search?q='+encodeURIComponent('正文独有词'),{headers:{Cookie:adminLogin.cookie}});
  assert.equal((await foreign.json()).results.length,0);
  assert.equal((await fetch(base+'/api/search?q='+encodeURIComponent('正文独有词'))).status,401);
  const unified=await (await fetch(base+'/api/search?q='+encodeURIComponent('正文独有词'),{headers:authHeaders})).json();
  assert.equal(unified.results.filter(r=>r.type==='document').length,1);
  assert.equal((await request('/search?q='+encodeURIComponent('" OR *'))).status,200);
  // Ranking: a filename hit must beat a body-only hit, deterministically.
  const nameHitFile = await fetch(base + '/api/library/upload?' + new URLSearchParams({ name: '排名词笔记.txt' }), { method: 'POST', headers: authHeaders, body: Buffer.from('无关正文') });
  assert.equal(nameHitFile.status, 201); const nameHitId = (await nameHitFile.json()).id;
  const bodyHitFile = await fetch(base + '/api/library/upload?' + new URLSearchParams({ name: 'zzz-body.txt' }), { method: 'POST', headers: authHeaders, body: Buffer.from('正文包含排名词') });
  assert.equal(bodyHitFile.status, 201); const bodyHitId = (await bodyHitFile.json()).id;
  const rankDb = new DatabaseSync(path.join(tempDir, 'library', 'index.sqlite'));
  fs.writeFileSync(path.join(tempDir, 'library', 'parsed', nameHitId + '.md'), '无关正文');
  fs.writeFileSync(path.join(tempDir, 'library', 'parsed', bodyHitId + '.md'), '正文包含排名词');
  rankDb.prepare("UPDATE files SET parse_state='ready' WHERE id IN (?,?)").run(nameHitId, bodyHitId);
  rankDb.close();
  const ranked = await (await request('/search?q=' + encodeURIComponent('排名词'))).json();
  assert.equal(ranked.results[0].id, nameHitId, 'filename match must outrank a body-only match');
  assert.ok(ranked.results[0].score > ranked.results[1].score, 'ranking must expose a descending score');
  for(const route of ['/memos/','/search/'])assert.equal((await fetch(base+route,{headers:{Cookie:ownerLogin.cookie}})).status,200);
  const openRedirect=await fetch(base+'/entry-infinity/%2F%2Fevil.example',{redirect:'manual'});
  assert.equal(openRedirect.headers.get('location'),'/evil.example');
  fixtureDb.close();
  const traversal = await fetch(base + '/api/library/upload?name=..%2Fevil.txt', { method: 'POST', headers: authHeaders, body: 'bad' }); assert.equal(traversal.status, 400);
  const crossWrite = await fetch(base + '/api/library/projects', { method: 'POST', headers: { ...authHeaders, Origin: 'https://evil.example' }, body: '{}' }); assert.equal(crossWrite.status, 403);
  const parse = await request(`/files/${fileId}/parse`, 'POST', {}); assert.equal(parse.status, 202);
  if (process.platform === 'linux' && fs.existsSync('<srv-dir>/markitdown/venv/bin/python3')) {
    let ready = false;
    for (let n = 0; n < 80; n++) { const rows = await (await request('/files')).json(); const state = rows.files.find(f => f.id === fileId).parse_state; if (state === 'ready') { ready = true; break; } if (state === 'failed') break; await new Promise(r => setTimeout(r, 100)); }
    assert.equal(ready, true, 'text parsing did not finish');
    assert.match(await (await request(`/files/${fileId}/text`)).text(), /Hello library/);
    const fixtures = path.join(tempDir, 'fixtures');
    const generated = spawnSync('<srv-dir>/markitdown/venv/bin/python3', ['test/make-documents.py', fixtures], { cwd: root, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    for (const [name, expected] of [['sample.pdf', /PDF extraction verification/], ['sample.docx', /Office QA 中文文档/], ['sample.xlsx', /XLSX verification/], ['sample.pptx', /PPTX verification/]]) {
      const response = await fetch(base + '/api/library/upload?' + new URLSearchParams({ name, project: projectId }), { method: 'POST', headers: authHeaders, body: fs.readFileSync(path.join(fixtures, name)) });
      assert.equal(response.status, 201); const id = (await response.json()).id;
      assert.equal((await request(`/files/${id}/parse`, 'POST', {})).status, 202);
      let state;
      for (let n = 0; n < 200; n++) { const list = await (await request('/files')).json(); state = list.files.find(f => f.id === id).parse_state; if (['ready', 'failed'].includes(state)) break; await new Promise(r => setTimeout(r, 100)); }
      assert.equal(state, 'ready', name + ' parse failed');
      assert.match(await (await request(`/files/${id}/text`)).text(), expected);
    }
    console.log('PDF, DOCX, XLSX and PPTX parsing verified');
  }
  assert.equal((await request(`/files/${fileId}`, 'DELETE')).status, 200);
  assert.equal((await (await request('/search?q='+encodeURIComponent('正文独有词'))).json()).results.length,0);
  assert.ok(!(await (await request('/files')).json()).files.some(f => f.id === fileId));
  assert.equal((await (await request('/files?trash=1')).json()).files.length, 1);
  assert.equal((await request(`/files/${fileId}/restore`, 'POST', {})).status, 200);
  assert.ok((await (await request('/files')).json()).files.some(f => f.id === fileId));
  const meta = await fetch(`${base}/api/library/files/${fileId}`, { headers: authHeaders });
  assert.equal(meta.status, 200);
  assert.equal((await meta.json()).file.id, fileId);

  const raw = await fetch(`${base}/api/library/files/${fileId}/raw`, { headers: authHeaders });
  assert.equal(raw.status, 200);
  assert.match(raw.headers.get('content-type') || '', /^text\/plain/);
  const rawRange = await fetch(`${base}/api/library/files/${fileId}/raw`, { headers: { ...authHeaders, Range: 'bytes=0-4' } });
  assert.equal(rawRange.status, 206);
  assert.equal(rawRange.headers.get('content-range'), 'bytes 0-4/' + Buffer.byteLength(await (await fetch(`${base}/api/library/files/${fileId}/raw`, { headers: authHeaders })).text()));

  const emptyState = await (await fetch(`${base}/api/library/reading/${fileId}`, { headers: authHeaders })).json();
  assert.equal(emptyState.state, null);
  const saved = await fetch(`${base}/api/library/reading/${fileId}`, { method: 'PUT', headers: { ...authHeaders, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ position: { page: 3, percent: 0.42, anchor: null } }) });
  assert.equal(saved.status, 200);
  const readState = await (await fetch(`${base}/api/library/reading/${fileId}`, { headers: authHeaders })).json();
  assert.equal(readState.state.page, 3);
  assert.equal(readState.state.percent, 0.42);
  const recent = await (await fetch(`${base}/api/library/reading/recent?limit=5`, { headers: authHeaders })).json();
  assert.equal(recent.items[0].id, fileId);
  assert.equal((await fetch(`${base}/api/library/reading/${fileId}`, { method: 'PUT', headers: { ...authHeaders, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ position: { percent: 1 } }) })).status, 403);

  // Annotations: validation, CRUD, and no cross-account access.
  const noteRoute = `${base}/api/library/annotations/${fileId}`;
  const blankNote = await fetch(noteRoute, { method: 'POST', headers: { ...authHeaders, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ quote: '   ', note: '' }) });
  assert.equal(blankNote.status, 400);
  const createdNote = await fetch(noteRoute, { method: 'POST', headers: { ...authHeaders, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ quote: '第一段', note: '想法', page: 2, percent: 0.35 }) });
  assert.equal(createdNote.status, 201);
  const createdNoteBody = (await createdNote.json()).item;
  assert.equal(createdNoteBody.page, 2);
  assert.equal(createdNoteBody.percent, 0.35);
  const noteList = await (await fetch(noteRoute, { headers: authHeaders })).json();
  assert.equal(noteList.items.length, 1);
  assert.equal(noteList.items[0].quote, '第一段');
  const foreignNotes = await fetch(noteRoute, { headers: { Cookie: adminLogin.cookie } });
  assert.equal(foreignNotes.status, 404, 'annotations must not leak across accounts');
  assert.equal((await fetch(`${base}/api/library/annotations/note/${createdNoteBody.id}`, { method: 'DELETE', headers: { ...authHeaders, Origin: base } })).status, 200);
  assert.equal((await (await fetch(noteRoute, { headers: authHeaders })).json()).items.length, 0);

  const session = await fetch(`${base}/api/session`, { headers: authHeaders });
  assert.equal(session.status, 200);
  const sessionBody = await session.json();
  assert.equal(sessionBody.authenticated, true);
  assert.equal(sessionBody.user.uid, 'owner');

  const launchByToken = await fetch(`${base}/dsh`, { headers: authHeaders, redirect: 'manual' });
  assert.equal(launchByToken.status, 403, 'API token must not open the DSH console');
  const launch = await fetch(`${base}/dsh`, { headers: { Cookie: ownerLogin.cookie }, redirect: 'manual' });
  assert.equal(launch.status, 302);
  assert.equal(launch.headers.get('location'), '/harness/?token=test-launch');
  assert.equal(launch.headers.get('cache-control'), 'no-store');

  // A DSH restart closes the bridge port. /dsh must answer with a page that
  // retries itself instead of leaking the raw bridge error, and the very next
  // launch must work once the bridge is back.
  await new Promise((resolve) => { mockBridge.closeAllConnections?.(); mockBridge.close(resolve); });
  const offlineStart = Date.now();
  const offline = await fetch(`${base}/dsh`, { headers: { Cookie: ownerLogin.cookie }, redirect: 'manual' });
  const offlineMs = Date.now() - offlineStart;
  const offlineBody = await offline.text();
  assert.equal(offline.status, 503, 'a closed bridge must not crash the launch route');
  assert.equal(offline.headers.get('retry-after'), '5');
  assert.match(offline.headers.get('content-type') || '', /^text\/html/);
  assert.match(offlineBody, /DSH 正在启动/);
  assert.match(offlineBody, /http-equiv="refresh" content="5"/);
  assert.doesNotMatch(offlineBody, /fetch failed/, 'the raw bridge error must not reach the browser');
  assert.ok(offlineMs < 15000, 'launch must give up within a bounded wait, took ' + offlineMs + 'ms');
  await new Promise((resolve) => mockBridge.listen(bridgePort, '127.0.0.1', resolve));
  const recovered = await fetch(`${base}/dsh`, { headers: { Cookie: ownerLogin.cookie }, redirect: 'manual' });
  assert.equal(recovered.status, 302, 'the next launch after the bridge returns must succeed');
  assert.equal(recovered.headers.get('location'), '/harness/?token=test-launch');

  // ---- Bridge truthfulness and error classification ----------------------
  // "systemd active" is not "DSH answers": /api/dsh/status must probe the
  // bridge, so the overview card cannot claim "running" during a restart gap.
  const freshOps = () => fs.writeFileSync(opsFile, JSON.stringify({
    ok: true, version: 1, sampledAt: new Date().toISOString(),
    services: [{ unit: 'dsh-web.service', state: { ActiveState: 'active', SubState: 'running' } }],
    sessions: [], automations: [], models: [],
  }));
  freshOps();
  const statusUp = await fetch(`${base}/api/dsh/status`, { headers: { Cookie: ownerLogin.cookie } });
  assert.equal(statusUp.status, 200);
  const statusUpBody = await statusUp.json();
  assert.equal(statusUpBody.ok, true);
  assert.equal(statusUpBody.serviceActive, true);
  assert.equal(statusUpBody.bridge.ok, true);
  assert.ok(Date.parse(statusUpBody.checkedAt), 'status must expose its own probe time');
  const statusHead = await fetch(`${base}/api/dsh/status`, { method: 'HEAD', headers: { Cookie: ownerLogin.cookie } });
  assert.equal(statusHead.status, 200);
  assert.equal((await statusHead.arrayBuffer()).byteLength, 0, 'HEAD must not carry a body');

  // 退役端点不得复活：/api/dsh/codex-quota 已于 2026-12-19 移除，
  // 额度展示改为不做（见 README「已知债务」）。这条断言防的是"默默加回来"。
  const retired = await fetch(`${base}/api/dsh/codex-quota`, { headers: { Cookie: ownerLogin.cookie } });
  assert.equal(retired.status, 404, 'retired quota endpoint must stay 404');
  assert.equal((await retired.json()).ok, false, 'retired endpoint must answer with the API 404 shape');

  // A 5xx from the bridge is upstream trouble: retry the page, but keep the
  // bridge's own explanation on the API response instead of discarding it.
  // 额度端点（/api/dsh/codex-quota）已于 2026-12-19 随 feature 一起退役，
  // 桥上游 5xx 的分类改由状态探测观察：必须仍判成 BRIDGE_HTTP 并把上游状态码带出来。
  bridgeMode = 'upstream';
  await new Promise((resolve) => setTimeout(resolve, 250)); // 让短探针缓存过期
  const statusUpstream = await (await fetch(`${base}/api/dsh/status`, { headers: { Cookie: ownerLogin.cookie } })).json();
  assert.equal(statusUpstream.ok, false);
  assert.equal(statusUpstream.bridge.code, 'BRIDGE_HTTP');
  assert.equal(statusUpstream.bridge.status, 502, 'the upstream status must not be swallowed');
  const launchUpstream = await fetch(`${base}/dsh`, { headers: { Cookie: ownerLogin.cookie }, redirect: 'manual' });
  assert.equal(launchUpstream.status, 503);
  const launchUpstreamBody = await launchUpstream.text();
  assert.match(launchUpstreamBody, /http-equiv="refresh"/);
  assert.match(launchUpstreamBody, /编号：bridge-http/);

  // 401/403 from the bridge is a pairing problem: telling the browser to retry
  // forever would never heal it, so the page must not auto-refresh.
  for (const key of Object.keys(bridgeHits)) bridgeHits[key] = 0;
  bridgeMode = 'unauth';
  await new Promise((resolve) => setTimeout(resolve, 250));
  const statusAuth = await (await fetch(`${base}/api/dsh/status`, { headers: { Cookie: ownerLogin.cookie } })).json();
  assert.equal(statusAuth.ok, false);
  assert.equal(statusAuth.bridge.code, 'BRIDGE_AUTH');
  const launchAuth = await fetch(`${base}/dsh`, { headers: { Cookie: ownerLogin.cookie }, redirect: 'manual' });
  assert.equal(launchAuth.status, 503);
  const launchAuthBody = await launchAuth.text();
  assert.match(launchAuthBody, /DSH 只读凭据需要更新/);
  assert.doesNotMatch(launchAuthBody, /http-equiv="refresh"/, 'a rejected credential must not self-refresh');
  assert.equal(bridgeHits['login-url'], 1, 'a rejected credential must be tried exactly once');

  // A listener that accepts connections but never answers is still "starting":
  // the probe must time out into BRIDGE_DOWN rather than hanging the request.
  bridgeMode = 'slow';
  await new Promise((resolve) => setTimeout(resolve, 250)); // let the short probe cache expire
  const slowStart = Date.now();
  const statusSlow = await (await fetch(`${base}/api/dsh/status`, { headers: { Cookie: ownerLogin.cookie } })).json();
  const slowMs = Date.now() - slowStart;
  assert.equal(statusSlow.ok, false);
  assert.equal(statusSlow.bridge.code, 'BRIDGE_DOWN');
  assert.ok(slowMs < 3000, 'a hung bridge must time out, took ' + slowMs + 'ms');
  bridgeMode = 'ok';
  mockBridge.closeAllConnections?.();
  await new Promise((resolve) => setTimeout(resolve, 250));

  // Bridge closed (DSH restarting): systemd still says active, but status must
  // say down, and it must recover on its own once the listener is back.
  freshOps();
  await new Promise((resolve) => { mockBridge.closeAllConnections?.(); mockBridge.close(resolve); });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const statusDown = await (await fetch(`${base}/api/dsh/status`, { headers: { Cookie: ownerLogin.cookie } })).json();
  assert.equal(statusDown.ok, false);
  assert.equal(statusDown.serviceActive, true, 'the unit fixture stays active');
  assert.equal(statusDown.bridge.ok, false);
  assert.equal(statusDown.bridge.code, 'BRIDGE_DOWN');
  await new Promise((resolve) => mockBridge.listen(bridgePort, '127.0.0.1', resolve));
  await new Promise((resolve) => setTimeout(resolve, 250));
  const statusBack = await (await fetch(`${base}/api/dsh/status`, { headers: { Cookie: ownerLogin.cookie } })).json();
  assert.equal(statusBack.ok, true, 'status must recover without a server restart');

  const sessions = await fetch(`${base}/api/dsh/sessions`, { headers: authHeaders });
  assert.equal(sessions.status, 200);
  assert.ok(Array.isArray((await sessions.json()).sessions));
  const logsUnauth = await fetch(`${base}/api/ops/logs`);
  assert.equal(logsUnauth.status, 401);

  const unauthStatus = await fetch(`${base}/api/dsh/status`);
  assert.equal(unauthStatus.status, 401);

  for (const asset of ['app.js', 'ui.js', 'nav-model.js', 'overview.js', 'library.js', 'reader.js', 'chat.js', 'settings.js', 'app.css']) {
    assert.equal((await fetch(`${base}/${asset}`, { headers: authHeaders })).status, 200, asset + ' must be served');
  }
  for (const retired of ['base-ui.js', 'integration.js', 'personal-space.js', 'workspace.js', 'style.css', 'light.css']) {
    assert.equal((await fetch(`${base}/${retired}`, { headers: authHeaders })).status, 404, retired + ' must be gone');
  }
  const shell = await (await fetch(`${base}/`, { headers: { Cookie: ownerLogin.cookie } })).text();
  assert.match(shell, /nav-model\.js/);
  assert.match(shell, /beian\.miit\.gov\.cn/);
  assert.match(shell, /id="page-overview"/);


  // A malformed DSH_URL must fail closed as a config error (502, no refresh),
  // not fall into the retryable "bridge down" page (BUG-1: used to loop).
  const badPort = await freePort();
  const badChild = spawn(process.execPath, ['server/server.mjs'], {
    cwd: root,
    env: { ...spawnOptions.env, EI_PORT: String(badPort), DSH_URL: 'not a url' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let badStderr = '';
  badChild.stderr.on('data', (chunk) => { badStderr += chunk; });
  try {
    let badUp = false;
    for (let i = 0; i < 50; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${badPort}/healthz`)).ok) { badUp = true; break; }
      } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(badUp, true, 'second instance did not start: ' + badStderr);
    const badLaunch = await fetch(`http://127.0.0.1:${badPort}/dsh`, { headers: { Cookie: ownerLogin.cookie }, redirect: 'manual' });
    assert.equal(badLaunch.status, 502);
    const badBody = await badLaunch.text();
    assert.match(badBody, /编号：bridge-url/);
    assert.doesNotMatch(badBody, /http-equiv="refresh"/, 'a config error must not refresh forever');
  } finally {
    await new Promise((resolve) => { badChild.once('exit', resolve); badChild.kill('SIGTERM'); });
  }

  const overview = await fetch(`${base}/api/overview`, { headers: authHeaders });
  assert.equal(overview.status, 200);
  const snapshot = await overview.json();
  assert.ok(Number.isFinite(snapshot.uptimeSeconds));
  assert.ok(snapshot.cpu && Number.isFinite(snapshot.cpu.cores));
  assert.deepEqual(snapshot.traffic, {
    ok: true,
    date: '2026-10-27',
    sampledAt: '2026-10-27T00:00:00.000Z',
    bytes: 4096,
    visits: 12,
  });

  // App Links: public, unauthenticated, and exactly the declared package.
  const links = await fetch(`${base}/.well-known/assetlinks.json`);
  assert.equal(links.status, 200);
  assert.match(links.headers.get('content-type') || '', /^application\/json/);
  const linksBody = await links.json();
  assert.equal(linksBody.length, 1);
  assert.equal(linksBody[0].target.package_name, 'xyz.entryinfinity.app');
  assert.equal(linksBody[0].target.sha256_cert_fingerprints.length, 1);
  assert.equal((await fetch(`${base}/.well-known/assetlinks.json`, { method: 'POST' })).status, 405);

  // BK-04: the overview mirrors the published document, including a stale source
  // while the job itself succeeded — never "job ok therefore healthy".
  assert.equal(snapshot.backup.available, true);
  assert.equal(snapshot.backup.health, 'degraded');
  assert.equal(snapshot.backup.backupSetId, '20261115T034500Z');
  assert.deepEqual(snapshot.backup.reasons, ['source:offsite:stale']);
  const offsite = snapshot.backup.sources.find(item => item.key === 'offsite');
  assert.equal(offsite.job, 'success');
  assert.equal(offsite.status, 'stale', 'a successful job with a stale source must not read as fresh');

  // 健康文档自身过期：聚合器停摆后不能继续展示绿色，26 小时线要降到 stale。
  const aged = JSON.parse(fs.readFileSync(backupHealthFile, 'utf8'));
  aged.computed_at = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  fs.writeFileSync(backupHealthFile, JSON.stringify(aged), { mode: 0o600 });
  const agedOverview = await (await fetch(`${base}/api/overview`, { headers: authHeaders })).json();
  assert.equal(agedOverview.backup.health, 'stale', 'an aged health document must not read as healthy');
  assert.equal(agedOverview.backup.healthRaw, 'degraded', 'the raw document value stays visible');
  assert.match(agedOverview.backup.reasons[0] || '', /^snapshot:\d+h-old$/, 'an aged document must explain itself');
  fs.writeFileSync(backupHealthFile, JSON.stringify({ ...aged, computed_at: new Date().toISOString() }), { mode: 0o600 });

  const unauthCommand = await fetch(`${base}/api/ops/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ command: 'status' }),
  });
  assert.equal(unauthCommand.status, 401);

  const statusCommand = await fetch(`${base}/api/ops/command`, {
    method: 'POST',
    headers: { ...authHeaders, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'status' }),
  });
  assert.equal(statusCommand.status, 200);
  assert.equal((await statusCommand.json()).command, 'status');

  const arbitraryCommand = await fetch(`${base}/api/ops/command`, {
    method: 'POST',
    headers: { ...authHeaders, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'id; cat /etc/shadow' }),
  });
  assert.equal(arbitraryCommand.status, 400);

  const crossOriginCommand = await fetch(`${base}/api/ops/command`, {
    method: 'POST',
    headers: { ...authHeaders, Origin: 'http://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'status' }),
  });
  assert.equal(crossOriginCommand.status, 403);

  const balance = await fetch(`${base}/api/balance`, { headers: authHeaders });
  assert.equal(balance.status, 200);
  const value = await balance.json();
  assert.equal(typeof value.ok, 'boolean');

  const cross = await fetch(`${base}/api/network`, {
    method: 'POST',
    headers: { ...authHeaders, Origin: 'http://evil.example' },
  });
  assert.equal(cross.status, 403);

  if (process.env.EI_TEST_PASSWORD) {
    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'owner', password: process.env.EI_TEST_PASSWORD }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie') || '';
    assert.match(cookie, /ei_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    const page = await fetch(`${base}/`, { headers: { Cookie: cookie.split(';')[0] } });
    assert.equal(page.status, 200);
  }

  await new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); });
  child = spawn(process.execPath, ['server/server.mjs'], spawnOptions);
  child.stderr.on('data', chunk => { stderr += chunk; });
  await waitForHealth();
  assert.ok((await (await request('/files')).json()).files.some(f => f.id === fileId), 'file metadata must survive server restart');
  assert.equal((await (await request('/projects')).json()).projects[0].id, projectId, 'projects must survive server restart');
  assert.deepEqual(Buffer.from(await (await request(`/files/${fileId}/download`)).arrayBuffer()), fileBytes);
  const dropProject = await request('/projects/' + projectId, 'DELETE');
  assert.equal(dropProject.status, 200);
  assert.equal((await (await request('/projects')).json()).projects.length, 0, 'deleted project must disappear');
  assert.equal((await (await request('/files')).json()).files[0].project, null, 'deleting a project must not delete its files');
  console.log('standalone and restart persistence tests passed');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    child.once('exit', resolve);
    setTimeout(resolve, 2000).unref();
  });
  await new Promise((resolve) => mockBridge.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
