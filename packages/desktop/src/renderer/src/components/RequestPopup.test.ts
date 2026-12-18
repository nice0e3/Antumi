import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Squad, SquadRun, Task, type Conversation } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { RequestPopup, followRequestPopup } from './RequestPopup'

const bridge = vi.hoisted(() => ({
  wanted: (_wanted: boolean) => {}
}))

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return {
    ...zustand,
    create: <T>() => (initializer: StateCreator<T>) => {
      const store = zustand.create(initializer)
      return Object.assign((selector?: (state: T) => unknown) => (selector ? selector(store.getState()) : store.getState()), store)
    }
  }
})

vi.mock('../desktop-bridge', () => ({
  layoutRequestPopup: vi.fn(),
  onRequestPopupAttention: () => () => {},
  onRequestPopupGeometry: () => () => {},
  onRequestPopupWanted: (listener: (wanted: boolean) => void) => {
    bridge.wanted = listener
    return () => {}
  },
  openFromRequestPopup: vi.fn(),
  setRequestPopupComposing: vi.fn(),
  setRequestPopupInteractive: vi.fn()
}))

vi.mock('../chat-watch', () => ({
  useWatchedChat: () => []
}))

const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`

beforeEach(() => {
  setLocale('zh-CN')
  useCore.setState(useCore.getInitialState(), true)
  followRequestPopup()
  bridge.wanted(true)
})

describe('RequestPopup squad member queue', () => {
  it('renders squad member requests with task + member title and pager count alongside leader requests', () => {
    const squad = Squad.parse({
      id: uuid(1),
      name: '核心团队',
      leaderId: uuid(2),
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0,
      members: [
        { id: uuid(2), name: '队长', agent: 'claude', capability: 'readOnly' },
        { id: uuid(3), name: '后端开发', agent: 'codex', capability: 'develop' }
      ]
    })
    const leaderId = uuid(10)
    const memberId = uuid(11)
    const runId = uuid(20)
    const squadTask = Task.parse({
      id: 'task-1', title: '修复支付回调', details: '', status: 'running', repos: [], dependsOn: [],
      agent: 'claude', squadId: squad.id, conversationId: leaderId, createdAt: 0, updatedAt: 20
    })
    const squadRun = SquadRun.parse({
      id: runId, taskId: squadTask.id, squad, leaderConversationId: leaderId, state: 'running',
      permissionMode: 'ask', allowBypass: false, summary: null, createdAt: 0, updatedAt: 0,
      works: [{ id: uuid(30), memberId: uuid(3), conversationId: memberId, instruction: '修改回调校验', capability: 'develop', state: 'awaiting', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 }]
    })
    const member: Conversation = {
      id: memberId, title: '你是团队成员「后端开发」', titleLocked: false, agent: 'codex',
      workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: 's-member',
      createdAt: 0, updatedAt: 10, squadRunId: runId,
      chat: { turn: 'awaiting', request: { requestId: 'req-m', kind: 'approval', tool: 'Bash', title: 'pnpm test', decisions: ['allow', 'deny'], open: 1 } }
    }
    const leader: Conversation = {
      id: leaderId, title: '修复支付回调', titleLocked: false, agent: 'claude',
      workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: 's-leader',
      createdAt: 0, updatedAt: 20, taskId: squadTask.id,
      chat: { turn: 'awaiting', request: { requestId: 'req-l', kind: 'question', tool: null, title: '确认发布范围', decisions: [], open: 1 } }
    }

    useCore.setState({
      tasks: { [squadTask.id]: squadTask },
      squadRuns: { [runId]: squadRun },
      conversations: { [memberId]: member, [leaderId]: leader }
    })

    const html = renderToStaticMarkup(createElement(RequestPopup))
    expect(html).toContain('修复支付回调 · 后端开发')
    expect(html).toContain('1 / 2')
    expect(html).toContain('class="request-popup-open"')
  })
})
