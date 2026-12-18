import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type ChatItem, type ChatQueued, type Conversation, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { ChatComposer, queuedText, steerShortcutMode } from './ChatComposer'
import { ChatPlanCard } from './ChatPlan'
import { ChatSurfaceContext, conversationSurface } from './chat-surface'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})
vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const conversation: Conversation = {
  id: '11111111-1111-4111-8111-111111111111', title: 'Review', titleLocked: false, agent: 'codex',
  workspacePath: '/repo', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0
}
const state: Extract<ChatItem, { kind: 'state' }> = {
  id: 'state', stageId: 'first', at: 0, revision: 1, kind: 'state',
  permissionMode: null, permissionModes: [], model: null, models: [], effort: null,
  context: null, todos: [], activity: null, turnUsage: null, queued: null, queue: [], steerable: false,
  commands: [{ name: 'cached-review', description: 'Review the current work', argumentHint: null, kind: 'skill' }]
}

beforeEach(() => {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['chat-command-discovery'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ ...useCore.getInitialState(), rpc }, true)
  saveComposerDraft(conversation.id, { ...EMPTY_DRAFT, text: '/' })
})

function render(value: Conversation, inspector: 'task' | 'conversation' = 'conversation') {
  return renderToStaticMarkup(createElement(ChatSurfaceContext.Provider, { value: { ...conversationSurface(value), inspector } },
    createElement(ChatComposer, { conversation: value, state, onSendNow() {} })))
}

describe('commands on stopped and running chat surfaces', () => {
  it('hides scheduling for a forced read-only workspace while keeping instruction-only members', () => {
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({ rpc: { ...rpc, features: ['schedules'] } })
    expect(render(conversation)).toContain('chat-schedule-button')
    expect(render({ ...conversation, workspaceReadOnly: true })).not.toContain('chat-schedule-button')
    expect(render({ ...conversation, workspaceReadOnly: true, readOnlyByInstruction: true })).toContain('chat-schedule-button')
  })

  it('hides scheduled plan approval for a forced read-only workspace', () => {
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({ rpc: { ...rpc, features: ['schedules'] } })
    const item: Extract<ChatItem, { kind: 'approval' }> = {
      id: 'plan', stageId: 'first', requestId: 'plan', kind: 'approval', revision: 1, at: 0,
      tool: 'ExitPlanMode', toolItemId: null, title: 'Plan', detail: '# Plan', decisions: ['allow', 'deny'], resolution: null
    }
    const plan = (value: Conversation) => {
      useCore.setState({ conversations: { [value.id]: value } })
      return renderToStaticMarkup(createElement(ChatSurfaceContext.Provider, { value: conversationSurface(value) },
        createElement(ChatPlanCard, { conversationId: value.id, item, modes: [] })))
    }
    expect(plan(conversation)).toContain('chat-plan-schedule')
    expect(plan({ ...conversation, workspaceReadOnly: true })).not.toContain('chat-plan-schedule')
    expect(plan({ ...conversation, workspaceReadOnly: true, readOnlyByInstruction: true })).toContain('chat-plan-schedule')
  })
  it('keeps a stopped task’s cached commands without starting discovery', () => {
    const html = render({ ...conversation, taskId: 'task' }, 'task')
    expect(html).toContain('/cached-review')
    expect(html).not.toContain('正在加载命令和技能')
  })

  it('keeps task ownership when a task is shown on a conversation surface', () => {
    expect(render({ ...conversation, taskId: 'task' })).toContain('/cached-review')
  })

  it('reads fresh commands for a stopped ordinary conversation, offering the last run’s meanwhile', () => {
    const html = render(conversation)
    expect(html).toContain('正在加载命令和技能')
    expect(html).toContain('/cached-review')
  })

  it('keeps the running agent’s commands as its source', () => {
    const html = render({ ...conversation, sessionId: 'running', chat: { turn: 'idle' } })
    expect(html).toContain('/cached-review')
    expect(html).not.toContain('正在加载命令和技能')
  })

  it('keeps cached commands when an older core cannot discover them', () => {
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({ rpc: { ...rpc, features: [] } })
    const html = render(conversation)
    expect(html).toContain('/cached-review')
    expect(html).not.toContain('正在加载命令和技能')
  })

  it('offers only skills for a mid-text slash and keeps ordinary commands for a leading slash', () => {
    const running = { ...conversation, sessionId: 'running', chat: { turn: 'idle' as const } }
    const mixed: Extract<ChatItem, { kind: 'state' }> = {
      ...state,
      commands: [
        { name: 'compact', description: 'Compact context', argumentHint: null },
        { name: 'cached-review', description: 'Review the current work', argumentHint: null, kind: 'skill', inline: true },
        { name: 'prefix-only', description: '', argumentHint: null, kind: 'skill' }
      ]
    }
    const renderMixed = () => renderToStaticMarkup(createElement(ChatSurfaceContext.Provider, { value: { ...conversationSurface(running), inspector: 'conversation' } },
      createElement(ChatComposer, { conversation: running, state: mixed, onSendNow() {} })))

    saveComposerDraft(conversation.id, { ...EMPTY_DRAFT, text: '/' })
    const leadingHtml = renderMixed()
    expect(leadingHtml).toContain('/prefix-only')
    expect(leadingHtml).toContain('/compact')
    expect(leadingHtml).toContain('/cached-review')

    saveComposerDraft(conversation.id, { ...EMPTY_DRAFT, text: '先用 /' })
    const middleHtml = renderMixed()
    expect(middleHtml).not.toContain('prefix-only')
    expect(middleHtml).not.toContain('Compact context')
    expect(middleHtml).toContain('$cached-review')
  })
})

describe('Mod+Enter shortcut mode', () => {
  it('sends directly when idle or editing a previous message, and steers or interrupts while working', () => {
    expect(steerShortcutMode({ working: false, editing: false, canInterruptSend: false })).toBe('send')
    expect(steerShortcutMode({ working: true, editing: true, canInterruptSend: false })).toBe('send')
    expect(steerShortcutMode({ working: true, editing: false, canInterruptSend: false })).toBe('steer')
    expect(steerShortcutMode({ working: true, editing: false, canInterruptSend: true })).toBe('interrupt-send')
  })
})

describe('queued messages', () => {
  it('shows an uploaded file by the name the phone sent, not its stored path', () => {
    const path = '/home/.antumi/attachments/pasted/c/uploads/abc123-report.pdf'
    const prefix = '看一下\n\n'
    const entry: ChatQueued = {
      ref: 'queued', text: `${prefix}${path}`, held: false, images: [],
      references: [{ start: prefix.length, end: prefix.length + path.length, target: { kind: 'file', path, relative: null, uploaded: { name: 'report.pdf', size: 12 } } }]
    }
    expect(queuedText(entry)).toBe('看一下\n\nreport.pdf')
    expect(queuedText(entry)).not.toContain('abc123')
  })
})
