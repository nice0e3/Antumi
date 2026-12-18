import { parse as parseYaml } from 'yaml'
import { splitFrontmatter } from './markdown-frontmatter'
import {
  AgentKind,
  MAX_CODING_RULE_CONTENT_CHARS,
  MAX_CODING_RULE_DESCRIPTION_CHARS,
  MAX_CODING_RULE_NAME_CHARS,
  type CodingRulePrecedence,
  type CodingRuleScope,
  type CodingRuleWorkMode
} from '@antumi/protocol'

export const MAX_CODING_RULE_TEXT_BYTES = 512 * 1024
export const MAX_CODING_RULE_DOCX_BYTES = 2 * 1024 * 1024
const MAX_DOCX_XML_BYTES = 2 * 1024 * 1024
const MAX_ZIP_ENTRIES = 1_000
const MAX_BATCH_IMPORT_RULES = 100

// Common rule and document extensions offered by the native file picker across Windows/macOS/Linux.
// Dotfiles (e.g. .cursorrules) and extensionless files also work via drag-and-drop or paste.
export const CODING_RULE_IMPORT_ACCEPT =
  '.md,.markdown,.mdc,.txt,.text,.docx,.html,.htm,.json,.yaml,.yml,.rst,.adoc,.org,.rules'

export type CodingRuleImportFormat = 'markdown' | 'mdc' | 'text' | 'json' | 'yaml' | 'html' | 'docx'

export type CodingRuleImportWarning =
  | { kind: 'truncated'; field: 'name' | 'description' | 'content'; limit: number }
  | { kind: 'unmatched-agents'; names: readonly string[] }
  | { kind: 'globs-ignored'; globs: string }
  | { kind: 'encoding-fallback'; encoding: 'gb18030' | 'utf-16le' | 'utf-16be' }
  | { kind: 'converted'; format: 'html' | 'docx' }
  | { kind: 'project-path-cleared' }
  | { kind: 'fallback-raw'; format: 'json' | 'yaml' }

export type ImportedCodingRule = {
  name: string
  description: string
  content: string
  scope: CodingRuleScope
  agents: AgentKind[] | null
  workMode: CodingRuleWorkMode
  precedence: CodingRulePrecedence
  enabled: boolean
  sourceName: string | null
  format: CodingRuleImportFormat
  warnings: readonly CodingRuleImportWarning[]
}

export type CodingRuleImportError =
  | 'empty'
  | 'too-large'
  | 'unsupported-pdf'
  | 'unsupported-legacy-doc'
  | 'binary'
  | 'invalid-docx'
  | 'docx-too-large'

export type CodingRuleImportResult =
  | { ok: true; rules: readonly ImportedCodingRule[] }
  | { ok: false; error: CodingRuleImportError; sourceName: string | null }

const FRONTMATTER_OPEN = /^---[ \t]*$/
const KNOWN_STRIPPED_EXT = /\.(?:md|markdown|mdc|txt|text|docx|html|htm|json|yaml|yml|rst|adoc|org|rules)$/i

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function truncateByGrapheme(value: string, limit: number): { text: string; truncated: boolean } {
  const clean = value.trim()
  if (clean.length <= limit) return { text: clean, truncated: false }
  const segments = new Intl.Segmenter().segment(clean.replace(/[\uD800-\uDFFF]/gu, '\uFFFD'))
  let result = ''
  for (const { segment } of segments) {
    if (result.length + segment.length > limit) break
    result += segment
  }
  return { text: result.trimEnd(), truncated: true }
}

function cleanText(raw: string): string {
  // Strip BOM, normalize CRLF/CR, and drop non-whitespace C0 control characters.
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
}

function extensionOf(filename: string | null | undefined): string {
  if (!filename) return ''
  const base = filename.trim().split(/[\\/]/).at(-1) ?? ''
  const dot = base.lastIndexOf('.')
  // Leading dot like `.cursorrules` has no extension (dot === 0).
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

function filenameStem(filename: string | null | undefined): string | null {
  if (!filename) return null
  const base = (filename.trim().split(/[\\/]/).at(-1) ?? '').trim()
  if (!base) return null
  const withoutDot = base.startsWith('.') ? base.slice(1) : base
  const stripped = withoutDot.replace(KNOWN_STRIPPED_EXT, '').trim()
  return stripped || withoutDot || null
}

function extractHeadingName(body: string): string | null {
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const heading = /^#\s+(.+?)(?:\s+#+)?$/.exec(trimmed)
    return heading?.[1]?.trim() || null
  }
  return null
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return false
  }
  return true
}

function detectBinaryFormat(bytes: Uint8Array, ext: string): 'pdf' | 'doc' | 'docx' | 'binary' | null {
  // %PDF-
  if (ext === 'pdf' || startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'
  // OLE2 Compound Document (.doc / .xls / .ppt)
  if (ext === 'doc' || startsWithBytes(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'doc'
  // ZIP archive: only accept .docx as Word document; reject other zip/jar/xlsx/pptx files.
  if (ext === 'docx') return 'docx'
  if (
    startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) || // ZIP
    startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47]) || // PNG
    startsWithBytes(bytes, [0xff, 0xd8, 0xff]) ||       // JPEG
    startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38]) || // GIF
    startsWithBytes(bytes, [0x1f, 0x8b]) ||             // GZIP
    startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])    // ELF
  ) {
    return 'binary'
  }
  return null
}

function looksBinaryText(text: string): boolean {
  if (!text) return false
  const sample = text.slice(0, 4096)
  let bad = 0
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i)
    if (code === 0xfffd || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      bad++
    }
  }
  return bad / sample.length > 0.08
}

function decodeTextBytes(
  bytes: Uint8Array
): { ok: true; text: string; warning: CodingRuleImportWarning | null } | { ok: false; error: 'binary' } {
  if (bytes.length === 0) return { ok: true, text: '', warning: null }
  if (startsWithBytes(bytes, [0xef, 0xbb, 0xbf])) {
    return { ok: true, text: new TextDecoder('utf-8').decode(bytes.subarray(3)), warning: null }
  }
  if (startsWithBytes(bytes, [0xff, 0xfe])) {
    return {
      ok: true,
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      warning: { kind: 'encoding-fallback', encoding: 'utf-16le' }
    }
  }
  if (startsWithBytes(bytes, [0xfe, 0xff])) {
    return {
      ok: true,
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      warning: { kind: 'encoding-fallback', encoding: 'utf-16be' }
    }
  }

  // Raw NUL bytes in a non-UTF-16 file strongly indicate binary content.
  const scanLimit = Math.min(bytes.length, 8192)
  for (let i = 0; i < scanLimit; i++) {
    if (bytes[i] === 0) return { ok: false, error: 'binary' }
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (looksBinaryText(text)) return { ok: false, error: 'binary' }
    return { ok: true, text, warning: null }
  } catch {
    // Common on Windows CJK text files saved in GBK/GB18030.
    try {
      const text = new TextDecoder('gb18030', { fatal: false }).decode(bytes)
      if (looksBinaryText(text)) return { ok: false, error: 'binary' }
      return { ok: true, text, warning: { kind: 'encoding-fallback', encoding: 'gb18030' } }
    } catch {
      return { ok: false, error: 'binary' }
    }
  }
}

// --- Zero-dependency ZIP + DOCX reader (compatible with Electron renderer & Node 22+) ---

type ZipEntry = {
  name: string
  compression: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  encrypted: boolean
}

function readZipDirectory(bytes: Uint8Array): ZipEntry[] | null {
  if (bytes.length < 22) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const minEocd = Math.max(0, bytes.length - 65_557)
  let eocd = -1
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null

  const totalEntries = view.getUint16(eocd + 10, true)
  const centralSize = view.getUint32(eocd + 12, true)
  const centralOffset = view.getUint32(eocd + 16, true)
  if (totalEntries > MAX_ZIP_ENTRIES) return null
  if (centralOffset + centralSize > bytes.length) return null

  const decoder = new TextDecoder('utf-8')
  const entries: ZipEntry[] = []
  let offset = centralOffset
  for (let index = 0; index < totalEntries; index++) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) return null
    const flags = view.getUint16(offset + 8, true)
    const compression = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const uncompressedSize = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localHeaderOffset = view.getUint32(offset + 42, true)
    const nameStart = offset + 46
    const nameEnd = nameStart + nameLength
    if (nameEnd > bytes.length) return null
    const name = decoder.decode(bytes.subarray(nameStart, nameEnd))
    entries.push({
      name,
      compression,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      encrypted: (flags & 0x01) !== 0
    })
    offset = nameEnd + extraLength + commentLength
  }
  return entries
}

async function inflateRawLimited(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array | 'too-large' | null> {
  if (typeof DecompressionStream !== 'function') return null
  try {
    const stream = new DecompressionStream('deflate-raw')
    const writer = stream.writable.getWriter()
    const reader = stream.readable.getReader()
    const copy = new Uint8Array(compressed.byteLength)
    copy.set(compressed)
    const writePromise = writer.write(copy).then(() => writer.close()).catch(() => {})
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        await writePromise
        return 'too-large'
      }
      chunks.push(value)
    }
    await writePromise
    const output = new Uint8Array(total)
    let cursor = 0
    for (const chunk of chunks) {
      output.set(chunk, cursor)
      cursor += chunk.byteLength
    }
    return output
  } catch {
    return null
  }
}

async function readZipEntryText(bytes: Uint8Array, entry: ZipEntry, maxBytes: number): Promise<string | 'too-large' | null> {
  if (entry.encrypted) return null
  if (entry.uncompressedSize > maxBytes) return 'too-large'
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const lh = entry.localHeaderOffset
  if (lh + 30 > bytes.length || view.getUint32(lh, true) !== 0x04034b50) return null
  const nameLength = view.getUint16(lh + 26, true)
  const extraLength = view.getUint16(lh + 28, true)
  const dataStart = lh + 30 + nameLength + extraLength
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > bytes.length) return null
  const slice = bytes.subarray(dataStart, dataEnd)

  if (entry.compression === 0) {
    if (slice.byteLength > maxBytes) return 'too-large'
    return new TextDecoder('utf-8').decode(slice)
  }
  if (entry.compression === 8) {
    const inflated = await inflateRawLimited(slice, maxBytes)
    if (inflated === 'too-large' || inflated === null) return inflated
    return new TextDecoder('utf-8').decode(inflated)
  }
  return null
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    switch (entity) {
      case 'amp': return '&'
      case 'lt': return '<'
      case 'gt': return '>'
      case 'quot': return '"'
      case 'apos': return "'"
      case 'nbsp': return ' '
      default: {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const code = Number.parseInt(entity.slice(2), 16)
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
        }
        if (entity.startsWith('#')) {
          const code = Number.parseInt(entity.slice(1), 10)
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
        }
        return full
      }
    }
  })
}

function extractParagraphText(paragraphXml: string): string {
  // Replace explicit Word line breaks and tabs before extracting <w:t> runs.
  const tokens: string[] = []
  const tokenPattern = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(?:br|cr)(?:\s[^>]*)?\/>|<w:tab(?:\s[^>]*)?\/>/g
  let match: RegExpExecArray | null
  while ((match = tokenPattern.exec(paragraphXml)) !== null) {
    if (match[1] !== undefined) tokens.push(decodeXmlEntities(match[1]))
    else if (match[0].startsWith('<w:tab')) tokens.push('\t')
    else tokens.push('\n')
  }
  return tokens.join('')
}

function docxParagraphToMarkdown(paragraphXml: string): string {
  const raw = extractParagraphText(paragraphXml).trim()
  if (!raw) return ''
  const styleMatch = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/i.exec(paragraphXml)
  const style = styleMatch?.[1]?.trim() ?? ''
  const headingMatch = /^(?:heading|标题)\s*([1-6])$/i.exec(style) ?? /^([1-6])$/.exec(style)
  if (headingMatch?.[1]) {
    const level = Number(headingMatch[1])
    return `${'#'.repeat(level)} ${raw}`
  }
  if (/^title$/i.test(style)) return `# ${raw}`
  if (/<w:numPr\b/.test(paragraphXml)) return `- ${raw}`
  return raw
}

function docxXmlToMarkdown(documentXml: string): string {
  // Walk top-level tables and paragraphs in document order so tables keep row structure.
  const blocks: string[] = []
  const blockPattern = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g
  let match: RegExpExecArray | null
  while ((match = blockPattern.exec(documentXml)) !== null) {
    const fragment = match[0]
    if (fragment.startsWith('<w:tbl')) {
      const rows: string[][] = []
      const rowPattern = /<w:tr\b[\s\S]*?<\/w:tr>/g
      let rowMatch: RegExpExecArray | null
      while ((rowMatch = rowPattern.exec(fragment)) !== null) {
        const cells: string[] = []
        const cellPattern = /<w:tc\b[\s\S]*?<\/w:tc>/g
        let cellMatch: RegExpExecArray | null
        while ((cellMatch = cellPattern.exec(rowMatch[0])) !== null) {
          const cellParagraphs: string[] = []
          const pPattern = /<w:p\b[\s\S]*?<\/w:p>/g
          let pMatch: RegExpExecArray | null
          while ((pMatch = pPattern.exec(cellMatch[0])) !== null) {
            const text = extractParagraphText(pMatch[0]).trim()
            if (text) cellParagraphs.push(text)
          }
          cells.push(cellParagraphs.join(' ').replace(/\|/g, '\\|'))
        }
        if (cells.some(Boolean)) rows.push(cells)
      }
      if (rows.length > 0) {
        const width = Math.max(...rows.map((row) => row.length))
        const pad = (row: string[]) => Array.from({ length: width }, (_, index) => row[index] ?? '')
        const header = pad(rows[0]!)
        const tableLines = [
          `| ${header.join(' | ')} |`,
          `| ${header.map(() => '---').join(' | ')} |`,
          ...rows.slice(1).map((row) => `| ${pad(row).join(' | ')} |`)
        ]
        blocks.push(tableLines.join('\n'))
      }
    } else {
      const line = docxParagraphToMarkdown(fragment)
      if (line) blocks.push(line)
    }
  }
  return cleanText(blocks.join('\n\n')).replace(/\n{3,}/g, '\n\n').trim()
}

async function extractDocx(
  bytes: Uint8Array,
  filename: string | null
): Promise<{ ok: true; title: string | null; markdown: string } | { ok: false; error: 'invalid-docx' | 'docx-too-large' | 'empty' }> {
  if (bytes.byteLength > MAX_CODING_RULE_DOCX_BYTES) return { ok: false, error: 'docx-too-large' }
  const entries = readZipDirectory(bytes)
  if (!entries) return { ok: false, error: 'invalid-docx' }
  const docEntry = entries.find((entry) => entry.name.toLowerCase() === 'word/document.xml')
  if (!docEntry) return { ok: false, error: 'invalid-docx' }

  const docXml = await readZipEntryText(bytes, docEntry, MAX_DOCX_XML_BYTES)
  if (docXml === 'too-large') return { ok: false, error: 'docx-too-large' }
  if (docXml === null) return { ok: false, error: 'invalid-docx' }

  let title: string | null = null
  const coreEntry = entries.find((entry) => entry.name.toLowerCase() === 'docprops/core.xml')
  if (coreEntry) {
    const coreXml = await readZipEntryText(bytes, coreEntry, 128 * 1024)
    if (typeof coreXml === 'string') {
      const titleMatch = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(coreXml)
      const parsedTitle = titleMatch?.[1] ? decodeXmlEntities(titleMatch[1]).trim() : ''
      if (parsedTitle) title = parsedTitle
    }
  }

  const markdown = docxXmlToMarkdown(docXml)
  if (!markdown) return { ok: false, error: 'empty' }
  return { ok: true, title: title ?? extractHeadingName(markdown) ?? filenameStem(filename), markdown }
}

// --- Pure-TS HTML to Markdown converter (zero DOM / script execution) ---

function convertHtmlToMarkdown(html: string): { title: string | null; markdown: string } {
  const cleaned = cleanText(html)
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(cleaned)
  const title = titleMatch?.[1] ? decodeXmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() || null : null

  // Preserve <pre><code> blocks verbatim before normalizing surrounding HTML whitespace.
  const codeBlocks: string[] = []
  let work = cleaned
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<pre\b[^>]*>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi, (_full, attrs: string | undefined, inner: string) => {
      const langMatch = /class=["'][^"']*language-([a-z0-9_+-]+)/i.exec(attrs ?? '')
      const lang = langMatch?.[1] ?? ''
      const body = decodeXmlEntities(inner.replace(/<[^>]+>/g, '')).trimEnd()
      const index = codeBlocks.push(`\n\n\`\`\`${lang}\n${body}\n\`\`\`\n\n`) - 1
      return `\u0001CODEBLOCK_${index}\u0001`
    })

  // Headings, lists, inline code, emphasis, blockquotes, links, breaks, paragraphs.
  work = work
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_full, level: string, inner: string) => {
      const text = decodeXmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
      return text ? `\n\n${'#'.repeat(Number(level))} ${text}\n\n` : ''
    })
    .replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_full, href: string, inner: string) => {
      const label = decodeXmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
      return label ? `[${label}](${href})` : href
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_full, inner: string) => {
      const text = decodeXmlEntities(inner.replace(/<[^>]+>/g, '')).trim()
      return text ? `\`${text}\`` : ''
    })
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_full, inner: string) => {
      const text = inner.replace(/<[^>]+>/g, '').trim()
      return text ? `**${text}**` : ''
    })
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_full, inner: string) => {
      const text = inner.replace(/<[^>]+>/g, '').trim()
      return text ? `*${text}*` : ''
    })
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_full, inner: string) => {
      const text = decodeXmlEntities(inner.replace(/<[^>]+>/g, '')).trim()
      return text ? `\n\n${text.split('\n').map((line) => `> ${line.trim()}`).join('\n')}\n\n` : ''
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_full, inner: string) => {
      const text = decodeXmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
      return text ? `\n- ${text}` : ''
    })
    .replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_full, inner: string) => {
      const cells: string[] = []
      const cellPattern = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi
      let match: RegExpExecArray | null
      while ((match = cellPattern.exec(inner)) !== null) {
        cells.push(decodeXmlEntities(match[1]!.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim())
      }
      return cells.some(Boolean) ? `\n| ${cells.join(' | ')} |` : ''
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
    .replace(/<\/(?:p|div|section|article|header|footer|ul|ol|table)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')

  work = decodeXmlEntities(work)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  work = work.replace(/\u0001CODEBLOCK_(\d+)\u0001/g, (_full, index: string) => codeBlocks[Number(index)] ?? '')
  work = work.replace(/\n{3,}/g, '\n\n').trim()
  return { title, markdown: work }
}

// --- Frontmatter, Structured JSON/YAML, and Metadata Extraction ---

function stringField(fields: Readonly<Record<string, unknown>>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = fields[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  }
  return null
}

function booleanField(fields: Readonly<Record<string, unknown>>, ...keys: string[]): boolean | null {
  for (const key of keys) {
    const value = fields[key]
    if (typeof value === 'boolean') return value
    if (typeof value === 'string') {
      const low = value.trim().toLowerCase()
      if (low === 'true' || low === 'yes' || low === '1') return true
      if (low === 'false' || low === 'no' || low === '0') return false
    }
  }
  return null
}

function listField(fields: Readonly<Record<string, unknown>>, ...keys: string[]): readonly string[] | null {
  for (const key of keys) {
    if (!(key in fields)) continue
    const value = fields[key]
    if (value === null || value === undefined) return null
    if (Array.isArray(value)) {
      return value.flatMap((entry) => (typeof entry === 'string' && entry.trim() ? [entry.trim()] : []))
    }
    if (typeof value === 'string') {
      const items = value.split(',').map((each) => each.trim()).filter(Boolean)
      return items.length > 0 ? items : null
    }
  }
  return null
}

function parseScope(fields: Readonly<Record<string, unknown>>): CodingRuleScope {
  const raw = stringField(fields, 'scope')?.toLowerCase()
  return raw === 'project' ? 'project' : 'global'
}

function parsePrecedence(fields: Readonly<Record<string, unknown>>): CodingRulePrecedence {
  const raw = stringField(fields, 'precedence', 'priority')?.toLowerCase()
  return raw === 'override' || raw === 'high' || raw === 'strict' ? 'override' : 'supplement'
}

function parseWorkMode(fields: Readonly<Record<string, unknown>>): CodingRuleWorkMode {
  const raw = stringField(fields, 'workmode', 'work_mode', 'mode')?.toLowerCase().replace(/[-_\s]/g, '')
  if (raw === 'develop' || raw === 'dev' || raw === 'write') return 'develop'
  if (raw === 'readonly' || raw === 'read') return 'readOnly'
  return 'all'
}

function parseAgents(
  fields: Readonly<Record<string, unknown>>,
  warnings: CodingRuleImportWarning[]
): AgentKind[] | null {
  const rawList = listField(fields, 'agents', 'agent', 'engines')
  if (!rawList || rawList.length === 0) return null
  if (rawList.some((entry) => entry === '*' || entry.toLowerCase() === 'all')) return null
  const matched: AgentKind[] = []
  const unmatched: string[] = []
  for (const raw of rawList) {
    const parsed = AgentKind.safeParse(raw.toLowerCase())
    if (parsed.success) {
      if (!matched.includes(parsed.data)) matched.push(parsed.data)
    } else {
      unmatched.push(raw)
    }
  }
  if (unmatched.length > 0) warnings.push({ kind: 'unmatched-agents', names: unmatched })
  return matched.length > 0 ? matched : null
}

function buildRule(input: {
  fields: Readonly<Record<string, unknown>>
  rawContent: string
  fallbackName: string | null
  sourceName: string | null
  format: CodingRuleImportFormat
  initialWarnings: readonly CodingRuleImportWarning[]
}): ImportedCodingRule | null {
  const warnings: CodingRuleImportWarning[] = [...input.initialWarnings]

  const contentResult = truncateByGrapheme(input.rawContent, MAX_CODING_RULE_CONTENT_CHARS)
  if (!contentResult.text) return null
  if (contentResult.truncated) {
    warnings.push({ kind: 'truncated', field: 'content', limit: MAX_CODING_RULE_CONTENT_CHARS })
  }

  const rawName =
    stringField(input.fields, 'name', 'title')
    ?? extractHeadingName(contentResult.text)
    ?? input.fallbackName
    ?? 'Imported Rule'
  const nameResult = truncateByGrapheme(rawName, MAX_CODING_RULE_NAME_CHARS)
  if (nameResult.truncated) {
    warnings.push({ kind: 'truncated', field: 'name', limit: MAX_CODING_RULE_NAME_CHARS })
  }

  const rawDescription = stringField(input.fields, 'description', 'summary') ?? ''
  const descriptionResult = truncateByGrapheme(rawDescription, MAX_CODING_RULE_DESCRIPTION_CHARS)
  if (descriptionResult.truncated) {
    warnings.push({ kind: 'truncated', field: 'description', limit: MAX_CODING_RULE_DESCRIPTION_CHARS })
  }

  // Never trust an imported local filesystem path automatically; clear it and tell the user.
  const rawProjectPath = stringField(input.fields, 'projectpath', 'project_path', 'project')
  if (rawProjectPath) warnings.push({ kind: 'project-path-cleared' })

  // Cursor .mdc globs / alwaysApply: false cannot conditionally gate in Phase 1; disclose clearly.
  const rawGlobs = listField(input.fields, 'globs', 'glob')
  const alwaysApply = booleanField(input.fields, 'alwaysapply', 'always_apply')
  if ((rawGlobs && rawGlobs.length > 0) || alwaysApply === false) {
    warnings.push({
      kind: 'globs-ignored',
      globs: rawGlobs && rawGlobs.length > 0 ? rawGlobs.join(', ') : 'alwaysApply: false'
    })
  }

  const enabled = booleanField(input.fields, 'enabled') ?? true
  const agents = parseAgents(input.fields, warnings)

  return {
    name: nameResult.text || 'Imported Rule',
    description: descriptionResult.text,
    content: contentResult.text,
    scope: parseScope(input.fields),
    agents,
    workMode: parseWorkMode(input.fields),
    precedence: parsePrecedence(input.fields),
    enabled,
    sourceName: input.sourceName,
    format: input.format,
    warnings
  }
}

function lowerKeys(record: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = Object.create(null)
  for (const [key, value] of Object.entries(record)) {
    next[key.toLowerCase()] = value
  }
  return next
}

function extractStructuredContent(fields: Readonly<Record<string, unknown>>): string | null {
  return stringField(fields, 'content', 'body', 'instructions', 'prompt', 'text', 'rule')
}

function parseStructuredDocument(
  cleaned: string,
  format: 'json' | 'yaml',
  filename: string | null,
  initialWarnings: readonly CodingRuleImportWarning[]
): CodingRuleImportResult {
  let parsed: unknown
  try {
    parsed = format === 'json' ? JSON.parse(cleaned) : parseYaml(cleaned, { uniqueKeys: false })
  } catch {
    parsed = undefined
  }

  const entries: Record<string, unknown>[] = []
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (isPlainRecord(item)) entries.push(lowerKeys(item))
    }
  } else if (isPlainRecord(parsed)) {
    const lowered = lowerKeys(parsed)
    const list = lowered.rules ?? lowered.items
    if (Array.isArray(list)) {
      for (const item of list) {
        if (isPlainRecord(item)) entries.push(lowerKeys(item))
      }
    } else if (extractStructuredContent(lowered)) {
      entries.push(lowered)
    }
  }

  const structuredRules: ImportedCodingRule[] = []
  for (const entry of entries.slice(0, MAX_BATCH_IMPORT_RULES)) {
    const content = extractStructuredContent(entry)
    if (!content) continue
    const rule = buildRule({
      fields: entry,
      rawContent: content,
      fallbackName: filenameStem(filename),
      sourceName: filename,
      format,
      initialWarnings
    })
    if (rule) structuredRules.push(rule)
  }

  if (structuredRules.length > 0) {
    return { ok: true, rules: structuredRules }
  }

  // Not a recognized Antumi rule schema (e.g. a plain config file): import raw text cleanly.
  const fallback = buildRule({
    fields: Object.create(null),
    rawContent: cleaned,
    fallbackName: filenameStem(filename),
    sourceName: filename,
    format,
    initialWarnings: [...initialWarnings, { kind: 'fallback-raw', format }]
  })
  return fallback ? { ok: true, rules: [fallback] } : { ok: false, error: 'empty', sourceName: filename }
}

function detectTextFormat(cleaned: string, ext: string): Exclude<CodingRuleImportFormat, 'docx'> {
  if (ext === 'mdc') return 'mdc'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'json') return 'json'
  if (ext === 'yaml' || ext === 'yml') return 'yaml'
  if (ext === 'txt' || ext === 'text' || ext === 'rst' || ext === 'adoc' || ext === 'org' || ext === 'rules') {
    return 'text'
  }
  // Sniff pasted text when no filename is given.
  const trimmed = cleaned.trim()
  if (/^<!doctype\s+html\b|^<html\b/i.test(trimmed)) return 'html'
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isPlainRecord(parsed) || Array.isArray(parsed)) return 'json'
    } catch {
      // Fall through to markdown/text.
    }
  }
  if (FRONTMATTER_OPEN.test(cleaned.split('\n')[0] ?? '')) return 'markdown'
  return ext ? 'text' : 'markdown'
}

function parseDecodedText(
  rawText: string,
  filename: string | null,
  initialWarnings: readonly CodingRuleImportWarning[]
): CodingRuleImportResult {
  const cleaned = cleanText(rawText)
  if (!cleaned.trim()) return { ok: false, error: 'empty', sourceName: filename }

  const ext = extensionOf(filename)
  const format = detectTextFormat(cleaned, ext)

  if (format === 'json' || format === 'yaml') {
    return parseStructuredDocument(cleaned, format, filename, initialWarnings)
  }

  if (format === 'html') {
    const { title, markdown } = convertHtmlToMarkdown(cleaned)
    if (!markdown) return { ok: false, error: 'empty', sourceName: filename }
    const rule = buildRule({
      fields: Object.create(null),
      rawContent: markdown,
      fallbackName: title ?? filenameStem(filename),
      sourceName: filename,
      format: 'html',
      initialWarnings: [...initialWarnings, { kind: 'converted', format: 'html' }]
    })
    return rule ? { ok: true, rules: [rule] } : { ok: false, error: 'empty', sourceName: filename }
  }

  const { fields, body, emptyFence } = splitFrontmatter(cleaned)
  if (emptyFence && !body.trim()) return { ok: false, error: 'empty', sourceName: filename }
  const content = body.trim() || extractStructuredContent(fields) || ''
  const rule = buildRule({
    fields,
    rawContent: content,
    fallbackName: filenameStem(filename),
    sourceName: filename,
    format,
    initialWarnings
  })
  return rule ? { ok: true, rules: [rule] } : { ok: false, error: 'empty', sourceName: filename }
}

// Synchronous parser for pasted Markdown / JSON / YAML / HTML / plain text.
export function importCodingRulesFromText(text: string, filename: string | null = null): CodingRuleImportResult {
  const sourceName = filename?.trim() || null
  if (new TextEncoder().encode(text).byteLength > MAX_CODING_RULE_TEXT_BYTES) {
    return { ok: false, error: 'too-large', sourceName }
  }
  return parseDecodedText(text, sourceName, [])
}

// Universal cross-platform parser for file bytes (.md, .mdc, .txt, .docx, .html, .json, .yaml, etc.).
export async function importCodingRulesFromBytes(
  bytes: Uint8Array,
  filename: string | null = null
): Promise<CodingRuleImportResult> {
  const sourceName = filename?.trim() || null
  const ext = extensionOf(sourceName)
  const binaryKind = detectBinaryFormat(bytes, ext)

  if (binaryKind === 'pdf') return { ok: false, error: 'unsupported-pdf', sourceName }
  if (binaryKind === 'doc') return { ok: false, error: 'unsupported-legacy-doc', sourceName }
  if (binaryKind === 'binary') return { ok: false, error: 'binary', sourceName }

  if (binaryKind === 'docx') {
    const extracted = await extractDocx(bytes, sourceName)
    if (!extracted.ok) return { ok: false, error: extracted.error, sourceName }
    const docxFields: Record<string, unknown> = Object.create(null)
    if (extracted.title) docxFields.title = extracted.title
    const rule = buildRule({
      fields: docxFields,
      rawContent: extracted.markdown,
      fallbackName: filenameStem(sourceName),
      sourceName,
      format: 'docx',
      initialWarnings: [{ kind: 'converted', format: 'docx' }]
    })
    return rule ? { ok: true, rules: [rule] } : { ok: false, error: 'empty', sourceName }
  }

  if (bytes.byteLength > MAX_CODING_RULE_TEXT_BYTES) {
    return { ok: false, error: 'too-large', sourceName }
  }
  const decoded = decodeTextBytes(bytes)
  if (!decoded.ok) return { ok: false, error: decoded.error, sourceName }
  return parseDecodedText(decoded.text, sourceName, decoded.warning ? [decoded.warning] : [])
}

export async function importCodingRulesFromFile(file: File): Promise<CodingRuleImportResult> {
  const sourceName = file.name.trim() || null
  const ext = extensionOf(sourceName)
  const limit = ext === 'docx' ? MAX_CODING_RULE_DOCX_BYTES : MAX_CODING_RULE_TEXT_BYTES
  if (file.size > limit) {
    return { ok: false, error: ext === 'docx' ? 'docx-too-large' : 'too-large', sourceName }
  }
  const buffer = await file.arrayBuffer()
  return importCodingRulesFromBytes(new Uint8Array(buffer), sourceName)
}
