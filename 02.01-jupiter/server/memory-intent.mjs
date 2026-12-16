/**
 * 记忆查询意图与文本分类的纯函数层。
 * 目标：把“问记忆库存/问用户画像/查精确事实/查专题材料/查档案”
 * 在进入检索前就分开，避免用同一套模糊检索回答所有问题。
 */

const PROFILE_PATTERNS = [
  /(?:你|您)(?:对|关于)(?:我|本人)(?:有)?(?:什么|啥|哪些)(?:印象|看法|评价|了解|认识)/,
  /(?:你|您)(?:觉得|认为|看)(?:我|本人)(?:是|像)?(?:一个|个)?(?:什么|怎样|怎么样|啥)(?:的)?(?:人|性格|样子)?/,
  /(?:你|您)(?:觉得|认为|看)(?:我|本人)?(?:的)?(?:性格|人|形象|表现)(?:是)?(?:怎么样|如何|怎样|什么样)?/,
  /(?:在|对)(?:你|您)(?:眼里|心里|看来|印象里).*(?:我|本人).*(?:是|像)?(?:一个|个)?(?:什么|怎样|怎么样|啥)?(?:的)?(?:人|形象)?/,
  /(?:你|您)(?:给|对)(?:我|本人).*(?:说说|讲讲|谈谈|聊聊).*(?:印象|看法|评价)/,
  /(?:你|您)(?:怎么|如何)(?:看|看待|评价)(?:我|本人)/,
  /(?:你|您)(?:了解|认识|记得)(?:我|本人)(?:吗|哪些|什么|多少)?/,
  /(?:我|本人)(?:在|给)(?:你|您)(?:心里|眼中|印象里)(?:是|像)?(?:一个)?(?:什么|怎样|怎么样|啥)?(?:的)?(?:人|形象|存在)?/,
  /(?:我|本人)(?:是|像)(?:一个)?(?:什么|怎样|怎么样|啥)(?:样)?(?:的)?(?:人|性格|人)/,
]

const PROFILE_FACT_PATTERNS = [
  /(?:我的|关于我的|我本人的)(?:姓名|名字|学校|专业|学历|年级|年龄|身高|体重|生日|家庭|父母|弟弟|工作|兼职|收入|贷款|债务|健康|睡眠|心理|偏好|喜好|习惯|目标|计划|设备|手机|电脑|平板|服务器|账号|订阅)/,
  /(?:我|本人)(?:叫|是|读|学|住在|来自|在.*(?:工作|上学|读书)|有.*(?:贷款|债务|弟弟|妹妹|父母)|用.*(?:手机|电脑|平板|服务器)|喜欢|偏好|习惯|讨厌|计划|准备|打算)/,
  /(?:记得|记住)(?:我|关于我)(?:什么|哪些|多少|吗|？|\?)/,
  /(?:我的|关于我的)(?:偏好|喜好|画像|资料|记忆|数字).*(?:是什么|有哪些|多少|吗|？|\?)/,
]

const META_PATTERNS = [
  /(?:记忆库|记忆系统|本机记忆|本地记忆|长期记忆)/,
  /(?:能|可以)(?:读取|读到|看到)(?:到)?(?:哪些|什么|多少).*(?:记忆|档案|内容)/,
  /(?:记忆|事件|摘要|画像事实).*(?:多少|几条|哪些|清单|盘点|统计|存了)/,
  /(?:盘点|统计|清单).*(?:记忆|事件|摘要|画像)/,
]

const ARCHIVE_PATTERNS = [
  /(?:档案|归档|档案馆|旧记录|原始记录|导出|档案库)/,
  /(?:找|查|翻|读|看)(?:一下)?(?:我|之前|以前|历史)(?:的)?(?:文件|资料|记录|文档|档案)/,
  /(?:之前|以前|历史)(?:的)?(?:学习|工作|项目|课程)?(?:文件|资料|记录|文档)/,
]

const CREATIVE_MARKERS = /(?:世界观|设定|角色|人设|剧情|剧本|分镜|小说|同人|跑团|TRPG|安科|明日方舟|阿瓦隆|荒坂|夜城|阿拜多斯|拉特兰|乌萨斯|泰拉|罗德岛|博士|干员|舰娘|高达|EVA|型月|Fate|原神|崩坏|星穹铁道|绝区零|蔚蓝档案|蔚蓝|碧蓝|少前|少女前线|战双|鸣潮|幻塔|深空之眼|无期迷途|重返未来|1999|边狱|废墟图书馆|脑叶|SCP|克苏鲁|战锤|星际|魔兽|最终幻想|塞尔达|宝可梦|精灵宝可梦|数码宝贝|奥特曼|假面骑士|超级战队|光之美少女|魔法少女|异世界|穿越|转生|重生|修仙|玄幻|武侠|仙侠|末世|废土|赛博朋克|蒸汽朋克|太空歌剧|群星|Stellaris)/i

const QUOTE_MARKERS = [
  /(?:以下|下面)(?:是|为)?(?:一段|一份|非常|混沌|完整|的|很|超长|今天|这段|这|份|个)*?(?:聊天记录|群聊|对话记录|多人对话|会议记录|访谈记录|转写|逐字稿|原文|材料)/,
  /(?:聊天记录|群聊记录|多人聊天|群消息|对话记录|会议记录|访谈记录|逐字稿|转录|转写)\s*[：:]/,
  /(?:^|\n)\s*(?:[\[【]?(?:[0-9]{1,2}:[0-9]{2}|上午|下午|晚上)[\]】]?\s*)?[^\n：:]{1,24}[：:]\s*(?:[^\n]{2,})/,
  /(?:^|\n)\s*[^\n]{1,24}(?:说|问|答|回复|发言)[：:]/,
  /(?:^|\n)\s*(?:用户|助手|系统|记者|主持人|甲|乙|丙|丁|A|B|C|D)[：:]/,
]

const QUESTION_PATTERNS = [
  /(?:吗|呢|么|？|\?)\s*$/,
  /(?:什么|啥|怎么|怎样|如何|为什么|为何|哪|谁|多少|几时|何时|是否|能不能|可不可以|要不要|有没有|是不是|对不对|好不好)/,
  /(?:请问|请帮我|帮我|我想知道|我想问|想问|问一下|咨询一下|告诉我|查一下|看一下|说说|讲讲|解释一下)/,
]

const OWNER_DECLARATIVE = /(?:^|[。！？\n])\s*(?:我|本人)(?:是|叫|有|在|住|来自|读|学|做|负责|用|喜欢|偏好|习惯|不喜欢|讨厌|想要|需要|打算|计划|决定|准备|正在|目标|专业|工作|家庭|父母|弟弟|妹妹|养了|记得|经历过|觉得|认为)/

export function normalizeText(value) {
  return String(value || '')
    .replace(/\r/g, '')
    .replace(/\u00a0/g, ' ')
    .trim()
}

export function isQuestionText(value) {
  const text = normalizeText(value)
  if (!text) return false
  if (/[？?]\s*$/.test(text)) return true
  // 长稿（演讲稿、逐字稿、报告）里出现“什么/怎么”不等于提问；
  // 只有短消息或明确问号才按问句处理，避免把整份稿子误判成 owner_question。
  if (text.length > 260) return false
  if (QUESTION_PATTERNS.some((pattern) => pattern.test(text))) return true
  return false
}

export function looksLikeQuotedMaterial(value) {
  const text = normalizeText(value)
  if (!text) return false
  if (QUOTE_MARKERS.some((pattern) => pattern.test(text))) return true
  const lines = text.split('\n').filter((line) => line.trim())
  if (lines.length >= 3) {
    const speakerLines = lines.filter((line) => /^(?:[^\n：:]{1,20})[：:]\s+\S/.test(line.trim()))
    if (speakerLines.length >= Math.max(2, Math.floor(lines.length * 0.35))) return true
  }
  return false
}

export function looksLikeCreativeText(value, { sessionTitle = '' } = {}) {  const text = normalizeText(value)
  const title = normalizeText(sessionTitle)
  if (CREATIVE_MARKERS.test(title)) return true
  if (CREATIVE_MARKERS.test(text) && /(?:扮演|角色|设定|剧情|场景|对白|台词|第一人称|视角|世界观|if线|IF线|同人|写一段|续写|描写)/.test(text)) return true
  // 角色扮演常见的“名字：台词”或括号动作，且不是用户自述。
  if (/（[^）]{1,80}）/.test(text) && /[：:]\s*[^\n]{4,}/.test(text)) return true
  return false
}

export function isOwnerDeclarative(value) {
  const text = normalizeText(value)
  if (!text || isQuestionText(text) || looksLikeQuotedMaterial(text)) return false
  return OWNER_DECLARATIVE.test(text)
}

export function detectMemoryIntent(query) {
  const text = normalizeText(query)
  if (!text) return 'topical'
  // 纯数字/编号：必须走精确匹配，不能用 trigram 近似把金额、日期拉进来。
  if (/^(?:\d{3,}|[A-Z]{1,4}-\d{2,}|C\d{3,}|\d{4,}-\d{2,})$/i.test(text)) return 'exact'
  if (META_PATTERNS.some((pattern) => pattern.test(text))) return 'meta'
  if (PROFILE_PATTERNS.some((pattern) => pattern.test(text))) return 'profile_impression'
  if (PROFILE_FACT_PATTERNS.some((pattern) => pattern.test(text))) return 'profile_facts'
  if (ARCHIVE_PATTERNS.some((pattern) => pattern.test(text))) return 'archive'
  return 'topical'
}

export function isProfileIntent(intent) {
  return intent === 'profile_impression' || intent === 'profile_facts'
}

export function isSensitiveProfileQuery(query) {
  return /(?:贷款|债务|欠款|分期|还款|家庭|父母|弟弟|妹妹|心理|焦虑|抑郁|睡眠|健康|生病|关系|分手|破裂|郝晓越|借钱|经济援助|助学)/i.test(String(query || ''))
}

export function looksLikeDeliverableText(value, { sessionTitle = '' } = {}) {
  const text = normalizeText(value)
  const title = normalizeText(sessionTitle)
  const hasDraftMarker = /(?:^|\n)\s*(?:《[^》]{1,80}》)?[^\n]{0,24}(?:演讲稿|逐字稿|朗读提示|PPT|汇报稿|报告稿)/.test(text)
  if (/(?:演讲稿|PPT|ppt|报告|方案|分享|论文|汇报|申请|总结|文案|推文|策划)/.test(title) && (hasDraftMarker || text.length >= 300)) return true
  return text.length >= 300 && hasDraftMarker
}

export function classifyText(value, { role = 'user', sessionTitle = '' } = {}) {
  const text = normalizeText(value)
  if (!text) return { sourceType: 'unknown', ownerVoice: 0, profileEligible: 0 }
  if (role === 'assistant') return { sourceType: 'assistant_output', ownerVoice: 0, profileEligible: 0 }
  // 用户自己的长稿（演讲稿/报告/PPT 文案）不是画像，也不该被“逐字稿：”误判成群聊转述。
  if (looksLikeDeliverableText(text, { sessionTitle })) return { sourceType: 'owner_deliverable', ownerVoice: 1, profileEligible: 0 }
  if (looksLikeQuotedMaterial(text)) return { sourceType: 'quoted_third_party', ownerVoice: 0, profileEligible: 0 }
  if (isQuestionText(text)) return { sourceType: 'owner_question', ownerVoice: 1, profileEligible: 0 }
  if (looksLikeCreativeText(text, { sessionTitle })) return { sourceType: 'owner_creative', ownerVoice: 1, profileEligible: 0 }
  if (isOwnerDeclarative(text)) return { sourceType: 'owner_direct', ownerVoice: 1, profileEligible: 1 }
  return { sourceType: 'unknown_user', ownerVoice: 1, profileEligible: 0 }
}

export function labelForSource(sourceType, { kind = 'memory', profileEligible = 0 } = {}) {
  if (kind === 'summary') return 'SESSION_SUMMARY'
  if (sourceType === 'assistant_output') return 'ASSISTANT_OUTPUT｜不可用于画像'
  if (sourceType === 'quoted_third_party') return 'QUOTED_MATERIAL｜不可用于画像'
  if (sourceType === 'owner_creative') return 'FICTION_OR_ROLEPLAY｜不可用于画像'
  if (sourceType === 'owner_deliverable') return 'OWNER_DELIVERABLE｜不可用于画像'
  if (sourceType === 'session_overview') return 'SESSION_OVERVIEW｜不可用于画像'
  if (sourceType === 'owner_direct' || profileEligible) return 'OWNER_QUOTE'
  if (sourceType === 'owner_question') return 'OWNER_QUESTION｜不可用于画像'
  return 'EVIDENCE｜来源未分类'
}
