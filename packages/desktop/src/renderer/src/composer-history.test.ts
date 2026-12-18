import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EditorSelection, EditorState, type SelectionRange } from '@codemirror/state'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { composeMessage, handoffMessage, memoryUpdateMessage, type ChatItem, type ChatReference } from '@antumi/protocol'
import { useChatDeliveries, type ChatDelivery } from './chat-deliveries'
import type { MentionedText } from './chat-mentions'
import { useChat } from './chat-state'
import {
  canStepHistoryAtSelection,
  composerHistoryEntries,
  historyCaretPosition,
  historyDirection,
  stepComposerHistory,
  useComposerHistory,
  type ComposerHistorySession,
  type ComposerHistoryStep,
  type HistoryEditorView,
  type HistoryKeyEvent
} from './composer-history'

function requireStep(step: ComposerHistoryStep | null): ComposerHistoryStep {
  if (!step) throw new Error('expected history step')
  return step
}

function userItem(id: string, text: string, extra: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): Extract<ChatItem, { kind: 'user' }> {
  return { kind: 'user', id, stageId: 'stage-1', revision: 1, at: 1, text, images: [], ...extra }
}

function keyEvent(overrides: Partial<HistoryKeyEvent> = {}): HistoryKeyEvent {
  return {
    key: 'ArrowUp',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    nativeEvent: { isComposing: false, keyCode: 38 },
    ...overrides
  }
}

// Wraps a real CodeMirror EditorState with programmable visual-line boundaries so both hard breaks
// and soft lineWrapping can be tested without a browser layout engine.
function fakeView(doc: string, selection: EditorSelection | SelectionRange, wrappedSpans?: readonly [number, number][], options: { readOnly?: boolean; composing?: boolean } = {}): HistoryEditorView {
  const resolved = selection instanceof EditorSelection ? selection : EditorSelection.create([selection])
  const state = EditorState.create({
    doc,
    selection: resolved,
    extensions: [EditorState.allowMultipleSelections.of(true), EditorState.readOnly.of(options.readOnly ?? false)]
  })
  return {
    state,
    composing: options.composing ?? false,
    hasFocus: true,
    dispatch() {},
    moveToLineBoundary(range, forward) {
      if (wrappedSpans) {
        const span = wrappedSpans.find(([from, to], index) =>
          (range.head > from && range.head < to)
          || (range.head === from && (range.assoc >= 0 || index === 0))
          || (range.head === to && (range.assoc < 0 || index === wrappedSpans.length - 1))
        ) ?? wrappedSpans[0]
        if (span) return EditorSelection.cursor(forward ? span[1] : span[0], forward ? -1 : 1)
      }
      const line = state.doc.lineAt(range.head)
      return EditorSelection.cursor(forward ? line.to : line.from, forward ? -1 : 1)
    }
  }
}

describe('composerHistoryEntries', () => {
  it('collects sent user messages newest first and ignores non-user or agent-call deliveries', () => {
    const callId = '11111111-1111-4111-8111-111111111111'
    const items: ChatItem[] = [
      userItem('u:1', '第一条消息'),
      { kind: 'assistant', id: 'a:1', stageId: 'stage-1', revision: 1, at: 2, text: '回复', streaming: false },
      userItem(`u:agent-result:${callId}`, '委派返回结果'),
      userItem(`u:agent-question:${callId}#1`, '子智能体提问'),
      userItem('u:2', '提交并推送所有代码')
    ]
    expect(composerHistoryEntries(items)).toEqual([
      { text: '提交并推送所有代码', mentions: [] },
      { text: '第一条消息', mentions: [] }
    ])
  })

  it('strips handoff wrappers, system notes, quotes, and skips empty or image-only messages', () => {
    const quoted = composeMessage([{ source: null, text: '引用的代码', note: '说明' }], '请解释这段代码')
    const noted = memoryUpdateMessage({ added: [{ id: '1', line: '记住规范' }], removed: [] }, '跑一下测试')
    const items: ChatItem[] = [
      userItem('u:empty-handoff', handoffMessage('/tmp/handoff.md')),
      userItem('u:handoff-note', handoffMessage('/tmp/handoff.md', '继续处理这个 PR')),
      userItem('u:image-only', '', { images: [{ id: `${'a'.repeat(64)}.png`, width: 10, height: 10 }] }),
      userItem('u:quote-only', composeMessage([{ source: null, text: '只引用不说话', note: '' }], '')),
      userItem('u:quoted', quoted),
      userItem('u:noted', noted)
    ]
    expect(composerHistoryEntries(items)).toEqual([
      { text: '跑一下测试', mentions: [] },
      { text: '请解释这段代码', mentions: [] },
      { text: '继续处理这个 PR', mentions: [] }
    ])
  })

  it('restores mention chips from references and keeps distinct mentions separate', () => {
    const fileA: ChatReference = {
      start: 4, end: 22,
      target: { kind: 'file', path: '/repo/src/alpha.ts', relative: 'src/alpha.ts' }
    }
    const fileB: ChatReference = {
      start: 4, end: 22,
      target: { kind: 'file', path: '/repo/pkg/alpha.ts', relative: 'pkg/alpha.ts' }
    }
    const items: ChatItem[] = [
      userItem('u:1', '帮我看 @src/alpha.ts', { references: [{ ...fileA, end: 17 }] }),
      userItem('u:2', '帮我看 @pkg/alpha.ts', { references: [{ ...fileB, end: 17 }] })
    ]
    expect(composerHistoryEntries(items)).toEqual([
      { text: '帮我看 alpha.ts', mentions: [{ start: 4, end: 12, target: fileB.target }] },
      { text: '帮我看 alpha.ts', mentions: [{ start: 4, end: 12, target: fileA.target }] }
    ])
  })

  it('collapses consecutive duplicates while preserving non-adjacent repeats', () => {
    const items: ChatItem[] = [
      userItem('u:1', '提交并推送所有代码'),
      userItem('u:2', '提交并推送所有代码'),
      userItem('u:3', '   '),
      userItem('u:4', '提交并推送所有代码'),
      userItem('u:5', '修一下 lint'),
      userItem('u:6', '提交并推送所有代码')
    ]
    expect(composerHistoryEntries(items).map((entry) => entry.text)).toEqual([
      '提交并推送所有代码',
      '修一下 lint',
      '提交并推送所有代码'
    ])
  })

  it('recalls immediate sends without letting pending or failed deliveries displace them', () => {
    const refConfirmed = '11111111-1111-4111-8111-111111111111'
    const refSending = '22222222-2222-4222-8222-222222222222'
    const items: ChatItem[] = [
      userItem(`u:${refConfirmed}`, '已确认消息', { at: 10 })
    ]
    const deliveries: ChatDelivery[] = [
      { ref: refConfirmed, text: '已确认消息', images: [], stageId: 'stage-1', at: 10, phase: 'sent', error: null },
      { ref: refSending, text: '刚发出的消息', images: [], stageId: 'stage-1', at: 20, phase: 'sending', error: null },
      { ref: '33333333-3333-4333-8333-333333333333', text: '排队中的消息', images: [], stageId: 'stage-1', at: 15, phase: 'sent', error: null, queued: true },
      { ref: '44444444-4444-4444-8444-444444444444', text: '发送失败的消息', images: [], stageId: 'stage-1', at: 25, phase: 'failed', error: 'failed' }
    ]
    expect(composerHistoryEntries(items, deliveries).map((entry) => entry.text)).toEqual([
      '刚发出的消息',
      '已确认消息'
    ])
  })
})

describe('historyDirection', () => {
  it('accepts plain ArrowUp and ArrowDown only', () => {
    expect(historyDirection(keyEvent({ key: 'ArrowUp' }))).toBe('up')
    expect(historyDirection(keyEvent({ key: 'ArrowDown' }))).toBe('down')
    expect(historyDirection(keyEvent({ key: 'ArrowLeft' }))).toBeNull()
    expect(historyDirection(keyEvent({ key: 'Enter' }))).toBeNull()
  })

  it('ignores IME composition and modifier key combinations', () => {
    expect(historyDirection(keyEvent({ nativeEvent: { isComposing: true, keyCode: 38 } }))).toBeNull()
    expect(historyDirection(keyEvent({ nativeEvent: { isComposing: false, keyCode: 229 } }))).toBeNull()
    expect(historyDirection(keyEvent(), true)).toBeNull()
    expect(historyDirection(keyEvent({ altKey: true }))).toBeNull()
    expect(historyDirection(keyEvent({ ctrlKey: true }))).toBeNull()
    expect(historyDirection(keyEvent({ metaKey: true }))).toBeNull()
    expect(historyDirection(keyEvent({ shiftKey: true }))).toBeNull()
  })
})

describe('canStepHistoryAtSelection and historyCaretPosition', () => {
  it('handles empty, single-line, multiline, selection, and multi-cursor cases', () => {
    expect(canStepHistoryAtSelection(fakeView('', EditorSelection.cursor(0)), 'up')).toBe(true)
    expect(canStepHistoryAtSelection(fakeView('', EditorSelection.cursor(0)), 'down')).toBe(true)

    // Non-empty selection or multiple cursors never trigger history navigation.
    expect(canStepHistoryAtSelection(fakeView('hello', EditorSelection.range(0, 3)), 'up')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView('hello', EditorSelection.range(2, 5)), 'down')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView('hello', EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(5)])), 'up')).toBe(false)

    // Single unwrapped line allows stepping from any collapsed caret.
    expect(canStepHistoryAtSelection(fakeView('提交并推送', EditorSelection.cursor(0)), 'up')).toBe(true)
    expect(canStepHistoryAtSelection(fakeView('提交并推送', EditorSelection.cursor(5)), 'up')).toBe(true)
    expect(canStepHistoryAtSelection(fakeView('提交并推送', EditorSelection.cursor(2)), 'down')).toBe(true)

    // Hard-break multiline: only line 1 allows ↑ and only last line allows ↓.
    const multi = '第一行\n第二行\n第三行'
    expect(canStepHistoryAtSelection(fakeView(multi, EditorSelection.cursor(2)), 'up')).toBe(true)
    expect(canStepHistoryAtSelection(fakeView(multi, EditorSelection.cursor(2)), 'down')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView(multi, EditorSelection.cursor(5)), 'up')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView(multi, EditorSelection.cursor(5)), 'down')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView(multi, EditorSelection.cursor(10)), 'up')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView(multi, EditorSelection.cursor(10)), 'down')).toBe(true)
  })

  it('respects soft-wrapped visual lines inside a single logical line', () => {
    const wrapped = 'aaaaaaaaaa bbbbbbbbbb cccccccccc'
    const spans: readonly [number, number][] = [[0, 11], [11, 22], [22, 32]]
    // Visual line 1: ↑ allowed, ↓ moves to visual line 2.
    expect(canStepHistoryAtSelection(fakeView(wrapped, EditorSelection.cursor(5), spans), 'up')).toBe(true)
    expect(canStepHistoryAtSelection(fakeView(wrapped, EditorSelection.cursor(5), spans), 'down')).toBe(false)
    // Visual line 2: neither direction hijacks vertical movement.
    expect(canStepHistoryAtSelection(fakeView(wrapped, EditorSelection.cursor(15), spans), 'up')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView(wrapped, EditorSelection.cursor(15), spans), 'down')).toBe(false)
    // Visual line 3 (even at doc end): ↑ moves to visual line 2, ↓ allowed.
    expect(canStepHistoryAtSelection(fakeView(wrapped, EditorSelection.cursor(32), spans), 'up')).toBe(false)
    expect(canStepHistoryAtSelection(fakeView(wrapped, EditorSelection.cursor(32), spans), 'down')).toBe(true)
  })

  it('places caret at end for single-line entries, 0 for multiline/wrapped ↑, end for ↓, and restores draft caret', () => {
    expect(historyCaretPosition(fakeView('提交并推送', EditorSelection.cursor(0)), { kind: 'entry', direction: 'up' })).toBe(5)
    expect(historyCaretPosition(fakeView('提交并推送', EditorSelection.cursor(0)), { kind: 'entry', direction: 'down' })).toBe(5)

    const multi = '第一行\n第二行'
    expect(historyCaretPosition(fakeView(multi, EditorSelection.cursor(0)), { kind: 'entry', direction: 'up' })).toBe(0)
    expect(historyCaretPosition(fakeView(multi, EditorSelection.cursor(0)), { kind: 'entry', direction: 'down' })).toBe(multi.length)

    const wrapped = 'aaaaaaaaaa bbbbbbbbbb'
    const spans: readonly [number, number][] = [[0, 11], [11, 21]]
    expect(historyCaretPosition(fakeView(wrapped, EditorSelection.cursor(0), spans), { kind: 'entry', direction: 'up' })).toBe(0)
    expect(historyCaretPosition(fakeView(wrapped, EditorSelection.cursor(0), spans), { kind: 'entry', direction: 'down' })).toBe(wrapped.length)

    expect(historyCaretPosition(fakeView('未发送草稿', EditorSelection.cursor(0)), { kind: 'draft', pos: 2 })).toBe(2)
    expect(historyCaretPosition(fakeView('短', EditorSelection.cursor(0)), { kind: 'draft', pos: 99 })).toBe(1)
  })
})

describe('stepComposerHistory', () => {
  const entries: MentionedText[] = [
    { text: '最新一条', mentions: [] },
    { text: '第一行\n第二行', mentions: [] },
    { text: '最早一条', mentions: [] }
  ]

  it('does nothing on empty history or ↓ outside browsing', () => {
    const empty: MentionedText = { text: '', mentions: [] }
    expect(stepComposerHistory(null, 'up', empty, 0, () => [])).toBeNull()
    expect(stepComposerHistory(null, 'down', { text: '草稿', mentions: [] }, 2, () => entries)).toBeNull()
  })

  it('steps through history and losslessly restores the original draft and caret on ↓', () => {
    const load = vi.fn(() => entries)
    const draft: MentionedText = {
      text: '正在写的草稿 alpha.ts',
      mentions: [{ start: 7, end: 15, target: { kind: 'file', path: '/repo/alpha.ts', relative: 'alpha.ts' } }]
    }
    let session: ComposerHistorySession | null = null
    let current = draft

    const step1 = requireStep(stepComposerHistory(session, 'up', current, 6, load))
    expect(step1.changed).toBe(true)
    expect(step1.value).toEqual(entries[0])
    expect(step1.caret).toEqual({ kind: 'entry', direction: 'up' })
    expect(load).toHaveBeenCalledTimes(1)
    session = step1.session
    current = step1.value

    const step2 = requireStep(stepComposerHistory(session, 'up', current, current.text.length, load))
    expect(step2.changed).toBe(true)
    expect(step2.value).toEqual(entries[1])
    session = step2.session
    current = step2.value

    const step3 = requireStep(stepComposerHistory(session, 'up', current, 0, load))
    expect(step3.changed).toBe(true)
    expect(step3.value).toEqual(entries[2])
    session = step3.session
    current = step3.value

    // Already at oldest: stays put without mutating the draft snapshot.
    const clamped = requireStep(stepComposerHistory(session, 'up', current, current.text.length, load))
    expect(clamped.changed).toBe(false)
    expect(clamped.session).toBe(session)

    const back1 = requireStep(stepComposerHistory(session, 'down', current, current.text.length, load))
    expect(back1.changed).toBe(true)
    expect(back1.value).toEqual(entries[1])
    expect(back1.caret).toEqual({ kind: 'entry', direction: 'down' })
    session = back1.session
    current = back1.value

    const back2 = requireStep(stepComposerHistory(session, 'down', current, current.text.length, load))
    expect(back2.changed).toBe(true)
    expect(back2.value).toEqual(entries[0])
    session = back2.session
    current = back2.value

    const restored = requireStep(stepComposerHistory(session, 'down', current, current.text.length, load))
    expect(restored.changed).toBe(true)
    expect(restored.session).toBeNull()
    expect(restored.value).toEqual(draft)
    expect(restored.caret).toEqual({ kind: 'draft', pos: 6 })
    // Snapshot was read only once when entering browsing mode.
    expect(load).toHaveBeenCalledTimes(1)
  })
})

describe('useComposerHistory', () => {
  const CONVERSATION = '11111111-1111-4111-8111-111111111111'

  beforeEach(() => {
    useChat.setState({}, true)
    useChatDeliveries.setState({}, true)
  })

  function mountHook({
    value = { text: '', mentions: [] },
    caret = value.text.length,
    disabled = false,
    readOnly = false,
    composing = false
  }: {
    value?: MentionedText
    caret?: number
    disabled?: boolean
    readOnly?: boolean
    composing?: boolean
  } = {}) {
    let handle: ReturnType<typeof useComposerHistory> | undefined
    const view = fakeView(value.text, EditorSelection.cursor(caret), undefined, { readOnly, composing })
    function Harness() {
      handle = useComposerHistory({
        conversationId: CONVERSATION,
        input: { current: view },
        draft: value,
        disabled
      })
      return null
    }
    renderToStaticMarkup(createElement(Harness))
    if (!handle) throw new Error('hook not rendered')
    return handle
  }

  function press(handle: ReturnType<typeof useComposerHistory>, overrides: Partial<HistoryKeyEvent> = {}) {
    const preventDefault = vi.fn()
    const handled = handle.onKeyDown({ ...keyEvent(overrides), preventDefault })
    return { handled, prevented: preventDefault.mock.calls.length > 0 }
  }

  it('recalls sent history on ↑ and prevents default, while ignoring disabled, read-only, composing, and repeat overshoot', () => {
    useChat.setState({
      [CONVERSATION]: {
        items: [userItem('u:1', '第一条'), userItem('u:2', '提交并推送所有代码')],
        before: null
      }
    })

    const active = mountHook()
    expect(press(active, { key: 'ArrowUp' })).toEqual({ handled: true, prevented: true })
    expect(press(active, { key: 'ArrowUp' })).toEqual({ handled: true, prevented: true })
    expect(press(active, { key: 'ArrowDown' })).toEqual({ handled: true, prevented: true })
    expect(press(active, { key: 'ArrowDown' })).toEqual({ handled: true, prevented: true })

    // Disabled (editing / voice / hidden), read-only, and active CodeMirror IME never hijack keys.
    expect(press(mountHook({ disabled: true }), { key: 'ArrowUp' })).toEqual({ handled: false, prevented: false })
    expect(press(mountHook({ readOnly: true }), { key: 'ArrowUp' })).toEqual({ handled: false, prevented: false })
    expect(press(mountHook({ composing: true }), { key: 'ArrowUp' })).toEqual({ handled: false, prevented: false })

    // Held ↑ while moving up through a non-empty draft does not overshoot into history.
    const repeatOnDraft = mountHook({ value: { text: '未发送草稿', mentions: [] }, caret: 0 })
    expect(press(repeatOnDraft, { key: 'ArrowUp', repeat: true })).toEqual({ handled: false, prevented: false })
  })

  it('does not hijack ↑ inside multiline text when not on the first line', () => {
    useChat.setState({
      [CONVERSATION]: { items: [userItem('u:1', '历史消息')], before: null }
    })
    const multi = mountHook({ value: { text: '第一行\n第二行', mentions: [] }, caret: 5 })
    expect(press(multi, { key: 'ArrowUp' })).toEqual({ handled: false, prevented: false })
  })
})
