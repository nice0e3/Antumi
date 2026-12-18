import { beforeAll, describe, expect, it } from 'vitest'
import type { AgentProfile as ProtocolProfile, AgentWork, Conversation as ProtocolConversation, ScheduledRun } from '@antumi/protocol'
import { activityText, agentActivity, agentLine, agentModeName, conversationProfile, homeOf, listedAgents, parseAgentProfile, parseAgentProfiles } from '../entry/src/main/ets/model/agents'
import { entryTarget, handedOutKey, parseAgentWork, workEmpty, workSections } from '../entry/src/main/ets/model/agent-work'
import { parseConversation } from '../entry/src/main/ets/model/conversation'
import type { Conversation } from '../entry/src/main/ets/model/conversation'
import { parseRoutine, parseRoutineRuns, parseRoutines, routinesOf, runError, runHasDetail, runStatus, runStatusLabel, runTime, runTone, runUnderWay } from '../entry/src/main/ets/model/routines'
import { useResourceWords } from './words'

// The rules the 智能体 tab, a saved agent's page and a routine's page read by, as the Android app's
// handed-out.ts, agent-activity.ts, agent-work.ts and routines.ts.

const AGENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const HOME = '33333333-3333-4333-8333-333333333333'

function profile(change: Partial<ProtocolProfile> = {}): ProtocolProfile {
  return {
    id: AGENT, name: '代码审查员', description: '审查改动，指出问题和风险。', instructions: '', agent: 'claude', model: null, effort: null, modelProvider: null,
    capability: 'readOnly', delegationMode: null, skills: null, mcpServers: null, callableProfiles: [], callableSquads: [], audience: 'user',
    archivedAt: null, createdAt: 1, updatedAt: 2, homeConversationId: HOME, ...change
  }
}

function conversation(change: Partial<ProtocolConversation> = {}): Conversation {
  const raw: ProtocolConversation = {
    id: HOME, title: '常驻', titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: ['/w'], managedWorkspace: false,
    sessionId: 's', createdAt: 1, updatedAt: 5, chat: { turn: 'idle' }, workspaceReadOnly: true,
    profile: profile(), ...change
  }
  const parsed = parseConversation(JSON.parse(JSON.stringify(raw)))
  if (parsed === null) throw new Error('unreadable')
  return parsed
}

const read = (value: ProtocolProfile) => {
  const parsed = parseAgentProfile(JSON.parse(JSON.stringify(value)))
  if (parsed === null) throw new Error('unreadable')
  return parsed
}

describe('saved agents on the phone', () => {
  beforeAll(() => useResourceWords())

  it('lists its own agents by name, not archived ones nor those only on chat platforms, and skips what it cannot read', () => {
    const list = parseAgentProfiles(JSON.parse(JSON.stringify([
      profile({ id: OTHER, name: '文档助手' }), profile(), profile({ id: HOME, name: '归档的', archivedAt: 3 }),
      profile({ id: '44444444-4444-4444-8444-444444444444', name: '群里的', audience: 'channels' }),
      { id: 'x', agent: 'claude' }, 'junk',
      // An agent kind a newer core added still lists.
      { ...profile({ id: '55555555-5555-4555-8555-555555555555', name: '新来的' }), agent: 'future-agent', avatar: { mascot: 'bear', color: 'mint' }, permissions: { mode: 'auto' } }
    ])))
    expect(list.map((each) => each.name)).toEqual(['文档助手', '代码审查员', '归档的', '群里的', '新来的'])
    expect(listedAgents(list).map((each) => each.name)).toEqual(['代码审查员', '文档助手', '新来的'].sort((a, b) => a.localeCompare(b)))
    const fresh = list[4]
    expect(fresh).toMatchObject({ agent: 'future-agent', avatar: { mascot: 'bear', color: 'mint' }, mode: 'auto' })
    expect(read(profile({ delegationMode: 'acceptEdits' })).mode).toBe('acceptEdits')
    expect(agentModeName('acceptEdits')).toBe('自动改文件')
    expect(agentModeName('someday')).toBe('someday')
  })

  it('finds its home conversation only while it is still its home', () => {
    const agent = read(profile())
    const held = (each: Conversation) => new Map([[each.id, each]])
    expect(homeOf(agent, held(conversation()))?.id).toBe(HOME)
    // Archived, on another agent, developing where the agent reads, or reading only references: not its home.
    expect(homeOf(agent, held(conversation({ archivedAt: 9 })))).toBeNull()
    expect(homeOf(agent, held(conversation({ agent: 'codex' })))).toBeNull()
    expect(homeOf(agent, held(conversation({ workspaceReadOnly: false })))).toBeNull()
    expect(homeOf(agent, held(conversation({ projectPaths: [], referencePaths: ['/docs'] })))).toBeNull()
    expect(homeOf(read(profile({ capability: 'develop' })), held(conversation({ workspaceReadOnly: false })))?.id).toBe(HOME)
    expect(homeOf(read(profile({ homeConversationId: null })), held(conversation()))).toBeNull()
  })

  it('shows the face of the saved agent a conversation runs as, once the phone holds it', () => {
    const agents = [read(profile())]
    expect(conversationProfile(conversation(), agents)?.id).toBe(AGENT)
    expect(conversationProfile(conversation(), null)).toBeNull()
    expect(conversationProfile(conversation({ profile: profile({ id: OTHER }) }), agents)).toBeNull()
    expect(conversationProfile(conversation({ profile: undefined }), agents)).toBeNull()
  })

  it('says what an agent is doing from the conversations the phone holds', () => {
    const agent = read(profile())
    expect(agentActivity(AGENT, [])).toBeNull()
    expect(agentLine(agent, null, 'Claude Code')).toBe('审查改动，指出问题和风险。')
    expect(agentLine(read(profile({ description: ' ' })), null, 'Claude Code')).toBe('Claude Code')
    const idle = agentActivity(AGENT, [conversation(), conversation({ id: OTHER, profile: undefined, chat: { turn: 'running' } })])
    expect(idle).toMatchObject({ status: 'idle', at: 5 })
    expect(activityText(idle!)).toBe('空闲')
    const running = agentActivity(AGENT, [conversation({ chat: { turn: 'running', doing: { tool: null, title: '读 diff' } }, updatedAt: 7 })])
    expect(activityText(running!)).toBe('工作中 · 读 diff')
    const asking = conversation({ chat: { turn: 'awaiting', request: { requestId: 'r', kind: 'approval', tool: 'Bash', title: 'npm test', decisions: ['allow', 'deny'], open: 1 } } })
    expect(activityText(agentActivity(AGENT, [asking, conversation({ id: OTHER, chat: { turn: 'running' } })])!)).toBe('等你确认 · npm test')
    expect(activityText(agentActivity(AGENT, [asking, { ...asking, id: OTHER }])!)).toBe('2 处在等你')
  })

  it('groups its work as the Android app does, what waits first, and opens each piece', () => {
    const work: AgentWork = {
      tasks: [
        { id: 't1', title: '修登录', status: 'running', awaitingInput: false, via: 'assigned', updatedAt: 3 },
        { id: 't2', title: '补测试', status: 'review', awaitingInput: false, via: 'assigned', updatedAt: 4 },
        { id: 't3', title: '待开始', status: 'pending', awaitingInput: false, via: 'assigned', updatedAt: 2 },
        { id: 't4', title: '做完了', status: 'done', awaitingInput: false, via: 'assigned', updatedAt: 1 }
      ],
      calls: [{ id: OTHER, parentId: HOME, parentTitle: '发布', conversationId: AGENT, instruction: '看看日志', state: 'completed', updatedAt: 6 }],
      runs: [{ id: 'r1', routineId: 'q', title: '每日审查', status: 'started', outcome: 'awaiting', conversationId: HOME, at: 8 }],
      handedOut: [{ kind: 'task', id: 'h1', name: '测试工程师', title: '写用例', state: 'running', waits: 'running', parentId: HOME, parentTitle: '常驻', taskId: 't9', conversationId: null, updatedAt: 9 }]
    }
    const parsed = parseAgentWork(JSON.parse(JSON.stringify({ ...work, runs: [...work.runs, { id: 'r2', title: '新状态', status: 'later', outcome: 'whatever', at: 1 }, 'junk'] })))!
    const sections = workSections(parsed)
    expect(sections.onHands.map((each) => `${each.key}:${each.active}`)).toEqual(['task:t2:waiting', 'run:r1:waiting', 'task:t1:running', 'handedOut:task:h1:running'])
    expect(sections.tasks.map((each) => each.title)).toEqual(['待开始'])
    expect(sections.calls.map((each) => `${each.line}:${each.glyph}`)).toEqual(['已完成 · 来自「发布」:done'])
    expect(sections.runs.map((each) => `${each.title}:${each.line}`)).toEqual(['新状态:已跳过'])
    expect(sections.done.map((each) => each.title)).toEqual(['做完了'])
    expect(sections.onHands[1].line).toBe('等你处理')
    expect(sections.onHands[3].line).toBe('进行中 · 交给 测试工程师 · 来自「常驻」')
    expect(workEmpty(parsed)).toBe(false)
    expect(workEmpty(parseAgentWork({ tasks: [], calls: [], runs: [] })!)).toBe(true)
    expect(parseAgentWork(null)).toBeNull()

    const held = new Map([[HOME, conversation()]])
    expect(entryTarget(sections.onHands[0], held)).toEqual({ kind: 'task', id: 't2' })
    expect(entryTarget(sections.onHands[1], held)).toEqual({ kind: 'chat', id: HOME })
    expect(entryTarget(sections.onHands[1], new Map())).toBeNull()
    expect(entryTarget(sections.onHands[3], held)).toEqual({ kind: 'task', id: 't9' })
    // A delegated member the phone may not hold is fetched before it opens.
    expect(entryTarget(sections.calls[0], held)).toEqual({ kind: 'member', id: AGENT })

    const member = conversation({ id: OTHER, parentConversationId: HOME, chat: { turn: 'running' } })
    expect(handedOutKey([conversation(), member])).toBe(`${OTHER}:running:0:0`)
  })
})

describe('routines on the phone', () => {
  beforeAll(() => useResourceWords())

  const run = (change: Partial<ScheduledRun> = {}): ScheduledRun => ({
    id: '66666666-6666-4666-8666-666666666666', target: { kind: 'routine', routineId: '77777777-7777-4777-8777-777777777777' },
    title: '每日审查', agent: 'claude', notBefore: null, resetsAt: null, status: 'started', conversationId: null, attempts: 1, error: null,
    createdAt: new Date(2026, 11, 9, 9, 5).getTime(), settledAt: null, outcome: 'completed', ...change
  })

  it('reads the summaries, one it cannot read dropping alone, and lists an agent\'s by its id', () => {
    const routines = parseRoutines(JSON.parse(JSON.stringify([
      { id: 'a', title: '每日代码审查', enabled: true, conversationMode: 'reuse', conversationId: HOME, lastRun: run(), profileId: AGENT },
      { id: 'b', title: '周报', enabled: false, lastRun: null },
      { title: 'no id' }
    ])))!
    expect(routines.map((each) => `${each.id}:${each.conversationMode}:${each.profileId}`)).toEqual([`a:reuse:${AGENT}`, 'b:new:null'])
    expect(routinesOf(routines, AGENT).map((each) => each.id)).toEqual(['a'])
    expect(routinesOf(routines, OTHER)).toEqual([])
    expect(parseRoutines('nope')).toBeNull()
    expect(parseRoutine({ id: 'c' })?.lastRun).toBeNull()
  })

  it('words a run as the Android app does, and says when another may start', () => {
    const runs = parseRoutineRuns(JSON.parse(JSON.stringify([
      run(), run({ outcome: null }), run({ outcome: 'awaiting' }), run({ status: 'cancelled', error: 'previous-running', outcome: null }),
      run({ status: 'failed', error: 'conversation-archived', outcome: null }), run({ status: 'waiting', outcome: null, dueAt: new Date(2026, 0, 2, 18, 30).getTime() }),
      { ...run(), status: 'someday', outcome: 'odd' }
    ])))!
    expect(runs.map(runStatus)).toEqual(['completed', 'running', 'awaiting', 'skipped', 'failed', 'waiting', 'cancelled'])
    expect(runs.map(runStatusLabel)).toEqual(['已完成', '运行中', '等你处理', '上一轮未结束，已跳过', '失败', '等待运行', '已取消'])
    expect(runs.map(runTone)).toEqual(['success', 'running', 'waiting', 'muted', 'danger', 'muted', 'muted'])
    expect(runs.map(runUnderWay)).toEqual([false, true, true, false, false, false, false])
    expect(runUnderWay(null)).toBe(false)
    expect(runError(runs[3])).toBeNull()
    expect(runError(runs[4])).toBe('会话已归档，恢复后可以续跑')
    expect(runTime(runs[0])).toBe('2026年12月9日 09:05')
    expect(runTime(runs[5])).toBe('2026年1月2日 18:30')
    expect(runHasDetail(runs[0])).toBe(false)
    expect(runHasDetail(parseRoutineRuns([JSON.parse(JSON.stringify(run({ result: '一切正常' })))])![0])).toBe(true)
    expect(runHasDetail(runs[3])).toBe(false)
    expect(runHasDetail(runs[4])).toBe(true)
  })
})
