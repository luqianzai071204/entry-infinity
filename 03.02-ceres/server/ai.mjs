// Read-only AI layer for the unified archive + Calibre index.
// It never writes to the archive database and never receives Entry's raw library files.

import { searchArchiveRemote, readArchiveRemote } from './pdlm-corpus-client.mjs';

const BASE = (process.env.EI_DEEPSEEK_BASE || 'https://api.deepseek.com').replace(/\/+$/, '');
const MODEL = process.env.EI_DEEPSEEK_MODEL || 'deepseek-v4-pro';
const API_KEY = process.env.EI_DEEPSEEK_API_KEY || process.env.DEEPSEEK_API_KEY || '';
const MAX_TOKENS = Math.max(512, Math.min(4096, Number(process.env.EI_DEEPSEEK_MAX_TOKENS) || 2200));
const AI_RATE_WINDOW_MS = 10 * 60 * 1000;
const AI_RATE_MAX = Math.max(2, Math.min(30, Number(process.env.EI_AI_RATE_MAX) || 8));
const AI_CALLS = new Map();

export function aiConfigured() {
  return Boolean(API_KEY);
}

function allowAi(user) {
  const key = String(user?.uid || user?.username || 'anonymous');
  const now = Date.now();
  const recent = (AI_CALLS.get(key) || []).filter((t) => now - t < AI_RATE_WINDOW_MS);
  if (recent.length >= AI_RATE_MAX) {
    return { ok: false, code: 'RATE_LIMITED', error: `AI 分析请求过于频繁（${AI_RATE_MAX} 次/10 分钟），请稍后再试。` };
  }
  recent.push(now);
  AI_CALLS.set(key, recent);
  return { ok: true };
}

function clean(value, limit) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, limit);
}

function sourceLabel(source) {
  return source === 'archive' ? '归档' : source === 'book' ? '书库' : '资料';
}

/**
 * Search the derived index, build a bounded evidence pack, and ask DeepSeek for
 * analysis + retrieval/archive/editing suggestions. Read-only in the strict sense:
 * no SQL writes, no file writes, no archive mutation.
 */
export async function analyzeUnified(user, query, options = {}) {
  if (!aiConfigured()) {
    return { ok: false, code: 'AI_NOT_CONFIGURED', error: 'AI 未配置：服务端缺少 DeepSeek API key。' };
  }
  const q = clean(query, 120);
  if (!q) return { ok: false, code: 'BAD_QUERY', error: '请输入要分析的问题或关键词。' };
  const rate = allowAi(user);
  if (!rate.ok) return rate;

  // 2026-12-10（P2）：原来查 unified.sqlite（不存在），命中永远为空，
  // 等于 AI 分析从来没有资料上下文。现在改为从 8100 取档案命中。
  const hit = await searchArchiveRemote(options.cookie, q, Math.max(1, Math.min(10, Number(options.limit) || 8)));
  if (!hit.available) {
    return { ok: false, code: 'INDEX_UNAVAILABLE', error: '统一索引暂不可用，请稍后重试。' };
  }
  if (!hit.results.length) {
    return { ok: false, code: 'NO_HITS', error: `没有在可读资料中命中「${q}」。` };
  }

  const docs = await readArchiveRemote(options.cookie, hit.results, 5200);
  if (!docs.length) {
    return { ok: false, code: 'NO_CONTEXT', error: '命中结果没有可读取的正文。' };
  }

  const evidence = docs.map((doc, i) => {
    const meta = doc.meta || {};
    const byline = meta.authors || meta.author || meta.source || '';
    return `【${i + 1}】${sourceLabel(doc.source)}｜${doc.title}${byline ? '｜' + byline : ''}\n${doc.text}`;
  }).join('\n\n---\n\n');

  const system = [
    '你是 Entry Infinity 的只读资料分析助手。',
    '你只能依据下面提供的资料片段回答；不得编造资料中不存在的书名、事实、数字或引文。',
    '输出中文，结构固定为：',
    '1. 结论：直接回答用户的问题，并标注证据强弱。',
    '2. 证据：用 [1]、[2] 这样的编号引用资料，概括关键原文。',
    '3. 检索建议：给出 3–6 个更适合继续检索的关键词或查询式。',
    '4. 归档建议：建议归入什么主题/项目/标签，并说明理由；只给建议，不执行。',
    '5. 编辑建议：指出可补充、删减、校订或重命名的点；只给建议，不改写原文。',
    '6. 资料缺口：如果证据不足，明确说缺什么。',
    '不要声称已经写入归档库、已经修改文件或已经执行任何操作。',
  ].join('\n');

  const body = {
    model: MODEL,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `用户问题：${q}\n\n可读资料（${docs.length} 篇，已做长度截断）：\n\n${evidence}` },
    ],
    max_tokens: MAX_TOKENS,
    temperature: 0.2,
    stream: false,
  };

  let response;
  try {
    response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(95000),
    });
  } catch (error) {
    return { ok: false, code: 'UPSTREAM_UNREACHABLE', error: 'DeepSeek 请求失败：' + clean(error?.message || error, 160) };
  }

  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!response.ok) {
    const upstream = clean(json?.error?.message || text, 240);
    return { ok: false, code: 'UPSTREAM_' + response.status, error: 'DeepSeek 返回 ' + response.status + (upstream ? '：' + upstream : '') };
  }

  const answer = String(json?.choices?.[0]?.message?.content || '').trim();
  if (!answer) {
    return { ok: false, code: 'EMPTY_ANSWER', error: 'DeepSeek 没有返回正文。' };
  }

  const citations = docs.map((doc, i) => ({
    n: i + 1,
    id: doc.id,
    type: doc.source,
    title: doc.title,
    url: doc.url,
    updatedAt: doc.updatedAt,
  }));

  return {
    ok: true,
    mode: 'read-only',
    query: q,
    model: json?.model || MODEL,
    answer,
    citations,
    usage: json?.usage || null,
    docCount: docs.length,
    retrievedAt: new Date().toISOString(),
  };
}
