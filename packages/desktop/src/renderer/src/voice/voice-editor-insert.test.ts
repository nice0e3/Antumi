import { describe, expect, it } from 'vitest'
import { insertVoiceTranscript, insertVoiceTranscriptIntoTextarea } from './voice-editor-insert'

describe('insertVoiceTranscript', () => {
  it('merges transcribed sentences cleanly via setText when no EditorView is mounted', () => {
    let text = '请帮我检查'
    const ok = insertVoiceTranscript(null, (next) => {
      text = typeof next === 'function' ? next(text) : next
    }, '这个功能。')
    expect(ok).toBe(true)
    expect(text).toBe('请帮我检查这个功能。')

    let english = 'Fix the'
    insertVoiceTranscript(null, (next) => {
      english = typeof next === 'function' ? next(english) : next
    }, 'voice input.')
    expect(english).toBe('Fix the voice input.')
  })

  it('ignores empty segments without mutating the editor', () => {
    let calls = 0
    const ok = insertVoiceTranscript(null, () => { calls++ }, '   ')
    expect(ok).toBe(false)
    expect(calls).toBe(0)
  })

  it('inserts at the active textarea selection range for group chats and member composers', () => {
    let text = '@评审员 帮我看下。'
    const fakeTextarea = {
      disabled: false,
      readOnly: false,
      selectionStart: 5,
      selectionEnd: 5,
      setSelectionRange() {}
    }
    const ok = insertVoiceTranscriptIntoTextarea(fakeTextarea, (next) => {
      text = typeof next === 'function' ? next(text) : next
    }, '这个方案')
    expect(ok).toBe(true)
    expect(text).toBe('@评审员 这个方案帮我看下。')
  })
})
