import dns from 'node:dns/promises'
import net from 'node:net'
import { DOMParser } from 'linkedom'
import { Readability } from '@mozilla/readability'

const MAX_BYTES = Number(process.env.CHAT_READ_MAX_BYTES || 2 * 1024 * 1024)
const MAX_CHARS = Number(process.env.CHAT_READ_MAX_CHARS || 60_000)

const privateRanges = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['0.0.0.0', 8],
  ['100.64.0.0', 10],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
]

const ipv4ToInt = (ip) => ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0

const inRange = (ip, [base, bits]) => {
  if (net.isIPv4(ip) && net.isIPv4(base)) {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
    return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask)
  }
  return false
}

const isPrivateAddress = (address) => {
  if (net.isIPv4(address)) return privateRanges.some((range) => inRange(address, range))
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase()
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')
  }
  return true
}

const checkUrl = async (raw) => {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw Object.assign(new Error('链接格式不正确'), { status: 400 })
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw Object.assign(new Error('只允许 http/https 链接'), { status: 400 })
  }
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw Object.assign(new Error('不允许访问本机地址'), { status: 400 })
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw Object.assign(new Error('不允许访问内网地址'), { status: 400 })
    return url
  }
  const addresses = await dns.lookup(host, { all: true })
  if (!addresses.length) throw Object.assign(new Error('域名无法解析'), { status: 400 })
  for (const { address } of addresses) {
    if (isPrivateAddress(address)) throw Object.assign(new Error('不允许访问内网地址'), { status: 400 })
  }
  return url
}

const fetchLimited = async (url, redirects = 3) => {
  const checked = await checkUrl(url)
  const response = await fetch(checked, {
    redirect: 'manual',
    headers: { 'user-agent': 'ChatInfinity/1.0 (+https://entryinfinity.xyz)' },
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location')
    if (!location || redirects <= 0) throw Object.assign(new Error('重定向过多'), { status: 400 })
    return fetchLimited(new URL(location, checked).toString(), redirects - 1)
  }
  if (!response.ok) throw Object.assign(new Error(`读取失败 ${response.status}`), { status: 502 })
  const type = response.headers.get('content-type') || ''
  if (!type.includes('text/html') && !type.includes('text/plain') && !type.includes('application/xhtml')) {
    throw Object.assign(new Error('该链接不是可读取的网页文本'), { status: 415 })
  }
  let size = 0
  const chunks = []
  if (!response.body) throw new Error('网页没有内容')
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > MAX_BYTES) throw Object.assign(new Error('网页内容超过大小限制'), { status: 413 })
    chunks.push(Buffer.from(chunk))
  }
  return {
    url: checked.toString(),
    type,
    buffer: Buffer.concat(chunks),
  }
}

export const readLink = async (rawUrl) => {
  const page = await fetchLimited(rawUrl)
  const textRaw = page.buffer.toString('utf8')
  if (page.type.includes('text/plain')) {
    return { url: page.url, title: page.url, text: textRaw.slice(0, MAX_CHARS) }
  }
  const document = new DOMParser().parseFromString(textRaw, 'text/html')
  const article = new Readability(document).parse()
  return {
    url: page.url,
    title: article?.title || document.title || page.url,
    text: String(article?.textContent || document.body?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS),
  }
}

export { MAX_CHARS }

