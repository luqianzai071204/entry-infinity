// Chat Infinity 2.0 gateway + static host.
// Browser only holds the Entry Infinity session cookie. Every provider key stays server-side.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { MODELS, DEFAULT_CHAT_MODEL, DEFAULT_WORK_MODEL, getModel, modelListForClient, providerLabel } from './registry.mjs'
import { listSessions, upsertSession, deleteSession, getStats, listFiles, getFile, deleteFile as markFileDeleted } from './store.mjs'
import { readUpload, storeUpload, sendFile as sendStoredFile, extractText } from './files.mjs'
import { buildCliPrompt, streamCli, probeCli, getCliJob, fetchCliJobFile, fetchCliJobArchive } from './cli.mjs'
import { deepseekSearch, deepseekDescribeImage, deepseekThinking, deepseekBalance, isDeepSeekConfigured, DEEPSEEK_BASE, DEEPSEEK_KEY, SYSTEM } from './deepseek.mjs'
import { readLink } from './readable.mjs'

const PORT = Number(process.env.PORT || 8098)
const BASE_PATH = (process.env.CHAT_BASE_PATH || '/chat/next/').replace(/\/+$/, '') + '/'
const API_PREFIX = (process.env.CHAT_API_PREFIX || '/chat-v2-api').replace(/\/+$/, '')
const DIST = path.resolve(process.env.CHAT_DIST || '<srv-dir>/chat-infinity-v2/dist')
const LOGIN_PAGE = path.resolve(process.env.CHAT_LOGIN_PAGE || '<srv-dir>/chat-infinity-v2/server/login.html')
const ENTRY_BASE = process.env.ENTRY_BASE_URL || 'http://127.0.0.1:8090'
const MAX_BODY = Number(process.env.CHAT_MAX_BODY || 40 * 1024 * 1024)
const RATE_MAX = Number(process.env.CHAT_RATE_MAX || 80)
const RATE_WINDOW_MS = Number(process.env.CHAT_RATE_WINDOW_MS || 10 * 60 * 1000)
const REQUEST_TIMEOUT_MS = Number(process.env.CHAT_UPSTREAM_TIMEOUT_MS || 3600 * 1000)
const MAX_FALLBACK_IMAGES = 3
/** 仅本地联调使用；生产环境不要设置这个变量。 */
const AUTH_BYPASS = process.env.CHAT_AUTH_BYPASS === '1'
/** 给所有模型的日期锚点；避免“今天”被模型按训练数据猜成过去的日期。 */
const currentDate = () =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
  }).format(new Date())
const withCurrentDate = (system = '') =>
  `${system}\n\n当前日期：${currentDate()}（Asia/Shanghai）。涉及“今天、现在、最新、近期”时以此为准；需要事实时优先使用搜索工具结果。`

const CLI_PROBE_TTL_MS = Number(process.env.EI_CLI_PROBE_TTL_MS || 5 * 60 * 1000)
let cliProbeCache = null
let cliProbeInflight = null
const BALANCE_TTL_MS = Number(process.env.EI_BALANCE_TTL_MS || 60 * 1000)
let balanceCache = null
let balanceInflight = null

/** 读取 CLI 版本/模型目录；结果缓存，桥接不可用时不阻塞主链路。 */
async function getCliProbe({ force = false } = {}) {
  if (!force && cliProbeCache && Date.now() - cliProbeCache.checkedAtMs < CLI_PROBE_TTL_MS) {
    return cliProbeCache.value
  }
  if (cliProbeInflight) return cliProbeInflight
  cliProbeInflight = probeCli()
    .then((value) => {
      const normalized = {
        available: value?.ok === true,
        version: value?.version || '',
        modelCount: Number(value?.modelCount || 0),
        models: Array.isArray(value?.models) ? value.models : [],
        transport: value?.transport || {},
        checkedAt: value?.checkedAt || new Date().toISOString(),
      }
      cliProbeCache = { checkedAtMs: Date.now(), value: normalized }
      return normalized
    })
    .catch((error) => {
      const normalized = {
        available: false,
        version: '',
        modelCount: 0,
        models: [],
        transport: {},
        checkedAt: new Date().toISOString(),
        error: error?.message || String(error),
      }
      cliProbeCache = { checkedAtMs: Date.now(), value: normalized }
      return normalized
    })
    .finally(() => {
      cliProbeInflight = null
    })
  return cliProbeInflight
}
void getCliProbe()

/** DeepSeek 余额缓存；接口失败不阻断聊天。 */
async function getDeepSeekBalance({ force = false } = {}) {
  if (!force && balanceCache && Date.now() - balanceCache.checkedAtMs < BALANCE_TTL_MS) {
    return balanceCache.value
  }
  if (balanceInflight) return balanceInflight
  balanceInflight = deepseekBalance()
    .then((value) => {
      balanceCache = { checkedAtMs: Date.now(), value: { ok: true, ...value } }
      return balanceCache.value
    })
    .catch((error) => {
      balanceCache = {
        checkedAtMs: Date.now(),
        value: { ok: false, error: error?.message || String(error) },
      }
      return balanceCache.value
    })
    .finally(() => {
      balanceInflight = null
    })
  return balanceInflight
}

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.map', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
])

const rate = new Map()

function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  })
  res.end(payload)
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim()
  return req.socket.remoteAddress || 'unknown'
}

function rateKey(req) {
  return crypto.createHash('sha256').update(`${clientIp(req)}|${req.headers.cookie || ''}`).digest('hex').slice(0, 24)
}

function takeRate(req) {
  const now = Date.now()
  const key = rateKey(req)
  const entry = rate.get(key)
  if (!entry || entry.reset <= now) {
    rate.set(key, { count: 1, reset: now + RATE_WINDOW_MS })
    return { ok: true }
  }
  if (entry.count >= RATE_MAX) return { ok: false, retryAfter: Math.ceil((entry.reset - now) / 1000) }
  entry.count += 1
  return { ok: true }
}

function cleanupRate() {
  const now = Date.now()
  for (const [key, entry] of rate) if (entry.reset <= now) rate.delete(key)
  if (rate.size > 3000) rate.clear()
}

async function authenticated(req) {
  if (AUTH_BYPASS) return true
  const cookie = req.headers.cookie
  if (!cookie) return false
  try {
    const response = await fetch(`${ENTRY_BASE}/api/session`, {
      headers: { cookie, accept: 'application/json' },
      signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) return false
    const body = await response.json()
    return body?.authenticated === true
  } catch (error) {
    console.error('gateway auth check failed:', error?.message || error)
    return false
  }
}

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath)
  const normalized = path.posix.normalize(decoded)
  if (!normalized.startsWith(BASE_PATH)) return null
  const relative = normalized.slice(BASE_PATH.length)
  if (!relative || relative.includes('\0')) return null
  const full = path.resolve(DIST, relative)
  if (!full.startsWith(DIST + path.sep) && full !== DIST) return null
  return full
}

function sendStatic(req, res, filePath, { noStore = false, inline = false } = {}) {
  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) {
      json(res, 404, { ok: false, error: '资源不存在' })
      return
    }
    const ext = path.extname(filePath).toLowerCase()
    const type = MIME.get(ext) || 'application/octet-stream'
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': noStore ? 'no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      ...(inline ? { 'Content-Disposition': 'inline' } : {}),
    })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(filePath).pipe(res)
  })
}

function sendLogin(req, res) {
  fs.readFile(LOGIN_PAGE, 'utf8', (error, html) => {
    if (error) return json(res, 500, { ok: false, error: '登录页不可用' })
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? '' : html)
  })
}

function readBody(req) {
  const length = Number(req.headers['content-length'] || 0)
  if (length > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 })
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const sseHead = (res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
}

const sendSse = (res, event) => {
  if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`)
}

const textContent = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((block) => block?.type === 'text').map((block) => block.text || '').join('\n')
}

const lastUserText = (messages) => {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      const text = textContent(messages[i].content).trim()
      if (text) return text
    }
  }
  return ''
}

const urlsInText = (text) => {
  const matches = String(text || '').match(/https?:\/\/[^\s<>"'）)]+/g) || []
  return [...new Set(matches)].slice(0, 3)
}

const fileIdsInMessages = (messages) => {
  const ids = []
  for (const message of messages || []) {
    if (message?.role !== 'user' || !Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block?.type === 'image' || block?.type === 'document') {
        const id = block?.source?.file_id
        if (id && !ids.includes(id)) ids.push(id)
      }
    }
  }
  return ids
}

const clone = (value) => JSON.parse(JSON.stringify(value))

async function mapDeepSeekFiles(messages) {
  const mapped = clone(messages || [])
  for (const message of mapped) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      const id = block?.source?.file_id
      if (!id || block.source.type !== 'file') continue
      const record = getFile(id)
      if (!record) continue
      const { ensureUpstreamFile } = await import('./files.mjs')
      block.source.file_id = await ensureUpstreamFile(id)
    }
  }
  return mapped
}

async function proxyDeepSeek(req, res, body) {
  if (!isDeepSeekConfigured()) {
    json(res, 503, { error: { message: 'DeepSeek Key 未配置' } })
    return
  }
  const messages = await mapDeepSeekFiles(body.messages)
  const payload = {
    ...body,
    model: body.model || DEFAULT_CHAT_MODEL,
    system: withCurrentDate(body.system || SYSTEM),
    messages,
    stream: true,
  }
  for (const key of ['mode', 'effort', 'readUrl', 'cliSessionId']) delete payload[key]
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)
  try {
    const upstream = await fetch(`${DEEPSEEK_BASE}/anthropic/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': DEEPSEEK_KEY,
        authorization: `Bearer ${DEEPSEEK_KEY}`,
        'anthropic-beta': 'files-api-2025-04-14',
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '')
      json(res, upstream.status, { error: { message: text.slice(0, 500) || 'DeepSeek 请求失败' } })
      return
    }
    const headers = {}
    for (const [name, value] of upstream.headers) {
      if (['transfer-encoding', 'connection', 'content-encoding', 'content-length', 'set-cookie'].includes(name)) continue
      headers[name] = value
    }
    headers['cache-control'] = 'no-store'
    headers['x-content-type-options'] = 'nosniff'
    headers['x-chat-route'] = 'deepseek-native'
    res.writeHead(upstream.status, headers)
    if (!upstream.body) return res.end()
    Readable.fromWeb(upstream.body).pipe(res)
  } catch (error) {
    if (!res.headersSent) {
      json(res, error?.name === 'AbortError' ? 504 : 502, {
        error: { message: error?.name === 'AbortError' ? '上游请求超时' : '上游请求失败' },
      })
    } else res.destroy()
  } finally {
    clearTimeout(timer)
    res.off('close', onClose)
  }
}

async function collectCliContext(body) {
  const context = []
  const files = fileIdsInMessages(body.messages)
  let imageCount = 0
  for (const id of files) {
    const record = getFile(id)
    if (!record) continue
    if ((record.mime || '').startsWith('image/')) {
      if (imageCount >= MAX_FALLBACK_IMAGES) continue
      imageCount += 1
      try {
        const result = await deepseekDescribeImage(id, '请提取这张图片中与用户问题有关的信息，并说明可见文字。')
        if (result.text) context.push(`[图片 ${record.name} 的视觉说明]\n${result.text}`)
      } catch (error) {
        context.push(`[图片 ${record.name} 无法解析：${error.message}]`)
      }
    } else {
      try {
        const result = await extractText(id)
        if (result.kind === 'unsupported') {
          context.push(`[附件 ${record.name} 的格式暂不支持文本抽取]`)
        } else if (result.text) {
          context.push(`[附件 ${record.name} 的文本]\n${result.text.slice(0, 20_000)}`)
        }
      } catch (error) {
        context.push(`[附件 ${record.name} 无法解析：${error.message}]`)
      }
    }
  }
  return context
}

const blockUseId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`

async function chatCli(req, res, body, model) {
  const promptText = lastUserText(body.messages) || '请分析本轮附件。'
  const route = [`model:${providerLabel(model.providerId)}/${model.name}`]
  let context = ''
  const sources = []

  const wantsSearch =
    body.search === true ||
    (Array.isArray(body.tools) &&
      body.tools.some((tool) => tool?.name === 'deepseek_web_search' || tool?.type === 'deepseek_web_search'))
  if (wantsSearch) {
    try {
      const search = await deepseekSearch(promptText, withCurrentDate(SYSTEM))
      if (search.sources.length) {
        sources.push(...search.sources)
        context += `\n\n[联网搜索结果]\n${search.sources
          .map((item, index) => `${index + 1}. ${item.title}\n${item.url}\n${item.snippet || ''}`)
          .join('\n\n')}`
        route.push('search:DeepSeek')
      }
    } catch (error) {
      route.push(`search-failed:${error.message}`)
    }
  }

  if (body.readUrl !== false) {
    const urls = urlsInText(promptText)
    if (urls.length) {
      for (const url of urls) {
        try {
          const page = await readLink(url)
          if (page.text) {
            context += `\n\n[网页 ${page.title}]\n${page.text.slice(0, 8_000)}`
            route.push('read-link:Gateway')
          }
        } catch (error) {
          route.push(`read-link-failed:${error.message}`)
        }
      }
    }
  }

  const fileContext = await collectCliContext(body)
  if (fileContext.length) {
    context += `\n\n${fileContext.join('\n\n')}`
    route.push('files:Gateway')
  }

  // CLI 模型没有原生思考块。用户显式开启时，只让 DeepSeek 产出“思考提纲”，
  // 再把提纲作为参考交给 CLI 生成最终回答；最终回答绝不能由 DeepSeek 代替。
  let thinkingText = ''
  if (body.thinking?.type === 'enabled' && !model.capabilities.thinking) {
    try {
      route.push('thinking:DeepSeek')
      const result = await deepseekThinking(
        buildCliPrompt({
          system: withCurrentDate(
            '你是 Chat Infinity 的思考助手。只输出可供另一个模型参考的思考提纲、关键检查点与风险点；不要输出最终答复，不要代替最终回答。',
          ),
          messages: body.messages,
          context,
        }),
        '',
      )
      thinkingText = result.thinking || result.text || ''
      if (thinkingText) thinkingText = thinkingText.slice(0, 4_000)
    } catch (error) {
      route.push(`thinking-failed:${error.message}`)
    }
  }

  const finalContext = thinkingText
    ? `${context}\n\n[思考提纲（DeepSeek 生成，仅供参考；请自行判断，不要照抄，也不要把它当作最终答复）]\n${thinkingText}`
    : context

  const prompt = buildCliPrompt({
    system: withCurrentDate('你是 Chat Infinity 的助手。当前用户选择了豆包 CLI 模型；不要声称自己是 DeepSeek，也不要虚构没有调用过的工具。'),
    messages: body.messages,
    context: finalContext,
  })

  sseHead(res)
  const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`
  sendSse(res, {
    type: 'message_start',
    message: { id: `msg_${crypto.randomUUID()}`, model: model.id, route, jobId },
  })

  let index = 0
  if (thinkingText) {
    sendSse(res, {
      type: 'content_block_start',
      index,
      content_block: { type: 'thinking', thinking: '' },
    })
    sendSse(res, {
      type: 'content_block_delta',
      index,
      delta: { type: 'thinking_delta', thinking: thinkingText },
    })
    sendSse(res, { type: 'content_block_stop', index })
    index += 1
  }
  if (sources.length) {
    const useId = blockUseId('srvtoolu')
    sendSse(res, {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'server_tool_use',
        id: useId,
        name: 'deepseek_web_search',
        input: { action: 'search', queries: [promptText.slice(0, 300)] },
        caller: { type: 'direct' },
        kind: 'search',
      },
    })
    sendSse(res, { type: 'content_block_stop', index })
    index += 1
    sendSse(res, {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'web_search_tool_result',
        tool_use_id: useId,
        content: sources.map((item) => ({
          type: 'web_search_result',
          title: item.title || item.url,
          url: item.url,
          snippet: item.snippet || '',
          site_icon: item.site_icon || null,
          site_name: item.site_name || null,
          encrypted_content: '',
          page_age: item.page_age || null,
        })),
        kind: 'search',
      },
    })
    sendSse(res, { type: 'content_block_stop', index })
    index += 1
  }

  sendSse(res, { type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
  let textStarted = false
  try {
    for await (const event of streamCli({
      prompt,
      model: model.id,
      effort: body.effort || model.defaultEffort,
      mode: body.mode === 'work' ? 'work' : 'chat',
      sessionId: body.cliSessionId || undefined,
      jobId,
    })) {
      if (event.type === 'queued') {
        // 用模板文本提示排队，不写入正文上下文。
        sendSse(res, { type: 'ping' })
      }
      if (event.type === 'text' && event.text) {
        textStarted = true
        sendSse(res, { type: 'content_block_delta', index, delta: { type: 'text_delta', text: event.text } })
      }
      if (event.type === 'tool_use' && event.tool) {
        sendSse(res, { type: 'cli_tool_use', tool: event.tool })
      }
      if (event.type === 'tool_result' && event.id) {
        sendSse(res, {
          type: 'cli_tool_result',
          id: event.id,
          isError: !!event.isError,
          content: event.content || '',
        })
      }
      if (event.type === 'artifacts') {
        sendSse(res, {
          type: 'job_artifacts',
          jobId: event.jobId || jobId,
          files: Array.isArray(event.files) ? event.files : [],
          sandbox: event.sandbox || '',
        })
      }
    }
    sendSse(res, { type: 'content_block_stop', index })
    sendSse(res, {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: undefined,
    })
    sendSse(res, { type: 'message_stop' })
    res.end()
  } catch (error) {
    if (!textStarted) {
      sendSse(res, { type: 'error', error: { message: `CLI 调用失败：${error.message}` } })
      res.end()
      return
    }
    sendSse(res, { type: 'content_block_stop', index })
    sendSse(res, {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: undefined,
    })
    sendSse(res, { type: 'message_stop' })
    res.end()
  }
}

async function serveCliJob(req, res, apiPath, url) {
  const parts = apiPath.split('/').filter(Boolean)
  if (parts[0] !== 'v1' || parts[1] !== 'jobs' || !parts[2]) {
    return json(res, 404, { error: { message: 'Not found' } })
  }
  const jobId = decodeURIComponent(parts[2])
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(jobId)) {
    return json(res, 400, { error: { message: '产物任务 ID 无效' } })
  }
  if (parts.length === 3) {
    const job = await getCliJob(jobId).catch(() => null)
    if (!job) return json(res, 404, { error: { message: '产物存档不存在或已过期' } })
    return json(res, 200, job)
  }
  const isFile = parts[3] === 'files'
  const isArchive = parts[3] === 'archive'
  if (!isFile && !isArchive) return json(res, 404, { error: { message: 'Not found' } })
  const upstream = isFile
    ? await fetchCliJobFile(jobId, url.searchParams.get('path') || '').catch(() => null)
    : await fetchCliJobArchive(jobId).catch(() => null)
  if (!upstream) return json(res, 502, { error: { message: '产物服务不可用' } })
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '')
    return json(res, upstream.status, { error: { message: text.slice(0, 300) || '产物读取失败' } })
  }
  const headers = {}
  for (const [name, value] of upstream.headers) {
    if (['transfer-encoding', 'connection', 'content-encoding', 'content-length', 'set-cookie'].includes(name)) continue
    headers[name] = value
  }
  headers['cache-control'] = 'no-store'
  headers['x-content-type-options'] = 'nosniff'
  res.writeHead(upstream.status, headers)
  if (!upstream.body) return res.end()
  Readable.fromWeb(upstream.body).pipe(res)
}

async function proxyTools(req, res, apiPath) {
  const body = await readBody(req)
  try {
    const upstream = await fetch(`${DEEPSEEK_BASE}${apiPath}`, {
      method: req.method,
      headers: {
        'x-api-key': DEEPSEEK_KEY,
        authorization: `Bearer ${DEEPSEEK_KEY}`,
        'anthropic-beta': 'files-api-2025-04-14',
        'content-type': req.headers['content-type'] || 'application/octet-stream',
        accept: req.headers.accept || '*/*',
      },
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '')
      return json(res, upstream.status, { error: { message: text.slice(0, 500) || '语音服务请求失败' } })
    }
    const headers = {}
    for (const [name, value] of upstream.headers) {
      if (['transfer-encoding', 'connection', 'content-encoding', 'content-length', 'set-cookie'].includes(name)) continue
      headers[name] = value
    }
    headers['cache-control'] = 'no-store'
    headers['x-content-type-options'] = 'nosniff'
    res.writeHead(upstream.status, headers)
    if (!upstream.body) return res.end()
    Readable.fromWeb(upstream.body).pipe(res)
  } catch (error) {
    if (!res.headersSent) {
      json(res, error?.name === 'AbortError' ? 504 : 502, {
        error: { message: error?.name === 'AbortError' ? '语音服务超时' : '语音服务不可用' },
      })
    } else res.destroy()
  }
}

async function handleChat(req, res) {
  const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
  const model = getModel(body.model)
  if (!model) return json(res, 400, { error: { message: `未知模型：${body.model || ''}` } })
  const limit = takeRate(req)
  if (!limit.ok) {
    return json(res, 429, { error: { message: '请求过于频繁，请稍后再试' } }, {
      'Retry-After': String(limit.retryAfter || 60),
    })
  }
  if (model.providerId === 'doubao-cli') return chatCli(req, res, body, model)
  return proxyDeepSeek(req, res, { ...body, model: model.id })
}

async function syncSessions(req, res) {
  const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
  const sessions = Array.isArray(body.sessions) ? body.sessions : []
  let saved = 0
  for (const session of sessions.slice(0, 200)) {
    try {
      if (upsertSession(session)) saved += 1
    } catch (error) {
      console.error('sync session rejected:', session?.id, error.message)
    }
  }
  json(res, 200, { ok: true, saved, total: sessions.length })
}

async function route(req, res) {
  const url = new URL(req.url || '/', 'http://localhost')
  const pathname = url.pathname

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET,HEAD,POST,DELETE,OPTIONS', 'Cache-Control': 'no-store' })
    res.end()
    return
  }

  if (pathname === `${API_PREFIX}/health` || pathname === '/health') {
    return json(res, 200, {
      ok: true,
      service: 'chat-infinity-v2',
      version: '2.0.0',
      basePath: BASE_PATH,
      apiPrefix: API_PREFIX,
      deepseek: isDeepSeekConfigured(),
      models: MODELS.length,
      cli: cliProbeCache?.value || { available: null, checkedAt: null },
      stats: getStats(),
      defaultChatModel: DEFAULT_CHAT_MODEL,
      defaultWorkModel: DEFAULT_WORK_MODEL,
    })
  }

  if (
    pathname === '/chat' ||
    pathname === '/chat/' ||
    pathname === BASE_PATH ||
    pathname === BASE_PATH.slice(0, -1)
  ) {
    if (!(await authenticated(req))) return sendLogin(req, res)
    return sendStatic(req, res, path.join(DIST, 'index.html'), { noStore: true, inline: true })
  }

  if (pathname === `${BASE_PATH}login.html` || pathname === `${BASE_PATH}login`) {
    return sendLogin(req, res)
  }

  if (pathname.startsWith(BASE_PATH)) {
    const file = safePath(pathname)
    if (!file) return json(res, 404, { ok: false, error: '资源不存在' })
    return sendStatic(req, res, file, { noStore: pathname === `${BASE_PATH}index.html` })
  }

  if (!pathname.startsWith(API_PREFIX)) return json(res, 404, { ok: false, error: 'Not found' })
  if (!(await authenticated(req))) {
    return json(res, 401, { error: { message: '登录已过期，请重新登录 Chat Infinity' } }, {
      'WWW-Authenticate': 'Cookie realm="chat-infinity"',
    })
  }

  const apiPath = pathname.slice(API_PREFIX.length) || '/'

  if (req.method === 'GET' && apiPath === '/v1/models') {
    const cli = await getCliProbe({ force: url.searchParams.get('probe') === '1' })
    return json(res, 200, {
      object: 'list',
      data: modelListForClient(),
      providers: [
        { id: 'deepseek', label: 'DeepSeek API', available: isDeepSeekConfigured() },
        {
          id: 'doubao-cli',
          label: '豆包 CLI',
          available: cli.available === true,
          version: cli.version || '',
          modelCount: cli.modelCount || 0,
          error: cli.error || null,
        },
      ],
      cli,
      defaults: { chat: DEFAULT_CHAT_MODEL, work: DEFAULT_WORK_MODEL },
    })
  }

  if (req.method === 'GET' && apiPath === '/v1/cli/probe') {
    const cli = await getCliProbe({ force: true })
    return json(res, 200, { ok: true, cli })
  }

  if (req.method === 'GET' && apiPath === '/v1/balance') {
    const balance = await getDeepSeekBalance({ force: url.searchParams.get('refresh') === '1' })
    return json(res, 200, { ...balance, provider: 'deepseek', checkedAt: new Date().toISOString() })
  }

  if (req.method === 'GET' && apiPath.startsWith('/v1/jobs/')) {
    return serveCliJob(req, res, apiPath, url)
  }

  if (apiPath.startsWith('/v1/tools/') && ['POST', 'GET'].includes(req.method)) {
    return proxyTools(req, res, apiPath)
  }

  if (req.method === 'POST' && apiPath === '/v1/chat') {
    return handleChat(req, res)
  }

  if (req.method === 'POST' && apiPath === '/v1/work/jobs') {
    // Work 和 Chat 共用同一个流式端点；这个别名让客户端语义更清楚。
    return handleChat(req, res)
  }

  if (req.method === 'GET' && apiPath === '/v1/sync/sessions') {
    return json(res, 200, {
      ok: true,
      sessions: listSessions().map((item) => item.session),
      files: listFiles(),
      stats: getStats(),
    })
  }

  if (req.method === 'POST' && apiPath === '/v1/sync/sessions') {
    return syncSessions(req, res)
  }

  if (req.method === 'DELETE' && apiPath.startsWith('/v1/sync/sessions/')) {
    const id = decodeURIComponent(apiPath.slice('/v1/sync/sessions/'.length))
    if (!id) return json(res, 400, { error: { message: '缺少会话 ID' } })
    return json(res, 200, { ok: deleteSession(id) })
  }

  if (req.method === 'POST' && apiPath === '/v1/files') {
    try {
      const upload = await readUpload(req)
      const file = storeUpload(upload)
      return json(res, 200, {
        id: file.id,
        type: 'file',
        filename: file.name,
        size_bytes: file.size,
        created_at: new Date(file.created_at).toISOString(),
        mime_type: file.mime,
        purpose: file.purpose,
      })
    } catch (error) {
      return json(res, error?.status || 400, { error: { message: error.message } })
    }
  }

  if (req.method === 'DELETE' && apiPath.startsWith('/v1/files/')) {
    const id = decodeURIComponent(apiPath.slice('/v1/files/'.length))
    return json(res, 200, { ok: markFileDeleted(id) })
  }

  if (req.method === 'GET' && apiPath.startsWith('/v1/files/')) {
    const id = decodeURIComponent(apiPath.slice('/v1/files/'.length))
    return sendStoredFile(res, getFile(id), { download: url.searchParams.get('download') === '1' })
  }

  if (req.method === 'GET' && apiPath === '/v1/files') {
    return json(res, 200, { ok: true, files: listFiles() })
  }

  if (req.method === 'GET' && apiPath === '/v1/stats') {
    return json(res, 200, { ok: true, stats: getStats(), files: listFiles() })
  }

  if (req.method === 'GET' && apiPath === '/v1/keys') {
    return json(res, 200, {
      ok: true,
      providers: [
        { id: 'deepseek', configured: isDeepSeekConfigured(), serverManaged: true },
      ],
    })
  }

  return json(res, 404, { error: { message: '接口不存在' } })
}

const server = http.createServer((req, res) => {
  route(req, res).catch((error) => {
    console.error('gateway unhandled:', error?.message || error)
    if (!res.headersSent) json(res, error?.status || 500, { error: { message: error?.message || '服务器内部错误' } })
    else res.destroy()
  })
})

setInterval(cleanupRate, 60_000).unref()
server.listen(PORT, '127.0.0.1', () => {
  console.log(`chat-infinity-v2 listening on http://127.0.0.1:${PORT} base=${BASE_PATH} api=${API_PREFIX}`)
  console.log(`dist=${DIST} models=${MODELS.length} deepseek=${isDeepSeekConfigured()}`)
})

process.on('SIGTERM', () => server.close(() => process.exit(0)))
process.on('SIGINT', () => server.close(() => process.exit(0)))
