import { describe, expect, it } from 'vitest'
import { AgentProfile, Conversation, Task, TaskCall } from '@antumi/protocol'
import { pinnedAgentStatus, pinnedAgentSummary } from './pinned-agent-status'

const id = '11111111-1111-4111-8111-111111111111'
const other = '99999999-9999-4999-8999-999999999999'
const profile = AgentProfile.parse({ id, name: '助理', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
let n = 0
const chat = (fields: Record<string, unknown> = {}) => Conversation.parse({
  id: `22222222-2222-4222-8222-${String(++n).padStart(12, '0')}`, title: 't', titleLocked: false, profile, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'],
  managedWorkspace: false, sessionId: 's', chat: { turn: 'idle' }, createdAt: 1, updatedAt: 1, ...fields
})
const task = (fields: Record<string, unknown> = {}) => Task.parse({ id: 't1', title: '修登录', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', profileId: id, createdAt: 0, updatedAt: 0, ...fields })
const call = (fields: Record<string, unknown> = {}) => TaskCall.parse({
  id: '33333333-3333-4333-8333-333333333333', parentId: '44444444-4444-4444-8444-444444444444', taskId: 'h1', ref: 'r', title: '修', brief: '修好',
  profileId: null, name: 'Codex', agent: 'codex', plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false,
  conversationId: '55555555-5555-4555-8555-555555555555', state: 'running', createdAt: 1, updatedAt: 1, ...fields
})
const routine = (unread: number, profileId = id) => ({ target: { kind: 'profile' as const, profileId, into: 'new' as const, projectPaths: [], text: '看看' }, unread })

type Facts = Parameters<typeof pinnedAgentStatus>[1]
const none: Facts = { conversations: [], tasks: {}, handedOut: [], routines: [], unseen: {} }
const running = chat({ chat: { turn: 'running' } })
const waiting = chat({ chat: { turn: 'awaiting', request: { kind: 'approval', requestId: 'r', tool: 'Bash', title: 'ls', decisions: ['allow', 'deny'], open: 1 } } })
const unseenChat = chat()

describe('pinnedAgentStatus', () => {
  it.each<[string, Partial<Facts>, ReturnType<typeof pinnedAgentStatus>]>([
    ['nothing going on', {}, { state: 'idle', unread: false }],
    ['its home or a chat at work', { conversations: [running] }, { state: 'running', unread: false }],
    ['a conversation of another agent at work', { conversations: [chat({ chat: { turn: 'running' }, profile: { ...profile, id: other } })] }, { state: 'idle', unread: false }],
    ['an archived conversation of its at work', { conversations: [chat({ chat: { turn: 'running' }, archivedAt: 5 })] }, { state: 'idle', unread: false }],
    ['one waiting on the user', { conversations: [waiting] }, { state: 'awaiting', unread: false }],
    ['waiting wins over working', { conversations: [running, waiting] }, { state: 'awaiting', unread: false }],
    ['a delegation it made waiting on the user', { conversations: [chat({ delegation: { open: 1, awaiting: 1, writing: false } })] }, { state: 'awaiting', unread: false }],
    ['a task given to it waiting for a reply', { tasks: { t1: task({ awaitingInput: true }) } }, { state: 'awaiting', unread: false }],
    ['a task given to another waiting for a reply', { tasks: { t1: task({ awaitingInput: true, profileId: other }) } }, { state: 'idle', unread: false }],
    ['a task given to it under review, the board\'s to accept', { tasks: { t1: task({ status: 'review', awaitingInput: true }) } }, { state: 'idle', unread: false }],
    ['a task its home handed out waiting on an approval', { handedOut: [call({ state: 'awaiting' })] }, { state: 'awaiting', unread: false }],
    ['a task its home handed out back for acceptance', { handedOut: [call({ state: 'review' })], tasks: { h1: task({ id: 'h1', status: 'review', profileId: null }) } }, { state: 'awaiting', unread: false }],
    ['a task its home handed out at work, seen through its home', { handedOut: [call()], conversations: [chat({ delegation: { open: 1, awaiting: 0, writing: false } })] }, { state: 'running', unread: false }],
    ['a turn finished unseen', { conversations: [unseenChat], unseen: { [unseenChat.id]: true } }, { state: 'idle', unread: true }],
    ['a routine run of its unread', { routines: [routine(2)] }, { state: 'idle', unread: true }],
    ['another agent\'s routine unread', { routines: [routine(2, other)] }, { state: 'idle', unread: false }],
    ['at work with something unread', { conversations: [running], routines: [routine(1)] }, { state: 'running', unread: true }]
  ])('%s', (_name, facts, status) => {
    expect(pinnedAgentStatus(id, { ...none, ...facts })).toEqual(status)
  })
})

describe('pinnedAgentSummary', () => {
  const text = (facts: Partial<Facts>) => pinnedAgentSummary(id, { ...none, ...facts }).text
  const at = (n: number, fields: Record<string, unknown>) => chat({ updatedAt: n, ...fields })

  it('says it is idle, and when anything of its last moved', () => {
    expect(pinnedAgentSummary(id, none)).toEqual({ state: 'idle', unread: false, text: '空闲', latest: null })
    expect(pinnedAgentSummary(id, { ...none, conversations: [at(5, {}), at(9, {})], tasks: { t1: task({ updatedAt: 7 }) } }).latest).toBe(9)
  })

  it('says what it works on: what its agent is doing, else the conversation, and how many where several', () => {
    expect(text({ conversations: [at(2, { title: '分析 issue #212', chat: { turn: 'running' } })] })).toBe('运行中 · 分析 issue #212')
    const home = at(3, { title: '助理', chat: { turn: 'running' } })
    expect(text({ conversations: [home], home: home.id })).toBe('运行中')
    expect(text({ conversations: [at(2, { title: '旧的', chat: { turn: 'running' } }), at(4, { title: '新的', chat: { turn: 'running' } })] })).toBe('2 处运行中 · 新的')
  })

  it('says what waits on the user: the one thing and what it asks, else how many, and the tasks back for review', () => {
    expect(text({ conversations: [waiting] })).toBe('等待确认 · ls')
    expect(text({ tasks: { t1: task({ awaitingInput: true }) } })).toBe('等你回答 · 修登录')
    expect(text({ handedOut: [call({ state: 'awaiting' })] })).toBe('等待确认 · 修')
    expect(text({ conversations: [waiting, running], tasks: { t1: task({ awaitingInput: true }) } })).toBe('2 处在等你')
    const reviewed = { handedOut: [call({ state: 'review' }), call({ id: '66666666-6666-4666-8666-666666666666', state: 'review' })], tasks: { h1: task({ id: 'h1', status: 'review', profileId: null }) } }
    expect(text(reviewed)).toBe('2 个任务待验收')
    expect(text({ ...reviewed, conversations: [waiting] })).toBe('等待确认 · ls · 2 个任务待验收')
  })

  it('counts a task given to it once, by its chat, naming it by the task', () => {
    const asking = chat({ title: 'chat', chat: { turn: 'idle', request: { kind: 'question', requestId: 'q', tool: null, title: '?', decisions: [], open: 1, async: true } } })
    expect(text({ conversations: [asking], tasks: { t1: task({ awaitingInput: true, conversationId: asking.id }) } })).toBe('等你回答 · 修登录')
  })
})
