/**
 * 轻量语义层（M3 v2）：
 * 1) 词义层同义词扩展（本地、零依赖、离线可用）；
 * 2) 查询-文本二元组重叠打分，用于在 FTS/BM25 之上做二次重排；
 * 3) 可选 DeepSeek 扩展：本地词表覆盖不到的查询，交给 deepseek-flash 生成
 *    近义检索短语（含中英互译写法），带磁盘缓存、单飞与硬超时；
 *    DeepSeek 不可用/超时/返回异常时一律回退本地词义层，不影响主链路。
 *
 * 设计目标是「把长尾语义交给远端、把高频命中留在本地」：
 * - 只有本地扩展不足（<3 条）且查询非空时才调用远端；
 * - 同一查询 30 天内只调用一次（缓存命中率随使用上升）；
 * - 远端结果最多 6 条，且必须与原查询有汉字重合或是纯 ASCII 译名，避免泛化污染。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { deepseekJSON, isDeepSeekConfigured } from './deepseek.mjs'

const GROUPS = [
  ['做梦', '梦到', '梦见', '梦境', '梦'],
  ['截图', '截屏', '截取', '屏幕快照'],
  ['服务器', '主机', '云主机', 'vps', '机器'],
  ['电脑', '计算机', 'pc', '笔电', '笔记本'],
  ['手机', '移动端', '安卓', 'iphone', 'ios'],
  ['报错', '错误', '异常', '失败', '崩了', '挂掉'],
  ['修复', '解决', '修好', '处理掉', '搞定'],
  ['密码', '口令', '密钥', '凭据', 'credential'],
  ['备份', '快照', '存档', '归档'],
  ['恢复', '还原', '回滚', 'rollback'],
  ['删除', '清理', '清除', '移除', '删掉'],
  ['并发', '并行', '同时跑', '队列', '排队'],
  ['慢', '卡顿', '延迟', '卡', '性能'],
  ['登录', '登陆', 'signin', '鉴权'],
  ['费用', '成本', '价格', '花销', '多少钱'],
  ['合同', '协议', '契约'],
  ['发票', '票据', '报销'],
  ['图片', '照片', '图像', '截图'],
  ['语音', '录音', '音频', '转写'],
  ['档案', '资料', '文档', '文件'],
  ['记忆', '回忆', '记得', '历史'],
  ['检索', '搜索', '查找', '查询'],
  ['模型', '大模型', 'llm', 'ai'],
  ['端口', 'port', '监听'],
  ['代理', 'proxy', '转发'],
  ['数据库', 'db', 'sqlite', '库'],
  ['备份盘', '磁盘', '空间', '容量'],
  ['升级', '更新', '迭代', '版本'],
  ['测试', '验证', '验收', '自检'],
  ['学校', '校园', '学院', '大学'],
  ['课程', '课', '学分', '选课'],
  ['考研', '研究生', '硕士'],
  ['转专业', '跨专业', '专业调整', '转系'],
  ['留级', '降级', '重读', '休学'],
  ['物流', '供应链', '仓储'],
  ['俄语', '俄罗斯', '俄文'],
  ['游戏', '主机', 'switch', 'xbox', 'ps5'],
  ['音乐', '歌', '曲子', '配乐'],
  ['旅行', '出行', '行程', '攻略'],
  ['航班', '飞机', '机票'],
  ['高铁', '火车', '动车', '车票'],
  ['酒店', '住宿', '民宿'],
  ['体检', '检查', '报告单'],
  ['药', '药物', '吃药', '用药'],
]

const AI_ENABLED = process.env.EI_SEMANTIC_LLM !== '0' && isDeepSeekConfigured()
const AI_TIMEOUT_MS = Number(process.env.EI_SEMANTIC_TIMEOUT_MS || 2500)
const CACHE_PATH = process.env.EI_SEMANTIC_CACHE || '<data-dir>/semantic-cache.json'
const CACHE_TTL_MS = Number(process.env.EI_SEMANTIC_CACHE_TTL_MS || 30 * 24 * 60 * 60 * 1000)
const CACHE_MAX = Number(process.env.EI_SEMANTIC_CACHE_MAX || 400)
const LLM_MAX_TERMS = 6

const stats = {
  enabled: AI_ENABLED,
  llmCalls: 0,
  cacheHits: 0,
  errors: 0,
  timeouts: 0,
  empty: 0,
  localFallback: 0,
  termsAdded: 0,
  lastMs: 0,
  totalLlmMs: 0,
  lastAt: null,
}

let cache = null
let cacheDirty = false

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s\-_/·。，、；：！？"'“”‘’（）()\[\]{}]+/g, '')
}

const NORMALIZE = normalize

function loadCache() {
  if (cache) return cache
  cache = { version: 2, entries: {} }
  try {
    const parsed = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'))
    if (parsed && parsed.entries && typeof parsed.entries === 'object') {
      cache = { version: 2, entries: parsed.entries }
      if (parsed.stats && typeof parsed.stats === 'object') {
        for (const key of ['llmCalls', 'cacheHits', 'errors', 'timeouts', 'empty', 'localFallback', 'termsAdded', 'lastMs', 'totalLlmMs']) {
          if (Number.isFinite(Number(parsed.stats[key]))) stats[key] = Number(parsed.stats[key])
        }
        if (parsed.stats.lastAt) stats.lastAt = String(parsed.stats.lastAt)
      }
    }
  } catch {
    // 缓存文件不存在或损坏时从空缓存开始
  }
  return cache
}

function saveCache() {
  if (!cacheDirty || !cache) return
  cacheDirty = false
  try {
    const entries = Object.entries(cache.entries)
      .sort((a, b) => Number(b[1]?.at || 0) - Number(a[1]?.at || 0))
      .slice(0, CACHE_MAX)
    const payload = JSON.stringify({ version: 2, entries: Object.fromEntries(entries), stats })
    const tmp = `${CACHE_PATH}.${process.pid}.tmp`
    fs.writeFileSync(tmp, payload, { mode: 0o600 })
    fs.renameSync(tmp, CACHE_PATH)
  } catch (error) {
    console.warn('[semantics] cache write failed:', error?.message || error)
  }
}

const keyOf = (query) => crypto.createHash('sha1').update(normalize(query)).digest('hex').slice(0, 16)

/** 本地词义层：返回与原查询同义组的其他说法。 */
export function expandQuery(query, max = 8) {
  const q = normalize(query)
  if (!q) return []
  const out = []
  for (const group of GROUPS) {
    const hit = group.some((word) => q.includes(normalize(word)))
    if (!hit) continue
    for (const word of group) {
      const value = String(word)
      if (q.includes(normalize(value))) continue
      if (Array.from(value).length < 2) continue
      if (!out.includes(value)) out.push(value)
    }
    if (out.length >= max) break
  }
  return out.slice(0, max)
}

/** 远端词必须与原查询有汉字重合，或是纯 ASCII 译名，避免「失败/异常」这类泛化词污染。 */
function termAllowed(q, term) {
  const t = String(term || '').trim()
  if (!t || t.length > 24) return false
  if (normalize(t) === normalize(q)) return false
  if (/^[\x20-\x7e]+$/.test(t) && t.replace(/[^A-Za-z0-9]/g, '').length >= 3) return true
  return Array.from(t).some((ch) => /[\u4e00-\u9fff]/.test(ch) && q.includes(ch))
}

export function mergeExpansion(query, extraTerms = [], { max = 8 } = {}) {
  const q = normalize(query)
  if (!q) return []
  const out = expandQuery(query, max)
  for (const term of Array.isArray(extraTerms) ? extraTerms : []) {
    if (out.length >= max) break
    const t = String(term || '').trim()
    if (!termAllowed(q, t)) continue
    if (out.some((item) => normalize(item) === normalize(t))) continue
    out.push(t)
  }
  return out.slice(0, max)
}

export function semanticStats() {
  const entries = Object.keys(loadCache().entries).length
  const total = stats.llmCalls + stats.cacheHits
  return {
    ...stats,
    cacheEntries: entries,
    cachePath: CACHE_PATH,
    cacheTtlDays: Math.round(CACHE_TTL_MS / 86_400_000),
    hitRate: total ? Number((stats.cacheHits / total).toFixed(3)) : 0,
    avgLlmMs: stats.llmCalls ? Math.round(stats.totalLlmMs / stats.llmCalls) : 0,
  }
}

const PROMPT = (query) => `你是中文检索改写器。把下面的检索查询扩展成 4-6 条适合全文检索的短语：近义说法、口语说法、常见英文译名（如果合适）。要求：
1) 只输出 JSON 字符串数组，不要解释、不要代码块；
2) 每条 2-24 个字符，不能与原查询完全相同；
3) 不要输出泛化到无关领域的词。
查询：${query.slice(0, 200)}`

let inflight = new Map()

/**
 * DeepSeek 辅助扩展。命中缓存直接返回；调用失败/超时返回空数组，由调用方回退本地词义层。
 * 单飞：同一查询并发只打一次上游。
 */
export async function expandWithLLM(query, { timeoutMs = AI_TIMEOUT_MS, max = LLM_MAX_TERMS } = {}) {
  const q = String(query || '').trim()
  if (!AI_ENABLED || q.length < 2) return []
  const key = keyOf(q)
  const entry = loadCache().entries[key]
  if (entry && Date.now() - Number(entry.at || 0) < CACHE_TTL_MS) {
    stats.cacheHits += 1
    cacheDirty = true
    saveCache()
    return (entry.terms || []).slice(0, max)
  }
  if (inflight.has(key)) return inflight.get(key)

  const task = (async () => {
    const startedAt = Date.now()
    stats.llmCalls += 1
    try {
      const result = await deepseekJSON(PROMPT(q), {
        model: 'deepseek-flash',
        maxTokens: 160,
        timeoutMs,
      })
      const text = String(result?.text || '').trim()
      const match = text.match(/\[[\s\S]*\]/)
      let terms = []
      if (match) {
        try {
          const parsed = JSON.parse(match[0])
          if (Array.isArray(parsed)) {
            terms = parsed
              .map((item) => String(item || '').trim())
              .filter((item) => termAllowed(normalize(q), item))
              .slice(0, max)
          }
        } catch {
          stats.errors += 1
        }
      }
      stats.lastMs = Date.now() - startedAt
      stats.totalLlmMs += stats.lastMs
      stats.lastAt = new Date().toISOString()
      if (!terms.length) stats.empty += 1
      loadCache().entries[key] = { q: q.slice(0, 200), terms, at: Date.now() }
      cacheDirty = true
      saveCache()
      stats.termsAdded += terms.length
      return terms
    } catch (error) {
      if (String(error?.name || '').includes('Abort') || String(error?.message || '').includes('abort')) stats.timeouts += 1
      else stats.errors += 1
      stats.lastMs = Date.now() - startedAt
      stats.lastAt = new Date().toISOString()
      stats.localFallback += 1
      cacheDirty = true
      saveCache()
      console.warn('[semantics] llm expand failed:', error?.message || error)
      return []
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, task)
  return task
}

/** 查询与文本的字符二元组重叠率（0–1），用于二次重排。 */
export function bigramScore(query, text) {
  const q = normalize(query)
  const t = normalize(text)
  if (q.length < 2 || t.length < 2) return 0
  const grams = new Set()
  for (let index = 0; index <= q.length - 2; index += 1) grams.add(q.slice(index, index + 2))
  if (!grams.size) return 0
  let hits = 0
  for (const gram of grams) if (t.includes(gram)) hits += 1
  return hits / grams.size
}

/**
 * 批量重排：一次算好 bigram 分，避免在 sort 比较器里对同一文本反复计算（12k 档案时是明显 CPU 开销）。
 * weight 默认 0.25，与旧行为一致。
 */
export function rerank(items, query, { weight = 0.25, limit = 20 } = {}) {
  const scored = items.map((item) => ({
    item,
    score: Number(item?.score || 0) + weight * bigramScore(query, item?.text || item?.title || ''),
  }))
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((entry) => {
    // 把重排后的分数写回条目；否则 API/上下文过滤看到的仍是召回阶段的旧分。
    entry.item.score = Number(entry.score.toFixed(6))
    return entry.item
  })
}
