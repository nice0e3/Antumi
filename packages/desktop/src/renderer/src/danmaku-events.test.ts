import { describe, expect, it } from 'vitest'
import { Conversation, Discussion, SquadRun, Task } from '@antumi/protocol'
import { DanmakuActivityTracker, latestSquadRuns, type DanmakuCoreSlice } from './danmaku-events'

const CONV_1 = '11111111-1111-4111-8111-111111111111'
const CONV_2 = '22222222-2222-4222-8222-222222222222'
const DISC_1 = '33333333-3333-4333-8333-333333333333'
const MEM_1 = '44444444-4444-4444-8444-444444444444'
const MEM_2 = '55555555-5555-4555-8555-555555555555'
const SQUAD_ID = '66666666-6666-4666-8666-666666666666'
const RUN_ID = '77777777-7777-4777-8777-777777777777'
const WORK_ID = '88888888-8888-4888-8888-888888888888'

function makeConversation(id: string, title: string, overrides: Partial<Conversation> = {}): Conversation {
  return Conversation.parse({
    id,
    title,
    titleLocked: false,
    agent: 'claude',
    workspacePath: '/repo',
    projectPaths: ['/repo'],
    managedWorkspace: false,
    sessionId: 'sess-1',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides
  })
}

function baseSlice(overrides: Partial<DanmakuCoreSlice> = {}): DanmakuCoreSlice {
  return {
    section: 'conversations',
    selectedId: null,
    selectedConversationId: CONV_1,
    selectedDiscussionId: null,
    splitPanes: [],
    tasks: {},
    conversations: {},
    squadRuns: {},
    discussions: {},
    ...overrides
  }
}

describe('DanmakuActivityTracker', () => {
  it('primes silently on first observe and emits progress, completion and background jump targets on deltas', () => {
    const tracker = new DanmakuActivityTracker()
    const convA = makeConversation(CONV_1, '前台会话', {
      chat: { turn: 'running', doing: { tool: 'edit', title: 'danmaku.ts' }, turnStartedAt: 1000 }
    })
    const convB = makeConversation(CONV_2, '后台任务聊天', {
      taskId: 'task-bg',
      chat: { turn: 'running', doing: { tool: 'bash', title: 'pnpm test' }, turnStartedAt: 1000 }
    })
    const bgTask = Task.parse({
      id: 'task-bg',
      title: '登录重构',
      details: '',
      repos: [{ path: '/repo', worktreePath: null, branch: 'feat/auth' }],
      dependsOn: [],
      status: 'running',
      agent: 'codex',
      conversationId: CONV_2,
      createdAt: 1000,
      updatedAt: 2000
    })

    // First snapshot primes without emitting historical events.
    const first = tracker.observe(baseSlice({
      tasks: { 'task-bg': bgTask },
      conversations: { [CONV_1]: convA, [CONV_2]: convB }
    }), 'global', 5000)
    expect(first.events).toHaveLength(0)
    expect(first.running).toHaveLength(2)

    // Next snapshot: foreground moves to next step, background task finishes.
    const second = tracker.observe(baseSlice({
      tasks: { 'task-bg': { ...bgTask, status: 'review' } },
      conversations: {
        [CONV_1]: { ...convA, chat: { turn: 'running', doing: { tool: 'bash', title: 'vitest' }, turnStartedAt: 1000 } },
        [CONV_2]: { ...convB, sessionId: null, chat: { turn: 'idle' }, lastTurn: { stageId: 's1', id: 't1', state: 'completed' } }
      }
    }), 'global', 9000)

    const progress = second.events.find((e) => e.kind === 'progress')
    expect(progress?.activity.title).toBe('前台会话')
    expect(progress?.recentDone).toHaveLength(1)
    expect(progress?.fromBackground).toBe(false)

    const completed = second.events.find((e) => e.kind === 'completed')
    expect(completed?.activity.title).toBe('登录重构')
    expect(completed?.fromBackground).toBe(true)
    expect(completed?.activity.target).toEqual({ kind: 'task', id: 'task-bg' })
  })

  it('tracks group chat rounds and filters out other items in current scope', () => {
    const tracker = new DanmakuActivityTracker()
    const discussion = Discussion.parse({
      id: DISC_1,
      title: '架构评审',
      topic: '弹幕方案',
      format: 'roundtable',
      projectPaths: ['/repo'],
      members: [
        { id: MEM_1, conversationId: CONV_1, agent: 'claude', model: null, effort: null, name: 'Claude', role: '', status: 'working' },
        { id: MEM_2, conversationId: CONV_2, agent: 'codex', model: null, effort: null, name: 'Codex', role: '', status: 'idle' }
      ],
      chairId: MEM_1,
      maxRounds: 3,
      anonymous: false,
      state: 'running',
      step: 'round',
      round: 1,
      lastRound: 0,
      pinnedAt: null,
      createdAt: 1000,
      updatedAt: 2000
    })

    const slice = baseSlice({
      section: 'discussions',
      selectedConversationId: null,
      selectedDiscussionId: DISC_1,
      discussions: { [DISC_1]: discussion },
      conversations: {
        [CONV_1]: makeConversation(CONV_1, 'member-1', { discussionId: DISC_1 }),
        [CONV_2]: makeConversation(CONV_2, 'member-2', { discussionId: DISC_1 })
      }
    })

    tracker.observe(slice, 'current', 3000)
    const next = tracker.observe({
      ...slice,
      discussions: { [DISC_1]: { ...discussion, round: 2 } }
    }, 'current', 8000)

    expect(next.events).toHaveLength(1)
    expect(next.events[0]?.kind).toBe('round')
    expect(next.events[0]?.activity.mode).toBe('discussion')
    expect(next.events[0]?.activity.target).toEqual({ kind: 'discussion', id: DISC_1 })
  })

  it('tracks squad member progress and completion in global scope', () => {
    const tracker = new DanmakuActivityTracker()
    const squadTask = Task.parse({
      id: 'task-squad',
      title: '多端同步改造',
      details: '',
      repos: [{ path: '/repo', worktreePath: null, branch: 'feat/sync' }],
      dependsOn: [],
      status: 'running',
      agent: null,
      squadId: SQUAD_ID,
      conversationId: CONV_1,
      createdAt: 1000,
      updatedAt: 2000
    })
    const run = SquadRun.parse({
      id: RUN_ID,
      taskId: 'task-squad',
      squad: {
        id: SQUAD_ID,
        name: '交付小队',
        description: '',
        instructions: '',
        leaderId: MEM_1,
        members: [
          { id: MEM_1, name: '队长', agent: 'claude', model: null, effort: null, role: 'lead', capability: 'readOnly' },
          { id: MEM_2, name: '开发', agent: 'codex', model: null, effort: null, role: 'dev', capability: 'develop' }
        ],
        archivedAt: null,
        createdAt: 1000,
        updatedAt: 2000
      },
      leaderConversationId: CONV_1,
      state: 'running',
      permissionMode: 'acceptEdits',
      allowBypass: false,
      summary: null,
      works: [
        {
          id: WORK_ID,
          memberId: MEM_2,
          conversationId: CONV_2,
          instruction: '实现状态同步模块',
          capability: 'develop',
          state: 'running',
          result: null,
          error: null,
          delivered: false,
          createdAt: 1000,
          updatedAt: 2000
        }
      ],
      createdAt: 1000,
      updatedAt: 2000
    })

    const initial = baseSlice({
      selectedConversationId: null,
      tasks: { 'task-squad': squadTask },
      squadRuns: { [RUN_ID]: run },
      conversations: {
        [CONV_1]: makeConversation(CONV_1, 'leader', { taskId: 'task-squad' }),
        [CONV_2]: makeConversation(CONV_2, 'dev', { squadRunId: RUN_ID, chat: { turn: 'running', doing: { tool: 'edit', title: 'sync.ts' } } })
      }
    })
    tracker.observe(initial, 'global', 3000)

    const settled = tracker.observe({
      ...initial,
      tasks: { 'task-squad': { ...squadTask, status: 'review' } },
      squadRuns: { [RUN_ID]: { ...run, state: 'review', summary: '同步模块已完成并通过验证' } }
    }, 'global', 9000)

    const done = settled.events.find((e) => e.kind === 'completed')
    expect(done?.activity.mode).toBe('squad')
    expect(done?.activity.title).toBe('多端同步改造')
    expect(done?.activity.target).toEqual({ kind: 'task', id: 'task-squad' })
  })

  it('indexes the latest squad run of each task in one pass', () => {
    const base = {
      squad: {
        id: SQUAD_ID,
        name: 's',
        description: '',
        instructions: '',
        leaderId: MEM_1,
        members: [
          { id: MEM_1, name: 'lead', agent: 'claude', model: null, effort: null, role: 'lead', capability: 'readOnly' },
          { id: MEM_2, name: 'dev', agent: 'codex', model: null, effort: null, role: 'dev', capability: 'develop' }
        ],
        archivedAt: null,
        createdAt: 1,
        updatedAt: 1
      },
      leaderConversationId: null,
      state: 'running',
      permissionMode: 'acceptEdits',
      allowBypass: false,
      summary: null,
      works: [],
      updatedAt: 1
    }
    const runs = {
      old: SquadRun.parse({ ...base, id: RUN_ID, taskId: 'a', createdAt: 1 }),
      newer: SquadRun.parse({ ...base, id: WORK_ID, taskId: 'a', createdAt: 5 }),
      other: SquadRun.parse({ ...base, id: MEM_2, taskId: 'b', createdAt: 3 })
    }
    const index = latestSquadRuns(runs)
    expect(index.get('a')?.id).toBe(WORK_ID)
    expect(index.get('b')?.id).toBe(MEM_2)
    expect(index.size).toBe(2)
  })

  it('emits a fresh awaiting event when a second confirmation request replaces the first without leaving awaiting', () => {
    const tracker = new DanmakuActivityTracker()
    const convA = makeConversation(CONV_2, '后台构建', {
      chat: {
        turn: 'awaiting',
        request: { requestId: 'req-1', kind: 'approval', tool: 'bash', title: 'pnpm install', decisions: ['allow', 'deny'], open: 2 }
      }
    })
    tracker.observe(baseSlice({ conversations: { [CONV_2]: convA } }), 'global', 1000)

    const next = tracker.observe(baseSlice({
      conversations: {
        [CONV_2]: {
          ...convA,
          chat: {
            turn: 'awaiting',
            request: { requestId: 'req-2', kind: 'approval', tool: 'bash', title: 'pnpm test', decisions: ['allow', 'deny'], open: 1 }
          }
        }
      }
    }), 'global', 2000)

    expect(next.events).toHaveLength(1)
    expect(next.events[0]?.kind).toBe('awaiting')
    expect(next.events[0]?.activity.action).toBe('pnpm test')
    expect(next.events[0]?.activity.awaitingId).toBe(`${CONV_2}:req-2`)
  })

  it('detects fast completed turns via turnId and squad work-count progress', () => {
    const tracker = new DanmakuActivityTracker()
    const conv = makeConversation(CONV_2, '快速检查', {
      sessionId: null,
      chat: { turn: 'idle' },
      lastTurn: { stageId: 's1', id: 'turn-1', state: 'completed' }
    })
    const first = tracker.observe(baseSlice({ conversations: { [CONV_2]: conv } }), 'global', 1000)
    expect(first.events).toHaveLength(0)

    // Turn 2 starts and finishes before the next observe tick.
    const second = tracker.observe(baseSlice({
      conversations: {
        [CONV_2]: { ...conv, lastTurn: { stageId: 's1', id: 'turn-2', state: 'completed' } }
      }
    }), 'global', 1500)
    expect(second.events.map((e) => e.kind)).toEqual(['completed'])
  })
})
