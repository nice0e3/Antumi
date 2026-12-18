import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { handedOutItems, TASK_CALL_GONE, type AgentKind, type TaskCall } from '@antumi/protocol'
import { AgentProfileService } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { DelegationDeliveryService } from './delegation-delivery-service'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { TaskCallService } from './task-call-service'
import { TaskCallStore } from './task-call-store'
import { TaskService } from './task-service'
import { Rejection } from './rejection'
import { TaskStore } from './task-store'
import { WorkNotes } from './work-notes'

describe('a conversation handing a task out', () => {
  let root: string
  let repo: string
  let tasks: TaskStore
  let conversationStore: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let chats: ConversationService
  let taskService: TaskService
  let profiles: AgentProfileService
  let store: TaskCallStore
  let calls: TaskCallService
  let delivery: DelegationDeliveryService
  let parentId: string
  let elsewhere: number
  let ready: { agent: AgentKind; modelProvider: string | null }[]
  let changed: TaskCall[]
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const commit = (cwd: string) => { git(cwd, 'add', '.'); git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'test') }
  const waitFor = async (check: () => boolean) => { await expect.poll(check, { timeout: process.platform === 'win32' ? 15_000 : 5000 }).toBe(true) }
  const complete = (sessionId: string, text: string, failed = false) => {
    daemon.emit(sessionId, { type: 'assistant', uuid: `a-${sessionId}-${daemon.writes.length}`, message: { id: `m-${sessionId}-${daemon.writes.length}`, content: [{ type: 'text', text }] }, parent_tool_use_id: null })
    daemon.emit(sessionId, { type: 'result', subtype: failed ? 'error_during_execution' : 'success', is_error: failed, result: text, terminal_reason: failed ? 'error' : 'completed', duration_ms: 5 })
  }
  const sent = (sessionId: string) => daemon.written(sessionId).flatMap((frame) => {
    const message = typeof frame === 'object' && frame !== null && Reflect.get(frame, 'type') === 'user' ? Reflect.get(frame, 'message') : null
    return message ? [String(Reflect.get(message, 'content'))] : []
  })
  const taskSession = (callId: string) => chats.get(taskService.get(store.get(callId).taskId).conversationId!).sessionId!
  const parentSession = () => chats.get(parentId).sessionId
  const started = async (callId: string) => {
    await waitFor(() => store.get(callId).state === 'running' && Boolean(chats.get(taskService.get(store.get(callId).taskId).conversationId ?? parentId).sessionId))
    await waitFor(() => sent(taskSession(callId)).length > 0)
    return taskSession(callId)
  }
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-task-call-')))
    repo = path.join(root, 'app'); mkdirSync(repo)
    git(repo, 'init', '-q'); writeFileSync(path.join(repo, 'initial.txt'), 'initial'); commit(repo)
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    const db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); projects = new ProjectRegistry(db); conversationStore = new ConversationStore(db)
    daemon = fakeChatDaemon(); daemon.reply = () => {}
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    chats = new ConversationService(conversationStore, daemon, path.join(root, 'sessions'), (event) => {
      if (event.type === 'changed') taskService?.chatChanged(event.conversation)
      if (event.type === 'planApproved') taskService.recordPlan(event.taskId, event.plan)
      calls?.tick(); delivery?.tick()
    }, projects, attachments)
    taskService = new TaskService(tasks, projects, path.join(root, 'worktrees'), () => calls?.tick(), attachments, chats)
    ready = [{ agent: 'claude', modelProvider: null }]
    profiles = new AgentProfileService(new AgentProfileStore(db), chats, { profile: () => {}, call: () => {} }, undefined, undefined,
      { ready: () => ready, disabled: () => [], usage: () => [] })
    taskService.setProfiles({ saved: (id) => profiles.saved(id), heldMode: (profile) => profiles.heldMode(profile) })
    store = new TaskCallStore(db); elsewhere = 0; changed = []
    calls = new TaskCallService(store, taskService, chats, profiles, { changed: (call) => {
      changed.push(call)
      delivery?.tick()
      const conversationId = tasks.get(call.taskId)?.conversationId
      if (conversationId) taskService.chatChanged(chats.get(conversationId))
    }, trust: async () => {}, openElsewhere: () => elsewhere })
    taskService.setHandedOut({ note: (task) => calls.note(task), withCaller: (id) => calls.withCaller(id) })
    chats.setPlanRun((conversation) => calls.planRun(conversation))
    chats.setHandedOutTask((conversation) => calls.handedOutBy(conversation) !== null)
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 10 } }, () => { calls.tick(); delivery?.tick() })
    delivery = new DelegationDeliveryService(db, chats)
    delivery.register(calls.deliverySource()); delivery.register(calls.questionSource())
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
    parentId = (await chats.create('claude', [repo], false, { permissionMode: 'acceptEdits' })).id
  })
  afterEach(async () => {
    await delivery.close(); await calls.close(); await profiles.close()
    projects.close(); conversationStore.close(); tasks.close(); rmSync(root, { recursive: true, force: true })
  })
  const dispatch = (over: Partial<Parameters<TaskCallService['dispatch']>[1]> = {}) =>
    calls.dispatch(parentId, { title: '修登录', brief: '修好登录页的报错。\n验收：登录后进入首页，测试通过。', ref: 'login', agent: 'claude', ...over })

  it('makes one ordinary board task, in its own worktree, that comes back for review with what its branch holds', async () => {
    const call = await dispatch()
    expect((await dispatch()).id).toBe(call.id)
    await expect(dispatch({ brief: '别的活' })).rejects.toMatchObject({ reason: 'invalid-params' })
    expect(tasks.list()).toHaveLength(1)
    const session = await started(call.id)
    const task = taskService.get(call.taskId)
    expect(task).toMatchObject({ status: 'running', title: '修登录', profileId: null, agent: 'claude' })
    expect(task.repos[0]?.worktreePath).not.toBe(repo)
    // In the caller's mode, told who reads its result and how its turn ends; and told how to ask.
    expect(chats.get(task.conversationId!).chatOptions?.permissionMode).toBe('acceptEdits')
    expect(sent(session)[0]).toContain('这个任务由会话')
    expect(sent(session)[0]).toContain('修好登录页的报错')
    expect(JSON.stringify(daemon.spawns.at(-1))).toContain('antumi_ask_caller')
    writeFileSync(path.join(task.repos[0]!.worktreePath!, 'login.ts'), 'fixed'); commit(task.repos[0]!.worktreePath!)
    complete(session, '改好了，测试通过')
    await waitFor(() => store.get(call.id).state === 'review')
    expect(taskService.get(call.taskId).status).toBe('review')
    const back = store.get(call.id)
    expect(back.result).toContain('改好了，测试通过')
    expect(back.result).toContain('1 个提交')
    expect(back.outcomes[0]).toMatchObject({ path: repo, outcome: { commits: 1, changes: 0 } })
    // Handed back as a result is, with a word that it is the user's to accept.
    await waitFor(() => sent(parentSession()!).some((text) => text.includes('派出的任务交回后由用户验收')))
    await waitFor(() => store.get(call.id).deliveredVersion === back.version)
  })

  it('plans first where asked, the plan approved by itself, kept on the task, and carried out in the task\'s mode', async () => {
    const call = await dispatch({ plan: true })
    const session = await started(call.id)
    const conversationId = taskService.get(call.taskId).conversationId!
    expect(chats.get(conversationId).chatOptions?.permissionMode).toBe('plan')
    daemon.emit(session, { type: 'assistant', message: { id: 'msg-plan', content: [{ type: 'tool_use', id: 'toolu-plan', name: 'ExitPlanMode', input: { plan: '# 计划\n改 login.ts' } }] }, parent_tool_use_id: null })
    daemon.emit(session, { type: 'control_request', request_id: 'req-plan', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# 计划\n改 login.ts' }, tool_use_id: 'toolu-plan' } })
    await waitFor(() => taskService.get(call.taskId).plan?.approved === true)
    expect(taskService.get(call.taskId).plan?.markdown).toContain('改 login.ts')
    await waitFor(() => chats.get(conversationId).chatOptions?.permissionMode === 'acceptEdits')
    expect(store.get(call.id).planning).toBe(false)
    expect(JSON.stringify(daemon.written(session))).toContain('"behavior":"allow"')
    complete(session, '按计划改好了')
    await waitFor(() => store.get(call.id).state === 'review')
  })

  it('goes on to carry a plan out when its planning ends with no plan to approve', async () => {
    const call = await dispatch({ plan: true })
    const session = await started(call.id)
    complete(session, '计划：改 login.ts')
    await waitFor(() => sent(session).includes('按这个计划开始执行。'))
    const conversationId = taskService.get(call.taskId).conversationId!
    await waitFor(() => chats.get(conversationId).chatOptions?.permissionMode === 'acceptEdits')
    expect(taskService.get(call.taskId).status).toBe('running')
    complete(session, '改好了')
    await waitFor(() => store.get(call.id).state === 'review')
  })

  it('switches a plan\'s run out of plan mode once more, then fails it, rather than hand in a turn that still plans', async () => {
    const call = await dispatch({ plan: true })
    const session = await started(call.id)
    const conversationId = taskService.get(call.taskId).conversationId!
    const stillPlanning = (text: string) => {
      daemon.emit(session, { type: 'system', subtype: 'status', permissionMode: 'plan' })
      complete(session, text)
    }
    complete(session, '计划：改 login.ts')
    await waitFor(() => sent(session).filter((text) => text === '按这个计划开始执行。').length === 1)
    await waitFor(() => chats.get(conversationId).chatOptions?.permissionMode === 'acceptEdits')
    stillPlanning('还在规划模式，不能改文件')
    await waitFor(() => sent(session).filter((text) => text === '按这个计划开始执行。').length === 2)
    expect(store.get(call.id)).toMatchObject({ planRetried: true, state: 'running' })
    expect(taskService.get(call.taskId).status).toBe('running')
    await waitFor(() => chats.get(conversationId).chatOptions?.permissionMode === 'acceptEdits')
    stillPlanning('仍然在规划模式')
    await waitFor(() => store.get(call.id).state === 'failed')
    expect(store.get(call.id).error).toContain('仍停在规划模式')
    expect(taskService.get(call.taskId).status).toBe('running')
  })

  it('asks its caller, waits for the answer without reading as waiting on the user, and goes on with it', async () => {
    const call = await dispatch()
    const session = await started(call.id)
    const conversationId = taskService.get(call.taskId).conversationId!
    expect(calls.ofConversation(conversationId)?.id).toBe(call.id)
    const question = await calls.ask(conversationId, '用哪个校验库？', ['zod', 'yup'])
    complete(session, '问了主会话')
    await waitFor(() => store.get(call.id).state === 'awaiting')
    expect(taskService.get(call.taskId)).toMatchObject({ status: 'running', awaitingInput: false })
    expect(handedOutItems({ tasks: [store.get(call.id)] })[0]?.waits).toBe('caller')
    await waitFor(() => sent(parentSession()!).some((text) => text.includes('用哪个校验库？')))
    await expect(calls.message(parentId, call.id, '顺便改注册页', 'caller')).rejects.toMatchObject({ reason: 'task-call-message-asking' })
    await calls.reply(parentId, call.id, 'zod', 'caller', question.id)
    await waitFor(() => sent(session).some((text) => text.includes('回答：zod')))
    expect(store.get(call.id).state).toBe('running')
    complete(session, '用 zod 改好了')
    await waitFor(() => store.get(call.id).state === 'review')
    await expect(calls.reply(parentId, call.id, 'yup', 'user', question.id)).rejects.toMatchObject({ reason: 'agent-call-reply-answered' })
  })

  it('waits on the user for an approval, which nothing answers for them', async () => {
    const call = await dispatch()
    const session = await started(call.id)
    daemon.emit(session, { type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask-1' } })
    await waitFor(() => store.get(call.id).state === 'awaiting')
    expect(calls.ownerWaits(parentId)).toBe(true)
    expect(handedOutItems({ tasks: [store.get(call.id)] })[0]?.waits).toBe('owner')
    expect(JSON.stringify(daemon.written(session))).not.toContain('ask-1')
    expect(taskService.get(call.taskId).awaitingInput).toBe(true)
  })

  it('is sent back with the user\'s word and comes back again, and is cancelled by its caller', async () => {
    const call = await dispatch()
    const session = await started(call.id)
    complete(session, '第一版')
    await waitFor(() => store.get(call.id).state === 'review')
    const first = store.get(call.id).version
    // The caller reads the first result and its turn ends.
    await waitFor(() => store.get(call.id).deliveredVersion === first)
    complete(parentSession()!, '收到')
    const back = await calls.message(parentId, call.id, '按钮颜色不对', 'user')
    expect(back).toMatchObject({ state: 'running', attempt: 1 })
    expect(taskService.get(call.taskId).status).toBe('running')
    const now = taskSession(call.id)
    await waitFor(() => sent(now).some((text) => text.includes('用户验收时打回了这个任务') && text.includes('按钮颜色不对')))
    // The caller is told what the user said, as the user's: with the result, and in its next note.
    expect(store.get(call.id).sentBack).toMatchObject([{ text: '按钮颜色不对', attempt: 1 }])
    expect(handedOutItems({ tasks: [store.get(call.id)] })[0]?.sentBack).toBe('按钮颜色不对')
    complete(now, '颜色改好了')
    await waitFor(() => store.get(call.id).state === 'review' && store.get(call.id).version > first)
    await waitFor(() => sent(parentSession()!).some((text) => text.includes('用户验收时打回了它（不是你提的），说：「按钮颜色不对」') && !text.includes('userSentBack')))
    const cancelled = await calls.cancel(parentId, call.id)
    expect(cancelled.state).toBe('cancelled')
    expect(taskService.get(call.taskId).status).toBe('abandoned')
    await expect(calls.message(parentId, call.id, '再改', 'caller')).rejects.toMatchObject({ reason: 'task-call-message-cancelled' })
  })

  it('tells its caller what the user wrote sending it back from its own chat, and that they accepted it', async () => {
    const notes = new WorkNotes(path.join(root, 'antumi.db'), (id) => handedOutItems({ tasks: calls.list(id) }))
    onTestFinished(() => notes.close())
    chats.setWorkNotes(notes)
    const call = await dispatch()
    const session = await started(call.id)
    complete(session, '第一版')
    await waitFor(() => store.get(call.id).state === 'review')
    await waitFor(() => store.get(call.id).deliveredVersion === store.get(call.id).version)
    complete(parentSession()!, '收到')
    const conversationId = taskService.get(call.taskId).conversationId!
    await taskService.resumeChat(call.taskId, false)
    await chats.send(conversationId, '把按钮改成蓝色')
    await waitFor(() => store.get(call.id).state === 'running')
    expect(store.get(call.id)).toMatchObject({ attempt: 1, sentBack: [{ text: '把按钮改成蓝色', attempt: 1 }] })
    complete(taskSession(call.id), '改成蓝色了')
    await waitFor(() => store.get(call.id).state === 'review' && store.get(call.id).deliveredVersion === store.get(call.id).version)
    expect(sent(parentSession()!).some((text) => text.includes('用户验收时打回了它（不是你提的），说：「把按钮改成蓝色」') && !text.includes('userSentBack'))).toBe(true)
    complete(parentSession()!, '收到')
    // Accepted, nothing is handed back; the caller's next message says so, once.
    await taskService.move(call.taskId, 'done')
    await waitFor(() => store.get(call.id).state === 'done')
    const before = sent(parentSession()!).length
    await chats.send(parentId, '还有什么没做完？')
    await waitFor(() => sent(parentSession()!).length > before)
    expect(sent(parentSession()!).at(-1)).toMatch(/用户已经验收[\s\S]*修登录[\s\S]*还有什么没做完/)
     // Done and told: settled, out of every pass.
    await calls.reconcile()
    expect(store.unsettled().map((each) => each.id)).not.toContain(call.id)
  })

  it('fails with its turn, and goes on when its caller follows up', async () => {
    const call = await dispatch()
    const session = await started(call.id)
    complete(session, '出错了', true)
    await waitFor(() => store.get(call.id).state === 'failed')
    expect(store.get(call.id).version).toBe(1)
    // Failed, it is the user's again: the task reads as waiting on them.
    expect(taskService.get(call.taskId)).toMatchObject({ status: 'running', awaitingInput: true })
    await calls.message(parentId, call.id, '换个办法再试', 'caller')
    await waitFor(() => sent(taskSession(call.id)).some((text) => text.includes('派出这个任务的会话补充了要求')))
    complete(taskSession(call.id), '好了')
    await waitFor(() => store.get(call.id).state === 'review')
  })

  it('fails once when its task is deleted, without looping on later ticks', async () => {
    const call = await dispatch()
    const session = await started(call.id)
    complete(session, '第一版')
    await waitFor(() => store.get(call.id).state === 'review' && store.get(call.id).deliveredVersion === store.get(call.id).version)
    complete(parentSession()!, '收到')
    await waitFor(() => chats.turnOver(parentId))
    const beforeVersion = store.get(call.id).version
    changed = []
    await taskService.delete(call.taskId)
    await waitFor(() => store.get(call.id).state === 'failed' && store.get(call.id).deliveredVersion === beforeVersion + 1)
    expect(store.get(call.id)).toMatchObject({ state: 'failed', error: TASK_CALL_GONE, version: beforeVersion + 1, deliveredVersion: beforeVersion + 1 })
    expect(sent(parentSession()!).filter((text) => text.includes(TASK_CALL_GONE))).toHaveLength(1)
    const changedAfterDelivery = changed.length
    // The caller finishing its turn triggers another tick, which must stay quiet.
    complete(parentSession()!, '知道了')
    await waitFor(() => chats.turnOver(parentId))
    calls.tick()
    await new Promise((resolve) => setImmediate(resolve))
    await calls.reconcile()
    calls.tick()
    await new Promise((resolve) => setTimeout(resolve, 50))
    await calls.reconcile()
    expect(store.get(call.id)).toMatchObject({ state: 'failed', error: TASK_CALL_GONE, version: beforeVersion + 1, deliveredVersion: beforeVersion + 1 })
    expect(changed).toHaveLength(changedAfterDelivery)
    expect(sent(parentSession()!).filter((text) => text.includes(TASK_CALL_GONE))).toHaveLength(1)
     // Settled: no pass reads it again, while its caller still lists it.
    expect(store.unsettled().map((each) => each.id)).not.toContain(call.id)
    expect(calls.list(parentId).map((each) => each.id)).toContain(call.id)
  })

  it('stops sending a failing hand-in check back at the third failure, fails, and tells its caller so', async () => {
    let checks = 0
    taskService.setWorktreeSetup({ requireTrusted: async () => [], setUp: async () => [], check: async () => { checks++; return ['在 app 运行 `npm test` 失败（退出码 1）'] } })
    const call = await dispatch()
    const session = await started(call.id)
    const told = () => sent(session).filter((text) => text.startsWith('提交验收前运行项目配置的检查，没有通过'))
    complete(session, '改好了')
    await waitFor(() => told().length === 1)
    complete(session, '再改了一次')
    await waitFor(() => told().length === 2)
    complete(session, '又改了一次')
    await waitFor(() => store.get(call.id).state === 'failed')
    expect(checks).toBe(3)
    expect(told()).toHaveLength(2)
    expect(store.get(call.id)).toMatchObject({ checkFailures: 3, version: 1 })
    expect(store.get(call.id).error).toContain('项目检查连续 3 次没有通过')
    expect(store.get(call.id).error).toContain('npm test')
    // Nothing more goes to the task, which stays failed, and the caller hears it failed.
    await waitFor(() => sent(parentSession()!).some((text) => text.includes('项目检查连续 3 次没有通过')))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(told()).toHaveLength(2)
    expect(checks).toBe(3)
    expect(store.get(call.id).state).toBe('failed')
    // The user setting it going again in its chat: its checks count afresh.
    daemon.reply = () => {}
    await chats.send(taskService.get(call.taskId).conversationId!, '再看看')
    await waitFor(() => store.get(call.id).state === 'running')
    expect(store.get(call.id).checkFailures).toBe(0)
    complete(session, '这次真改好了')
    await waitFor(() => told().length === 3)
    expect(store.get(call.id).state).toBe('running')
  })

  it('gives a task to a saved agent in the mode the user holds it to', async () => {
    const builder = profiles.save({ name: 'Builder', agent: 'claude', capability: 'develop', delegationMode: 'ask' })
    profiles.save({ name: 'Reader', agent: 'claude', capability: 'readOnly' })
    const call = await dispatch({ agent: undefined, profileId: builder.id })
    expect(call).toMatchObject({ profileId: builder.id, name: 'Builder', permissionMode: 'ask' })
    expect(taskService.get(call.taskId).profileId).toBe(builder.id)
    await started(call.id)
    expect(chats.get(taskService.get(call.taskId).conversationId!).chatOptions?.permissionMode).toBe('ask')
  })

  it('runs a task in the mode its caller names, never wider than the caller\'s own', async () => {
    await expect(dispatch({ ref: 'wide', permissionMode: 'bypass' })).rejects.toMatchObject({ reason: 'mode-wider-than-caller' })
    const call = await dispatch({ ref: 'narrow', permissionMode: 'ask' })
    expect(call.permissionMode).toBe('ask')
    await started(call.id)
    expect(chats.get(taskService.get(call.taskId).conversationId!).chatOptions?.permissionMode).toBe('ask')
  })

  it('hands a coordinator\'s code work out in the projects it works in, as anyone\'s', async () => {
    const builder = profiles.save({ name: 'Builder', agent: 'claude', capability: 'develop' })
    const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true, callableProfiles: [builder.id] })
    const coordinator = await chats.create('claude', [repo], false, { permissionMode: 'acceptEdits', profile: profiles.get(lead.id) })
    expect(coordinator).toMatchObject({ projectPaths: [repo] })
    const call = await calls.dispatch(coordinator.id, { title: '修登录', brief: '修好登录页。\n验收：测试通过。', ref: 'lead', profileId: builder.id })
    expect(taskService.get(call.taskId).repos).toMatchObject([{ path: repo }])
    await expect(calls.dispatch(coordinator.id, { title: 't', brief: 'b', ref: 'named', profileId: builder.id, projects: [root] })).rejects.toMatchObject({ reason: 'task-call-project' })
    await waitFor(() => Boolean(taskService.get(call.taskId).repos[0]?.worktreePath))
    expect(taskService.get(call.taskId).repos[0]!.worktreePath).not.toBe(repo)
  })

  it('says why an agent of its own is not one it may give a task to, and who would take it', async () => {
    const reader = profiles.save({ name: 'Reader', agent: 'claude', capability: 'readOnly' })
    const maker = profiles.save({ name: 'Maker', agent: 'claude', capability: 'develop', callableProfiles: [reader.id] })
    const builder = profiles.save({ name: 'Builder', agent: 'claude', capability: 'develop' })
    const own = await chats.create('claude', [repo], false, { permissionMode: 'acceptEdits', profile: profiles.get(maker.id) })
    const give = (profileId: string, ref: string) => calls.dispatch(own.id, { title: 't', brief: 'b', ref, profileId })
    await expect(give(maker.id, 'self')).rejects.toMatchObject({ reason: 'task-call-forbidden', message: expect.stringContaining('不能把任务派给自己') })
    await expect(give(builder.id, 'other')).rejects.toMatchObject({ reason: 'task-call-forbidden', message: expect.stringMatching(/「Builder」不在.*没有能接任务的/) })
    profiles.save({ ...profiles.get(maker.id), callableProfiles: [reader.id, builder.id] }, maker.id)
    const fresh = await chats.create('claude', [repo], false, { permissionMode: 'acceptEdits', profile: profiles.get(maker.id) })
    await expect(calls.dispatch(fresh.id, { title: 't', brief: 'b', ref: 'self2', profileId: maker.id })).rejects.toMatchObject({ message: expect.stringContaining('能接任务的：「Builder」') })
  })

  it('refuses what it may not hand out, saying why', async () => {
    const reader = profiles.save({ name: 'Reader', agent: 'claude', capability: 'readOnly' })
    await expect(dispatch({ agent: undefined, profileId: reader.id, ref: 'a' })).rejects.toMatchObject({ reason: 'profile-read-only', message: expect.stringMatching(/Reader[\s\S]*能接任务的/) })
    const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true })
    await expect(dispatch({ agent: undefined, profileId: lead.id, ref: 'lead' })).rejects.toMatchObject({ reason: 'profile-coordinator', message: expect.stringMatching(/Lead[\s\S]*能接任务的/) })
    await expect(dispatch({ agent: 'codex', ref: 'b' })).rejects.toMatchObject({ reason: 'task-call-forbidden', message: expect.stringContaining('能接任务的') })
    ready = [...ready, { agent: 'hermes', modelProvider: null }]
    await expect(dispatch({ agent: 'hermes', plan: true, ref: 'c' })).rejects.toMatchObject({ reason: 'task-call-no-plan-mode' })
    elsewhere = 10
    await expect(dispatch({ ref: 'd' })).rejects.toMatchObject({ reason: 'agent-call-limit' })
    elsewhere = 0
    // Its open tasks count against the limit a delegation goes by.
    profiles.setOpenElsewhere(() => 10)
    await expect(profiles.dispatch(parentId, { agent: 'claude' }, '看一下')).rejects.toMatchObject({ reason: 'agent-call-limit' })
    profiles.setOpenElsewhere(() => 0)
    await expect(dispatch({ ref: 'e', projects: [root] })).rejects.toMatchObject({ reason: 'task-call-project' })
    const plain = path.join(root, 'notes'); mkdirSync(plain)
    const notes = (await chats.create('claude', [plain], false, { permissionMode: 'acceptEdits' })).id
    await expect(calls.dispatch(notes, { title: 't', brief: 'b', ref: 'f', agent: 'claude' })).rejects.toMatchObject({ reason: 'worktree-not-git' })
    const planning = (await chats.create('claude', [repo], false, { permissionMode: 'plan' })).id
    await expect(calls.dispatch(planning, { title: 't', brief: 'b', ref: 'g', agent: 'claude' })).rejects.toMatchObject({ reason: 'task-call-read-only' })
    expect(tasks.list()).toEqual([])
  })

  it('queues a call whose task cannot start while the previous route is still shutting down', async () => {
    // The gateway of the route the old key was started on is still up, so a start on the new one has nothing to
    // attach to yet: the call waits its turn rather than failing on a wait the user has no part in.
    const start = vi.spyOn(taskService, 'start').mockRejectedValue(new Rejection('provider-route-busy', 'old route'))
    const call = await dispatch()
    // Waited on for the attempt itself: a call is queued before anything is asked of it, so the state alone
    // would pass on the dispatch and before the refusal ever came.
    await expect.poll(() => start.mock.calls.length, { timeout: 5000 }).toBeGreaterThan(0)
    await waitFor(() => store.get(call.id).state === 'queued')
    expect(store.get(call.id)).toMatchObject({ state: 'queued' })
    await calls.close()
    start.mockRestore()
  })
})
