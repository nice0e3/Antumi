import { describe, expect, it } from 'vitest'
import { ChatReference, MAX_ATTACHMENT_BYTES, MAX_CHAT_FILES as PROTOCOL_MAX_FILES } from '@antumi/protocol'
import {
  MAX_CHAT_FILES, MAX_FILE_BYTES, appendUploadedFiles, fileReferenceJson, fileRoom, fileSizeLabel, parseCachedFileReferences, parseFileReferences,
  textWithoutUploadedFiles, uploadedFiles
} from '../entry/src/main/ets/model/uploaded-files'
import { parseCachedChatItem, parseChatItem } from '../entry/src/main/ets/model/chat'

// Files picked on the phone as they ride in a message, as the Android app's uploaded-files.test.ts
// states it.

const report = { path: '/home/me/.antumi/attachments/pasted/c/uploads/a-report.pdf', name: 'report.pdf', size: 2048 }

describe('uploaded files in a message', () => {
  it('appends the path the agent reads and marks it as the file the user picked', () => {
    const message = appendUploadedFiles('看一下这份报告', [report], 'codex')
    expect(message.text).toBe(`看一下这份报告\n\n${report.path}`)
    expect(message.references.map(fileReferenceJson)).toEqual([{
      start: '看一下这份报告\n\n'.length, end: `看一下这份报告\n\n${report.path}`.length,
      target: { kind: 'file', path: report.path, relative: null, uploaded: { name: 'report.pdf', size: 2048 } }
    }])
    // What core takes: protocol's own schema reads it.
    expect(ChatReference.safeParse(fileReferenceJson(message.references[0]!)).success).toBe(true)
  })

  it('uses the agent\'s own path mention and shows the message without the path', () => {
    const message = appendUploadedFiles('看看附件', [report], 'claude')
    expect(message.text).toContain(`@${report.path}`)
    expect(textWithoutUploadedFiles(message.text, message.references)).toBe('看看附件')
    expect(uploadedFiles(message.references)).toEqual([report])
  })

  it('keeps an attachment-only message readable to the agent and empty in the bubble', () => {
    const message = appendUploadedFiles('', [report], 'codex')
    expect(message.text).toBe(report.path)
    expect(textWithoutUploadedFiles(message.text, message.references)).toBe('')
  })

  it('removes only the appended file block, leaving earlier text offsets untouched', () => {
    const text = '看 @a.ts\n\n文件在这里'
    const message = appendUploadedFiles(text, [report], 'codex')
    expect(textWithoutUploadedFiles(message.text, message.references)).toBe(text)
  })

  it('formats the sizes shown beside a file', () => {
    expect([fileSizeLabel(12), fileSizeLabel(2048), fileSizeLabel(3 * 1024 * 1024)]).toEqual(['12 B', '2 KB', '3.0 MB'])
  })

  it('reads a sent message\'s files from core and from the offline cache alike', () => {
    const message = appendUploadedFiles('看看', [report], 'codex')
    const wire = { kind: 'user', id: 'u:1', stageId: 's', at: 1, revision: 0, text: message.text, images: [], references: message.references.map(fileReferenceJson) }
    const read = parseChatItem(wire)!
    expect(uploadedFiles(read.references)).toEqual([report])
    expect(textWithoutUploadedFiles(read.text, read.references)).toBe('看看')
    const cached = parseCachedChatItem(JSON.parse(JSON.stringify(read)))!
    expect(cached.references).toEqual(read.references)
    expect(parseFileReferences([{ start: 0, end: 3, target: { kind: 'agent', id: 'x', name: 'y' } }])).toEqual([])
    expect(parseCachedFileReferences([{ start: 3, end: 1, path: '/x' }])).toEqual([])
  })
})

describe('how many files a message takes', () => {
  it('has protocol\'s limits', () => {
    expect(MAX_CHAT_FILES).toBe(PROTOCOL_MAX_FILES)
    expect(MAX_FILE_BYTES).toBe(MAX_ATTACHMENT_BYTES)
  })

  it('keeps those that fit and says when some did not', () => {
    expect(fileRoom(0, 3)).toEqual({ room: 3, over: false })
    expect(fileRoom(8, 3)).toEqual({ room: 2, over: true })
    expect(fileRoom(MAX_CHAT_FILES, 1)).toEqual({ room: 0, over: true })
  })
})
