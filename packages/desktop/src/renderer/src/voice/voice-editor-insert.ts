import type { EditorView } from '@codemirror/view'
import { mergeSegmentWithPrefix } from './voice-text-merger'

export type VoiceTextSetter = (next: string | ((current: string) => string)) => void

// Inserts a transcribed utterance at the CodeMirror caret while preserving atomic @ references
// and recording a clean history step so Ctrl+Z / Cmd+Z undoes the insertion cleanly.
export function insertVoiceTranscript(view: EditorView | null, setText: VoiceTextSetter, segment: string): boolean {
  const trimmed = segment.trim()
  if (!trimmed) return false
  if (view && !view.state.readOnly) {
    const { from, to } = view.state.selection.main
    const prefix = view.state.sliceDoc(0, from)
    const inserted = mergeSegmentWithPrefix(prefix, trimmed)
    if (!inserted) return false
    view.dispatch({
      changes: { from, to, insert: inserted },
      selection: { anchor: from + inserted.length },
      userEvent: 'input.voice'
    })
    return true
  }

  let wrote = false
  setText((current) => {
    const inserted = mergeSegmentWithPrefix(current, trimmed)
    if (!inserted) return current
    wrote = true
    return current + inserted
  })
  return wrote
}

export type VoiceTextareaLike = {
  disabled: boolean
  readOnly: boolean
  selectionStart: number | null
  selectionEnd: number | null
  setSelectionRange(start: number, end: number): void
}

// Inserts a transcribed utterance at the active selection of a plain <textarea> composer
// (group discussions, member steering, helper draft) and advances the caret cleanly.
export function insertVoiceTranscriptIntoTextarea(
  textarea: VoiceTextareaLike | null,
  setText: VoiceTextSetter,
  segment: string
): boolean {
  const trimmed = segment.trim()
  if (!trimmed) return false
  if (textarea && (textarea.disabled || textarea.readOnly)) return false

  const hasSelection = textarea !== null && typeof textarea.selectionStart === 'number' && typeof textarea.selectionEnd === 'number'
  const start = hasSelection ? textarea.selectionStart : null
  const end = hasSelection ? textarea.selectionEnd : null
  let wrote = false
  let nextCaret: number | null = null

  setText((current) => {
    const from = start !== null ? Math.min(start, current.length) : current.length
    const to = end !== null ? Math.min(Math.max(end, from), current.length) : current.length
    const prefix = current.slice(0, from)
    const suffix = current.slice(to)
    const inserted = mergeSegmentWithPrefix(prefix, trimmed)
    if (!inserted) return current
    wrote = true
    nextCaret = from + inserted.length
    return `${prefix}${inserted}${suffix}`
  })

  if (wrote && textarea && nextCaret !== null) {
    const caret = nextCaret
    queueMicrotask(() => {
      if (typeof document !== 'undefined' && Object.is(document.activeElement, textarea)) {
        textarea.setSelectionRange(caret, caret)
      }
    })
  }
  return wrote
}
