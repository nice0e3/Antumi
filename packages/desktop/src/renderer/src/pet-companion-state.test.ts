import { describe, expect, it } from 'vitest'
import { AgentProfile, Squad, SquadRun, Task, type Conversation } from '@antumi/protocol'
import { companionMood, computeInAppOverlayBounds, deriveCompanionState, resolveEffectiveMiniEdge, selectDesktopPetPendingRequests, shouldClearFailedNotice, type CompanionSnapshot } from './pet-companion-state'
import { popupKey } from './request-popup'

const chat = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id, title: id, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: true,
  sessionId: 'session', createdAt: 1, updatedAt: 1, lastExit: null, chat: { turn: 'idle' }, taskId: null, ...patch
})
const snapshot = (conversations: Conversation[], extra: Partial<CompanionSnapshot> = {}): CompanionSnapshot => ({
  tasks: {}, conversations: Object.fromEntries(conversations.map((c) => [c.id, c])), unseen: {}, ...extra
})
const request = { requestId: 'req', kind: 'approval' as const, tool: 'shell', title: 'Run?', decisions: ['allow' as const], open: 1 }
const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const squad = Squad.parse({ id: id(1), name: 'Team', leaderId: id(2), archivedAt: null, createdAt: 0, updatedAt: 0, members: [{ id: id(2), name: 'Lead', agent: 'claude', capability: 'readOnly' }, { id: id(4), name: 'Dev', agent: 'claude', capability: 'develop' }] })
const run = SquadRun.parse({ id: id(3), taskId: 'task', squad, leaderConversationId: id(5), state: 'running', permissionMode: 'ask', allowBypass: false, summary: null, works: [], createdAt: 0, updatedAt: 0 })

describe('desktop pet pending requests', () => {
  const pendingQueue = deriveCompanionState(snapshot([
    chat('viewed', { chat: { turn: 'awaiting', request } }),
    chat('background', { chat: { turn: 'awaiting', request } })
  ])).pendingQueue

  it('selects only background requests for permission bubbles, including forced display', () => {
    const selected = selectDesktopPetPendingRequests(pendingQueue, new Set(['viewed']))
    expect(selected.backgroundPendingQueue.map((entry) => entry.conversationId)).toEqual(['background'])
    expect(selected.target).toBeNull()
  })

  it('selects the first viewed request target for opening the main window instead of a duplicate bubble', () => {
    const first = pendingQueue[0]
    expect(first).toBeDefined()
    expect(selectDesktopPetPendingRequests(pendingQueue, new Set(['viewed', 'background']))).toEqual({
      backgroundPendingQueue: [], target: first?.target
    })
  })

  it('makes requests eligible again when the main window loses focus and viewing clears', () => {
    expect(selectDesktopPetPendingRequests(pendingQueue, new Set())).toEqual({ backgroundPendingQueue: pendingQueue, target: null })
  })

  it('has no bubble or navigation target when there are no pending requests or all requests are dismissed', () => {
    expect(selectDesktopPetPendingRequests([], new Set(['viewed']))).toEqual({ backgroundPendingQueue: [], target: null })
    const dismissed = new Set([popupKey('viewed', request), popupKey('background', request)])
    const activeSummary = deriveCompanionState(snapshot([
      chat('viewed', { chat: { turn: 'awaiting', request } }),
      chat('background', { chat: { turn: 'awaiting', request } })
    ]), dismissed)
    expect(selectDesktopPetPendingRequests(activeSummary.pendingQueue, new Set(['viewed']))).toEqual({
      backgroundPendingQueue: [], target: null
    })
  })
})

describe('companion state', () => {
  it('maps every activity to its compatible mood', () => {
    expect((['idle', 'thinking', 'tool_running', 'collaborating', 'awaiting_approval', 'awaiting_input', 'completed', 'failed'] as const).map(companionMood)).toEqual(['idle', 'running', 'running', 'running', 'waiting', 'waiting', 'review', 'failed'])
  })
  it('reports idle, thinking, real tools and completion without fabricating activity', () => {
    expect(deriveCompanionState(snapshot([])).state).toBe('idle')
    expect(deriveCompanionState(snapshot([chat('a')])).sessions[0]?.state).toBe('idle')
    const thinking = chat('a', { chat: { turn: 'running', doing: null } })
    expect(deriveCompanionState(snapshot([thinking]))).toMatchObject({ state: 'thinking', activeTool: null, sessions: [{ state: 'thinking', toolName: null, activityText: null }] })
    const tool = chat('a', { chat: { turn: 'running', doing: { tool: 'Bash', title: 'Build project' } } })
    expect(deriveCompanionState(snapshot([tool]))).toMatchObject({ state: 'tool_running', sessions: [{ activityText: 'Build project', toolName: expect.any(String) }] })
    expect(deriveCompanionState(snapshot([chat('a')], { unseen: { a: true } }))).toMatchObject({ state: 'completed', unreadCount: 1 })
  })
  it('prioritizes approval and actual questions, then running work, then failures', () => {
    const running = chat('run', { chat: { turn: 'running' } })
    const failed = chat('fail', { sessionId: null, lastExit: { code: 7, at: 2 } })
    const approval = chat('approval', { chat: { turn: 'awaiting', request } })
    const question = chat('question', { chat: { turn: 'idle', request: { ...request, kind: 'question', async: true } } })
    expect(deriveCompanionState(snapshot([failed])).state).toBe('failed')
    expect(deriveCompanionState(snapshot([running, failed]))).toMatchObject({ state: 'thinking', mood: 'running', activeCount: 1, failedCount: 1 })
    expect(deriveCompanionState(snapshot([running, failed, question])).state).toBe('awaiting_input')
    const s = snapshot([running, failed, question, approval])
    const result = deriveCompanionState(s)
    expect(result).toMatchObject({ state: 'awaiting_approval', mood: 'waiting', waitingCount: 2, failedCount: 1, attention: expect.any(Object) })
    expect(result.pendingQueue).toHaveLength(1)
    expect(deriveCompanionState(s, new Set([popupKey('approval', request)])).pendingQueue).toHaveLength(0)
    expect(deriveCompanionState(snapshot([chat('wait', { chat: { turn: 'awaiting' } })])).state).toBe('awaiting_input')
  })
  it('clears dismissed failures from pet alert state and alerts again on a newer crash or workFailure', () => {
    const crashed = chat('fail', { sessionId: null, lastExit: { code: 1, at: 100 } })
    const workFailure = { id: 'wf-1', conversationId: 'fail', kind: 'turn' as const }
    const initial = deriveCompanionState(snapshot([crashed], { workFailure }))
    expect(initial).toMatchObject({ state: 'failed', mood: 'failed', failedCount: 1 })
    const keys = initial.sessions[0]?.failureKeys ?? []
    expect(keys).toEqual(['crash:fail:100:1', 'work:wf-1'])

    const dismissed = new Set(keys)
    expect(deriveCompanionState(snapshot([crashed], { workFailure }), new Set(), dismissed)).toMatchObject({
      state: 'idle', mood: 'idle', failedCount: 0, attention: null, sessions: [{ conversationId: 'fail', state: 'idle' }]
    })
    // Another conversation replacing workFailure must not resurrect the already-dismissed crash.
    const otherWorkFailure = { id: 'wf-other', conversationId: 'missing', kind: 'turn' as const }
    expect(deriveCompanionState(snapshot([crashed], { workFailure: otherWorkFailure }), new Set(), dismissed)).toMatchObject({
      state: 'idle', failedCount: 0
    })
    // A subsequent crash of the same conversation gets a new timestamp and alerts again.
    const crashedAgain = chat('fail', { sessionId: null, lastExit: { code: 1, at: 200 } })
    expect(deriveCompanionState(snapshot([crashedAgain]), new Set(), dismissed)).toMatchObject({
      state: 'failed', mood: 'failed', failedCount: 1, sessions: [{ conversationId: 'fail', state: 'failed', failureKeys: ['crash:fail:200:1'] }]
    })
    // A subsequent live workFailure with a new id also alerts again.
    const nextWorkFailure = { id: 'wf-2', conversationId: 'fail', kind: 'turn' as const }
    expect(deriveCompanionState(snapshot([crashed], { workFailure: nextWorkFailure }), new Set(), dismissed)).toMatchObject({
      state: 'failed', mood: 'failed', failedCount: 1
    })

    // Failed event toast is evaluated by its own failure event, not only whether the HUD row is failed.
    const crashNotice = { kind: 'failed', conversationId: 'fail', failureKey: 'crash:fail:100:1', failureKind: 'crash' as const }
    const stillFailedWithRunning = snapshot([crashed, chat('run', { chat: { turn: 'running' } })])
    expect(shouldClearFailedNotice(stillFailedWithRunning, new Set(), crashNotice)).toBe(false)
    expect(shouldClearFailedNotice(stillFailedWithRunning, new Set(['crash:fail:100:1']), crashNotice)).toBe(true)
    expect(shouldClearFailedNotice(snapshot([chat('fail', { sessionId: 'restarted' })]), new Set(), crashNotice)).toBe(true)
    expect(shouldClearFailedNotice(snapshot([]), new Set(), crashNotice)).toBe(true)
    expect(shouldClearFailedNotice(snapshot([crashed]), new Set(['crash:fail:100:1']), { kind: 'completed', conversationId: 'fail' })).toBe(false)

    // Turn workFailure toast clears once that conversation resumes, finishes, or is dismissed.
    const turnNotice = { kind: 'failed', conversationId: 'fail', failureKey: 'work:wf-1', failureKind: 'turn' as const }
    expect(shouldClearFailedNotice(snapshot([chat('fail')]), new Set(), turnNotice)).toBe(false)
    expect(shouldClearFailedNotice(snapshot([chat('fail', { chat: { turn: 'running' } })]), new Set(), turnNotice)).toBe(true)
    expect(shouldClearFailedNotice(snapshot([chat('fail', { lastTurn: { stageId: 's', id: 't', state: 'completed' } })]), new Set(), turnNotice)).toBe(true)
    expect(shouldClearFailedNotice(snapshot([chat('fail')]), new Set(['work:wf-1']), turnNotice)).toBe(true)

    // Squad member failure routed to a running leader must NOT be cleared while the leader keeps running.
    const squadTask = Task.parse({ id: 'task', title: 'Release', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', squadId: squad.id, conversationId: id(5), createdAt: 1, updatedAt: 1 })
    const runningLeader = chat(id(5), { taskId: 'task', squadRunId: run.id, chat: { turn: 'running' } })
    const idleCompletedLeader = chat(id(5), { taskId: 'task', squadRunId: run.id, lastTurn: { stageId: 's', id: 't', state: 'completed' } })
    const memberNotice = { kind: 'failed', conversationId: id(5), failureKey: 'work:member-1', failureKind: 'member' as const }
    const runningSquadSnap = snapshot([runningLeader], {
      tasks: { task: squadTask },
      squadRuns: { [run.id]: run },
      workFailure: { id: 'member-1', conversationId: id(5), kind: 'member' }
    })
    expect(deriveCompanionState(runningSquadSnap).sessions[0]?.state).toBe('collaborating')
    expect(shouldClearFailedNotice(runningSquadSnap, new Set(), memberNotice)).toBe(false)
    expect(shouldClearFailedNotice(snapshot([idleCompletedLeader], { tasks: { task: squadTask }, squadRuns: { [run.id]: run } }), new Set(), memberNotice)).toBe(false)
    // Clearing happens only once that specific member failure is dismissed or the squad task settles.
    expect(shouldClearFailedNotice(runningSquadSnap, new Set(['work:member-1']), memberNotice)).toBe(true)
    expect(shouldClearFailedNotice(snapshot([runningLeader], { tasks: { task: { ...squadTask, status: 'done' } }, squadRuns: { [run.id]: run } }), new Set(), memberNotice)).toBe(true)
  })
  it('keeps a failed turn visible while its delegated work continues', () => {
    const conversation = chat('a', {
      delegation: { open: 1, awaiting: 0, writing: false },
      lastTurn: { stageId: 'stage', id: 'turn', state: 'failed' }
    })
    const workFailure = { id: 'failure', conversationId: 'a', kind: 'turn' as const }
    const notice = { kind: 'failed', conversationId: 'a', failureKey: 'work:failure', failureKind: 'turn' as const }
    const failed = snapshot([conversation], { workFailure })
    expect(shouldClearFailedNotice(failed, new Set(), notice)).toBe(false)
    expect(deriveCompanionState(failed)).toMatchObject({
      state: 'collaborating', failedCount: 1, sessions: [{ state: 'failed', failureKeys: ['work:failure'] }]
    })

    const dismissed = new Set(['work:failure'])
    expect(shouldClearFailedNotice(failed, dismissed, notice)).toBe(true)
    expect(deriveCompanionState(failed, new Set(), dismissed).failedCount).toBe(0)
  })
  it('handles live failures, zero exit codes, task awaiting input and task review honestly', () => {
    expect(deriveCompanionState(snapshot([chat('a', { sessionId: null, lastExit: { code: 0, at: 1 } })])).state).toBe('idle')
    expect(deriveCompanionState(snapshot([chat('a')], { workFailure: { id: 'f', conversationId: 'a', kind: 'turn' } }))).toMatchObject({ state: 'failed', failedCount: 1 })
    const task = Task.parse({ id: 't', title: 'Task', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', awaitingInput: true, conversationId: 'a', createdAt: 1, updatedAt: 1 })
    const idle = snapshot([chat('a')], { tasks: { t: task } })
    expect(deriveCompanionState(idle).state).toBe('awaiting_input')
    expect(deriveCompanionState({ ...idle, conversations: { a: chat('a'), b: chat('b', { chat: { turn: 'running' } }) } }).state).toBe('thinking')
    expect(deriveCompanionState({ ...idle, tasks: { t: { ...task, awaitingInput: false, status: 'review' } } })).toMatchObject({ state: 'completed', sessions: [expect.objectContaining({ isTask: true, state: 'completed', target: { kind: 'task', id: 't' } })] })
  })
  it('ignores stale live failures after recovery or while waiting', () => {
    const workFailure = { id: 'failure', conversationId: 'a', kind: 'turn' as const }
    expect(deriveCompanionState(snapshot([chat('a')], { workFailure }))).toMatchObject({ state: 'failed', failedCount: 1, sessions: [{ state: 'failed' }] })
    const recovered: Conversation[] = [
      chat('a', { chat: { turn: 'running' } }),
      chat('a', { lastTurn: { stageId: 'stage', id: 'turn', state: 'completed' } }),
      chat('a', { chat: { turn: 'awaiting', request } })
    ]
    expect(recovered.map((c) => deriveCompanionState(snapshot([c], { workFailure })).state)).toEqual(['thinking', 'idle', 'awaiting_approval'])
    for (const c of recovered) {
      const result = deriveCompanionState(snapshot([c], { workFailure }))
      expect(result.failedCount).toBe(0)
      expect(result.sessions[0]?.state).not.toBe('failed')
    }
    for (const conversations of [[], [chat('a', { archivedAt: 2 })], [chat('a', { helperOf: 'parent' })]]) {
      expect(deriveCompanionState(snapshot(conversations, { workFailure }))).toMatchObject({ state: 'idle', failedCount: 0 })
    }
  })
  it.each(['done', 'abandoned'] as const)('ignores awaitingInput on a %s task', (status) => {
    const task = Task.parse({ id: 't', title: 'Task', details: '', status, repos: [], dependsOn: [], agent: 'claude', awaitingInput: true, conversationId: 'a', createdAt: 1, updatedAt: 1 })
    expect(deriveCompanionState(snapshot([chat('a', { taskId: 't' })], { tasks: { t: task } }))).toMatchObject({ state: 'idle', waitingCount: 0, sessions: [{ state: 'idle' }] })
    expect(deriveCompanionState(snapshot([], { tasks: { t: task } }))).toMatchObject({ state: 'idle', waitingCount: 0 })
  })
  it('recognizes multiple agents, delegation and a running squad including an idle leader', () => {
    const running = chat('a', { chat: { turn: 'running' } })
    expect(deriveCompanionState(snapshot([running, chat('b', { chat: { turn: 'running' } })]))).toMatchObject({ state: 'collaborating', activeCount: 2, collaboratingCount: 2 })
    expect(deriveCompanionState(snapshot([chat('delegate', { chat: { turn: 'idle' }, delegation: { open: 1, awaiting: 0, writing: false } })]))).toMatchObject({ state: 'collaborating', activeCount: 1, collaboratingCount: 1, sessions: [{ state: 'collaborating' }] })
    expect(deriveCompanionState(snapshot([chat(id(5))], { squadRuns: { [run.id]: run } }))).toMatchObject({ state: 'collaborating', activeCount: 1, sessions: [{ isSquad: true, squadName: 'Team', state: 'collaborating' }] })
  })
  it('sorts by priority then newest activity and includes at most four recent idle parents', () => {
    const result = deriveCompanionState(snapshot([
      chat('idle', { updatedAt: 99 }), chat('done', { updatedAt: 90 }), chat('run', { chat: { turn: 'running' } }),
      chat('fail', { sessionId: null, lastExit: { code: 1, at: 2 } }),
      chat('old-question', { chat: { turn: 'awaiting' } }), chat('new-question', { chat: { turn: 'awaiting' }, updatedAt: 5 }),
      chat('child', { parentConversationId: 'parent' }), chat('archived', { archivedAt: 1, chat: { turn: 'running' } }),
      chat('helper', { helperOf: 'parent', chat: { turn: 'running' } })
    ], { unseen: { done: true } }))
    expect(result.sessions.map((e) => e.conversationId)).toEqual(['new-question', 'old-question', 'run', 'fail', 'done', 'idle'])
    expect(deriveCompanionState(snapshot(Array.from({ length: 10 }, (_, i) => chat(String(i), { updatedAt: i })))).sessions.map((e) => e.conversationId)).toEqual(['9', '8', '7', '6'])
  })
  it('uses the saved profile name and project from real Core data', () => {
    const profile = AgentProfile.parse({ id: id(9), name: 'Architect', agent: 'claude', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const result = deriveCompanionState(snapshot([chat('a', { profile, projectPaths: ['D:/project'] })]))
    expect(result.sessions[0]).toMatchObject({ agentName: 'Architect', profileId: profile.id, projectPath: 'D:/project', projectName: 'project' })
  })
  it('ignores non-zero exits and workFailure on done/abandoned tasks and exited stale questions', () => {
    for (const status of ['done', 'abandoned'] as const) {
      const task = Task.parse({ id: 't', title: 'Task', details: '', status, repos: [], dependsOn: [], agent: 'claude', conversationId: 'a', createdAt: 1, updatedAt: 1 })
      const exited = chat('a', { taskId: 't', sessionId: null, lastExit: { code: 137, at: 5 } })
      const workFailure = { id: 'wf', conversationId: 'a', kind: 'turn' as const }
      expect(deriveCompanionState(snapshot([exited], { tasks: { t: task }, unseen: { a: true }, workFailure }))).toMatchObject({
        state: 'idle', failedCount: 0, unreadCount: 0
      })
    }
    const staleQuestion = chat('q', { sessionId: null, chat: { turn: 'idle', request: { ...request, kind: 'question', async: true } } })
    expect(deriveCompanionState(snapshot([staleQuestion]))).toMatchObject({ state: 'idle', waitingCount: 0, sessions: [{ state: 'idle', pendingCount: 0 }] })
  })
  it('excludes discussions, channels, routines, subagent crashes and redundant squad member rows', () => {
    const subagentCrash = chat('sub', { parentConversationId: 'parent', sessionId: null, lastExit: { code: 1, at: 3 } })
    const discussion = chat('disc', { discussionId: id(10), chat: { turn: 'running' } })
    const routine = chat('rt', { routineId: id(11), chat: { turn: 'running' } })
    const channel = chat('ch', { channel: { platform: 'slack', channelId: 'C1', asker: 'alice', place: '#general' }, chat: { turn: 'running' } })
    expect(deriveCompanionState(snapshot([subagentCrash, discussion, routine, channel]))).toMatchObject({ state: 'idle', failedCount: 0, activeCount: 0, sessions: [] })

    const squadTask = Task.parse({ id: 'task', title: 'Release', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', squadId: squad.id, conversationId: id(5), createdAt: 1, updatedAt: 1 })
    const leader = chat(id(5), { taskId: 'task', squadRunId: run.id, title: 'Lead' })
    const devIdle = chat('dev1', { squadRunId: run.id, title: 'Dev', sessionId: null, lastExit: { code: 1, at: 2 } })
    const devAsking = chat('dev2', { squadRunId: run.id, title: 'Reviewer', chat: { turn: 'awaiting', request } })
    const withoutAsking = deriveCompanionState(snapshot([leader, devIdle], { tasks: { task: squadTask }, squadRuns: { [run.id]: run } }))
    expect(withoutAsking).toMatchObject({ state: 'collaborating', failedCount: 0 })
    expect(withoutAsking.sessions.map((s) => s.conversationId)).toEqual([id(5)])

    const withAsking = deriveCompanionState(snapshot([leader, devIdle, devAsking], { tasks: { task: squadTask }, squadRuns: { [run.id]: run } }))
    expect(withAsking.state).toBe('awaiting_approval')
    expect(withAsking.sessions.map((s) => s.title)).toEqual(['Release · Reviewer', 'Release'])
  })
  it('honors explicit null miniEdge from geometry and caps in-app overlay height to viewport space', () => {
    expect(resolveEffectiveMiniEdge(null, 'right')).toBe('right')
    expect(resolveEffectiveMiniEdge({ miniEdge: null }, 'right')).toBeNull()
    expect(resolveEffectiveMiniEdge({ miniEdge: 'left' }, null)).toBe('left')

    // Mid-screen pet on an 800px viewport: 430px permission card must fit within available space without top clipping.
    const mid = computeInAppOverlayBounds({ x: 300, y: 430 }, 80, 380, 430, { width: 1280, height: 800 })
    expect(mid.top).toBe(442)
    expect(mid.maxHeight).toBe(346)
    expect((mid.top ?? 0) + mid.maxHeight).toBeLessThanOrEqual(800 - 12)

    const lower = computeInAppOverlayBounds({ x: 300, y: 480 }, 80, 380, 430, { width: 1280, height: 800 })
    expect(lower.bottom).toBe(412)
    expect(lower.maxHeight).toBe(376)
    expect(800 - (lower.bottom ?? 0) - lower.maxHeight).toBeGreaterThanOrEqual(12)
  })
})
