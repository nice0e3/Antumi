import { describe, expect, it } from 'vitest'
import { AgentCall, AgentProfile, Conversation, Routine, ScheduledRun, Task, TaskCall } from '@antumi/protocol'
import { agentWork } from './agent-work'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const profile = AgentProfile.parse({ id: id(1), name: '实现者', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1 })
const task = (n: number, fields: Partial<Task> = {}) => Task.parse({ id: `task-${n}`, title: `任务 ${n}`, details: '', status: 'pending', repos: [], dependsOn: [], agent: 'claude', createdAt: n, updatedAt: n, ...fields })
const channelSource = (channelId: string) => ({
  channelId, requestId: id(90), conversationId: id(91), platform: 'slack' as const, tenant: 'T', asker: 'U1', place: 'C1', messageId: 'm1', thread: null, direct: false, text: '修一下', createdAt: 1
})
const call = (n: number, state: AgentCall['state'], to = profile) => AgentCall.parse({
  id: id(100 + n), parentId: id(200 + n), conversationId: id(300 + n), profile: to, instruction: `做第 ${n} 件事`.padEnd(260, '。'), permissionMode: 'ask', readOnly: false,
  state, result: null, error: null, delivered: false, createdAt: n, updatedAt: n
})
const routine = (n: number, profileId: string | null) => Routine.parse({
  id: id(400 + n), title: `巡视 ${n}`, schedule: { kind: 'manual' }, enabled: true, nextRunAt: null, lastFiredAt: 0, lastRun: null, unread: 0, createdAt: n, updatedAt: n,
  target: profileId ? { kind: 'profile', profileId, into: 'new', projectPaths: [], text: '看一圈' } : { kind: 'new', agent: 'claude', projectPaths: [], text: '看一圈' }
})
const run = (n: number, routineId: string, fields: Partial<ScheduledRun> = {}) => ScheduledRun.parse({
  id: id(500 + n), target: { kind: 'routine', routineId }, title: '巡视', agent: 'claude', notBefore: null, resetsAt: null, heldBy: null, status: 'started', error: null,
  attempts: 0, conversationId: id(600 + n), createdAt: n, updatedAt: n, settledAt: n, routineId, ...fields
})

const conversation = (n: number, fields: Partial<Conversation> = {}) => Conversation.parse({
  id: id(700 + n), title: `U${n}: 改一下`, titleLocked: true, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'], managedWorkspace: false,
  sessionId: 's', createdAt: n, updatedAt: n, channel: { channelId: id(50), platform: 'feishu', asker: `U${n}`, place: 'C1', open: true }, ...fields
})
const chat = (turn: 'idle' | 'running' | 'awaiting', fields: Record<string, unknown> = {}) => ({ chat: { turn, ...fields } })

describe('agentWork', () => {
  it('lists the tasks given to it and those its connections collected, newest first, cancelled ones left out', () => {
    const work = agentWork(profile.id, {
      tasks: [
        task(1, { profileId: profile.id }),
        task(2, { profileId: id(2) }),
        task(3, { channelSource: channelSource(id(50)), status: 'running', awaitingInput: true }),
        task(4, { channelSource: channelSource(id(51)) }),
        task(5, { profileId: profile.id, status: 'abandoned' }),
        task(6, { profileId: profile.id, channelSource: channelSource(id(50)), status: 'review' })
      ],
      channels: [{ id: id(50) }], calls: [], title: () => '', routines: [], runs: () => [], conversations: []
    })
    expect(work.tasks).toEqual([
      { id: 'task-6', title: '任务 6', status: 'review', awaitingInput: false, via: 'assigned', updatedAt: 6 },
      { id: 'task-3', title: '任务 3', status: 'running', awaitingInput: true, via: 'channel', updatedAt: 3 },
      { id: 'task-1', title: '任务 1', status: 'pending', awaitingInput: false, via: 'assigned', updatedAt: 1 }
    ])
  })

  it('names the conversation each open delegation came from, its instruction cut short', () => {
    const work = agentWork(profile.id, {
      tasks: [], channels: [], calls: [call(1, 'running'), call(2, 'queued')], title: (conversationId) => (conversationId === id(201) ? '修登录' : ''), routines: [], runs: () => [], conversations: []
    })
    expect(work.calls.map((each) => [each.id, each.parentTitle, each.state, each.instruction.length])).toEqual([[id(102), '', 'queued', 200], [id(101), '修登录', 'running', 200]])
  })

  it('reads the latest runs of the routines that run it, and of no other', () => {
    const mine = routine(1, profile.id)
    const asked: Array<[string, number]> = []
    const work = agentWork(profile.id, {
      tasks: [], channels: [], calls: [], title: () => '', routines: [mine, routine(2, id(2)), routine(3, null)],
      runs: (routineId, limit) => { asked.push([routineId, limit]); return [run(1, routineId, { finishedAt: 30, outcome: 'completed' }), run(2, routineId, { status: 'cancelled', conversationId: null, settledAt: 40, error: 'previous-awaiting' })] },
      conversations: []
    })
    expect(asked).toEqual([[mine.id, 5]])
    expect(work.runs).toEqual([
      { id: id(502), routineId: mine.id, title: '巡视 1', status: 'cancelled', outcome: null, conversationId: null, at: 40 },
      { id: id(501), routineId: mine.id, title: '巡视 1', status: 'started', outcome: 'completed', conversationId: id(601), at: 30 }
    ])
  })

  it.each([
    ['an idle one', {}, { awaiting: false, working: false }],
    ['one whose turn runs', chat('running'), { awaiting: false, working: true }],
    ['one waiting on the user', chat('awaiting'), { awaiting: true, working: false }],
    ['one holding a question asked in passing', chat('idle', { request: { requestId: 'q', kind: 'question', tool: null, title: '哪个分支', decisions: [], open: 1, async: true } }), { awaiting: true, working: false }]
  ])('marks %s among its open threads', (_name, fields, marks) => {
    const work = agentWork(profile.id, { tasks: [], channels: [{ id: id(50) }], calls: [], title: () => '', routines: [], runs: () => [], conversations: [conversation(1, fields)] })
    expect(work.threads).toEqual([{ conversationId: id(701), title: 'U1: 改一下', platform: 'feishu', place: 'C1', asker: 'U1', updatedAt: 1, ...marks }])
  })

  it('lists only the open threads of its own connections that are not archived, newest first', () => {
    const locked = { channelId: id(50), platform: 'feishu' as const, asker: 'U9', place: 'C1' }
    const work = agentWork(profile.id, {
      tasks: [], channels: [{ id: id(50) }], calls: [], title: () => '', routines: [], runs: () => [],
      conversations: [
        conversation(1),
        conversation(2, { channel: locked }),
        conversation(3, { channel: { ...locked, channelId: id(51), open: true } }),
        conversation(4, { archivedAt: 5 }),
        conversation(5, { channel: null }),
        conversation(6)
      ]
    })
    expect(work.threads?.map((thread) => thread.conversationId)).toEqual([id(706), id(701)])
  })

  it('lists what its own conversations handed out and has not ended, as its work list reads it', () => {
    const own = { channel: null, profile }
    const home = conversation(1, { ...own, title: '常驻会话' })
    const handedTask = (n: number, state: TaskCall['state'], parentId: string) => TaskCall.parse({
      id: id(800 + n), parentId, taskId: `task-${n}`, ref: `r${n}`, title: `派出的 ${n}`, brief: 'b', profileId: null, name: 'Codex', agent: 'codex',
      plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false, state, conversationId: id(900 + n), createdAt: n, updatedAt: n
    })
    const delegated = { ...call(1, 'running'), parentId: home.id }
    const handedOut: Record<string, { calls?: AgentCall[]; tasks?: TaskCall[] }> = {
      [home.id]: { calls: [delegated], tasks: [handedTask(1, 'review', home.id), handedTask(2, 'done', home.id)] },
      [id(702)]: { tasks: [handedTask(3, 'awaiting', id(702))] },
      [id(703)]: { tasks: [handedTask(4, 'running', id(703))] },
      [id(704)]: { tasks: [handedTask(5, 'running', id(704))] }
    }
    const work = agentWork(profile.id, {
      tasks: [], channels: [], calls: [], title: () => '', routines: [], runs: () => [],
      conversations: [home, conversation(2, { ...own, title: '直接会话' }), conversation(3, { ...own, archivedAt: 9 }), conversation(4, { channel: null })],
      handedOut: (conversationId) => handedOut[conversationId] ?? {}
    })
    expect(work.handedOut?.map((item) => [item.kind, item.waits, item.parentTitle, item.taskId, item.conversationId])).toEqual([
      ['task', 'owner', '直接会话', 'task-3', id(903)],
      ['agent', 'running', '常驻会话', null, id(301)],
      ['task', 'review', '常驻会话', 'task-1', id(901)]
    ])
    expect(work.handedOut?.[0]).toMatchObject({ title: '派出的 3', name: 'Codex', state: 'awaiting', parentId: id(702) })
    // With nothing to read it from, an older reader's shape.
    expect(agentWork(profile.id, { tasks: [], channels: [], calls: [], title: () => '', routines: [], runs: () => [], conversations: [home] }).handedOut).toBeUndefined()
  })

  it('keeps at most 50 threads', () => {
    const work = agentWork(profile.id, {
      tasks: [], channels: [{ id: id(50) }], calls: [], title: () => '', routines: [], runs: () => [],
      conversations: Array.from({ length: 60 }, (_, n) => conversation(n + 1, { id: crypto.randomUUID() }))
    })
    expect(work.threads).toHaveLength(50)
    expect(work.threads?.[0]?.updatedAt).toBe(60)
  })
})
