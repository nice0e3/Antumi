import { editPatch } from '@antumi/protocol'

export const LONG_DOCUMENT_LINES = 6
export const LONG_DOCUMENT_CHARS = 240

export type ApprovalDocument = {
  path: string | null
  content: string
  // An edit as a diff of what it replaces, where the call says what that is.
  patch?: string
  lineCount: number
  charCount: number
  isLong: boolean
  // Core clipped the arguments, so content is only the document's start.
  truncated?: true
}

const PATH_KEYS = ['file_path', 'filePath', 'path', 'notebook_path', 'TargetFile', 'targetFile', 'target_file']
const WRITE_KEYS = ['content', 'new_source', 'file_text', 'CodeContent']
// Each replacement with the key of the text it replaces.
const EDIT_KEYS = [['new_string', 'old_string'], ['newString', 'oldString'], ['newText', 'oldText'], ['ReplacementContent', 'TargetContent']] as const

// The tail core's clip (core/src/chat-items.ts) leaves on arguments it cut short.
const CLIPPED = /\n…（已截断，共 \d+ 字）$/
// What a clipped object most likely still needs: the cut usually falls inside the document's string.
const CLOSERS = ['"}', '"}}', '"}]}', '"}]}}', '}', '}}', '}]}', '}]}}']

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype
}

function documentPath(input: Record<string, unknown>): string | null {
  for (const key of PATH_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function replacement(input: Record<string, unknown>): { content: string; patch: string | null } | null {
  for (const [key, old] of EDIT_KEYS) {
    const value = input[key]
    if (typeof value !== 'string') continue
    const before = input[old]
    return { content: value, patch: typeof before === 'string' ? editPatch(before, value) : null }
  }
  return null
}

function documentBody(input: Record<string, unknown>): { content: string; generic: boolean; patch: string | null } | null {
  for (const key of WRITE_KEYS) {
    const value = input[key]
    if (typeof value === 'string') return { content: value, generic: key === 'content', patch: null }
  }
  const edit = replacement(input)
  if (edit) return { ...edit, generic: false }
  if (Array.isArray(input.edits)) {
    const edits = input.edits.flatMap((edit) => {
      if (!isPlainObject(edit)) return []
      const found = replacement(edit) ?? (typeof edit.content === 'string' ? { content: edit.content, patch: null } : null)
      return found ? [found] : []
    })
    if (edits.length) {
      const patch = edits.some((edit) => edit.patch !== null) ? edits.map((edit) => edit.patch ?? editPatch('', edit.content)).join('\n') : null
      return { content: edits.map((edit) => edit.content).join('\n\n---\n\n'), generic: false, patch }
    }
  }
  return null
}

// Arguments core clipped, closed again so the document's start can still be read.
function parseClipped(text: string): unknown {
  const cut = text.replace(CLIPPED, '')
  if (cut === text) return undefined
  // Dropping a few characters gets past an escape (`\`, `\u12`) the cut split.
  for (let drop = 0; drop <= 5; drop++) {
    for (const closer of CLOSERS) {
      try {
        return JSON.parse(cut.slice(0, cut.length - drop) + closer)
      } catch {
        // Try the next way of closing it.
      }
    }
  }
  return undefined
}

export function extractApprovalDocument(raw: string | null | undefined): ApprovalDocument | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null

  let input: unknown
  let truncated = false
  try {
    input = JSON.parse(trimmed)
  } catch {
    input = parseClipped(trimmed)
    truncated = input !== undefined
  }
  if (!isPlainObject(input)) return null

  let path = documentPath(input)
  let body = documentBody(input)
  if (!body) {
    for (const key of ['arguments', 'input']) {
      const wrapped = input[key]
      if (!isPlainObject(wrapped)) continue
      body = documentBody(wrapped)
      if (body) {
        path = documentPath(wrapped) ?? path
        break
      }
    }
  }
  if (!body) return null

  const { content, generic, patch } = body
  const charCount = content.length
  const lineCount = charCount === 0 ? 0 : content.replace(/\r?\n$/, '').split(/\r?\n/).length
  const isLong = truncated || lineCount > LONG_DOCUMENT_LINES || charCount > LONG_DOCUMENT_CHARS
  if (path === null && generic && !isLong) return null
  return { path, content, ...(patch === null ? {} : { patch }), lineCount, charCount, isLong, ...(truncated ? { truncated: true as const } : {}) }
}
