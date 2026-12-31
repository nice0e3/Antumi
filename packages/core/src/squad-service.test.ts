import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, AutoInvestigationConfig, agentDescriptor, conversationAlert, type Conversation, type Squad, type SquadRun, type SquadWork, type WorkFailureNotice } from '@antumi/protocol'
import { automaticInstructions, investigationBrief } from './investigation-brief'
import { sourceHubLaunch } from './source-hub'
import { investigationRef } from './source-investigation-service'
import { CredentialStore } from './credential-store'
import { ModelProviderStore } from './model-providers'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { gemini } from './agents/gemini/gemini-adapter'
import { STEER_TIMING } from './chat-host'
import { ProjectConfigStore } from './project-config'
import { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import { SquadService } from './squad-service'
import { SquadStore } from './squad-store'
import { TaskService } from './task-service'
import { TaskStore } from './task-store'
import { WorktreeSetup } from './worktree-setup'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
describe('squad execution', () => {
  let root: string
  let tasks: TaskStore
  let chatsStore: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let chats: ConversationService
  let service: TaskService
  let squads: SquadService
  let store: SquadStore
  let squad: Squad
  let taskId: string
  const deferSubmit = vi.fn(() => false)
  const changed: SquadRun[] = []
  const failures: WorkFailureNotice[] = []
  const summaries: Conversation[] = []
  const deliveries: { taskId: string; id: string }[] = []
  const complete = (sessionId: string, text = 'implemented and verified', failed = false) => {
    daemon.emit(sessionId, { type: 'assistant', uuid: `a-${sessionId}-${daemon.writes.length}`, message: { id: `m-${sessionId}-${daemon.writes.length}`, content: [{ type: 'text', text }] }, parent_tool_use_id: null })
    daemon.emit(sessionId, { type: 'result', subtype: failed ? 'error_during_execution' : 'success', is_error: failed, result: text, terminal_reason: failed ? 'error' : 'completed', duration_ms: 5 })
  }
  const background = (sessionId: string, toolId: string, command: string) => {
    daemon.emit(sessionId, { type: 'assistant', uuid: `a-${toolId}`, message: { id: `m-${toolId}`, content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, run_in_background: true } }] }, parent_tool_use_id: null })
    daemon.emit(sessionId, { type: 'system', subtype: 'task_started', task_id: `task-${toolId}`, tool_use_id: toolId, task_type: 'local_bash', is_backgrounded: true })
  }
  const waitFor = async (check: () => boolean) => { await expect.poll(check, { timeout: 5000 }).toBe(true) }
  const current = () => squads.runs(taskId)[0]!
  const leaderId = () => service.get(taskId).conversationId!
  const workSession = (work: SquadWork) => chats.get(work.conversationId!).sessionId!
  function openServices() {
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    chats = new ConversationService(chatsStore, daemon, path.join(root, 'sessions'), (event) => {
      if (event.type === 'changed') { summaries.push(event.conversation); service.chatChanged(event.conversation); squads.conversationChanged(event.conversation) }
      else if (event.type === 'workFailed') failures.push(event.notice)
      else if (event.type === 'chatItems') squads.observe(event.conversationId, event.items)
      else if (event.type === 'planApproved') service.recordPlan(event.taskId, event.plan)
    }, projects, attachments)
    service = new TaskService(tasks, projects, path.join(root, 'worktrees'), (event) => {
      if (event.type === 'changed' && event.reviewNotice) deliveries.push(event.reviewNotice)
    }, attachments, chats)
    store = new SquadStore(path.join(root, 'antumi.db'))
    const events = { deferSubmit, squad: () => {}, run: (run: SquadRun) => changed.push(run), workFailed: (notice: typeof failures[number]) => failures.push(notice) }
    squads = new SquadService(store, service, chats, events)
    service.setSquads(squads); chats.setSquadGuard((conversation) => squads.guardMember(conversation))
    chats.setSquadLeader((conversation) => squads.leads(conversation))
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 6 } }, () => squads.tick())
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
  }
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-squad-')))
    const db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); chatsStore = new ConversationStore(db); projects = new ProjectRegistry(db)
    daemon = fakeChatDaemon()
    daemon.reply = () => {}
    openServices()
    const repo = path.join(root, 'project'); mkdirSync(repo)
    squad = await squads.create({ name: 'Delivery', leaderId: id(1), instructions: 'Review before submitting.', members: [
      { id: id(1), name: 'Lead', agent: 'claude', capability: 'readOnly', role: 'coordinate' },
      { id: id(2), name: 'Build', agent: 'claude', capability: 'develop', role: 'implement' },
      { id: id(3), name: 'Second build', agent: 'claude', capability: 'develop', role: 'test' },
      { id: id(4), name: 'Review', agent: 'claude', capability: 'readOnly', role: 'review' }
    ] })
    taskId = service.create({ title: 'Feature', details: 'Acceptance criteria', repos: [repo], squadId: squad.id }).id
    deliveries.length = 0
    changed.length = 0
    failures.length = 0
    summaries.length = 0
  })
  afterEach(async () => {
    await squads.close(); projects.close(); chatsStore.close(); tasks.close()
    rmSync(root, { recursive: true, force: true })
  })
  async function start() { await service.start(taskId, false, undefined, { permissionMode: 'ask' }); return current() }
  async function dispatch(memberId: string, capability: SquadWork['capability'] = 'develop') {
    return squads.dispatch(leaderId(), memberId, 'Do this part and report validation', capability)
  }
  async function releaseLeader() { complete(chats.get(leaderId()).sessionId!, 'delegated'); await waitFor(() => current().works.some((work) => work.state === 'running')) }

  const userFrames = (sessionId: string) => daemon.written(sessionId).filter((frame) => JSON.stringify(frame).includes('"type":"user"'))

  async function restartSquads() {
    await squads.close()
    store = new SquadStore(path.join(root, 'antumi.db'))
    squads = new SquadService(store, service, chats, { squad: () => {}, run: () => {} })
    service.setSquads(squads)
  }

  function withProjectSetup(hold = false, sameWorkspace = false) {
    const repo = path.join(root, 'setup-project')
    const init = (dir: string) => {
      execFileSync('git', ['init', '-q', '-b', 'main', dir])
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
    }
    init(repo)
    mkdirSync(path.join(repo, '.antumi'))
    writeFileSync(path.join(repo, '.antumi', 'project.json'), JSON.stringify({ setup: 'pnpm install' }))
    const primaryPath = service.get(taskId).repos[0]!.path
    if (sameWorkspace) {
      init(primaryPath)
      mkdirSync(path.join(primaryPath, '.antumi'))
      writeFileSync(path.join(primaryPath, '.antumi', 'project.json'), JSON.stringify({ setup: 'pnpm install --offline' }))
    }
    const { repos } = service.update({ id: taskId, repos: sameWorkspace ? [primaryPath, repo] : [repo] })
    if (sameWorkspace) {
      // The primary checkout is ready; only the second project needs a new worktree and setup.
      tasks.update(taskId, { repos: repos.map((entry, index) => index === 0 ? { ...entry, branch: null, worktreePath: entry.path } : entry) })
    }

    const configs = new ProjectConfigStore(path.join(root, 'project-trust.json'))
    const terminalId = id(10)
    let finishSetup = (_status: number | null) => {}
    const exit = new Promise<number | null>((resolve) => { finishSetup = resolve })
    const terminals = {
      run: async (conversationId: string, cwd: string, command: string) => ({ id: terminalId, sessionId: terminalId, cwd, title: command, createdAt: 0, conversationId, command }),
      waitForExit: vi.fn(async () => hold ? exit : 0),
      read: async () => ({ id: terminalId, command: '', output: '', truncated: false, running: false, exitCode: null }),
      kill: vi.fn(async (_id: string) => finishSetup(null))
    }
    service.setWorktreeSetup(new WorktreeSetup(configs, terminals))
    return { terminalId, terminals, finishSetup, trust: async () => configs.trust(repo, (await configs.info(repo))?.hash ?? '') }
  }

  it('requires trust before changing a task or stopping its planning chat and can retry after trust', async () => {
    const { trust } = withProjectSetup()
    await squads.start(taskId, false, {}, squad.id, undefined, true)
    const { squadId, agent, plan, conversationId } = service.get(taskId)
    const session = chats.get(leaderId()).sessionId!
    daemon.emit(session, { type: 'control_request', request_id: 'setup-plan', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Configure project' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(leaderId()).chat?.turn === 'awaiting')
    const item = chats.chatPage(leaderId()).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'setup-plan')!
    const approval = { stageId: item.stageId, requestId: 'setup-plan' }

    await expect(squads.start(taskId, false, {}, squad.id, approval)).rejects.toMatchObject({ reason: 'project-config-untrusted' })
    expect(squads.runs(taskId)).toEqual([])
    expect(changed).toEqual([])
    expect(service.get(taskId)).toMatchObject({ squadId, agent, plan, conversationId })
    expect(chats.get(leaderId())).toMatchObject({ sessionId: session, chat: { turn: 'awaiting' } })
    expect(daemon.killed).toEqual([])

    await trust()
    await expect(squads.start(taskId, false, {}, squad.id, approval)).resolves.toMatchObject({ status: 'running' })
    expect(squads.runs(taskId)).toHaveLength(1)
  })

  it('announces the live leader during setup and skips its initial prompt when stopped', async () => {
    const { terminalId, terminals, trust } = withProjectSetup(true)
    await trust()
    const send = vi.spyOn(chats, 'send')

    const starting = squads.start(taskId)
    await waitFor(() => terminals.waitForExit.mock.calls.length === 1)
    const run = current()
    expect(changed[0]).toMatchObject({ id: run.id, state: 'running', leaderConversationId: leaderId() })
    expect(run.leaderConversationId).toBeTruthy()
    expect(chats.get(leaderId()).sessionId).toBeTruthy()
    expect(terminals.kill).not.toHaveBeenCalled()

    await expect(squads.control(run.id, 'stop')).resolves.toMatchObject({ state: 'paused' })
    expect(terminals.kill).toHaveBeenCalledWith(terminalId)
    await expect(starting).resolves.toMatchObject({ conversationId: run.leaderConversationId })
    expect(current()).toMatchObject({ state: 'paused', openingPending: { setup: true, handoffPath: null } })
    expect(send).not.toHaveBeenCalled()

    let finishSetup = () => {}
    terminals.waitForExit.mockReturnValueOnce(new Promise((resolve) => { finishSetup = () => resolve(null) }))
    const resuming = squads.control(run.id, 'resume')
    await waitFor(() => terminals.waitForExit.mock.calls.length === 2)
    await expect(squads.control(run.id, 'stop')).resolves.toMatchObject({ state: 'paused', openingPending: { setup: true } })
    finishSetup()
    await resuming
    expect(send).not.toHaveBeenCalled()

    terminals.waitForExit.mockResolvedValueOnce(0)
    await expect(squads.control(run.id, 'resume')).resolves.toMatchObject({ state: 'running', openingPending: null })
    expect(terminals.waitForExit).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenCalledOnce()
    const sent = userFrames(chats.get(leaderId()).sessionId!)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('负责拆分工作、派活和汇总结果')
  })


  it.each([true, false])('holds the approved leader opening through setup (same workspace: %s)', async (sameWorkspace) => {
    const { terminals, trust } = withProjectSetup(true, sameWorkspace)
    await trust()
    await squads.start(taskId, false, {}, squad.id, undefined, true)
    const before = chats.get(leaderId())
    const planning = before.sessionId!
    daemon.emit(planning, { type: 'assistant', uuid: 'a-held', message: { id: 'm-held', content: [{ type: 'text', text: 'Split the work for review.' }] }, parent_tool_use_id: null })
    daemon.emit(planning, { type: 'control_request', request_id: 'held-plan', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Review the change' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(leaderId()).chat?.turn === 'awaiting')
    const plan = chats.chatPage(leaderId()).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'held-plan')!
    const opening = squads.start(taskId, false, {}, squad.id, { stageId: plan.stageId, requestId: 'held-plan' })

    await waitFor(() => terminals.waitForExit.mock.calls.length === 1)
    const leader = chats.get(leaderId())
    const run = current()
    expect(leader.workspacePath === before.workspacePath).toBe(sameWorkspace)
    expect(userFrames(leader.sessionId!)).toEqual([])
    expect(run.openingPending).toEqual({ setup: true, worktrees: [service.get(taskId).repos.at(-1)?.worktreePath], handoffPath: sameWorkspace ? null : expect.stringContaining('handoffs') })
    if (run.openingPending?.handoffPath) {
      const handoff = readFileSync(run.openingPending.handoffPath, 'utf8')
      expect(handoff).toContain('Split the work for review.')
      expect(handoff).toContain('负责拆分工作、派活和汇总结果')
    }

    await squads.control(run.id, 'stop')
    await opening
    expect(userFrames(leader.sessionId!)).toEqual([])
    expect(current()).toMatchObject({ state: 'paused', openingPending: run.openingPending })

    terminals.waitForExit.mockResolvedValueOnce(0)
    await squads.control(run.id, 'resume')
    expect(current()).toMatchObject({ state: 'running', openingPending: null })
    const sent = userFrames(chats.get(leaderId()).sessionId!)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('负责拆分工作、派活和汇总结果')
    if (!sameWorkspace) expect(JSON.stringify(sent[0])).toContain('handoffs')
  })

  it.each(['enrichment', 'send'])('skips the opening when stopped during %s', async (phase) => {
    const { terminals, trust } = withProjectSetup()
    await trust()
    let entered = false
    let release = () => {}
    const hold = new Promise<void>((resolve) => { release = resolve })
    const wait = async () => { entered = true; await hold }
    service.setSourcePrompt(async (_task, _id, text) => {
      if (phase === 'enrichment') await wait()
      else chats.setGitGuard(wait)
      return { text }
    })
    const starting = squads.start(taskId)
    await waitFor(() => entered)
    const run = current()
    expect(run.openingPending).toMatchObject({ setup: false, worktrees: [] })
    const sessionId = chats.get(leaderId()).sessionId!
    await squads.control(run.id, 'stop')
    release()
    await starting
    expect(userFrames(sessionId)).toEqual([])
    expect(current()).toMatchObject({ state: 'paused', openingPending: { setup: false, worktrees: [] } })

    await squads.control(run.id, 'resume')
    expect(current()).toMatchObject({ state: 'running', openingPending: null })
    expect(userFrames(chats.get(leaderId()).sessionId!)).toHaveLength(1)
    expect(terminals.waitForExit).toHaveBeenCalledOnce()
  })

  it.each(['running', 'paused'] as const)('clears a delivered opening on restart while the run is %s', async (state) => {
    const run = await start()
    const ref = `u:squad-opening:${run.id}`
    const send = vi.spyOn(chats, 'send')
    expect(chats.chatPage(leaderId()).items.filter((item) => item.id === ref)).toHaveLength(1)
    store.patchRun(run.id, { state, openingPending: { setup: false, worktrees: [] } })

    await restartSquads()
    await squads.reconcile()
    expect(current()).toMatchObject({ state, openingPending: null })
    expect(send).not.toHaveBeenCalled()
  })

  it('delivers a persisted running opening once when the core stopped before sending', async () => {
    const enrich = vi.fn(async (_task, _id, text: string) => ({ text })).mockRejectedValueOnce(new Error('interrupted before opening'))
    service.setSourcePrompt(enrich)
    await expect(squads.start(taskId)).rejects.toThrow('interrupted before opening')
    const run = current()
    const sessionId = chats.get(leaderId()).sessionId!
    expect(userFrames(sessionId)).toEqual([])
    store.patchRun(run.id, { state: 'running' })

    await restartSquads()
    await squads.reconcile()
    await squads.reconcile()
    await waitFor(() => current().openingPending === null)
    await squads.reconcile()
    expect(current()).toMatchObject({ state: 'running', openingPending: null })
    expect(userFrames(sessionId)).toHaveLength(1)
    expect(chats.chatPage(leaderId()).items.filter((item) => item.id === `u:squad-opening:${run.id}`)).toHaveLength(1)
  })

  it('reruns setup left unfinished by a restart without holding up reconcile', async () => {
    const { terminals, trust } = withProjectSetup(true)
    await trust()
    const starting = squads.start(taskId)
    await waitFor(() => terminals.waitForExit.mock.calls.length === 1)
    const run = current()
    await squads.control(run.id, 'stop')
    await starting
    // Core went away while setup ran.
    store.patchRun(run.id, { state: 'running' })
    let finishSetup = (_status: number | null) => {}
    terminals.waitForExit.mockReturnValueOnce(new Promise((resolve) => { finishSetup = resolve }))

    await restartSquads()
    const reconciled = vi.fn()
    void squads.reconcile().then(reconciled)
    await waitFor(() => reconciled.mock.calls.length === 1 && terminals.waitForExit.mock.calls.length === 2)
    expect(current()).toMatchObject({ state: 'running', openingPending: { setup: true } })
    await squads.reconcile()
    expect(terminals.waitForExit).toHaveBeenCalledTimes(2)

    finishSetup(0)
    await waitFor(() => current().openingPending === null)
    expect(userFrames(chats.get(leaderId()).sessionId!)).toHaveLength(1)
  })

  it('does not let a previous run stop the new leader or its setup', async () => {
    const { terminals, trust, finishSetup } = withProjectSetup(true)
    await trust()
    terminals.waitForExit.mockResolvedValueOnce(0)
    const old = await start()
    await squads.control(old.id, 'stop')
    const oldRepo = service.get(taskId).repos[0]!
    rmSync(oldRepo.worktreePath!, { recursive: true, force: true })
    execFileSync('git', ['-C', oldRepo.path, 'worktree', 'prune'])
    tasks.update(taskId, { status: 'pending', repos: service.get(taskId).repos.map((repo) => ({ ...repo, worktreePath: null })) })
    const starting = squads.start(taskId)

    await waitFor(() => terminals.waitForExit.mock.calls.length === 2)
    const live = current()
    const sessionId = chats.get(leaderId()).sessionId!
    expect(live.id).not.toBe(old.id)
    expect(live.leaderConversationId).toBe(old.leaderConversationId)
    await expect(squads.setMemberModel(old.id, squad.leaderId, { model: 'haiku', effort: null })).rejects.toMatchObject({ reason: 'not-running' })
    terminals.kill.mockClear()
    await squads.control(old.id, 'stop')
    expect(terminals.kill).not.toHaveBeenCalled()
    expect(chats.get(leaderId()).sessionId).toBe(sessionId)
    finishSetup(0)
    await starting
    expect(userFrames(sessionId)).toHaveLength(1)
    expect(current()).toMatchObject({ id: live.id, state: 'running', openingPending: null })
  })

  it('does not let a run from before redo stop the new planning leader', async () => {
    const old = await start()
    await squads.control(old.id, 'stop')
    service.submit(taskId)
    await service.redo(taskId, 'Revise the approach')
    await squads.start(taskId, false, {}, squad.id, undefined, true)
    const sessionId = chats.get(leaderId()).sessionId
    expect(chats.get(leaderId())).toMatchObject({ id: old.leaderConversationId, planOnly: true })
    const stop = vi.spyOn(chats, 'stop')
    const interrupt = vi.spyOn(chats, 'interrupt')

    await squads.control(old.id, 'stop')
    expect(stop).not.toHaveBeenCalled()
    expect(interrupt).not.toHaveBeenCalled()
    expect(chats.get(leaderId()).sessionId).toBe(sessionId)
  })

  async function analyzedIssue() {
    const source = { provider: 'demo', instance: 'default', key: 'D-3', name: 'Demo', url: 'https://demo.test/D-3' }
    const investigation = await chats.openInvestigation('claude', [], false, { readOnly: true, permissionMode: 'ask' }, {
      source, title: 'Find the cause', automaticId: id(19)
    })
    await chats.beginInvestigation(investigation.id, { title: 'Find the cause', brief: 'Bug details', readable: [] }, 'Investigate the broken redirect')
    complete(chats.get(investigation.id).sessionId!, 'Found the cause')
    await waitFor(() => chats.get(investigation.id).chat?.turn === 'idle')
    return { source, investigation }
  }

  async function investigationTask() {
    const { source, investigation } = await analyzedIssue()
    service.setInvestigationTasks({ ref: () => 'source-fix:first', check() {}, transfer: () => null, beforeDelete() {} })
    const adopted = await service.createLinkedTask({
      title: 'Repair redirect', details: 'Keep the return URL.', agent: 'claude', squadId: squad.id, source, repos: service.get(taskId).repos
    }, { id: id(20), investigationId: investigation.id, write() {} })
    taskId = adopted.id
    return investigation
  }

  it.each([true, false])('counts the adopted investigation towards capacity (plan first: %s)', async (planFirst) => {
    const investigation = await investigationTask()
    chats.setCapacity({ maxConcurrentAgents: 1, agentConcurrency: {} }, () => squads.tick())
    expect(service.get(taskId).conversationId).toBeNull()

    await expect(squads.start(taskId, false, {}, squad.id, undefined, planFirst)).resolves.toMatchObject({ conversationId: investigation.id })
    expect(chats.get(investigation.id).planOnly).toBe(planFirst)
  })

  it('keeps a GitHub team hub on one chat from read-only analysis through dispatch and delivery', async () => {
    const source = { provider: 'github', instance: 'default', key: 'demo/app#8', name: 'GitHub', url: 'https://github.com/demo/app/issues/8' }
    const profile = AgentProfile.parse({ id: id(5), name: 'Lead', agent: 'claude', capability: 'develop', permissions: { mode: 'bypass' }, createdAt: 0, updatedAt: 0, archivedAt: null })
    squads.setProfiles(() => profile)
    await squads.update(squad.id, { ...squad, members: squad.members.map((member) => member.id === squad.leaderId ? { ...member, profileId: profile.id } : member) })
    const team = squads.resolved(squad.id)
    const hub = await sourceHubLaunch(AutoInvestigationConfig.parse({ squadId: team.id }), null, team)
    expect(hub).toMatchObject({ profile, readOnly: true, allowBypass: false })
    const repos = service.get(taskId).repos
    const chat = await chats.openInvestigation(hub.agent, [repos[0]!.path], hub.allowBypass, hub, { source, title: 'Redirect', automaticId: id(19) })
    service.ensureInvestigationTask(chat)
    const reserved = service.taskForInvestigation(chat.id)!
    const brief = investigationBrief(source, { markdown: 'Lost return URL', images: [], fetchedAt: 1 }, [], 0, true)
    const note = automaticInstructions('Check the redirect', true, [], team)
    await chats.beginInvestigation(chat.id, { title: 'Redirect', brief, readable: [] }, note, undefined, [], investigationRef(chat.id))
    expect(chats.get(chat.id)).toMatchObject({ workspaceReadOnly: true, projectPaths: [repos[0]!.path], profile })
    const first = chats.messages(chat.id).find((message) => message.role === 'user')!.text
    for (const text of ['Check the redirect', 'Review before submitting.', 'Build', 'implement', 'source_task_create']) expect(first).toContain(text)
    complete(chats.get(chat.id).sessionId!, 'Ready')
    await waitFor(() => chats.get(chat.id).chat?.turn === 'idle')

    const check = vi.fn()
    service.setInvestigationTasks({ ref: () => 'source-fix:first', check, transfer: () => null, beforeDelete() {} })
    const linked = await service.createLinkedTask({ title: 'Repair', details: 'Add regression test', agent: hub.agent, squadId: team.id, repos, source },
      { id: reserved.id, investigationId: chat.id, write() {} })
    expect(linked.id).toBe(reserved.id)
    taskId = linked.id
    await squads.update(team.id, { ...squad, instructions: 'Changed after analysis' })
    await squads.start(taskId, false, { source: { squad: team, automatic: true }, permissionMode: 'acceptEdits' })
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ id: taskId }), true)
    expect(current()).toMatchObject({ leaderConversationId: chat.id, squad: team, allowBypass: false })
    expect(chats.get(chat.id).profile).toEqual(profile)
    await dispatch(id(2))
    await releaseLeader()
    expect(chats.list(true).map((each) => each.id)).toEqual([chat.id])
    expect(chats.list(true, true)).toHaveLength(2)
    complete(workSession(current().works[0]!))
    await waitFor(() => current().works[0]?.delivered === true)
    deferSubmit.mockReturnValueOnce(true)
    await squads.finish(chat.id, 'Fixed and verified')
    complete(chats.get(chat.id).sessionId!, 'Done')
    await waitFor(() => current().state === 'review')
    expect(service.get(taskId)).toMatchObject({ status: 'running', conversationId: chat.id })
    expect(service.submit(taskId).status).toBe('review')
  })

  it('pauses an automatic source opening interrupted during setup until the user continues', async () => {
    const { terminals, trust } = withProjectSetup(true)
    await trust()
    const chat = await investigationTask()
    const starting = squads.start(taskId, false, { source: { squad, automatic: true } })
    await waitFor(() => terminals.waitForExit.mock.calls.length === 1)
    const run = current()
    await squads.control(run.id, 'stop')
    await starting
    store.patchRun(run.id, { state: 'running' })
    const spawns = daemon.spawns.length
    terminals.waitForExit.mockResolvedValue(0)
    await restartSquads()
    await squads.reconcile()
    await waitFor(() => current().state === 'paused' || !current().openingPending)
    expect(current().state).toBe('paused')
    expect(daemon.spawns).toHaveLength(spawns)
    expect(terminals.waitForExit).toHaveBeenCalledOnce()
    expect(chats.sourceDeliveryReceipt(chat.id, 'source-fix:first', 'uncertain')).toBeNull()
    await squads.control(run.id, 'resume')
    expect(chats.sourceDeliveryReceipt(chat.id, 'source-fix:first', 'uncertain')?.state).toBe('submitted')
  })

  it.each(['before launch', 'before send', 'allowed'])('rechecks an automatic source opening after restart (%s)', async (when) => {
    const chat = await investigationTask()
    const enrich = vi.fn(async (_task, _id, text: string) => ({ text })).mockRejectedValueOnce(new Error('interrupted'))
    service.setSourcePrompt(enrich)
    await expect(squads.start(taskId, false, { source: { squad, automatic: true } })).rejects.toThrow('interrupted')
    const run = current()
    store.patchRun(run.id, { state: 'running' })
    await restartSquads()
    const check = vi.fn((_task, automatic: boolean) => {
      if (automatic && (when === 'before launch' || (when === 'before send' && enrich.mock.calls.length === 2))) {
        throw new Rejection('source-fix-taken-over')
      }
    })
    service.setInvestigationTasks({ ref: () => 'source-fix:first', check, transfer: () => null, beforeDelete() {} })
    await squads.reconcile()
    await waitFor(() => current().state === 'paused' || !current().openingPending)
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ id: taskId }), true)
    expect(current().state).toBe(when === 'allowed' ? 'running' : 'paused')
    await squads.reconcile()
    expect(chats.messages(chat.id).filter((message) => message.eventKey === 'chat:source-fix:first:user')).toHaveLength(when === 'allowed' ? 1 : 0)
  })

  it('uses the claimed team for both draft creation and start after its template is archived', async () => {
    const { source, investigation: chat } = await analyzedIssue()
    service.ensureInvestigationTask(chat)
    const reserved = service.taskForInvestigation(chat.id)!
    service.setInvestigationTasks({ ref: () => 'source-draft-start:first', check() {}, transfer: () => null, beforeDelete() {} })
    const team = squads.resolved(squad.id)
    squads.archive(team.id, true)
    const fields = { title: 'Repair', agent: 'codex' as const, repos: [path.join(root, 'project')], squadId: team.id }
    await expect(service.createTask(fields)).rejects.toMatchObject({ reason: 'squad-archived' })
    const draft = { source, squad: team, snapshot: { markdown: 'Issue', images: [], fetchedAt: 1 },
      repos: [], check() {}, link: { id: id(20), investigationId: chat.id, write() {} } }
    await expect(service.createTask(fields, { ...draft, squad: { ...team, id: id(30) } })).rejects.toMatchObject({ reason: 'squad-archived' })
    const task = await service.createTask(fields, draft)
    expect(task).toMatchObject({ id: reserved.id, agent: 'claude', squadId: team.id })
    await squads.start(task.id, false, { source: { squad: team, automatic: false }, permissionMode: 'ask' })
    expect(squads.runs(task.id)[0]).toMatchObject({ leaderConversationId: chat.id, squad: team })
  })

  it('stops adopted investigation setup and starts the resumed leader with its frozen profile', async () => {
    const { terminals, trust } = withProjectSetup(true)
    await trust()
    const investigation = await investigationTask()
    const spawns = daemon.spawns.length
    const profile = AgentProfile.parse({ id: id(5), name: 'Frozen leader', agent: 'claude', capability: 'readOnly', createdAt: 0, updatedAt: 0, archivedAt: null })
    squads.setProfiles(() => profile)
    await squads.update(squad.id, { ...squad, members: squad.members.map((member) => member.id === squad.leaderId ? { ...member, profileId: profile.id } : member) })

    const starting = squads.start(taskId)
    await waitFor(() => terminals.waitForExit.mock.calls.length === 1)
    const run = current()
    expect(run).toMatchObject({ state: 'running', leaderConversationId: investigation.id, openingPending: { setup: true } })
    expect(daemon.spawns).toHaveLength(spawns)
    await squads.control(run.id, 'stop')
    await starting

    expect(terminals.kill).toHaveBeenCalled()
    expect(daemon.spawns).toHaveLength(spawns)
    expect(current()).toMatchObject({ id: run.id, state: 'paused', openingPending: { setup: true } })
    squads.setProfiles(() => ({ ...profile, name: 'Changed leader' }))
    await squads.setMemberModel(run.id, squad.leaderId, { model: 'haiku', effort: null })
    terminals.waitForExit.mockResolvedValueOnce(0)
    await squads.control(run.id, 'resume')
    expect(daemon.spawns).toHaveLength(spawns + 1)
    expect(daemon.spawns.at(-1)?.args).toContain('haiku')
    expect(squads.runs(taskId)).toHaveLength(1)
    expect(current()).toMatchObject({ id: run.id, state: 'running', openingPending: null })
    expect(chats.get(investigation.id).profile).toEqual(profile)
    expect(chats.sourceDeliveryReceipt(investigation.id, 'source-fix:first', 'uncertain')).toEqual({ state: 'submitted' })

    store.patchRun(run.id, { state: 'paused', openingPending: { setup: false, worktrees: [] } })
    await squads.reconcile()
    expect(current()).toMatchObject({ state: 'paused', openingPending: null })
    expect(chats.messages(investigation.id).filter((message) => message.eventKey === 'chat:source-fix:first:user')).toHaveLength(1)
  })

  it.each(['preflight', 'launch'])('preserves an agent edit during preflight when %s fails', async (phase) => {
    tasks.update(taskId, { squadId: null, agent: 'codex' })
    let entered = false
    let release = () => {}
    const hold = new Promise<void>((resolve) => { release = resolve })
    vi.spyOn(service, 'checkTrustedSetups').mockImplementationOnce(async () => {
      entered = true
      await hold
      if (phase === 'preflight') throw new Error('preflight failed')
    })
    vi.spyOn(chats, 'startForTask').mockRejectedValueOnce(new Error('launch failed'))
    const starting = squads.start(taskId, false, {}, squad.id)
    const rejected = expect(starting).rejects.toThrow(phase + ' failed')
    await waitFor(() => entered)
    service.update({ id: taskId, agent: 'opencode' })
    release()
    await rejected

    expect(service.get(taskId)).toMatchObject({ status: 'pending', squadId: null, agent: 'opencode' })
    expect(squads.runs(taskId)).toEqual([])
  })

  it('checks plan-first capacity before stopping the existing chat or changing the task', async () => {
    tasks.update(taskId, { squadId: null, agent: 'claude' })
    await service.start(taskId)
    complete(chats.get(leaderId()).sessionId!, 'Ready to plan')
    await waitFor(() => chats.get(leaderId()).chat?.turn === 'idle')
    const previous = tasks.update(taskId, { status: 'pending', launch: { permissionMode: 'bypass' } })
    const capacity = vi.spyOn(chats, 'capacityAvailable').mockReturnValueOnce(false)
    const stop = vi.spyOn(chats, 'stop')

    await expect(squads.start(taskId, false, {}, squad.id, undefined, true)).rejects.toMatchObject({ reason: 'agent-capacity' })
    expect(capacity).toHaveBeenCalledWith('claude', previous.conversationId)
    expect(stop).not.toHaveBeenCalled()
    expect(service.get(taskId)).toEqual(previous)
  })

  it('restores the original assignment and launch options when planning fails to start', async () => {
    const previous = tasks.update(taskId, { squadId: null, agent: 'codex', launch: { permissionMode: 'plan' } })
    vi.spyOn(chats, 'startForTask').mockRejectedValueOnce(new Error('planner launch failed'))
    await expect(squads.start(taskId, false, {}, squad.id, undefined, true)).rejects.toThrow('planner launch failed')
    expect(service.get(taskId)).toMatchObject({ status: previous.status, squadId: previous.squadId, agent: previous.agent, plan: previous.plan, launch: previous.launch })
    expect(squads.runs(taskId)).toEqual([])
  })

  it('restores the previous assignment and plan if the leader fails to start', async () => {
    const plan = { markdown: '# Draft', agent: 'codex' as const, stageId: id(11), requestId: 'draft', approved: false, createdAt: Date.now() }
    tasks.update(taskId, { squadId: null, agent: 'codex', plan })
    vi.spyOn(chats, 'startForTask').mockRejectedValueOnce(new Error('leader launch failed'))

    await expect(squads.start(taskId, false, {}, squad.id)).rejects.toThrow('leader launch failed')
    expect(service.get(taskId)).toMatchObject({ status: 'pending', squadId: null, agent: 'codex', plan })
    expect(squads.runs(taskId)).toEqual([])
    expect(changed).toEqual([])
  })

  it.each([true, false])('preserves concurrent plan and launch edits on a failed start (plan first: %s)', async (planFirst) => {
    const plan = { markdown: '# Draft', agent: 'codex' as const, stageId: id(11), requestId: 'draft', approved: false, createdAt: Date.now() }
    tasks.update(taskId, { squadId: null, agent: 'codex', plan, launch: { permissionMode: 'plan' } })
    const edited = { plan: { ...plan, markdown: '# Edited draft' }, launch: { permissionMode: 'acceptEdits' as const } }
    vi.spyOn(chats, 'startForTask').mockImplementationOnce(async () => {
      tasks.update(taskId, edited)
      throw new Error('launch failed after edit')
    })

    await expect(squads.start(taskId, false, {}, squad.id, undefined, planFirst)).rejects.toThrow('launch failed after edit')
    expect(service.get(taskId)).toMatchObject({ status: 'pending', squadId: null, agent: 'codex', ...edited })
  })

  it('keeps the original conversation configuration when the squad leader fails to spawn', async () => {
    tasks.update(taskId, { squadId: null, agent: 'claude' })
    await service.start(taskId, false, undefined, { permissionMode: 'ask' })
    complete(chats.get(leaderId()).sessionId!, 'Ready')
    await waitFor(() => chats.get(leaderId()).chat?.turn === 'idle')
    service.submit(taskId)
    await service.redo(taskId, 'Try with a squad')
    const previous = chats.get(leaderId())
    const options = chatsStore.chatOptions(previous.id)
    const profile = AgentProfile.parse({ id: id(5), name: 'Leader', agent: 'claude', capability: 'readOnly', createdAt: 0, updatedAt: 0, archivedAt: null })
    squads.setProfiles(() => profile)
    await squads.update(squad.id, { ...squad, members: squad.members.map((member) => member.id === squad.leaderId ? { ...member, profileId: profile.id } : member) })
    const request = daemon.request.bind(daemon)
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if (method === 'spawnPipe') throw new Error('leader spawn failed')
      return request(method, params)
    })

    await expect(squads.start(taskId, false, {}, squad.id)).rejects.toThrow('leader spawn failed')
    expect(chats.get(previous.id)).toMatchObject({ profile: previous.profile, workspaceReadOnly: previous.workspaceReadOnly })
    expect(chatsStore.chatOptions(previous.id)).toEqual(options)
  })

  const withAgent = (memberId: string, agent: Squad['members'][number]['agent']) => ({
    ...squad, members: squad.members.map((member) => member.id === memberId ? { ...member, agent } : member)
  })

  it.each([[id(1), 'gemini'], [id(4), 'kimi']] as const)('takes a leader or read-only member on an agent with no read-only mode, its instructions holding it', async (memberId, agent) => {
    const fields = withAgent(memberId, agent)
    expect((await squads.create(fields)).members.find((member) => member.id === memberId)).toMatchObject({ agent })
    expect((await squads.update(squad.id, fields)).members.find((member) => member.id === memberId)).toMatchObject({ agent })
  })

  it('allows Antigravity as squad leader, read-only member, or developer', async () => {
    const antiLead = await squads.create({ ...squad, name: 'Anti Lead', members: squad.members.map((member) =>
      member.id === id(1) || member.id === id(4) ? { ...member, agent: 'antigravity' } : member) })
    expect(antiLead.members[0]).toMatchObject({ agent: 'antigravity', capability: 'readOnly' })
    expect(antiLead.members[3]).toMatchObject({ agent: 'antigravity', capability: 'readOnly' })
  })

  it('rejects planning first for an Antigravity leader even when its backend offers plan mode', async () => {
    await squads.update(squad.id, withAgent(squad.leaderId, 'antigravity'))
    const previous = service.get(taskId)
    vi.spyOn(chats, 'validateStartOptions').mockResolvedValue(undefined)
    const planning = vi.spyOn(service, 'planForSquad').mockRejectedValueOnce(new Error('planning started'))

    await expect(squads.start(taskId, false, {}, squad.id, undefined, true)).rejects.toMatchObject({ reason: 'squad-plan-unsupported' })
    expect(planning).not.toHaveBeenCalled()
    expect(service.get(taskId)).toEqual(previous)
    expect(squads.runs(taskId)).toEqual([])
  })

  it('validates the leader and read-only members against the run\'s mode when starting', async () => {
    const validated: Array<{ agent: string; permissionMode?: string }> = []
    const original = chats.validateStartOptions.bind(chats)
    chats.validateStartOptions = async (agent, options, providerId) => {
      validated.push({ agent, permissionMode: options.permissionMode })
      return original(agent, options, providerId)
    }
    try {
      await squads.start(taskId, true, { permissionMode: 'bypass' })
      expect(validated.filter((entry) => entry.agent === 'claude').map((entry) => entry.permissionMode)).toEqual([
        'bypass', 'bypass', 'bypass', 'bypass', 'bypass'
      ])
    } finally { chats.validateStartOptions = original }
  })

  describe('each developer in its own mode (squad-member-modes)', () => {
    const developers = (build: Partial<Squad['members'][number]>, second: Partial<Squad['members'][number]> = {}) => ({
      ...squad, members: squad.members.map((member) => member.id === id(2) ? { ...member, ...build } : member.id === id(3) ? { ...member, ...second } : member)
    })

    it('grants a paused run in place and restores capped developers without widening an explicit ask', async () => {
      store.update(squad.id, developers({ permissionMode: 'bypass' }, { permissionMode: 'ask' }))
      const run = await start()
      expect(run.canGrantBypass).toBe(true)
      expect(run.memberModes?.[id(2)]).not.toBe('bypass')
      const leader = leaderId()
      await squads.control(run.id, 'stop')
      const granted = await squads.grantBypass(run.id)
      expect(granted).toMatchObject({ state: 'paused', permissionMode: 'bypass', allowBypass: true,
        memberModes: { [id(2)]: 'bypass', [id(3)]: 'ask' } })
      expect(current().canGrantBypass).toBeUndefined()
      await squads.control(run.id, 'resume')
      expect(leaderId()).toBe(leader)
      expect(chats.get(leader)).toMatchObject({ workspaceReadOnly: true, chatOptions: { permissionMode: 'bypass' } })
      await expect(squads.grantBypass(run.id)).rejects.toMatchObject({ reason: 'squad-managed' })
    })

    it.each([false, true])('resumes with a grant queued just before it (opening pending: %s)', async (opening) => {
      if (opening) {
        const { terminals, trust } = withProjectSetup(true)
        await trust()
        const starting = squads.start(taskId, false, { permissionMode: 'ask' })
        await waitFor(() => terminals.waitForExit.mock.calls.length === 1)
        await squads.control(current().id, 'stop')
        await starting
        expect(current().openingPending).toBeTruthy()
        terminals.waitForExit.mockResolvedValueOnce(0)
      } else {
        await squads.control((await start()).id, 'stop')
      }
      const run = current()
      expect(run.permissionMode).toBe('ask')
      // Both calls enter the queue in the same turn, before the grant can write the run.
      const granting = squads.grantBypass(run.id)
      const resuming = squads.control(run.id, 'resume')
      if (opening) await expect(squads.control(run.id, 'resume')).rejects.toMatchObject({ reason: 'run-in-progress' })
      await Promise.all([granting, resuming])
      expect(current()).toMatchObject({ state: 'running', permissionMode: 'bypass', allowBypass: true })
      expect(chats.get(leaderId()).chatOptions?.permissionMode).toBe('bypass')
    })

    it.each([false, true])('only protects legacy members with a conversation (first manual switch: %s)', async (switchMode) => {
      store.update(squad.id, developers({ permissionMode: 'bypass' }, { permissionMode: 'bypass' }))
      const run = await start()
      await dispatch(id(2))
      await releaseLeader()
      const work = current().works[0]!
      store.patchRun(run.id, { manualMemberIds: undefined, works: [work,
        { ...work, id: id(90), memberId: id(3), state: 'queued', conversationId: null }] })
      if (switchMode) {
        const changed = await squads.setMemberMode(work.conversationId!, 'ask')
        expect(changed.manualMemberIds).toEqual([id(2)])
      }
      const granted = await squads.grantBypass(run.id)
      expect(granted.memberModes?.[id(2)]).toBe(switchMode ? 'ask' : run.memberModes?.[id(2)])
      expect(granted.memberModes?.[id(3)]).toBe('bypass')
    })

    it('passes the grant with the native full-access mode to a working developer', async () => {
      const run = await start()
      const work = await dispatch(id(2))
      const conversationId = id(91)
      store.patchRun(run.id, {
        squad: developers({ agent: 'dsh', permissionMode: 'bypass' }),
        memberModes: { [id(2)]: 'workspace-write' },
        works: [{ ...work, conversationId, state: 'running' }]
      })
      const follow = vi.spyOn(chats, 'followSquadMode').mockResolvedValue(undefined)
      const granted = await squads.grantBypass(run.id)
      expect(granted.memberModes?.[id(2)]).toBe('danger-full-access')
      expect(follow).toHaveBeenCalledWith(conversationId, 'danger-full-access', true)
    })

    it('preserves a manual member choice on a running grant', async () => {
      const run = await start()
      await dispatch(id(2))
      await releaseLeader()
      await squads.setMemberMode(current().works[0]!.conversationId!, 'acceptEdits')
      const granted = await squads.grantBypass(run.id)
      expect(granted.memberModes?.[id(2)]).toBe('acceptEdits')
      expect(granted.state).toBe('running')
    })

    it('starts a team whose developers share no mode, each in its own, none picked going by its agent', async () => {
      // One developer with no mode of its own (a team saved before members had them), one asking.
      store.update(squad.id, developers({}, { agent: 'cursor', permissionMode: 'ask' }))
      const validated: Array<{ agent: string; permissionMode?: string }> = []
      const original = chats.validateStartOptions.bind(chats)
      chats.validateStartOptions = async (agent, options, providerId) => {
        validated.push({ agent, permissionMode: options.permissionMode })
        return original(agent, options, providerId)
      }
      try {
        await squads.start(taskId, true, {}, squad.id)
      } finally { chats.validateStartOptions = original }
      // The leader and readers go no wider than the widest developer.
      expect(current()).toMatchObject({ permissionMode: 'bypass', memberModes: { [id(2)]: 'bypass', [id(3)]: 'ask' } })
      expect(validated.slice(0, 4)).toEqual([
        { agent: 'claude', permissionMode: 'bypass' }, { agent: 'claude', permissionMode: 'bypass' },
        { agent: 'cursor', permissionMode: 'ask' }, { agent: 'claude', permissionMode: 'bypass' }
      ])
      const work = await dispatch(id(2))
      await releaseLeader()
      const developer = current().works.find((each) => each.id === work.id)!
      expect(chats.get(developer.conversationId!).chatOptions?.permissionMode).toBe('bypass')
    })

    it('keeps a developer\'s own mode over the one an older client names, which the others take', async () => {
      await squads.update(squad.id, developers({ permissionMode: 'acceptEdits' }))
      await squads.start(taskId, true, { permissionMode: 'bypass' }, squad.id)
      expect(current()).toMatchObject({ permissionMode: 'bypass', memberModes: { [id(2)]: 'acceptEdits', [id(3)]: 'bypass' } })
      const work = await dispatch(id(2))
      await releaseLeader()
      const conversationId = () => current().works.find((each) => each.id === work.id)!.conversationId!
      expect(chats.get(conversationId()).chatOptions?.permissionMode).toBe('acceptEdits')
      // Switched as a whole by an older client: only the developer without a mode of its own follows.
      expect((await squads.setPermissionMode(current().id, 'ask')).memberModes).toEqual({ [id(2)]: 'acceptEdits', [id(3)]: 'ask' })
      expect(chats.get(conversationId()).chatOptions?.permissionMode).toBe('acceptEdits')
    })

    it('holds a developer to the mode set on the saved agent it is, over its pick in the team', async () => {
      const profile = AgentProfile.parse({ id: id(5), name: 'Careful builder', agent: 'claude', capability: 'develop', permissions: { mode: 'ask' }, createdAt: 0, updatedAt: 0, archivedAt: null })
      squads.setProfiles(() => profile)
      await squads.update(squad.id, developers({ profileId: profile.id, permissionMode: 'bypass' }))
      await squads.start(taskId, true, {}, squad.id)
      expect(current().memberModes).toEqual({ [id(2)]: 'ask', [id(3)]: 'bypass' })
    })

    it('lets the user switch a member\'s mode in its conversation for the rest of the run, and nothing else', async () => {
      await start()
      const first = await dispatch(id(2))
      await releaseLeader()
      const conversationId = current().works.find((each) => each.id === first.id)!.conversationId!
      // The model stays the team's, and nothing but the user's switch goes through.
      await expect(chats.setOption(conversationId, 'model', 'haiku')).rejects.toMatchObject({ reason: 'squad-managed' })
      await expect(chats.setOption(conversationId, 'permissionMode', 'acceptEdits')).rejects.toMatchObject({ reason: 'squad-managed' })
      // Bypass only with leave, and only modes it works in.
      await expect(squads.setMemberMode(conversationId, 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await expect(squads.setMemberMode(conversationId, 'plan')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await expect(squads.setMemberMode(leaderId(), 'acceptEdits')).rejects.toMatchObject({ reason: 'squad-managed' })

      const run = await squads.setMemberMode(conversationId, 'acceptEdits')
      expect(run.memberModes).toMatchObject({ [id(2)]: 'acceptEdits', [id(3)]: 'ask' })
      expect(daemon.written(chats.get(conversationId).sessionId!).filter((frame) => JSON.stringify(frame).includes('set_permission_mode')))
        .toEqual([expect.objectContaining({ request: expect.objectContaining({ subtype: 'set_permission_mode', mode: 'acceptEdits' }) })])
      // The saved team is as it was.
      expect(squads.list().find((each) => each.id === squad.id)?.members[1]?.permissionMode).toBeUndefined()

      // Later work for the same member in this run starts in it.
      complete(workSession(current().works.find((each) => each.id === first.id)!))
      await waitFor(() => current().works.find((each) => each.id === first.id)?.delivered === true)
      const second = await dispatch(id(2))
      complete(chats.get(leaderId()).sessionId!, 'delegated again')
      await waitFor(() => current().works.find((each) => each.id === second.id)?.state === 'running')
      expect(chats.get(current().works.find((each) => each.id === second.id)!.conversationId!).chatOptions?.permissionMode).toBe('acceptEdits')

      // An older client's switch of the whole team is the later word for a member without a mode of its own.
      await squads.setPermissionMode(current().id, 'acceptEdits')
      expect((await squads.setPermissionMode(current().id, 'ask')).memberModes).toEqual({ [id(2)]: 'ask', [id(3)]: 'ask' })
    })

    it('keeps a member\'s switch by hand when an older client switches the team, where it has a mode of its own', async () => {
      await squads.update(squad.id, developers({ permissionMode: 'ask' }))
      await start()
      const work = await dispatch(id(2))
      await releaseLeader()
      await squads.setMemberMode(current().works.find((each) => each.id === work.id)!.conversationId!, 'acceptEdits')
      expect((await squads.setPermissionMode(current().id, 'acceptEdits')).memberModes).toEqual({ [id(2)]: 'acceptEdits', [id(3)]: 'acceptEdits' })
      expect((await squads.setPermissionMode(current().id, 'ask')).memberModes).toEqual({ [id(2)]: 'acceptEdits', [id(3)]: 'ask' })
    })

    it('saves only a mode the developer\'s agent offers', async () => {
      await expect(squads.update(squad.id, developers({}, { agent: 'cursor', permissionMode: 'acceptEdits' }))).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await expect(squads.update(squad.id, developers({ permissionMode: 'plan' }))).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      const saved = await squads.update(squad.id, developers({ permissionMode: 'bypass' }, { agent: 'cursor', permissionMode: 'ask' }))
      expect(saved.members.map((member) => member.permissionMode)).toEqual([undefined, 'bypass', 'ask', undefined])
      // A reader's is not its to use, so not checked.
      expect((await squads.update(squad.id, { ...squad, members: squad.members.map((member) => member.id === id(4) ? { ...member, permissionMode: 'plan' } : member) })).members[3]?.permissionMode).toBe('plan')
    })

    it('saves a DSH developer\'s mode by the common name its native preset maps to', async () => {
      const saved = await squads.update(squad.id, developers({ agent: 'dsh', permissionMode: 'ask' }))
      expect(saved.members[1]).toMatchObject({ agent: 'dsh', permissionMode: 'ask' })
    })
  })

  it('asks the leader to split a refused work for three rounds, then retries its original instruction with the fallback once', async () => {
    const fallbackProfile = AgentProfile.parse({ id: id(41), name: 'Fallback', agent: 'claude', capability: 'develop', createdAt: 0, updatedAt: 0, archivedAt: null })
    const workerProfile = AgentProfile.parse({ id: id(40), name: 'Worker', agent: 'claude', capability: 'develop', fallbackProfileId: fallbackProfile.id, createdAt: 0, updatedAt: 0, archivedAt: null })
    const profiles = new Map([[workerProfile.id, workerProfile], [fallbackProfile.id, fallbackProfile]])
    squads.setProfiles((profileId) => profiles.get(profileId)!)
    await squads.update(squad.id, {
      ...squad,
      members: squad.members.map((member) => member.id === id(2) ? { ...member, profileId: workerProfile.id } : member.id === id(3) ? { ...member, profileId: fallbackProfile.id } : member)
    })
    await start()
    const root = await dispatch(id(2))
    await releaseLeader()
    const refusal = "I'm sorry, but I can't help with that request."
    const completeRefusal = async (workId: string, expected: 'failed' | 'cancelled' = 'failed') => {
      await waitFor(() => current().works.find((work) => work.id === workId)?.state === 'running')
      const work = current().works.find((each) => each.id === workId)!
      complete(workSession(work), refusal)
      await waitFor(() => current().works.find((each) => each.id === workId)?.state === expected)
      await waitFor(() => current().works.find((each) => each.id === workId)?.delivered === true)
      return current().works.find((each) => each.id === workId)!
    }

    const first = await completeRefusal(root.id)
    expect(first).toMatchObject({ refusalRound: 0, refusalRootId: root.id })
    expect(first.error).toContain('第 1/3 轮')
    expect(JSON.stringify(daemon.written(chats.get(leaderId()).sessionId!))).toContain('splitOf')
    await expect(squads.dispatch(leaderId(), id(2), 'retry the same instruction', 'develop', root.id))
      .rejects.toMatchObject({ reason: 'squad-refusal-split-required' })

    let parent = first
    for (let round = 1; round <= 3; round++) {
      const split = await squads.dispatch(leaderId(), id(2), `smaller part round ${round}`, 'develop', undefined, parent.id)
      expect(split).toMatchObject({ splitOf: parent.id, refusalRound: round, refusalRootId: root.id })
      expect(current().works.find((each) => each.id === parent.id)?.state).toBe('cancelled')
      await releaseLeader()
      parent = await completeRefusal(split.id, round === 3 ? 'cancelled' : 'failed')
      if (round < 3) expect(parent.error).toContain(`第 ${round + 1}/3 轮`)
    }

    await waitFor(() => current().works.some((work) => work.retryOf === root.id))
    const fallback = current().works.find((work) => work.retryOf === root.id)!
    expect(fallback.memberId).toBe(id(3))
    expect(fallback.instruction).toContain(root.instruction)
    expect(fallback.instruction).toContain('自动改派')

    const countBeforeFallbackResult = current().works.length
    await completeRefusal(fallback.id)
    expect(current().works).toHaveLength(countBeforeFallbackResult)
  })

  it('sends new work to an ordinary developer first, and allows the fallback after an ordinary attempt fails', async () => {
    const fallbackProfile = AgentProfile.parse({ id: id(41), name: '本地兜底执行员', agent: 'claude', capability: 'develop', createdAt: 0, updatedAt: 0, archivedAt: null })
    const workerProfile = AgentProfile.parse({ id: id(40), name: '流水线执行员', agent: 'claude', capability: 'develop', fallbackProfileId: fallbackProfile.id, createdAt: 0, updatedAt: 0, archivedAt: null })
    const profiles = new Map([[workerProfile.id, workerProfile], [fallbackProfile.id, fallbackProfile]])
    squads.setProfiles((profileId) => profiles.get(profileId)!)
    await squads.update(squad.id, {
      ...squad,
      members: squad.members.map((member) => member.id === id(2) ? { ...member, profileId: workerProfile.id } : member.id === id(3) ? { ...member, profileId: fallbackProfile.id } : member)
    })
    await start()
    await expect(dispatch(id(3))).rejects.toMatchObject({ reason: 'squad-fallback-not-first' })
    const work = await dispatch(id(2))
    await releaseLeader()
    daemon.exit(workSession(current().works.find((each) => each.id === work.id)!), 1)
    await waitFor(() => current().works.find((each) => each.id === work.id)?.delivered === true)
    await expect(squads.dispatch(leaderId(), id(3), 'continue the failed piece', 'develop', work.id))
      .resolves.toMatchObject({ memberId: id(3), retryOf: work.id })
  })

  it('asks the leader to judge a task before dispatching it, and a refusal before splitting it', async () => {
    await start()
    const said = () => JSON.stringify(daemon.written(chats.get(leaderId()).sessionId!))
    // Only the leader sees the whole task, so the judgment to hold a piece is asked of it, before
    // it hands the requirement down rather than instead of a refusal grinding three rounds.
    await waitFor(() => said().includes('派活前先自己判断'))
    // The lead dispatches against its own slots, so it is told how many it has rather than
    // discovering that work it dispatched only queues.
    await waitFor(() => said().includes('容量：'))
    const root = await dispatch(id(2))
    await releaseLeader()
    complete(workSession(current().works.find((work) => work.id === root.id)!), "I'm sorry, but I can't help with that request.")
    await waitFor(() => current().works.find((work) => work.id === root.id)?.delivered === true)
    expect(said()).toContain('先判断这次拒答是否成立')
    expect(said()).toContain('接手这一项')
  })

  it('marks the task as waiting on the user once the lead stops with work left', async () => {
    await start()
    const root = await dispatch(id(2))
    await releaseLeader()
    complete(workSession(current().works.find((work) => work.id === root.id)!), "I'm sorry, but I can't help with that request.")
    await waitFor(() => current().works.find((work) => work.id === root.id)?.delivered === true)
    complete(chats.get(leaderId()).sessionId!, 'what is left is yours')
    // The lead is out of its turn with a failed piece and nothing left to start. Without settling
    // this here, the task reads as running with nobody in it and the chat keeps offering an answer
    // to a turn that ended.
    await waitFor(() => service.get(taskId).awaitingInput === true)
    // The lead reaches for an agent it saw in the app rather than in its team.
    await expect(squads.dispatch(leaderId(), id(41), 'work for an agent outside the team', 'develop')).rejects.toMatchObject({ reason: 'squad-member-not-in-team' })
  })

  it('takes over a piece the leader judged its member right to refuse, and finishes the run without it', async () => {
    await start()
    const root = await dispatch(id(2))
    await releaseLeader()
    complete(workSession(current().works.find((work) => work.id === root.id)!), "I'm sorry, but I can't help with that request.")
    await waitFor(() => current().works.find((work) => work.id === root.id)?.delivered === true)
    const held = await squads.takeOver(leaderId(), root.id, '这一项要的就是勒索软件本体')
    expect(held.works.find((work) => work.id === root.id)).toMatchObject({ takenOver: true, delivered: true })
    expect(held.works.find((work) => work.id === root.id)?.error).toContain('这一项要的就是勒索软件本体')
    complete(chats.get(leaderId()).sessionId!, 'took that piece over')
    const other = await dispatch(id(3))
    // Nothing refused is not the leader's to take over: it retries or re-dispatches those.
    await expect(squads.takeOver(leaderId(), other.id, 'not refused')).rejects.toMatchObject({ reason: 'squad-work-not-refused' })
    await waitFor(() => current().works.find((work) => work.id === other.id)?.state === 'running')
    complete(workSession(current().works.find((work) => work.id === other.id)!), 'encrypted the directory')
    await waitFor(() => current().works.find((work) => work.id === other.id)?.state === 'completed')
    complete(chats.get(leaderId()).sessionId!, 'assembled the rest')
    // The taken-over piece is closed on purpose, so it does not hold the run back.
    await squads.finish(leaderId(), 'Delivered the rest')
    expect(current().works.find((work) => work.id === root.id)?.takenOver).toBe(true)
  })

  it('finishes a run whose failed work the leader waives through acknowledgeFailures', async () => {
    await start()
    const first = await dispatch(id(2))
    await releaseLeader()
    complete(workSession(current().works.find((work) => work.id === first.id)!), 'provider exploded', true)
    await waitFor(() => current().works.find((work) => work.id === first.id)?.delivered === true)
    // An unmentioned failure still holds the run back; a named one is waived with the delivery.
    await expect(squads.finish(leaderId(), 'shipped the rest')).rejects.toMatchObject({ reason: 'squad-work-unfinished' })
    await squads.finish(leaderId(), 'Shipped the rest; one piece waived', [first.id])
    const waived = current().works.find((work) => work.id === first.id)!
    expect(waived).toMatchObject({ dismissed: true, delivered: true })
    expect(waived.error).toContain('队长确认放弃')
    complete(chats.get(leaderId()).sessionId!, 'submitted')
    await waitFor(() => service.get(taskId).status === 'review')
    expect(current()).toMatchObject({ state: 'review', summary: 'Shipped the rest; one piece waived' })
  })

  it('wakes an idle leader with the failed blockers and pauses the run when nothing settles', async () => {
    await start()
    const first = await dispatch(id(2))
    await releaseLeader()
    complete(workSession(current().works.find((work) => work.id === first.id)!), 'provider exploded', true)
    await waitFor(() => current().works.find((work) => work.id === first.id)?.delivered === true)
    // The result wake's leader turn ends in another dead end: the run nudges twice, then pauses
    // for the user instead of reading as running with nobody in it.
    complete(chats.get(leaderId()).sessionId!, 'still cannot settle it')
    await waitFor(() => current().finishingNudge === 1)
    const nudged = changed.filter((run) => run.delivery?.id.startsWith('squad-finishing:'))
    expect(nudged[0]?.delivery?.text).toContain(first.id)
    expect(nudged[0]?.delivery?.text).toContain('acknowledgeFailures')
    await waitFor(() => Boolean(chats.get(leaderId()).sessionId))
    complete(chats.get(leaderId()).sessionId!, 'still cannot settle it')
    await waitFor(() => current().finishingNudge === 2)
    await waitFor(() => Boolean(chats.get(leaderId()).sessionId))
    complete(chats.get(leaderId()).sessionId!, 'still cannot settle it')
    await waitFor(() => current().state === 'paused')
    expect(service.get(taskId).awaitingInput).toBe(true)
    // The paused run takes the user back: a resume starts it again with a fresh nudge budget.
    await squads.resume(taskId)
    expect(current().state).toBe('running')
  })

  it('wakes an idle leader when a result turn ends without finishing, then pauses with the work waiting', async () => {
    await start()
    const first = await dispatch(id(2))
    await releaseLeader()
    complete(workSession(current().works.find((work) => work.id === first.id)!), '两台真机还在跑，后台轮询完成后我会继续回传产物、统计对账、落提交。')
    await waitFor(() => current().works.find((work) => work.id === first.id)?.delivered === true)
    // The completed work will never report back again, but the leader decided to wait for it and
    // only replied with text. Without a reminder this turn leaves the run waiting on nobody.
    complete(chats.get(leaderId()).sessionId!, '等它回来落提交，然后我再派后续。')
    await waitFor(() => current().finishingNudge === 1)
    const nudged = changed.filter((run) => run.delivery?.id.startsWith('squad-finishing:'))
    expect(nudged.at(-1)?.delivery?.text).toContain('所有成员工作都已结束')
    expect(nudged.at(-1)?.delivery?.text).toContain('completed 工作不能用 retryOf')
    expect(nudged.at(-1)?.delivery?.text).toContain('antumi_squad_finish')
    await waitFor(() => Boolean(chats.get(leaderId()).sessionId))
    complete(chats.get(leaderId()).sessionId!, '还是等它回来。')
    await waitFor(() => current().finishingNudge === 2)
    await waitFor(() => Boolean(chats.get(leaderId()).sessionId))
    complete(chats.get(leaderId()).sessionId!, '还是等它回来。')
    await waitFor(() => current().state === 'paused')
    expect(service.get(taskId).awaitingInput).toBe(true)
  })

  it('accepts multiple split children from one refused work in the same round', async () => {
    await start()
    const root = await dispatch(id(2))
    await releaseLeader()
    complete(workSession(current().works.find((work) => work.id === root.id)!), "I'm sorry, but I can't help with that request.")
    await waitFor(() => current().works.find((work) => work.id === root.id)?.state === 'failed')
    const left = await squads.dispatch(leaderId(), id(2), 'Split part A', 'develop', undefined, root.id)
    const right = await squads.dispatch(leaderId(), id(2), 'Split part B', 'develop', undefined, root.id)
    expect(left).toMatchObject({ splitOf: root.id, refusalRound: 1, refusalRootId: root.id })
    expect(right).toMatchObject({ splitOf: root.id, refusalRound: 1, refusalRootId: root.id })
    expect(current().works.find((work) => work.id === root.id)?.state).toBe('cancelled')
  })

  it('hands read-only work to a member on an agent with no read-only mode', async () => {
    const developer = await squads.create(withAgent(id(2), 'gemini'))
    expect(developer.members[1]).toMatchObject({ agent: 'gemini', capability: 'develop' })
    const run = await start()
    store.saveRun({ ...run, squad: developer })
    expect(await dispatch(id(2), 'readOnly')).toMatchObject({ memberId: id(2), capability: 'readOnly' })
  })

  it('takes no agent that only coordinates as a member', async () => {
    const profile = AgentProfile.parse({ id: id(5), name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true, createdAt: 0, updatedAt: 0, archivedAt: null })
    squads.setProfiles(() => profile)
    const link = { ...squad, members: squad.members.map((member) => member.id === id(2) ? { ...member, profileId: profile.id } : member) }
    await expect(squads.create(link)).rejects.toMatchObject({ reason: 'profile-coordinator' })
    squads.setProfiles(() => ({ ...profile, coordinator: false }))
    expect((await squads.create(link)).members[1]?.profileId).toBe(profile.id)
  })

  it.each([false, true])('carries a spent Gemini leader handoff into the next message (core restart: %s)', async (restart) => {
    const prepare = vi.spyOn(gemini.launch!, 'prepare').mockResolvedValue({ command: '/fake/gemini' })
    const ready = vi.spyOn(gemini.launch!, 'ready').mockResolvedValue(undefined)
    async function open(session: string) {
      await waitFor(() => Boolean(frameSent(session, 'initialize')))
      daemon.emit(session, { id: 'gemini-init', result: { protocolVersion: 1 } })
      await waitFor(() => Boolean(frameSent(session, 'session/new')))
      daemon.emit(session, { id: 'gemini-session', result: {
        sessionId: session, modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] },
        models: { currentModelId: 'pro', availableModels: [{ modelId: 'pro', name: 'Pro' }, { modelId: 'flash', name: 'Flash' }] }
      } })
    }
    try {
      await squads.update(squad.id, withAgent(squad.leaderId, 'gemini'))
      const starting = start()
      await open('pipe-1')
      const run = await starting
      const leader = chats.get(leaderId())
      daemon.emit('pipe-1', { id: 'gemini-prompt-1', error: { code: 429, message: 'Quota exceeded' } })
      await waitFor(() => chats.get(leader.id).chat?.turn === 'idle')
      const before = daemon.written('pipe-1')
      await squads.setMemberModel(run.id, squad.leaderId, { model: 'flash', effort: null })
      expect(daemon.written('pipe-1')).toEqual(before)
      expect(chats.get(leader.id)).toMatchObject({ sessionId: null, chatOptions: { model: 'flash' } })
      const resume = service.resumeChat(taskId)
      await open('pipe-2')
      await waitFor(() => Boolean(frameSent('pipe-2', 'session/set_model')))
      expect(frameSent('pipe-2', 'session/set_model')).toMatchObject({ params: { modelId: 'flash' } })
      daemon.emit('pipe-2', { id: 'gemini-initial-model', result: {} })
      await resume
      expect(chats.get(leader.id)).toMatchObject({ workspacePath: leader.workspacePath, workspaceReadOnly: true, readOnlyByInstruction: true, chatOptions: { model: 'flash', permissionMode: 'ask' } })
      expect(frameSent('pipe-2', 'session/prompt')).toBeUndefined()
      if (restart) {
        await squads.close()
        openServices()
        await chats.reconcile((await daemon.request('list', {})).sessions)
        await squads.reconcile()
      }
      await chats.send(leader.id, 'Continue with the existing team')
      const sent = JSON.stringify(frameSent('pipe-2', 'session/prompt'))
      expect(sent).toContain('Continue with the existing team')
      expect(sent).toContain('移交文件')
      const handoff = readFileSync(/移交文件 (\S+?)，/.exec(sent)![1]!, 'utf8')
      expect(handoff).toContain('Acceptance criteria')
      expect(handoff).toContain('负责拆分工作、派活和汇总结果')
      if (restart) {
        daemon.emit('pipe-2', { id: 'gemini-prompt-1', result: { stopReason: 'end_turn' } })
        await waitFor(() => chats.get(leader.id).chat?.turn === 'idle')
        await squads.close()
        openServices()
        await chats.reconcile((await daemon.request('list', {})).sessions)
        await squads.reconcile()
        await chats.send(leader.id, 'Continue again')
        const next = JSON.stringify(daemon.written('pipe-2').at(-1))
        expect(next).toContain('Continue again')
        expect(next).not.toContain('移交文件')
      }
      expect((await dispatch(id(2))).state).toBe('queued')
    } finally {
      prepare.mockRestore()
      ready.mockRestore()
    }
  })

  it('keeps an idle Codex leader available to answer a pending async question', async () => {
    await squads.update(squad.id, withAgent(squad.leaderId, 'codex'))
    const starting = start()
    await openCodex('pipe-1')
    const run = await starting
    const session = chats.get(leaderId()).sessionId!
    const turn = codexTurn(session, 'turn-1')
    daemon.emit(session, { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: {
      type: 'agentMessage', id: 'confirm', text: 'Continue?', delivery: 'async', questions: [{ title: 'Continue?' }]
    } } })
    turn.finish('completed')
    expect(chats.get(leaderId()).chat).toMatchObject({ turn: 'idle', request: { requestId: 'async:confirm' } })
    vi.spyOn(chats, 'chatCatalog').mockResolvedValue({ models: [
      { id: 'gpt-5', label: 'GPT-5', description: null, isDefault: false, efforts: [], serviceTiers: [] }
    ] })
    await expect(squads.setMemberModel(run.id, squad.leaderId, { model: 'gpt-5', effort: null })).rejects.toMatchObject({ reason: 'chat-busy' })
    expect(current().squad).toEqual(run.squad)
    await chats.respond(leaderId(), 'async:confirm', { decision: 'allow', answers: { q1: ['Yes'] } })
    expect(daemon.written(session).at(-1)).toMatchObject({ method: 'turn/start', params: { input: [{ text: 'Continue?\n→ Yes' }] } })
  })

  it('uses the run choices for a retried developer and the leader woken by its result across a restart', async () => {
    const profile = AgentProfile.parse({ id: id(5), name: 'Developer', agent: 'claude', capability: 'develop', permissions: { mode: 'acceptEdits' }, createdAt: 0, updatedAt: 0, archivedAt: null })
    squads.setProfiles(() => profile)
    const template = await squads.update(squad.id, { ...squad, members: squad.members.map((member) => member.id === id(2) ? { ...member, profileId: profile.id } : member) })
    const run = await start()
    const first = await dispatch(id(2))
    await releaseLeader()
    const developer = chats.get(current().works[0]!.conversationId!)
    writeFileSync(path.join(developer.workspacePath, 'pending.txt'), 'not committed')
    const next = await squads.setMemberModel(run.id, squad.leaderId, { model: 'haiku', effort: null })
    expect(next.squad.members[0]).toEqual({ ...run.squad.members[0], model: 'haiku' })
    expect(changed.at(-1)).toEqual(next)
    complete(developer.sessionId!, 'Limit reached', true)
    await waitFor(() => current().works[0]?.delivered === true)
    expect(daemon.spawns.at(-1)?.args).toContain('haiku')
    expect(daemon.spawns.at(-1)?.args).toContain('--resume')
    expect(JSON.stringify(userFrames(chats.get(leaderId()).sessionId!))).toContain('Limit reached')
    await squads.control(run.id, 'stop')
    const switched = await squads.setMemberModel(run.id, id(2), { model: 'sonnet', effort: 'high' })
    expect(switched.squad.members[1]).toEqual({ ...run.squad.members[1], model: 'sonnet', effort: 'high' })
    expect(switched.memberModes).toEqual(run.memberModes)
    expect(squads.list()).toEqual([template])
    await restartSquads()
    await squads.retry(run.id, first.id)
    await squads.control(run.id, 'resume')
    await waitFor(() => current().works[1]?.state === 'running')
    const retry = chats.get(current().works[1]!.conversationId!)
    expect(retry).toMatchObject({ workspacePath: developer.workspacePath, profile, chatOptions: { permissionMode: 'acceptEdits', model: 'sonnet', effort: 'high' } })
    expect(readFileSync(path.join(retry.workspacePath, 'pending.txt'), 'utf8')).toBe('not committed')
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'high']))
    expect(current().works[0]?.conversationId).toBe(developer.id)
    expect(chats.get(leaderId()).chatOptions?.model).toBe('haiku')
  })

  it('rejects busy members, invalid choices and closed runs without stopping work', async () => {
    const run = await start()
    const choice = { model: 'haiku', effort: null }
    await expect(squads.setMemberModel(run.id, squad.leaderId, choice)).rejects.toMatchObject({ reason: 'chat-busy' })
    await expect(squads.setMemberModel(run.id, id(9), choice)).rejects.toMatchObject({ reason: 'squad-member-invalid' })
    await expect(squads.setMemberModel(run.id, id(2), { ...choice, effort: 'high' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(daemon.killed).toEqual([])
    await dispatch(id(2))
    await releaseLeader()
    const session = workSession(current().works[0]!)
    await expect(squads.setMemberModel(run.id, id(2), choice)).rejects.toMatchObject({ reason: 'chat-busy' })
    expect(workSession(current().works[0]!)).toBe(session)
    expect(current().squad).toEqual(run.squad)
    await squads.cancel(taskId)
    await expect(squads.setMemberModel(run.id, id(2), choice)).rejects.toMatchObject({ reason: 'not-running' })
  })

  it('keeps the configured provider for a team and lets the leader replace a retired model', async () => {
    const credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    const providers = new ModelProviderStore(path.join(root, 'model-providers.json'), credentials)
    await providers.load()
    chats.setModelProviders(providers)
    const provider = await providers.save({
      id: null, name: 'Team gateway', preset: 'custom', agents: ['claude'], apiKey: 'team-key',
      anthropic: { baseUrl: 'http://127.0.0.1:4000', auth: 'auth_token', env: {} }, openai: null,
      models: [{ id: 'team-model', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'team-model', smallModel: 'team-model'
    })
    squad = await squads.update(squad.id, { ...squad, members: squad.members.map((member) => ({ ...member, modelProvider: provider.id, model: 'team-model' })) })
    await start()
    expect(chats.get(leaderId()).modelProvider).toBe(provider.id)
    await dispatch(id(2))
    await releaseLeader()
    const member = current().works[0]!
    expect(chats.get(member.conversationId!).modelProvider).toBe(provider.id)
    expect(daemon.spawns.every((spawn) => spawn.env?.ANTHROPIC_AUTH_TOKEN === 'team-key')).toBe(true)
    expect(daemon.spawns.every((spawn) => spawn.args.includes('team-model'))).toBe(true)

    await providers.save({ ...provider, apiKey: null, models: [{ ...provider.models[0]!, id: 'replacement' }], defaultModel: 'replacement', smallModel: 'replacement' })
    await expect(squads.setMemberModel(current().id, squad.leaderId, { model: 'haiku', effort: null })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(current().squad.members[0]?.model).toBe('team-model')
    await squads.setMemberModel(current().id, squad.leaderId, { model: 'replacement', effort: null })
    complete(workSession(member))
    await waitFor(() => current().works[0]?.delivered === true)
    expect(daemon.spawns.at(-1)?.args).toContain('replacement')
    expect(chats.get(leaderId()).modelProvider).toBe(provider.id)
  })

  it('launches a leader in the run’s mode, binds MCP scope before first dispatch and freezes the roster', async () => {
    let startupRoster: SquadRun | null | undefined
    chats.setGitGuard(async () => {
      const leader = chatsStore.byTask(taskId)
      if (startupRoster !== undefined || !leader?.workspaceReadOnly) return
      expect(squads.runs(taskId)).toEqual([])
      startupRoster = squads.roster(leader.id)
    })
    const run = await start()
    expect(startupRoster).toMatchObject({ id: run.id, squad: run.squad, leaderConversationId: leaderId() })
    expect(chats.get(leaderId())).toMatchObject({ taskId, workspaceReadOnly: true, readOnlyByInstruction: true, planOnly: false })
    expect(squads.roster(leaderId())?.leaderConversationId).toBe(leaderId())
    // In the run's mode with nothing fenced, and not in plan mode, where Claude would propose a
    // plan instead of handing work out.
    expect(daemon.spawns[0]?.args).not.toContain('--disallowedTools')
    await waitFor(() => JSON.stringify(daemon.written(chats.get(leaderId()).sessionId!)).includes('不要同时修改文件'))
    const args = daemon.spawns[0]?.args ?? []
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default')
    expect(daemon.spawns[0]?.args).not.toContain('--allow-dangerously-skip-permissions')
    await expect(chats.setOption(leaderId(), 'permissionMode', 'acceptEdits')).rejects.toMatchObject({ reason: 'squad-managed' })
    await expect(chats.setOption(leaderId(), 'model', 'haiku')).rejects.toMatchObject({ reason: 'squad-managed' })
    await squads.update(squad.id, { ...squad, name: 'Changed', members: squad.members.map((member) => ({ ...member, role: 'new role' })) })
    expect(current().squad.name).toBe(run.squad.name)
    expect(current().squad.members[1]?.role).toBe('implement')
    expect(service.get(taskId).status).toBe('running')
  })

  it('serializes developers, runs analysis in parallel and reports each result once', async () => {
    await start()
    const first = await dispatch(id(2)); const second = await dispatch(id(3)); const review = await dispatch(id(4), 'readOnly')
    await releaseLeader()
    await waitFor(() => current().works.filter((work) => work.state === 'running').length === 2)
    expect(current().works.find((work) => work.id === second.id)?.state).toBe('queued')
    const runningFirst = current().works.find((work) => work.id === first.id)!
    const runningReview = current().works.find((work) => work.id === review.id)!
    expect(chats.get(runningReview.conversationId!).workspaceReadOnly).toBe(true)
    expect(chats.list()).toEqual([])
    expect(chats.list(true)).toHaveLength(1)
    expect(chats.list(true, true)).toHaveLength(3)
    complete(workSession(runningFirst)); complete(workSession(runningReview), 'reviewed')
    await waitFor(() => current().works.filter((work) => work.delivered).length === 2)
    expect(current().works.find((work) => work.id === second.id)?.state).toBe('queued')
    await releaseLeader()
    await waitFor(() => current().works.find((work) => work.id === second.id)?.state === 'running')
    expect(chats.get(runningFirst.conversationId!).sessionId).toBeNull()
    await squads.reconcile()
    expect(chats.messages(leaderId()).filter((message) => message.role === 'user' && message.text.includes('成员工作结果'))).toHaveLength(1)
  })

  it('takes the user\'s message into a member\'s running turn, and nothing else from them', async () => {
    const timing = { ...STEER_TIMING }
    STEER_TIMING.settleMs = 50
    try {
      await start(); const work = await dispatch(id(2)); await releaseLeader()
      const running = current().works.find((each) => each.id === work.id)!
      const member = running.conversationId!
      expect(() => squads.guardUser(member, true)).toThrow(expect.objectContaining({ reason: 'squad-managed' }))
      expect(() => squads.guardUser(member)).not.toThrow()
      await chats.steer(member, 'Keep the public API as it is', [], 'steer-1')
      expect(chats.chatPage(member).items.find((item) => item.id === 'u:steer-1')).toMatchObject({ kind: 'user', steer: true })
      complete(workSession(running), 'implemented, public API unchanged')
      await waitFor(() => current().works.find((each) => each.id === work.id)?.state === 'completed')
      expect(current().works.find((each) => each.id === work.id)?.result).toBe('implemented, public API unchanged')
      expect(chats.chatPage(member).items.filter((item) => item.kind === 'turn')).toHaveLength(1)
      await expect(chats.steer(member, 'One more thing')).rejects.toMatchObject({ reason: 'squad-managed' })
    } finally { Object.assign(STEER_TIMING, timing) }
  })

  const providerError = { message: '503 from https://provider.invalid/private', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } }
  const frameSent = (sessionId: string, method: string) => daemon.written(sessionId)
    .find((frame) => typeof frame === 'object' && frame !== null && Reflect.get(frame, 'method') === method)

  async function openCodex(sessionId: string) {
    await waitFor(() => Boolean(frameSent(sessionId, 'initialize')))
    daemon.emit(sessionId, { id: 'antumi-init', result: {} })
    await waitFor(() => Boolean(frameSent(sessionId, 'thread/start')))
    daemon.emit(sessionId, { id: 'antumi-thread', result: { thread: { id: 'thread-1' } } })
  }

  function codexTurn(sessionId: string, id: string, error: { message: string; codexErrorInfo: unknown } = providerError) {
    const event = (method: string, params: object) => daemon.emit(sessionId, { method, params: { threadId: 'thread-1', ...params } })
    event('turn/started', { turn: { id } })
    return {
      error: (willRetry: boolean) => event('error', { error, willRetry, turnId: id }),
      finish: (status: 'completed' | 'failed' | 'interrupted', terminal: { message: string; codexErrorInfo?: unknown } = error) => {
        if (status === 'completed') event('item/completed', { turnId: id, item: { id: 'reply-' + id, type: 'agentMessage', text: 'implemented' } })
        event('turn/completed', { turn: { id, status, ...(status === 'failed' ? { error: terminal } : {}) } })
      }
    }
  }

  it.each([
    { terminal: { message: 'Turn failed' }, reason: 'model-unavailable' },
    { terminal: { message: 'Credentials rejected', codexErrorInfo: 'unauthorized' }, reason: 'credentials-invalid' }
  ] as const)('reports a Codex member failure once with $reason after writing back to the leader', async ({ terminal, reason }) => {
    const codexSquad = await squads.update(squad.id, withAgent(id(2), 'codex'))
    expect(codexSquad.members[1]?.agent).toBe('codex')
    await start()
    const work = await dispatch(id(2))
    const memberSession = 'pipe-' + (daemon.spawns.length + 1)
    complete(chats.get(leaderId()).sessionId!, 'delegated')
    await openCodex(memberSession)
    await waitFor(() => current().works[0]?.state === 'running' && Boolean(frameSent(memberSession, 'turn/start')))
    const turn = codexTurn(memberSession, 'member-turn')
    turn.error(true)
    expect(failures).toEqual([])
    expect(current().works[0]?.state).toBe('running')
    turn.error(false)
    expect(failures).toEqual([])
    turn.finish('failed', terminal)
    turn.finish('failed', terminal)
    await waitFor(() => current().works[0]?.delivered === true)
    await squads.reconcile()
    expect(store.run(current().id).works[0]).toMatchObject({ id: work.id, state: 'failed', error: terminal.message, delivered: true })
    expect(daemon.written(chats.get(leaderId()).sessionId!)).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: expect.objectContaining({ content: expect.stringContaining(terminal.message) }) })
    ]))
    expect(failures).toEqual([{ id: work.id, conversationId: leaderId(), kind: 'member', reason }])
  })

  it.each(['recovery', 'manual interruption', 'stop team'] as const)('keeps member %s quiet', async (outcome) => {
    await squads.update(squad.id, withAgent(id(2), 'codex'))
    await start()
    await dispatch(id(2))
    const session = 'pipe-' + (daemon.spawns.length + 1)
    complete(chats.get(leaderId()).sessionId!, 'delegated')
    await openCodex(session)
    await waitFor(() => current().works[0]?.state === 'running' && Boolean(frameSent(session, 'turn/start')))
    const turn = codexTurn(session, 'member-turn')
    turn.error(true)
    if (outcome === 'stop team') {
      await squads.control(current().id, 'stop')
      expect(current().works[0]?.state).toBe('cancelled')
    } else {
      if (outcome === 'manual interruption') await chats.interrupt(current().works[0]!.conversationId!)
      turn.finish(outcome === 'recovery' ? 'completed' : 'interrupted')
      await waitFor(() => current().works[0]?.delivered === true)
      if (outcome === 'recovery') expect(current().works[0]?.state).toBe('completed')
    }
    expect(failures).toEqual([])
  })

  it('reports a failed ordinary Codex turn once and still reports its later idle process exit', async () => {
    const creating = chats.create('codex', [])
    await openCodex('pipe-1')
    const conversation = await creating
    const session = conversation.sessionId!
    await chats.send(conversation.id, 'try and recover')
    const recovered = codexTurn(session, 'recovered')
    recovered.error(true)
    recovered.finish('completed')
    await chats.send(conversation.id, 'cancel this one')
    const cancelled = codexTurn(session, 'cancelled')
    await chats.interrupt(conversation.id)
    cancelled.finish('interrupted')
    await chats.send(conversation.id, 'fail this one')
    const failed = codexTurn(session, 'failed', { message: 'provider detail', codexErrorInfo: 'unauthorized' })
    failed.error(true)
    failed.error(false)
    expect(failures).toEqual([])
    failed.finish('failed', { message: 'Turn failed' })
    failed.finish('failed', { message: 'Turn failed' })
    const ended = chats.get(conversation.id)
    expect(ended.lastTurn?.state).toBe('failed')
    expect(ended).toMatchObject({ sessionId: session, chat: { turn: 'idle' } })
    expect(failures).toEqual([{ id: expect.any(String), conversationId: conversation.id, kind: 'turn', reason: 'credentials-invalid' }])
    daemon.exit(session, 1)
    const exited = summaries.at(-1)!
    expect(exited).toMatchObject({ sessionId: null, lastExit: { code: 1 } })
    expect(conversationAlert(ended, exited, () => false)).toBe('crashed')
    expect(failures).toEqual([{ id: expect.any(String), conversationId: conversation.id, kind: 'turn', reason: 'credentials-invalid' }])
  })

  it('keeps a usage-limited turn quiet, as its card tells of it and core goes on by itself', async () => {
    const creating = chats.create('codex', [])
    await openCodex('pipe-1')
    const conversation = await creating
    const session = conversation.sessionId!
    await chats.send(conversation.id, 'work until the limit')
    const limited = codexTurn(session, 'limited', { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' })
    limited.error(false)
    limited.finish('failed', { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' })
    await waitFor(() => chats.get(conversation.id).lastTurn?.state === 'failed')
    const items = chats.chatPage(conversation.id).items
    expect(items.some((item) => item.kind === 'usageLimit')).toBe(true)
    expect(failures).toEqual([])
  })

  it('releases the coordinator slot and advances with a capacity of one', async () => {
    chats.setCapacity({ maxConcurrentAgents: 1, agentConcurrency: { claude: 1 } }, () => squads.tick())
    await start(); const work = await dispatch(id(2)); await releaseLeader()
    expect(chats.get(leaderId()).sessionId).toBeNull()
    expect((await service.inUse()).has(taskId)).toBe(true)
    await expect(service.releaseAgent(taskId)).rejects.toMatchObject({ reason: 'worktree-in-use' })
    complete(workSession(current().works.find((each) => each.id === work.id)!))
    await waitFor(() => current().works[0]?.delivered === true)
    expect(chats.get(leaderId()).chat?.turn).toBe('running')
    expect(chats.get(current().works[0]!.conversationId!).sessionId).toBeNull()
  })

  it('never treats a failed worker as success and retries in a fresh work record', async () => {
    await start(); await dispatch(id(2)); await releaseLeader()
    daemon.exit(workSession(current().works[0]!), 1)
    await waitFor(() => current().works[0]?.state === 'failed')
    await waitFor(() => current().works[0]?.delivered === true)
    await expect(squads.finish(leaderId(), 'Done')).rejects.toMatchObject({ reason: 'squad-work-unfinished' })
    const retry = await squads.retry(current().id, current().works[0]!.id)
    expect(retry.works).toHaveLength(2)
    expect(retry.works[0]?.state).toBe('cancelled')
    expect(retry.works[1]).toMatchObject({ state: 'queued', conversationId: null, delivered: false })
    expect(retry.works[0]?.id).not.toBe(retry.works[1]?.id)
  })

  it('tells the leader to dispatch new work without retryOf', async () => {
    await start()
    await expect(squads.dispatch(leaderId(), id(2), 'Do this part', 'develop', '00000000-0000-0000-0000-000000000000')).rejects.toMatchObject({ reason: 'squad-work-not-retryable' })
    await expect(squads.dispatch(leaderId(), id(2), 'Do this part', 'develop', id(99))).rejects.toThrow(/不要传 retryOf/)
  })

  it('refuses a completed work as retryOf and points to a new dispatch', async () => {
    await start(); const work = await dispatch(id(2)); await releaseLeader()
    complete(workSession(current().works.find((each) => each.id === work.id)!))
    await waitFor(() => current().works[0]?.delivered === true)
    await expect(squads.dispatch(leaderId(), id(3), 'Review the follow-up', 'develop', current().works[0]!.id)).rejects.toThrow(/不要传 retryOf/)
  })

  it('moves to review only after explicit submission and a successful leader turn', async () => {
    await start()
    complete(chats.get(leaderId()).sessionId!, 'thinking')
    await squads.reconcile()
    expect(service.get(taskId).status).toBe('running')
    await chats.send(leaderId(), 'Submit after verification')
    await squads.finish(leaderId(), 'Implemented; tests passed')
    expect(service.get(taskId).status).toBe('running')
    complete(chats.get(leaderId()).sessionId!, 'submitted')
    await waitFor(() => service.get(taskId).status === 'review')
    expect(current()).toMatchObject({ state: 'review', summary: 'Implemented; tests passed' })
    expect(deliveries).toEqual([{ id: expect.any(String), taskId }])
    await squads.reconcile()
    expect(deliveries).toHaveLength(1)
  })

  it('pauses rather than submitting when the leader fails after asking to finish', async () => {
    await start(); await squads.finish(leaderId(), 'Done')
    daemon.exit(chats.get(leaderId()).sessionId!, 1)
    await waitFor(() => current().state === 'paused')
    expect(service.get(taskId).status).toBe('running')
  })

  it('keeps a pending finish summary when resume is called while the leader turn is still running', async () => {
    await start()
    await squads.finish(leaderId(), 'Implemented; tests passed')
    expect(current()).toMatchObject({ state: 'running', summary: 'Implemented; tests passed' })
    await service.resumeChat(taskId)
    expect(current()).toMatchObject({ state: 'running', summary: 'Implemented; tests passed' })
    complete(chats.get(leaderId()).sessionId!, 'submitted')
    await waitFor(() => service.get(taskId).status === 'review')
    expect(current()).toMatchObject({ state: 'review', summary: 'Implemented; tests passed' })
  })

  it('stops members and the queue, blocks reopening a retired member and resumes on the snapshot', async () => {
    await start(); await dispatch(id(2)); await dispatch(id(3)); await releaseLeader()
    const memberConversationId = current().works[0]!.conversationId!
    await squads.control(current().id, 'stop')
    expect(current().state).toBe('paused')
    expect(current().works.every((work) => work.state === 'cancelled')).toBe(true)
    expect(chats.get(memberConversationId).sessionId).toBeNull()
    await expect(chats.continue(memberConversationId)).rejects.toMatchObject({ reason: 'squad-managed' })
    squads.archive(squad.id, true)
    await squads.control(current().id, 'resume')
    expect(current().state).toBe('running')
    expect(chats.get(leaderId()).workspaceReadOnly).toBe(true)
  })

  it('switches the mode of work under way and to come, read-only work and the leader too', async () => {
    await start(); const first = await dispatch(id(2)); const review = await dispatch(id(4), 'readOnly'); await dispatch(id(3))
    await releaseLeader()
    await waitFor(() => current().works.filter((work) => work.state === 'running').length === 2)
    const developer = current().works.find((work) => work.id === first.id)!
    const reader = current().works.find((work) => work.id === review.id)!
    const modeSwitches = (conversationId: string) => daemon.written(chats.get(conversationId).sessionId!).filter((frame) => JSON.stringify(frame).includes('set_permission_mode'))
    // A member has no say of its own over its mode, only the run does.
    await expect(chats.setOption(developer.conversationId!, 'permissionMode', 'acceptEdits')).rejects.toMatchObject({ reason: 'squad-managed' })

    const run = await squads.setPermissionMode(current().id, 'acceptEdits')
    expect(run.permissionMode).toBe('acceptEdits')
    expect(changed.at(-1)?.permissionMode).toBe('acceptEdits')
    expect(modeSwitches(developer.conversationId!)).toEqual([expect.objectContaining({ request: expect.objectContaining({ subtype: 'set_permission_mode', mode: 'acceptEdits' }) })])
    expect(chats.get(developer.conversationId!).chatOptions?.permissionMode).toBe('acceptEdits')
    expect(modeSwitches(reader.conversationId!)).toEqual([expect.objectContaining({ request: expect.objectContaining({ subtype: 'set_permission_mode', mode: 'acceptEdits' }) })])
    expect(chats.get(reader.conversationId!)).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: true, chatOptions: { permissionMode: 'acceptEdits' } })
    expect(chats.get(leaderId())).toMatchObject({ workspaceReadOnly: true, chatOptions: { permissionMode: 'acceptEdits' } })

    complete(workSession(developer)); complete(workSession(reader), 'reviewed')
    await waitFor(() => current().works.filter((work) => work.delivered).length === 2)
    const spawned = daemon.spawns.length
    await releaseLeader()
    await waitFor(() => daemon.spawns.length > spawned)
    const args = daemon.spawns.at(-1)?.args ?? []
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits')
  })

  it('lets develop work under way finish in its mode when its agent was started without leave to bypass', async () => {
    await start(); const first = await dispatch(id(2))
    await releaseLeader()
    const developer = current().works.find((work) => work.id === first.id)!
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = await squads.setPermissionMode(current().id, 'bypass', true)
    logged.mockRestore()
    expect(run).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
    expect(changed.at(-1)).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
    expect(daemon.written(workSession(developer)).filter((frame) => JSON.stringify(frame).includes('set_permission_mode'))).toEqual([])
    expect(chats.get(developer.conversationId!).chatOptions?.permissionMode).toBe('ask')
  })
  it('refuses a mode the developers do not share or a run that is over, and keeps the new mode across a pause', async () => {
    const run = await start()
    await expect(squads.setPermissionMode(run.id, 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(squads.setPermissionMode(run.id, 'plan')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(current().permissionMode).toBe('ask')
    await squads.control(run.id, 'stop')
    await squads.setPermissionMode(run.id, 'acceptEdits')
    await squads.control(run.id, 'resume')
    expect(current()).toMatchObject({ state: 'running', permissionMode: 'acceptEdits' })
    await squads.cancel(taskId)
    await expect(squads.setPermissionMode(run.id, 'ask')).rejects.toMatchObject({ reason: 'not-running' })
  })

  it('rejects dispatch by members, developer work by readers and execution with unfinished dependencies', async () => {
    await start()
    await expect(dispatch(id(4))).rejects.toMatchObject({ reason: 'squad-member-invalid' })
    await dispatch(id(2)); await releaseLeader()
    await expect(squads.dispatch(current().works[0]!.conversationId!, id(3), 'bypass leader', 'develop')).rejects.toMatchObject({ reason: 'squad-not-leader' })
    await service.cancel(taskId, undefined)
    const dependency = service.create({ title: 'Dependency' })
    const task = service.create({ title: 'Blocked', repos: service.get(taskId).repos.map((repo) => repo.path), dependsOn: [dependency.id], squadId: squad.id })
    await expect(service.start(task.id)).rejects.toMatchObject({ reason: 'dependencies-unfinished' })
  })

  it('keeps independent worktrees for multiple repositories and shares them with the member', async () => {
    const repoPaths = ['api', 'web'].map((name) => {
      const repo = path.join(root, name); mkdirSync(repo); writeFileSync(path.join(repo, 'README.md'), name)
      execFileSync('git', ['init', '-q', repo]); execFileSync('git', ['-C', repo, 'add', 'README.md'])
      execFileSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@test', 'commit', '-qm', 'initial'])
      return repo
    })
    service.update({ id: taskId, repos: repoPaths })
    await start(); await dispatch(id(2)); await releaseLeader()
    const task = service.get(taskId)
    expect(task.repos.every((repo) => repo.worktreePath && repo.worktreePath !== repo.path)).toBe(true)
    expect(new Set(task.repos.map((repo) => repo.worktreePath)).size).toBe(2)
    expect(chats.get(current().works[0]!.conversationId!).projectPaths).toEqual(task.repos.map((repo) => repo.worktreePath))
    await squads.setMemberModel(current().id, squad.leaderId, { model: 'haiku', effort: null })
    expect(service.get(taskId).repos).toEqual(task.repos)
  })

  it('transfers a waiting plan without authorizing the original planner to execute', async () => {
    service.update({ id: taskId, squadId: null, agent: 'claude' })
    await service.start(taskId)
    const conversationId = leaderId()
    const session = chats.get(conversationId).sessionId!
    daemon.emit(session, { type: 'control_request', request_id: 'plan-transfer', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Accepted implementation' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(conversationId).chat?.turn === 'awaiting')
    const item = chats.chatPage(conversationId).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'plan-transfer')!
    const started = await squads.start(taskId, false, { permissionMode: 'ask' }, squad.id, { stageId: item.stageId, requestId: 'plan-transfer' })
    expect(started.plan).toMatchObject({ approved: true, markdown: '# Accepted implementation' })
    expect(started.conversationId).toBe(conversationId)
    expect(chats.get(conversationId).workspaceReadOnly).toBe(true)
    expect(daemon.killed.some((entry) => entry.sessionId === session)).toBe(true)
    expect(daemon.written(session).filter((frame) => JSON.stringify(frame).includes('"behavior":"allow"'))).toEqual([])
  })


  it('restores a running single-agent task after its squad handoff fails to launch', async () => {
    tasks.update(taskId, { squadId: null, agent: 'claude' })
    const target = await squads.create({ ...withAgent(id(1), 'codex'), name: 'Codex coordinator' })
    await service.start(taskId)
    const sessionId = chats.get(leaderId()).sessionId!
    daemon.emit(sessionId, { type: 'control_request', request_id: 'failed-handoff', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Propose a change' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(leaderId()).chat?.turn === 'awaiting')
    const item = chats.chatPage(leaderId()).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'failed-handoff')!
    const plan = { markdown: '# Original draft', agent: 'claude' as const, stageId: item.stageId, requestId: 'draft', approved: false, createdAt: Date.now() }
    const previous = tasks.update(taskId, { plan, launch: { permissionMode: 'plan' } })
    expect(previous.status).toBe('running')
    const startForTask = vi.spyOn(chats, 'startForTask').mockImplementationOnce(async () => {
      expect(service.get(taskId)).toMatchObject({ status: 'pending', agent: 'codex', squadId: target.id, launch: { permissionMode: 'ask' } })
      throw new Error('handoff launch failed')
    })

    await expect(squads.start(taskId, false, { permissionMode: 'ask' }, target.id, { stageId: item.stageId, requestId: 'failed-handoff' })).rejects.toThrow('handoff launch failed')
    expect(startForTask).toHaveBeenCalledOnce()
    expect(service.get(taskId)).toMatchObject({ status: 'running', agent: 'claude', squadId: null, plan, launch: previous.launch })
    expect(squads.runs(taskId)).toEqual([])
  })

  it.each([false, true])('continues the approved leader plan in the same conversation (retry: %s)', async (retry) => {
    const planned = await squads.start(taskId, false, { permissionMode: 'acceptEdits' }, squad.id, undefined, true)
    expect(planned).toMatchObject({ status: 'pending', squadId: squad.id, agent: 'claude', launch: { permissionMode: 'acceptEdits' } })
    expect(squads.runs(taskId)).toEqual([])
    const conversationId = leaderId()
    expect(chats.get(conversationId)).toMatchObject({ planOnly: true, agent: 'claude' })
    // No run yet: the planning leader has no squad tools to hand work out with.
    expect(squads.roster(conversationId)).toBeNull()
    const planning = chats.get(conversationId).sessionId!
    const brief = JSON.stringify(daemon.written(planning))
    expect(brief).toContain('你是队长')
    expect(brief).toContain('Second build')
    const planningArgs = daemon.spawns.at(-1)!.args
    const providerSession = planningArgs[planningArgs.indexOf('--session-id') + 1]
    daemon.emit(planning, { type: 'assistant', uuid: 'a-plan', message: { id: 'm-plan', content: [{ type: 'text', text: 'Read the code; here is the split.' }] }, parent_tool_use_id: null })
    daemon.emit(planning, { type: 'control_request', request_id: 'leader-plan', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Build does it, Review checks it' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(conversationId).chat?.turn === 'awaiting')
    expect(service.get(taskId).awaitingInput).toBe(true)
    const item = chats.chatPage(conversationId).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'leader-plan')!
    const approval = { stageId: item.stageId, requestId: 'leader-plan' }
    const start = (plan?: typeof approval) => squads.start(taskId, false, { permissionMode: 'acceptEdits' }, squad.id, plan)
    if (retry) {
      vi.spyOn(chats, 'startForTask').mockRejectedValueOnce(new Error('leader launch failed'))
      await expect(start(approval)).rejects.toThrow('leader launch failed')
      expect(service.get(taskId)).toMatchObject({
        status: 'pending', squadId: squad.id, conversationId,
        plan: { ...approval, approved: true, markdown: '# Build does it, Review checks it' }
      })
      expect(squads.runs(taskId)).toEqual([])
    }
    const started = await start(retry ? undefined : approval)
    expect(squads.runs(taskId)).toHaveLength(1)
    expect(started).toMatchObject({ status: 'running', conversationId, plan: { approved: true, markdown: '# Build does it, Review checks it' } })
    expect(current()).toMatchObject({ state: 'running', leaderConversationId: conversationId, permissionMode: 'acceptEdits' })
    expect(chats.get(conversationId)).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: true, planOnly: false, chatOptions: { permissionMode: 'acceptEdits' } })
    // The leader goes on from its own planning session rather than a fresh one.
    const leading = daemon.spawns.at(-1)!.args
    expect(leading.slice(leading.indexOf('--resume'), leading.indexOf('--resume') + 2)).toEqual(['--resume', providerSession])
    await waitFor(() => JSON.stringify(daemon.written(chats.get(conversationId).sessionId!)).includes('负责拆分工作、派活和汇总结果'))
    expect(daemon.written(planning).filter((frame) => JSON.stringify(frame).includes('"behavior":"allow"'))).toEqual([])
  })

  it('keeps the team and approved plan when another team given the plan fails to start, for a retry', async () => {
    await squads.start(taskId, false, { permissionMode: 'acceptEdits' }, squad.id, undefined, true)
    const conversationId = leaderId()
    daemon.emit(chats.get(conversationId).sessionId!, { type: 'control_request', request_id: 'leader-plan', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Hand it on' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(conversationId).chat?.turn === 'awaiting')
    const item = chats.chatPage(conversationId).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'leader-plan')!
    const approval = { stageId: item.stageId, requestId: 'leader-plan' }
    const target = await squads.create({ ...squad, name: 'Second team' })
    vi.spyOn(chats, 'startForTask').mockRejectedValueOnce(new Error('leader launch failed'))

    await expect(squads.start(taskId, false, { permissionMode: 'acceptEdits' }, target.id, approval)).rejects.toThrow('leader launch failed')
    expect(service.get(taskId)).toMatchObject({ status: 'pending', squadId: target.id, agent: 'claude', plan: { ...approval, approved: true, markdown: '# Hand it on' } })
    expect(squads.runs(taskId)).toEqual([])

    await squads.start(taskId, false, { permissionMode: 'acceptEdits' }, target.id)
    expect(squads.runs(taskId)).toHaveLength(1)
    expect(current()).toMatchObject({ state: 'running', squad: { id: target.id } })
    expect(service.get(taskId)).toMatchObject({ status: 'running', plan: { approved: true, markdown: '# Hand it on' } })
  })

  it('starts a leader with no agent of its own without the CLI\'s memory, while it plans and while it leads, as its members start', async () => {
    // What the launch turns off of Claude Code's own memory; null where it is left on.
    const memoryOff = (index = daemon.spawns.length - 1) => {
      const { args } = daemon.spawns[index]!
      return args.includes('--settings') ? JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}') : null
    }
    const off = { autoMemoryEnabled: false, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } }
    expect(squad.members.every((member) => !member.profileId && !member.profile)).toBe(true)
    // The user's own task, planned by one agent, keeps it.
    const own = service.create({ title: 'Own', details: 'Mine', repos: service.get(taskId).repos.map((repo) => repo.path), agent: 'claude' })
    await service.start(own.id)
    expect(squads.leads(chats.get(service.get(own.id).conversationId!))).toBe(false)
    expect(memoryOff()).toBeNull()
    // Planning for the squad: no run yet, and the conversation names none.
    await squads.start(taskId, false, { permissionMode: 'acceptEdits' }, squad.id, undefined, true)
    const conversationId = leaderId()
    expect(chats.get(conversationId)).toMatchObject({ planOnly: true, profile: null })
    expect(chats.get(conversationId).squadRunId ?? null).toBeNull()
    expect(squads.runs(taskId)).toEqual([])
    expect(squads.leads(chats.get(conversationId))).toBe(true)
    expect(memoryOff()).toEqual(off)
    const planning = chats.get(conversationId).sessionId!
    daemon.emit(planning, { type: 'assistant', uuid: 'a-plan', message: { id: 'm-plan', content: [{ type: 'text', text: 'Here is the split.' }] }, parent_tool_use_id: null })
    daemon.emit(planning, { type: 'control_request', request_id: 'leader-plan', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Build does it' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(conversationId).chat?.turn === 'awaiting')
    const item = chats.chatPage(conversationId).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'leader-plan')!
    // Leading it.
    const spawned = daemon.spawns.length
    await squads.start(taskId, false, { permissionMode: 'acceptEdits' }, squad.id, { stageId: item.stageId, requestId: 'leader-plan' })
    expect(daemon.spawns).toHaveLength(spawned + 1)
    expect(chats.get(conversationId)).toMatchObject({ workspaceReadOnly: true, planOnly: false })
    expect(memoryOff()).toEqual(off)
    // And the member it hands work to.
    const work = await dispatch(id(2))
    await releaseLeader()
    expect(chats.get(current().works.find((each) => each.id === work.id)!.conversationId!).squadRunId).toBe(current().id)
    expect(daemon.spawns).toHaveLength(spawned + 2)
    expect(memoryOff()).toEqual(off)
  })

  it('hands a leader that moves into the worktree its planning together with its brief', async () => {
    const repo = path.join(root, 'git-project')
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
    taskId = service.create({ title: 'Moved', details: 'Acceptance criteria', repos: [repo], squadId: squad.id }).id
    await squads.start(taskId, false, { permissionMode: 'ask' }, squad.id, undefined, true)
    const conversationId = leaderId()
    const planning = chats.get(conversationId).sessionId!
    daemon.emit(planning, { type: 'assistant', uuid: 'a-moved', message: { id: 'm-moved', content: [{ type: 'text', text: 'Split: Build, then Review.' }] }, parent_tool_use_id: null })
    daemon.emit(planning, { type: 'control_request', request_id: 'moved-plan', request: {
      subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Build, then Review' }, tool_use_id: 'plan-tool'
    } })
    await waitFor(() => chats.get(conversationId).chat?.turn === 'awaiting')
    const item = chats.chatPage(conversationId).items.find((entry) => entry.kind === 'approval' && entry.requestId === 'moved-plan')!
    await squads.start(taskId, false, { permissionMode: 'ask' }, squad.id, { stageId: item.stageId, requestId: 'moved-plan' })
    expect(current().state).toBe('running')
    const leading = chats.get(conversationId).sessionId!
    expect(chats.get(conversationId).workspacePath).not.toBe(realpathSync(repo))
    // One turn: the handoff of its planning, with the brief in it, so it leads rather than plans again.
    const sent = daemon.written(leading).filter((frame) => JSON.stringify(frame).includes('"type":"user"'))
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('handoffs')
    expect(JSON.stringify(sent[0])).toContain('负责拆分工作、派活和汇总结果')
  })

  it('picks a stopped planning leader up again as planning, not as a squad run', async () => {
    await squads.start(taskId, false, { permissionMode: 'ask' }, squad.id, undefined, true)
    const conversationId = leaderId()
    await chats.stop(conversationId)
    const resumed = await service.resumeChat(taskId)
    expect(resumed.status).toBe('pending')
    expect(chats.get(conversationId)).toMatchObject({ planOnly: true, workspaceReadOnly: false })
    expect(squads.runs(taskId)).toEqual([])
  })

  it('dispatches and delivers when Claude turns leave background commands running', async () => {
    await start()
    const leaderSession = chats.get(leaderId()).sessionId!
    background(leaderSession, 'leader-watch', 'tail -f coordination.log')
    await dispatch(id(2))
    await squads.reconcile()
    expect(current().works[0]?.state).toBe('queued')
    complete(leaderSession, 'delegated')
    expect(chats.get(leaderId()).chat?.turn).toBe('running')
    await waitFor(() => current().works[0]?.state === 'running')
    const memberId = current().works[0]!.conversationId!
    const memberSession = workSession(current().works[0]!)
    background(memberSession, 'member-preview', 'pnpm dev')
    complete(memberSession, 'Preview verified')
    expect(chats.get(memberId).chat?.turn).toBe('running')
    await waitFor(() => current().works[0]?.delivered === true)
    expect(chats.chatPage(memberId).items).toContainEqual(expect.objectContaining({ id: 't:member-preview', status: 'interrupted', background: true }))
    expect(current().works[0]).toMatchObject({ state: 'completed', result: expect.stringContaining('已停止后台工作：pnpm dev') })
    expect(chats.messages(leaderId()).filter((message) => message.role === 'user' && message.text.includes('已停止后台工作：pnpm dev') && message.text.includes('Preview verified'))).toHaveLength(1)
  })

  it('delivers to a leader with a background command and can submit after its next turn', async () => {
    await start()
    const build = await dispatch(id(2))
    const review = await dispatch(id(4), 'readOnly')
    await releaseLeader()
    await waitFor(() => current().works.every((work) => work.state === 'running'))
    complete(workSession(current().works.find((work) => work.id === build.id)!))
    await waitFor(() => current().works.find((work) => work.id === build.id)?.delivered === true)
    const leaderSession = chats.get(leaderId()).sessionId!
    background(leaderSession, 'leader-watch', 'tail -f coordination.log')
    complete(workSession(current().works.find((work) => work.id === review.id)!), 'reviewed')
    await waitFor(() => current().works.find((work) => work.id === review.id)?.state === 'completed')
    expect(current().works.find((work) => work.id === review.id)?.delivered).toBe(false)
    complete(leaderSession, 'waiting for the review')
    await waitFor(() => current().works.find((work) => work.id === review.id)?.delivered === true)
    expect(chats.get(leaderId()).sessionId).toBe(leaderSession)
    await squads.finish(leaderId(), 'Implemented and reviewed')
    complete(leaderSession, 'submitted')
    await waitFor(() => service.get(taskId).status === 'review')
  })

  it.each([false, true])('delivers a Codex developer result to a Claude leader (background command: %s)', async (background) => {
    await squads.update(squad.id, { ...squad, members: squad.members.map((member) => member.id === id(2) ? { ...member, agent: 'codex' } : member) })
    await start(); await dispatch(id(2))
    const sessionId = `pipe-${daemon.spawns.length + 1}`
    const asked = (method: string) => daemon.written(sessionId).some((frame) => JSON.stringify(frame).includes(`"method":"${method}"`))
    complete(chats.get(leaderId()).sessionId!, 'delegated to Codex')
    await waitFor(() => asked('initialize'))
    daemon.emit(sessionId, { id: 'antumi-init', result: {} })
    await waitFor(() => asked('thread/start'))
    daemon.emit(sessionId, { id: 'antumi-thread', result: { thread: { id: 'codex-thread' } } })
    await waitFor(() => current().works[0]?.state === 'running')
    await waitFor(() => asked('turn/start'))
    const frame = daemon.written(sessionId).find((entry) => typeof entry === 'object' && entry !== null && Reflect.get(entry, 'method') === 'turn/start')
    if (typeof frame !== 'object' || frame === null) throw new Error('missing turn request')
    daemon.emit(sessionId, { id: Reflect.get(frame, 'id'), result: { turn: { id: 'codex-turn', status: 'inProgress' } } })
    if (background) {
      daemon.emit(sessionId, { method: 'item/started', params: { threadId: 'codex-thread', turnId: 'codex-turn', item: { type: 'commandExecution', id: 'preview', command: 'pnpm dev', status: 'inProgress' } } })
    }
    daemon.emit(sessionId, { method: 'item/completed', params: { threadId: 'codex-thread', turnId: 'codex-turn', item: { type: 'agentMessage', id: 'codex-result', text: 'Codex implemented and tested the change', phase: 'final_answer' } } })
    await squads.reconcile()
    expect(current().works[0]).toMatchObject({ state: 'running', delivered: false })
    daemon.emit(sessionId, { method: 'turn/completed', params: { threadId: 'codex-thread', turn: { id: 'codex-turn', status: 'completed', error: null } } })
    const memberId = current().works[0]!.conversationId!
    if (background) {
      expect(chats.get(memberId).chat?.turn).toBe('running')
      expect(chats.chatPage(memberId).items).toContainEqual(expect.objectContaining({ id: 't:preview', status: 'running', background: true }))
    }
    await waitFor(() => current().works[0]?.delivered === true)
    const result = background
      ? '（成员会话结束时，已停止后台工作：pnpm dev）\n\nCodex implemented and tested the change'
      : 'Codex implemented and tested the change'
    expect(current().works[0]).toMatchObject({ state: 'completed', result })
    if (background) {
      expect(chats.chatPage(memberId).items).toContainEqual(expect.objectContaining({ id: 't:preview', status: 'interrupted', background: true }))
    }
    expect(chats.get(memberId)).toMatchObject({ agent: 'codex', sessionId: null })
    expect(chats.get(leaderId()).agent).toBe('claude')
    expect(chats.messages(leaderId()).filter((message) => message.role === 'user' && message.text.includes(JSON.stringify(result)))).toHaveLength(1)
  })

  it.each(['core stayed up', 'core restarted', 'core restarted during an autonomous turn'])('pauses a lost leader with no remaining work and resumes the same task (%s)', async (restart) => {
    const run = await start()
    const leader = chats.get(leaderId())
    const marker = path.join(leader.workspacePath, 'in-progress.txt')
    writeFileSync(marker, 'local edits')
    expect(run.works).toEqual([])
    expect(leader.chat?.turn).toBe('running')
    if (restart === 'core restarted during an autonomous turn') {
      complete(leader.sessionId!, 'waiting for a background result')
      daemon.emit(leader.sessionId!, { type: 'system', subtype: 'init', session_id: 'leader' })
      expect(chats.get(leader.id).chat?.turn).toBe('running')
    }
    if (restart !== 'core stayed up') {
      await squads.close()
      daemon = fakeChatDaemon()
      daemon.reply = () => {}
      openServices()
    } else {
      await restartSquads()
    }
    await chats.reconcile([], Date.now() + 1)
    await squads.reconcile()
    expect(chats.get(leader.id).sessionId).toBeNull()
    expect(current()).toMatchObject({ id: run.id, state: 'paused' })
    expect(service.get(taskId)).toMatchObject({ status: 'running', awaitingInput: true })
    await squads.control(run.id, 'resume')
    expect(current()).toMatchObject({ id: run.id, state: 'running', leaderConversationId: leader.id })
    expect(chats.get(leader.id).sessionId).not.toBeNull()
    expect(chats.get(leader.id).workspacePath).toBe(leader.workspacePath)
    expect(readFileSync(marker, 'utf8')).toBe('local edits')
    expect(chats.chatPage(leader.id).items.filter((item) => item.id === `u:squad-opening:${run.id}`)).toHaveLength(1)
  })

  it('continues queued work and delivers its result after losing the leader', async () => {
    await start()
    const work = await dispatch(id(2))
    await restartSquads()
    await chats.reconcile([], Date.now() + 1)
    await squads.reconcile()
    await waitFor(() => current().works[0]?.state === 'running')
    expect(current().state).toBe('running')
    expect(current().works[0]?.id).toBe(work.id)
    complete(workSession(current().works[0]!))
    await waitFor(() => current().works[0]?.delivered === true)
    expect(chats.get(leaderId()).chat?.turn).toBe('running')
  })

  it('keeps a completed leader turn waiting for input after its idle process exits', async () => {
    await start()
    complete(chats.get(leaderId()).sessionId!, 'waiting for instructions')
    await chats.stop(leaderId())
    await restartSquads()
    await squads.reconcile()
    expect(current().state).toBe('running')
    expect(service.get(taskId).awaitingInput).toBe(true)
  })

  it('restores live work from persistence without spawning a second developer', async () => {
    await start(); await dispatch(id(2)); await releaseLeader()
    const sessionId = workSession(current().works[0]!)
    const before = daemon.spawns.length
    await squads.close()
    squads = new SquadService(new SquadStore(path.join(root, 'antumi.db')), service, chats, { squad: () => {}, run: () => {} })
    service.setSquads(squads)
    await squads.reconcile()
    expect(workSession(current().works[0]!)).toBe(sessionId)
    expect(daemon.spawns).toHaveLength(before)
    complete(sessionId)
    await waitFor(() => current().works[0]?.delivered === true)
  })

  async function timeOutWake() {
    await start(); await dispatch(id(2)); await releaseLeader()
    const resume = vi.spyOn(service, 'resumeSquadLeader').mockRejectedValueOnce(new Rejection('chat-start-timeout'))
    complete(workSession(current().works[0]!))
    await waitFor(() => current().delivery?.wakeRetry?.failures === 1)
    return resume
  }

  it('backs off across ticks and restart, then delivers the original batch once', async () => {
    const resume = await timeOutWake()
    const batch = current().delivery!
    await restartSquads()
    await squads.reconcile()
    expect(resume).toHaveBeenCalledTimes(1)
    await waitFor(() => current().works[0]?.delivered === true)
    expect(resume).toHaveBeenCalledTimes(2)
    expect(chats.messages(leaderId()).filter((entry) => entry.eventKey === `chat:${batch.id}:user`)).toHaveLength(1)
  })

  it('pauses on the third timeout and retains the batch for manual resume', async () => {
    const resume = await timeOutWake()
    const batch = current().delivery!
    await restartSquads()
    store.patchRun(current().id, { delivery: { ...batch, wakeRetry: { failures: 2, retryAt: Date.now() - 1 } } })
    resume.mockRejectedValueOnce(new Rejection('chat-start-timeout'))
    await squads.reconcile()
    expect(current()).toMatchObject({ state: 'paused', delivery: { id: batch.id, wakeRetry: { failures: 3, retryAt: null } } })
    expect(service.get(taskId).awaitingInput).toBe(true)
    resume.mockRejectedValueOnce(new Rejection('chat-start-timeout'))
    await squads.control(current().id, 'resume')
    await waitFor(() => current().delivery?.wakeRetry?.failures === 1)
    expect(current().delivery?.id).toBe(batch.id)
    await waitFor(() => current().works[0]?.delivered === true)
    expect(current().delivery).toBeNull()
  })

  it('honours a user stop during backoff', async () => {
    const resume = await timeOutWake()
    await squads.control(current().id, 'stop')
    await squads.reconcile()
    expect(current()).toMatchObject({ state: 'paused', delivery: null })
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('deduplicates a persisted result batch even when delivery acknowledgement was lost', async () => {
    await start(); await dispatch(id(2)); await releaseLeader()
    complete(workSession(current().works[0]!))
    await waitFor(() => current().works[0]?.delivered === true)
    const message = chats.messages(leaderId()).findLast((entry) => entry.role === 'user' && entry.eventKey.startsWith('chat:squad-results:'))!
    const ref = message.eventKey.slice('chat:'.length, -':user'.length)
    const persisted = new SquadStore(path.join(root, 'antumi.db'))
    persisted.patchRun(current().id, { delivery: { id: ref, workIds: [current().works[0]!.id], text: message.text }, works: current().works.map((work) => ({ ...work, delivered: false })) })
    persisted.close()
    await squads.close()
    squads = new SquadService(new SquadStore(path.join(root, 'antumi.db')), service, chats, { squad: () => {}, run: () => {} })
    service.setSquads(squads)
    complete(chats.get(leaderId()).sessionId!, 'considering next step')
    await squads.reconcile()
    expect(current().delivery).toBeNull()
    expect(current().works[0]?.delivered).toBe(true)
    expect(chats.messages(leaderId()).filter((entry) => entry.eventKey === message.eventKey)).toHaveLength(1)
  })

  it('keeps work open while its member waits for approval and makes the task actionable', async () => {
    await start(); await dispatch(id(2)); await releaseLeader()
    const work = current().works[0]!
    daemon.emit(workSession(work), { type: 'control_request', request_id: 'edit-approval', request: {
      subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: path.join(root, 'project', 'new.ts'), content: 'new code' }, tool_use_id: 'edit-tool'
    } })
    await waitFor(() => current().works[0]?.state === 'awaiting')
    expect(service.get(taskId).awaitingInput).toBe(true)
    await expect(squads.finish(leaderId(), 'Done')).rejects.toMatchObject({ reason: 'squad-work-unfinished' })
    await chats.respond(work.conversationId!, 'edit-approval', { decision: 'allow' })
    complete(workSession(work))
    await waitFor(() => current().works[0]?.state === 'completed')
  })

  it('preserves task work on cancellation, allows reopening and deletes only owned records', async () => {
    await start(); await dispatch(id(2)); await releaseLeader()
    const conversationId = current().works[0]!.conversationId!
    await service.cancel(taskId, 'paused delivery')
    expect(service.get(taskId).status).toBe('abandoned')
    const reopened = service.reopen(taskId)
    if (reopened.status === 'pending') await service.start(taskId)
    else await service.resumeChat(taskId)
    expect(service.get(taskId).status).toBe('running')
    await service.delete(taskId)
    expect(() => chats.get(conversationId)).toThrow()
    expect(squads.list()).toHaveLength(1)
    expect(() => service.get(taskId)).toThrow()
  })

  describe('scoped isolated development', () => {
    function isolatedGitTask() {
      const repo = path.join(root, 'isolated-project')
      mkdirSync(repo)
      writeFileSync(path.join(repo, 'base.txt'), 'base\n')
      execFileSync('git', ['init', '-q', '-b', 'main', repo])
      execFileSync('git', ['-C', repo, 'add', '-A'])
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'])
      service.update({ id: taskId, repos: [repo] })
      return repo
    }
    function umbrellaGitTask() {
      const workspace = path.join(root, 'umbrella-workspace')
      for (const name of ['harbor', 'harbor-ui']) {
        const repo = path.join(workspace, name)
        mkdirSync(path.join(repo, 'src'), { recursive: true })
        writeFileSync(path.join(repo, 'src', 'base.txt'), 'base\n')
        execFileSync('git', ['init', '-q', '-b', 'main', repo])
        execFileSync('git', ['-C', repo, 'add', '-A'])
        execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'])
      }
      service.update({ id: taskId, repos: [workspace] })
      return { workspace, harbor: path.join(workspace, 'harbor'), ui: path.join(workspace, 'harbor-ui') }
    }
    async function scoped(memberId: string, body: string, scope: string[]) {
      return squads.dispatch(leaderId(), memberId, body, 'develop', undefined, undefined, scope)
    }
    function change(work: SquadWork, file: string, content: string, index = 0) {
      const dir = work.worktree!.repos[index]!.dir
      writeFileSync(path.join(dir, file), content)
      execFileSync('git', ['-C', dir, 'add', file])
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', `change ${file}`])
    }

    it('runs scoped developers together in private worktrees and merges their disjoint commits serially', async () => {
      const repo = isolatedGitTask()
      await start()
      const label = path.basename(service.get(taskId).repos[0]!.worktreePath!)
      const a = await scoped(id(2), 'Implement A', [`${label}/a.txt`])
      const b = await scoped(id(3), 'Implement B', [`${label}/b.txt`])
      await releaseLeader()
      await waitFor(() => current().works.filter((work) => work.state === 'running').length === 2)
      const workA = current().works.find((work) => work.id === a.id)!
      const workB = current().works.find((work) => work.id === b.id)!
      expect(workA.worktree?.repos[0]?.dir).not.toBe(service.get(taskId).repos[0]!.worktreePath)
      expect(workB.worktree?.repos[0]?.dir).not.toBe(workA.worktree?.repos[0]?.dir)
      expect(workA.worktree?.repos[0]?.base).toBe(workB.worktree?.repos[0]?.base)
      change(workA, 'a.txt', 'from A\n')
      change(workB, 'b.txt', 'from B\n')
      complete(workSession(workA), 'A finished')
      await waitFor(() => current().works.find((work) => work.id === a.id)?.state === 'completed')
      complete(workSession(workB), 'B finished')
      await waitFor(() => current().works.find((work) => work.id === b.id)?.state === 'completed')
      const integration = service.get(taskId).repos[0]!.worktreePath!
      expect(readFileSync(path.join(integration, 'a.txt'), 'utf8')).toBe('from A\n')
      expect(readFileSync(path.join(integration, 'b.txt'), 'utf8')).toBe('from B\n')
      expect(current().works.find((work) => work.id === b.id)?.merge).toMatchObject({ state: 'merged' })
      expect(current().works.find((work) => work.id === b.id)?.result).toContain('rebase 到任务主线')
      expect(repo).toContain('isolated-project')
    })

    it('discovers Git repositories under a non-Git workspace root and gives scoped work private worktrees for each', async () => {
      const { harbor, ui } = umbrellaGitTask()
      await start()
      const a = await scoped(id(2), 'Change harbor', ['harbor/src/a.txt'])
      const b = await scoped(id(3), 'Change harbor-ui', ['harbor-ui/src/b.txt'])
      await releaseLeader()
      await waitFor(() => current().works.filter((work) => work.state === 'running').length === 2)
      const workA = current().works.find((work) => work.id === a.id)!
      const workB = current().works.find((work) => work.id === b.id)!
      expect(workA.worktree?.repos.map((repo) => repo.source)).toEqual([harbor, ui])
      expect(workB.worktree?.repos.map((repo) => repo.source)).toEqual([harbor, ui])
      expect(new Set([...workA.worktree!.repos, ...workB.worktree!.repos].map((repo) => repo.dir)).size).toBe(4)
      const promptA = chats.messages(workA.conversationId!).find((message) => message.role === 'user')?.text ?? ''
      expect(chats.get(workA.conversationId!).projectPaths).toEqual(workA.worktree!.repos.map((repo) => repo.dir))
      expect(promptA).toContain(workA.worktree!.repos[0]!.dir)
      expect(promptA).toContain(workA.worktree!.repos[1]!.dir)
      expect(promptA).toContain('本任务涉及多个项目')
      let checkPaths: string[] = []
      service.setWorktreeSetup({
        requireTrusted: async () => [],
        setUp: async () => [],
        check: async (_conversationId, repos) => { checkPaths = repos.map((repo) => repo.path); return [] }
      })
      change(workA, 'src/a.txt', 'from A\n', 0)
      change(workB, 'src/b.txt', 'from B\n', 1)
      complete(workSession(workA), 'A finished')
      await waitFor(() => current().works.find((work) => work.id === a.id)?.state === 'completed')
      complete(workSession(workB), 'B finished')
      await waitFor(() => current().works.find((work) => work.id === b.id)?.state === 'completed')
      expect(readFileSync(path.join(harbor, 'src', 'a.txt'), 'utf8')).toBe('from A\n')
      expect(readFileSync(path.join(ui, 'src', 'b.txt'), 'utf8')).toBe('from B\n')
      expect(checkPaths).toEqual([harbor, ui])
    })

    it('queues an overlapping scope until the active developer has integrated', async () => {
      isolatedGitTask()
      await start()
      const label = path.basename(service.get(taskId).repos[0]!.worktreePath!)
      await scoped(id(2), 'First shared file', [`${label}/shared.txt`])
      await scoped(id(3), 'Second shared file', [`${label}/shared.txt`])
      await releaseLeader()
      await waitFor(() => current().works.some((work) => work.state === 'running'))
      expect(current().works.filter((work) => work.state === 'running')).toHaveLength(1)
      expect(current().works.filter((work) => work.state === 'queued')).toHaveLength(1)
      complete(workSession(current().works.find((work) => work.state === 'running')!))
      await waitFor(() => current().works.filter((work) => work.state === 'completed').length === 1)
      await waitFor(() => current().works.find((work) => work.state === 'completed')?.delivered === true)
      complete(chats.get(leaderId()).sessionId!, 'first result received; continue with the queued work')
      await waitFor(() => current().works.some((work) => work.state === 'running'))
      complete(workSession(current().works.find((work) => work.state === 'running')!))
      await waitFor(() => current().works.filter((work) => work.state === 'completed').length === 2)
    }, 15_000)

    it('rejects out-of-scope commits before merge, keeps the branch, and retries on the same worktree', async () => {
      isolatedGitTask()
      await start()
      const label = path.basename(service.get(taskId).repos[0]!.worktreePath!)
      const work = await scoped(id(2), 'Only touch a.txt', [`${label}/a.txt`])
      await releaseLeader()
      await waitFor(() => current().works[0]?.state === 'running')
      const running = current().works[0]!
      change(running, 'outside.txt', 'not allowed\n')
      complete(workSession(running), 'finished with an out-of-scope file')
      await waitFor(() => current().works[0]?.state === 'failed')
      const failed = current().works[0]!
      expect(failed.error).toContain('超出了派发 scope')
      expect(failed.merge).toMatchObject({ state: 'rejected' })
      expect(() => readFileSync(path.join(service.get(taskId).repos[0]!.worktreePath!, 'outside.txt'))).toThrow()
      const retry = await squads.dispatch(leaderId(), id(2), 'Only touch a.txt, remove the other file', 'develop', work.id)
      expect(retry.worktree).toEqual(failed.worktree)
      expect(retry.scope).toEqual(failed.scope)
      expect(retry.merge).toBeUndefined()
      await waitFor(() => chats.get(leaderId()).chat?.turn === 'running')
      complete(chats.get(leaderId()).sessionId!, 'retried the failed work')
      await waitFor(() => current().works.find((each) => each.id === retry.id)?.state === 'running')
      const retried = current().works.find((each) => each.id === retry.id)!
      expect(chats.get(retried.conversationId!).projectPaths).toEqual(retried.worktree!.repos.map((repo) => repo.dir))
      const retriedDir = retried.worktree!.repos[0]!.dir
      rmSync(path.join(retriedDir, 'outside.txt'))
      execFileSync('git', ['-C', retriedDir, 'add', '-A'])
      execFileSync('git', ['-C', retriedDir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'remove out-of-scope file'])
      change(retried, 'a.txt', 'fixed scope\n')
      complete(workSession(retried), 'fixed scope')
      await waitFor(() => current().works.find((each) => each.id === retry.id)?.state === 'completed')
      expect(readFileSync(path.join(service.get(taskId).repos[0]!.worktreePath!, 'a.txt'), 'utf8')).toBe('fixed scope\n')
    }, 15_000)

    it('rolls the task back when the post-merge project check fails, while keeping the worker branch', async () => {
      isolatedGitTask()
      await start()
      const label = path.basename(service.get(taskId).repos[0]!.worktreePath!)
      await scoped(id(2), 'Implement A', [`${label}/a.txt`])
      await releaseLeader()
      await waitFor(() => current().works[0]?.state === 'running')
      const running = current().works[0]!
      change(running, 'a.txt', 'from A\n')
      let checks = 0
      service.setWorktreeSetup({
        requireTrusted: async () => [],
        setUp: async () => [],
        check: async () => {
          checks += 1
          expect(current().works[0]?.merge).toMatchObject({ state: 'pending', before: expect.any(Object) })
          return ['tests failed after merge']
        }
      })
      complete(workSession(running), 'A finished')
      await waitFor(() => current().works[0]?.state === 'failed')
      const failed = current().works[0]!
      expect(checks).toBe(1)
      expect(failed.error).toContain('项目检查未通过')
      expect(failed.error).toContain('tests failed after merge')
      expect(failed.merge).toMatchObject({ state: 'rejected' })
      expect(() => readFileSync(path.join(service.get(taskId).repos[0]!.worktreePath!, 'a.txt'))).toThrow()
      expect(execFileSync('git', ['--no-optional-locks', '-C', isolatedGitTaskPath(), 'show', `${running.worktree!.branch}:a.txt`], { encoding: 'utf8' })).toBe('from A\n')
    })

    it('integrates a scoped work across every writable repository of the task', async () => {
      const repos = ['api', 'web'].map((name) => {
        const repo = path.join(root, name); mkdirSync(repo); writeFileSync(path.join(repo, 'base.txt'), `${name}\n`)
        execFileSync('git', ['init', '-q', '-b', 'main', repo])
        execFileSync('git', ['-C', repo, 'add', 'base.txt'])
        execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'])
        return repo
      })
      service.update({ id: taskId, repos })
      await start()
      const task = service.get(taskId)
      const labels = task.repos.map((repo) => path.basename(repo.worktreePath!))
      const work = await scoped(id(2), 'Change both repositories', [`${labels[0]}/api.txt`, `${labels[1]}/web.txt`])
      await releaseLeader()
      await waitFor(() => current().works[0]?.state === 'running')
      const running = current().works[0]!
      expect(running.worktree?.repos).toHaveLength(2)
      expect(new Set(running.worktree?.repos.map((repo) => repo.dir)).size).toBe(2)
      change(running, 'api.txt', 'api change\n', 0)
      change(running, 'web.txt', 'web change\n', 1)
      complete(workSession(running), 'both changed')
      await waitFor(() => current().works.find((each) => each.id === work.id)?.state === 'completed')
      const integrated = service.get(taskId).repos
      expect(readFileSync(path.join(integrated[0]!.worktreePath!, 'api.txt'), 'utf8')).toBe('api change\n')
      expect(readFileSync(path.join(integrated[1]!.worktreePath!, 'web.txt'), 'utf8')).toBe('web change\n')
    })

    function isolatedGitTaskPath(): string {
      return service.get(taskId).repos[0]!.path
    }
  })
})
