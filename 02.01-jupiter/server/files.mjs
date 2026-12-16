import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import Busboy from 'busboy'
import mammoth from 'mammoth'
import { getFile, putFile, setFileUpstream, fileRoot } from './store.mjs'

const MAX_FILE = Number(process.env.CHAT_FILE_MAX || 40 * 1024 * 1024)
const DEEPSEEK_BASE = (process.env.DEEPSEEK_BASE_URL || process.env.EI_DEEPSEEK_BASE || 'https://api.deepseek.com').replace(/\/+$/, '')
const DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY || process.env.EI_DEEPSEEK_API_KEY || ''

const LAYOUT_MIME = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/msword',
  'application/vnd.ms-powerpoint',
])

const safeName = (name) => String(name || 'file').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 160)

/** 读取 multipart/form-data；只接受一个 file 字段。 */
export const readUpload = (req) =>
  new Promise((resolve, reject) => {
    let busboy
    try {
      busboy = Busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: MAX_FILE, fields: 8 },
      })
    } catch (error) {
      reject(Object.assign(error, { status: 400 }))
      return
    }
    let file = null
    let purpose = null
    const fields = {}
    busboy.on('field', (name, value) => {
      fields[name] = value
      if (name === 'purpose') purpose = value || null
    })
    busboy.on('file', (name, stream, info) => {
      if (name !== 'file' || file) {
        stream.resume()
        return
      }
      const chunks = []
      let size = 0
      let truncated = false
      stream.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_FILE) {
          truncated = true
          return
        }
        chunks.push(chunk)
      })
      stream.on('limit', () => {
        truncated = true
      })
      stream.on('end', () => {
        if (!truncated) {
          file = {
            buffer: Buffer.concat(chunks),
            filename: safeName(info.filename),
            mime: String(info.mimeType || 'application/octet-stream'),
          }
        }
      })
    })
    busboy.on('error', (error) => reject(Object.assign(error, { status: 400 })))
    busboy.on('finish', () => {
      if (file?.buffer?.length) {
        resolve({ ...file, purpose, fields })
      } else {
        reject(Object.assign(new Error('没有收到文件，或文件超过大小限制'), { status: 413 }))
      }
    })
    req.pipe(busboy)
  })

/** 将上传内容按 SHA-256 去重写入磁盘。 */
export const storeUpload = ({ buffer, filename, mime, purpose }) => {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex')
  const id = `file_${sha256.slice(0, 40)}`
  const ext = path.extname(filename).slice(0, 12)
  const filePath = path.join(fileRoot, `${sha256}${ext}`)
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, buffer, { mode: 0o600 })
  }
  return putFile({
    id,
    sha256,
    name: filename,
    mime,
    size: buffer.length,
    filePath,
    purpose: purpose || (LAYOUT_MIME.has(mime) ? 'rich_layout_recognition' : mime.startsWith('image/') ? null : 'user_data'),
  })
}

export const sendFile = (res, record, { download = false } = {}) => {
  if (!record || record.deleted || !fs.existsSync(record.path)) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: { message: '附件不存在' } }))
    return
  }
  const stat = fs.statSync(record.path)
  res.writeHead(200, {
    'Content-Type': record.mime || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    ...(download ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(record.name)}` } : {}),
  })
  fs.createReadStream(record.path).pipe(res)
}

/** 上传到 DeepSeek Files API，缓存 upstream_id。没有 Key 时返回 null。 */
export const ensureUpstreamFile = async (fileId) => {
  const record = getFile(fileId)
  if (!record || record.deleted) throw Object.assign(new Error('附件不存在'), { status: 404 })
  if (record.upstream_id) return record.upstream_id
  if (!DEEPSEEK_KEY) throw Object.assign(new Error('DeepSeek Key 未配置'), { status: 503 })
  const buffer = fs.readFileSync(record.path)
  const form = new FormData()
  const purpose = record.purpose || (LAYOUT_MIME.has(record.mime) ? 'rich_layout_recognition' : 'user_data')
  if (purpose) form.append('purpose', purpose)
  form.append('file', new Blob([buffer], { type: record.mime || 'application/octet-stream' }), record.name)
  const response = await fetch(`${DEEPSEEK_BASE}/anthropic/v1/files`, {
    method: 'POST',
    headers: {
      'x-api-key': DEEPSEEK_KEY,
      authorization: `Bearer ${DEEPSEEK_KEY}`,
      'anthropic-beta': 'files-api-2025-04-14',
    },
    body: form,
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw Object.assign(new Error(`DeepSeek 文件上传失败 ${response.status}: ${text.slice(0, 300)}`), {
      status: 502,
    })
  }
  const body = await response.json()
  if (!body?.id) throw new Error('DeepSeek Files API 未返回 file_id')
  setFileUpstream(fileId, body.id)
  return body.id
}

/** 纯文本附件直接读取；PDF/DOCX 只做文本抽取，扫描件不在 P1 承诺 OCR。 */
export const extractText = async (fileId, maxChars = 60_000) => {
  const record = getFile(fileId)
  if (!record || record.deleted) throw Object.assign(new Error('附件不存在'), { status: 404 })
  const mime = record.mime || ''
  if (mime.startsWith('image/')) return { kind: 'image', text: '' }
  if (mime === 'application/pdf') {
    const pdfParse = (await import('pdf-parse')).default
    const data = await pdfParse(fs.readFileSync(record.path))
    return { kind: 'pdf', text: String(data.text || '').slice(0, maxChars), pages: data.numpages }
  }
  if (mime.includes('wordprocessingml') || mime === 'application/msword') {
    const result = await mammoth.extractRawText({ path: record.path })
    return { kind: 'docx', text: String(result.value || '').slice(0, maxChars) }
  }
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') || mime.includes('csv')) {
    return { kind: 'text', text: fs.readFileSync(record.path, 'utf8').slice(0, maxChars) }
  }
  return { kind: 'unsupported', text: '' }
}

export { MAX_FILE }
