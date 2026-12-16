// Site-authenticated, per-user access to loopback-only Memos.
// Upstream credentials never leave the server. Site account state is checked by
// the caller on every request; no second browser login or copied site password.
import fs from 'node:fs';
import { createHmac, createHash } from 'node:crypto';
const MEMOS = process.env.EI_MEMOS_URL || 'http://127.0.0.1:5230';
const CONFIG = process.env.EI_SERVICES_CONFIG || '/etc/entry-infinity/services.json';
const tokens = new Map();
const pending = new Map();
async function call(route, options = {}, token) {
  const r = await fetch(MEMOS + route, { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Error('随笔服务暂不可用（' + r.status + '）');
  return r.status === 204 ? {} : r.json();
}
async function signIn(username, password) {
  const r = await call('/api/v1/auth/signin', { method: 'POST', body: JSON.stringify({ passwordCredentials: { username, password } }) });
  if (!r.accessToken || !r.user?.name) throw Error('随笔认证服务异常');
  return { token: r.accessToken, name: r.user.name, expires: Date.now() + 4 * 60 * 1000 };
}
async function identity(user) {
  const old = tokens.get(user.uid);
  if (old?.expires > Date.now()) return old;
  if (pending.has(user.uid)) return pending.get(user.uid);
  const promise = (async () => {
    const config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    const username = 'ei-' + createHash('sha256').update(user.uid).digest('hex').slice(0, 24);
    const password = createHmac('sha256', config.secret).update(user.uid).digest('base64url');
    let result;
    try { result = await signIn(username, password); }
    catch {
      const admin = await signIn(config.adminUsername, config.adminPassword);
      try { await call('/api/v1/users', { method: 'POST', body: JSON.stringify({ username, password, displayName: user.username, role: 'USER', state: 'NORMAL' }) }, admin.token); }
      catch { /* A concurrent creation may already have completed. */ }
      result = await signIn(username, password);
    }
    if (tokens.size > 200) tokens.clear();
    tokens.set(user.uid, result); return result;
  })();
  pending.set(user.uid, promise);
  try { return await promise; } finally { pending.delete(user.uid); }
}
export async function handleServices(req, res, url, user, sendJson, readBody, isActive = () => true) {
  const valid = () => { if (isActive()) return true; sendJson(res,401,{ok:false,error:'账户状态已变化，请重新登录'});return false; };
  try {
    const route = url.pathname;
    if (route === '/api/memos' && req.method === 'GET') {
      const who = await identity(user);
      const q = String(url.searchParams.get('q') || '').slice(0, 100);
      const params = new URLSearchParams({ pageSize: '50', filter: 'creator == ' + JSON.stringify(who.name) + (q ? ' && content.contains(' + JSON.stringify(q) + ')' : '') });
      const page = url.searchParams.get('page'); if (page && page.length < 2048) params.set('pageToken', page);
      const data = await call('/api/v1/memos?' + params, {}, who.token);
      if (!valid()) return;
      sendJson(res, 200, { ok: true, memos: data.memos || [], nextPageToken: data.nextPageToken || '' }); return;
    }
    if (route === '/api/memos' && req.method === 'POST') {
      const input = JSON.parse(await readBody(req, 65536));
      const content = String(input.content || '').trim();
      if (!content || content.length > 30000) { sendJson(res, 400, { ok: false, error: '随笔需为 1–30000 字' }); return; }
      const who = await identity(user);
      if (!valid()) return;
      const memo = await call('/api/v1/memos', { method: 'POST', body: JSON.stringify({ content, visibility: 'PRIVATE' }) }, who.token);
      sendJson(res, 201, { ok: true, memo }); return;
    }
    const match = /^\/api\/memos\/([a-zA-Z0-9-]{1,36})$/.exec(route);
    if (match && ['PATCH', 'DELETE'].includes(req.method)) {
      const who = await identity(user); const upstream = '/api/v1/memos/' + match[1];
      const memo = await call(upstream, {}, who.token);
      if (!valid()) return;
      if (memo.creator !== who.name) { sendJson(res, 404, { ok: false, error: '随笔不存在' }); return; }
      if (req.method === 'DELETE') await call(upstream, { method: 'DELETE' }, who.token);
      else {
        const input = JSON.parse(await readBody(req, 65536)); const content = String(input.content || '').trim();
        if (!valid()) return;
        if (!content || content.length > 30000) { sendJson(res, 400, { ok: false, error: '随笔需为 1–30000 字' }); return; }
        await call(upstream + '?updateMask=content', { method: 'PATCH', body: JSON.stringify({ content }) }, who.token);
      }
      sendJson(res, 200, { ok: true }); return;
    }
    sendJson(res, 405, { ok: false, error: '不支持的操作' });
  } catch { sendJson(res, 503, { ok: false, error: '服务暂不可用，请稍后重试' }); }
}
