import { numberOf, recordOrNull, recordsOf, textOrNull } from '../link/json'
import type { JsonRecord, JsonValue } from '../link/json'
import { pathText } from './mentions'

// Files the user picked on the phone and core keeps in the conversation's own folder, as they ride
// in a message (the Android app's uploaded-files.ts): the path each agent reads is written after
// the text, and a file reference (protocol's ChatReference) marks it as the file picked, so the
// chat shows its name and size rather than the computer's path.

export interface UploadedFile {
  path: string
  name: string
  size: number
}

// A file reference of a message, the one kind the phone writes and reads: uploaded holds the
// picked file's name, null for a file mentioned otherwise.
export interface FileReference {
  start: number
  end: number
  path: string
  relative: string | null
  uploaded: UploadedFile | null
}

// The file references of a message; others (folders, agents, teams) are not the phone's to draw.
export function parseFileReferences(value: JsonValue | undefined): FileReference[] {
  const out: FileReference[] = []
  for (const record of recordsOf(value)) {
    const target = recordOrNull(record['target'])
    if (target === null || target['kind'] !== 'file') continue
    const path = textOrNull(target['path'])
    const start = numberOf(record['start'], -1)
    const end = numberOf(record['end'], -1)
    if (path === null || start < 0 || end <= start) continue
    const uploaded = recordOrNull(target['uploaded'])
    const name = uploaded === null ? null : textOrNull(uploaded['name'])
    out.push({
      start: start, end: end, path: path, relative: textOrNull(target['relative']),
      uploaded: uploaded === null || name === null ? null : { path: path, name: name, size: numberOf(uploaded['size'], 0) }
    })
  }
  return out
}

// Read back as the offline cache keeps them (this shape, written whole).
export function parseCachedFileReferences(value: JsonValue | undefined): FileReference[] {
  const out: FileReference[] = []
  for (const record of recordsOf(value)) {
    const path = textOrNull(record['path'])
    const start = numberOf(record['start'], -1)
    const end = numberOf(record['end'], -1)
    if (path === null || start < 0 || end <= start) continue
    const uploaded = recordOrNull(record['uploaded'])
    const name = uploaded === null ? null : textOrNull(uploaded['name'])
    out.push({
      start: start, end: end, path: path, relative: textOrNull(record['relative']),
      uploaded: uploaded === null || name === null ? null : { path: path, name: name, size: numberOf(uploaded['size'], 0) }
    })
  }
  return out
}

// As core takes it in conversations.send.
export function fileReferenceJson(reference: FileReference): JsonRecord {
  const target: JsonRecord = { kind: 'file', path: reference.path, relative: reference.relative }
  if (reference.uploaded !== null) target['uploaded'] = { name: reference.uploaded.name, size: reference.uploaded.size }
  return { start: reference.start, end: reference.end, target: target }
}

export function uploadedFiles(references: FileReference[]): UploadedFile[] {
  const out: UploadedFile[] = []
  for (const reference of references) {
    if (reference.uploaded !== null) out.push(reference.uploaded)
  }
  return out
}

// The text as the user wrote it, without the paths core needs to give its agent the files.
export function textWithoutUploadedFiles(text: string, references: FileReference[]): string {
  const ranges = references.filter((reference: FileReference) => reference.uploaded !== null && reference.start >= 0 && reference.end <= text.length && reference.start < reference.end)
    .sort((a: FileReference, b: FileReference) => b.start - a.start)
  let shown = text
  for (const range of ranges) {
    const before = shown.slice(0, range.start)
    const start = before.endsWith('\n\n') ? range.start - 2 : before.endsWith('\n') ? range.start - 1 : range.start
    shown = shown.slice(0, start) + shown.slice(range.end)
  }
  return shown
}

export interface ComposedMessage {
  text: string
  references: FileReference[]
}

// A message's text with the files it carries written after it, as the agent reads a path.
export function appendUploadedFiles(text: string, files: UploadedFile[], agent: string): ComposedMessage {
  if (files.length === 0) return { text: text, references: [] }
  let composed = text.trimEnd()
  const references: FileReference[] = []
  for (const file of files) {
    if (composed.length > 0) composed += '\n\n'
    const start = composed.length
    composed += pathText(file.path, null, false, agent)
    references.push({ start: start, end: composed.length, path: file.path, relative: null, uploaded: { path: file.path, name: file.name, size: file.size } })
  }
  return { text: composed, references: references }
}

export function fileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// protocol's MAX_CHAT_FILES and MAX_ATTACHMENT_BYTES: files a message carries, and the size of each.
export const MAX_CHAT_FILES = 10
export const MAX_FILE_BYTES = 10 * 1024 * 1024

// Files the user picked joined to those already attached, none twice, up to a message's limit:
// those kept, and whether some did not fit.
export interface FileRoom {
  room: number
  over: boolean
}

export function fileRoom(held: number, picked: number): FileRoom {
  const room = Math.max(0, MAX_CHAT_FILES - held)
  return { room: Math.min(room, picked), over: picked > room }
}
