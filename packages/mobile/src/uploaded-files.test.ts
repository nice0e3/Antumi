import { describe, expect, it } from 'vitest'
import { appendUploadedFiles, fileSizeLabel, textWithoutUploadedFiles, uploadedFiles } from './uploaded-files'

const report = { path: '/home/me/.antumi/attachments/pasted/c/uploads/a-report.pdf', name: 'report.pdf', size: 2048 }

describe('uploaded files in a message', () => {
  it('appends the path the agent reads and marks it as the file the user picked', () => {
    const message = appendUploadedFiles('看一下这份报告', [report], 'codex')
    expect(message.text).toBe(`看一下这份报告\n\n${report.path}`)
    expect(message.references).toEqual([{
      start: '看一下这份报告\n\n'.length, end: `看一下这份报告\n\n${report.path}`.length,
      target: { kind: 'file', path: report.path, relative: null, uploaded: { name: 'report.pdf', size: 2048 } }
    }])
  })

  it('uses the agent’s own path mention and shows the message without the path', () => {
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
})
