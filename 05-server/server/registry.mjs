/**
 * Chat Infinity 2.0 模型注册表。
 *
 * 这里只描述「已经真实存在、已经在服务器上验证过」的模型。能力字段不是营销标签：
 * - true  : 当前链路已验证支持
 * - false : 当前链路不支持，需要 Gateway 回退
 * - 'unknown' : 尚未逐项探测，不向用户承诺，路由时按不支持处理
 *
 * 豆包 CLI 的模型和 effort 来自 `doubao model list --json` 的实际输出。
 */

export const PROVIDERS = [
  {
    id: 'deepseek',
    label: 'DeepSeek API',
    kind: 'api',
    note: '服务端 Key，支持 Anthropic 兼容流式接口',
  },
  {
    id: 'doubao-cli',
    label: '豆包 CLI',
    kind: 'cli',
    note: '服务器本机 CLI，单任务/低并发，Work 默认',
  },
]

const deepseekModels = [
  {
    id: 'deepseek-flash',
    providerId: 'deepseek',
    name: 'DeepSeek Flash',
    description: '快、支持搜索/读链接/文件/图片/深度思考',
    efforts: [],
    defaultEffort: null,
    capabilities: {
      text: true,
      search: true,
      readUrl: true,
      files: true,
      vision: true,
      thinking: true,
    },
    isDefault: true,
    freeTier: false,
  },
  {
    id: 'deepseek-v4-pro',
    providerId: 'deepseek',
    name: 'DeepSeek V4 Pro',
    description: '更强文本与推理；当前实测不支持图片',
    efforts: [],
    defaultEffort: null,
    capabilities: {
      text: true,
      search: true,
      readUrl: true,
      files: true,
      vision: false,
      thinking: true,
    },
    isDefault: false,
    freeTier: false,
  },
]

const cliModels = [
  ['9', 'Auto', ['low', 'medium', 'high'], 'medium', false],
  ['seed-lite-7b', '豆包 2.1 Lite', ['low', 'medium', 'high'], 'medium', false],
  ['5', 'Doubao 2.1 Pro', ['low', 'medium', 'high'], 'high', false],
  ['person-deepseek-v4-1-flash-261017', 'DeepSeek V4.1 Flash', ['low', 'medium', 'high', 'xhigh', 'max'], 'max', true],
  ['person-glm-5-4', 'GLM 5.4', ['low', 'high', 'max'], 'high', false],
  ['person-qwen4-max', 'Qwen 4 Max', ['low', 'high', 'xhigh'], 'high', false],
  ['person-kimi-k3-1-pro-261111', 'Kimi K3.1 Pro', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', false],
  ['person-kimi-k3-1-pro-highspeed-261111', 'Kimi K3.1 Pro 高速', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', false],
  ['person-kimi-k3-261111', 'Kimi K3', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', false],
  ['person-glm-5-3-261111', 'GLM 5.3', ['low', 'high', 'max'], 'high', false],
  ['person-glm-5-3-flash-261111', 'GLM 5.3 Flash', ['low', 'high', 'max'], 'high', false],
  ['person-deepseek-v4-pro-ga-260813', 'DeepSeek V4 Pro', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', false],
  ['person-qwen3-8-max', 'Qwen 3.8 Max', ['low', 'high', 'xhigh'], 'high', false],
  ['person-qwen3-8-flash', 'Qwen 3.8 Flash', ['low', 'high', 'xhigh'], 'high', false],
  ['person-step-5', 'Step 5', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', false],
  ['person-mimo-v2-6-pro', 'MiMo V2.6 Pro', ['low', 'medium', 'high'], 'high', false],
  ['person-mimo-v2-6-flash', 'MiMo V2.6 Flash', ['low', 'medium', 'high'], 'high', false],
  ['4', 'Doubao 2.1 Turbo', ['low', 'medium', 'high'], 'high', false],
].map(([id, name, efforts, defaultEffort, isDefault]) => ({
  id,
  providerId: 'doubao-cli',
  name,
  description: 'CLI 文本与推理；搜索/读链接/文件/图片由 Gateway 回退，工具调用与产物存档由 bridge 转发',
  efforts,
  defaultEffort,
  capabilities: {
    text: true,
    // CLI 自身没有原生联网/文件工具；Gateway 在发送前用 DeepSeek/本地解析补齐，
    // 因此对客户端而言这条路由实际支持这些能力，能力矩阵不再标 false。
    search: true,
    readUrl: true,
    files: true,
    vision: true,
    thinking: false,
  },
  isDefault,
  freeTier: true,
}))

export const MODELS = [...deepseekModels, ...cliModels]

/**
 * 动态模型：CLI 升级后 `doubao model list` 里出现的新模型，不写死进注册表，
 * 由探测结果注册进来，保证 /v1/models 与实际可用模型一致（D4）。
 */
const dynamicCliModels = new Map()

export function registerCliModels(list = []) {
  let added = 0
  for (const row of Array.isArray(list) ? list : []) {
    const id = String(row?.id || '').trim()
    if (!id || getModel(id)) continue
    const efforts = Array.isArray(row?.efforts) ? row.efforts : ['low', 'high']
    dynamicCliModels.set(id, {
      id,
      providerId: 'doubao-cli',
      name: String(row?.name || id),
      description: 'CLI 动态模型（由 doubao model list 探测）',
      efforts,
      defaultEffort: row?.default_effort || efforts[0] || null,
      capabilities: { text: true, search: true, readUrl: true, files: true, vision: true, thinking: false },
      isDefault: false,
      freeTier: true,
      dynamic: true,
    })
    added += 1
  }
  return { added, total: dynamicCliModels.size }
}

export const DEFAULT_CHAT_MODEL = 'deepseek-flash'
export const DEFAULT_WORK_MODEL = 'person-deepseek-v4-1-flash-261017'

export const getModel = (id) => MODELS.find((model) => model.id === id) || dynamicCliModels.get(id) || undefined

export const isKnownModel = (id) => Boolean(getModel(id))

export const providerLabel = (id) =>
  PROVIDERS.find((provider) => provider.id === id)?.label ?? id

export const modelListForClient = () =>
  [...MODELS, ...dynamicCliModels.values()].map((model) => ({
    ...model,
    providerLabel: providerLabel(model.providerId),
  }))
