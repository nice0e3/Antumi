import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { EditorSelection } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { chatReferencesIn, parseQuotes, type ChatItem, type ChatReference } from '@antumi/protocol'
import { isAgentCallDelivery } from './agent-calls'
import { NO_DELIVERIES, useChatDeliveries, withChatDeliveries, type ChatDelivery } from './chat-deliveries'
import { readMentionedText, type Mention, type MentionedText } from './chat-mentions'
import { chatPageCursor, olderChatParams, saidText, useChat } from './chat-state'
import { perform } from './core-store'

export type HistoryDirection = 'up' | 'down'

export type ComposerHistorySession = {
  // Newest first: index 0 is the most recently sent message.
  entries: readonly MentionedText[]
  index: number
  draft: MentionedText
  draftCaret: number
}

export type ComposerHistoryCaret =
  | { kind: 'draft'; pos: number }
  | { kind: 'entry'; direction: HistoryDirection }

export type ComposerHistoryStep = {
  session: ComposerHistorySession | null
  value: MentionedText
  caret: ComposerHistoryCaret
  changed: boolean
}

export type HistoryKeyEvent = {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  repeat: boolean
  nativeEvent: { isComposing?: boolean; keyCode?: number }
}

export type HistoryEditorView = Pick<EditorView, 'state' | 'composing' | 'moveToLineBoundary' | 'dispatch' | 'hasFocus'>

const NO_ITEMS: readonly ChatItem[] = []

function sameTarget(left: Mention['target'], right: Mention['target']): boolean {
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case 'file':
      return right.kind === 'file'
        && left.path === right.path
        && left.relative === right.relative
        && left.pasted?.lines === right.pasted?.lines
    case 'directory':
    case 'project':
      return (right.kind === left.kind) && left.path === right.path && left.relative === right.relative
    case 'conversation':
      return right.kind === 'conversation' && left.id === right.id && left.title === right.title
    case 'agent':
    case 'squad':
      return (right.kind === left.kind) && left.id === right.id && left.name === right.name
  }
}

function sameMentionedText(left: MentionedText, right: MentionedText): boolean {
  if (left.text !== right.text || left.mentions.length !== right.mentions.length) return false
  return left.mentions.every((mention, index) => {
    const other = right.mentions[index]
    return other !== undefined
      && mention.start === other.start
      && mention.end === other.end
      && sameTarget(mention.target, other.target)
  })
}

function recallEntry(text: string, references?: readonly ChatReference[]): MentionedText | null {
  const { body } = parseQuotes(saidText(text))
  if (body.trim() === '') return null
  return readMentionedText(body, chatReferencesIn(text, body, references))
}

// The conversation's sent user texts (newest first), stripping Antumi's wrapper notes and quotes,
// restoring mention chips, skipping empty/image-only sends, and collapsing consecutive duplicates.
export function composerHistoryEntries(
  items: readonly ChatItem[],
  deliveries: readonly ChatDelivery[] = NO_DELIVERIES
): MentionedText[] {
  const merged = withChatDeliveries(items, deliveries.filter((entry) => !entry.queued && entry.phase !== 'failed'))
  const chronological: MentionedText[] = []
  for (const item of merged) {
    if (item.kind !== 'user' || isAgentCallDelivery(item)) continue
    const recalled = recallEntry(item.text, item.references)
    if (!recalled) continue
    const previous = chronological.at(-1)
    if (previous && sameMentionedText(previous, recalled)) continue
    chronological.push(recalled)
  }
  return chronological.reverse()
}

export function historyDirection(event: HistoryKeyEvent, composing = false): HistoryDirection | null {
  if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return null
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null
  if (event.key === 'ArrowUp') return 'up'
  if (event.key === 'ArrowDown') return 'down'
  return null
}

// Only step history when the caret is collapsed and sits on the first (↑) or last (↓) visual line,
// including soft-wrapped lines, so normal vertical cursor movement inside multiline text is untouched.
export function canStepHistoryAtSelection(
  view: Pick<EditorView, 'state' | 'moveToLineBoundary'>,
  direction: HistoryDirection
): boolean {
  const { selection, doc } = view.state
  if (selection.ranges.length !== 1) return false
  const range = selection.main
  if (!range.empty) return false
  if (doc.length === 0) return true
  if (direction === 'up') {
    if (range.head === 0) return true
    if (doc.lineAt(range.head).number > 1) return false
    return view.moveToLineBoundary(range, false, true).head === 0
  }
  if (range.head === doc.length) return true
  if (doc.lineAt(range.head).number < doc.lines) return false
  return view.moveToLineBoundary(range, true, true).head === doc.length
}

// Single-line entries keep the caret at the end for immediate editing or sending while remaining on
// the first visual line for further ↑ presses. Multiline or soft-wrapped entries start at 0 on ↑
// and at the end on ↓ so repeated stepping passes cleanly through them.
export function historyCaretPosition(
  view: Pick<EditorView, 'state' | 'moveToLineBoundary'>,
  target: ComposerHistoryCaret
): number {
  const length = view.state.doc.length
  if (target.kind === 'draft') return Math.max(0, Math.min(target.pos, length))
  if (target.direction === 'down' || length === 0) return length
  if (view.state.doc.lines > 1) return 0
  return view.moveToLineBoundary(EditorSelection.cursor(length), false, true).head === 0 ? length : 0
}

export function stepComposerHistory(
  session: ComposerHistorySession | null,
  direction: HistoryDirection,
  current: MentionedText,
  currentCaret: number,
  loadEntries: () => readonly MentionedText[]
): ComposerHistoryStep | null {
  if (direction === 'up') {
    if (session === null) {
      const entries = loadEntries()
      const first = entries[0]
      if (!first) return null
      return {
        session: { entries, index: 0, draft: current, draftCaret: currentCaret },
        value: { text: first.text, mentions: first.mentions },
        caret: { kind: 'entry', direction: 'up' },
        changed: true
      }
    }
    const nextIndex = session.index + 1
    const target = session.entries[nextIndex]
    if (!target) {
      return {
        session,
        value: current,
        caret: { kind: 'entry', direction: 'up' },
        changed: false
      }
    }
    return {
      session: { ...session, index: nextIndex },
      value: { text: target.text, mentions: target.mentions },
      caret: { kind: 'entry', direction: 'up' },
      changed: true
    }
  }

  if (session === null) return null
  if (session.index === 0) {
    return {
      session: null,
      value: { text: session.draft.text, mentions: session.draft.mentions },
      caret: { kind: 'draft', pos: session.draftCaret },
      changed: true
    }
  }
  const nextIndex = session.index - 1
  const target = session.entries[nextIndex]
  if (!target) return null
  return {
    session: { ...session, index: nextIndex },
    value: { text: target.text, mentions: target.mentions },
    caret: { kind: 'entry', direction: 'down' },
    changed: true
  }
}

// A recalled message is a preview. Only edits to it become the conversation's saved draft.
export function useComposerHistory({ conversationId, input, draft, disabled }: {
  conversationId: string
  input: RefObject<HistoryEditorView | null>
  draft: MentionedText
  disabled: boolean
}): {
  value: MentionedText
  browsing: boolean
  onKeyDown: (event: HistoryKeyEvent & { preventDefault(): void }) => boolean
  reset: () => void
} {
  const [applied, setApplied] = useState<ComposerHistoryStep | null>(null)
  const stepRef = useRef<ComposerHistoryStep | null>(null)
  const beforeRef = useRef<string | null | undefined>(undefined)
  const requestRef = useRef<AbortController | null>(null)
  const browsing = !disabled && applied?.session?.draft === draft

  const cancelRequest = useCallback(() => {
    requestRef.current?.abort()
    requestRef.current = null
  }, [])
  const reset = useCallback(() => {
    cancelRequest()
    stepRef.current = null
    beforeRef.current = undefined
    setApplied(null)
  }, [cancelRequest])

  useLayoutEffect(() => {
    reset()
    return cancelRequest
  }, [conversationId, draft, disabled, reset, cancelRequest])

  useLayoutEffect(() => {
    if (!applied || applied !== stepRef.current) return
    const view = input.current
    if (view) {
      const anchor = historyCaretPosition(view, applied.caret)
      view.dispatch({ selection: { anchor }, scrollIntoView: true })
    }
  }, [input, applied])

  const apply = (step: ComposerHistoryStep) => {
    if (!step.session) beforeRef.current = undefined
    stepRef.current = step
    setApplied(step)
  }

  // Keep fetched pages in the history session so browsing cannot move the transcript's scrollback.
  const loadOlder = async (view: HistoryEditorView, session: ComposerHistorySession | null) => {
    const request = new AbortController()
    requestRef.current = request
    const { doc, selection } = view.state
    const stillHere = () => !request.signal.aborted && view.hasFocus && !view.composing
      && view.state.doc === doc && view.state.selection.eq(selection, true)
    const entries = session?.entries ?? []
    const oldest = entries.at(-1)
    try {
      const requested = new Set<string>()
      while (beforeRef.current && stillHere() && !requested.has(beforeRef.current)) {
        const before = beforeRef.current
        requested.add(before)
        const page = await perform((rpc) => rpc.call('conversations.chatItems', { id: conversationId, ...olderChatParams(before) }))
        if (!page || !stillHere()) return
        beforeRef.current = chatPageCursor(page)
        const older = composerHistoryEntries(page.items)
        if (oldest && older[0] && sameMentionedText(oldest, older[0])) older.shift()
        if (older.length === 0) continue
        const extended = [...entries, ...older]
        const step = stepComposerHistory(
          session && { ...session, entries: extended }, 'up', draft, selection.main.head, () => extended
        )
        if (step) apply(step)
        return
      }
    } finally {
      if (requestRef.current === request) requestRef.current = null
    }
  }

  const onKeyDown = (event: HistoryKeyEvent & { preventDefault(): void }): boolean => {
    if (disabled) return false
    const view = input.current
    if (!view || view.state.readOnly) return false
    const direction = historyDirection(event, view.composing)
    if (direction !== 'up') cancelRequest()
    if (!direction) return false

    const previous = stepRef.current
    const session = previous?.session ?? null
    // A rapid ↓ then ↑ can land before React has put the draft and its caret back in the editor.
    const pending = previous !== applied
    const caret = pending && previous?.caret.kind === 'draft' ? previous.caret.pos : view.state.selection.main.head
    if (direction === 'up' && session === null && event.repeat && draft.text !== '') return false
    if (!pending && !canStepHistoryAtSelection(view, direction)) return false
    if (direction === 'up' && requestRef.current) {
      event.preventDefault()
      return true
    }

    const current = session && previous ? previous.value : draft
    const step = stepComposerHistory(session, direction, current, caret, () => {
      const page = useChat.getState()[conversationId]
      if (page && beforeRef.current === undefined) beforeRef.current = page.before
      return composerHistoryEntries(page?.items ?? NO_ITEMS, useChatDeliveries.getState()[conversationId])
    })
    if (step?.changed) {
      event.preventDefault()
      apply(step)
      return true
    }
    if (direction === 'up' && beforeRef.current && !event.repeat) {
      void loadOlder(view, session)
      event.preventDefault()
      return true
    }
    if (!step) return false
    event.preventDefault()
    return true
  }

  return { value: browsing ? applied.value : draft, browsing, onKeyDown, reset }
}
