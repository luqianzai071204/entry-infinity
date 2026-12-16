import { ensureUpstreamFile } from './files.mjs'

const DEEPSEEK_BASE = (process.env.DEEPSEEK_BASE_URL || process.env.EI_DEEPSEEK_BASE || 'https://api.deepseek.com').replace(/\/+$/, '')
const DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY || process.env.EI_DEEPSEEK_API_KEY || ''
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || process.env.EI_DEEPSEEK_MODEL || 'deepseek-v4-pro'
const SYSTEM = '该助手为 DeepSeek，由深度求索公司创造。'

const parseSse = async (response, { onEvent } = {}) => {
  if (!response.body) throw new Error('DeepSeek response has no body')
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let index
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      let event = 'message'
      const data = []
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).trim())
      }
      if (!data.length) continue
      let payload
      try {
        payload = JSON.parse(data.join('\n'))
      } catch {
        continue
      }
      onEvent?.(payload, event)
    }
  }
}

const request = async (body, { timeoutMs = 180_000 } = {}) => {
  if (!DEEPSEEK_KEY) throw Object.assign(new Error('DeepSeek Key 未配置'), { status: 503 })
  const response = await fetch(`${DEEPSEEK_BASE}/anthropic/v1/messages`, {
    method: 'POST',
    headers: {
      'x-api-key': DEEPSEEK_KEY,
      authorization: `Bearer ${DEEPSEEK_KEY}`,
      'anthropic-beta': 'files-api-2025-04-14',
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw Object.assign(new Error(`DeepSeek ${response.status}: ${text.slice(0, 300)}`), {
      status: response.status,
    })
  }
  const result = { text: '', thinking: '', sources: [], usage: null, stopReason: null }
  const blocks = new Map()
  await parseSse(response, {
    onEvent: (event) => {
      if (event.type === 'content_block_start') {
        const block = event.content_block
        if (block.type === 'text') blocks.set(event.index, { type: 'text', text: block.text || '' })
        else if (block.type === 'thinking') blocks.set(event.index, { type: 'thinking', text: block.thinking || '' })
        else if (block.type === 'web_search_tool_result') {
          for (const item of block.content || []) {
            if (item.type === 'web_search_result') {
              result.sources.push({
                title: item.title,
                url: item.url,
                snippet: item.snippet || '',
                site_name: item.site_name || null,
                page_age: item.page_age || null,
              })
            }
          }
        }
      } else if (event.type === 'content_block_delta') {
        const block = blocks.get(event.index)
        if (!block) return
        if (block.type === 'text' && event.delta?.type === 'text_delta') block.text += event.delta.text
        if (block.type === 'thinking' && event.delta?.type === 'thinking_delta') {
          block.text += event.delta.thinking
        }
      } else if (event.type === 'message_delta') {
        result.usage = event.usage || null
        result.stopReason = event.delta?.stop_reason || null
      }
    },
  })
  for (const block of blocks.values()) {
    if (block.type === 'text') result.text += block.text
    if (block.type === 'thinking') result.thinking += block.text
  }
  return result
}

export const isDeepSeekConfigured = () => Boolean(DEEPSEEK_KEY)

const balanceShape = (data) => ({
  isAvailable: data?.is_available === true,
  balanceInfos: Array.isArray(data?.balance_infos)
    ? data.balance_infos.map((item) => ({
        currency: item.currency || '',
        totalBalance: item.total_balance || '0',
        grantedBalance: item.granted_balance || '0',
        toppedUpBalance: item.topped_up_balance || '0',
      }))
    : [],
})

/** 读取 DeepSeek 官方余额；只返回余额字段，不把 Key 下发给前端。 */
export const deepseekBalance = async () => {
  if (!DEEPSEEK_KEY) throw Object.assign(new Error('DeepSeek Key 未配置'), { status: 503 })
  const response = await fetch(`${DEEPSEEK_BASE}/user/balance`, {
    headers: {
      authorization: `Bearer ${DEEPSEEK_KEY}`,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw Object.assign(new Error(`DeepSeek balance ${response.status}: ${text.slice(0, 200)}`), {
      status: response.status,
    })
  }
  return balanceShape(await response.json())
}

export const deepseekSearch = async (query, system = SYSTEM) => {
  if (!query.trim()) return { sources: [], text: '' }
  return request({
    model: 'deepseek-flash',
    system,
    messages: [{ role: 'user', content: `请执行联网搜索，查询：${query.slice(0, 500)}` }],
    thinking: { type: 'disabled' },
    tools: [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }],
    safety_check: { level: 'high' },
    max_tokens: 80,
  })
}

export const deepseekDescribeImage = async (fileId, prompt = '请详细描述这张图片的内容') => {
  const upstream = await ensureUpstreamFile(fileId)
  return request({
    model: 'deepseek-flash',
    system: SYSTEM,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'file', file_id: upstream } },
          { type: 'text', text: prompt },
        ],
      },
    ],
    thinking: { type: 'disabled' },
    tools: [],
    safety_check: { level: 'high' },
    max_tokens: 800,
  })
}

export const deepseekThinking = async (prompt, context = '') => {
  return request({
    model: 'deepseek-flash',
    system: SYSTEM,
    messages: [
      {
        role: 'user',
        content: `${context ? `${context}\n\n` : ''}${prompt}`.slice(0, 120_000),
      },
    ],
    thinking: { type: 'enabled' },
    tools: [],
    safety_check: { level: 'high' },
    max_tokens: 1200,
  })
}

/** 低成本结构化输出：关闭思考、限制 token 与超时，用于检索扩展等内部小任务。 */
export const deepseekJSON = async (prompt, { model = 'deepseek-flash', maxTokens = 160, timeoutMs = 2500, system = '' } = {}) => {
  return request(
    {
      model,
      ...(system ? { system } : {}),
      messages: [{ role: 'user', content: String(prompt || '').slice(0, 4000) }],
      thinking: { type: 'disabled' },
      tools: [],
      safety_check: { level: 'high' },
      max_tokens: maxTokens,
    },
    { timeoutMs }
  )
}

export { DEEPSEEK_BASE, DEEPSEEK_KEY, DEEPSEEK_MODEL, SYSTEM }
