import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChatSurfaceContext } from './components/chat-surface'
import { ChatPlanCard } from './components/ChatPlan'
import { popupSurface } from './components/RequestPopup'
import { t } from './i18n'
import { describe, expect, it, vi } from 'vitest'
import { Squad, SquadRun, type Conversation, type ConversationRequest, type Task } from '@antumi/protocol'
import { followPopupComposition, islandActivity, newlyWaiting, popupKey, popupLabel, popupQueue } from './request-popup'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

const request = (requestId: string, patch: Partial<ConversationRequest> = {}): ConversationRequest => ({
  requestId, kind: 'approval', tool: 'Bash', title: 'pnpm test', decisions: ['allow', 'deny'], open: 1, ...patch
})

const conversation = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id,
  title: `会话 ${id}`,
  titleLocked: false,
  agent: 'claude',
  workspacePath: '/w',
  projectPaths: [],
  managedWorkspace: true,
  sessionId: 's',
  createdAt: 0,
  updatedAt: 0,
  lastExit: null,
  chat: { turn: 'idle' },
  taskId: null,
  ...patch
})

const awaiting = (id: string, asked: ConversationRequest, patch: Partial<Conversation> = {}) =>
  conversation(id, { chat: { turn: 'awaiting', request: asked }, ...patch })

const task = (id: string, patch: Partial<Task> = {}): Task => ({
  id,
  title: `任务 ${id}`,
  details: '',
  status: 'running',
  repos: [],
  dependsOn: [],
  agent: 'claude',
  slug: null,
  derivedFrom: null,
  abandonReason: null,
  attempts: [],
  source: null,
  sourceSnapshot: null,
  images: [],
  awaitingInput: true,
  conversationId: null,
  plan: null,
  launch: {},
  createdAt: 0,
  updatedAt: 0,
  ...patch
})

const byId = <T extends { id: string }>(items: T[]): Record<string, T> => Object.fromEntries(items.map((each) => [each.id, each]))

describe('islandActivity', () => {
  it('lists the chats with an agent at work or a reply unseen, latest first, a task chat under the task, never one held up on the user', () => {
    const conversations = byId([
      conversation('a', { chat: { turn: 'running' }, updatedAt: 10 }),
      conversation('b', { chat: { turn: 'running' }, taskId: 't1', updatedAt: 20 }),
      awaiting('c', request('r1'), { updatedAt: 30 }),
      conversation('d', { chat: { turn: 'running' }, archivedAt: 1, updatedAt: 40 }),
      conversation('replied', { updatedAt: 15 }),
      conversation('idle')
    ])
    const activity = islandActivity({ conversations, tasks: byId([task('t1', { conversationId: 'b' })]) }, new Set(['replied', 'c']))
    expect(activity.map((entry) => [entry.conversationId, entry.title, entry.target, entry.state])).toEqual([
      ['b', '任务 t1', { kind: 'task', id: 't1' }, 'running'],
      ['replied', '会话 replied', { kind: 'conversation', id: 'replied' }, 'replied'],
      ['a', '会话 a', { kind: 'conversation', id: 'a' }, 'running']
    ])
  })

  it('drops an unseen reply of a task marked done or abandoned, but not an agent still at work there', () => {
    const conversations = byId([
      conversation('done', { taskId: 't1' }),
      conversation('abandoned'),
      conversation('working', { chat: { turn: 'running' }, taskId: 't3' }),
      conversation('open', { taskId: 't4' })
    ])
    const tasks = byId([
      task('t1', { status: 'done' }),
      task('t2', { status: 'abandoned', conversationId: 'abandoned' }),
      task('t3', { status: 'done' }),
      task('t4', { status: 'review' })
    ])
    const activity = islandActivity({ conversations, tasks }, new Set(['done', 'abandoned', 'working', 'open']))
    expect(activity.map((entry) => [entry.conversationId, entry.state])).toEqual([['working', 'running'], ['open', 'replied']])
  })
})

describe('popupQueue', () => {
  const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
  const squad = Squad.parse({
    id: uuid(1),
    name: '研发团队',
    leaderId: uuid(2),
    archivedAt: null,
    createdAt: 0,
    updatedAt: 0,
    members: [
      { id: uuid(2), name: '队长', agent: 'claude', capability: 'readOnly' },
      { id: uuid(3), name: '后端开发', agent: 'codex', capability: 'develop' },
      { id: uuid(4), name: '代码审查', agent: 'claude', capability: 'readOnly' }
    ]
  })

  it('offers team approval on the popup plan only when the task is ready', () => {
    const chat = awaiting('leader', request('plan', { tool: 'ExitPlanMode' }), { taskId: 't', planOnly: true })
    const pending = task('t', { conversationId: chat.id, status: 'pending', squadId: squad.id })
    const render = (dependsOn: string[], status: Task['status'], squads = byId([squad])) => {
      const tasks = byId([{ ...pending, dependsOn }, task('dep', { status })])
      const [entry] = popupQueue({ tasks, conversations: byId([chat]) }, new Set())
      if (!entry) throw new Error('missing plan request')
      const value = popupSurface(entry, chat, tasks, squads)
      return renderToStaticMarkup(createElement(ChatSurfaceContext.Provider, { value },
        createElement(ChatPlanCard, { conversationId: chat.id, modes: [], item: {
          id: 'p', stageId: 's', revision: 1, at: 0, kind: 'approval', requestId: 'plan', tool: 'ExitPlanMode',
          title: 'Plan', toolItemId: null, detail: 'Plan', decisions: ['allow', 'deny'], resolution: null
        } })))
    }
    const ready = render([], 'running')
    expect(ready).toContain(squad.name)
    expect(ready).toContain(t('ChatPlan.startSquadDevelopment'))
    expect(ready).toContain(t('ChatPlan.savePlanFirstAssignToSquadLater'))
    expect(ready).not.toContain(t('ChatPlan.dependenciesAreUnfinishedSaveThePlanNowThen'))
    expect(render(['dep'], 'done')).toContain(t('ChatPlan.startSquadDevelopment'))
    const unavailable = render([], 'running', {})
    expect(unavailable).toContain(t('ChatPlan.teamUnavailable'))
    expect(unavailable).toContain(t('ChatPlan.savePlan'))
    expect(unavailable).not.toContain(t('ChatPlan.dependenciesAreUnfinishedSaveThePlanNowThen'))
    expect(unavailable).not.toContain(t('ChatPlan.savePlanFirstExecuteAfterDependenciesFinish'))
    const blocked = render(['dep'], 'running')
    expect(blocked).toContain(t('ChatPlan.dependenciesAreUnfinishedSaveThePlanNowThen'))
    expect(render(['dep'], 'running', {})).toContain(t('ChatPlan.dependenciesAreUnfinishedSaveThePlanNowThen'))
    expect(blocked).not.toContain(squad.name)
    expect(blocked).toContain(t('ChatPlan.savePlan'))
  })

  it('keeps a delegated approval actionable from outside the parent conversation', () => {
    const asked = request('delegated')
    const parent = conversation('parent', { chat: { turn: 'running' }, delegation: { open: 1, awaiting: 1, writing: false } })
    const child = awaiting('child', asked, { parentConversationId: parent.id })
    const conversations = byId([parent, child])
    expect(newlyWaiting(byId([parent, conversation('child', { parentConversationId: parent.id })]), conversations)).toBe(true)
    expect(popupQueue({ conversations, tasks: {} }, new Set())).toEqual([
      { conversationId: child.id, title: child.title, target: { kind: 'conversation', id: child.id }, request: asked }
    ])
  })

  it('offers the chats held up on the user, longest waiting first, a task chat under the task', () => {
    const conversations = byId([
      awaiting('b', request('r2'), { updatedAt: 20 }),
      awaiting('c', request('r3'), { taskId: 't1', updatedAt: 5 }),
      awaiting('a', request('r1'), { updatedAt: 10 }),
      conversation('idle')
    ])
    const queue = popupQueue({ conversations, tasks: byId([task('t1', { conversationId: 'c', updatedAt: 5 })]) }, new Set())
    expect(queue.map((entry) => [entry.conversationId, entry.title, entry.target.kind])).toEqual([
      ['c', '任务 t1', 'task'],
      ['a', '会话 a', 'conversation'],
      ['b', '会话 b', 'conversation']
    ])
  })

  it('leaves out a question asked in passing, a stopped agent, and what the user closed', () => {
    const asked = request('r1')
    const conversations = byId([
      conversation('passing', { chat: { turn: 'idle', request: request('q', { kind: 'question', tool: null, async: true }) } }),
      awaiting('stopped', request('r2'), { sessionId: null }),
      awaiting('closed', asked),
      awaiting('open', request('r3'))
    ])
    const queue = popupQueue({ conversations, tasks: {} }, new Set([popupKey('closed', asked)]))
    expect(queue.map((entry) => entry.conversationId)).toEqual(['open'])
  })

  it('brings a closed chat back once it asks for more', () => {
    const closed = new Set([popupKey('a', request('r1'))])
    const conversations = byId([awaiting('a', request('r1', { open: 2 }))])
    expect(popupQueue({ conversations, tasks: {} }, closed)).toHaveLength(1)
  })

  it('queues squad leader and multiple members separately with member titles and direct member targets', () => {
    const leaderId = uuid(10)
    const devId = uuid(11)
    const reviewId = uuid(12)
    const asyncId = uuid(13)
    const runId = uuid(20)
    const squadTask = task('squad-task', { title: '重构认证模块', squadId: squad.id, conversationId: leaderId, updatedAt: 5 })
    const squadRun = SquadRun.parse({
      id: runId,
      taskId: squadTask.id,
      squad,
      leaderConversationId: leaderId,
      state: 'running',
      permissionMode: 'ask',
      allowBypass: false,
      summary: null,
      createdAt: 0,
      updatedAt: 0,
      works: [
        { id: uuid(30), memberId: uuid(3), conversationId: devId, instruction: '实现登录接口', capability: 'develop', state: 'awaiting', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 },
        { id: uuid(31), memberId: uuid(4), conversationId: reviewId, instruction: '审查权限边界', capability: 'readOnly', state: 'awaiting', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 },
        { id: uuid(32), memberId: uuid(4), conversationId: asyncId, instruction: '补充提问', capability: 'readOnly', state: 'awaiting', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 }
      ]
    })
    const leaderReq = request('r-leader', { title: '审查任务计划' })
    const devReq = request('r-dev', { title: 'pnpm test' })
    const reviewReq = request('r-review', { kind: 'question', tool: null, title: '是否保留旧接口？' })
    const asyncReq = request('r-async', { kind: 'question', tool: null, title: '异步补充问题', async: true })
    const leader = awaiting(leaderId, leaderReq, { taskId: squadTask.id, updatedAt: 5 })
    const dev = awaiting(devId, devReq, { squadRunId: runId, title: '你是团队成员「后端开发」。职责：开发', updatedAt: 10, agent: 'codex' })
    const reviewer = awaiting(reviewId, reviewReq, { squadRunId: runId, title: '你是团队成员「代码审查」。职责：审查', updatedAt: 15 })
    const asyncMember = conversation(asyncId, { squadRunId: runId, chat: { turn: 'idle', request: asyncReq }, updatedAt: 20 })

    const snapshot = {
      tasks: byId([squadTask]),
      conversations: byId([leader, dev, reviewer, asyncMember]),
      squadRuns: byId([squadRun])
    }

    // Leader and both blocking members enter separately; async question stays out.
    const queue = popupQueue(snapshot, new Set())
    expect(queue).toEqual([
      { conversationId: leaderId, title: '重构认证模块 · 队长', target: { kind: 'task', id: squadTask.id }, request: leaderReq },
      { conversationId: devId, title: '重构认证模块 · 后端开发', target: { kind: 'conversation', id: devId }, request: devReq },
      { conversationId: reviewId, title: '重构认证模块 · 代码审查', target: { kind: 'conversation', id: reviewId }, request: reviewReq }
    ])

    // Answering one member removes only that entry; dismissing another suppresses duplicates until a newer request arrives.
    const afterDevAnswered = popupQueue({
      ...snapshot,
      conversations: byId([leader, conversation(devId, { squadRunId: runId, chat: { turn: 'running' }, updatedAt: 25 }), reviewer, asyncMember])
    }, new Set([popupKey(reviewId, reviewReq)]))
    expect(afterDevAnswered.map((entry) => entry.conversationId)).toEqual([leaderId])

    // A closed task never leaves squad member requests in the popup queue or unread island activity.
    const doneSnapshot = { ...snapshot, tasks: byId([{ ...squadTask, status: 'done' as const }]) }
    expect(popupQueue(doneSnapshot, new Set())).toEqual([])
    expect(islandActivity({ ...doneSnapshot, conversations: byId([conversation(devId, { squadRunId: runId })]) }, new Set([devId]))).toEqual([])

    // Working squad members show their task + member name and jump directly to that member conversation in the island.
    const runningDev = conversation(devId, { squadRunId: runId, title: '你是团队成员「后端开发」', chat: { turn: 'running' }, agent: 'codex', updatedAt: 30 })
    expect(islandActivity({ ...snapshot, conversations: byId([runningDev]) }, new Set())).toEqual([
      { conversationId: devId, title: '重构认证模块 · 后端开发', target: { kind: 'conversation', id: devId }, agent: 'codex', state: 'running' }
    ])
  })
})

describe('popupLabel', () => {
  it('names what is asked', () => {
    expect(popupLabel(request('r'))).toBe('等你允许')
    expect(popupLabel(request('r', { tool: 'ExitPlanMode' }))).toBe('计划待批准')
    expect(popupLabel(request('r', { kind: 'question', tool: null }))).toBe('有个问题')
  })
})

describe('newlyWaiting', () => {
  const running = conversation('a', { chat: { turn: 'running' } })
  const asked = awaiting('a', request('r1'))

  it('is news when a turn comes to wait on the user, or waits on more', () => {
    expect(newlyWaiting(byId([running]), byId([asked]))).toBe(true)
    expect(newlyWaiting(byId([asked]), byId([awaiting('a', request('r1', { open: 2 }))]))).toBe(true)
    expect(newlyWaiting(byId([asked]), byId([awaiting('a', request('r2'))]))).toBe(true)
  })

  it('is not news when nothing new waits', () => {
    expect(newlyWaiting(byId([asked]), byId([asked]))).toBe(false)
    expect(newlyWaiting(byId([asked]), byId([{ ...asked, updatedAt: 9 }]))).toBe(false)
    expect(newlyWaiting(byId([awaiting('a', request('r1', { open: 2 }))]), byId([asked]))).toBe(false)
    expect(newlyWaiting(byId([asked]), byId([running]))).toBe(false)
    // The list arriving on connect, and a question asked in passing.
    expect(newlyWaiting({}, byId([asked]))).toBe(false)
    const passing = conversation('a', { chat: { turn: 'idle', request: request('q', { kind: 'question', tool: null, async: true }) } })
    expect(newlyWaiting(byId([running]), byId([passing]))).toBe(false)
  })
})

it('never opens a global request popup for a helper', () => {
  const prev = byId([conversation('helper', { helperOf: 'parent' })])
  const next = byId([awaiting('helper', request('r'), { helperOf: 'parent' })])
  expect(newlyWaiting(prev, next)).toBe(false)
  expect(popupQueue({ tasks: {}, conversations: next }, new Set())).toEqual([])
})

describe('followPopupComposition', () => {
  it('tells of a composition once, and of its end', () => {
    const target = new EventTarget()
    const told: boolean[] = []
    followPopupComposition((composing) => told.push(composing), target)
    target.dispatchEvent(new Event('compositionstart'))
    target.dispatchEvent(new Event('compositionstart'))
    target.dispatchEvent(new Event('compositionend'))
    target.dispatchEvent(new Event('compositionend'))
    expect(told).toEqual([true, false])
  })

  it('taking the listener off mid-composition ends it and hears no more', () => {
    const target = new EventTarget()
    const told: boolean[] = []
    const stop = followPopupComposition((composing) => told.push(composing), target)
    target.dispatchEvent(new Event('compositionstart'))
    stop()
    expect(told).toEqual([true, false])
    target.dispatchEvent(new Event('compositionstart'))
    expect(told).toEqual([true, false])
  })

  it('ends a composition when the input loses focus', () => {
    const target = new EventTarget()
    const told: boolean[] = []
    followPopupComposition((composing) => told.push(composing), target)
    target.dispatchEvent(new Event('compositionstart'))
    target.dispatchEvent(new Event('blur'))
    target.dispatchEvent(new Event('compositionstart'))
    expect(told).toEqual([true, false, true])
  })

  it('a listener taken off with nothing composing says nothing', () => {
    const target = new EventTarget()
    const told: boolean[] = []
    followPopupComposition((composing) => told.push(composing), target)()
    expect(told).toEqual([])
  })
})
