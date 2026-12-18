import type { AgentKind, ChatReference } from '@antumi/protocol'
import { pathText } from '../../harmony/entry/src/main/ets/model/mentions'

// A file already kept by core for this conversation, carried in a message as a file reference.
export type UploadedFile = { path: string; name: string; size: number }

function isUploaded(reference: ChatReference): boolean {
  return reference.target.kind === 'file' && reference.target.uploaded !== undefined
}

export function uploadedFiles(references: readonly ChatReference[] = []): UploadedFile[] {
  return references.flatMap((reference) => reference.target.kind === 'file' && reference.target.uploaded
    ? [{ path: reference.target.path, ...reference.target.uploaded }]
    : [])
}

// The text as the user wrote it, without the paths core needs to give its agent the files.
export function textWithoutUploadedFiles(text: string, references: readonly ChatReference[] = []): string {
  const ranges = references.filter(isUploaded).map((reference) => [reference.start, reference.end] as const)
    .filter(([start, end]) => start >= 0 && end <= text.length && start < end)
    .sort((a, b) => b[0] - a[0])
  let shown = text
  for (const [at, end] of ranges) {
    const before = shown.slice(0, at)
    const start = before.endsWith('\n\n') ? at - 2 : before.endsWith('\n') ? at - 1 : at
    shown = shown.slice(0, start) + shown.slice(end)
  }
  return shown
}

// A message's text with the files it carries written after it, as each agent reads a path.
export function appendUploadedFiles(text: string, files: readonly UploadedFile[], agent: AgentKind): { text: string; references: ChatReference[] } {
  if (files.length === 0) return { text, references: [] }
  let composed = text.trimEnd()
  const references: ChatReference[] = []
  for (const file of files) {
    if (composed) composed += '\n\n'
    const start = composed.length
    composed += pathText(file.path, null, false, agent)
    references.push({
      start, end: composed.length,
      target: { kind: 'file', path: file.path, relative: null, uploaded: { name: file.name, size: file.size } }
    })
  }
  return { text: composed, references }
}

export function fileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
