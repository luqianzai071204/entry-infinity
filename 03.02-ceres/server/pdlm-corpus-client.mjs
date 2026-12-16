// 8090 访问 8100 的唯一出口。语料、档案、正文读取都从这里走，不要在别处再写一套。
// 鉴权：正常路径复用用户自己的会话 cookie（nginx auth_request 校验）；
//       联调时可用 EI_PDLM_PORT / EI_PDLM_TOKEN 直连 8100 做真机单测。
import https from 'node:https';
import http from 'node:http';

const HOST = 'entryinfinity.xyz';
const PORT = Number(process.env.EI_PDLM_PORT || 443);
const TOKEN = process.env.EI_PDLM_TOKEN || '';
// 走 nginx 时用 /api/pdlm（nginx 负责 rewrite + 鉴权）；直连 8100 时用 /v1 + token。
const PREFIX = TOKEN ? '/v1' : '/api/pdlm';

function requestJson(path, cookieHeader, timeoutMs = 5000) {
  const isHttps = PORT === 443;
  const agent = isHttps ? https : http;
  const headers = { Host: HOST, Accept: 'application/json' };
  if (cookieHeader) headers.Cookie = cookieHeader;
  if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;

  return new Promise((resolve) => {
    const req = agent.request({
      host: '127.0.0.1',
      port: PORT,
      path,
      method: 'GET',
      ...(isHttps ? { rejectUnauthorized: false } : {}),
      headers,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { if (body.length < 2_000_000) body += chunk; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (!data || data.ok !== true) { resolve(null); return; }
          resolve(data);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('pdlm timeout')));
    req.end();
  });
}

// 纯函数，便于单测：8100 的一条 archive 结果 -> 站点/App 的 item 形状。
export function mapArchiveRow(row, q) {
  const id = String(row?.id || '');
  const title = String(row?.title || '档案');
  return {
    id,
    type: 'archive',
    title,
    excerpt: String(row?.excerpt || ''),
    url: '/pdlm/?q=' + encodeURIComponent(title.slice(0, 40) || q || ''),
    ref: id,
    meta: { date: row?.date || '', path: row?.path || '', hits: row?.hits || 0 },
    score: Number(row?.score) || 0,
    updatedAt: row?.date || '',
  };
}

export async function searchCorpusRemote(cookieHeader, query, limit = 12) {
  const q = String(query || '').trim();
  if (!q || q.length > 100) return { available: true, route: 'pdlm', results: [] };
  const n = Math.max(1, Math.min(30, Number(limit) || 12));
  const data = await requestJson(`${PREFIX}/unified/search?mode=corpus&limit=${n}&q=${encodeURIComponent(q)}`, cookieHeader, 5000);
  if (!data) return { available: false, route: 'pdlm', results: [], error: 'pdlm_unavailable' };
  const results = (data.results || [])
    .filter((row) => row && row.kind === 'corpus')
    .map((row) => ({
      id: row.id,
      type: 'qq',
      title: row.title || '语料',
      excerpt: row.excerpt || '',
      url: '/dsh',
      ref: row.id,
      meta: {
        track: row.track || '',
        trackLabel: row.meta || '',
        conv: row.path || '',
        date: row.date || '',
        level: row.level || '',
      },
      score: Number(row.score) || 0,
      updatedAt: row.date || '',
    }));
  return { available: true, route: 'pdlm', results };
}

export async function searchArchiveRemote(cookieHeader, query, limit = 8) {
  const q = String(query || '').trim();
  if (!q || q.length > 100) return { available: true, route: 'pdlm', results: [] };
  const n = Math.max(1, Math.min(100, Number(limit) || 8));
  const data = await requestJson(`${PREFIX}/unified/search?mode=archive&limit=${n}&q=${encodeURIComponent(q)}`, cookieHeader, 5000);
  if (!data) return { available: false, route: 'pdlm', results: [], error: 'pdlm_unavailable' };
  const results = (data.results || [])
    .filter((row) => row && row.kind === 'archive')
    .map((row) => mapArchiveRow(row, q));
  return { available: true, route: 'pdlm', results };
}

// 按 id 取正文（L1 脱敏层），用于 AI 分析的证据包。总预算按篇数摊。
export async function readArchiveRemote(cookieHeader, items, budget = 5200) {
  const list = (items || []).filter((x) => x && x.id).slice(0, 12);
  if (!list.length) return [];
  const per = Math.max(400, Math.min(2600, Math.floor(budget / list.length)));
  const docs = await Promise.all(list.map(async (it) => {
    const data = await requestJson(
      `${PREFIX}/read/${encodeURIComponent(it.id)}?level=l1&max_chars=${per}`, cookieHeader, 8000);
    const text = String(data?.content || '').trim();
    if (!text) return null;
    return {
      id: it.id,
      title: it.title || '档案',
      source: 'archive',
      text: text.slice(0, per),
      meta: { date: it?.meta?.date || '', path: it?.meta?.path || '' },
    };
  }));
  return docs.filter(Boolean);
}
