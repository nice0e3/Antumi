import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, Squad, SquadRun, Task, createRpcClient, startModes, type Conversation, type RpcConnection } from '@antumi/protocol'
import { actionableItems, attentionCount, noticesBetween } from './attention'
import { openAttentionItem, openConversationTarget, selectSquad, useCore } from './core-store'
import { defaultAddedMember, defaultSquadMembers, fallbackWithoutSeat, readOnlySeat, rememberSquadMode, resolveSquadMembers, saveSquad, squadMemberModes, squadReadOnlyIssueText, squadSeatIssues, teamMemberModes } from './squads'
import { getLocale, setLocale } from './i18n'
import { reasonText } from './labels'
import { SquadLaunchDialog, launchSquadTask } from './components/SquadLaunchDialog'
import { usePreferences } from './preferences'
import { SquadsEntry, SquadsView } from './components/Squads'
import { useConfirmDialog } from './confirm-dialog'
import { grantBypass, SquadWorkPanel } from './components/SquadWorkPanel'
import { squadMemberModeSwitchable } from './components/ChatOptionsBar'

vi.mock('./core-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./core-store')>()
  return { ...actual, useSquadsSupported: () => actual.useCore.getState().rpc?.features.includes('squads') ?? false, useSquadMemberModesSupported: () => actual.useCore.getState().rpc?.features.includes('squad-member-modes') ?? false, useCore: Object.assign((selector: (state: import('./core-store').CoreState) => unknown) => selector(actual.useCore.getState()), actual.useCore) }
})

vi.mock('./components/ChatMarkdown', () => ({ ChatMarkdown: ({ text }: { text: string }) => createElement('p', null, text) }))

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const squad = Squad.parse({ id: id(5), name: 'Delivery', leaderId: id(1), archivedAt: null, createdAt: 0, updatedAt: 0, members: [
  { id: id(1), name: 'Lead', agent: 'claude', capability: 'readOnly' }, { id: id(2), name: 'Build', agent: 'codex', capability: 'develop', role: 'implement and test' }
] })
const run = SquadRun.parse({ id: id(6), taskId: 'task', squad, leaderConversationId: id(7), state: 'running', permissionMode: 'ask', allowBypass: false, summary: null, createdAt: 0, updatedAt: 0, works: [
  { id: id(8), memberId: id(2), conversationId: id(9), instruction: 'Implement export', capability: 'develop', state: 'awaiting', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 }
] })
const task = Task.parse({ id: 'task', title: 'Export', details: '', status: 'running', agent: 'claude', squadId: squad.id, repos: [], dependsOn: [], conversationId: id(7), awaitingInput: true, createdAt: 0, updatedAt: 0 })
const conversation: Conversation = { id: id(9), title: 'Build', titleLocked: true, agent: 'codex', workspacePath: '/wt', projectPaths: ['/wt'], managedWorkspace: false, sessionId: 'worker', createdAt: 0, updatedAt: 0, squadRunId: run.id, chat: { turn: 'awaiting', request: { kind: 'approval', requestId: 'approve', title: 'Run tests', tool: 'shell', open: 1, decisions: ['allow', 'deny'] } } }

const labels = { leader: 'Lead', leaderRole: 'Coordinate', developer: 'Build', developerRole: 'Implement', reviewer: 'Review', reviewerRole: 'Verify' }
const members = (installed: Parameters<typeof defaultSquadMembers>[0]) => {
  let next = 0
  return defaultSquadMembers(installed, () => null, labels, () => id(++next))
}
const linkedRole = AgentProfile.parse({ id: id(10), name: 'Linked role', agent: 'gemini', model: 'flash', effort: 'high', modelProvider: 'gateway', capability: 'develop',
  archivedAt: null, createdAt: 0, updatedAt: 0 })

beforeEach(() => useCore.setState(useCore.getInitialState(), true))
describe('squad member settings', () => {
  it('prefills the lead and reviewer with read-only engines and preserves the first installed developer', () => {
    expect(members(['gemini', 'codex', 'codebuddy', 'antigravity']).map(({ agent, capability }) => [agent, capability])).toEqual([
      ['codex', 'readOnly'], ['gemini', 'develop'], ['antigravity', 'readOnly']
    ])
    expect(members(['kimi']).map(({ agent }) => agent)).toEqual(['claude', 'kimi', 'claude'])
    expect(members([]).map(({ agent }) => agent)).toEqual(['claude', 'claude', 'claude'])
    const remembered = defaultSquadMembers(['gemini', 'codex'], (agent) => agent === 'codex' ? 'gateway' : null, labels)
    expect(remembered.map(({ agent, modelProvider }) => [agent, modelProvider])).toEqual([['codex', 'gateway'], ['gemini', null], ['codex', 'gateway']])
  })

  it('adds a read-only member when supported and a developer otherwise', () => {
    const add = (installed: Parameters<typeof defaultAddedMember>[0]) => defaultAddedMember(installed, () => null, 'Extra', () => id(6))
    expect(add(['codebuddy', 'antigravity'])).toMatchObject({ id: id(6), name: 'Extra', agent: 'antigravity', capability: 'readOnly' })
    expect(add(['gemini', 'kimi'])).toMatchObject({ agent: 'gemini', capability: 'develop' })
    expect(add([])).toMatchObject({ agent: 'claude', capability: 'develop' })
  })

  it('overlays linked role runtime fields while preserving squad member names and capabilities', () => {
    const linked = members(['claude']).map((member) => ({ ...member, profileId: member.capability === 'readOnly' ? linkedRole.id : id(11) }))
    const resolved = resolveSquadMembers(linked, { [linkedRole.id]: linkedRole })
    expect(resolved[0]).toMatchObject({ name: 'Lead', agent: linkedRole.agent, model: 'flash', effort: 'high', modelProvider: 'gateway', capability: 'readOnly' })
    expect(resolved[1]).toBe(linked[1])
    expect(resolved[2]).toMatchObject({ name: 'Review', agent: linkedRole.agent, model: 'flash', effort: 'high', capability: 'readOnly' })
  })

  it('reports a fallback agent the team has no seat for', () => {
    const fallback = AgentProfile.parse({ id: id(12), name: 'Fallback', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 0, updatedAt: 0 })
    const withFallback = AgentProfile.parse({ id: id(13), name: 'Worker', agent: 'claude', capability: 'develop', fallbackProfileId: fallback.id, archivedAt: null, createdAt: 0, updatedAt: 0 })
    expect(fallbackWithoutSeat(squad.members, withFallback)).toBe(true)
    // A team carrying the fallback agent as a member is where the third round lands.
    expect(fallbackWithoutSeat([...squad.members, { ...squad.members[1]!, id: id(14), profileId: fallback.id }], withFallback)).toBe(false)
    expect(fallbackWithoutSeat(squad.members, withFallback === null ? null : AgentProfile.parse({ ...withFallback, fallbackProfileId: null }))).toBe(false)
  })

  it('formats member guidance in Chinese and English', () => {
    const previous = getLocale()
    try {
      const issue = { memberId: id(3), memberName: 'Review', agent: 'gemini' } as const
      setLocale('zh-CN')
      expect(squadReadOnlyIssueText(issue)).toContain('只读成员「Review」使用的 Gemini CLI')
      setLocale('en')
      expect(squadReadOnlyIssueText(issue)).toContain('Read-only member Review uses Gemini CLI')
    } finally { setLocale(previous) }
  })
})

describe('squad read-only warnings', () => {
  it('tells why an older backend refuses a developing leader or a team without a developer', () => {
    expect(reasonText('squad-leader-read-only', '队长必须是只读成员')).toContain('后端版本较旧')
    expect(reasonText('squad-developer-required', '至少需要一名开发成员')).toContain('后端版本较旧')
  })

  const pending = Task.parse({ ...task, status: 'pending', conversationId: null, repos: [{ path: '/project', branch: null, worktreePath: null }] })
  const renderLaunch = () => renderToStaticMarkup(createElement(SquadLaunchDialog, { task: pending, onSingle: () => {} }))
  const renderOverview = () => renderToStaticMarkup(createElement(SquadsView))
  const submit = (html: string) => html.match(/<button type="submit"[^>]*>/)?.[0]

  beforeEach(() => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['squads', 'squad-leader-planning'], close() {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, tasks: { [pending.id]: pending }, selectedSquadId: squad.id })
  })

  it('offers execution without another planning round when retrying an approved team plan', () => {
    const retry = Task.parse({ ...pending, squadId: squad.id, conversationId: id(7), plan: {
      markdown: '# Ready', agent: 'claude', stageId: id(11), requestId: 'leader-plan', approved: true, createdAt: 1
    } })
    useCore.setState({ squads: { [squad.id]: squad }, squadPlan: null })
    const launch = renderToStaticMarkup(createElement(SquadLaunchDialog, { task: retry, onSingle: () => {} }))
    expect(launch).not.toContain('name="squad-launch-way"')
    expect(submit(launch)).toBeDefined()
    expect(submit(launch)).not.toContain('disabled')
  })

  it('lets a leader on an agent without read-only mode lead', () => {
    useCore.setState({ squads: { [squad.id]: { ...squad, members: members(['claude']).map((member) => member.id === id(1) ? { ...member, agent: linkedRole.agent } : member) } } })
    expect(renderLaunch()).not.toContain('不支持只读模式')
    expect(renderOverview()).not.toContain('不支持只读')
  })

  it.each([[id(3), '只读成员「Review」']] as const)('blocks a legacy read-only assignment in the launch dialog and team overview', (memberId, label) => {
    const saved = { ...squad, members: members(['claude']).map((member) => member.id === memberId ? { ...member, agent: linkedRole.agent } : member) }
    useCore.setState({ squads: { [squad.id]: saved }, error: 'Earlier error' })
    const launch = renderLaunch()
    const overview = renderOverview()
    const message = label + '使用的 Gemini CLI 不支持只读模式'
    expect(launch).toContain(message)
    expect(launch).toContain('>去修改团队</button>')
    expect(launch).not.toContain('Earlier error')
    expect(submit(launch)).toContain('disabled')
    expect(overview).toContain(message)
    expect(overview).toContain('data-kind="error">不支持只读</span>')
  })

  it('blocks when an assigned read-only member is now linked to an unsupported developer role', () => {
    const saved = { ...squad, members: members(['claude']).map((member) => member.id === id(3) ? { ...member, profileId: linkedRole.id } : member) }
    useCore.setState({ squads: { [squad.id]: saved }, agentProfiles: { [linkedRole.id]: linkedRole } })
    const launch = renderLaunch()
    expect(launch).toContain('只读成员「Review」使用的 Gemini CLI 不支持只读模式')
    expect(submit(launch)).toContain('disabled')
  })

  it.each([
    { backend: 'managed-acp', version: '1.4.1', path: '/bin/agy_acp_server' },
    { backend: 'agy-cli', version: '1.5.21', path: '/bin/agy' }
  ])('starts directly when the Antigravity lead uses $backend', ({ backend, version, path }) => {
    const saved = { ...squad, members: members(['antigravity', 'claude']) }
    useCore.setState({
      squads: { [squad.id]: saved },
      environment: { checkedAt: 0, searchPath: [], checks: [{ tool: 'antigravity', status: 'ok', version, path, signedIn: true, runtime: { active: backend, available: [backend] } }] }
    })
    const launch = renderLaunch()
    const [planFirst, startDirectly] = launch.match(/<input [^>]*name="squad-launch-way"[^>]*>/g) ?? []
    expect(planFirst).toContain('disabled')
    expect(planFirst).not.toContain('checked')
    expect(startDirectly).toContain('checked')
    expect(launch).not.toContain('（推荐）')
    expect(launch).toContain('当前队长不支持团队计划审批')
    expect(launch).toContain('开始团队开发</button>')
    expect(submit(launch)).toBe('<button type="submit" class="button primary">')
    expect(renderOverview()).not.toContain('data-kind="error"')
  })

  it('allows launch with Gemini assigned development and testing', () => {
    const saved = { ...squad, members: members(['gemini', 'claude']) }
    useCore.setState({ squads: { [squad.id]: saved } })
    const launch = renderLaunch()
    expect(launch).not.toContain('不支持只读')
    expect(launch).not.toContain('去修改团队')
    expect(submit(launch)).toBe('<button type="submit" class="button primary">')
    expect(renderOverview()).not.toContain('data-kind="error"')
  })
})

describe('development squad user paths', () => {
  it('waits for successful creation before opening the saved squad', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['squads'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, settingsOpen: true, section: 'tasks' })
    const saving = saveSquad(squad)
    expect(useCore.getState().section).toBe('tasks')
    expect(sent[0]?.method).toBe('squads.create')
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: squad }))
    await saving
    expect(useCore.getState()).toMatchObject({ section: 'squads', selectedSquadId: squad.id, settingsOpen: false, squads: { [squad.id]: squad } })
  })
  it('shows a dedicated management section, editable roles and member work access', () => {
    const client = createRpcClient(() => {})
    const rpc: RpcConnection = { ...client, features: ['squads'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, squads: { [squad.id]: squad } })
    selectSquad(null)
    // The sidebar holds an entry only; the squads are listed on their page.
    const sidebar = renderToStaticMarkup(createElement(SquadsEntry))
    expect(sidebar).toContain('<span class="sidebar-navigation-label">团队</span>')
    expect(sidebar).not.toContain('Delivery')
    const list = renderToStaticMarkup(createElement(SquadsView))
    expect(list).toContain('Delivery')
    // A card a squad, its leader first and marked, and a card to start another.
    expect(list).toContain('data-lead="true" title="Lead · Claude Code')
    expect(list).toContain('新建团队')
    selectSquad(squad.id)
    const overview = renderToStaticMarkup(createElement(SquadsView))
    expect(overview).toContain('data-kind="leader">队长</span>')
    expect(overview).toContain('可修改')
    expect(overview).toContain('implement and test')
    expect(overview).toContain('编辑')
    const panel = renderToStaticMarkup(createElement(SquadWorkPanel, { runs: [run], onConversation: () => {} }))
    expect(panel).toContain('等你回答')
    expect(panel).toContain('看会话')
    expect(panel).toContain('Implement export')
  })

  it('marks a lead that writes code as one that builds too', () => {
    // Nothing fences a lead, so its seat tag is the only place the user sees that it implements.
    const building = Squad.parse({ ...squad, members: squad.members.map((member) => member.id === squad.leaderId ? { ...member, capability: 'develop' } : member) })
    useCore.setState({ squads: { [building.id]: building }, selectedSquadId: building.id })
    expect(renderToStaticMarkup(createElement(SquadsView))).toContain('data-kind="leader">队长 · 也动手</span>')
  })

  it('shows a piece the lead took over as taken over, with the reason it gives', () => {
    const taken = SquadRun.parse({ ...run, works: [{ ...run.works[0]!, state: 'failed', error: '队长接手实现：这一项要的就是勒索软件本体', delivered: true, takenOver: true }] })
    const panel = renderToStaticMarkup(createElement(SquadWorkPanel, { runs: [taken], onConversation: () => {} }))
    expect(panel).toContain('队长接手')
    expect(panel).not.toContain('✕ 失败')
  })

  it('only offers an explicit grant for a live run advertised by core', () => {
    const panel = (entry: SquadRun) => renderToStaticMarkup(createElement(SquadWorkPanel, { runs: [entry], onConversation: () => {} }))
    expect(panel(run)).not.toContain('本次全部放行')
    for (const state of ['running', 'paused'] as const) expect(panel({ ...run, state, canGrantBypass: true })).toContain('本次全部放行')
    expect(panel({ ...run, state: 'review', canGrantBypass: true })).not.toContain('本次全部放行')
  })

  it.each([
    ['danger-full-access', '完全权限'], ['workspace-write', '工作区内修改'], ['read-only', '仅可查看'],
    ['auto', '自动审查'], ['plan', '规划']
  ] as const)('labels DeepSeek Harness mode %s from the run and the live conversation', (permissionMode, label) => {
    const team = Squad.parse({ ...squad, members: squad.members.map((member) => member.id === id(2) ? { ...member, agent: 'dsh' } : member) })
    const panel = (mode: typeof permissionMode) => renderToStaticMarkup(createElement(SquadWorkPanel, {
      runs: [{ ...run, squad: team, allowBypass: true, memberModes: { [id(2)]: mode } }], onConversation: () => {}
    }))
    expect(panel(permissionMode)).toContain('Build · ' + label)
    expect(panel(permissionMode)).toContain('Lead · 逐项确认')
    useCore.setState({ conversations: { [conversation.id]: { ...conversation, agent: 'dsh', chatOptions: { permissionMode, model: null, effort: null } } } })
    expect(panel(permissionMode === 'auto' ? 'plan' : 'auto')).toContain('Build · ' + label)
  })

  it.each([
    ['dsh', '完全权限'], ['hermes', '不询问'], ['kiro', '自动执行']
  ] as const)('shows the mode a paused %s leader will resume in without a live session', (agent, label) => {
    const team = Squad.parse({ ...squad, members: squad.members.map((member) => member.id === squad.leaderId ? { ...member, agent } : member) })
    const panel = renderToStaticMarkup(createElement(SquadWorkPanel, {
      runs: [{ ...run, squad: team, state: 'paused', allowBypass: true, permissionMode: 'bypass' }], onConversation: () => {}
    }))
    expect(panel).toContain('Lead · ' + label)
  })

  it('only sends the run id after the user confirms the grant', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['squads'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc })
    const entry = { ...run, canGrantBypass: true }
    const cancelled = grantBypass(entry)
    useConfirmDialog.getState().asking!.answer(false)
    await cancelled
    expect(sent).toHaveLength(0)
    const approved = grantBypass(entry)
    expect(useConfirmDialog.getState().asking?.message).toContain(squad.name)
    useConfirmDialog.getState().asking!.answer(true)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ method: 'squads.grantBypass', params: { id: run.id } })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...run, allowBypass: true, permissionMode: 'bypass' } }))
    await approved
  })

  it('offers model changes for the lead and members of a live run only on a supporting core', () => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['squads'], close() {}, closed: new Promise(() => {}) }
    const panel = (state: SquadRun['state']) => renderToStaticMarkup(createElement(SquadWorkPanel, { runs: [{ ...run, state }], onConversation: () => {} }))
    useCore.setState({ rpc })
    expect(panel('running')).not.toContain('更换模型')
    useCore.setState({ rpc: { ...rpc, features: ['squads', 'squad-member-model-switch'] } })
    expect(panel('running')).toContain('为Lead更换本任务使用的模型')
    expect(panel('paused')).toContain('为Build更换本任务使用的模型')
    expect(panel('review')).not.toContain('更换模型')
    expect(panel('cancelled')).not.toContain('更换模型')
  })
  it('shows agentDefaultModels for unpicked squad run members on own account and isolates providers', () => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['squads', 'squad-member-model-switch'], close: () => {}, closed: new Promise(() => {}) }
    const routedSquad = Squad.parse({
      ...squad,
      members: [
        { id: id(1), name: 'Lead', agent: 'claude', capability: 'readOnly' },
        { id: id(2), name: 'Build', agent: 'codex', capability: 'develop', role: 'implement and test', modelProvider: 'gw' }
      ]
    })
    useCore.setState({
      rpc,
      chatSettings: {
        promptSuggestions: true,
        agentDefaultModels: {
          claude: { model: 'opus', effort: 'high' },
          codex: { model: 'gpt-6.3-astra', effort: 'low' }
        }
      }
    })
    const html = renderToStaticMarkup(createElement(SquadWorkPanel, { runs: [{ ...run, squad: routedSquad }], onConversation: () => {} }))
    expect(html).toContain('opus · 高')
    expect(html).not.toContain('gpt-6.3-astra')
  })
  it('routes member approvals to the task and opens the exact member conversation', () => {
    const snapshot = { tasks: { [task.id]: task }, conversations: { [conversation.id]: conversation }, squadRuns: { [run.id]: run }, unseen: {} }
    const items = actionableItems(snapshot)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ target: { kind: 'task', id: task.id }, conversationId: conversation.id, primaryReason: 'awaiting' })
    expect(attentionCount(snapshot)).toBe(1)
    useCore.setState(snapshot)
    openAttentionItem(items[0]!)
    expect(useCore.getState()).toMatchObject({ section: 'tasks', selectedId: task.id, view: 'chat', taskMemberConversationId: conversation.id, taskInspectorTab: 'squad' })
    const before = { ...conversation, chat: { turn: 'running' as const } }
    expect(noticesBetween({ ...snapshot, conversations: { [conversation.id]: before } }, snapshot)).toEqual([
      { title: squad.name, body: '团队成员在等你确认或回答', target: { kind: 'conversation', id: conversation.id } }
    ])
    useCore.setState({ taskMemberConversationId: null })
    openConversationTarget(conversation.id)
    expect(useCore.getState()).toMatchObject({ selectedId: task.id, view: 'chat', taskMemberConversationId: conversation.id, taskInspectorTab: 'squad' })
  })

  it('reports a team delivery once when the team task reaches review', () => {
    const working = { ...conversation, chat: { turn: 'running' as const } }
    const settled = { ...conversation, chat: { turn: 'idle' as const } }
    const before = { tasks: { [task.id]: task }, conversations: { [conversation.id]: working }, squadRuns: { [run.id]: run }, unseen: {} }
    const intermediate = { ...before, conversations: { [conversation.id]: settled }, squadRuns: { [run.id]: { ...run, state: 'review' as const } } }
    const review = { ...intermediate, tasks: { [task.id]: { ...task, status: 'review' as const } } }
    expect(noticesBetween(before, intermediate)).toEqual([])
    expect(noticesBetween(intermediate, review, true, false)).toEqual([
      { title: squad.name, body: '已提交成果，待验收', target: { kind: 'task', id: task.id } }
    ])
    expect(noticesBetween(review, review)).toEqual([])
    expect(noticesBetween({ ...before, tasks: {} }, review)).toEqual([])
  })

  it('closes the launch modal before squads.start resolves and opens the squad tab without clobbering utility panels', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['squads', 'squad-leader-planning'], close: () => {}, closed: new Promise(() => {}) }
    const pending = Task.parse({ ...task, status: 'pending', conversationId: null, squadId: null, repos: [{ path: '/project', branch: null, worktreePath: null }] })
    useCore.setState({ rpc, tasks: { [pending.id]: pending }, squads: { [squad.id]: squad }, taskLaunchId: pending.id, squadLaunch: true, error: 'Stale error' })
    usePreferences.setState({ squadModes: {} })

    const launched = launchSquadTask({ taskId: pending.id, squadId: squad.id, mode: 'bypass', plan: null, planning: false })
    // Dialog closes and chat opens immediately while worktree setup / agent startup is still running.
    expect(useCore.getState()).toMatchObject({
      taskLaunchId: null,
      squadLaunch: false,
      squadPlan: null,
      error: null,
      section: 'tasks',
      selectedId: pending.id,
      view: 'chat',
      startingTasks: [pending.id]
    })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.method).toBe('squads.start')

    // A duplicate trigger while starting is ignored.
    expect(await launchSquadTask({ taskId: pending.id, squadId: squad.id, mode: 'bypass', plan: null, planning: false })).toBe(false)
    expect(sent).toHaveLength(1)

    // User opened the terminal to watch project setup; finishing keeps the terminal panel open.
    useCore.setState({ terminalPanelOpen: true })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...pending, status: 'running', squadId: squad.id, conversationId: id(7) } }))
    expect(await launched).toBe(true)
    expect(useCore.getState()).toMatchObject({ startingTasks: [], taskInspectorTab: 'squad', inspectorOpen: false, terminalPanelOpen: true })
    expect(usePreferences.getState().squadModes[squad.id]).toBe('bypass')
  })

  it('opens the squad inspector when squads.start resolves with no utility panel open, and falls back to detail on pre-start error', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['squads', 'squad-leader-planning'], close: () => {}, closed: new Promise(() => {}) }
    const pending = Task.parse({ ...task, status: 'pending', conversationId: null, squadId: null, repos: [{ path: '/project', branch: null, worktreePath: null }] })
    useCore.setState({ rpc, tasks: { [pending.id]: pending }, squads: { [squad.id]: squad }, taskLaunchId: pending.id, squadLaunch: true })

    const ok = launchSquadTask({ taskId: pending.id, squadId: squad.id, mode: 'acceptEdits', plan: null, planning: false })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...pending, status: 'running', squadId: squad.id, conversationId: id(7) } }))
    expect(await ok).toBe(true)
    expect(useCore.getState()).toMatchObject({ inspectorOpen: true, taskInspectorTab: 'squad', startingTasks: [] })

    // Failed pre-start returns to task detail with an app-level error and closed dialog.
    useCore.setState({ taskLaunchId: pending.id, squadLaunch: true, inspectorOpen: false, error: null })
    const failed = launchSquadTask({ taskId: pending.id, squadId: squad.id, mode: 'ask', plan: null, planning: false })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, error: { code: -32000, message: 'busy', data: { reason: 'agent-capacity' } } }))
    expect(await failed).toBe(false)
    expect(useCore.getState()).toMatchObject({ taskLaunchId: null, view: 'detail', startingTasks: [] })
    expect(useCore.getState().error).toBeTruthy()
  })

  it('preserves a newer squad permission preference switched mid-setup and respects navigating to detail before failure', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['squads'], close: () => {}, closed: new Promise(() => {}) }
    const pending = Task.parse({ ...task, status: 'pending', conversationId: null, squadId: null, repos: [{ path: '/project', branch: null, worktreePath: null }] })
    useCore.setState({ rpc, tasks: { [pending.id]: pending }, squads: { [squad.id]: squad }, taskLaunchId: pending.id, squadLaunch: true })
    usePreferences.setState({ squadModes: { [squad.id]: 'ask' } })

    const launching = launchSquadTask({ taskId: pending.id, squadId: squad.id, mode: 'bypass', plan: null, planning: false })
    // User switches the live run directly back to 'ask' (same as the previously remembered value) while setup runs.
    rememberSquadMode(squad.id, 'ask')
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...pending, status: 'running', squadId: squad.id, conversationId: id(7) } }))
    expect(await launching).toBe(true)
    expect(usePreferences.getState().squadModes[squad.id]).toBe('ask')

    // If the user switched to detail before a post-running failure arrives, do not yank them back to chat.
    const runningTask = Task.parse({ ...pending, status: 'running', squadId: squad.id, conversationId: id(7) })
    useCore.setState({ tasks: { [runningTask.id]: runningTask }, inspectorOpen: false })
    const failed = launchSquadTask({ taskId: runningTask.id, squadId: squad.id, mode: 'ask', plan: null, planning: false })
    useCore.setState({ view: 'detail' })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, error: { code: -32000, message: 'failed' } }))
    expect(await failed).toBe(false)
    expect(useCore.getState()).toMatchObject({ view: 'detail', inspectorOpen: false, startingTasks: [] })
  })
})

describe('a team seat that only reads', () => {
  const roster = { leaderId: '00000000-0000-4000-8000-000000000001', members: [
    { id: '00000000-0000-4000-8000-000000000001', name: 'Lead', agent: 'gemini' as const, capability: 'readOnly' as const, model: null, effort: null, role: '' }
  ] }
  it('takes any agent kind on a core that holds it by its instructions, and one with a read-only mode on one before', () => {
    const reader = { ...roster, leaderId: '00000000-0000-4000-8000-000000000002' }
    expect(squadSeatIssues(reader, true)).toEqual([])
    expect(squadSeatIssues(reader, false)).toMatchObject([{ agent: 'gemini' }])
    // The leader needs no read-only mode.
    expect(squadSeatIssues(roster, false)).toEqual([])
    expect(readOnlySeat('gemini', true)).toBe(true)
    expect(readOnlySeat('gemini', false)).toBe(false)
    expect(readOnlySeat('claude', false)).toBe(true)
  })
})

describe('each developer in its own mode', () => {
  const pending = Task.parse({ ...task, status: 'pending', conversationId: null, repos: [{ path: '/project', branch: null, worktreePath: null }] })
  const careful = AgentProfile.parse({ id: id(11), name: 'Careful', agent: 'claude', capability: 'develop', permissions: { mode: 'acceptEdits' }, archivedAt: null, createdAt: 0, updatedAt: 0 })
  const team = Squad.parse({ ...squad, members: [
    { id: id(1), name: 'Lead', agent: 'claude', capability: 'readOnly' },
    { id: id(2), name: 'Claude', agent: 'claude', capability: 'develop' },
    { id: id(3), name: 'Cursor', agent: 'cursor', capability: 'develop' },
    { id: id(4), name: 'Careful', agent: 'claude', capability: 'develop', profileId: careful.id, permissionMode: 'bypass' }
  ] })

  it('settles each as core does: the saved agent\'s mode, else its own, else the one its agent asks least in', () => {
    expect(squadMemberModes(team, { [careful.id]: careful }, () => null, () => false).map(({ member, mode }) => [member.name, mode])).toEqual([
      ['Claude', 'bypass'], ['Cursor', 'bypass'], ['Careful', 'acceptEdits']
    ])
  })

  it('offers a DSH developer its native presets in the common names a team member mode uses', () => {
    expect(teamMemberModes('dsh', startModes('dsh', undefined))).toEqual(['ask', 'bypass'])
  })

  it('shows each developer\'s mode in place of the team\'s picker on a core that has them, and names none on start', () => {
    const sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['squads', 'squad-member-modes'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, tasks: { [pending.id]: pending }, squads: { [team.id]: team }, agentProfiles: { [careful.id]: careful } })
    const launch = renderToStaticMarkup(createElement(SquadLaunchDialog, { task: pending, onSingle: () => {} }))
    expect(launch).toContain('Claude 全部放行 · Cursor 全部放行 · Careful 自动接受编辑')
    expect(launch).toContain('>去修改团队</button>')
    expect(launch).not.toContain('aria-label="开发权限：')
    void launchSquadTask({ taskId: pending.id, squadId: team.id, mode: null, plan: null, planning: false })
    expect(sent[0]).toMatchObject({ method: 'squads.start', params: { id: pending.id, squadId: team.id, allowBypass: true } })
    expect(sent[0]?.params).not.toHaveProperty('permissionMode')
  })

  it('keeps the team\'s picker on a core without them', () => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['squads'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, tasks: { [pending.id]: pending }, squads: { [team.id]: team }, agentProfiles: { [careful.id]: careful } })
    const launch = renderToStaticMarkup(createElement(SquadLaunchDialog, { task: pending, onSingle: () => {} }))
    expect(launch).toContain('aria-label="开发权限：')
    expect(launch).not.toContain('Cursor 逐项确认')
  })

  it('lets the mode of a running member\'s conversation be switched, unless it is a delegate or fenced to read', () => {
    expect(squadMemberModeSwitchable({ squadRunId: run.id })).toBe(true)
    expect(squadMemberModeSwitchable({ squadRunId: run.id, workspaceReadOnly: true, readOnlyByInstruction: true })).toBe(true)
    expect(squadMemberModeSwitchable({ squadRunId: run.id, workspaceReadOnly: true })).toBe(false)
    expect(squadMemberModeSwitchable({ squadRunId: null, parentConversationId: id(9) })).toBe(false)
    expect(squadMemberModeSwitchable({})).toBe(false)
  })
})
