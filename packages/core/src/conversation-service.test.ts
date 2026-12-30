import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationService, type ConversationEvent } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { investigationAnswering } from './source-investigation-service'
import { READ_ONLY_PLAN_DENIAL } from './unattended-answer'
import { AgentCall, providerEndpoint } from '@antumi/protocol'
import { AgentProfileService } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { zcode } from './agents/zcode/zcode-adapter'
import { dsh } from './agents/dsh/dsh-adapter'
import { antigravity } from './agents/antigravity/antigravity-adapter'
import { opencode } from './agents/opencode/opencode-adapter'
import { hermes } from './agents/hermes/hermes-adapter'
import { hermesProviderEnv } from './agents/hermes/hermes-provider'
import { providerRoute } from './conversation-route'
import { claudeEditDenials, claudeReadRules } from './agents/claude/claude-command'
import { ChatLog } from './chat-log'
import { Rejection } from './rejection'
import { AttachmentStore } from './attachment-store'
import { fakeChatDaemon, forgetTestChats } from './fake-chat-agent'
import { pngBytes } from './image-fixtures'
import { ProjectRegistry } from './project-registry'
import { GitService } from './git-service'
import { GitFavoriteStore } from './git-favorite-store'
import { TaskStore } from './task-store'
import { MobileStore } from './mobile-store'
import { MobileService } from './mobile-service'
import { TaskService } from './task-service'
import { TerminalService } from './terminal-service'
import { SourceService } from './source-service'
import { WorktreeService } from './worktree-service'
import { createRpcHandlers } from './rpc-handlers'
import type { Connection } from './rpc-server'
import { PluginPromptContext } from './plugin-prompt-context'
import { PluginRateLimits } from './plugin-rate-limits'
import { pluginConversationMethods } from './plugin-conversations'
import { ScheduleService } from './schedule-service'
import { UsageLimitResumes } from './usage-limit-resume'
import { CredentialStore } from './credential-store'
import { ModelProviderStore } from './model-providers'
import type { Conversation, ModelProvider, ModelProviderInput } from '@antumi/protocol'
import { agentDescriptor, AgentProfile, ALLOW_SITE_ALWAYS, branchSwitchMessage, ChatItem, PLUGIN_CHAT_CARDS_READ, parseProcessOwner, PROCESS_OWNER_ENV, PROTOCOL_VERSION } from '@antumi/protocol'
import { MAX_FRAME_BYTES } from '@antumi/protocol/mobile'
import * as chatCatalog from './chat-catalog'
import { codex } from './agents/codex/codex-adapter'
import { launchDir } from './stage-launch'
import { STREAM_IDLE_RETRY_PROMPT } from './stream-idle-timeout'

// The store an image a message names is looked up in; made on the way in.
function attachmentsAt(root: string): AttachmentStore {
  const dir = path.join(root, 'attachments')
  mkdirSync(dir, { recursive: true })
  return new AttachmentStore(dir)
}

describe('ConversationService', () => {
  let root: string
  let tasks: TaskStore
  let store: ConversationStore
  let projects: ProjectRegistry
  let favorites: GitFavoriteStore
  let daemon: ReturnType<typeof fakeChatDaemon>
  let service: ConversationService

  // A restart can leave more than one service holding timers for the same test.
  const services: ConversationService[] = []
  function serve(emit: (event: ConversationEvent) => void = () => {}): ConversationService {
    const next = new ConversationService(store, daemon, path.join(root, 'sessions'), emit, projects, attachmentsAt(root), null, path.join(root, 'worktrees'))
    services.push(next)
    daemon.deliver = (event) => {
      if (event.event === 'data') next.handleData(event)
      else if (event.event === 'exit') next.handleExit(event.sessionId, event.exitCode)
      else next.handleStderr(event.sessionId, event.data)
    }
    return next
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const connection: Connection = {
    attached: new Set(), watching: new Set(), browsing: new Set(), wiring: new Set(), usageKinds: new Set(),
    notify() {}, onClose: () => () => {}
  }

  function chatRpc(limits: UsageLimitResumes, profiles?: AgentProfileService, terminals?: TerminalService, mobile?: MobileService, promptContext?: Pick<PluginPromptContext, 'prepare'>) {
    const worktreesRoot = path.join(root, 'worktrees')
    const attachments = attachmentsAt(root)
    const taskService = new TaskService(tasks, projects, worktreesRoot, () => {}, attachments, service)
    taskService.setInvestigationTasks({ ref: (task) => `source-draft-start:${task.id}`, check() {}, transfer: () => null, beforeDelete() {} })
    const worktrees = new WorktreeService(worktreesRoot, taskService, () => {})
    const sources = new SourceService([], undefined!, undefined!, undefined!, taskService, tasks, attachments, undefined!)
    return createRpcHandlers(taskService, service, projects, favorites,
      daemon, undefined!, sources, { store: attachments, uploads: undefined! }, terminals!, worktrees,
      undefined!, undefined!, undefined!, limits, undefined!, undefined!, undefined!, undefined!, undefined!,
      undefined!, undefined!, undefined!, undefined!,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, profiles,
      undefined, undefined, undefined, undefined, undefined, mobile,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      { promptContext })
  }

  async function withLimits(check: (limits: UsageLimitResumes, schedules: ScheduleService) => Promise<void>) {
    const usage = { list: () => [], refresh: async () => [] }
    const schedules = new ScheduleService(path.join(root, 'antumi.db'), {
      tasks: { get: () => null, scheduleBlocker: () => null, start: async () => { throw Error('unexpected task') }, resumeChat: async () => { throw Error('unexpected task') } },
      conversations: service, usage, mode: () => 'acceptEdits', emit() {}, limitChanged() {},
      routines: { pass: async () => {}, get: () => null, pickAgent: () => 'codex', runChanged() {} }
    })
    try {
      await check(new UsageLimitResumes(schedules, service, usage, () => {}), schedules)
    } finally {
      await schedules.stop()
    }
  }
  const sessionArg = (args: readonly string[]) => args[args.indexOf('--session-id') + 1]

  // Answers the next Codex start like app-server: the handshake, then the thread it asks for.
  async function codexOpens<T>(starting: Promise<T>, thread = 'thread-1'): Promise<T> {
    const sessionId = `pipe-${daemon.spawns.length + 1}`
    const asked = (method: string) => daemon.written(sessionId).some((frame) => JSON.stringify(frame).includes(`"method":"${method}"`))
    while (!asked('initialize')) await settle()
    daemon.emit(sessionId, { id: 'antumi-init', result: {} })
    while (!asked('thread/start') && !asked('thread/resume')) await settle()
    daemon.emit(sessionId, { id: 'antumi-thread', result: { thread: { id: thread } } })
    return starting
  }

  // A message as the conversation's latest stage records one.
  function say(conversationId: string, role: 'user' | 'assistant', text: string): void {
    const stage = service.stages(conversationId).at(-1)!
    store.addMessage({ conversationId, stageId: stage.id, role, agent: stage.agent, text, eventKey: randomUUID(), complete: true })
  }

  // The handoff file the agent of this session was told to read first.
  const handoffFile = (sessionId: string) =>
    readFileSync(/移交文件 (\S+?)，/.exec(JSON.stringify(daemon.written(sessionId)))?.[1] ?? '', 'utf8')

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-conversation-'))
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    store = new ConversationStore(database)
    projects = new ProjectRegistry(database)
    favorites = new GitFavoriteStore(database)
    daemon = fakeChatDaemon()
    service = serve()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    services.splice(0).forEach(forgetTestChats)
    projects.close()
    favorites.close()
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it.each([
    ['acceptEdits', 'acceptEdits', false],
    ['bypass', 'bypass', true],
    [undefined, 'readOnly', false]
  ] as const)('starts a reviewed source task with the selected permission %s', async (permissionMode, expected, allowBypass) => {
    const id = randomUUID()
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/D-1' }
    store.create('codex', root, [root], id, {}, null, null, null, null, { source, title: 'Analysis', automaticId: id })
    const analysis = store.startStage(id, 'codex', 'analysis-thread', 0)
    store.endStage(analysis.id, 0)
    const task = tasks.create('Repair', {
      source, agent: 'codex', launch: { permissionMode: 'readOnly' },
      repos: [{ path: root, branch: null, worktreePath: null, startRef: null, start: null }]
    }, { id: randomUUID(), investigationId: id, write() {} })

    await withLimits(async (limits) => {
      const start = chatRpc(limits)['sources.startRepair']
      const started = await codexOpens(Promise.resolve(start({ id, draftId: task.id, permissionMode }, connection)))
      expect(started).toMatchObject({ id: task.id, conversationId: id, launch: { permissionMode: expected } })
      expect(service.get(id).chatOptions?.permissionMode).toBe(expected)
      expect(service.allowsBypass(id)).toBe(allowBypass)
      expect(service.isUnattended(id)).toBe(false)
    })
  })

  it('attaches a login terminal pipe and legacy PTYs but never subscribes to an agent pipe', async () => {
    const terminals = new TerminalService(path.join(root, 'antumi.db'), daemon, () => {})
    try {
      await withLimits(async limits => {
        const attach = chatRpc(limits, undefined, terminals)['sessions.attach']
        const client = { ...connection, attached: new Set<string>() }
        const command = { command: 'helper', args: [], env: {}, cwd: root }
        const tab = await terminals.signIn({ ...command, io: 'pipe' }, {}, 'Login')
        daemon.print(tab.sessionId, 'Complete sign-in')
        expect(await attach({ sessionId: tab.sessionId, fromOffset: 9 }, client)).toMatchObject({ buffer: 'sign-in', bufferStart: 9 })
        expect(client.attached.has(tab.sessionId)).toBe(true)

        const agent = await daemon.request('spawnPipe', command)
        const attaching = attach(agent, client)
        const subscribedBeforeReply = client.attached.has(agent.sessionId)
        await expect(attaching).rejects.toMatchObject({ reason: 'chat-session' })
        expect(subscribedBeforeReply || client.attached.has(agent.sessionId)).toBe(false)

        const legacy = await daemon.request('spawn', { ...command, cols: 80, rows: 24 })
        const opening = attach(legacy, client)
        daemon.print(legacy.sessionId, 'output during attach')
        expect(await opening).toMatchObject({ buffer: 'output during attach' })
        expect(client.attached.has(legacy.sessionId)).toBe(true)
      })
    } finally { terminals.close() }
  })

  it('keeps existing conversations readable when only newer clients understand OpenClaw', async () => {
    const codex = store.create('codex', root, [root])
    const claw = store.create('openclaw', root, [root])
    await withLimits(async (limits) => {
      const rpc = chatRpc(limits)
      const old = { ...connection }
      const current = { ...connection }
      await rpc['system.hello']({ protocolVersion: PROTOCOL_VERSION }, old)
      await rpc['system.hello']({ protocolVersion: PROTOCOL_VERSION, reads: ['agent-openclaw'] }, current)
      expect((await rpc['conversations.list']({}, old)).map((c) => c.id)).toEqual([codex.id])
      expect((await rpc['conversations.list']({}, current)).map((c) => c.id).sort()).toEqual([codex.id, claw.id].sort())
    })
  })

  it('keeps existing tasks and profiles readable for clients without OpenClaw', async () => {
    const profiles = new AgentProfileService(new AgentProfileStore(path.join(root, 'antumi.db')), service, { profile() {}, call() {} })
    try {
      const codex = profiles.save({ name: 'Codex', agent: 'codex', capability: 'develop' })
      const claw = profiles.save({ name: 'OpenClaw', agent: 'openclaw', capability: 'develop' })
      const unassigned = tasks.create('Unassigned')
      const ordinary = tasks.create('Codex task', { agent: 'codex' })
      const hidden = tasks.create('OpenClaw task', { agent: 'openclaw' })
      const planned = tasks.update(tasks.create('Saved plan', { agent: 'codex' }).id, {
        plan: { agent: 'openclaw', markdown: 'Plan', approved: false, stageId: null, requestId: null, createdAt: 1 }
      })
      await withLimits(async (limits) => {
        const rpc = chatRpc(limits, profiles)
        const current = { ...connection }
        await rpc['system.hello']({ protocolVersion: PROTOCOL_VERSION, reads: ['agent-openclaw'] }, current)
        expect((await rpc['agentProfiles.list']({}, connection)).map((profile) => profile.id)).toEqual([codex.id])
        expect((await rpc['agentProfiles.list']({}, current)).map((profile) => profile.id).sort()).toEqual([codex.id, claw.id].sort())
        expect((await rpc['tasks.list']({}, connection)).map((task) => task.id).sort()).toEqual([unassigned.id, ordinary.id].sort())
        expect((await rpc['tasks.list']({}, current)).map((task) => task.id).sort()).toEqual([unassigned.id, ordinary.id, hidden.id, planned.id].sort())
        expect(() => rpc['tasks.get']({ id: hidden.id }, connection)).toThrow(expect.objectContaining({ reason: 'agent-client-unsupported' }))
        expect(await rpc['tasks.get']({ id: hidden.id }, current)).toMatchObject({ id: hidden.id })
      })
    } finally { await profiles.close() }
  })

  it('never opens a Gateway session to discover OpenClaw models, even on refresh', async () => {
    const probe = vi.spyOn(chatCatalog, 'probeChatCatalog').mockResolvedValue(null)
    expect(await service.chatCatalog('openclaw')).toBeNull()
    expect(await service.chatCatalog('openclaw', undefined, true)).toBeNull()
    expect(probe).not.toHaveBeenCalled()
  })

  it('keeps file mentions but omits delegations from an OpenClaw phone draft', async () => {
    const profiles = new AgentProfileService(new AgentProfileStore(path.join(root, 'antumi.db')), service, { profile() {}, call() {} })
    try {
      profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly' })
      projects.remember([root])
      writeFileSync(path.join(root, 'picker.ts'), '')
      await withLimits(async (limits) => {
        const lookup = chatRpc(limits, profiles)['mobile.draftCompletions']
        const phone: Connection = { ...connection, mobile: { deviceId: 'phone', access: 'operate' } }
        const list = (agent: 'codex' | 'openclaw') => lookup({ agent, kind: 'mention', projectPaths: [root], permissionMode: 'ask', query: 'picker' }, phone)
        expect((await list('codex')).agents?.map((a) => a.name)).toContain('Reviewer')
        expect(await list('openclaw')).toMatchObject({ files: [{ relative: 'picker.ts' }], agents: [], squads: [] })
      })
    } finally { await profiles.close() }
  })

  it('checks every draft project before a phone may discover commands or search files', async () => {
    const read = vi.spyOn(service, 'chatCommands').mockResolvedValue([])
    mkdirSync(path.join(root, 'shared'))
    // The shared root is kept resolved; macOS's tmpdir is a symlink to /private/var.
    const shared = realpathSync(path.join(root, 'shared'))
    const recent = path.join(root, 'recent')
    mkdirSync(recent)
    projects.remember([recent])
    writeFileSync(path.join(shared, 'picker.ts'), '')
    const mobileStore = new MobileStore(path.join(root, 'antumi.db'))
    const mobile = new MobileService(mobileStore, { dir: path.join(root, 'phone'), connections: () => [], changed() {} })
    try {
      await mobile.setProjectRoot(shared)
      await withLimits(async (limits) => {
        const lookup = chatRpc(limits, undefined, undefined, mobile)['mobile.draftCompletions']
        const phone: Connection = { ...connection, mobile: { deviceId: 'phone', access: 'operate' } }
        const params = { agent: 'codex' as const, permissionMode: 'plan' as const, projectPaths: [...projects.recent(), shared], query: 'picker' }
        expect(await lookup({ ...params, kind: 'command' }, phone)).toEqual({ commands: [] })
        expect(await lookup({ ...params, kind: 'mention' }, phone)).toMatchObject({ files: [{ relative: 'picker.ts' }] })
        await mobile.setProjectRoot(null)
        for (const kind of ['mention', 'command'] as const) {
          await expect(lookup({ ...params, kind }, phone)).rejects.toMatchObject({ reason: 'mobile-folder-not-shared' })
        }
        expect(read).toHaveBeenCalledTimes(1)
      })
    } finally {
      mobile.stop()
      mobileStore.close()
    }
  })

  it('discovers commands without a project, conversation, stage or daemon process', async () => {
    const commands = [{ name: 'review', description: '', argumentHint: null, kind: 'skill' as const }]
    const probe = vi.spyOn(chatCatalog, 'probeChatCommands').mockResolvedValue(commands)
    expect(await service.chatCommands('codex', [])).toEqual(commands)
    expect(probe.mock.calls[0]?.[2]).toBe(path.join(root, 'sessions'))
    expect(service.list()).toEqual([])
    expect(daemon.spawns).toEqual([])
  })

  it('discovers a profile’s skills and commands in its selected projects and account', async () => {
    const extra = path.join(root, 'extra')
    mkdirSync(extra)
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Reviewer', agent: 'codex', capability: 'readOnly', skills: [], mcpServers: [], archivedAt: null, createdAt: 1, updatedAt: 1 })
    const skills = vi.fn(async () => ({ dir: path.join(root, 'skills') }))
    const mcp = vi.fn(() => [])
    const account = vi.fn(async () => ({ id: 'default', env: { CODEX_HOME: path.join(root, 'account') } }))
    service.setSkillsProvider(skills)
    service.setUserMcpProvider(mcp)
    service.setAccounts({ launch: account, activeOf: () => 'default', exists: () => true })
    const command = vi.spyOn(codex, 'command')
    const driver = vi.spyOn(codex, 'createDriver')
    const probe = vi.spyOn(chatCatalog, 'probeChatCommands').mockResolvedValue([])
    expect(await service.chatCommands('codex', [root, extra], { profile, account: 'default' })).toEqual([])
    expect(driver).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ skills: { dir: path.join(root, 'skills') } }))
    expect(skills).toHaveBeenCalledWith('codex', [])
    expect(mcp).toHaveBeenCalledWith('codex', true, [])
    expect(account).toHaveBeenCalledWith('codex', 'default')
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ extraProjects: [realpathSync(extra)], skills: { dir: path.join(root, 'skills') }, account: { id: 'default', env: { CODEX_HOME: path.join(root, 'account') } }, nativeMemory: 'off' }))
    expect(probe.mock.calls[0]?.[2]).toBe(realpathSync(root))
    expect(service.list()).toEqual([])
    expect(daemon.spawns).toEqual([])
  })

  it('gives a Codex conversation the skills its agent selected, as a skills root', async () => {
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Writer', agent: 'codex', capability: 'develop', skills: [{ repo: 'notes-repo', skill: 'notes' }], mcpServers: [], archivedAt: null, createdAt: 1, updatedAt: 1 })
    const bundle = path.join(root, 'bundle')
    const skills = vi.fn(async () => ({ dir: bundle }))
    service.setSkillsProvider(skills)
    const chat = await codexOpens(service.create('codex', [], undefined, { profile }))
    expect(skills).toHaveBeenCalledWith('codex', [{ repo: 'notes-repo', skill: 'notes' }])
    expect(daemon.written(chat.sessionId!)).toContainEqual({ id: 'antumi-skill-roots', method: 'skills/extraRoots/set', params: { extraRoots: [path.join(bundle, '.agents', 'skills')] } })
  })

  it('reads an environment’s commands once for a while, and none from an agent that would open a session to list them', async () => {
    const commands = [{ name: 'review', description: '', argumentHint: null, kind: 'skill' as const }]
    const probe = vi.spyOn(chatCatalog, 'probeChatCommands').mockResolvedValue(commands)
    expect(await service.chatCommands('codex', [root])).toEqual(commands)
    expect(await service.chatCommands('codex', [root])).toEqual(commands)
    expect(probe).toHaveBeenCalledTimes(1)
    await service.chatCommands('codex', [root], { account: 'second' })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(await service.chatCommands('opencode', [root])).toBeNull()
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('cleans a probe’s launch files on failure and leaves a deferred worktree uncreated', async () => {
    const cwd = path.join(root, 'not-created-worktree')
    let files = ''
    if (!codex.launch) throw new Error('expected Codex launch support')
    vi.spyOn(codex.launch, 'prepare').mockImplementation(async (stage) => {
      files = launchDir(stage)
      mkdirSync(files, { recursive: true })
      writeFileSync(path.join(files, 'temporary'), 'probe')
      return { env: { COMMAND_PROBE: 'yes' } }
    })
    vi.spyOn(chatCatalog, 'probeChatCommands').mockRejectedValue(new Error('probe failed'))
    await expect(service.chatCommands('codex', [root], { cwd })).rejects.toThrow('probe failed')
    expect(existsSync(files)).toBe(false)
    expect(existsSync(cwd)).toBe(false)
    expect(service.list()).toEqual([])
  })

  it('keeps consuming agent output and saves its latest offset after a SQLite write lock clears', async () => {
    const conversation = await service.create('claude', [])
    const stage = service.stages(conversation.id).at(-1)!
    const sessionId = conversation.sessionId!
    const lock = new DatabaseSync(path.join(root, 'antumi.db'))
    try {
      const onDisk = () => lock.prepare('SELECT chat_offset AS offset FROM conversation_stages WHERE id = ?').get(stage.id)?.offset
      const before = onDisk()
      lock.exec('BEGIN IMMEDIATE')
      daemon.print(sessionId, 'first warning\n')
      daemon.print(sessionId, 'second warning\n')
      const end = daemon.sessions.get(sessionId)!.output.length
      expect(onDisk()).toBe(before)
      expect(store.chatOffset(stage.id)).toBe(end)
      lock.exec('COMMIT')
      await vi.waitFor(() => expect(onDisk()).toBe(end), { timeout: 2500 })
    } finally { lock.close() }
  })

  it('reads chat history under a SQLite write lock and still saves later context updates', async () => {
    const conversation = await service.create('claude', [])
    const sessionId = conversation.sessionId!
    daemon.emit(sessionId, { type: 'assistant', message: { id: 'context', model: 'claude-sonnet-5', content: [], usage: { input_tokens: 100 } } })
    const stage = service.stages(conversation.id).at(-1)!
    await withLimits(async (limits) => {
      const handlers = chatRpc(limits)
      const lock = new DatabaseSync(path.join(root, 'antumi.db'))
      try {
        lock.exec('BEGIN IMMEDIATE')
        const page = await handlers['conversations.watchChat']({ id: conversation.id }, connection)
        expect(page.items.some((item) => item.kind === 'state')).toBe(true)
        expect(service.stageChatItems(conversation.id, stage.id).some((item) => item.kind === 'state')).toBe(true)
        lock.exec('COMMIT')
      } finally { lock.close() }
    })
    daemon.emit(sessionId, { type: 'assistant', message: { id: 'next-context', model: 'claude-sonnet-5', content: [], usage: { input_tokens: 200 } } })
    expect(service.get(conversation.id).context).toMatchObject({ used: 200 })
  })

  it('publishes context changes to the list without waiting for activity to change', async () => {
    const events: ConversationEvent[] = []
    service = serve((event) => events.push(event))
    const conversation = await service.create('claude', [])
    const sessionId = service.get(conversation.id).sessionId!
    expect(service.get(conversation.id).context).toBeNull()
    const usage = { type: 'assistant', message: { id: 'context', model: 'claude-sonnet-5', content: [], usage: { input_tokens: 100, cache_creation_input_tokens: 200, cache_read_input_tokens: 300 } } }
    daemon.emit(sessionId, usage)
    const context = service.get(conversation.id).context
    expect(context).toMatchObject({ used: 600 })
    expect(context?.window).toBeNull()
    expect(events.filter((event) => event.type === 'changed').at(-1)).toMatchObject({ conversation: { id: conversation.id, context } })
    const changes = events.filter((event) => event.type === 'changed').length
    daemon.emit(sessionId, usage)
    expect(events.filter((event) => event.type === 'changed')).toHaveLength(changes)

    daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: false, result: '', duration_ms: 1, modelUsage: { 'claude-sonnet-5': { contextWindow: 200_000 } } })
    expect(service.list()[0]?.context).toEqual({ used: 600, window: 200_000 })

    daemon.emit(sessionId, { type: 'system', subtype: 'compact_boundary', compact_metadata: { post_tokens: 200 } })
    expect(service.list()[0]?.context).toMatchObject({ used: 200 })
    daemon.emit(sessionId, { type: 'system', subtype: 'compact_boundary' })
    expect(service.list()[0]?.context).toBeNull()
    expect(events.filter((event) => event.type === 'changed').at(-1)).toMatchObject({ conversation: { context: null } })
  })

  it('keeps context in stopped and restarted lists and confines it to the newest stage', async () => {
    const conversation = await service.create('claude', [])
    const sessionId = service.get(conversation.id).sessionId!
    daemon.emit(sessionId, { type: 'assistant', message: { id: 'context', model: 'claude-sonnet-5', content: [], usage: { input_tokens: 42_000 } } })
    await service.stop(conversation.id)
    const saved = service.get(conversation.id).context
    expect(saved).toMatchObject({ used: 42_000 })
    service = serve()
    expect(service.list()[0]?.context).toEqual(saved)
    const previous = store.latestStage(conversation.id, 'claude')!

    // A database upgraded from before summaries restores its last stage without opening the chat.
    const database = new DatabaseSync(path.join(root, 'antumi.db'))
    database.prepare('UPDATE conversation_stages SET context_usage = NULL WHERE id = ?').run(previous.id)
    database.close()
    expect(service.list()[0]?.context).toBeNull()
    await service.reconcile([])
    expect(service.list()[0]?.context).toEqual(saved)
    expect(store.missingContextStages()).toEqual([])

    const next = store.startStage(conversation.id, 'claude', null, 0)
    expect(service.list()[0]?.context).toBeNull()
    service.stageChatItems(conversation.id, previous.id)
    expect(service.list()[0]?.context).toBeNull()
    store.setStageContext(next.id, { used: 0, window: 200_000 })
    expect(service.list()[0]?.context).toEqual({ used: 0, window: 200_000 })
  })

  it('reads live settings for a fresh conversation without starting or changing the source', async () => {
    const extra = path.join(root, 'extra')
    mkdirSync(extra)
    const source = await service.create('claude', [root, extra])
    await service.send(source.id, 'old context')
    await settle()
    await service.setOption(source.id, 'permissionMode', 'plan')
    await settle()
    const state = service.stageChatItems(source.id, service.stages(source.id).at(-1)!.id).findLast((item) => item.kind === 'state')
    if (!state) throw new Error('expected a live chat state')
    const before = service.get(source.id)
    const messages = service.messages(source.id)
    const spawns = daemon.spawns.length
    expect(service.configuration(source.id)).toEqual({
      agent: 'claude', projectPaths: before.projectPaths, modelProvider: null,
      permissionMode: state.permissionMode, model: state.model, effort: state.effort
    })
    expect(service.configuration(source.id).projectPaths).not.toBe(before.projectPaths)
    expect(service.get(source.id)).toEqual(before)
    expect(service.messages(source.id)).toEqual(messages)
    expect(service.list()).toHaveLength(1)
    expect(daemon.spawns).toHaveLength(spawns)
  })

  describe('reusable profiles and accounts', () => {
    const profileFor = (agent: 'claude' | 'codex', capability: 'develop' | 'readOnly') => AgentProfile.parse({
      id: randomUUID(), name: 'Reviewer', agent, capability, archivedAt: null, createdAt: 1, updatedAt: 1
    })
    const sourceFor = (profile?: AgentProfile) => {
      const source = store.create(profile?.agent ?? 'claude', root, [root])
      store.setChatOptions(source.id, { permissionMode: 'acceptEdits', [source.agent]: { model: 'selected-model', effort: 'high', account: 'work' } })
      if (profile) store.setProfile(source.id, profile)
      return source
    }
    const accounts = (exists = true) => service.setAccounts({ launch: async () => null, activeOf: () => 'default', exists: (agent, id) => exists && agent === 'claude' && id === 'work' })

    it.each([
      ['claude', 'develop'], ['claude', 'readOnly'], ['codex', 'develop'], ['codex', 'readOnly']
    ] as const)('exports the current %s %s profile and its permission constraints', (agent, capability) => {
      const profile = profileFor(agent, capability)
      const source = sourceFor(profile)
      const saved = vi.fn(() => profile)
      service.setProfiles(saved)
      expect(service.configuration(source.id)).toEqual({
        agent, projectPaths: [root], modelProvider: null, profileId: profile.id,
        permissionMode: 'acceptEdits', model: 'selected-model', effort: 'high'
      })
      expect(saved).toHaveBeenCalledWith(profile.id)
    })

    it('uses the snapshot when no saved-profile resolver is installed', () => {
      const profile = profileFor('claude', 'develop')
      expect(service.configuration(sourceFor(profile).id).profileId).toBe(profile.id)
    })

    it('creates the reused read-only identity with its account, read-only by its instructions in the mode it had', async () => {
      const profile = profileFor('claude', 'readOnly')
      accounts()
      service.setProfiles(() => profile)
      const configuration = service.configuration(sourceFor(profile).id)
      const created = await service.create(configuration.agent, configuration.projectPaths, true, {
        profile, permissionMode: configuration.permissionMode ?? undefined, model: configuration.model ?? undefined,
        effort: configuration.effort ?? undefined, account: configuration.account ?? undefined, deferStart: true, deferWorkspace: true
      })
      expect(store.get(created.id)).toMatchObject({ profile, workspaceReadOnly: true, readOnlyByInstruction: true })
      expect(service.get(created.id).chatOptions).toMatchObject({ account: 'work', permissionMode: 'acceptEdits', model: 'selected-model', effort: 'high' })
      expect(daemon.spawns).toEqual([])
    })

    it.each([
      { model: undefined, effort: undefined, expectedModel: 'saved-model', expectedEffort: 'high' },
      { model: 'saved-model', effort: undefined, expectedModel: 'saved-model', expectedEffort: 'high' },
      { model: 'other-model', effort: undefined, expectedModel: 'other-model', expectedEffort: null },
      { model: 'other-model', effort: 'low', expectedModel: 'other-model', expectedEffort: 'low' }
    ])('creates the reused profile through RPC without mixing model $model and effort $effort defaults', async ({ model, effort, expectedModel, expectedEffort }) => {
      accounts()
      const profiles = new AgentProfileService(new AgentProfileStore(path.join(root, 'antumi.db')), service, { profile() {}, call() {} })
      try {
        const profile = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly', model: 'saved-model', effort: 'high' })
        await withLimits(async (limits) => {
          const created = await chatRpc(limits, profiles)['conversations.create']({
            agent: 'claude', projectPaths: [root], profileId: profile.id, account: 'work', permissionMode: 'bypass', model, effort, deferStart: true, deferWorkspace: true
          }, connection)
          expect(store.get(created.id)).toMatchObject({ profile, workspaceReadOnly: true, readOnlyByInstruction: true })
          expect(created.chatOptions).toMatchObject({ account: 'work', permissionMode: 'bypass', model: expectedModel, effort: expectedEffort })
        })
      } finally { await profiles.close() }
    })

    it('starts an agent\'s conversation in the mode the user holds it to when the start picks none', async () => {
      const profiles = new AgentProfileService(new AgentProfileStore(path.join(root, 'antumi.db')), service, { profile() {}, call() {} })
      try {
        const allowed = profiles.save({ name: 'Allowed', agent: 'claude', capability: 'develop', permissions: { mode: 'bypass' } })
        const careful = profiles.save({ name: 'Careful', agent: 'claude', capability: 'develop', permissions: { mode: 'acceptEdits' } })
        await withLimits(async (limits) => {
          const create = (profileId: string, permissionMode?: 'ask') => chatRpc(limits, profiles)['conversations.create']({ agent: 'claude', projectPaths: [root], profileId, permissionMode, deferStart: true, deferWorkspace: true }, connection)
          // Allowing everything is the user's, given on the agent: the start need not say it may.
          const open = await create(allowed.id)
          expect(open.chatOptions).toMatchObject({ permissionMode: 'bypass' })
          expect(service.allowsBypass(open.id)).toBe(true)
          expect((await create(careful.id)).chatOptions).toMatchObject({ permissionMode: 'acceptEdits' })
          // A mode picked for this conversation stands.
          const asked = await create(allowed.id, 'ask')
          expect(asked.chatOptions).toMatchObject({ permissionMode: 'ask' })
          expect(service.allowsBypass(asked.id)).toBe(false)
        })
      } finally { await profiles.close() }
    })

    it.each(['archived', 'deleted', 'channels', 'agent-changed'] as const)('drops a %s profile while retaining base settings', (change) => {
      const profile = profileFor('claude', 'readOnly')
      const source = sourceFor(profile)
      const provider = randomUUID()
      store.setModelProvider(source.id, provider)
      service.setProfiles(() => change === 'deleted' ? null : {
        ...profile, ...(change === 'archived' ? { archivedAt: 2 } : {}),
        ...(change === 'channels' ? { audience: 'channels' as const } : {}),
        ...(change === 'agent-changed' ? { agent: 'codex' as const } : {})
      })
      expect(service.configuration(source.id)).toEqual({
        agent: 'claude', projectPaths: [root], modelProvider: provider, permissionMode: 'acceptEdits', model: 'selected-model', effort: 'high'
      })
    })

    it('keeps a read-only profile on an agent without a read-only mode, as reading is said rather than fenced', () => {
      const profile = AgentProfile.parse({ ...profileFor('claude', 'readOnly'), agent: 'gemini' })
      service.setProfiles(() => profile)
      expect(service.configuration(sourceFor(profile).id)).toMatchObject({ profileId: profile.id })
    })

    it('reuses the mode a read-only profile\'s conversation runs in', async () => {
      const source = await service.create('claude', [], true, { permissionMode: 'acceptEdits' })
      await settle()
      await service.setOption(source.id, 'permissionMode', 'acceptEdits')
      await settle()
      expect(service.configuration(source.id).permissionMode).toBe('acceptEdits')
      const profile = profileFor('claude', 'develop')
      store.setProfile(source.id, profile)
      service.setProfiles(() => ({ ...profile, capability: 'readOnly' }))
      expect(service.configuration(source.id)).toMatchObject({ profileId: profile.id, permissionMode: 'acceptEdits' })
    })

    it('keeps only a selected account that still exists for the conversation agent', () => {
      const source = sourceFor()
      accounts()
      expect(service.configuration(source.id).account).toBe('work')
      accounts(false)
      expect(service.configuration(source.id)).not.toHaveProperty('account')
      service.setAccounts({ launch: async () => null, activeOf: () => 'default', exists: (agent, id) => agent === 'codex' && id === 'work' })
      expect(service.configuration(source.id)).not.toHaveProperty('account')
    })

    it('omits selected accounts on providers, including a provider added to the saved profile', () => {
      accounts()
      const profile = profileFor('claude', 'develop')
      const source = sourceFor(profile)
      const provider = randomUUID()
      store.setModelProvider(source.id, provider)
      service.setProfiles(() => null)
      expect(service.configuration(source.id)).toMatchObject({ modelProvider: provider })
      expect(service.configuration(source.id)).not.toHaveProperty('account')
      store.setModelProvider(source.id, null)
      service.setProfiles(() => ({ ...profile, modelProvider: provider }))
      expect(service.configuration(source.id)).toMatchObject({ profileId: profile.id, modelProvider: provider })
      expect(service.configuration(source.id)).not.toHaveProperty('account')
      store.setModelProvider(source.id, provider)
      service.setProfiles(() => profile)
      expect(service.configuration(source.id)).toMatchObject({ modelProvider: null, account: 'work' })
    })
  })

  it('lets phones observe delegated work without consuming the caller’s pending result', async () => {
    const parent = store.create('claude', root, [root])
    const records = new AgentProfileStore(path.join(root, 'antumi.db'))
    const profiles = new AgentProfileService(records, service, { profile() {}, call() {} })
    try {
      const profile = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly' })
      const call = records.saveCall(AgentCall.parse({
        id: randomUUID(), parentId: parent.id, conversationId: randomUUID(), profile, instruction: 'Review',
        permissionMode: 'readOnly', readOnly: true, state: 'completed', result: 'All checked', error: null, delivered: false, createdAt: 1, updatedAt: 1
      }))
      await withLimits(async (limits) => {
        const handlers = chatRpc(limits, profiles)
        for (const access of ['view', 'operate'] as const) {
          const phone: Connection = { ...connection, mobile: { deviceId: 'phone', access } }
          expect(await handlers['agentCalls.list']({ id: parent.id }, phone)).toMatchObject([{ id: call.id, delivered: false }])
          expect(() => handlers['agentCalls.list']({ id: parent.id, read: true }, phone)).toThrow(expect.objectContaining({ reason: 'mobile-not-allowed' }))
          expect(records.call(call.id).delivered).toBe(false)
        }
        expect(await handlers['agentCalls.list']({ id: parent.id, read: true }, connection)).toMatchObject([{ delivered: true }])
      })
    } finally { await profiles.close() }
  })

  it('lets a phone open an agent\'s home, and answer or send back only as the user', async () => {
    const parent = store.create('claude', root, [root])
    const records = new AgentProfileStore(path.join(root, 'antumi.db'))
    const profiles = new AgentProfileService(records, service, { profile() {}, call() {} })
    service.setProfiles((id) => profiles.saved(id))
    try {
      const profile = profiles.save({ name: 'Assistant', agent: 'claude', capability: 'develop' })
      await withLimits(async (limits) => {
        const handlers = chatRpc(limits, profiles)
        const phone: Connection = { ...connection, mobile: { deviceId: 'phone', access: 'operate' } }
        // The phone's first message to it opens one, the same one the computer then gets.
        const home = await handlers['agentProfiles.openHome']({ id: profile.id }, phone)
        expect(profiles.saved(profile.id)?.homeConversationId).toBe(home.id)
        expect((await handlers['agentProfiles.openHome']({ id: profile.id }, connection)).id).toBe(home.id)
        const callId = randomUUID()
        expect(() => handlers['agentCalls.reply']({ id: parent.id, callId, answer: '好', by: 'caller' }, phone)).toThrow(expect.objectContaining({ reason: 'mobile-not-allowed' }))
        expect(() => handlers['taskCalls.message']({ id: parent.id, callId, text: '再改改' }, phone)).toThrow(expect.objectContaining({ reason: 'mobile-not-allowed' }))
        expect(() => handlers['taskCalls.message']({ id: parent.id, callId, text: '再改改', by: 'caller' }, phone)).toThrow(expect.objectContaining({ reason: 'mobile-not-allowed' }))
      })
    } finally { await profiles.close() }
  })

  it('lets the browser leave for a site once no agent is left to ask through', async () => {
    const running = await service.create('claude', [])
    await settle()
    expect(service.get(running.id).sessionId).not.toBeNull()
    const asked = service.askHost(running.id, 'mp.csdn.net', 'https://mp.csdn.net/')
    expect(await Promise.race([asked, new Promise((resolve) => setTimeout(() => resolve('waiting'), 20))])).toBe('waiting')
    await service.stop(running.id)
    await expect(service.askHost(running.id, 'mp.csdn.net', 'https://mp.csdn.net/')).resolves.toBe('allow')
  })

  it('offers to allow a site always, and hands that answer to the browser', async () => {
    const running = await service.create('claude', [])
    await settle()
    const asked = service.askHost(running.id, 'www.zhihu.com', 'https://www.zhihu.com/search?q=agents')
    const card = () => service.stageChatItems(running.id, service.stages(running.id).at(-1)!.id).find((item) => item.kind === 'approval')
    const approval = card()
    expect(approval?.kind === 'approval' && approval.choices?.map((choice) => choice.id)).toEqual(['allow', 'allowForSession', ALLOW_SITE_ALWAYS, 'deny'])
    await service.respond(running.id, approval!.kind === 'approval' ? approval!.requestId : '', { decision: 'allowForSession', choice: ALLOW_SITE_ALWAYS })
    await expect(asked).resolves.toBe(ALLOW_SITE_ALWAYS)
    expect(card()).toMatchObject({ resolution: 'allowedForSession', chosen: ALLOW_SITE_ALWAYS })
  })

  it('copies stopped settings after a restart without reviving the previous model effort', async () => {
    const source = await service.create('claude', [])
    await service.stop(source.id)
    await service.setOption(source.id, 'model', 'sonnet')
    await service.setOption(source.id, 'effort', 'high')
    await service.setOption(source.id, 'permissionMode', 'plan')
    expect(service.configuration(source.id)).toEqual({ agent: 'claude', projectPaths: [], modelProvider: null, permissionMode: 'plan', model: 'sonnet', effort: 'high' })
    await service.setOption(source.id, 'model', 'haiku')
    service = serve()
    expect(service.configuration(source.id)).toEqual({ agent: 'claude', projectPaths: [], modelProvider: null, permissionMode: 'plan', model: 'haiku', effort: null })
  })

  it('copies deferred settings and keeps a new conversation free of history and ownership', async () => {
    await service.create('claude', [])
    const source = await service.create('claude', [root], true, { deferStart: true, model: 'sonnet', effort: 'high', permissionMode: 'plan' })
    service.rename(source.id, 'original title')
    const configuration = service.configuration(source.id)
    expect(configuration).toEqual({ agent: 'claude', projectPaths: [realpathSync(root)], modelProvider: null, model: 'sonnet', effort: 'high', permissionMode: 'plan' })
    const created = await service.create(configuration.agent, configuration.projectPaths, true, {
      deferStart: true, model: configuration.model ?? undefined, effort: configuration.effort ?? undefined, permissionMode: configuration.permissionMode ?? undefined
    })
    expect(created).toMatchObject({ workspacePath: source.workspacePath, projectPaths: source.projectPaths, sessionId: null, chatOptions: source.chatOptions })
    expect(created.id).not.toBe(source.id)
    expect(created.title).not.toBe('original title')
    expect(service.messages(created.id)).toEqual([])
    expect(service.stages(created.id)).toEqual([])
    expect(created.forkedFromId).toBeNull()
  })

  it('creates a deferred helper in the parent workspace, with a locked title and asking by default', async () => {
    const parent = await service.create('claude', [], true, { deferStart: true })
    const helper = await service.create('claude', ['/ignored'], undefined, { helperOf: parent.id, deferStart: true })
    expect(helper).toMatchObject({ helperOf: parent.id, title: '小助手', titleLocked: true,
      workspacePath: parent.workspacePath, projectPaths: parent.projectPaths, sessionId: null,
      chatOptions: { permissionMode: 'ask' } })
    expect(store.chatOptions(helper.id).allowBypass).toBe(false)
    expect(daemon.spawns).toHaveLength(0)
    expect(service.helper(parent.id)?.id).toBe(helper.id)
    const reopened = new ConversationStore(path.join(root, 'antumi.db'))
    expect(reopened.helper(parent.id)?.id).toBe(helper.id)
    reopened.close()
    expect(() => service.rename(helper.id, 'renamed')).toThrow()
    await expect(service.respond(helper.id, 'request', { decision: 'allowForSession' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await service.continue(helper.id, true)
    expect(store.chatOptions(helper.id).allowBypass).toBe(true)
    expect(service.get(helper.id).chatOptions?.permissionMode).toBe('ask')
  })

  it('starts a helper in the mode picked for it, any but plan, and keeps one picked since', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true, permissionMode: 'acceptEdits' })
    expect(service.get(helper.id).chatOptions?.permissionMode).toBe('acceptEdits')
    await service.setOption(helper.id, 'permissionMode', 'ask')
    expect(service.get(helper.id).chatOptions?.permissionMode).toBe('ask')
    await service.setOption(helper.id, 'permissionMode', 'acceptEdits')
    await expect(service.setOption(helper.id, 'permissionMode', 'plan')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.setOption(helper.id, 'permissionMode', 'readOnly')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    const other = await service.create('claude', [], false, { deferStart: true })
    await expect(service.create('claude', [], false, { helperOf: other.id, deferStart: true, permissionMode: 'plan' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.stages(helper.id)).toEqual([])
    await service.continue(helper.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']))
    expect(daemon.spawns.at(-1)?.args).not.toContain('--allow-dangerously-skip-permissions')
    // No such request is open: what matters is that the mode is not what turns it down.
    await expect(service.respond(helper.id, 'request', { decision: 'allow', mode: 'acceptEdits' })).rejects.not.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.respond(helper.id, 'request', { decision: 'allow', mode: 'plan' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
  })

  it('starts a helper allowed to bypass with nothing asked', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const helper = await service.create('claude', [], true, { helperOf: parent.id, deferStart: true, permissionMode: 'bypass' })
    expect(store.chatOptions(helper.id).allowBypass).toBe(true)
    await service.continue(helper.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions']))
  })

  it('gives a helper opened with the main conversation its latest messages with its first message only', async () => {
    const parent = await service.create('claude', [])
    say(parent.id, 'user', 'Why does the build fail?')
    say(parent.id, 'assistant', 'The lockfile is out of date.')
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true, helperContext: true })
    await service.continue(helper.id)
    const sessionId = service.get(helper.id).sessionId!
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--allowedTools', expect.stringContaining('main-context.md')]))
    await service.send(helper.id, 'What is a lockfile?')
    const context = handoffFile(sessionId)
    expect(context).toContain('The lockfile is out of date.')
    expect(context).toContain('Why does the build fail?')
    say(helper.id, 'user', 'What is a lockfile?')
    await service.send(helper.id, 'And how do I update it?')
    expect(JSON.stringify(daemon.written(sessionId)).match(/移交文件/g)).toHaveLength(1)
  })

  it('gives a helper opened without the main conversation none of it', async () => {
    const parent = await service.create('claude', [])
    say(parent.id, 'user', 'Why does the build fail?')
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    await service.continue(helper.id)
    await service.send(helper.id, 'What is a lockfile?')
    expect(JSON.stringify(daemon.written(service.get(helper.id).sessionId!))).not.toContain('移交文件')
  })

  it('lets a deferred helper choose its model and effort before its first stage', async () => {
    // Started, so the models come from its stage rather than from a claude CLI on this machine.
    const parent = await service.create('claude', [])
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true, model: 'haiku' })
    await service.setOption(helper.id, 'model', 'sonnet')
    await service.setOption(helper.id, 'effort', 'high')
    expect(service.get(helper.id).chatOptions).toMatchObject({ permissionMode: 'ask', model: 'sonnet', effort: 'high' })
    await expect(service.setOption(helper.id, 'model', 'unknown')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await service.setOption(helper.id, 'model', 'haiku')
    expect(service.get(helper.id).chatOptions).toMatchObject({ model: 'haiku', effort: null })
    expect(service.stages(helper.id)).toEqual([])
  })

  it.each(['delete', 'archive'] as const)('does not create an orphan helper while its parent is being %s', async (action) => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const creating = service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const retiring = action === 'delete' ? service.delete(parent.id) : service.setArchived(parent.id, true)
    await expect(creating).rejects.toMatchObject({ reason: 'invalid-params' })
    await retiring
    expect(store.helper(parent.id)).toBeNull()
  })

  it('takes the current parent workspace if it moves while helper creation validates', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const creating = service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const worktree = path.join(root, 'worktree')
    mkdirSync(worktree)
    store.moveWorkspace(parent.id, worktree, [worktree])
    expect(await creating).toMatchObject({ workspacePath: worktree, projectPaths: [worktree] })
  })

  it('inherits a task conversation worktree and projects, then deletes its helper with the task', async () => {
    const owner = tasks.create('Task')
    const workspace = path.join(root, 'task-worktree')
    mkdirSync(workspace)
    const parent = store.create('claude', workspace, [workspace, root], undefined, {}, { id: owner.id, title: owner.title })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    expect(helper.workspacePath).toBe(parent.workspacePath)
    expect(helper.projectPaths).toEqual(parent.projectPaths)
    await service.deleteForTask(owner.id)
    expect(store.get(helper.id)).toBeNull()
    expect(store.get(parent.id)).toBeNull()
    expect(existsSync(workspace)).toBe(true)
  })

  it('rejects missing, nested, group, squad, routine and archived helper parents', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const group = store.create('claude', root, [root], undefined, {}, null, null, { id: randomUUID(), title: 'Member' })
    const routine = store.create('claude', root, [root], undefined, {}, null, { id: randomUUID(), title: 'Routine' })
    const squad = store.create('claude', root, [root])
    store.setSquad(squad.id, randomUUID(), false)
    const archived = await service.create('claude', [], false, { deferStart: true })
    await service.setArchived(archived.id, true)
    for (const id of [randomUUID(), helper.id, group.id, squad.id, routine.id, archived.id]) {
      await expect(service.create('claude', [], false, { helperOf: id, deferStart: true })).rejects.toThrow()
    }
  })

  it('allows only one helper even when created concurrently, and allows a new one after clearing', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const results = await Promise.allSettled([
      service.create('claude', [], false, { helperOf: parent.id, deferStart: true }),
      service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    const helper = service.helper(parent.id)!
    await service.delete(helper.id)
    const next = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    expect(next.id).not.toBe(helper.id)
    expect(store.get(parent.id)).not.toBeNull()
  })

  it('keeps helpers out of lists and search, but includes them in git and capacity accounting', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    store.startStage(parent.id, 'claude', null, 0)
    store.startStage(helper.id, 'claude', null, 0)
    say(parent.id, 'user', 'needle in main')
    say(helper.id, 'user', 'needle in helper')
    expect(service.list(true, true).map((conversation) => conversation.id)).toEqual([parent.id])
    expect(service.listAll().map((conversation) => conversation.id)).toContain(helper.id)
    expect(service.search('needle')).toEqual([{ conversationId: parent.id, snippet: 'needle in main' }])
    service.setCapacity({ maxConcurrentAgents: 1, agentConcurrency: { claude: 1 } }, () => {})
    await service.continue(helper.id)
    expect(service.capacityAvailable('claude')).toBe(false)
    await expect(service.continue(parent.id)).rejects.toMatchObject({ reason: 'agent-capacity' })
  })

  it.each(['delete', 'archive'] as const)('removes the helper when its parent is %s, leaving project files', async (action) => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const file = path.join(root, 'keep.txt')
    writeFileSync(file, 'keep')
    await service.continue(helper.id)
    if (action === 'delete') await service.delete(parent.id)
    else await service.setArchived(parent.id, true)
    expect(store.get(helper.id)).toBeNull()
    if (action === 'archive') {
      expect(service.helper(parent.id)).toBeNull()
      await service.setArchived(parent.id, false)
      expect((await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })).helperOf).toBe(parent.id)
    }
    expect(readFileSync(file, 'utf8')).toBe('keep')
    expect(daemon.killed).toHaveLength(1)
  })

  const delegateOf = async (parentId: string) => {
    const child = await service.create('claude', [], false, { deferStart: true })
    store.setProfile(child.id, AgentProfile.parse({ id: randomUUID(), name: 'Reviewer', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 }), parentId, randomUUID())
    return child
  }

  it('puts delegated members away and takes them out with their caller', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const child = await delegateOf(parent.id)
    await service.continue(child.id)
    await service.setArchived(parent.id, true)
    expect(store.get(child.id)).toMatchObject({ sessionId: null, archivedAt: expect.any(Number) })
    expect(daemon.killed).toHaveLength(1)
    await service.setArchived(parent.id, false)
    expect(store.get(child.id)?.archivedAt).toBeNull()
  })

  it('will not put a caller away while a delegation it made is open, so its result is not lost', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const child = await delegateOf(parent.id)
    let open = true
    service.setDelegationOpen((id) => id === parent.id && open)
    await expect(service.setArchived(parent.id, true)).rejects.toMatchObject({ reason: 'delegation-running' })
    expect(store.get(parent.id)?.archivedAt).toBeNull()
    expect(store.get(child.id)?.archivedAt).toBeNull()
    open = false
    await service.setArchived(parent.id, true)
    expect(store.get(child.id)?.archivedAt).toEqual(expect.any(Number))
  })

  it('deletes delegated members with their caller', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const child = await delegateOf(parent.id)
    const other = await delegateOf((await service.create('claude', [], false, { deferStart: true })).id)
    await service.continue(child.id)
    await service.delete(parent.id)
    expect(store.get(child.id)).toBeNull()
    expect(store.get(other.id)).not.toBeNull()
    expect(daemon.killed).toHaveLength(1)
  })

  it('names the members that go with their callers, at any depth', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const child = await delegateOf(parent.id)
    const grandchild = await delegateOf(child.id)
    const second = await service.create('claude', [], false, { deferStart: true })
    const sibling = await delegateOf(second.id)
    await delegateOf((await service.create('claude', [], false, { deferStart: true })).id)
    expect(service.delegatesOf([parent.id]).sort()).toEqual([child.id, grandchild.id].sort())
    expect(service.delegatesOf([parent.id, second.id, child.id]).sort()).toEqual([grandchild.id, sibling.id].sort())
    expect(service.delegatesOf([grandchild.id])).toEqual([])
  })

  it('says what retiring conversations touches: members at any depth, those still at work, and running terminals', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const child = await delegateOf(parent.id)
    const grandchild = await delegateOf(child.id)
    const records = new AgentProfileStore(path.join(root, 'antumi.db'))
    const profiles = new AgentProfileService(records, service, { profile() {}, call() {} })
    const terminals = new TerminalService(path.join(root, 'antumi.db'), daemon, () => {})
    try {
      const profile = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly' })
      const call = (parentId: string, conversationId: string, state: 'running' | 'completed') => records.saveCall(AgentCall.parse({
        id: randomUUID(), parentId, conversationId, profile, instruction: 'Review',
        permissionMode: 'readOnly', readOnly: true, state, result: null, error: null, delivered: false, createdAt: 1, updatedAt: 1
      }))
      call(parent.id, child.id, 'completed')
      call(child.id, grandchild.id, 'running')
      await terminals.run(grandchild.id, root, 'pnpm dev')
      const finished = await terminals.run(parent.id, root, 'pnpm test')
      terminals.handleExit(finished.sessionId, 0)
      await terminals.run((await service.create('claude', [], false, { deferStart: true })).id, root, 'pnpm dev')
      await withLimits(async (limits) => {
        const impact = await chatRpc(limits, profiles, terminals)['conversations.retireImpact']({ ids: [parent.id] }, connection)
        expect({ ...impact, delegates: [...impact.delegates].sort() }).toEqual({ delegates: [child.id, grandchild.id].sort(), runningDelegates: 1, dispatched: 0, terminals: 1 })
      })
    } finally {
      terminals.close()
      await profiles.close()
    }
  })

  it('tidies members a caller left behind: deleted with a deleted one, put away with an archived one', async () => {
    const archived = await service.create('claude', [], false, { deferStart: true })
    const live = await service.create('claude', [], false, { deferStart: true })
    const stray = await delegateOf(randomUUID())
    const shelved = await delegateOf(archived.id)
    const kept = await delegateOf(live.id)
    store.setArchived(archived.id, true)
    await service.tidyDelegates()
    expect(store.get(stray.id)).toBeNull()
    expect(store.get(shelved.id)?.archivedAt).toEqual(expect.any(Number))
    expect(store.get(kept.id)?.archivedAt).toBeNull()
  })

  it('does not start or send an agent turn while Git holds its repository', async () => {
    const created = await service.create('claude', [], false, { deferStart: true })
    service.setGitGuard(async () => { throw new Error('Git is busy') })
    await expect(service.continue(created.id)).rejects.toThrow('Git is busy')
    expect(daemon.spawns).toHaveLength(0)
    expect(service.get(created.id).starting).toBe(false)
    await expect(service.send(created.id, 'start')).rejects.toThrow('Git is busy')
    expect(service.isGitPending(created.id)).toBe(false)
    expect(daemon.spawns).toHaveLength(0)
  })

  it('hands Claude the configured auto-compaction window or the long-task default', async () => {
    service.setClaudeAutoCompactWindow(250_000)
    await service.create('claude', [])
    expect(daemon.spawns[0]?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('250000')
    service.setClaudeAutoCompactWindow(null)
    await service.create('claude', [])
    expect(daemon.spawns[1]?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('200000')
  })

  it('keeps a Codex thread in its original history directory after changing the setting and restarting core', async () => {
    const native = path.join(root, 'native-codex')
    const isolated = path.join(root, 'agent-homes', 'codex', 'account-default')
    mkdirSync(path.join(native, 'sessions'), { recursive: true })
    writeFileSync(path.join(native, 'config.toml'), `sqlite_home = ${JSON.stringify(native)}\n`)
    vi.stubEnv('CODEX_HOME', native)
    try {
      const shared = await codexOpens(service.create('codex', []), 'shared-thread')
      await service.stop(shared.id)
      service.setIsolatedHistory({ codex: true })

      const resumedShared = await codexOpens(service.continue(shared.id), 'shared-thread')
      expect(daemon.spawns.at(-1)?.env?.CODEX_HOME).toBeUndefined()
      expect(daemon.written(resumedShared.sessionId!)).toContainEqual(expect.objectContaining({ method: 'thread/resume' }))
      await service.stop(shared.id)

      const privateChat = await codexOpens(service.create('codex', []), 'isolated-thread')
      expect(service.stages(privateChat.id).at(-1)?.isolatedHistory).toBe(true)
      expect(daemon.spawns.at(-1)?.env).toMatchObject({ CODEX_HOME: isolated, CODEX_SQLITE_HOME: isolated })
      expect(daemon.spawns.at(-1)?.args).toContain(`sqlite_home=${JSON.stringify(isolated)}`)
      expect(existsSync(path.join(isolated, 'sessions'))).toBe(false)
      await service.stop(privateChat.id)

      service = serve()
      const resumedPrivate = await codexOpens(service.continue(privateChat.id), 'isolated-thread')
      expect(daemon.spawns.at(-1)?.env).toMatchObject({ CODEX_HOME: isolated, CODEX_SQLITE_HOME: isolated })
      expect(daemon.written(resumedPrivate.sessionId!)).toContainEqual(expect.objectContaining({ method: 'thread/resume', params: expect.objectContaining({ threadId: 'isolated-thread' }) }))
      await service.send(privateChat.id, 'first isolated message')
      const first = service.chatPage(privateChat.id).items.find((item) => item.kind === 'user')!
      daemon.emit(resumedPrivate.sessionId!, { method: 'turn/completed', params: { threadId: 'isolated-thread', turn: { id: 'turn-1', status: 'completed' } } })
      await codexOpens(service.rewind(privateChat.id, first.stageId, first.id, 'edited isolated message'), 'edited-thread')
      expect(daemon.spawns.at(-1)?.env).toMatchObject({ CODEX_HOME: isolated, CODEX_SQLITE_HOME: isolated })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('retires a missing daemon session before resuming the same conversation', async () => {
    const first = await service.create('claude', [])
    daemon.reply = () => {}
    await service.send(first.id, 'first')
    await service.send(first.id, 'queued before daemon restart', [], true, false, 'surviving-queue')
    daemon.sessions.delete(first.sessionId!)
    await service.reconcile([], Date.now() + 1)
    expect(service.get(first.id).sessionId).toBeNull()
    expect(service.stageChatItems(first.id, service.stages(first.id)[0]!.id).filter((item) => item.kind === 'turn')).toMatchObject([{ state: 'interrupted' }])
    const next = await service.continue(first.id)
    await service.send(first.id, 'next', [], false, false, 'next-ref')
    expect(daemon.written(next.sessionId!).at(-1)).toMatchObject({ type: 'user', message: { content: 'next' } })
    expect(service.chatPage(first.id).items.filter((item) => item.id === 'u:next-ref')).toHaveLength(1)
    expect(service.chatPage(first.id).items.findLast((item) => item.kind === 'state')).toMatchObject({ queue: [{ ref: 'surviving-queue', held: true }] })
  })

  it('fits phone history pages by UTF-8 size, with stage cursors and the latest options', async () => {
    await withLimits(async (limits) => {
      const chat = await service.create('claude', [], false, { deferStart: true })
      const state = ChatItem.parse({
        id: 'state', stageId: '', revision: 0, at: 0, kind: 'state',
        permissionMode: 'default', permissionModes: ['default'],
        model: null, models: [], effort: null, context: null, todos: [], activity: null, queued: null
      })
      const importStage = (messages: [string, string][]) => {
        service.importStage(chat.id, 'claude', null, {
          entries: [
            { at: 0, item: state },
            ...messages.map(([id, text], at) => ({
              at: at + 1, item: { id, stageId: '', revision: 0, at: at + 1, kind: 'assistant' as const, text, streaming: false }
            }))
          ],
          messages: []
        })
        return service.stages(chat.id).at(-1)!.id
      }
      const text = '你'.repeat(1024 * 1024)
      const old = importStage([['old-oversized', text.repeat(3)], ['old-tail', 'Earlier reply']])
      const latest = importStage([['recent-a', text], ['recent-b', text], ['recent-tail', 'Latest reply']])
      const phone: Connection = { ...connection, watching: new Set(), mobile: { deviceId: 'phone', access: 'view' } }
      const rpc = chatRpc(limits)
      const params = { id: chat.id, limit: 200 }
      const ids = (items: ChatItem[]) => items.filter((item) => item.kind !== 'state').map((item) => item.id)

      const first = await rpc['conversations.watchChat'](params, phone)
      expect(first.before).toBe(latest)
      expect(first.truncated).toBeUndefined()
      expect(ids(first.items)).toEqual(['recent-a', 'recent-b', 'recent-tail'])
      expect(first.items[0]).toMatchObject({ kind: 'state', stageId: latest })
      expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(MAX_FRAME_BYTES)
      expect(phone.watching.has(chat.id)).toBe(true)

      const earlier = await rpc['conversations.chatItems']({ ...params, before: latest }, phone)
      expect(earlier).toMatchObject({ before: null, truncated: true })
      expect(earlier.items[0]).toMatchObject({ kind: 'state', stageId: old })
      expect(ids(earlier.items)).toEqual(['old-tail'])

      const desktop = await rpc['conversations.watchChat'](params, connection)
      expect(desktop.before).toBeNull()
      expect(ids(desktop.items)).toEqual(['old-oversized', 'old-tail', 'recent-a', 'recent-b', 'recent-tail'])
    })
  })

  it('asks plugins afresh for context when an edited message is sent again in its place', async () => {
    await withLimits(async (limits) => {
      const chat = await service.create('claude', [], false, { deferStart: true })
      const rewind = vi.spyOn(service, 'rewind').mockResolvedValue({ files: null })
      const addition = { text: '\n\nADDED', references: [{ start: 2, end: 7, target: { kind: 'file' as const, path: '/p/1.txt', relative: null } }] }
      const prepare = vi.fn(async () => addition)
      const rpc = chatRpc(limits, undefined, undefined, undefined, { prepare })
      await rpc['conversations.rewind']({ id: chat.id, stageId: 's1', itemId: 'u1', text: 'fix TK-1', images: [], restoreFiles: false }, connection)
      expect(prepare).toHaveBeenCalledWith(chat.id, 'fix TK-1', undefined, undefined)
      expect(rewind).toHaveBeenCalledWith(chat.id, 's1', 'u1', 'fix TK-1\n\nADDED', [], [{ ...addition.references[0], start: 10, end: 15 }], false)
      rewind.mockRestore()
    })
  })

  it('keeps a plugin card once in the stage, for the user alone, as a card to a client reading cards and as its fallback to any other', async () => {
    const events: ConversationEvent[] = []
    service = serve((event) => events.push(event))
    await withLimits(async (limits) => {
      const chat = await service.create('claude', [], false, { deferStart: true })
      await expect(service.addPluginCard(chat.id, { plugin: 'acme.ci', view: { children: [] }, fallback: 'CI passed' })).rejects.toMatchObject({ reason: 'conversation-not-started' })
      service.importStage(chat.id, 'claude', null, { entries: [{ at: 1, item: { id: 'reply', kind: 'assistant', text: 'Done', streaming: false } }], messages: [] })
      const stage = service.stages(chat.id).at(-1)!
      const before = service.messages(chat.id)
      const view = { title: 'CI', children: [{ type: 'stat' as const, label: 'Last', value: 'passed', tone: 'success' as const }] }
      const id = await service.addPluginCard(chat.id, { plugin: 'acme.ci', view, fallback: 'CI passed' })
      const card = { id, stageId: stage.id, kind: 'pluginCard', plugin: 'acme.ci', view, fallback: 'CI passed' }
      expect(events.flatMap((event) => event.type === 'chatItems' ? event.items : [])).toEqual([expect.objectContaining(card)])
      expect(ChatLog.of(path.join(root, 'sessions'), chat.id, stage.id).read().records.filter((record) => record.dir === 'item' && record.item.kind === 'pluginCard')).toHaveLength(1)
      // Nothing of it is what the next agent or a handoff reads, and no agent was started for it.
      expect(service.messages(chat.id)).toEqual(before)
      expect(daemon.spawns).toHaveLength(0)

      const rpc = chatRpc(limits)
      const reading: Connection = { ...connection, watching: new Set(), reads: new Set([PLUGIN_CHAT_CARDS_READ]) }
      const older: Connection = { ...connection, watching: new Set() }
      const phone: Connection = { ...reading, mobile: { deviceId: 'phone', access: 'view' } }
      const last = (items: ChatItem[]) => items.at(-1)
      expect(last((await rpc['conversations.watchChat']({ id: chat.id }, reading)).items)).toMatchObject(card)
      expect(last((await rpc['conversations.chatItems']({ id: chat.id }, reading)).items)).toMatchObject(card)
      for (const client of [older, phone]) {
        for (const page of [await rpc['conversations.watchChat']({ id: chat.id }, client), await rpc['conversations.chatItems']({ id: chat.id }, client)]) {
          expect(last(page.items)).toEqual({ id, stageId: stage.id, revision: 1, at: expect.any(Number), kind: 'notice', level: 'info', text: 'CI passed' })
        }
      }
    })
  })

  it('pages through a stage a limit cut short, from where it was cut', async () => {
    await withLimits(async (limits) => {
      const chat = await service.create('claude', [], false, { deferStart: true })
      const state = ChatItem.parse({
        id: 'state', stageId: '', revision: 0, at: 0, kind: 'state',
        permissionMode: 'default', permissionModes: ['default'],
        model: null, models: [], effort: null, context: null, todos: [], activity: null, queued: null
      })
      const importStage = (ids: string[]) => {
        service.importStage(chat.id, 'claude', null, {
          entries: [
            { at: 0, item: state },
            ...ids.map((id, at) => ({ at: at + 1, item: { id, stageId: '', revision: 0, at: at + 1, kind: 'assistant' as const, text: id, streaming: false } }))
          ],
          messages: []
        })
        return service.stages(chat.id).at(-1)!.id
      }
      const old = importStage(['o1', 'o2', 'o3'])
      const latest = importStage(['l1', 'l2', 'l3', 'l4', 'l5'])
      const rpc = chatRpc(limits)
      const ids = (items: ChatItem[]) => items.filter((item) => item.kind !== 'state').map((item) => item.id)

      const first = await rpc['conversations.watchChat']({ id: chat.id, limit: 2 }, connection)
      expect(ids(first.items)).toEqual(['l4', 'l5'])
      expect(first).toMatchObject({ truncated: true, resume: { stage: latest, item: 'l4' } })

      // The rest of the stage cut short, then the stage before it.
      const second = await rpc['conversations.chatItems']({ id: chat.id, before: latest, beforeItem: 'l4', limit: 5 }, connection)
      expect(ids(second.items)).toEqual(['o3', 'l1', 'l2', 'l3'])
      expect(second).toMatchObject({ before: null, truncated: true, resume: { stage: old, item: 'o3' } })

      const last = await rpc['conversations.chatItems']({ id: chat.id, before: old, beforeItem: 'o3' }, connection)
      expect(ids(last.items)).toEqual(['o1', 'o2'])
      expect(last).toMatchObject({ before: null })
      expect(last.resume).toBeUndefined()
    })
  })

  it('checks new refs without rebuilding old instructions or replaying evicted stages again', async () => {
    const id = randomUUID()
    store.create('claude', root, [root], id)
    for (let i = 0; i < 30; i++) {
      const stage = store.startStage(id, 'claude', null, 0)
      ChatLog.of(path.join(root, 'sessions'), id, stage.id).append([
        { dir: 'receipt', at: Date.now(), ref: `old-${i}` },
        { dir: 'out', at: Date.now(), frame: {}, ref: `pending-${i}` }
      ])
      store.endStage(stage.id, 0)
    }
    const available = vi.fn(() => true)
    service.setDelegationAvailable(available)
    expect(service.sentRef(id, 'fresh', 0)).toBe(false)
    const reads = vi.spyOn(ChatLog.prototype, 'read')
    expect(service.sentRef(id, 'another', 0)).toBe(false)
    expect(service.delegationReceipt(id, 'agent-result:new')).toBeNull()
    expect(reads).not.toHaveBeenCalled()
    expect(available).not.toHaveBeenCalled()
    expect(service.sentRef(id, 'old-0', 0)).toBe(true)
    expect(service.delegationReceipt(id, 'old-0')).toBe('submitted')
    expect(() => service.sentRef(id, 'pending-1', 0, false, true)).toThrowError(expect.objectContaining({ reason: 'delivery-uncertain' }))
  })

  it.each(['agent-result', 'agent-question', 'source-comments'])('queues a user send once when %s wins the idle turn', async (kind) => {
    await withLimits(async (limits) => {
      const chat = await service.create('claude', [])
      const rpc = chatRpc(limits)
      daemon.reply = () => {}
      await service.send(chat.id, 'result', [], false, false, `${kind}:${randomUUID()}#1`)
      const params = { id: chat.id, text: 'follow up', ref: randomUUID(), deliveryAttempt: randomUUID() }
      await rpc['conversations.send'](params, connection)
      await rpc['conversations.send'](params, connection)
      expect(service.sendDeliveryStatus(chat.id, params.ref, params.deliveryAttempt)).toBe('queued')
      expect(service.chatPage(chat.id).items.findLast((item) => item.kind === 'state')).toMatchObject({
        queue: [{ ref: params.ref, text: params.text }]
      })
      daemon.emit(chat.sessionId!, { type: 'result', subtype: 'success', terminal_reason: 'completed' })
      await settle()
      expect(daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes(params.text))).toHaveLength(1)
    })
  })

  it('reconciles a particular send attempt by ref across stages and paginated history', async () => {
    await withLimits(async (limits) => {
      const chat = await service.create('claude', [], false, { title: 'Delivery evidence' })
      const rpc = chatRpc(limits)
      daemon.reply = () => {}
      const ref = randomUUID()
      const first = randomUUID()
      const second = randomUUID()
      const outgoing = { id: chat.id, ref, text: 'one real write' }
      const send = (attempt: string, queue = false, message = outgoing) =>
        rpc['conversations.send']({ ...message, queue, ...{ deliveryAttempt: attempt } }, connection)
      const watch = (attempt: string, limit?: number, message = outgoing) => {
        const delivery = { ref: message.ref, attempt }
        return rpc['conversations.watchChat']({ id: chat.id, limit, ...{ delivery } }, connection)
      }

      const request = daemon.request
      const requests = vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
      await expect(send(first)).rejects.toMatchObject({ reason: 'session-not-found' })
      expect(await watch(first)).toMatchObject({ deliveryStatus: 'undelivered' })
      expect(await watch(second)).toMatchObject({ deliveryStatus: 'uncertain' })
      await service.continue(chat.id)
      requests.mockImplementation(async (method, params) => {
        const result = await request(method, params)
        if (method === 'write' && JSON.stringify(params).includes(outgoing.text)) throw new Error('daemon lost its write reply')
        return result
      })
      await expect(send(second)).rejects.toMatchObject({ reason: 'delivery-uncertain' })
      const page = await watch(second)
      expect(page.items.filter((item) => item.id === `u:${ref}`)).toMatchObject([{ delivery: 'undelivered' }, { kind: 'user' }])
      expect(await watch(second, 1)).toMatchObject({ deliveryStatus: 'uncertain' })
      expect(page).toMatchObject({ deliveryStatus: 'uncertain' })
      expect(await watch(first)).toMatchObject({ deliveryStatus: 'uncertain' })
      await expect(send(second)).rejects.toMatchObject({ reason: 'delivery-uncertain' })
      expect(daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes(outgoing.text))).toHaveLength(1)

      const queued = { ...outgoing, ref: randomUUID(), text: 'queued once' }
      await send(first, true, queued)
      expect(await watch(first, 1, queued)).toMatchObject({ deliveryStatus: 'queued' })
      expect(await watch(second, 1, queued)).toMatchObject({ deliveryStatus: 'uncertain' })
      await service.sendQueued(chat.id, queued.ref, true)
      expect(await watch(first, 1, queued)).toMatchObject({ deliveryStatus: 'submitted' })
      expect(daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes(queued.text))).toHaveLength(1)

      const stage = service.stages(chat.id).at(-1)!
      ChatLog.of(path.join(root, 'sessions'), chat.id, stage.id).append([{ dir: 'receipt', at: Date.now(), ref }])
      service = serve()
      const reopened = chatRpc(limits)
      const delivery = { ref, attempt: second }
      expect(await reopened['conversations.watchChat']({ id: chat.id, limit: 1, ...{ delivery } }, connection)).toMatchObject({ deliveryStatus: 'submitted' })
      expect(daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes(outgoing.text))).toHaveLength(1)
    })
  })

  it('starts a run nobody watches in the widest mode of an agent that has none allowing everything', async () => {
    // Hermes has no such mode: a start asking for it is refused.
    await expect(service.create('hermes', [], true, { permissionMode: 'bypass', deferStart: true })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    const mode = await service.unattendedStartMode('hermes', 'bypass')
    expect(mode).toBe('auto')
    const chat = await service.create('hermes', [], true, { permissionMode: mode, deferStart: true })
    expect(chat.chatOptions?.permissionMode).toBe('auto')
    // Where the agent has such a mode, the run starts in it.
    expect(await service.unattendedStartMode('codex', 'bypass')).toBe('bypass')
  })

  it('answers the approvals of an agent the user allows everything where its agent has no mode for that, until the user turns it down there', async () => {
    if (!hermes.launch) throw new Error('missing Hermes launch')
    vi.spyOn(hermes.launch, 'prepare').mockResolvedValue({})
    const request = daemon.request
    let asks = 0
    let prompt: unknown
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      const result = await request(method, params)
      const write = method === 'write' ? daemon.writes.at(-1) : undefined
      if (!write?.frame || typeof write.frame !== 'object') return result
      const id = Reflect.get(write.frame, 'id')
      const call = Reflect.get(write.frame, 'method')
      if (call === 'initialize') daemon.emit(write.sessionId, { id, result: { protocolVersion: 1, authMethods: [] } })
      if (call === 'authenticate' || call === 'session/set_mode' || call === 'session/set_config_option') daemon.emit(write.sessionId, { id, result: {} })
      if (call === 'session/new') daemon.emit(write.sessionId, { id, result: { sessionId: 'thread', modes: { currentModeId: 'default', availableModes: ['default', 'accept_edits', 'dont_ask'].map((each) => ({ id: each, name: each })) } } })
      if (call === 'session/prompt') {
        prompt = id
        daemon.emit(write.sessionId, { id: `ask-${++asks}`, method: 'session/request_permission', params: { sessionId: 'thread',
          toolCall: { toolCallId: `call-${asks}`, title: 'rm -rf build', kind: 'execute' },
          options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } })
      }
      // Answered, the turn ends.
      if (typeof id === 'string' && id.startsWith('ask-')) daemon.emit(write.sessionId, { id: prompt, result: { stopReason: 'end_turn' } })
      return result
    })
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Allowed', agent: 'hermes', capability: 'develop', permissions: { mode: 'bypass' }, archivedAt: null, createdAt: 0, updatedAt: 0 })
    service.setProfiles(() => profile)
    const chat = await service.create('hermes', [], true, { permissionMode: 'auto', profile })
    const approvals = () => service.chatPage(chat.id).items.filter((item) => item.kind === 'approval')
    await service.send(chat.id, 'clean up')
    await vi.waitFor(() => expect(approvals()).toMatchObject([{ resolution: 'allowed' }]))
    expect(JSON.stringify(daemon.written(service.get(chat.id).sessionId!))).toContain('"optionId":"allow_once"')
    await vi.waitFor(() => expect(service.get(chat.id).chat?.turn).toBe('idle'))
    // Turned down in this conversation, it asks them again.
    await service.setOption(chat.id, 'permissionMode', 'ask')
    await service.send(chat.id, 'and the cache')
    await vi.waitFor(() => expect(approvals()).toHaveLength(2))
    await settle()
    expect(approvals().at(-1)).toMatchObject({ resolution: null })
  })

  describe('scheduled approval boundaries', () => {
    const approval = (requestId = 'command') => ({ type: 'control_request', request_id: requestId,
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'fixture-command' }, tool_use_id: `tool-${requestId}` } })
    const card = (id: string) => service.chatPage(id).items.findLast((item) => item.kind === 'approval')

    it('leaves a busy manual turn awaiting approval when the mode switch fails', async () => {
      const chat = await service.create('claude', [])
      daemon.reply = () => {}
      await service.send(chat.id, 'manual turn')
      vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Error('mode unavailable'))
      await expect(service.runScheduled(chat.id, 'later', [], 'bypass', async () => {}, 'scheduled'))
        .rejects.toMatchObject({ reason: 'chat-busy' })
      daemon.emit(chat.sessionId!, approval())
      await settle()
      expect(card(chat.id)).toMatchObject({ resolution: null })
      expect(service.isUnattended(chat.id)).toBe(false)
    })

    it.each(['ready', 'send'] as const)('does not leave a marker after %s fails', async (failure) => {
      const chat = await service.create('claude', [], true, { deferStart: failure === 'ready' })
      if (failure === 'send') service.setGitGuard(async () => { throw new Error('send failed') })
      await expect(service.runScheduled(chat.id, 'later', [], 'bypass', async () => { throw new Error('ready failed') }, 'scheduled')).rejects.toThrow(`${failure} failed`)
      expect(service.isUnattended(chat.id)).toBe(false)
    })

    it('preserves a legitimate unattended run when a different scheduled send fails', async () => {
      const chat = await service.create('claude', [], true)
      service.markUnattended(chat.id, 'acceptEdits', 'acceptEdits')
      service.setGitGuard(async () => { throw new Error('send failed') })
      await expect(service.runScheduled(chat.id, 'later', [], 'bypass', async () => {}, 'scheduled')).rejects.toThrow('send failed')
      daemon.emit(chat.sessionId!, approval())
      await settle()
      expect(card(chat.id)).toMatchObject({ resolution: 'denied' })
      expect(service.isUnattended(chat.id)).toBe(true)
    })

    it('installs the queued run only when its prompt starts, before an immediate approval', async () => {
      const chat = await service.create('claude', [], true, { permissionMode: 'bypass' })
      await service.setOption(chat.id, 'permissionMode', 'bypass')
      daemon.reply = () => {}
      await service.send(chat.id, 'manual turn')
      await service.runScheduled(chat.id, 'later', [], 'bypass', async () => {}, 'scheduled')
      daemon.emit(chat.sessionId!, approval('manual'))
      await settle()
      expect(card(chat.id)).toMatchObject({ requestId: 'manual', resolution: null })
      await service.respond(chat.id, 'manual', { decision: 'deny' })
      daemon.reply = (sessionId) => daemon.emit(sessionId, approval('scheduled'))
      daemon.emit(chat.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'done', terminal_reason: 'completed' })
      await settle()
      expect(card(chat.id)).toMatchObject({ requestId: 'scheduled', resolution: 'allowed' })
    })

    it('does not change a busy manual turn to bypass even when the stage supports it', async () => {
      const chat = await service.create('claude', [], true)
      daemon.reply = () => {}
      await service.send(chat.id, 'manual turn')
      const writes = daemon.writes.length
      await expect(service.runScheduled(chat.id, 'later', [], 'bypass', async () => {}, 'scheduled')).rejects.toMatchObject({ reason: 'chat-busy' })
      expect(daemon.writes).toHaveLength(writes)
      expect(service.isUnattended(chat.id)).toBe(false)
    })

    it.each([false, true])('rolls back only its own marker when the prompt write fails (existing=%s)', async (existing) => {
      const chat = await service.create('claude', [], true)
      if (existing) service.markUnattended(chat.id, 'acceptEdits', 'acceptEdits')
      const request = daemon.request
      vi.spyOn(daemon, 'request').mockImplementation((method, params) => {
        if (method === 'write' && JSON.stringify(params).includes('later')) return Promise.reject(new Error('write failed'))
        return request(method, params)
      })
      await expect(service.runScheduled(chat.id, 'later', [], 'bypass', async () => {}, 'scheduled')).rejects.toThrow()
      expect(service.isUnattended(chat.id)).toBe(existing)
      if (existing) {
        daemon.emit(chat.sessionId!, approval())
        await settle()
        expect(card(chat.id)).toMatchObject({ resolution: 'denied' })
      }
    })

    it('preserves a newer owner when an older prompt write fails', async () => {
      const chat = await service.create('claude', [], true)
      const request = daemon.request
      vi.spyOn(daemon, 'request').mockImplementation((method, params) => {
        if (method === 'write' && JSON.stringify(params).includes('later')) {
          service.markUnattended(chat.id, 'acceptEdits', 'acceptEdits')
          return Promise.reject(new Error('write failed'))
        }
        return request(method, params)
      })
      await expect(service.runScheduled(chat.id, 'later', [], 'bypass', async () => {}, 'scheduled')).rejects.toThrow()
      daemon.emit(chat.sessionId!, approval())
      await settle()
      expect(card(chat.id)).toMatchObject({ resolution: 'denied' })
    })

    it('rolls back a scheduled plan takeover if its permission change fails', async () => {
      const chat = await service.create('claude', [], true)
      daemon.reply = (sessionId) => daemon.emit(sessionId, { type: 'control_request', request_id: 'plan',
        request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Plan' }, tool_use_id: 'plan-tool' } })
      await service.send(chat.id, 'plan')
      const request = daemon.request
      vi.spyOn(daemon, 'request').mockImplementation((method, params) => {
        if (method === 'write' && JSON.stringify(params).includes('set_permission_mode')) return Promise.reject(new Error('mode unavailable'))
        return request(method, params)
      })
      await expect(service.runScheduled(chat.id, '', [], 'bypass', async () => {}, 'scheduled')).rejects.toThrow('mode unavailable')
      expect(service.isUnattended(chat.id)).toBe(false)
    })
  })

  describe('ACP stage request ownership', () => {
    async function acp(readOnly = false) {
      if (!antigravity.launch) throw new Error('missing Antigravity launch')
      vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
      vi.spyOn(antigravity, 'resolveBackend').mockResolvedValue('agy-cli')
      const request = daemon.request
      vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
        const result = await request(method, params)
        if (method !== 'write') return result
        const write = daemon.writes.at(-1)
        const frame = write?.frame
        if (!write || !frame || typeof frame !== 'object') return result
        const id = Reflect.get(frame, 'id')
        if (id === 'antigravity-init') daemon.emit(write.sessionId, { id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [{ id: 'oauth-personal' }] } })
        if (id === 'antigravity-auth') daemon.emit(write.sessionId, { id, result: {} })
        if (id === 'antigravity-session') daemon.emit(write.sessionId, { id, result: { sessionId: 'provider-thread', modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'auto_edit', name: 'Edit' }] } } })
        if (Reflect.get(frame, 'method') === 'session/set_mode') daemon.emit(write.sessionId, { id, result: {} })
        return result
      })
      const chat = await service.create('antigravity', [], false, { readOnly, permissionMode: 'ask' })
      expect(service.get(chat.id).sessionId).not.toBeNull()
      return service.get(chat.id)
    }
    function ask(sessionId: string, id = 11) {
      daemon.emit(sessionId, { id, method: 'session/request_permission', params: {
        sessionId: 'provider-thread', toolCall: { toolCallId: `command-${id}`, title: 'fixture-command', kind: 'execute', rawInput: { command_line: 'fixture-command' } },
        options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
      } })
    }
    const answers = (sessionId: string) => daemon.written(sessionId).filter((frame) => JSON.stringify(frame).includes('"outcome":"selected"'))

    it('keeps commands in a forced read-only conversation awaiting confirmation under global bypass', async () => {
      const chat = await acp(true)
      await service.send(chat.id, 'inspect')
      const error = await service.runScheduled(chat.id, 'later', [], 'bypass', async () => {}, 'scheduled').then(() => null, (error: unknown) => error)
      ask(chat.sessionId!)
      expect(answers(chat.sessionId!)).toHaveLength(0)
      expect(service.get(chat.id).chat?.request).toMatchObject({ kind: 'approval' })
      expect(error).toMatchObject({ reason: 'chat-option-invalid' })
    })

    it.each([false, true])('answers the same ACP number once per stage (channel=%s)', async (channel) => {
      const chat = await acp()
      service.markUnattended(chat.id, 'bypass', 'bypass')
      await service.send(chat.id, 'first stage')
      ask(chat.sessionId!)
      ask(chat.sessionId!)
      await settle()
      expect(answers(chat.sessionId!)).toHaveLength(1)
      await service.stop(chat.id)
      await service.continue(chat.id)
      const next = service.get(chat.id).sessionId!
      if (channel) {
        // The channel refusal shares deduplication with unattended answers.
        service.attend(chat.id)
        store.setChannel(chat.id, { channelId: randomUUID(), platform: 'slack', asker: 'U1', place: 'C1' })
      }
      await service.send(chat.id, 'second stage')
      ask(next)
      ask(next)
      await settle()
      expect(answers(next)).toHaveLength(1)
      expect(answers(next)[0]).toMatchObject({ id: 11, result: { outcome: { optionId: channel ? 'no' : 'yes' } } })
    })

    it('does not apply an old question timer to a new stage reusing the request id', async () => {
      const chat = await codexOpens(service.create('codex', []))
      service.questionWaitMs = 10_000
      const timers = vi.spyOn(globalThis, 'setTimeout')
      service.markUnattended(chat.id, 'acceptEdits', 'acceptEdits')
      const askQuestion = (sessionId: string) => daemon.emit(sessionId, { id: 4, method: 'item/tool/requestUserInput', params: {
        threadId: 'thread-1', turnId: 'turn-1', questions: [{ id: 'q1', header: 'Question', question: 'Continue?', options: [{ label: 'yes' }] }]
      } })
      await service.send(chat.id, 'first stage')
      askQuestion(chat.sessionId!)
      const timerIndex = timers.mock.calls.findIndex((call) => call[1] === 10_000)
      const callback = timers.mock.calls[timerIndex]?.[0]
      if (typeof callback !== 'function') throw new Error('missing question timer')
      const timer = timers.mock.results[timerIndex]
      if (timer?.type === 'return') clearTimeout(timer.value)
      await service.stop(chat.id)
      await codexOpens(service.continue(chat.id))
      const next = service.get(chat.id).sessionId!
      await service.send(chat.id, 'second stage')
      askQuestion(next)
      expect(service.get(chat.id).chat?.request).toMatchObject({ kind: 'question' })
      // The previous stage's timer must not settle the new stage's same-numbered question.
      callback()
      await settle()
      expect(service.get(chat.id).chat?.request).toMatchObject({ kind: 'question' })
      service.attend(chat.id)
    })

    it('holds independent timers for the same question number in different stages', async () => {
      const chat = await codexOpens(service.create('codex', []))
      service.questionWaitMs = 10_000
      service.markUnattended(chat.id, 'acceptEdits', 'acceptEdits')
      const askQuestion = () => daemon.emit(service.get(chat.id).sessionId!, { id: 4, method: 'item/tool/requestUserInput', params: {
        threadId: 'thread-1', turnId: 'turn-1', questions: [{ id: 'q1', header: 'Question', question: 'Continue?', options: [{ label: 'yes' }] }]
      } })
      await service.send(chat.id, 'first stage')
      askQuestion()
      await service.stop(chat.id)
      await codexOpens(service.continue(chat.id))
      service.questionWaitMs = 20
      await service.send(chat.id, 'second stage')
      askQuestion()
      expect(service.get(chat.id).chat?.request).toMatchObject({ kind: 'question' })
      await vi.waitFor(() => expect(service.get(chat.id).chat?.request).toBeUndefined())
      service.attend(chat.id)
    })

    it('does not treat an old held question as a user answer to the current stage', async () => {
      const chat = await codexOpens(service.create('codex', []))
      service.questionWaitMs = 10_000
      service.markUnattended(chat.id, 'acceptEdits', 'acceptEdits')
      await service.send(chat.id, 'first stage')
      daemon.emit(chat.sessionId!, { id: 4, method: 'item/tool/requestUserInput', params: {
        threadId: 'thread-1', turnId: 'turn-1', questions: [{ id: 'q1', header: 'Question', question: 'Continue?', options: [{ label: 'yes' }] }]
      } })
      await service.stop(chat.id)
      await codexOpens(service.continue(chat.id))
      // No question was held in this stage, even though the old stage used the same number.
      service.userAnswers(chat.id, '4')
      expect(service.isUnattended(chat.id)).toBe(false)
    })
  })

  it('synchronizes a turn retry without changing an unattended question or quota resume', async () => {
    const chat = await codexOpens(service.create('codex', [], false, { title: 'Unattended retry' }))
    await withLimits(async (limits, schedules) => {
      const rpc = chatRpc(limits)
      const sessionId = chat.sessionId!
      const stage = service.stages(chat.id).at(-1)!
      const ref = randomUUID()
      await service.send(chat.id, 'original prompt', [], false, false, ref)
      daemon.emit(sessionId, { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
      const itemId = 'retry-confirmed'
      ChatLog.of(path.join(root, 'sessions'), chat.id, stage.id).append([
        { dir: 'retry', at: Date.now(), noticeId: itemId, ref }
      ])
      const limit = { stageId: stage.id, itemId: 'limit:before-sync' }
      schedules.createResume(chat.id, limit, Date.now() + 60_000)
      const plan = schedules.runForLimit(limit)
      const writes = daemon.writes.length
      service.questionWaitMs = 100
      service.markUnattended(chat.id, 'acceptEdits', 'acceptEdits')
      daemon.emit(sessionId, { id: 4, method: 'item/tool/requestUserInput', params: {
        threadId: 'thread-1', turnId: 'turn-1', questions: [{ id: 'q1', header: 'Question', question: 'Continue?', options: [{ label: 'yes' }] }]
      } })
      expect(service.get(chat.id).chat?.request).toMatchObject({ kind: 'question' })
      const params = { id: chat.id, stageId: stage.id, itemId }
      await expect(rpc['conversations.retryTurn']({ ...params, syncOnly: true }, connection)).resolves.toEqual({ ok: true })
      expect({ unattended: service.isUnattended(chat.id), resume: schedules.runForLimit(limit)?.status }).toEqual({ unattended: true, resume: 'waiting' })
      expect(schedules.runForLimit(limit)).toEqual(plan)
      expect(daemon.writes).toHaveLength(writes)
      await vi.waitFor(() => expect(service.get(chat.id).chat?.request).toBeUndefined())
      expect(daemon.writes.length).toBeGreaterThan(writes)
      await expect(rpc['conversations.retryTurn'](params, connection)).resolves.toEqual({ ok: true })
      expect(service.isUnattended(chat.id)).toBe(false)
      expect(schedules.runForLimit(limit)?.status).toBe('cancelled')
      await expect(rpc['conversations.retryTurn']({ ...params, itemId: 'missing', syncOnly: true }, connection)).rejects.toMatchObject({ reason: 'chat-item-not-found' })
    })
  })

  it('does not treat a bare retry write as a receipt after the daemon loses its response', async () => {
    const chat = await service.create('claude', [])
    daemon.reply = () => {}
    const request = daemon.request
    vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
    await expect(service.send(chat.id, 'retry lost receipt', [], false, false, 'original')).rejects.toMatchObject({ reason: 'session-not-found' })
    const stage = service.stages(chat.id).at(-1)!
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      const result = await request(method, params)
      if (method === 'write' && JSON.stringify(params).includes('retry lost receipt')) throw new Error('daemon disconnected after writing')
      return result
    })
    const retry = () => service.retryTurn(chat.id, stage.id, 'send-failed:original')
    await expect(retry()).rejects.toMatchObject({ reason: 'delivery-uncertain' })
    const originalSession = service.get(chat.id).sessionId
    await expect(retry()).rejects.toMatchObject({ reason: 'delivery-uncertain' })
    service = serve()
    await service.reconcile((await daemon.request('list', {})).sessions)
    await expect(retry()).rejects.toMatchObject({ reason: 'delivery-uncertain' })
    expect(service.get(chat.id).sessionId).toBe(originalSession)
    expect(daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes('retry lost receipt'))).toHaveLength(1)
  })

  it('dispatches one retry of a submitted turn across a lost daemon response and restart', async () => {
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
    const backend = vi.spyOn(antigravity, 'resolveBackend').mockResolvedValue('agy-cli')
    const request = daemon.request
    let repliesLost = false
    const promptWrites = () => daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes('"method":"session/prompt"'))
    const spy = vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      const result = await request(method, params)
      if (method !== 'write') return result
      const write = daemon.writes.at(-1)
      if (!write?.frame || typeof write.frame !== 'object') return result
      const frame = write.frame
      const id = Reflect.get(frame, 'id')
      if (id === 'antigravity-init') daemon.emit(write.sessionId, {
        id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [{ id: 'oauth-personal' }] }
      })
      if (id === 'antigravity-auth') daemon.emit(write.sessionId, { id, result: {} })
      if (id === 'antigravity-session') daemon.emit(write.sessionId, {
        id, result: { sessionId: 'provider-thread', configOptions: [
          { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] }
        ] }
      })
      if (Reflect.get(frame, 'method') === 'session/prompt') {
        if (repliesLost) throw new Error('daemon lost its reply after forwarding this prompt')
        daemon.emit(write.sessionId, { id, result: { stopReason: 'end_turn' } })
      }
      return result
    })
    try {
      const chat = await service.create('antigravity', [], false, { permissionMode: 'ask' })
      await service.send(chat.id, 'retry this submitted turn', [], false, false, 'submitted')
      expect(service.delegationReceipt(chat.id, 'submitted')).toBe('submitted')
      const origin = service.stages(chat.id).at(-1)!
      await service.stop(chat.id)
      const notice = (stageId: string, userItemId: string, id: string) =>
        ChatLog.of(path.join(root, 'sessions'), chat.id, stageId).append([{
          dir: 'note', at: Date.now(), id, level: 'error', text: 'execution failed', action: { kind: 'retryTurn', userItemId }
        }])
      notice(origin.id, 'u:submitted', 'retry-first')
      service = serve()
      repliesLost = true
      const retry = (syncOnly = false) => service.retryTurn(chat.id, origin.id, 'retry-first', undefined, syncOnly)
      await expect(retry()).rejects.toMatchObject({ reason: 'delivery-uncertain' })
      const retryStage = service.stages(chat.id).at(-1)!
      const user = service.stageChatItems(chat.id, retryStage.id).find((item) => item.kind === 'user')
      if (!user) throw new Error('missing retry prompt')
      await service.stop(chat.id)
      const [repeated, synced] = await Promise.allSettled([retry(), retry(true)])
      expect(promptWrites()).toHaveLength(2)
      expect(repeated).toMatchObject({ status: 'rejected', reason: { reason: 'delivery-uncertain' } })
      expect(synced).toMatchObject({ status: 'rejected', reason: { reason: 'delivery-uncertain' } })
      service = serve()
      await service.reconcile((await daemon.request('list', {})).sessions)
      await expect(retry()).rejects.toMatchObject({ reason: 'delivery-uncertain' })
      expect(promptWrites()).toHaveLength(2)

      ChatLog.of(path.join(root, 'sessions'), chat.id, retryStage.id).append([
        { dir: 'receipt', at: Date.now(), ref: user.id.slice(2) }
      ])
      notice(retryStage.id, user.id, 'retry-later-failure')
      service = serve()
      await retry(true)
      expect(promptWrites()).toHaveLength(2)
      repliesLost = false
      await service.retryTurn(chat.id, retryStage.id, 'retry-later-failure')
      expect(promptWrites()).toHaveLength(3)
    } finally {
      spy.mockRestore()
      prepare.mockRestore()
      backend.mockRestore()
    }
  })

  it('keeps the queue of an agent that crashed mid-turn, held, for the next stage', async () => {
    const first = await service.create('claude', [])
    daemon.reply = () => {}
    await service.send(first.id, 'first')
    await service.send(first.id, 'queued before the crash', [], true, false, 'crash-queue')
    daemon.exit(first.sessionId!, 137)
    await settle()
    expect(service.get(first.id).sessionId).toBeNull()
    await service.continue(first.id)
    expect(service.chatPage(first.id).items.findLast((item) => item.kind === 'state')).toMatchObject({ queue: [{ ref: 'crash-queue', held: true }] })
  })

  it('leaves nothing to restore after a clean exit', async () => {
    const first = await service.create('claude', [])
    daemon.exit(first.sessionId!, 0)
    await settle()
    await service.continue(first.id)
    expect(service.chatPage(first.id).items.findLast((item) => item.kind === 'state')).toMatchObject({ queue: [] })
  })

  it('persists a rejected send as undelivered and lets the same ref be sent after reconnecting', async () => {
    const first = await service.create('claude', [])
    const image = await attachmentsAt(root).put(pngBytes(2, 2))
    vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
    await expect(service.send(first.id, 'retry', [image.id], false, false, 'retry')).rejects.toMatchObject({ reason: 'session-not-found' })
    expect(service.get(first.id).sessionId).toBeNull()
    expect(service.sentRef(first.id, 'retry', 0)).toBe(false)
    expect(service.sourceDeliveryReceipt(first.id, 'retry', 'uncertain')).toEqual({ state: 'failed' })
    service = serve()
    expect(service.sentRef(first.id, 'retry', 0)).toBe(false)
    const next = await service.continue(first.id)
    await service.send(first.id, 'retry', [image.id], false, false, 'retry')
    expect(daemon.written(next.sessionId!).at(-1)).toMatchObject({ type: 'user', message: { content: [{ type: 'image' }, { type: 'text', text: 'retry' }] } })
    expect(service.sentRef(first.id, 'retry', 0)).toBe(true)
    expect(service.sourceDeliveryReceipt(first.id, 'retry', 'uncertain')).toEqual({ state: 'submitted' })
  })

  it('keeps later queued messages held when a queued send is rejected and retried', async () => {
    const first = await service.create('claude', [])
    daemon.reply = () => {}
    await service.send(first.id, 'first')
    await service.send(first.id, 'second', [], true, false, 'second')
    await service.send(first.id, 'third', [], true, false, 'third')
    vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
    daemon.emit(first.sessionId!, { type: 'result', subtype: 'success', terminal_reason: 'completed' })
    await settle()
    expect(service.get(first.id).sessionId).toBeNull()
    const stage = service.stages(first.id).at(-1)!
    expect(service.stageChatItems(first.id, stage.id).find((item) => item.id === 'send-failed:second')).toMatchObject({ kind: 'notice', action: { kind: 'retryTurn', userItemId: 'u:second' } })
    await service.retryTurn(first.id, stage.id, 'send-failed:second')
    const next = service.get(first.id).sessionId!
    expect(daemon.written(next).filter((frame) => JSON.stringify(frame).includes('"type":"user"'))).toMatchObject([{ message: { content: 'second' } }])
    expect(service.chatPage(first.id).items.findLast((item) => item.kind === 'state')).toMatchObject({ queue: [{ ref: 'third', text: 'third', held: true }] })
  })

  it('stops only the unacknowledged Codex process when no turn id is available', async () => {
    const other = await service.create('claude', [])
    const created = await codexOpens(service.create('codex', []))
    await service.send(created.id, 'no response')
    await service.interrupt(created.id)
    expect(service.get(created.id).sessionId).toBeNull()
    expect(daemon.killed).toEqual([{ sessionId: created.sessionId, force: false }])
    expect(service.get(other.id).sessionId).toBe(other.sessionId)
    expect(service.stages(created.id).at(-1)?.endedAt).not.toBeNull()
  })

  it('starts a fresh Codex thread when a rejected first prompt left no saved rollout', async () => {
    const first = await codexOpens(service.create('codex', []), 'unsaved')
    vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
    await expect(service.send(first.id, 'retry', [], false, false, 'retry')).rejects.toMatchObject({ reason: 'session-not-found' })
    const starting = service.continue(first.id)
    const resuming = `pipe-${daemon.spawns.length + 1}`
    const asked = (method: string) => daemon.written(resuming).some((frame) => JSON.stringify(frame).includes(`"method":"${method}"`))
    while (!asked('initialize')) await settle()
    daemon.emit(resuming, { id: 'antumi-init', result: {} })
    while (!asked('thread/resume')) await settle()
    daemon.emit(resuming, { id: 'antumi-thread', error: { code: -32600, message: 'no rollout found for thread id unsaved' } })
    const next = await codexOpens(starting, 'saved')
    expect(daemon.written(next.sessionId!).some((frame) => JSON.stringify(frame).includes('"method":"thread/start"'))).toBe(true)
    await service.send(first.id, 'retry', [], false, false, 'retry')
    expect(daemon.written(next.sessionId!).filter((frame) => JSON.stringify(frame).includes('"method":"turn/start"'))).toHaveLength(1)
  })

  it('keeps the old queue when a handoff fails before the new stage commits', async () => {
    const first = await service.create('claude', [])
    const request = daemon.request
    daemon.reply = () => {}
    await service.send(first.id, 'first')
    await service.send(first.id, 'second', [], true, false, 'second')
    await service.send(first.id, 'third', [], true, false, 'third')
    vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
    daemon.emit(first.sessionId!, { type: 'result', subtype: 'success', terminal_reason: 'completed' })
    await settle()
    const previous = service.stages(first.id).at(-1)!
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if (method === 'write' && 'data' in params && params.data.includes('移交')) throw new Rejection('daemon-unavailable')
      return request(method, params)
    })
    const handoff = codexOpens(service.handoff(first.id, 'codex', 'continue', false))
    await expect(handoff).rejects.toMatchObject({ reason: 'delivery-uncertain' })
    expect(service.stages(first.id)).toHaveLength(1)
    expect(service.stageChatItems(first.id, previous.id).find((item) => item.kind === 'state')).toMatchObject({ queue: [{ ref: 'second' }, { ref: 'third' }] })
  })

  it('blocks replay of a written steer until Codex confirms it', async () => {
    const first = await codexOpens(service.create('codex', []))
    await service.send(first.id, 'first')
    daemon.emit(first.sessionId!, { id: 'antumi-turn-1', result: { turn: { id: 'turn-1' } } })
    await service.send(first.id, 'steer', [], false, true, 'steer')
    expect(service.chatPage(first.id).items.find((item) => item.id === 'u:steer')).toBeUndefined()
    expect(service.sentRef(first.id, 'steer', 0)).toBe(false)
    const writes = daemon.written(first.sessionId!).length
    await expect(service.send(first.id, 'steer', [], false, true, 'steer')).rejects.toMatchObject({ reason: 'delivery-uncertain' })
    expect(daemon.written(first.sessionId!)).toHaveLength(writes)
    daemon.emit(first.sessionId!, { id: 'antumi-steer-1', result: { turnId: 'turn-1' } })
    expect(service.sentRef(first.id, 'steer', 0)).toBe(true)
    await service.stop(first.id)
    service = serve()
    expect(service.sentRef(first.id, 'steer', 0)).toBe(true)
  })

  it('lets a desktop client take back a refused Codex steer with its original fields', async () => {
    const chat = await codexOpens(service.create('codex', []))
    const sessionId = chat.sessionId!
    const image = await attachmentsAt(root).put(pngBytes(2, 2))
    const text = '/work/repo/readme.md  keep  both spaces'
    const references = [{ start: 0, end: '/work/repo/readme.md'.length, target: { kind: 'file' as const, path: '/work/repo/readme.md', relative: null } }]
    const ref = randomUUID()
    const deliveryAttempt = randomUUID()
    await service.send(chat.id, 'first')
    service.recordGitChange(chat.id, path.join(root, 'repo'), 'topic')
    const prefix = branchSwitchMessage(['repo 现在在分支 topic'], '')
    daemon.emit(sessionId, { id: 'antumi-turn-1', result: { turn: { id: 'running' } } })
    await withLimits(async (limits) => {
      const handlers = chatRpc(limits)
      await handlers['conversations.send']({ id: chat.id, text, images: [image.id], references, steer: true, ref, deliveryAttempt }, connection)
      daemon.emit(sessionId, { id: 'antumi-steer-1', error: { code: -32600, message: 'no active turn' } })
      const state = service.chatPage(chat.id).items.findLast((item) => item.kind === 'state')
      expect(state).toMatchObject({ queue: [{ ref, text: prefix + text, images: [{ id: image.id }], references: references.map((reference) => ({ ...reference, start: reference.start + prefix.length, end: reference.end + prefix.length })), deliveryAttempt, literalSlashPrompt: true }] })
      expect(service.sendDeliveryStatus(chat.id, ref, deliveryAttempt)).toBe('queued')
      await handlers['conversations.cancelQueued']({ id: chat.id, ref, requireQueued: true }, connection)
      expect(service.chatPage(chat.id).items.findLast((item) => item.kind === 'state')).toMatchObject({ queue: [] })
    }).finally(() => service.stop(chat.id))
  })

  it('settles an interrupted turn only once the agent says it ended, and at once when idle', async () => {
    const first = await service.create('claude', [])
    await service.settled(first.id)
    daemon.reply = () => {}
    await service.send(first.id, 'long work')
    await service.interrupt(first.id)
    let settled = false
    const waiting = service.settled(first.id).then(() => { settled = true })
    await settle()
    expect(settled).toBe(false)
    daemon.emit(first.sessionId!, { type: 'result', subtype: 'success', terminal_reason: 'completed' })
    await waiting
    expect(service.get(first.id).chat?.turn).toBe('idle')
  })

  it('addresses interrupt recovery to the same turn, never the next turn or session', async () => {
    const first = await codexOpens(service.create('codex', []))
    const sessionId = first.sessionId!
    const id = first.id
    await service.send(id, 'first')
    daemon.emit(sessionId, { id: 'antumi-turn-1', result: { turn: { id: 'turn-1' } } })
    const interrupted = { id, sessionId, interruptTurnKey: '1' }
    expect(service.get(id).chat).toMatchObject({ turn: 'running', interruptTurnKey: '1' })
    await withLimits(async (limits) => {
      const handlers = chatRpc(limits)
      await handlers['conversations.interrupt'](interrupted, connection)
      expect(daemon.written(sessionId)).toContainEqual(expect.objectContaining({ method: 'turn/interrupt' }))
      expect(daemon.killed).toHaveLength(0)
      daemon.emit(sessionId, { method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'interrupted' } } })
      await handlers['conversations.stopInterruptedTurn'](interrupted, connection)
      expect(service.get(id).chat?.interruptTurnKey).toBeUndefined()
      expect(daemon.killed).toHaveLength(0)
      await service.send(id, 'second')
      daemon.emit(sessionId, { method: 'turn/started', params: { turn: { id: 'turn-2', status: 'inProgress' } } })
      const next = { id, sessionId, interruptTurnKey: '2' }
      const writes = daemon.written(sessionId).length
      await handlers['conversations.interrupt'](interrupted, connection)
      expect(daemon.written(sessionId)).toHaveLength(writes)
      await handlers['conversations.stopInterruptedTurn'](interrupted, connection)
      await handlers['conversations.stopInterruptedTurn']({ ...next, sessionId: 'another-session' }, connection)
      expect(daemon.killed).toHaveLength(0)
      await service.send(id, 'queued', [], true, false, 'queued')
      await expect(handlers['conversations.stopInterruptedTurn'](next, connection)).resolves.toMatchObject({ sessionId: null })
      expect(daemon.killed).toEqual([{ sessionId, force: false }])
      expect(service.chatPage(id).items.findLast((item) => item.kind === 'state')).toMatchObject({ queue: [{ text: 'queued' }] })
    })
  })

  it('cancels the calls a turn handed out before force stopping it', async () => {
    const first = await codexOpens(service.create('codex', []))
    const sessionId = first.sessionId!
    await service.send(first.id, 'work')
    daemon.emit(sessionId, { id: 'antumi-turn-1', result: { turn: { id: 'turn-1' } } })
    const profiles = new AgentProfileService(new AgentProfileStore(path.join(root, 'antumi.db')), service, { profile() {}, call() {} })
    const cancel = vi.spyOn(profiles, 'cancelForParent')
    await withLimits(async (limits) => {
      const handlers = chatRpc(limits, profiles)
      await handlers['conversations.stopInterruptedTurn']({ id: first.id, sessionId, interruptTurnKey: '2' }, connection)
      expect(cancel).not.toHaveBeenCalled()
      await handlers['conversations.stopInterruptedTurn']({ id: first.id, sessionId, interruptTurnKey: '1' }, connection)
      expect(cancel).toHaveBeenCalledWith(first.id, expect.any(Function))
      expect(daemon.killed).toEqual([{ sessionId, force: false }])
    }).finally(() => profiles.close())
  })

  it('publishes a guard while Codex is starting its turn and retires it on completion', async () => {
    const events: ConversationEvent[] = []
    service = serve((e) => events.push(e))
    const chat = await codexOpens(service.create('codex', []))
    const id = chat.id, sessionId = chat.sessionId!
    const lastPush = () => events.findLast((e) => e.type === 'changed' && e.conversation.id === id)
    await service.send(id, 'not acknowledged')
    const target = { id, sessionId, interruptTurnKey: '1' }
    expect(lastPush()).toMatchObject({ conversation: { chat: { turn: 'running', interruptTurnKey: target.interruptTurnKey } } })
    await expect(service.interrupt(id, target)).rejects.toMatchObject({ reason: 'chat-turn-not-started' })
    expect(daemon.killed).toHaveLength(0)
    daemon.emit(sessionId, { method: 'turn/started', params: { turn: { id: 'native-id', status: 'inProgress' } } })
    expect(service.get(id).chat?.interruptTurnKey).toBe(target.interruptTurnKey)
    daemon.emit(sessionId, { method: 'turn/completed', params: { turn: { id: 'native-id', status: 'completed' } } })
    expect(lastPush()).toMatchObject({ conversation: { chat: { turn: 'idle' } } })
    expect(service.get(id).chat?.interruptTurnKey).toBeUndefined()
  })

  it('reports guarded interrupt and stop errors without pretending the live Codex exited', async () => {
    const first = await codexOpens(service.create('codex', []))
    const sessionId = first.sessionId!
    await service.send(first.id, 'work')
    daemon.emit(sessionId, { id: 'antumi-turn-1', result: { turn: { id: 'turn-1' } } })
    const target = { id: first.id, sessionId, interruptTurnKey: '1' }
    const request = daemon.request
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if ((method === 'write' && 'data' in params && params.data.includes('turn/interrupt')) || method === 'kill') throw new Rejection('daemon-unavailable')
      return request(method, params)
    })
    await withLimits(async (limits) => {
      const handlers = chatRpc(limits)
      await expect(handlers['conversations.interrupt'](target, connection)).rejects.toThrow()
      expect(vi.mocked(daemon.request).mock.calls.some(([method]) => method === 'kill')).toBe(false)
      expect(daemon.killed).toHaveLength(0)
      await expect(handlers['conversations.stopInterruptedTurn'](target, connection)).rejects.toThrow()
      expect(service.get(first.id)).toMatchObject({ sessionId, chat: { turn: 'running', interruptTurnKey: '1' } })
    })
  })

  it('does not stop a replacement session when an earlier cancel fails late', async () => {
    const first = await codexOpens(service.create('codex', []))
    await service.send(first.id, 'first')
    daemon.emit(first.sessionId!, { id: 'antumi-turn-1', result: { turn: { id: 'turn-1' } } })
    const request = daemon.request
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if (method === 'write' && 'data' in params && params.data.includes('turn/interrupt')) {
        daemon.exit(first.sessionId!, 143)
        await codexOpens(service.continue(first.id), 'replacement')
        throw new Rejection('daemon-unavailable')
      }
      return request(method, params)
    })
    await service.interrupt(first.id)
    expect(service.get(first.id).sessionId).not.toBe(first.sessionId)
    expect(service.get(first.id).sessionId).not.toBeNull()
    expect(daemon.killed).toHaveLength(0)
  })

  it('commits and pushes only a conversation project, while its agent is idle', async () => {
    const repo = path.join(root, 'app')
    const remote = path.join(root, 'origin.git')
    execFileSync('git', ['init', '--bare', '-q', remote])
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Antumi Test'])
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'antumi@example.com'])
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', remote])
    writeFileSync(path.join(repo, 'note.txt'), 'hello\n')
    const echo = daemon.reply
    daemon.reply = () => {}
    const created = await service.create('claude', [repo])
    const project = created.projectPaths[0]!
    await service.send(created.id, 'still going')
    await settle()

    await expect(service.commitPush(created.id, project, 'feat: add note')).rejects.toMatchObject({ reason: 'chat-busy' })
    // The turn ends.
    echo(created.sessionId!, 'still going')
    await settle()
    await expect(service.commitPush(created.id, root, 'feat: add note')).rejects.toMatchObject({ reason: 'repo-not-found' })
    const result = await service.commitPush(created.id, project, 'feat: add note')

    expect(result).toMatchObject({ branch: 'main', upstream: 'origin/main' })
    expect(execFileSync('git', ['-C', remote, 'log', '-1', '--format=%s', 'refs/heads/main'], { encoding: 'utf8' }).trim()).toBe('feat: add note')
  })

  it('creates a conversation before its agent handshake and keeps the chosen mode for launch', async () => {
    const created = await service.create('codex', [], false, { permissionMode: 'plan', deferStart: true })
    expect(created.sessionId).toBeNull()
    expect(created.chatOptions?.permissionMode).toBe('plan')
    expect(store.get(created.id)).not.toBeNull()
    expect(daemon.spawns).toHaveLength(0)
    expect(service.stages(created.id)).toHaveLength(0)

    let ready = false
    const starting = service.continue(created.id).then((conversation) => { ready = true; return conversation })
    await vi.waitFor(() => expect(daemon.spawns).toHaveLength(1), { timeout: 2500 })
    await settle()
    expect(ready).toBe(false)
    expect(service.get(created.id).sessionId).toBe('pipe-1')
    expect(service.get(created.id).starting).toBe(true)
    daemon.emit('pipe-1', { id: 'antumi-init', result: {} })
    await settle()
    daemon.emit('pipe-1', { id: 'antumi-thread', result: { thread: { id: 'new-thread' } } })
    await expect(starting).resolves.toMatchObject({ id: created.id, sessionId: 'pipe-1', starting: false })
    expect(service.get(created.id).starting).toBe(false)
  })

  it('reports a failed start over RPC until the agent starts', async () => {
    service.setAgentCli((agent) => agent === 'claude' ? { path: '/opt/bin/claude', version: '2.1.0' } : null)
    const created = await service.create('claude', [], false, { permissionMode: 'plan', deferStart: true })
    await withLimits(async (limits) => {
      const report = chatRpc(limits)['conversations.startReport']
      expect(await report({ id: created.id }, connection)).toBeNull()
      daemon.answerInit = false
      const starting = service.continue(created.id)
      const failed = expect(starting).rejects.toMatchObject({ reason: 'chat-start-failed' })
      await settle()
      service.handleStderr('pipe-1', 'Error: Invalid API key sk-ant-api03-abcdefghijklmnop')
      daemon.exit('pipe-1', 1)
      await failed
      const text = (await report({ id: created.id }, connection))?.text ?? ''
      expect(text).toContain('Reason: chat-start-failed')
      expect(text).toContain('Agent CLI: /opt/bin/claude (version 2.1.0)')
      expect(text).toContain('Permission mode: plan')
      expect(text).toContain('Error: Invalid API key [redacted]')
      expect(text).toMatch(/Elapsed since spawn: \d+ ms/)
      expect(text).toContain('initialize')
      expect(text).not.toContain('sk-ant')

      daemon.answerInit = true
      await service.continue(created.id)
      expect(await report({ id: created.id }, connection)).toBeNull()
    })
  })

  it('keeps a deferred conversation after launch fails and sends a retried message once', async () => {
    const created = await service.create('claude', [], false, { permissionMode: 'plan', deferStart: true })
    daemon.answerInit = false
    const starting = service.continue(created.id)
    const failed = expect(starting).rejects.toThrow()
    await settle()
    daemon.exit('pipe-1', 1)
    await failed
    expect(service.get(created.id)).toMatchObject({ sessionId: null, starting: false, chatOptions: { permissionMode: 'plan' } })

    daemon.answerInit = true
    const continued = await service.continue(created.id)
    daemon.reply = () => {}
    const ref = randomUUID()
    await service.send(created.id, 'first message', [], false, false, ref)
    await service.send(created.id, 'first message', [], false, false, ref)
    expect(daemon.written(continued.sessionId!).filter((frame) => JSON.stringify(frame).includes('first message'))).toHaveLength(1)
    expect(service.chatPage(created.id).items.filter((item) => item.kind === 'user')).toHaveLength(1)
    await service.stop(created.id)
    service = serve()
    const resumed = await service.continue(created.id)
    await service.send(created.id, 'first message', [], false, false, ref)
    expect(daemon.written(resumed.sessionId!).filter((frame) => JSON.stringify(frame).includes('first message'))).toHaveLength(0)
  })

  it.each([
    ['failure', 'exit event'], ['timeout', 'missing after reconnect']
  ])('keeps a Codex launch %s claimed until %s', async (failure, confirmation) => {
    const first = await codexOpens(service.create('codex', []), 'original-thread')
    await service.stop(first.id)
    const originalStage = service.stages(first.id)[0]!
    const old = 'pipe-2'
    const dispatches = () => daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes('"method":"turn/start"')).map(({ sessionId }) => sessionId)
    const live = () => [...daemon.sessions].filter(([, session]) => session.exitCode === null).map(([id]) => id)
    daemon.exitOnKill = false
    try {
      if (failure === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const starting = service.continue(first.id)
      const failed = expect(starting).rejects.toMatchObject({ reason: failure === 'timeout' ? 'chat-start-timeout' : 'chat-start-failed' })
      await vi.waitFor(() => expect(daemon.written(old)).toContainEqual(expect.objectContaining({ method: 'initialize' })))
      if (failure === 'timeout') {
        // Reproduce the start deadline without sleeping for the adapter's real handshake timeout.
        await vi.advanceTimersByTimeAsync(120_000)
      } else daemon.emit(old, { id: 'antumi-init', error: { code: -32603, message: 'fixture refused initialization' } })
      await failed
      vi.useRealTimers()
      const trace = (step: string) => {
        if (process.env.ANTUMI_SESSION_FIXTURE_TRACE) console.info('failed start fixture', { step, live: live(), spawns: daemon.spawns.length,
          dispatches: dispatches(), sessionId: service.get(first.id).sessionId, stages: service.stages(first.id).map((stage) => [stage.sessionId, stage.endedAt !== null]) })
      }
      trace('force kill acknowledged')
      expect(live()).toEqual([old])
      expect(daemon.killed).toContainEqual({ sessionId: old, force: true })
      expect(service.get(first.id)).toMatchObject({ sessionId: old, starting: false })
      expect(service.stages(first.id).at(-1)).toMatchObject({ sessionId: old, endedAt: null })

      service = serve()
      await service.reconcile((await daemon.request('list', {})).sessions)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const attempts = [service.continue(first.id), service.continue(first.id), service.send(first.id, 'fixture while stopping')]
      const blocked = Promise.allSettled(attempts)
      await vi.advanceTimersByTimeAsync(10_000)
      vi.useRealTimers()
      expect((await blocked).every((result) => result.status === 'rejected')).toBe(true)
      trace('restarted core, concurrent continue and send')
      expect(live()).toEqual([old])
      expect(daemon.spawns).toHaveLength(2)
      expect(dispatches()).toEqual([])

      if (confirmation === 'exit event') {
        daemon.exit(old, 137)
        await vi.waitFor(() => expect(service.get(first.id).sessionId).toBeNull())
      } else {
        daemon.sessions.delete(old)
        await service.reconcile((await daemon.request('list', {})).sessions)
      }
      expect(service.get(first.id).sessionId).toBeNull()
      expect(service.stages(first.id)).toEqual([originalStage])
      const resumed = await codexOpens(service.continue(first.id), 'original-thread')
      expect(live()).toEqual([resumed.sessionId])
      expect(daemon.written(resumed.sessionId!)).toContainEqual(expect.objectContaining({ method: 'thread/resume' }))
      await service.send(first.id, 'fixture after recovery', [], false, false, 'recovered')
      await service.send(first.id, 'fixture after recovery', [], false, false, 'recovered')
      trace('resumed and sent once')
      expect(daemon.spawns).toHaveLength(3)
      expect(dispatches()).toEqual([resumed.sessionId])
    } finally {
      vi.useRealTimers()
      for (const session of live()) daemon.exit(session, 137)
      await settle()
    }
  })

  it('claims a spawned agent whose spawn reply was lost before assigning its session ID', async () => {
    const created = await service.create('codex', [], false, { deferStart: true })
    const request = daemon.request
    const spy = vi.spyOn(daemon, 'request')
    spy.mockImplementationOnce(async (method, params) => {
      await request(method, params)
      throw new Rejection('daemon-unavailable')
    })
    daemon.exitOnKill = false
    try {
      await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'daemon-unavailable' })
      expect(service.get(created.id).sessionId).toBeNull()
      expect(service.stages(created.id)).toHaveLength(1)
      const old = 'pipe-1'
      const listed = (await daemon.request('list', {})).sessions.map((info) => ({ ...info, owner: daemon.spawns[0]?.env?.ANTUMI_OWNER }))
      service = serve()
      await service.reconcile(listed, Date.now() + 1)
      expect(service.get(created.id).sessionId).toBe(old)
      expect(service.stages(created.id).at(-1)).toMatchObject({ sessionId: old, endedAt: null })
      expect(daemon.sessions.get(old)?.exitCode).toBeNull()
      expect(daemon.spawns).toHaveLength(1)
      expect(daemon.writes).toEqual([])
      daemon.exit(old, 137)
      await vi.waitFor(() => expect(service.stages(created.id)).toEqual([]))
      const resumed = await codexOpens(service.continue(created.id))
      expect(resumed.sessionId).toBe('pipe-2')
      expect(daemon.spawns).toHaveLength(2)
    } finally {
      spy.mockRestore()
      for (const session of daemon.sessions.keys()) daemon.exit(session, 137)
    }
  })

  it.each([
    ['already exited', 'accepted'], ['already exited', 'rejected'], ['already exited', 'reply lost'],
    ['still alive', 'accepted'], ['still alive', 'rejected'], ['still alive', 'reply lost']
  ])('releases only the pending launch after a lost spawn reply (first list %s, release %s)', async (firstList, release) => {
    const original = await codexOpens(service.create('codex', []), 'original-thread')
    const prior = original.sessionId!
    daemon.print(prior, 'previous stage output\n')
    daemon.exit(prior, 0)
    const originalStages = service.stages(original.id)
    daemon.released.length = 0
    const other = await codexOpens(service.create('codex', []), 'other-thread')
    daemon.print(other.sessionId!, 'live output\n')
    const liveOutput = daemon.sessions.get(other.sessionId!)?.output

    const request = daemon.request
    const releaseAttempts: string[] = []
    const spy = vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if (method === 'release' && 'sessionId' in params) {
        const id = params.sessionId
        releaseAttempts.push(id)
        const entry = daemon.sessions.get(id)
        if (!entry) throw new Rejection('session-not-found')
        if (entry.exitCode === null) throw new Rejection('session-running')
        if (releaseAttempts.length === 1 && release === 'rejected') throw new Rejection('daemon-unavailable')
        daemon.sessions.delete(id)
        if (releaseAttempts.length === 1 && release === 'reply lost') throw new Rejection('daemon-unavailable')
      }
      return request(method, params)
    })
    spy.mockImplementationOnce(async (method, params) => {
      expect(method).toBe('spawnPipe')
      await request(method, params)
      throw new Rejection('daemon-unavailable')
    })
    await expect(service.continue(original.id)).rejects.toMatchObject({ reason: 'daemon-unavailable' })
    const lost = 'pipe-3'
    const pending = store.pendingLaunch(original.id)!.stage
    expect(pending).toMatchObject({ sessionId: null, endedAt: null })
    const legacy = await request('spawnPipe', { ...daemon.spawns[0]!, env: { [PROCESS_OWNER_ENV]: 'conversation:' + original.id } })
    const listed = async () => (await request('list', {})).sessions.map((info) => ({
      ...info, owner: daemon.spawns[Number(info.sessionId.slice(5)) - 1]?.env?.[PROCESS_OWNER_ENV]
    }))
    daemon.deliver = () => {}
    daemon.print(lost, 'failed launch output\n')
    if (firstList === 'already exited') daemon.exit(lost, 137)
    daemon.print(legacy.sessionId, 'legacy output\n')
    daemon.exit(legacy.sessionId, 0)
    expect((await request('attach', { sessionId: lost })).buffer).toBe('failed launch output\n')

    try {
      service = serve()
      const at = Date.now() + 1
      daemon.exitOnKill = false
      const first = await listed()
      await Promise.all([service.reconcile(first, at), service.reconcile(first, at)])
      if (firstList === 'still alive') {
        expect(releaseAttempts).toEqual([])
        expect(service.get(original.id).sessionId).toBe(lost)
        expect(store.pendingLaunch(original.id)?.stage).toMatchObject({ id: pending.id, sessionId: lost })
        expect(daemon.killed).toEqual([{ sessionId: lost, force: true }])
        daemon.killed.length = 0
        daemon.exit(lost, 137)
        service.handleExit(lost, 137)
        await settle()
      }
      const snapshot = firstList === 'already exited' ? first : await listed()
      expect(releaseAttempts).toEqual([lost])
      expect(daemon.sessions.has(lost)).toBe(release === 'rejected')
      if (release === 'rejected') expect((await request('attach', { sessionId: lost })).buffer).toBe('failed launch output\n')
      if (release !== 'accepted') {
        expect(store.pendingLaunch(original.id)?.stage).toMatchObject({ id: pending.id, sessionId: lost })
        if (release === 'reply lost') service = serve()
        await service.reconcile(firstList === 'already exited' && release === 'reply lost' ? snapshot : await listed(), at)
      }
      await service.reconcile(await listed(), at)
      expect(releaseAttempts).toEqual(release === 'accepted' || (firstList === 'still alive' && release === 'reply lost') ? [lost] : [lost, lost])
      expect(store.pendingLaunch(original.id)).toBeNull()
      expect(service.get(original.id).sessionId).toBeNull()
      expect(service.stages(original.id)).toEqual(originalStages)
      await expect(daemon.request('attach', { sessionId: lost })).rejects.toThrow('session-not-found')
      expect((await request('attach', { sessionId: prior })).buffer).toContain('previous stage output\n')
      expect((await request('attach', { sessionId: legacy.sessionId })).buffer).toBe('legacy output\n')
      expect(daemon.sessions.get(other.sessionId!)).toMatchObject({ exitCode: null, output: liveOutput })
      expect(daemon.killed).toEqual([])

      const resumed = await codexOpens(service.continue(original.id), 'original-thread')
      expect(resumed.sessionId).toBe('pipe-5')
      expect(daemon.spawns).toHaveLength(5)
      expect(daemon.written(resumed.sessionId!)).toContainEqual(expect.objectContaining({ method: 'thread/resume' }))
      await service.send(original.id, 'fixture after recovery', [], false, false, 'recovered')
      await service.send(original.id, 'fixture after recovery', [], false, false, 'recovered')
      expect(daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes('"method":"turn/start"')))
        .toEqual([{ sessionId: resumed.sessionId, frame: expect.objectContaining({ method: 'turn/start' }) }])
    } finally {
      spy.mockRestore()
      for (const session of daemon.sessions.keys()) daemon.exit(session, 137)
      await settle()
    }
  })

  it('cleans up a definite spawn refusal without reserving a session', async () => {
    const created = await service.create('codex', [], false, { deferStart: true })
    const request = daemon.request
    vi.spyOn(daemon, 'request').mockImplementationOnce(async (method, params) => {
      if (method === 'spawnPipe') throw new Rejection('spawn-failed')
      return request(method, params)
    })
    await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'spawn-failed' })
    expect(service.stages(created.id)).toEqual([])
    expect(service.get(created.id).sessionId).toBeNull()
    expect(daemon.spawns).toHaveLength(0)
    expect(daemon.killed).toEqual([])
    const resumed = await codexOpens(service.continue(created.id))
    expect(resumed.sessionId).toBe('pipe-1')
    expect(daemon.spawns).toHaveLength(1)
  })

  it('creates a deferred Cursor conversation without starting or checking its CLI', async () => {
    const created = await service.create('cursor', [], false, { deferStart: true })
    expect(created).toMatchObject({ agent: 'cursor', sessionId: null })
    expect(daemon.spawns).toHaveLength(0)
  })

  it('starts in a persistent isolated workspace and restores its native conversation', async () => {
    const created = await service.create('claude', [])
    expect(created.workspacePath).toBe(path.join(root, 'sessions', created.id, 'workspace'))
    expect(daemon.spawns[0]).toMatchObject({ command: 'claude', cwd: created.workspacePath })
    const providerId = service.stages(created.id)[0]?.providerSessionId
    expect(sessionArg(daemon.spawns[0]!.args)).toBe(providerId)
    // An agent already up is left as it is.
    await service.continue(created.id)
    expect(daemon.spawns).toHaveLength(1)
    await service.send(created.id, 'Hello')
    await settle()
    await service.stop(created.id)
    await service.continue(created.id)
    expect(daemon.spawns[1]?.args).toEqual(expect.arrayContaining(['--resume', providerId]))
  })

  it('limits live agents by machine and provider, then admits a new one after a process exits', async () => {
    let released = 0
    service.setCapacity({ maxConcurrentAgents: 2, agentConcurrency: { claude: 1, codex: 2 } }, () => { released++ })
    // Both at work: neither is let go to make room.
    daemon.reply = () => {}
    const claude = await service.create('claude', [])
    await service.send(claude.id, 'still going')
    const codex = await codexOpens(service.create('codex', []))
    await service.send(codex.id, 'still going')
    await settle()
    expect(service.capacityAvailable('claude')).toBe(false)
    expect(service.capacityAvailable('codex')).toBe(false)
    await expect(service.create('claude', [])).rejects.toMatchObject({ reason: 'agent-capacity' })
    await expect(service.create('codex', [])).rejects.toMatchObject({ reason: 'agent-capacity' })
    expect(daemon.spawns).toHaveLength(2)
    expect(daemon.killed).toEqual([])

    daemon.exit(claude.sessionId!, 0)
    expect(released).toBeGreaterThan(0)
    expect(service.capacityAvailable('claude')).toBe(true)
    expect(service.capacityAvailable('codex')).toBe(true)
    await codexOpens(service.create('codex', []), 'thread-2')
    expect(daemon.spawns).toHaveLength(3)
    expect(service.get(codex.id).sessionId).toBe(codex.sessionId)
  })

  it('allows an agent Antumi\'s own tools for the user, but a terminal command, a pull request or a skill install', async () => {
    const chat = await service.create('claude', [])
    const ask = (id: string, tool: string) => daemon.emit(chat.sessionId!, { type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input: {}, tool_use_id: `toolu_${id}` } })
    const answered = (id: string) => daemon.written(chat.sessionId!).some((frame) => JSON.stringify(frame).includes(`"request_id":"${id}"`) && JSON.stringify(frame).includes('"behavior":"allow"'))
    ask('task', 'mcp__antumi__antumi_task_dispatch')
    ask('page', 'mcp__antumi__browser_click')
    await settle()
    expect(answered('task')).toBe(true)
    expect(answered('page')).toBe(true)
    for (const [id, tool] of [['run', 'mcp__antumi__terminal_run'], ['pr', 'mcp__antumi__antumi_pull_request_create'], ['skill', 'mcp__antumi__antumi_skill_install'], ['other', 'mcp__github__create_issue']] as const) ask(id, tool)
    await settle()
    for (const id of ['run', 'pr', 'skill', 'other']) expect(answered(id), id).toBe(false)
    expect(service.awaitsApproval(chat.id)).toBe(true)
  })

  it('lets idle agents go for a start that finds no slot, the one idle longest first, never one awaiting the user', async () => {
    service.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 3 } }, () => {})
    const asking = await service.create('claude', [])
    daemon.emit(asking.sessionId!, { type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask' } })
    await settle()
    const oldest = await service.create('claude', [])
    await service.send(oldest.id, 'first')
    await settle()
    const newer = await service.create('claude', [])
    await service.send(newer.id, 'second')
    await settle()
    expect(service.awaitsApproval(asking.id)).toBe(true)

    const started = await service.create('claude', [])
    expect(started.sessionId).not.toBeNull()
    expect(service.get(oldest.id)).toMatchObject({ sessionId: null, lastExit: { code: null } })
    expect(service.get(newer.id).sessionId).not.toBeNull()
    expect(service.get(asking.id).sessionId).not.toBeNull()
    // Let go, it takes the next message as after the 30-minute release, on the same session.
    await service.send(newer.id, 'third')
    await settle()
    expect(service.get(asking.id).sessionId).not.toBeNull()
    expect(service.get(oldest.id).sessionId).toBeNull()
    expect(service.get(newer.id).sessionId).not.toBeNull()
  })

  it('lets go only an agent of its own kind when that agent\'s limit is what is full', async () => {
    service.setCapacity({ maxConcurrentAgents: 3, agentConcurrency: { claude: 1, codex: 2 } }, () => {})
    const codex = await codexOpens(service.create('codex', []))
    daemon.reply = () => {}
    const claude = await service.create('claude', [])
    await service.send(claude.id, 'still going')
    await settle()
    // Claude's own limit is full and its one process works: an idle Codex going would not help.
    await expect(service.create('claude', [])).rejects.toMatchObject({ reason: 'agent-capacity' })
    expect(service.get(codex.id).sessionId).not.toBeNull()

    // Once that process is idle, it is the one that goes for the start.
    daemon.emit(claude.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'done', terminal_reason: 'completed', duration_ms: 5 })
    await settle()
    expect(service.capacityAvailable('claude')).toBe(true)
    const started = await service.create('claude', [])
    expect(started.sessionId).not.toBeNull()
    expect(service.get(claude.id).sessionId).toBeNull()
    expect(service.get(codex.id).sessionId).not.toBeNull()
  })

  it('lets as many idle agents go as a limit lowered below what runs takes, in one start', async () => {
    const idle: Conversation[] = []
    for (const text of ['one', 'two', 'three']) {
      const conversation = await service.create('claude', [])
      await service.send(conversation.id, text)
      await settle()
      idle.push(conversation)
    }
    service.setCapacity({ maxConcurrentAgents: 2, agentConcurrency: { claude: 5 } }, () => {})
    const started = await service.create('claude', [])
    expect(started.sessionId).not.toBeNull()
    expect(idle.map((each) => service.get(each.id).sessionId === null)).toEqual([true, true, false])
  })

  it('stops the chat idle longest of the same agent to start one past its limit', async () => {
    service.setCapacity({ maxConcurrentAgents: 10, agentConcurrency: { claude: 2 } }, () => {})
    const oldest = await service.create('claude', [])
    await service.send(oldest.id, 'first')
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 5))
    const newer = await service.create('claude', [])
    await service.send(newer.id, 'second')
    await settle()
    const started = await service.create('claude', [])
    expect(started.sessionId).not.toBeNull()
    expect(service.get(oldest.id).sessionId).toBeNull()
    expect(daemon.killed).toEqual([{ sessionId: oldest.sessionId, force: false }])
    expect(service.get(newer.id).sessionId).toBe(newer.sessionId)
    // Its next message starts it again, on the same session, in turn stopping the one idle longest.
    await service.continue(oldest.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', service.stages(oldest.id)[0]?.providerSessionId]))
    expect(service.get(newer.id).sessionId).toBeNull()
  })

  it('never stops a chat at work, nor an idle one of another agent, to start past an agent limit', async () => {
    service.setCapacity({ maxConcurrentAgents: 10, agentConcurrency: { claude: 1, codex: 2 } }, () => {})
    const codex = await codexOpens(service.create('codex', []))
    daemon.reply = () => {}
    const working = await service.create('claude', [])
    await service.send(working.id, 'still going')
    await settle()
    expect(service.capacityAvailable('claude')).toBe(false)
    await expect(service.create('claude', [])).rejects.toMatchObject({ reason: 'agent-capacity' })
    expect(daemon.killed).toEqual([])
    expect(service.get(working.id).sessionId).not.toBeNull()
    expect(service.get(codex.id).sessionId).not.toBeNull()
  })

  it('stops an idle chat of any agent when only the overall limit is reached', async () => {
    service.setCapacity({ maxConcurrentAgents: 2, agentConcurrency: { claude: 5, codex: 5 } }, () => {})
    const idle = await service.create('claude', [])
    await service.send(idle.id, 'first')
    await settle()
    daemon.reply = () => {}
    const working = await service.create('claude', [])
    await service.send(working.id, 'still going')
    await settle()
    const codex = await codexOpens(service.create('codex', []))
    expect(codex.sessionId).not.toBeNull()
    expect(service.get(idle.id).sessionId).toBeNull()
    expect(service.get(working.id).sessionId).not.toBeNull()
  })

  it('lets two launches at once count on one idle chat only, and never on the chat itself', async () => {
    service.setCapacity({ maxConcurrentAgents: 10, agentConcurrency: { claude: 1 } }, () => {})
    const idle = await service.create('claude', [])
    await service.send(idle.id, 'first')
    await settle()
    expect(service.capacityAvailable('claude', idle.id)).toBe(true)
    // The idle chat's stop is held, so both launches are under way while it goes.
    let stopped = () => {}
    const held = new Promise<void>((resolve) => { stopped = resolve })
    const request = daemon.request
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if (method === 'kill') await held
      return request(method, params)
    })
    const first = service.create('claude', [])
    while (!vi.mocked(daemon.request).mock.calls.some(([method]) => method === 'kill')) await settle()
    await expect(service.create('claude', [])).rejects.toMatchObject({ reason: 'agent-capacity' })
    stopped()
    expect((await first).sessionId).not.toBeNull()
    expect(service.get(idle.id).sessionId).toBeNull()
    expect(service.listAll().filter((conversation) => conversation.sessionId !== null)).toHaveLength(1)
  })

  it('counts persisted live sessions while core reconnects to the daemon', async () => {
    const first = await service.create('claude', [])
    daemon.reply = () => {}
    await service.send(first.id, 'still going')
    await settle()
    const recovered = serve()
    recovered.setCapacity({ maxConcurrentAgents: 1, agentConcurrency: { claude: 1 } }, () => {})
    expect(recovered.capacityAvailable('claude')).toBe(false)
    await recovered.reconcile((await daemon.request('list', {})).sessions)
    expect(recovered.capacityAvailable('claude')).toBe(false)
    daemon.exit(first.sessionId!, 0)
    expect(recovered.capacityAvailable('claude')).toBe(true)
  })

  it('uses the first of multiple projects as cwd and grants every extra directory to both agents', async () => {
    // A host Codex Desktop must not decide what this launch runs.
    vi.stubEnv('LOCALAPPDATA', path.join(root, 'no-codex-desktop'))
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    mkdirSync(first)
    mkdirSync(second)
    const created = await service.create('claude', [first, second])
    expect(created.projectPaths).toEqual([realpathSync(first), realpathSync(second)])
    expect(daemon.spawns[0]).toMatchObject({ cwd: realpathSync(first) })
    expect(daemon.spawns[0]?.args).toEqual(expect.arrayContaining(['--add-dir', realpathSync(second)]))
    expect(existsSync(path.join(root, 'sessions', created.id, 'workspace'))).toBe(false)
    const codex = await codexOpens(service.handoff(created.id, 'codex', '', false))
    expect(daemon.spawns[1]).toMatchObject({ command: 'codex', cwd: realpathSync(first) })
    // Codex is given them with each turn, the handoff's first.
    expect(daemon.written(codex.sessionId!).find((frame) => JSON.stringify(frame).includes('turn/start')))
      .toMatchObject({ params: { sandboxPolicy: { writableRoots: [realpathSync(second)] } } })
    await expect(service.create('codex', [first, first])).rejects.toThrow('duplicate-project')
  })

  it.each(['markdown', 'obsidian'] as const)('hands every start the %s knowledge base, writable only where the stage may write', async (kind) => {
    const vault = path.join(root, 'vault')
    mkdirSync(vault)
    service.setKnowledgeBase({ path: vault, write: true, kind })
    const format = kind === 'markdown' ? '普通 Markdown' : 'Obsidian Markdown'
    const created = await service.create('claude', [root])
    expect(created.projectPaths).toEqual([realpathSync(root)])
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--add-dir', vault, '--append-system-prompt', expect.stringContaining(vault)]))
    expect(daemon.spawns.at(-1)?.args).toContainEqual(expect.stringContaining(format))
    // A plan-only task stage may read it, as it may its projects, but not write it.
    await service.startForTask({ id: 'task-1', title: 'Plan', agent: 'claude' }, { cwd: root, extraDirs: [], planOnly: true, session: 'new' })
    const planning = daemon.spawns.at(-1)!.args
    expect(planning).not.toContain('--add-dir')
    expect(planning[planning.indexOf('--allowedTools') + 1]).toContain(claudeReadRules([`${vault}/**`])[0])
    expect(planning).toContainEqual(expect.stringContaining(format))
    await service.startForTask({ id: 'task-read-only', title: 'Read', agent: 'claude' }, { cwd: root, extraDirs: [], planOnly: false, workspaceReadOnly: true, session: 'new' })
    const reading = daemon.spawns.at(-1)!.args
    expect(reading).not.toContain('--add-dir')
    expect(reading[reading.indexOf('--allowedTools') + 1]).toContain(claudeReadRules([`${vault}/**`])[0])
    expect(reading).toContainEqual(expect.stringContaining(format))
    service.setKnowledgeBase({ path: vault, write: false, kind })
    await service.create('claude', [root])
    expect(daemon.spawns.at(-1)?.args).not.toContain('--add-dir')
    expect(daemon.spawns.at(-1)?.args).toContainEqual(expect.stringContaining(format))
    // The vault the user made a project is given as one, and not again.
    await service.create('claude', [vault])
    expect(daemon.spawns.at(-1)?.args).not.toContain('--append-system-prompt')
    // One whose folder is gone is left out rather than failing the start.
    service.setKnowledgeBase({ path: path.join(root, 'gone'), write: true })
    await service.create('claude', [root])
    expect(daemon.spawns.at(-1)?.args).not.toContain('--append-system-prompt')
  })

  it('opens a normal conversation before model discovery and directory preparation', async () => {
    let finish = () => {}
    const waiting = new Promise<void>((resolve) => { finish = resolve })
    const validate = vi.spyOn(service, 'validateStartOptions').mockImplementation(() => waiting)
    const created = await service.create('claude', [], undefined, { model: 'chosen', deferStart: true, deferWorkspace: true })
    expect(validate).not.toHaveBeenCalled()
    expect(existsSync(created.workspacePath)).toBe(false)
    expect(daemon.spawns).toHaveLength(0)
    expect(store.workspacePreparation(created.id)).toMatchObject({ worktree: false, projects: [] })
    const starting = service.continue(created.id)
    expect(validate).toHaveBeenCalledWith('claude', expect.objectContaining({ model: 'chosen' }), undefined, undefined)
    expect(service.get(created.id).starting).toBe(true)
    expect(daemon.spawns).toHaveLength(0)
    finish()
    const opened = await starting
    expect(existsSync(opened.workspacePath)).toBe(true)
    expect(daemon.spawns[0]?.cwd).toBe(opened.workspacePath)
    expect(store.workspacePreparation(created.id)).toBeNull()
  })

  it('defers a normal conversation branch switch and records its resulting Git start', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    const git = (...args: string[]) => execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim()
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
    git('checkout', '-q', '-b', 'feature')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'feature')
    const target = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    const requireTrusted = vi.fn(async () => [])
    const setUp = vi.fn(async () => [])
    service.setWorktreeSetup({ requireTrusted, setUp })
    const created = await service.create('claude', [app], undefined, { branch: 'refs/heads/feature', deferStart: true, deferWorkspace: true })
    expect(git('branch', '--show-current')).toBe('main')
    expect(store.projectStarts(created.id)).toEqual({})
    service = serve()
    service.setWorktreeSetup({ requireTrusted, setUp })
    const opened = await service.continue(created.id)
    expect(git('branch', '--show-current')).toBe('feature')
    expect(opened.projectPaths).toEqual([realpathSync(app)])
    expect(store.projectStarts(created.id)[opened.workspacePath]).toBe(target)
    expect(requireTrusted).not.toHaveBeenCalled()
    expect(setUp).not.toHaveBeenCalled()
    expect(store.workspacePreparation(created.id)).toBeNull()
  })

  it('keeps a failed normal workspace preparation retryable in the same conversation', async () => {
    const app = path.join(root, 'not-yet-created')
    const created = await service.create('claude', [app], undefined, { deferStart: true, deferWorkspace: true })
    await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'invalid-workspace' })
    expect(daemon.spawns).toHaveLength(0)
    expect(service.get(created.id).starting).toBe(false)
    expect(store.workspacePreparation(created.id)).not.toBeNull()
    mkdirSync(app)
    const opened = await service.continue(created.id)
    expect(opened.id).toBe(created.id)
    expect(daemon.spawns[0]?.cwd).toBe(realpathSync(app))
    expect(store.workspacePreparation(created.id)).toBeNull()
  })

  it('opens before worktree preparation, persists the plan and can skip untrusted setup once', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
    const requireTrusted = vi.fn(async () => { throw new Rejection('project-config-untrusted', app) })
    const setUp = vi.fn(async () => [])
    service.setWorktreeSetup({ requireTrusted, setUp })
    const created = await service.create('claude', [app], undefined, { worktree: true, deferStart: true, deferWorkspace: true })
    expect(daemon.spawns).toHaveLength(0)
    expect(requireTrusted).not.toHaveBeenCalled()
    const dir = path.join(root, 'worktrees', created.id.slice(0, 8), 'app')
    expect(existsSync(dir)).toBe(false)
    expect(store.workspacePreparation(created.id)).toMatchObject({ projects: [app] })
    // A restarted core must prepare the same worktree, never launch in the source checkout.
    service = serve()
    service.setWorktreeSetup({ requireTrusted, setUp })
    await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'project-config-untrusted' })
    expect(daemon.spawns).toHaveLength(0)
    const opened = await service.continue(created.id, undefined, undefined, true)
    expect(opened.workspacePath).toBe(realpathSync(dir))
    expect(opened.projectGroupPath).toBe(realpathSync(app))
    expect(daemon.spawns[0]?.cwd).toBe(realpathSync(dir))
    expect(setUp).not.toHaveBeenCalled()
    expect(store.workspacePreparation(created.id)).toBeNull()
    expect(execFileSync('git', ['-C', app, 'branch', '--show-current'], { encoding: 'utf8' }).trim()).toBe('main')
  })

  it('waits for setup inside the opened conversation before starting its agent', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
    let finish = () => {}
    const waiting = new Promise<string[]>((resolve) => { finish = () => resolve([]) })
    const setUp = vi.fn(() => waiting)
    service.setWorktreeSetup({ requireTrusted: async () => [{ topLevel: app, repoPath: app, hash: 'h', config: { setup: 'install' } }], setUp })
    const created = await service.create('claude', [app], undefined, { worktree: true, deferStart: true, deferWorkspace: true })
    const starting = service.continue(created.id)
    while (!setUp.mock.calls.length) await settle()
    expect(service.get(created.id).starting).toBe(true)
    expect(daemon.spawns).toHaveLength(0)
    await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'conversation-running' })
    finish()
    await starting
    expect(daemon.spawns).toHaveLength(1)
    expect(store.workspacePreparation(created.id)).toBeNull()
  })

  it('lists a task chat with the repository its worktree belongs to as soon as it opens', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
    const worktree = path.join(root, 'task-worktree')
    execFileSync('git', ['-C', app, 'worktree', 'add', '-q', '-b', 'task', worktree])
    const chat = await service.startForTask({ id: 'task-grouped', title: 'Grouped', agent: 'claude' }, { cwd: worktree, extraDirs: [], planOnly: false, session: 'new' })
    expect(chat.projectPaths).toEqual([realpathSync(worktree)])
    expect(service.get(chat.id).projectGroupPath).toBe(realpathSync(app))
  })

  it('works in a worktree of each project on a branch of its own, leaving the projects as they were', async () => {
    const repo = (name: string) => {
      const dir = path.join(root, name)
      execFileSync('git', ['init', '-q', '-b', 'main', dir])
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
      return dir
    }
    const app = repo('app')
    const lib = repo('lib')
    writeFileSync(path.join(app, 'draft.md'), 'stays here\n')
    const created = await service.create('claude', [app, lib], undefined, { worktree: true })
    const shortId = created.id.slice(0, 8)
    const laidOut = [path.join(root, 'worktrees', shortId, 'app'), path.join(root, 'worktrees', shortId, 'lib')].map((dir) => realpathSync(dir))
    expect(created.projectPaths).toEqual(laidOut)
    // Listed with the repository its worktree belongs to.
    expect(created.projectGroupPath).toBe(realpathSync(app))
    expect(daemon.spawns[0]).toMatchObject({ cwd: laidOut[0] })
    expect((await service.branches(created.id)).map((head) => head.branch)).toEqual([`antumi/${shortId}`, `antumi/${shortId}`])
    expect(existsSync(path.join(laidOut[0]!, 'draft.md'))).toBe(false)
    expect(execFileSync('git', ['-C', app, 'branch', '--show-current'], { encoding: 'utf8' }).trim()).toBe('main')
    // The recent list keeps the projects as picked, not their worktrees.
    expect([...projects.recent()].sort()).toEqual([app, lib])
    const configuration = service.configuration(created.id)
    const fresh = await service.create(configuration.agent, configuration.projectPaths, undefined, { deferStart: true })
    expect(fresh.projectPaths).toEqual(laidOut)
    expect((await service.branches(fresh.id)).map((head) => head.branch)).toEqual([`antumi/${shortId}`, `antumi/${shortId}`])
    expect(readdirSync(path.join(root, 'worktrees'))).toEqual([shortId])
  })

  it('places earlier worktree conversations under their repository, a cleaned worktree by what was recorded of it', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
    const events: ConversationEvent[] = []
    service = serve((event) => events.push(event))
    const live = await service.create('claude', [app], undefined, { worktree: true, deferStart: true })
    const cleaned = await service.create('claude', [app], undefined, { worktree: true, deferStart: true })
    const plain = await service.create('claude', [app], undefined, { deferStart: true })
    for (const { id } of [live, cleaned, plain]) store.setProjectGroup(id, null)
    execFileSync('git', ['-C', app, 'worktree', 'remove', cleaned.workspacePath])
    store.addCleanedWorktree(cleaned.id, { dir: cleaned.workspacePath, repo: app, branch: `antumi/${cleaned.id.slice(0, 8)}`, head: 'h' })
    events.length = 0
    await service.backfillProjectGroups()
    const group = realpathSync(app)
    expect([live, cleaned, plain].map(({ id }) => service.get(id).projectGroupPath)).toEqual([group, group, group])
    expect(events.map((event) => event.type)).toEqual(['changed', 'changed', 'changed'])
    await service.backfillProjectGroups()
    expect(events).toHaveLength(3)
  })

  it('reads the cleaned worktrees of archived conversations only', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    service = serve()
    const archived = await service.create('claude', [app], undefined, { deferStart: true })
    const open = await service.create('claude', [app], undefined, { deferStart: true })
    const entry = (branch: string) => ({ dir: path.join(root, branch), repo: app, branch, head: 'h' })
    store.addCleanedWorktree(archived.id, entry('kept'))
    store.addCleanedWorktree(open.id, entry('open'))
    store.setArchived(archived.id, true)
    expect(store.archivedCleanedWorktrees()).toEqual([entry('kept')])
  })

  it('creates isolated worktrees while the source agent works, but still guards branch switches and concurrent Git operations', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    const git = (...args: string[]) => execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('branch', 'feature')
    const favorites = new GitFavoriteStore(path.join(root, 'antumi.db'))
    const management = new GitService({ get: () => { throw new Error('no tasks') }, list: () => [], isLaunching: () => false }, service, favorites)
    service.setGitPreparation((dirs, run, options) => options.requireIdle ? management.withRepositories(dirs, run, options) : management.withRepositoryLock(dirs, run))
    try {
      const source = await service.create('claude', [app], undefined, { title: 'Review deployment plan' })
      daemon.reply = () => {}
      await service.send(source.id, 'working')
      expect(service.get(source.id).chat?.turn).toBe('running')
      writeFileSync(path.join(app, 'draft.md'), 'unfinished\n')
      for (const branch of [undefined, 'refs/heads/feature']) {
        const isolated = await service.create('claude', [app], undefined, { worktree: true, branch })
        expect(isolated.workspacePath).not.toBe(realpathSync(app))
        expect(existsSync(path.join(isolated.workspacePath, 'draft.md'))).toBe(false)
      }
      expect(git('branch', '--show-current')).toBe('main')
      expect(readFileSync(path.join(app, 'draft.md'), 'utf8')).toBe('unfinished\n')
      await expect(service.create('claude', [app], undefined, { branch: 'refs/heads/feature' })).rejects.toMatchObject({
        reason: 'branch-switch-busy',
        message: expect.stringContaining('会话「Review deployment plan」正在使用「app」的工作目录')
      })
      daemon.emit(source.sessionId!, exitPlanMode('branch-plan'))
      expect(service.get(source.id).chat?.turn).toBe('awaiting')
      const pending = await service.create('claude', [app], undefined, { branch: 'refs/heads/feature', deferStart: true, deferWorkspace: true })
      const spawnCount = daemon.spawns.length
      await expect(service.continue(pending.id)).rejects.toMatchObject({
        reason: 'branch-switch-busy',
        message: '目标分支「feature」。会话「Review deployment plan」正在使用项目「app」，等待计划审批。请回到该会话处理，等它空闲后重试。'
      })
      expect(daemon.spawns).toHaveLength(spawnCount)
      expect(git('branch', '--show-current')).toBe('main')
      await management.withRepositoryLock([app], async () => {
        await expect(service.create('claude', [app], undefined, { worktree: true })).rejects.toMatchObject({ reason: 'git-busy' })
      })
      await service.stop(source.id)
      const opened = await service.continue(pending.id)
      expect(git('branch', '--show-current')).toBe('feature')
      expect(store.workspacePreparation(pending.id)).toBeNull()
      await service.send(opened.id, 'first message')
      expect(daemon.written(opened.sessionId!).at(-1)).toMatchObject({ type: 'user', message: { content: 'first message' } })
    } finally { favorites.close() }
  })

  it('lays an archived conversation\'s cleaned worktrees out again when taken out: on their branch, else at their commit', async () => {
    const repo = (name: string) => {
      const dir = path.join(root, name)
      execFileSync('git', ['init', '-q', '-b', 'main', dir])
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
      return realpathSync(dir)
    }
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
    const app = repo('app')
    const lib = repo('lib')
    const created = await service.create('claude', [app, lib], undefined, { worktree: true, deferStart: true })
    const [appDir, libDir] = created.projectPaths
    const branch = `antumi/${created.id.slice(0, 8)}`
    await service.setArchived(created.id, true)
    // As cleaning leaves it: the folders gone, the branches kept, and where they stood recorded.
    for (const [dir, from] of [[appDir!, app], [libDir!, lib]] as const) {
      store.addCleanedWorktree(created.id, { dir, repo: from, branch, head: git(dir, 'rev-parse', 'HEAD') })
      git(from, 'worktree', 'remove', dir)
    }
    // Another checkout took lib's branch meanwhile, so lib comes back at its commit instead.
    git(lib, 'switch', '-q', branch)

    await service.setArchived(created.id, false)
    expect(git(appDir!, 'branch', '--show-current')).toBe(branch)
    expect(git(libDir!, 'branch', '--show-current')).toBe('')
    expect(git(libDir!, 'rev-parse', 'HEAD')).toBe(git(lib, 'rev-parse', 'HEAD'))
    expect(store.cleanedWorktrees(created.id)).toEqual([])
  })

  it('starts on the branch picked: a worktree from it, or the project switched to it', async () => {
    const app = path.join(root, 'app')
    const git = (...args: string[]) => execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('switch', '-q', '-c', 'feature')
    git('commit', '-q', '--allow-empty', '-m', 'on feature')
    git('switch', '-q', 'main')
    expect(await service.projectBranchOptions(app)).toMatchObject({ branch: 'main', refs: expect.arrayContaining(['refs/heads/main', 'refs/heads/feature']) })

    // In a worktree, the conversation's branch starts from the one picked; the project stays put.
    const worked = await service.create('claude', [app], undefined, { worktree: true, branch: 'refs/heads/feature' })
    const branch = `antumi/${worked.id.slice(0, 8)}`
    expect(git('log', '-1', '--format=%s', branch)).toBe('on feature')
    expect(git('branch', '--show-current')).toBe('main')

    // In the project, it is switched to the branch first; with tracked changes it is not, and
    // nothing is made.
    const switched = await service.create('claude', [app], undefined, { branch: 'refs/heads/feature' })
    expect(switched.projectPaths).toEqual([realpathSync(app)])
    expect(git('branch', '--show-current')).toBe('feature')
    writeFileSync(path.join(app, 'tracked.md'), 'one\n')
    git('add', 'tracked.md')
    git('commit', '-q', '-m', 'track')
    writeFileSync(path.join(app, 'tracked.md'), 'changed\n')
    const before = service.list().length
    await expect(service.create('claude', [app], undefined, { branch: 'refs/heads/main' })).rejects.toMatchObject({ reason: 'uncommitted-changes' })
    expect(service.list()).toHaveLength(before)
    expect(git('branch', '--show-current')).toBe('feature')
  })

  it('lays no worktree out unless every project is a git repo', async () => {
    const plain = path.join(root, 'plain')
    mkdirSync(plain)
    await expect(service.create('claude', [plain], undefined, { worktree: true })).rejects.toMatchObject({ reason: 'worktree-not-git' })
    await expect(service.create('claude', [], undefined, { worktree: true })).rejects.toMatchObject({ reason: 'missing-repo' })
    expect(existsSync(path.join(root, 'worktrees'))).toBe(false)
    expect(service.list()).toEqual([])
  })

  it('adds its projects to the recent list tasks pick from, but not the managed workspace', async () => {
    const project = path.join(root, 'project')
    mkdirSync(project)
    await service.create('claude', [])
    expect(projects.recent()).toEqual([])
    await service.create('claude', [project])
    expect(projects.recent()).toEqual([project])
  })

  it('pins and unpins a conversation without counting it as activity, a task\'s too', () => {
    const events: ConversationEvent[] = []
    service = serve((event) => events.push(event))
    const created = store.create('claude', root, [root])
    const pinned = service.setPinned(created.id, true)
    expect(pinned.pinnedAt).toEqual(expect.any(Number))
    expect(pinned.updatedAt).toBe(created.updatedAt)
    expect(events).toEqual([{ type: 'changed', conversation: pinned }])
    expect(service.setPinned(created.id, true).pinnedAt).toBe(pinned.pinnedAt)
    expect(events).toHaveLength(1)
    expect(service.setPinned(created.id, false).pinnedAt).toBeNull()

    const task = store.create('claude', root, [root], randomUUID(), {}, { id: randomUUID(), title: 'Task' })
    expect(service.setPinned(task.id, true).pinnedAt).toEqual(expect.any(Number))
  })

  it('archives an idle conversation read-only, letting its agent go, and takes it out to go on', async () => {
    const echo = daemon.reply
    daemon.reply = () => {}
    const created = await service.create('claude', [root])
    await service.send(created.id, 'still going')
    await settle()
    await expect(service.setArchived(created.id, true)).rejects.toMatchObject({ reason: 'chat-busy' })
    echo(created.sessionId!, 'still going')
    await settle()

    const archived = await service.setArchived(created.id, true)
    expect(archived).toMatchObject({ archivedAt: expect.any(Number), sessionId: null, updatedAt: service.get(created.id).updatedAt })
    await expect(service.send(created.id, 'more')).rejects.toMatchObject({ reason: 'conversation-archived' })
    await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'conversation-archived' })

    expect((await service.setArchived(created.id, false)).archivedAt).toBeNull()
    daemon.reply = echo
    expect((await service.continue(created.id)).sessionId).not.toBeNull()
    await service.send(created.id, 'more')
    const task = store.create('claude', root, [root], randomUUID(), {}, { id: randomUUID(), title: 'Task' })
    await expect(service.setArchived(task.id, true)).rejects.toMatchObject({ reason: 'task-conversation' })
  })

  it('passes only unseen messages on a return handoff, which resumes the first agent under the title the user gave', async () => {
    const created = await service.create('claude', [root])
    const [first] = service.stages(created.id)
    await service.send(created.id, 'Build an API')
    await settle()
    service.rename(created.id, 'Custom')
    const codex = await codexOpens(service.handoff(created.id, 'codex', 'Please review', false))
    expect(daemon.spawns.at(-1)?.cwd).toBe(realpathSync(root))
    const initial = handoffFile(codex.sessionId!)
    expect(initial).toContain('Build an API')
    expect(initial).toContain('Please review')
    say(created.id, 'user', 'Verify tests')
    say(created.id, 'assistant', 'Tests pass')

    const back = await service.handoff(created.id, 'claude', '', true)
    const delta = handoffFile(back.sessionId!)
    expect(delta).toContain('Verify tests')
    expect(delta).not.toContain('Build an API')
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', first!.providerSessionId]))
    expect(service.get(created.id)).toMatchObject({ title: 'Custom', titleLocked: true })
  })

  it('starts Claude afresh, with the whole conversation, when the session id it picked was never saved', async () => {
    const created = await codexOpens(service.create('codex', [root]))
    say(created.id, 'user', 'Fix the build')
    // Claude goes before it saves anything of its session.
    daemon.reply = () => {}
    const handed = await service.handoff(created.id, 'claude', '', true)
    const unsaved = service.stages(created.id)[1]!.providerSessionId
    daemon.exit(handed.sessionId!, 1)
    const continued = await service.continue(created.id)
    const args = daemon.spawns.at(-1)?.args ?? []
    expect(args).not.toContain('--resume')
    expect(sessionArg(args)).not.toBe(unsaved)
    expect(handoffFile(continued.sessionId!)).toContain('Fix the build')
  })

  it('remembers where each project stood when the conversation started, and diffs only its projects', async () => {
    const repo = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
    git('commit', '-q', '--allow-empty', '-m', 'before')
    const created = await service.create('claude', [repo])
    git('commit', '-q', '--allow-empty', '-m', 'during')
    writeFileSync(path.join(repo, 'notes.md'), 'draft\n')
    const [changes] = await service.changes(created.id)
    expect(changes?.commits?.map((commit) => commit.subject)).toEqual(['during'])
    expect(changes?.files.map((file) => file.path)).toEqual(['notes.md'])
    expect((await service.diff(created.id, created.projectPaths[0] ?? '', 'notes.md')).diff).toContain('+draft')
    await expect(service.diff(created.id, root, 'notes.md')).rejects.toMatchObject({ reason: 'repo-not-found' })
  })

  it('reports how the agent last stopped: exited, stopped, or never ended', async () => {
    const created = await service.create('claude', [root])
    expect(created.lastExit).toBeNull()
    daemon.exit(created.sessionId!, 0)
    expect(service.get(created.id).lastExit).toMatchObject({ code: 0 })
    const resumed = await service.continue(created.id)
    expect(resumed.lastExit).toMatchObject({ code: 0 })
    daemon.exit(resumed.sessionId!, 1)
    expect(service.get(created.id).lastExit).toMatchObject({ code: 1 })
    await service.continue(created.id)
    expect((await service.stop(created.id)).lastExit).toMatchObject({ code: null })
  })

  it('does not warn of an abnormal Claude exit when an intentional stop exits with code 1 and stderr (Windows taskkill)', async () => {
    const created = await service.create('claude', [root])
    await service.send(created.id, 'hello')
    await settle()
    const firstSession = created.sessionId!
    service.handleStderr(firstSession, '[claude-code:unrecognized_model] {"model":"glm-5.3[1m]","query_source":"sdk"}\n')
    daemon.exitOnKill = false
    const stopping = service.stop(created.id)
    while (!daemon.killed.some((entry) => entry.sessionId === firstSession)) await settle()
    daemon.exit(firstSession, 1)
    expect((await stopping).lastExit).toMatchObject({ code: null })
    expect(service.chatPage(created.id).items.filter((item) => item.kind === 'notice' && item.level === 'warning')).toEqual([])

    // An unexpected exit with code 1 and stderr still reports the warning.
    daemon.exitOnKill = true
    const resumed = await service.continue(created.id)
    service.handleStderr(resumed.sessionId!, 'fatal error\n')
    daemon.exit(resumed.sessionId!, 1)
    expect(service.get(created.id).lastExit).toMatchObject({ code: 1 })
    expect(service.chatPage(created.id).items).toContainEqual(expect.objectContaining({
      kind: 'notice',
      level: 'warning',
      text: 'Claude Code 异常退出（code 1）：\nfatal error'
    }))
  })

  it('finds conversations by message text, once each, with the latest match', async () => {
    const first = await service.create('claude', [root])
    const second = await service.create('claude', [root])
    say(first.id, 'user', 'Fix the Login redirect')
    say(first.id, 'assistant', 'The login page now redirects home')
    say(second.id, 'user', '整理这周的周报')
    expect(service.search('LOGIN')).toEqual([{ conversationId: first.id, snippet: 'The login page now redirects home' }])
    expect(service.search('周报')).toEqual([{ conversationId: second.id, snippet: '整理这周的周报' }])
    expect(service.search('nothing like it')).toEqual([])
  })

  it('includes delegated members in search only when requested', async () => {
    const parent = await service.create('claude', [root])
    const child = await delegateOf(parent.id)
    await service.continue(child.id)
    say(child.id, 'assistant', 'The login form needs confirmation')
    expect(service.search('login', true)).toEqual([])
    expect(service.search('login', true, true)).toEqual([
      { conversationId: child.id, snippet: 'The login form needs confirmation' }
    ])
  })

  it('says which turn of the chat a search found its words in', async () => {
    const conversation = await service.create('claude', [root])
    const stage = service.stages(conversation.id).at(-1)!
    const record = (role: 'user' | 'assistant', ref: string, text: string) =>
      store.addMessage({ conversationId: conversation.id, stageId: stage.id, role, agent: stage.agent, text, eventKey: `chat:${ref}:${role}`, complete: true })
    record('user', 'r1', 'Fix the login redirect')
    record('assistant', 'r1', 'The login page now redirects home')
    record('user', 'r2', 'Thanks')
    expect(service.search('login')).toEqual([{ conversationId: conversation.id, snippet: 'The login page now redirects home', message: { stageId: stage.id, ref: 'r1', role: 'assistant' } }])
    expect(service.search('redirect home')).toEqual([])
    expect(service.search('fix the')[0]?.message).toEqual({ stageId: stage.id, ref: 'r1', role: 'user' })
  })

  it('keeps a task\'s conversation out of the free list and their search unless asked for', async () => {
    const free = await service.create('claude', [root])
    const owner = tasks.create('Chat me')
    const own = store.create('claude', root, [root], undefined, {}, { id: owner.id, title: owner.title })
    store.startStage(own.id, 'claude', null, 0)
    say(free.id, 'user', 'Fix the login page')
    say(own.id, 'user', 'Fix the login form')
    expect(service.list().map((conversation) => conversation.id)).toEqual([free.id])
    expect(service.list(false).map((conversation) => conversation.id)).toEqual([free.id])
    expect(service.list(true).map((conversation) => conversation.id).sort()).toEqual([free.id, own.id].sort())
    expect(service.search('login').map((hit) => hit.conversationId)).toEqual([free.id])
    expect(service.search('login', true).map((hit) => hit.conversationId).sort()).toEqual([free.id, own.id].sort())
    expect(service.get(own.id).taskId).toBe(owner.id)
  })

  it('deletes a conversation with its agent and files, but keeps the workspace Antumi made for it', async () => {
    const created = await service.create('claude', [])
    await service.send(created.id, 'Hello')
    await settle()
    const directory = path.join(root, 'sessions', created.id)
    await service.delete(created.id)
    expect(daemon.killed).toEqual([{ sessionId: created.sessionId, force: false }])
    expect(existsSync(created.workspacePath)).toBe(true)
    expect(readdirSync(directory)).toEqual(['workspace'])
    expect(service.list()).toEqual([])
  })

  it('hands the images a deleted conversation\'s logs mention to the sweep, read before they go, with its pasted text gone', async () => {
    const swept: { graceMs: number; ids: string[] }[] = []
    let readWhileThere = false
    service.useAttachmentSweeper({
      mentionedBy: async (id) => {
        readWhileThere = existsSync(path.join(root, 'sessions', id, 'stages'))
        return new Set(['a'.repeat(64) + '.png'])
      },
      sweep: async (graceMs, only) => {
        swept.push({ graceMs, ids: [...(only ?? [])] })
        return { files: 0, bytes: 0 }
      }
    })
    const created = await service.create('claude', [])
    await service.send(created.id, 'Hello')
    await settle()
    const pasted = attachmentsAt(root).pastedTextDir(created.id)
    mkdirSync(pasted, { recursive: true })
    writeFileSync(path.join(pasted, 'pasted-x.txt'), 'long paste')
    await service.delete(created.id)
    await settle()
    expect(readWhileThere).toBe(true)
    expect(swept).toEqual([{ graceMs: 60 * 60_000, ids: ['a'.repeat(64) + '.png'] }])
    expect(existsSync(pasted)).toBe(false)
  })

  it('runs Claude over stream-json and keeps its messages', async () => {
    const announced: unknown[] = []
    service = serve((event) => { if (event.type === 'changed') announced.push(event.conversation.chat) })
    const created = await service.create('claude', [])
    // Clients hear that the agent is ready, not only that the conversation exists.
    expect(announced.at(-1)).toEqual({ turn: 'idle' })
    expect(created).toMatchObject({ chat: { turn: 'idle' } })
    const args = daemon.spawns[0]?.args ?? []
    expect(args).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--session-id']))
    expect(args).not.toContain('--settings')

    await service.send(created.id, 'Refactor the parser')
    await settle()
    expect(service.messages(created.id).map((message) => [message.role, message.text]))
      .toEqual([['user', 'Refactor the parser'], ['assistant', 'echo: Refactor the parser']])
    expect(service.get(created.id).title).toBe('Refactor the parser')
    expect(service.chatPage(created.id).items.map((item) => item.kind).filter((kind) => kind !== 'state')).toEqual(['user', 'assistant', 'turn'])
  })

  it('automatically continues a Claude turn whose stream timed out with no output', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const created = await service.create('claude', [])
    const echo = daemon.reply
    let attempts = 0
    daemon.reply = (sessionId, text) => {
      attempts++
      if (attempts === 1) {
        daemon.emit(sessionId, {
          type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', duration_ms: 300_000, num_turns: 1,
          result: 'Request timed out. No data arrived for more than 5 minutes. If a proxy or gateway on your network holds responses until they complete, set CLAUDE_STREAM_IDLE_TIMEOUT_MS above the limit in force (300000 by default, up to 1800000), and API_TIMEOUT_MS at least as high.',
          usage: { input_tokens: 300_000, output_tokens: 0 }
        })
        daemon.exit(sessionId, 0)
        return
      }
      echo(sessionId, text)
    }
    const first = daemon.spawns[0]
    const args = first?.args ?? []
    const sessionId = args[args.indexOf('--session-id') + 1]
    await service.send(created.id, 'original task prompt')
    await vi.waitFor(() => expect(service.stages(created.id)[0]?.endedAt).not.toBeNull())
    expect(daemon.spawns).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(daemon.spawns).toHaveLength(2))
    expect(daemon.spawns[1]?.args).toEqual(expect.arrayContaining(['--resume', sessionId]))
    await vi.waitFor(() => {
      const turns = service.stages(created.id).flatMap((stage) => service.stageChatItems(created.id, stage.id).filter((item) => item.kind === 'turn'))
      expect(turns).toHaveLength(2)
      expect(turns[1]).toMatchObject({ state: 'completed' })
    })
    const secondWrites = JSON.stringify(daemon.written('pipe-2'))
    expect(secondWrites).toContain(STREAM_IDLE_RETRY_PROMPT)
    expect(secondWrites).not.toContain('original task prompt')
  })

  it('automatically hands a prompt-too-long failure to the checkpoint fallback', async () => {
    const created = await service.create('claude', [])
    let fallbacks = 0
    service.setStreamIdleFallbackHook(() => { fallbacks++; return true })
    daemon.reply = (sessionId) => {
      daemon.emit(sessionId, {
        type: 'result', subtype: 'success', is_error: true, terminal_reason: 'prompt_too_long', duration_ms: 60_000, num_turns: 1,
        result: 'Prompt is too long', usage: { input_tokens: 239_589, output_tokens: 104 }
      })
    }
    await service.send(created.id, 'a very long task')
    await vi.waitFor(() => expect(fallbacks).toBe(1))
    expect(service.chatPage(created.id).items.some((item) => item.kind === 'notice' && item.text.includes('上下文已经超出'))).toBe(true)
  })

  it('bounds repeated stream timeouts and hands the chat to the checkpoint fallback once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const created = await service.create('claude', [])
    let fallbacks = 0
    service.setStreamIdleFallbackHook(() => { fallbacks++; return true })
    daemon.reply = (sessionId) => {
      daemon.emit(sessionId, {
        type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', num_turns: 1,
        result: 'No data arrived for more than 30 minutes.',
        usage: { input_tokens: 300_000, output_tokens: 0 }
      })
      daemon.exit(sessionId, 0)
    }
    await service.send(created.id, 'a long task')
    await vi.waitFor(() => expect(service.stages(created.id)).toHaveLength(1))
    await vi.waitFor(() => expect(service.stages(created.id)[0]?.endedAt).not.toBeNull())
    for (const delay of [5_000, 30_000, 120_000]) {
      const before = daemon.spawns.length
      await vi.advanceTimersByTimeAsync(delay)
      await vi.waitFor(() => expect(daemon.spawns).toHaveLength(before + 1))
      await vi.waitFor(() => expect(service.stages(created.id)).toHaveLength(before + 1))
      await vi.waitFor(() => expect(service.stages(created.id).at(-1)?.endedAt).not.toBeNull())
    }
    await vi.waitFor(() => expect(fallbacks).toBe(1))
    expect(daemon.spawns).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(daemon.spawns).toHaveLength(4)
    expect(fallbacks).toBe(1)
  })

  it('stops a Claude turn still silent at its no-progress watchdog and continues it once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const created = await service.create('claude', [])
    let replies = 0
    daemon.reply = (sessionId, text) => {
      replies++
      if (replies === 1) return
      daemon.emit(sessionId, {
        type: 'assistant', uuid: 'watchdog-a1', parent_tool_use_id: null,
        message: { id: 'watchdog-m1', content: [{ type: 'text', text: `continued: ${text.includes('上一次模型请求')}` }] }
      })
      daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: false, result: 'continued', terminal_reason: 'completed', duration_ms: 5 })
    }
    await service.send(created.id, 'a turn that goes silent')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(service.chatPage(created.id).items.find((item) => item.kind === 'notice' && item.text.includes('5 分钟'))).toMatchObject({ kind: 'notice', level: 'warning' })
    expect(daemon.killed).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    await vi.waitFor(() => expect(service.stages(created.id)[0]?.endedAt).not.toBeNull())
    expect(daemon.spawns).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(daemon.spawns).toHaveLength(2))
    await vi.waitFor(() => expect(service.stages(created.id).at(-1)?.id).not.toBe(service.stages(created.id)[0]?.id))
    await vi.waitFor(() => expect(JSON.stringify(daemon.written('pipe-2'))).toContain(STREAM_IDLE_RETRY_PROMPT))
    await vi.waitFor(() => {
      const turn = service.stages(created.id).flatMap((stage) => service.stageChatItems(created.id, stage.id)).findLast((item) => item.kind === 'turn')
      expect(turn).toMatchObject({ state: 'completed' })
    })
  })

  it('names completed rounds only after their messages are saved, and preserves manual renaming', async () => {
    const prompts: string[] = []
    service.setTitleNaming('latest')
    service.setTitleGenerator(async (_conversation, prompt) => { prompts.push(prompt); return `主题 ${prompts.length}` })
    const created = await service.create('claude', [])
    await service.send(created.id, 'Refactor the parser')
    await settle()
    expect(prompts[0]).toContain('Refactor the parser')
    expect(prompts[0]).toContain('echo: Refactor the parser')
    expect(service.get(created.id)).toMatchObject({ title: '主题 1', titleLocked: false })
    await service.send(created.id, 'Check the API')
    await settle()
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('Check the API')
    expect(prompts[1]).not.toContain('Refactor the parser')
    service.rename(created.id, '我的会话')
    await service.send(created.id, 'One more change')
    await settle()
    expect(prompts).toHaveLength(2)
    expect(service.get(created.id)).toMatchObject({ title: '我的会话', titleLocked: true })
  })

  it('shows a Claude chat\'s suggested next message while it is idle, as long as the settings want one', async () => {
    service.setPromptSuggestions(true)
    const echo = daemon.reply
    daemon.reply = (sessionId, text) => {
      echo(sessionId, text)
      daemon.emit(sessionId, { type: 'prompt_suggestion', suggestion: 'run the tests', uuid: 'u-1', session_id: 's-1' })
    }
    const created = await service.create('claude', [])
    expect(daemon.writes.map((write) => write.frame)).toContainEqual(expect.objectContaining({ request: { subtype: 'initialize', perTaskStopAffordance: true, promptSuggestions: true } }))

    await service.send(created.id, 'Fix the parser')
    await settle()
    expect(service.get(created.id).chat).toEqual({ turn: 'idle', suggestion: 'run the tests' })

    service.setPromptSuggestions(false)
    expect(service.get(created.id).chat).toEqual({ turn: 'idle' })
    expect(daemon.writes.map((write) => write.frame)).toContainEqual(expect.objectContaining({ request: { subtype: 'set_prompt_suggestions_paused', paused: true } }))
  })

  it('stops a chat agent only once it has exited, forcing it when it will not go', async () => {
    const created = await service.create('claude', [])
    const sessionId = created.sessionId!
    await service.stop(created.id)
    expect(daemon.killed).toEqual([{ sessionId, force: false }])
    expect(daemon.released).toContain(sessionId)
    expect(service.get(created.id).sessionId).toBeNull()
  })

  it('hands off with the handoff prompt and the user\'s note as the first message, keeping only the note as said', async () => {
    const created = await codexOpens(service.create('codex', []))
    await service.stop(created.id)
    const handed = await service.handoff(created.id, 'claude', 'watch the tests', false)
    const [first] = daemon.written(handed.sessionId!).filter((frame) => JSON.stringify(frame).includes('"type":"user"'))
    expect(JSON.stringify(first)).toContain('请先阅读 Antumi 移交文件')
    expect(JSON.stringify(first)).toContain('watch the tests')
    await settle()
    expect(service.messages(created.id).filter((message) => message.role === 'user').map((message) => message.text)).toEqual(['watch the tests'])
    expect(service.get(created.id).title).not.toContain('Antumi')
  })

  it.each(['Look at these screenshots', ''])('attaches images to the first handoff message with note %j', async (note) => {
    const created = await codexOpens(service.create('codex', []))
    const first = await attachmentsAt(root).put(pngBytes(4, 3))
    const second = await attachmentsAt(root).put(pngBytes(8, 6))
    const handed = await service.handoff(created.id, 'claude', note, true, undefined, { images: [first.id, second.id, first.id] })
    await settle()
    expect(daemon.written(handed.sessionId!).at(-1)).toMatchObject({ message: { content: [
      { type: 'image' }, { type: 'image' }, { type: 'text', text: expect.stringContaining('请先阅读 Antumi 移交文件') }
    ] } })
    const users = service.chatPage(handed.id).items.filter((item) => item.kind === 'user')
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({ images: [{ id: first.id, width: 4, height: 3 }, { id: second.id, width: 8, height: 6 }] })
    const said = service.messages(handed.id).filter((message) => message.role === 'user').map((message) => message.text)
    expect(said).toEqual([note ? `${note}\n\n（附了 2 张图片）` : '（附了 2 张图片）'])
  })

  it('rejects missing handoff images before stopping the current agent', async () => {
    const created = await service.create('claude', [])
    await expect(service.handoff(created.id, 'codex', 'look', true, undefined, { images: [`${'a'.repeat(64)}.png`] })).rejects.toMatchObject({ reason: 'attachment-not-found' })
    expect(service.get(created.id)).toMatchObject({ agent: 'claude', sessionId: created.sessionId })
    expect(daemon.killed).toHaveLength(0)
    expect(daemon.spawns).toHaveLength(1)
  })

  it('opens a conversation on an issue at once, preparing, and starts it on the brief once the issue is in', async () => {
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/issues/D-1' }
    const opened = await service.openInvestigation('claude', [], undefined, { permissionMode: 'plan' }, { source, title: 'Login fails' })
    expect(opened).toMatchObject({ title: 'Login fails', titleLocked: true, source, sessionId: null, preparing: { step: 'issue', error: null }, chatOptions: { permissionMode: 'plan' } })
    expect(service.investigations('demo', 'default')).toEqual(new Map([['D-1', opened.id]]))
    expect(service.investigations('demo', 'other').size).toBe(0)
    // Nothing starts its agent before the issue does.
    await expect(service.send(opened.id, 'hello')).rejects.toMatchObject({ reason: 'conversation-preparing' })
    await expect(service.continue(opened.id)).rejects.toMatchObject({ reason: 'conversation-preparing' })
    service.setPreparing(opened.id, 'images')
    expect(service.get(opened.id).preparing).toEqual({ step: 'images', error: null })

    const started = await service.beginInvestigation(opened.id, { title: 'Login fails on Safari', brief: '# 待分析的事项\nthe brief', readable: [] }, '分析 Demo D-1：Login fails')
    expect(started).toMatchObject({ title: 'Login fails on Safari', sessionId: expect.any(String) })
    expect(started.source).toEqual({ ...source, title: 'Login fails on Safari' })
    expect(service.rename(opened.id, 'My investigation').source?.title).toBe('Login fails on Safari')
    expect(started.preparing).toBeUndefined()
    expect(handoffFile(started.sessionId!)).toBe('# 待分析的事项\nthe brief')
    await settle()
    expect(service.messages(opened.id).filter((message) => message.role === 'user').map((message) => message.text)).toEqual(['分析 Demo D-1：Login fails'])
  })

  it('persists automatic investigation identity at creation and reuses its opening reference', async () => {
    const id = randomUUID()
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/D-1' }
    service.setAutomaticInvestigation({ owns: (candidate) => candidate === id, takeover: () => {} })
    const opened = await service.openInvestigation('claude', [], false, { permissionMode: 'plan' }, { source, title: 'Crash', automaticId: id })
    expect(opened).toMatchObject({ id, autoInvestigationId: id, source: { key: 'D-1' } })
    const again = await service.openInvestigation('claude', [], false, { permissionMode: 'plan' }, { source, title: 'Crash', automaticId: id })
    expect(again.id).toBe(id)
    expect(store.list()).toHaveLength(1)
    const started = await service.beginInvestigation(id, { title: 'Crash', brief: '# Issue', readable: [] }, 'Find the cause', undefined, [], `auto-investigate:${id}`)
    expect(service.sentRef(id, `auto-investigate:${id}`, 0)).toBe(true)
    expect(JSON.stringify(daemon.written(started.sessionId!))).toContain('Find the cause')
    expect(daemon.spawns[0]?.args).toContain('plan')
    expect(daemon.spawns[0]?.args).not.toContain('--allow-dangerously-skip-permissions')
  })

  it('starts in the selected bypass mode when retrying an unstarted legacy investigation', async () => {
    const id = randomUUID()
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/D-1' }
    const issue = { source, title: 'Crash', automaticId: id }
    await service.openInvestigation('claude', [], false, { permissionMode: 'plan', readOnly: true }, issue)
    const retried = await service.openInvestigation('claude', [], true, { permissionMode: 'bypass', readOnly: false }, issue)
    expect(retried.id).toBe(id)
    expect(retried.workspaceReadOnly).toBeFalsy()
    await service.beginInvestigation(id, { title: 'Crash', brief: '# Issue', readable: [] }, 'Find the cause')
    expect(daemon.spawns[0]?.args).toContain('--allow-dangerously-skip-permissions')
    expect(daemon.spawns[0]?.args).toContain('bypassPermissions')
  })

  it('starts a hub run as a saved agent on its instructions and the source\'s note both, and retries it as the agent is now', async () => {
    const id = randomUUID()
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/D-1' }
    const issue = { source, title: 'Crash', automaticId: id }
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Triage', agent: 'claude', capability: 'develop', instructions: 'Always name the failing module.', archivedAt: null, createdAt: 1, updatedAt: 1 })
    service.setAutomaticInvestigation({ owns: (candidate) => candidate === id, takeover: () => {} })
    await service.openInvestigation('claude', [], false, { permissionMode: 'plan', profile }, issue)
    expect(service.get(id).profile).toMatchObject({ id: profile.id, instructions: 'Always name the failing module.' })
    // Tried again before it started: as the agent is saved now, or as none once it is not named.
    const edited = { ...profile, instructions: 'Always name the failing file.' }
    await service.openInvestigation('claude', [], false, { permissionMode: 'plan', profile: edited }, issue)
    expect(service.get(id).profile?.instructions).toBe('Always name the failing file.')
    await service.openInvestigation('claude', [], false, { permissionMode: 'plan' }, issue)
    expect(service.get(id).profile).toBeFalsy()
    await service.openInvestigation('claude', [], false, { permissionMode: 'plan', profile: edited }, issue)
    const started = await service.beginInvestigation(id, { title: 'Crash', brief: '# Issue', readable: [] }, 'Check related tests', undefined, [], `auto-investigate:${id}`)
    expect(JSON.stringify(daemon.spawns[0]?.args)).toContain('Always name the failing file.')
    expect(JSON.stringify(daemon.written(started.sessionId!))).toContain('Check related tests')
  })

  it('answers what an automatic coordinator asks while it owns the run, reads only, and asks the user once handed over', async () => {
    const id = randomUUID()
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/D-1' }
    let owned = true
    service.setAutomaticInvestigation({ owns: () => owned, takeover: () => {}, unattended: (candidate) => owned && candidate === id ? { mode: 'acceptEdits', permission: 'ask', reads: 'only' } : null })
    await service.openInvestigation('claude', [], false, { permissionMode: 'ask', readOnly: true }, { source, title: 'Crash', automaticId: id })
    const { sessionId } = await service.beginInvestigation(id, { title: 'Crash', brief: '# Issue', readable: [] }, 'Find the cause', undefined, [], `auto-investigate:${id}`)
    // The command reaches Antumi first in the assistant's tool call, then in the request about it.
    const ask = (requestId: string, command: string) => {
      daemon.emit(sessionId!, { type: 'assistant', message: { id: `m-${requestId}`, model: 'claude-sonnet-5', content: [{ type: 'tool_use', id: `toolu_${requestId}`, name: 'Bash', input: { command } }] } })
      daemon.emit(sessionId!, { type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command }, tool_use_id: `toolu_${requestId}` } })
    }
    const approval = (requestId: string) => service.chatPage(id).items.find((item) => item.kind === 'approval' && item.requestId === requestId)
    ask('ask-1', 'gh issue view 26')
    ask('ask-2', 'ls\nrm -rf build')
    await settle()
    expect(approval('ask-1')).toMatchObject({ resolution: 'allowed' })
    expect(approval('ask-2')).toMatchObject({ resolution: 'denied' })
    const refusals = () => daemon.written(sessionId!).filter((frame) => JSON.stringify(frame).includes('已自动拒绝'))
    expect(refusals()).toHaveLength(1)
    expect(service.isUnattended(id)).toBe(true)
    owned = false
    expect(service.isUnattended(id)).toBe(false)
    ask('ask-3', 'gh issue view 26')
    await settle()
    expect(approval('ask-3')).toMatchObject({ resolution: null })
  })

  it('never leaves an automatic analysis with no mode picked waiting: refuses its plan, lets Antumi\'s own tools through', async () => {
    const id = randomUUID()
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/D-1' }
    service.setAutomaticInvestigation({ owns: (candidate) => candidate === id, takeover: () => {}, unattended: (candidate) => candidate === id ? investigationAnswering('claude', undefined, 'plan') : null })
    await service.openInvestigation('claude', [], false, { permissionMode: 'plan', readOnly: false }, { source, title: 'Crash', automaticId: id })
    const { sessionId } = await service.beginInvestigation(id, { title: 'Crash', brief: '# Issue', readable: [] }, 'Find the cause', undefined, [], `auto-investigate:${id}`)
    const ask = (requestId: string, tool: string, input: Record<string, unknown>) => {
      daemon.emit(sessionId!, { type: 'assistant', message: { id: `m-${requestId}`, model: 'claude-sonnet-5', content: [{ type: 'tool_use', id: `toolu_${requestId}`, name: tool, input }] } })
      daemon.emit(sessionId!, { type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: `toolu_${requestId}` } })
    }
    const approval = (requestId: string) => service.chatPage(id).items.find((item) => item.kind === 'approval' && item.requestId === requestId)
    ask('plan', 'ExitPlanMode', { plan: '# Fix the crash' })
    ask('task', 'mcp__antumi__source_task_create', { title: 'Fix the crash' })
    ask('memory', 'mcp__antumi__memory_save', { text: 'The API crashes on empty input' })
    ask('edit', 'Edit', { file_path: '/project/a.ts', old_string: 'a', new_string: 'b' })
    await settle()
    expect(approval('plan')).toMatchObject({ resolution: 'denied' })
    expect(approval('task')).toMatchObject({ resolution: 'allowed' })
    expect(approval('memory')).toMatchObject({ resolution: 'allowed' })
    expect(approval('edit')).toMatchObject({ resolution: 'denied' })
    expect(daemon.written(sessionId!).some((frame) => JSON.stringify(frame).includes(READ_ONLY_PLAN_DENIAL))).toBe(true)
    expect(service.get(id).chatOptions?.permissionMode).toBe('plan')
  })

  it('uses a reconciled empty Agent process for an automatic opening that never left core', async () => {
    const id = randomUUID()
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/D-1' }
    service.setAutomaticInvestigation({ owns: (candidate) => candidate === id, takeover: () => {} })
    const empty = await service.create('claude', [], false, { permissionMode: 'plan' }, null, id)
    // The checkpoint after spawn/attach, before the opening instruction was sent.
    store.setSource(id, source)
    const checkpoint = new DatabaseSync(path.join(root, 'antumi.db'))
    checkpoint.prepare('UPDATE conversations SET auto_investigation_id=? WHERE id=?').run(id, id)
    checkpoint.close()
    expect(daemon.spawns).toHaveLength(1)
    expect(service.sourceDeliveryReceipt(id, `auto-investigate:${id}`, 'uncertain')).toBeNull()
    const started = await service.beginInvestigation(id, { title: 'Crash', brief: '# Recovered context', readable: [] }, 'Investigate', undefined, [], `auto-investigate:${id}`)
    expect(started.sessionId).toBe(empty.sessionId)
    expect(daemon.spawns).toHaveLength(1)
    expect(service.sentRef(id, `auto-investigate:${id}`, 0)).toBe(true)
  })

  it('attaches user images to the investigation instruction alongside its issue handoff', async () => {
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-1', url: 'https://demo.test/issues/D-1' }
    const image = await attachmentsAt(root).put(pngBytes(4, 3))
    const opened = await service.openInvestigation('claude', [], undefined, {}, { source, title: 'Crash' })
    const started = await service.beginInvestigation(opened.id, { title: 'Crash', brief: '# Issue context', readable: [] }, '看这张图', undefined, [image.id, image.id])
    await settle()
    expect(daemon.written(started.sessionId!).at(-1)).toMatchObject({ message: { content: [{ type: 'image' }, { type: 'text', text: expect.stringContaining('看这张图') }] } })
    expect(handoffFile(started.sessionId!)).toBe('# Issue context')
    expect(service.chatPage(started.id).items.filter((item) => item.kind === 'user')).toMatchObject([{ images: [{ id: image.id, width: 4, height: 3 }], text: expect.stringContaining('看这张图') }])
  })

  it('keeps an issue conversation preparing with what went wrong, and one a restart cut off', async () => {
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: 'https://demo.test/issues/D-2' }
    const opened = await service.openInvestigation('claude', [], undefined, {}, { source, title: 'Crash' })
    service.setPreparing(opened.id, 'issue', { reason: 'source-request-failed', message: 'fetch failed' })
    expect(service.get(opened.id).preparing).toEqual({ step: 'issue', error: 'fetch failed', reason: 'source-request-failed' })
    await expect(service.send(opened.id, 'hello')).rejects.toMatchObject({ reason: 'conversation-preparing' })

    // One that started is not preparing, whatever happens after.
    const other = await service.openInvestigation('claude', [], undefined, {}, { source: { ...source, key: 'D-3' }, title: 'Other' })
    const started = await service.beginInvestigation(other.id, { title: 'Other', brief: 'brief', readable: [] }, 'note')
    await service.stop(started.id)
    // A new service knows nothing of the fetch: an issue and no stage reads as cut off.
    const restarted = serve()
    expect(restarted.get(opened.id).preparing).toMatchObject({ step: 'issue', reason: 'investigation-interrupted' })
    expect(restarted.get(other.id).preparing).toBeUndefined()
  })

  it('gives whoever watches issue comments the issue conversations alone, as the list has them', async () => {
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: 'https://demo.test/issues/D-2' }
    const preparing = await service.openInvestigation('claude', [], undefined, {}, { source, title: 'Crash' })
    const other = await service.openInvestigation('claude', [], undefined, {}, { source: { ...source, key: 'D-3' }, title: 'Other' })
    const started = await service.beginInvestigation(other.id, { title: 'Other', brief: 'brief', readable: [] }, 'note')
    await service.stop(started.id)
    await service.setArchived(started.id, true)
    await service.create('claude', [])
    // One whose issue no longer reads is no issue's conversation.
    const unreadable = await service.create('claude', [])
    const database = new DatabaseSync(path.join(root, 'antumi.db'))
    database.prepare('UPDATE conversations SET source=? WHERE id=?').run('{"provider":1}', unreadable.id)
    database.close()

    const issues = service.issueConversations()
    expect(issues).toEqual(service.list().filter((each) => each.source).map((each) => ({ id: each.id, source: each.source, archivedAt: each.archivedAt, ...(each.preparing ? { preparing: each.preparing } : {}) })))
    expect(issues.find((each) => each.id === preparing.id)).toEqual({ id: preparing.id, source: { ...source, title: 'Crash' }, archivedAt: null, preparing: { step: 'issue', error: null } })
    expect(issues.find((each) => each.id === other.id)).toMatchObject({ source: { key: 'D-3' }, archivedAt: expect.any(Number) })
    expect(issues).toHaveLength(2)
  })

  it('keeps nothing as said for a handoff without a note', async () => {
    const created = await codexOpens(service.create('codex', []))
    await service.stop(created.id)
    await service.handoff(created.id, 'claude', '', false)
    await settle()
    expect(service.messages(created.id).filter((message) => message.role === 'user')).toEqual([])
    expect(service.get(created.id).title).toBe('新会话')
  })

  it('runs Codex through app-server and binds the thread it opens', async () => {
    // A host Codex Desktop must not decide what this launch runs.
    vi.stubEnv('LOCALAPPDATA', path.join(root, 'no-codex-desktop'))
    const created = await codexOpens(service.create('codex', []))
    expect(daemon.spawns[0]).toMatchObject({ command: 'codex', args: ['app-server'] })
    expect(daemon.written('pipe-1').find((frame) => JSON.stringify(frame).includes('thread/start')))
      .toMatchObject({ params: { approvalPolicy: 'on-request', sandbox: 'workspace-write' } })
    expect(service.stages(created.id)[0]?.providerSessionId).toBe('thread-1')
  })

  it('answers one Codex question at a time while running and idle, preserving the others on replay', async () => {
    const created = await codexOpens(service.create('codex', []))
    const sessionId = created.sessionId!
    daemon.reply = () => {}
    await service.send(created.id, 'release it')
    await settle()
    daemon.emit(sessionId, { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    const asked = (id: string, title: string) => ({
      method: 'item/completed',
      params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', id, text: `${title}\n- 可以\n- 先不要`, delivery: 'async', questions: [{ title, options: ['可以', '先不要'] }] } }
    })
    daemon.emit(sessionId, asked('call_1', '可以提交吗？'))
    expect(service.get(created.id).chat).toMatchObject({ turn: 'running', request: { requestId: 'async:call_1', kind: 'question', title: '可以提交吗？', open: 1, async: true } })

    daemon.emit(sessionId, asked('call_2', '可以推送吗？'))
    await service.respond(created.id, 'async:call_2', { decision: 'allow', answers: { q1: ['可以'] } })
    expect(daemon.written(sessionId).at(-1)).toMatchObject({ method: 'turn/steer', params: { input: [{ type: 'text', text: '可以推送吗？\n→ 可以' }], expectedTurnId: 'turn-1' } })
    expect(service.get(created.id).chat?.request).toMatchObject({ requestId: 'async:call_1', open: 1 })

    daemon.emit(sessionId, asked('call_3', '可以发布吗？'))
    daemon.emit(sessionId, { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } })
    expect(service.get(created.id).chat).toMatchObject({ turn: 'idle', request: { requestId: 'async:call_1', async: true } })
    await service.respond(created.id, 'async:call_3', { decision: 'allow', answers: { q1: ['可以'] } })
    expect(daemon.written(sessionId).at(-1)).toMatchObject({ method: 'turn/start', params: { input: [{ type: 'text', text: '可以发布吗？\n→ 可以' }] } })
    expect(service.get(created.id).chat?.request).toMatchObject({ requestId: 'async:call_1', open: 1 })

    service = serve()
    await service.reconcile((await daemon.request('list', {})).sessions)
    expect(service.get(created.id).chat?.request).toMatchObject({ requestId: 'async:call_1', open: 1 })
    daemon.emit(sessionId, { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-2' } } })
    await service.respond(created.id, 'async:call_1', { decision: 'allow', answers: { q1: ['可以'] } })
    expect(daemon.written(sessionId).at(-1)).toMatchObject({ method: 'turn/steer', params: { input: [{ type: 'text', text: '可以提交吗？\n→ 可以' }], expectedTurnId: 'turn-2' } })
    expect(service.get(created.id).chat?.request).toBeUndefined()
  })

  it.each(['idle timeout', 'process exit'])('keeps Codex questions in passing in sync with the %s', async (scenario) => {
    const updates: ChatItem[] = []
    service = serve((event) => {
      if (event.type === 'chatItems') updates.push(...event.items)
    })
    const chat = await codexOpens(service.create('codex', []))
    const sessionId = chat.sessionId!
    const { id: stageId } = service.stages(chat.id)[0]!
    await service.send(chat.id, 'prepare the release')
    const turn = { threadId: 'thread-1', turnId: 'turn-1' }
    daemon.emit(sessionId, { method: 'turn/started', params: { ...turn, turn: { id: turn.turnId } } })
    daemon.emit(sessionId, { method: 'item/completed', params: { ...turn, item: {
      type: 'agentMessage', id: 'call_1', text: '可以提交吗？', delivery: 'async', questions: [{ title: '可以提交吗？' }]
    } } })
    daemon.emit(sessionId, { method: 'turn/completed', params: { ...turn, turn: { id: turn.turnId, status: 'completed' } } })
    const requestId = 'async:call_1'
    const question = () => updates.findLast((item) => item.kind === 'question' && item.requestId === requestId)
    expect(question()).toMatchObject({ stageId, resolution: null })
    expect(service.get(chat.id).chat).toMatchObject({ turn: 'idle', request: { requestId, async: true } })

    if (scenario === 'idle timeout') {
      await service.releaseIdle(Date.now() + 31 * 60_000)
      expect(service.get(chat.id).sessionId).toBe(sessionId)
      await service.respond(chat.id, requestId, { decision: 'allow', answers: { q1: ['可以'] } })
      expect(question()).toMatchObject({ stageId, resolution: 'answered' })
      expect(daemon.written(sessionId).at(-1)).toMatchObject({ method: 'turn/start', params: { input: [{ type: 'text', text: '可以提交吗？\n→ 可以' }] } })
    } else {
      daemon.exit(sessionId, 0)
      expect(question()).toMatchObject({ stageId, resolution: 'cancelled' })
      await codexOpens(service.continue(chat.id))
      expect(service.get(chat.id).chat?.request).toBeUndefined()
    }
  })

  it('drops a chat stage that fails to start, leaving nothing to resume', async () => {
    daemon.answerInit = false
    daemon.reply = () => {}
    const creating = service.create('claude', [])
    while (!daemon.sessions.get('pipe-1')) await settle()
    daemon.sessions.get('pipe-1')!.stderr = 'Not logged in'
    daemon.exit('pipe-1', 1)
    await expect(creating).rejects.toMatchObject({ reason: 'chat-start-failed' })
    const [conversation] = service.list()
    expect(service.stages(conversation!.id)).toEqual([])
    expect(conversation?.sessionId).toBeNull()
  })

  it('remembers a switched option for the next start, and bypass only when allowed', async () => {
    const created = await service.create('claude', [])
    await service.setOption(created.id, 'permissionMode', 'plan')
    expect(daemon.written(created.sessionId!).at(-1)).toMatchObject({ request: { subtype: 'set_permission_mode', mode: 'plan' } })
    await expect(service.setOption(created.id, 'permissionMode', 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await service.stop(created.id)
    await service.continue(created.id, true)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan', '--allow-dangerously-skip-permissions']))
  })

  it('remembers the mode the stage was left in, as approving a plan leaves it', async () => {
    const created = await service.create('claude', [])
    await service.setOption(created.id, 'permissionMode', 'plan')
    await settle()
    // Carrying out the plan with edits accepted: Claude reports the switch itself.
    daemon.emit(created.sessionId!, { type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' })
    await settle()
    await service.stop(created.id)
    await service.continue(created.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']))
  })

  it('starts a new chat in the permission mode picked for it, one the agent has', async () => {
    const created = await service.create('claude', [], false, { permissionMode: 'plan' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan']))
    expect(service.get(created.id).chatOptions?.permissionMode).toBe('plan')
    await expect(service.create('claude', [], false, { permissionMode: 'readOnly' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.list()).toHaveLength(1)
  })

  it('switches a project\'s branch while the agent is idle, counting changes from there and telling the agent next', async () => {
    const repo = path.join(root, 'app')
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('branch', 'feature')
    git('checkout', '-q', 'feature')
    git('commit', '-q', '--allow-empty', '-m', 'feature work')
    git('checkout', '-q', 'main')
    const created = await service.create('claude', [repo])
    const [project] = created.projectPaths
    await settle()

    const options = await service.branchOptions(created.id)
    expect(options).toMatchObject([{ path: project, git: true, branch: 'main', sharedWith: [] }])
    expect(options[0]?.refs.sort()).toEqual(['refs/heads/feature', 'refs/heads/main'])
    await service.switchBranch(created.id, project!, 'refs/heads/feature')
    expect(git('symbolic-ref', '--short', 'HEAD')).toBe('feature')
    // The feature branch's own commit is not the conversation's doing.
    expect((await service.changes(created.id))[0]?.commits).toEqual([])
    await service.createBranch(created.id, project!, 'fix/login')

    await service.send(created.id, 'Carry on')
    await settle()
    expect(service.messages(created.id).map((message) => message.text)[0])
      .toBe('（我切换了分支：app 现在在分支 fix/login。文件已经变了，需要时请重新读。）\n\nCarry on')
    // The title is the user's own words.
    expect(service.get(created.id).title).toBe('Carry on')
    await service.send(created.id, 'And then')
    await settle()
    expect(service.messages(created.id).filter((message) => message.role === 'user').map((message) => message.text)[1]).toBe('And then')
    await expect(service.switchBranch(created.id, root, 'refs/heads/main')).rejects.toMatchObject({ reason: 'repo-not-found' })
  })

  it('marks what its agent starts as the conversation\'s, to find a server the agent outlives', async () => {
    const created = await service.create('claude', [])
    expect(parseProcessOwner(daemon.spawns.at(-1)?.env?.[PROCESS_OWNER_ENV] ?? ''))
      .toEqual({ kind: 'conversation', id: created.id, stageId: service.stages(created.id)[0]!.id })
  })

  it.skipIf(process.platform === 'win32')('starts its agent on core\'s PATH, which a daemon started earlier may lack', async () => {
    await service.create('claude', [])
    expect(daemon.spawns.at(-1)?.env?.PATH).toBe(process.env.PATH)
  })

  it('offers a new chat the models the agent listed last, after a restart too, and starts with one picked', async () => {
    const created = await service.create('claude', [])
    const ids = async () => (await service.chatCatalog('claude'))?.models.map((model) => model.id)
    expect(await ids()).toEqual(['sonnet', 'haiku'])
    await service.stop(created.id)
    service = serve()
    expect(await ids()).toEqual(['sonnet', 'haiku'])
    await service.create('claude', [], false, { model: 'haiku' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'haiku']))
    // An effort alone goes with the default model, Sonnet here.
    await service.create('claude', [], false, { effort: 'high' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--effort', 'high']))
    await expect(service.create('claude', [], false, { model: 'opus' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.create('claude', [], false, { model: 'haiku', effort: 'low' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
  })

  it('uses a complete Antigravity catalog across restarts and live updates, and starts with its saved model and effort', async () => {
    const catalog = { models: [
      { id: 'flash', label: 'Flash', description: null, efforts: ['low', 'medium', 'high'], isDefault: true },
      { id: 'neon', label: 'Neon', description: null, efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: false }
    ] }
    const config = (model: string) => ({ configOptions: [
      { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
      { id: 'model', name: 'Model', category: 'model', currentValue: model, options: catalog.models.map((entry) => ({ value: entry.id, name: entry.label })) },
      { id: 'thinking_level', name: 'Thinking Level', category: 'thought_level', currentValue: 'low', options: (catalog.models.find((entry) => entry.id === model)?.efforts ?? []).map((value) => ({ value, name: value })) }
    ] })
    const init = { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] }
    const recorded = store.create('antigravity', root, [root], randomUUID(), {})
    const stage = store.startStage(recorded.id, 'antigravity', 'recorded', 0)
    ChatLog.of(path.join(root, 'sessions'), recorded.id, stage.id).append([
      { dir: 'out', at: 0, frame: { id: 'antigravity-init', method: 'initialize' } },
      { dir: 'in', at: 1, frame: { id: 'antigravity-init', result: init } },
      { dir: 'out', at: 2, frame: { id: 'antigravity-auth', method: 'authenticate' } },
      { dir: 'in', at: 3, frame: { id: 'antigravity-auth', result: {} } },
      { dir: 'out', at: 4, frame: { id: 'antigravity-session', method: 'session/new' } },
      { dir: 'in', at: 5, frame: { id: 'antigravity-session', result: { sessionId: 'recorded', ...config('flash') } } }
    ])
    expect(service.stageChatItems(recorded.id, stage.id).findLast((item) => item.kind === 'state')?.models[1]?.efforts).toEqual([])
    const probe = vi.spyOn(antigravity, 'catalog').mockResolvedValue(catalog)
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
    try {
      expect(await service.chatCatalog('antigravity')).toMatchObject(catalog)
      expect(probe).toHaveBeenCalledTimes(1)
      service = serve()
      expect(await service.chatCatalog('antigravity')).toMatchObject(catalog)
      expect(probe).toHaveBeenCalledTimes(2)
      await expect(service.validateStartOptions('antigravity', { model: 'neon', effort: 'xhigh' })).resolves.toBeUndefined()
      const sessionId = `pipe-${daemon.spawns.length + 1}`
      const creating = service.create('antigravity', [], false, { model: 'neon', effort: 'xhigh' })
      const answer = async (id: string, result: unknown) => {
        await vi.waitFor(() => expect(daemon.written(sessionId)).toEqual(expect.arrayContaining([expect.objectContaining({ id })])))
        daemon.emit(sessionId, { id, result })
      }
      await answer('antigravity-init', init)
      await answer('antigravity-auth', {})
      await answer('antigravity-session', { sessionId: 'live', ...config('flash') })
      await answer('antigravity-initial-model', config('neon'))
      await answer('antigravity-initial-effort', {})
      const created = await creating
      expect(service.configuration(created.id)).toMatchObject({ model: 'neon', effort: 'xhigh' })
      expect(await service.chatCatalog('antigravity')).toMatchObject(catalog)
      expect(probe).toHaveBeenCalledTimes(2)
      const live = service.stageChatItems(created.id, service.stages(created.id).at(-1)!.id).findLast((item) => item.kind === 'state')
      expect(live?.models.find((model) => model.isDefault)?.id).toBe('neon')
      expect(service.messages(created.id)).toEqual([])
      await service.stop(created.id)
    } finally { probe.mockRestore(); prepare.mockRestore() }
  })

  it('rejects an isolated launch on an old daemon without leaving a stage behind', async () => {
    const created = await service.create('antigravity', [], false, { deferStart: true })
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({ unsetEnv: ['GOOGLE_API_KEY'] })
    daemon.features = []
    try {
      await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'daemon-outdated' })
      expect(daemon.spawns).toHaveLength(0)
      expect(daemon.ptySpawns).toHaveLength(0)
      expect(service.stages(created.id)).toHaveLength(0)
      expect(service.get(created.id)).toMatchObject({ sessionId: null, starting: false })
    } finally { prepare.mockRestore() }
  })

  it('keeps the previous Codex session claimed when a stop times out', async () => {
    const created = await codexOpens(service.create('codex', []))
    const old = created.sessionId!
    const methods = () => daemon.writes.flatMap(({ sessionId, frame }) => {
      const method = typeof frame === 'object' && frame !== null ? Reflect.get(frame, 'method') : null
      return method ? [sessionId + ':' + method] : []
    })
    const trace = async (action: string, result: unknown = null) => {
      if (!process.env.ANTUMI_SESSION_FIXTURE_TRACE) return
      const snapshots = (await daemon.request('list', {})).sessions
      console.info('session fixture', JSON.stringify({
        action, result, coreSessionId: service.get(created.id).sessionId,
        attach: await Promise.all(snapshots.map(async ({ sessionId }) => {
          const { exited } = await daemon.request('attach', { sessionId })
          return { sessionId, exited }
        })),
        spawns: daemon.spawns.length, methods: methods(), writes: methods().filter((method) => method.endsWith('turn/start')).length
      }))
    }

    try {
      // A finished turn leaves the Codex app-server alive between messages.
      await service.send(created.id, 'Reply only with ANTUMI_FIXTURE', [], false, false, 'before')
      daemon.emit(old, { id: 'antumi-turn-1', result: { turn: { id: 'turn-1' } } })
      daemon.emit(old, { method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })
      await expect(service.continue(created.id)).resolves.toMatchObject({ sessionId: old })
      await trace('continue: idle between turns')
      expect(daemon.spawns).toHaveLength(1)

      // A core reconnect opens the previously attached live agent and writes no prompt.
      service = serve()
      await service.reconcile((await daemon.request('list', {})).sessions)
      await expect(service.continue(created.id)).resolves.toMatchObject({ sessionId: old })
      await trace('reconcile then continue')
      expect(methods().filter((method) => method.endsWith('turn/start'))).toEqual([old + ':turn/start'])
      expect(daemon.spawns).toHaveLength(1)

      daemon.exitOnKill = false
      vi.useFakeTimers()
      const stop = service.stop(created.id).then(() => 'resolved', (error: Rejection) => error.reason)
      await vi.advanceTimersByTimeAsync(10_000)
      const stopped = await stop
      vi.useRealTimers()
      await trace('stop without exit event', stopped)
      expect(stopped).toBe('chat-stop-timeout')
      expect(service.get(created.id).sessionId).toBe(old)
      await expect(daemon.request('attach', { sessionId: old })).resolves.toMatchObject({ exited: false })
      expect(service.stages(created.id)).toHaveLength(1)
      expect(daemon.spawns).toHaveLength(1)

      service = serve()
      await service.reconcile((await daemon.request('list', {})).sessions)
      await trace('reconcile after stop timed out')
      expect(service.get(created.id).sessionId).toBe(old)
      expect(daemon.spawns).toHaveLength(1)

      daemon.exit(old, 0)
      await trace('old process exits')
      const resumed = await codexOpens(service.continue(created.id))
      const replacement = resumed.sessionId!
      expect(replacement).not.toBe(old)
      expect(methods()).toContain(replacement + ':thread/resume')
      await service.send(created.id, 'Reply only with ANTUMI_RESUMED', [], false, false, 'after')
      await trace('continue opens replacement then sends once')
      expect(methods().filter((method) => method.endsWith('turn/start'))).toEqual([old + ':turn/start', replacement + ':turn/start'])
    } finally {
      vi.useRealTimers()
      for (const sessionId of daemon.sessions.keys()) daemon.exit(sessionId, 0)
      await settle()
    }
  })

  it('waits for the Codex task chat to exit before resuming with changed projects', async () => {
    const extra = path.join(root, 'extra')
    mkdirSync(extra)
    const taskService = new TaskService(tasks, projects, path.join(root, 'worktrees'), () => {}, attachmentsAt(root), service)
    const task = taskService.create({ title: 'Task fixture', agent: 'codex', repos: [root] })
    const chat = await codexOpens(service.startForTask({ ...task, agent: 'codex' }, {
      cwd: root, extraDirs: [], planOnly: true, session: 'new'
    }))
    const old = chat.sessionId!
    const dispatches = () => daemon.writes.filter(({ frame }) => JSON.stringify(frame).includes('"method":"turn/start"')).map(({ sessionId }) => sessionId)
    const trace = async (action: string, sessionId: string) => {
      if (!process.env.ANTUMI_SESSION_FIXTURE_TRACE) return
      const { exited } = await daemon.request('attach', { sessionId })
      console.info('task session fixture', JSON.stringify({
        action, coreSessionId: service.get(chat.id).sessionId, attach: { sessionId, exited }, dispatches: dispatches(), spawns: daemon.spawns.length
      }))
    }
    try {
      await taskService.resumeChat(task.id)
      await trace('tasks.resumeChat on idle process', old)
      expect(service.get(chat.id).sessionId).toBe(old)
      expect(daemon.spawns).toHaveLength(1)

      taskService.update({ id: task.id, repos: [root, extra] })
      daemon.exitOnKill = false
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const rejected = expect(taskService.resumeChat(task.id)).rejects.toMatchObject({ reason: 'chat-stop-timeout' })
      await vi.waitFor(() => expect(daemon.killed).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(8_000)
      await rejected
      vi.useRealTimers()
      await trace('tasks.resumeChat stopped waiting for exit', old)
      expect(service.get(chat.id)).toMatchObject({ sessionId: old, projectPaths: [realpathSync(root)] })
      expect(daemon.spawns).toHaveLength(1)
      expect(dispatches()).toEqual([])

      daemon.exit(old, 0)
      await trace('task agent exits', old)
      await codexOpens(taskService.resumeChat(task.id))
      const resumed = service.get(chat.id)
      expect(resumed.projectPaths).toEqual([realpathSync(root), realpathSync(extra)])
      expect(daemon.written(resumed.sessionId!).some((frame) => JSON.stringify(frame).includes('"method":"thread/resume"'))).toBe(true)
      taskService.checkChatSend(task.id, resumed)
      await service.send(chat.id, 'Reply only with ANTUMI_TASK_FIXTURE', [], false, false, 'task-send')
      await trace('tasks.resumeChat opens replacement and sends once', resumed.sessionId!)
      expect(dispatches()).toEqual([resumed.sessionId])
    } finally {
      vi.useRealTimers()
      for (const sessionId of daemon.sessions.keys()) daemon.exit(sessionId, 0)
      await settle()
    }
  })

  it('shares the stop sequence and keeps the session attached without confirmation', async () => {
    const created = await service.create('claude', [])
    daemon.exitOnKill = false
    try {
      vi.useFakeTimers()
      const stops = [service.stop(created.id), service.stop(created.id)].map((stop) =>
        expect(stop).rejects.toMatchObject({ reason: 'chat-stop-timeout' }))
      await vi.advanceTimersByTimeAsync(60_000)
      await Promise.all(stops)
      expect(service.get(created.id).sessionId).toBe(created.sessionId)
      expect(daemon.killed).toEqual([{ sessionId: created.sessionId, force: false }, { sessionId: created.sessionId, force: true }])
    } finally {
      vi.useRealTimers()
      daemon.exit(created.sessionId!, 143)
    }
  })

  it.each([
    ['stop first', 'exit'], ['cancel first', 'exit'],
    ['stop first', 'timeout'], ['cancel first', 'timeout']
  ])('shares an ACP stop sequence (%s, %s)', async (order, outcome) => {
    const backend = vi.spyOn(antigravity, 'resolveBackend').mockResolvedValue('agy-cli')
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
    const open = async <T,>(starting: Promise<T>, pipe: string): Promise<T> => {
      const answer = async (id: string, result: unknown) => {
        await vi.waitFor(() => expect(daemon.written(pipe)).toContainEqual(expect.objectContaining({ id })))
        daemon.emit(pipe, { id, result })
      }
      await answer('antigravity-init', { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [{ id: 'oauth-personal' }] })
      await answer('antigravity-auth', {})
      await answer('antigravity-session', { sessionId: 'live-agy', configOptions: [
        { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'plan', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] }
      ] })
      return starting
    }
    const old = 'pipe-1'
    const taskService = new TaskService(tasks, projects, path.join(root, 'worktrees'), () => {}, attachmentsAt(root), service)
    const task = taskService.create({ title: 'Stop fixture', agent: 'antigravity', repos: [root] })
    const created = await open(service.startForTask({ ...task, agent: 'antigravity' }, {
      cwd: root, extraDirs: [], planOnly: false, session: 'new'
    }), old)
    daemon.exitOnKill = false
    await service.send(created.id, 'fixture turn')
    await service.send(created.id, 'fixture queued', [], true, false, 'queued-before-stop')
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const cancel = () => service.interrupt(created.id)
      const stop = () => service.stop(created.id)
      const first = order === 'stop first' ? stop() : cancel()
      const firstResult = Promise.allSettled([first])
      await vi.advanceTimersByTimeAsync(0)
      const second = order === 'stop first' ? cancel() : stop()
      const strict = service.stopForTask(task.id)
      const secondResult = Promise.allSettled([second, strict])
      await vi.advanceTimersByTimeAsync(3_001)
      await expect(service.send(created.id, 'fixture blocked')).rejects.toMatchObject({ reason: 'chat-busy' })
      daemon.emit(old, { id: 'antigravity-prompt-1', result: { stopReason: 'end_turn' } })
      const count = () => daemon.written(old).filter((frame) => JSON.stringify(frame).includes('"method":"session/prompt"')).length
      expect(count()).toBe(1)
      if (outcome === 'exit') {
        daemon.exit(old, 143)
        await vi.advanceTimersByTimeAsync(0)
      } else await vi.advanceTimersByTimeAsync(8_000)
      expect(vi.getTimerCount()).toBe(0)
      const stopResult = order === 'stop first' ? (await firstResult)[0] : (await secondResult)[0]
      expect(stopResult).toMatchObject(outcome === 'exit' ? { status: 'fulfilled' } : { status: 'rejected', reason: { reason: 'chat-stop-timeout' } })
      const cancelResult = order === 'stop first' ? (await secondResult)[0] : (await firstResult)[0]
      expect(cancelResult).toMatchObject({ status: 'fulfilled' })
      expect(daemon.killed).toEqual(outcome === 'exit' ? [{ sessionId: old, force: false }]
        : [{ sessionId: old, force: false }, { sessionId: old, force: true }])
      expect(service.get(created.id).sessionId).toBe(outcome === 'exit' ? null : old)
      expect((await secondResult)[1]).toMatchObject(outcome === 'exit' ? { status: 'fulfilled' } : { status: 'rejected', reason: { reason: 'chat-stop-timeout' } })
      expect(service.stages(created.id)).toHaveLength(1)
      expect(daemon.spawns).toHaveLength(1)
      if (outcome === 'timeout') daemon.exit(old, 137)
      vi.useRealTimers()
      const resumed = await open(service.startForTask({ ...task, agent: 'antigravity' }, {
        cwd: root, extraDirs: [], planOnly: false, session: 'resume'
      }), 'pipe-2')
      service.handleExit(old, 143)
      expect(service.get(created.id).sessionId).toBe(resumed.sessionId)
      expect([...daemon.sessions].filter(([, session]) => session.exitCode === null).map(([id]) => id)).toEqual([resumed.sessionId])
      await service.send(created.id, 'fixture replacement')
      expect(daemon.written(resumed.sessionId!).filter((frame) => JSON.stringify(frame).includes('"method":"session/prompt"'))).toHaveLength(1)
    } finally {
      vi.useRealTimers()
      for (const session of daemon.sessions.keys()) daemon.exit(session, 137)
      backend.mockRestore()
      prepare.mockRestore()
    }
  })

  it('does not leave agy-cli bypass or spawn a replacement without confirmed exit', async () => {
    const resolveBackend = vi.spyOn(antigravity, 'resolveBackend').mockResolvedValue('agy-cli')
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
    const sessionId = 'pipe-1'
    try {
      const creating = service.create('antigravity', [], true, { permissionMode: 'bypass' })
      const answer = async (id: string, result: unknown) => {
        await vi.waitFor(() => expect(daemon.written(sessionId)).toContainEqual(expect.objectContaining({ id })))
        daemon.emit(sessionId, { id, result })
      }
      await answer('antigravity-init', { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [{ id: 'oauth-personal' }] })
      await answer('antigravity-auth', {})
      await answer('antigravity-session', { sessionId: 'live-agy', configOptions: [
        { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] }
      ] })
      const created = await creating
      expect(daemon.spawns[0]?.args).toContain('--dangerously-skip-permissions')
      expect(store.chatOptions(created.id).permissionMode).toBe('bypass')
      daemon.exitOnKill = false
      vi.useFakeTimers()
      const switched = expect(service.setOption(created.id, 'permissionMode', 'ask')).rejects.toMatchObject({ reason: 'chat-stop-timeout' })
      await vi.advanceTimersByTimeAsync(60_000)
      await switched
      expect(daemon.spawns).toHaveLength(1)
      expect(service.get(created.id).sessionId).toBe(sessionId)
      expect(store.chatOptions(created.id).permissionMode).toBe('bypass')
    } finally {
      vi.useRealTimers()
      daemon.exit(sessionId, 143)
      prepare.mockRestore()
      resolveBackend.mockRestore()
    }
  })

  it('restarts agy-cli with and without --dangerously-skip-permissions when entering or leaving bypass while preserving backend, account, model and effort', async () => {
    const agyOptions = [
      { value: 'default', name: 'Default' },
      { value: 'accept-edits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' }
    ]
    const opened = (model = 'gemini-4-neon', effort = 'high') => ({
      sessionId: 'live-agy',
      configOptions: [
        { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: agyOptions },
        { id: 'model', name: 'Model', category: 'model', currentValue: model, options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }] },
        { id: 'thinking_level', name: 'Thinking Level', category: 'thought_level', currentValue: effort, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }
      ]
    })
    const init = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [{ id: 'oauth-personal' }] }
    let globalBackend: 'agy-cli' | 'managed-acp' = 'agy-cli'
    let activeAccountId = 'acct-a'
    const launchedAccounts: Array<string | undefined> = []
    const resolveBackend = vi.spyOn(antigravity, 'resolveBackend').mockImplementation(async () => globalBackend)
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
    service.setAccounts({
      activeOf: () => activeAccountId,
      exists: (_agent, id) => id === 'acct-a' || id === 'acct-b' || id === 'default',
      launch: async (_agent, picked) => {
        const id = picked ?? activeAccountId
        launchedAccounts.push(id)
        return { id, env: { GEMINI_HOME: path.join(root, id) } }
      }
    })
    const handshake = async (pipeId: string, expectMethod: 'session/new' | 'session/resume', model = 'gemini-4-neon', effort = 'high') => {
      const answer = async (id: string, result: unknown) => {
        await vi.waitFor(() => expect(daemon.written(pipeId)).toEqual(expect.arrayContaining([expect.objectContaining({ id })])))
        daemon.emit(pipeId, { id, result })
      }
      await answer('antigravity-init', init)
      await answer('antigravity-auth', {})
      await vi.waitFor(() => expect(daemon.written(pipeId)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'antigravity-session', method: expectMethod })])))
      daemon.emit(pipeId, { id: 'antigravity-session', result: opened(model, effort) })
    }
    try {
      const p1 = `pipe-${daemon.spawns.length + 1}`
      const creating = service.create('antigravity', [], true, { permissionMode: 'ask' })
      await handshake(p1, 'session/new')
      const created = await creating
      expect(daemon.spawns.at(-1)?.args).not.toContain('--dangerously-skip-permissions')
      expect(service.stages(created.id).at(-1)).toMatchObject({ backend: 'agy-cli', account: 'acct-a' })
      expect(service.stageChatItems(created.id, service.stages(created.id).at(-1)!.id).findLast((item) => item.kind === 'state')).toMatchObject({
        permissionMode: 'ask',
        permissionModes: ['ask', 'acceptEdits', 'auto', 'plan', 'bypass'],
        model: 'gemini-4-neon',
        effort: 'high'
      })

      // Even if global runtime AND global active account change while running, entering bypass
      // stays on agy-cli + acct-a + gemini-4-neon/high and resumes via session/resume with no handoff.
      globalBackend = 'managed-acp'
      activeAccountId = 'acct-b'
      const p2 = `pipe-${daemon.spawns.length + 1}`
      const entering = service.setOption(created.id, 'permissionMode', 'bypass')
      await handshake(p2, 'session/resume')
      await entering
      expect(daemon.spawns.at(-1)?.args).toContain('--dangerously-skip-permissions')
      expect(service.stages(created.id).at(-1)).toMatchObject({ backend: 'agy-cli', account: 'acct-a', providerSessionId: 'live-agy' })
      expect(launchedAccounts.at(-1)).toBe('acct-a')
      expect(service.stageChatItems(created.id, service.stages(created.id).at(-1)!.id).findLast((item) => item.kind === 'state')).toMatchObject({
        permissionMode: 'bypass',
        model: 'gemini-4-neon',
        effort: 'high'
      })

      // Leave bypass back to ask: stops bypass process, restarts WITHOUT flag on same backend/account/model/effort.
      const p3 = `pipe-${daemon.spawns.length + 1}`
      const leaving = service.setOption(created.id, 'permissionMode', 'ask')
      await handshake(p3, 'session/resume')
      await leaving
      expect(daemon.spawns.at(-1)?.args).not.toContain('--dangerously-skip-permissions')
      expect(service.stages(created.id).at(-1)).toMatchObject({ backend: 'agy-cli', account: 'acct-a', providerSessionId: 'live-agy' })
      expect(launchedAccounts.at(-1)).toBe('acct-a')
      expect(service.stageChatItems(created.id, service.stages(created.id).at(-1)!.id).findLast((item) => item.kind === 'state')?.permissionMode).toBe('ask')

      // Reopening a stopped existing agy-cli conversation on the same account after global runtime
      // switched to managed-acp still resumes agy-cli via session/resume (no cross-backend handoff).
      activeAccountId = 'acct-a'
      await service.stop(created.id)
      const p4 = `pipe-${daemon.spawns.length + 1}`
      const resuming = service.continue(created.id, true)
      await handshake(p4, 'session/resume')
      await resuming
      expect(service.stages(created.id).at(-1)).toMatchObject({ backend: 'agy-cli', account: 'acct-a', providerSessionId: 'live-agy' })
      await service.stop(created.id)

      // When the original backend is unavailable, reopening fails with a clear error rather than
      // silently falling back to managed-acp or triggering a handoff.
      prepare.mockRejectedValueOnce(new Rejection('antigravity-agy-missing', '未检测到支持 ACP 的 agy CLI'))
      await expect(service.continue(created.id, true)).rejects.toMatchObject({ reason: 'antigravity-agy-missing' })

      // A brand-new conversation follows the new global runtime setting (managed-acp).
      const p5 = `pipe-${daemon.spawns.length + 1}`
      const freshManaged = service.create('antigravity', [], true, { permissionMode: 'ask' })
      await handshake(p5, 'session/new', 'gemini-3.8-flash', 'low')
      const managedConv = await freshManaged
      expect(service.stages(managedConv.id).at(-1)?.backend).toBe('managed-acp')
      await service.stop(managedConv.id)

      // Switching model via optionsFromState and chooseForNextStart preserves account binding.
      globalBackend = 'agy-cli'
      const p6 = `pipe-${daemon.spawns.length + 1}`
      const creatingWithAcct = service.create('antigravity', [], false, { permissionMode: 'ask', account: 'acct-a' })
      await handshake(p6, 'session/new')
      const withAcct = await creatingWithAcct
      expect(service.stageChatItems(withAcct.id, service.stages(withAcct.id).at(-1)!.id).findLast((item) => item.kind === 'state')?.permissionModes).toEqual(['ask', 'acceptEdits', 'auto', 'plan'])
      await expect(service.setOption(withAcct.id, 'permissionMode', 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      const switchingModel = service.setOption(withAcct.id, 'model', 'gemini-3.8-flash')
      await vi.waitFor(() => expect(daemon.written(p6)).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'session/set_config_option', params: expect.objectContaining({ configId: 'model', value: 'gemini-3.8-flash' }) })])))
      const reqId = daemon.written(p6).flatMap((frame) => {
        if (typeof frame !== 'object' || frame === null || !('method' in frame) || frame.method !== 'session/set_config_option' || !('id' in frame)) return []
        return [frame.id]
      }).at(-1)
      daemon.emit(p6, { id: reqId, result: opened('gemini-3.8-flash', 'low') })
      await switchingModel
      expect(store.chatOptions(withAcct.id).antigravity).toEqual({ account: 'acct-a', model: 'gemini-3.8-flash', effort: 'low' })
      await service.stop(withAcct.id)
      await service.setOption(withAcct.id, 'model', 'gemini-4-neon')
      expect(store.chatOptions(withAcct.id).antigravity).toEqual({ account: 'acct-a', model: 'gemini-4-neon', effort: 'low' })
    } finally { resolveBackend.mockRestore(); prepare.mockRestore() }
  })

  it('guards agy-cli cross-agent handoff return by account isolation and falls back to session/load when valid session resume asks for it', async () => {
    const agyOptions = [
      { value: 'default', name: 'Default' },
      { value: 'accept-edits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' }
    ]
    const opened = (sessionId: string) => ({
      sessionId,
      configOptions: [
        { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: agyOptions },
        { id: 'model', name: 'Model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }] }
      ]
    })
    const init = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, authMethods: [{ id: 'oauth-personal' }] }
    const resolveBackend = vi.spyOn(antigravity, 'resolveBackend').mockResolvedValue('agy-cli')
    const catalog = vi.spyOn(antigravity, 'catalog').mockResolvedValue({
      models: [
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon', description: null, efforts: ['low', 'high'], isDefault: true },
        { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', description: null, efforts: ['low', 'high'], isDefault: false }
      ]
    })
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
    let activeAccountId = 'acct-a'
    service.setAccounts({
      activeOf: () => activeAccountId,
      exists: (_agent, id) => id === 'acct-a' || id === 'default',
      launch: async (_agent, picked) => {
        const id = picked ?? activeAccountId
        return { id, env: id === 'default' ? null : { GEMINI_HOME: path.join(root, id) } }
      }
    })
    const answerFrame = async (pipeId: string, id: string, frame: Record<string, unknown>) => {
      await vi.waitFor(() => expect(daemon.written(pipeId)).toEqual(expect.arrayContaining([expect.objectContaining({ id })])))
      daemon.emit(pipeId, { id, ...frame })
    }
    try {
      // 1. Start Antigravity on agy-cli with acct-a -> session 'agy-sess-a'.
      const p1 = `pipe-${daemon.spawns.length + 1}`
      const creating = service.create('antigravity', [], true, { permissionMode: 'ask', account: 'acct-a' })
      await answerFrame(p1, 'antigravity-init', { result: init })
      await answerFrame(p1, 'antigravity-auth', { result: {} })
      await answerFrame(p1, 'antigravity-session', { result: opened('agy-sess-a') })
      const conv = await creating
      await service.stop(conv.id)
      // Simulate an intervening Codex stage recorded on the conversation.
      const codexStage = store.startStage(conv.id, 'codex', 'codex-thread-1', 0)
      store.addMessage({ conversationId: conv.id, stageId: codexStage.id, role: 'user', agent: 'codex', text: 'hi codex', eventKey: 'chat:1:user', complete: true })
      store.addMessage({ conversationId: conv.id, stageId: codexStage.id, role: 'assistant', agent: 'codex', text: 'hi back', eventKey: 'chat:1:assistant', complete: true })
      store.endStage(codexStage.id, 0)
      store.update(conv.id, { agent: 'codex', sessionId: null })

      // 2. Hand off back to Antigravity on the SAME account (acct-a) with a model choice:
      //    pickModel must keep account='acct-a', and session/resume error falls back to session/load on 'agy-sess-a'.
      const p2 = `pipe-${daemon.spawns.length + 1}`
      const returningSame = service.handoff(conv.id, 'antigravity', 'back to agy', false, true, { model: 'gemini-4-neon' })
      await answerFrame(p2, 'antigravity-init', { result: init })
      await answerFrame(p2, 'antigravity-auth', { result: {} })
      await vi.waitFor(() => expect(daemon.written(p2)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'antigravity-session', method: 'session/resume', params: expect.objectContaining({ sessionId: 'agy-sess-a' }) })])))
      daemon.emit(p2, { id: 'antigravity-session', error: { code: -32603, message: 'Failed to read session; retry, or load it with session/load' } })
      await vi.waitFor(() => expect(daemon.written(p2)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'antigravity-session-load', method: 'session/load', params: expect.objectContaining({ sessionId: 'agy-sess-a' }) })])))
      daemon.emit(p2, { id: 'antigravity-session-load', result: opened('agy-sess-a') })
      await vi.waitFor(() => expect(daemon.written(p2)).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'session/prompt' })])))
      await returningSame
      expect(store.chatOptions(conv.id).antigravity?.account).toBe('acct-a')
      expect(service.stages(conv.id).at(-1)).toMatchObject({ agent: 'antigravity', backend: 'agy-cli', account: 'acct-a', providerSessionId: 'agy-sess-a' })
      await service.stop(conv.id)

      // 3. Switch account to 'default' (isolated agy-cli directory without 'agy-sess-a'), then hand off back from Codex:
      //    must NOT try to session/resume 'agy-sess-a' in default's folder; opens clean session/new instead.
      store.setChatOptions(conv.id, { antigravity: { account: 'default' } })
      store.update(conv.id, { agent: 'codex', sessionId: null })
      const p3 = `pipe-${daemon.spawns.length + 1}`
      const returningOther = service.handoff(conv.id, 'antigravity', 'switch account return', false, true)
      await answerFrame(p3, 'antigravity-init', { result: init })
      await answerFrame(p3, 'antigravity-auth', { result: {} })
      await vi.waitFor(() => expect(daemon.written(p3)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'antigravity-session', method: 'session/new' })])))
      daemon.emit(p3, { id: 'antigravity-session', result: opened('agy-sess-default') })
      await vi.waitFor(() => expect(daemon.written(p3)).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'session/prompt' })])))
      await returningOther
      expect(service.stages(conv.id).at(-1)).toMatchObject({ agent: 'antigravity', backend: 'agy-cli', account: 'default', providerSessionId: 'agy-sess-default' })
      await service.stop(conv.id)
    } finally { resolveBackend.mockRestore(); catalog.mockRestore(); prepare.mockRestore() }
  })

  it.each([
    ['stop', false],
    ['interrupt', false],
    ['stop', true]
  ] as const)('can %s Antigravity while it waits for OAuth (authorization races: %s)', async (action, racing) => {
    const other = await service.create('claude', [])
    const created = await service.create('antigravity', [], false, { deferStart: true })
    const sessionId = `pipe-${daemon.spawns.length + 1}`
    const next = `pipe-${daemon.spawns.length + 2}`
    if (!antigravity.launch) throw new Error('missing Antigravity launch')
    const prepare = vi.spyOn(antigravity.launch, 'prepare').mockResolvedValue({})
    const starting = service.continue(created.id).catch((error: unknown) => error)
    const waitFor = (method: string, pipe = sessionId) =>
      vi.waitFor(() => expect(daemon.written(pipe)).toContainEqual(expect.objectContaining({ method })))
    const session = (id: string) => ({ sessionId: id, configOptions: [
      { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] }
    ] })
    try {
      await waitFor('initialize')
      const init = { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] }
      daemon.emit(sessionId, { id: 'antigravity-init', result: init })
      await waitFor('authenticate')
      expect(service.get(created.id)).toMatchObject({ starting: true, sessionId })
      daemon.exitOnKill = !racing
      const stopping = Promise.allSettled([service[action](created.id), service.stop(created.id)])
      if (racing) {
        await vi.waitFor(() => expect(daemon.killed).toHaveLength(1))
        daemon.emit(sessionId, { id: 'antigravity-auth', result: {} })
        await waitFor('session/new')
        daemon.emit(sessionId, { id: 'antigravity-session', result: session('racing') })
        await settle()
        expect(service.get(created.id)).toMatchObject({ starting: true, sessionId })
        daemon.exit(sessionId, 143)
      }
      const results = await stopping
      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
      expect(await starting).toMatchObject({ reason: 'chat-start-cancelled' })
      expect(daemon.killed).toEqual([{ sessionId, force: false }])
      if (!racing) expect(daemon.written(sessionId)).not.toContainEqual(expect.objectContaining({ method: 'session/new' }))
      expect(daemon.written(sessionId)).not.toContainEqual(expect.objectContaining({ method: 'session/prompt' }))
      expect(service.get(created.id)).toMatchObject({ starting: false, sessionId: null })
      expect(service.stages(created.id)).toEqual([])
      expect(service.get(other.id).sessionId).toBe(other.sessionId)

      const retrying = service.continue(created.id).catch((error: unknown) => error)
      await waitFor('initialize', next)
      daemon.emit(next, { id: 'antigravity-init', result: init })
      await waitFor('authenticate', next)
      daemon.emit(next, { id: 'antigravity-auth', result: {} })
      await waitFor('session/new', next)
      daemon.emit(next, { id: 'antigravity-session', result: session('after-retry') })
      expect(await retrying).toMatchObject({ starting: false, sessionId: next })
    } finally {
      daemon.exit(sessionId, 143)
      daemon.exit(next, 143)
      await starting
      prepare.mockRestore()
    }
  })

  it('says why an agent listed no models, until it lists some', async () => {
    const catalog = vi.spyOn(dsh, 'catalog')
    try {
      catalog.mockRejectedValueOnce(new Rejection('dsh-runtime-install-failed', 'no pnpm'))
      expect(await service.chatCatalog('dsh')).toBeNull()
      expect(service.chatCatalogProblem('dsh')).toEqual({ reason: 'dsh-runtime-install-failed', message: 'no pnpm' })
      catalog.mockRejectedValueOnce(new Rejection('chat-catalog-exited', 'Error: boom', 'dsh --profile antumi\nexit code 1'))
      expect(await service.chatCatalog('dsh', undefined, true)).toBeNull()
      expect(service.chatCatalogProblem('dsh')).toEqual({ reason: 'chat-catalog-exited', message: 'Error: boom', detail: 'dsh --profile antumi\nexit code 1' })
      catalog.mockResolvedValueOnce({ models: [{ id: 'flash', label: 'Flash', description: null, efforts: [], isDefault: true }] })
      expect((await service.chatCatalog('dsh'))?.models.map((model) => model.id)).toEqual(['flash'])
      expect(service.chatCatalogProblem('dsh')).toBeNull()
    } finally { catalog.mockRestore() }
  })

  it('checks the current native model catalog on request instead of reusing a known list', async () => {
    const model = (id: string) => ({ id, label: id, description: null, efforts: [], isDefault: true })
    const catalog = vi.spyOn(dsh, 'catalog')
      .mockResolvedValueOnce({ models: [model('old')] })
      .mockResolvedValueOnce({ models: [model('current')] })
      .mockRejectedValueOnce(new Rejection('dsh-runtime-install-failed', 'no pnpm'))
    try {
      expect(await service.chatCatalog('dsh')).toMatchObject({ models: [model('old')], source: 'probe' })
      expect(await service.chatCatalog('dsh')).toMatchObject({ models: [model('old')], source: 'probe' })
      expect(await service.chatCatalog('dsh', undefined, true)).toMatchObject({ models: [model('current')], source: 'probe' })
      expect(await service.chatCatalog('dsh')).toMatchObject({ models: [model('current')], source: 'probe' })
      expect(await service.chatCatalog('dsh', undefined, true)).toBeNull()
      expect(service.chatCatalogProblem('dsh')).toEqual({ reason: 'dsh-runtime-install-failed', message: 'no pnpm' })
      expect(catalog).toHaveBeenCalledTimes(3)
    } finally { catalog.mockRestore() }
  })

  it('does not let an older catalog probe replace the refreshed status', async () => {
    let rejectOld = (_error: Error): void => {}
    const old = new Promise<null>((_resolve, reject) => { rejectOld = reject })
    const fresh = { models: [{ id: 'current', label: 'Current', description: null, efforts: [], isDefault: true }] }
    const catalog = vi.spyOn(dsh, 'catalog').mockReturnValueOnce(old).mockResolvedValueOnce(fresh)
    try {
      const pending = service.chatCatalog('dsh')
      expect(await service.chatCatalog('dsh', undefined, true)).toMatchObject(fresh)
      rejectOld(new Rejection('dsh-runtime-install-failed', 'old failure'))
      expect(await pending).toBeNull()
      expect(service.chatCatalogProblem('dsh')).toBeNull()
      expect(await service.chatCatalog('dsh')).toMatchObject(fresh)
    } finally { catalog.mockRestore() }
  })

  it('keeps a speed tier a Codex model lists, for the conversation’s next start', async () => {
    const tiers = [{ id: 'priority', name: 'Fast', description: '' }]
    const sol = { id: 'gpt-6.2-sol', label: 'Sol', description: null, efforts: ['low'], isDefault: true, serviceTiers: tiers }
    const mini = { id: 'gpt-mini', label: 'Mini', description: null, efforts: [], isDefault: false, serviceTiers: [] }
    const old = { id: 'gpt-old', label: 'Old', description: null, efforts: [], isDefault: false }
    codex.catalog = vi.fn().mockResolvedValue({ models: [sol, mini, old] })
    try {
      const created = await service.create('codex', [], undefined, { serviceTier: 'priority', deferStart: true })
      expect(service.get(created.id).chatOptions).toMatchObject({ serviceTier: 'priority' })
      await expect(service.create('codex', [], undefined, { serviceTier: 'ultra', deferStart: true })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await expect(service.create('gemini', [], undefined, { serviceTier: 'priority', deferStart: true })).rejects.toMatchObject({ reason: 'invalid-params' })

      await service.setOption(created.id, 'serviceTier', 'default')
      expect(service.get(created.id).chatOptions).toMatchObject({ serviceTier: 'default' })
      await expect(service.setOption(created.id, 'serviceTier', 'ultra')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await service.setOption(created.id, 'serviceTier', 'priority')
      // A model with only Standard keeps that; one with no tiers keeps none, which would not start.
      await service.setOption(created.id, 'model', 'gpt-mini')
      expect(service.get(created.id).chatOptions).toMatchObject({ model: 'gpt-mini', serviceTier: 'default' })
      await service.setOption(created.id, 'model', 'gpt-old')
      expect(service.get(created.id).chatOptions).not.toHaveProperty('serviceTier')

      // Claude Code lists fast mode as its own tier, never Codex's.
      const plain = await service.create('claude', [], undefined, { deferStart: true })
      await expect(service.setOption(plain.id, 'serviceTier', 'priority')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    } finally { delete codex.catalog }
  })

  it('lists Codex models again for another active account', async () => {
    const listed = (id: string) => ({ models: [{ id, label: id, description: null, efforts: [], isDefault: true, serviceTiers: [] }] })
    let active = 'default'
    service.setAccounts({ launch: async () => null, activeOf: () => active, exists: () => true })
    const catalog = vi.fn().mockResolvedValueOnce(listed('first')).mockResolvedValueOnce(listed('second'))
    codex.catalog = catalog
    try {
      expect((await service.chatCatalog('codex'))?.models[0]?.id).toBe('first')
      expect((await service.chatCatalog('codex'))?.models[0]?.id).toBe('first')
      active = 'work'
      expect((await service.chatCatalog('codex'))?.models[0]?.id).toBe('second')
      expect(catalog).toHaveBeenCalledTimes(2)
    } finally { delete codex.catalog }
  })

  it('re-probes the whole OpenCode catalog when local config files change at runtime or after a restart', async () => {
    const model = (id: string) => ({ id, label: id, description: null, efforts: [], isDefault: false })
    const envKeys = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const xdgConfig = path.join(root, 'xdg-config')
    const xdgData = path.join(root, 'xdg-data')
    const configDir = path.join(xdgConfig, 'opencode')
    const dataDir = path.join(xdgData, 'opencode')
    const configFile = path.join(configDir, 'opencode.jsonc')
    const authFile = path.join(dataDir, 'auth.json')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    process.env.XDG_CONFIG_HOME = xdgConfig
    process.env.XDG_DATA_HOME = xdgData
    delete process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG

    const recordStage = (models: readonly string[]) => {
      const conversation = store.create('opencode', root, [root], randomUUID(), {})
      const stage = store.startStage(conversation.id, 'opencode', 'ses_hist', 0)
      const configOptions = [
        { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
        { id: 'model', name: 'Model', category: 'model', currentValue: models[0], options: models.map((value) => ({ value, name: value })) }
      ]
      ChatLog.of(path.join(root, 'sessions'), conversation.id, stage.id).append([
        { dir: 'out', at: 0, frame: { id: 'opencode-init', method: 'initialize' } },
        { dir: 'in', at: 1, frame: { id: 'opencode-init', result: { protocolVersion: 1, authMethods: [{ id: 'opencode-login' }] } } },
        { dir: 'out', at: 2, frame: { id: 'opencode-auth', method: 'authenticate' } },
        { dir: 'in', at: 3, frame: { id: 'opencode-auth', result: {} } },
        { dir: 'out', at: 4, frame: { id: 'opencode-session', method: 'session/new' } },
        { dir: 'in', at: 5, frame: { id: 'opencode-session', result: { sessionId: 'ses_hist', configOptions } } }
      ])
      return stage
    }

    const probe = vi.spyOn(opencode, 'catalog')
    try {
      // Write a config file older than the recorded stage. The stage lists levels only for the
      // model it ran, so after a restart the whole catalog is asked for even with config unchanged.
      writeFileSync(configFile, '// initial\n{"provider":{}}')
      const stage = recordStage(['local/old-model'])
      const beforeStage = new Date(stage.startedAt - 10_000)
      utimesSync(configFile, beforeStage, beforeStage)

      service = serve()
      probe.mockResolvedValueOnce({ models: [model('local/old-model')] })
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old-model'])
      expect(probe).toHaveBeenCalledTimes(1)
      // Repeated reads with unchanged config stay on the cached entry.
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old-model'])
      expect(probe).toHaveBeenCalledTimes(1)

      // Unrelated auth.json writes do not invalidate OpenCode 2's model catalog cache.
      writeFileSync(authFile, '{"openai":{"type":"oauth"}}')
      const afterAuth = new Date(stage.startedAt + 2_000)
      utimesSync(authFile, afterAuth, afterAuth)
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old-model'])
      expect(probe).toHaveBeenCalledTimes(1)

      // Editing opencode.jsonc at runtime invalidates the memory cache and re-probes; subsequent reads stay cached.
      probe.mockResolvedValueOnce({ models: [model('local/old-model'), model('local/new-model')] })
      writeFileSync(configFile, '// added model\n{"provider":{"local":{"models":{"new-model":{}}}}}')
      const afterStage = new Date(stage.startedAt + 5_000)
      utimesSync(configFile, afterStage, afterStage)
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old-model', 'local/new-model'])
      expect(probe).toHaveBeenCalledTimes(2)
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old-model', 'local/new-model'])
      expect(probe).toHaveBeenCalledTimes(2)

      // Restarting Antumi asks the CLI again rather than reading a partial stage snapshot.
      service = serve()
      probe.mockResolvedValueOnce({ models: [model('local/old-model'), model('local/new-model')] })
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old-model', 'local/new-model'])
      expect(probe).toHaveBeenCalledTimes(3)

      // Same-millisecond mtime (mtime === stage.startedAt) is kept as a config edit, not missed.
      const sameMs = new Date(stage.startedAt)
      utimesSync(configFile, sameMs, sameMs)
      service = serve()
      probe.mockResolvedValueOnce({ models: [model('local/same-ms')] })
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/same-ms'])
      expect(probe).toHaveBeenCalledTimes(4)

      // Removing config files still allows an explicit refresh at runtime.
      rmSync(configFile)
      probe.mockResolvedValueOnce({ models: [model('local/after-refresh')] })
      expect((await service.chatCatalog('opencode', undefined, true))?.models.map((each) => each.id)).toEqual(['local/after-refresh'])
      expect(probe).toHaveBeenCalledTimes(5)

      // With no config file at all, a restart probes instead of reading the partial stage snapshot.
      mkdirSync(path.join(configDir, 'opencode.json'))
      service = serve()
      probe.mockResolvedValueOnce({ models: [model('local/no-config')] })
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/no-config'])
      expect(probe).toHaveBeenCalledTimes(6)
    } finally {
      probe.mockRestore()
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })

  it('deduplicates concurrent OpenCode probes, keeps explicit refresh isolated, and does not cache probe failures', async () => {
    const model = (id: string) => ({ id, label: id, description: null, efforts: [], isDefault: false })
    const envKeys = ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const xdgConfig = path.join(root, 'xdg-concurrent-config')
    mkdirSync(path.join(xdgConfig, 'opencode'), { recursive: true })
    const configFile = path.join(xdgConfig, 'opencode', 'opencode.jsonc')
    writeFileSync(configFile, '{}')
    process.env.XDG_CONFIG_HOME = xdgConfig
    delete process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG

    const probe = vi.spyOn(opencode, 'catalog')
    try {
      // Concurrent callers share one probe while in flight, even when config mtime is in the same millisecond.
      let resolveFirst = (_value: { models: ReturnType<typeof model>[] } | null): void => {}
      const first = new Promise<{ models: ReturnType<typeof model>[] } | null>((resolve) => { resolveFirst = resolve })
      probe.mockReturnValueOnce(first)
      const a = service.chatCatalog('opencode')
      const b = service.chatCatalog('opencode')
      const catalog1 = { models: [model('local/shared')] }
      resolveFirst(catalog1)
      expect(await Promise.all([a, b])).toMatchObject([catalog1, catalog1])
      expect(probe).toHaveBeenCalledTimes(1)

      // Failed probe records the problem and is not stuck in cache.
      writeFileSync(configFile, '{"v":2}')
      const edit1 = new Date(Date.now() + 5_000)
      utimesSync(configFile, edit1, edit1)
      probe.mockRejectedValueOnce(new Rejection('opencode-cli-missing', 'missing opencode'))
      expect(await service.chatCatalog('opencode')).toBeNull()
      expect(service.chatCatalogProblem('opencode')).toEqual({ reason: 'opencode-cli-missing', message: 'missing opencode' })
      const catalog2 = { models: [model('local/recovered')] }
      probe.mockResolvedValueOnce(catalog2)
      expect(await service.chatCatalog('opencode')).toMatchObject(catalog2)
      expect(service.chatCatalogProblem('opencode')).toBeNull()
      expect(probe).toHaveBeenCalledTimes(3)

      // Explicit refresh is never hijacked by a concurrent non-refresh probe and old rejections do not overwrite fresh state.
      writeFileSync(configFile, '{"v":3}')
      const edit2 = new Date(Date.now() + 10_000)
      utimesSync(configFile, edit2, edit2)
      let rejectStale = (_error: Error): void => {}
      const stale = new Promise<null>((_resolve, reject) => { rejectStale = reject })
      const refreshed = { models: [model('local/refreshed')] }
      probe.mockReturnValueOnce(stale).mockResolvedValueOnce(refreshed)
      const pending = service.chatCatalog('opencode')
      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(4))
      const explicit = service.chatCatalog('opencode', undefined, true)
      expect(await explicit).toMatchObject(refreshed)
      rejectStale(new Rejection('opencode-cli-missing', 'stale error'))
      expect(await pending).toBeNull()
      expect(service.chatCatalogProblem('opencode')).toBeNull()
      expect(await service.chatCatalog('opencode')).toMatchObject(refreshed)
      expect(probe).toHaveBeenCalledTimes(5)
    } finally {
      probe.mockRestore()
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })

  it('prevents an older running OpenCode stage from overwriting a fresher probed catalog and keeps provider catalogs isolated', async () => {
    const model = (id: string) => ({ id, label: id, description: null, efforts: [], isDefault: false })
    const envKeys = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const xdgConfig = path.join(root, 'xdg-stage-config')
    const xdgData = path.join(root, 'xdg-stage-data')
    mkdirSync(path.join(xdgConfig, 'opencode'), { recursive: true })
    mkdirSync(path.join(xdgData, 'opencode'), { recursive: true })
    const configFile = path.join(xdgConfig, 'opencode', 'opencode.jsonc')
    writeFileSync(configFile, '{"v":1}')
    process.env.XDG_CONFIG_HOME = xdgConfig
    process.env.XDG_DATA_HOME = xdgData
    delete process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG

    const credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    const providers = new ModelProviderStore(path.join(root, 'model-providers.json'), credentials)
    await providers.load()
    const savedProvider = await providers.save({
      id: null,
      name: 'Gateway',
      preset: 'custom',
      anthropic: null,
      openai: { responsesUrl: null, chatUrl: 'https://gw.example/v1/chat/completions' },
      models: [{ id: 'gw-1', label: 'GW 1', contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'gw-1',
      smallModel: 'gw-1',
      agents: ['opencode'],
      apiKey: 'secret-key'
    })
    service.setModelProviders(providers)

    const probe = vi.spyOn(opencode, 'catalog')
    if (!opencode.launch) throw new Error('missing OpenCode launch')
    const prepare = vi.spyOn(opencode.launch, 'prepare').mockResolvedValue({})
    const ready = vi.spyOn(opencode.launch, 'ready').mockResolvedValue()
    try {
      const oldTime = new Date(Date.now() - 10_000)
      utimesSync(configFile, oldTime, oldTime)
      const sessionId = `pipe-${daemon.spawns.length + 1}`
      const creating = service.create('opencode', [])
      const reply = async (id: string, result: unknown) => {
        await vi.waitFor(() => expect(daemon.written(sessionId)).toEqual(expect.arrayContaining([expect.objectContaining({ id })])))
        daemon.emit(sessionId, { id, result })
      }
      const oldOptions = [
        { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
        { id: 'model', name: 'Model', category: 'model', currentValue: 'local/old', options: [{ value: 'local/old', name: 'Old' }] }
      ]
      await reply('opencode-init', { protocolVersion: 1, authMethods: [{ id: 'opencode-login' }] })
      await reply('opencode-auth', {})
      await reply('opencode-session', { sessionId: 'ses_live', configOptions: oldOptions })
      const created = await creating

      // A running stage's snapshot is partial, so the catalog is probed even before a config edit.
      probe.mockResolvedValueOnce({ models: [model('local/old')] })
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old'])
      expect(probe).toHaveBeenCalledTimes(1)

      // Edit config after the stage started: chatCatalog re-probes and gets the new model.
      writeFileSync(configFile, '{"v":2,"models":["old","new"]}')
      const newerTime = new Date(Date.now() + 2_000)
      utimesSync(configFile, newerTime, newerTime)
      probe.mockResolvedValueOnce({ models: [model('local/old'), model('local/new')] })
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old', 'local/new'])
      expect(probe).toHaveBeenCalledTimes(2)

      // Another state update from the older running stage must not overwrite the fresher probed catalog.
      daemon.emit(sessionId, { method: 'session/update', params: { sessionId: 'ses_live', update: { sessionUpdate: 'config_option_update', configOptions: oldOptions } } })
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old', 'local/new'])
      expect(probe).toHaveBeenCalledTimes(2)

      // Model provider catalog stays isolated from OpenCode's native config cache.
      expect((await service.chatCatalog('opencode', savedProvider.id))?.models.map((each) => each.id)).toEqual([`antumi-${savedProvider.id}/gw-1`])
      expect((await service.chatCatalog('opencode'))?.models.map((each) => each.id)).toEqual(['local/old', 'local/new'])
      expect(probe).toHaveBeenCalledTimes(2)
    } finally {
      probe.mockRestore()
      prepare.mockRestore()
      ready.mockRestore()
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })

  it('keeps the levels of every OpenCode model when a new stage reports only its own', async () => {
    const model = (id: string, efforts: string[]) => ({ id, label: id, description: null, efforts, isDefault: false })
    const envKeys = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const xdgConfig = path.join(root, 'xdg-live-config')
    const xdgData = path.join(root, 'xdg-live-data')
    mkdirSync(path.join(xdgConfig, 'opencode'), { recursive: true })
    mkdirSync(path.join(xdgData, 'opencode'), { recursive: true })
    const configFile = path.join(xdgConfig, 'opencode', 'opencode.jsonc')
    writeFileSync(configFile, '{}')
    process.env.XDG_CONFIG_HOME = xdgConfig
    process.env.XDG_DATA_HOME = xdgData
    delete process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG

    const probe = vi.spyOn(opencode, 'catalog')
    if (!opencode.launch) throw new Error('missing OpenCode launch')
    const prepare = vi.spyOn(opencode.launch, 'prepare').mockResolvedValue({})
    const ready = vi.spyOn(opencode.launch, 'ready').mockResolvedValue()
    try {
      const oldTime = new Date(Date.now() - 10_000)
      utimesSync(configFile, oldTime, oldTime)
      const full = { models: [model('local/a', ['low', 'high']), model('local/b', ['low', 'xhigh'])] }
      probe.mockResolvedValue(full)
      expect(await service.chatCatalog('opencode')).toMatchObject(full)

      const sessionId = `pipe-${daemon.spawns.length + 1}`
      const creating = service.create('opencode', [])
      const reply = async (id: string, result: unknown) => {
        await vi.waitFor(() => expect(daemon.written(sessionId)).toEqual(expect.arrayContaining([expect.objectContaining({ id })])))
        daemon.emit(sessionId, { id, result })
      }
      const options = [
        { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
        { id: 'model', name: 'Model', category: 'model', currentValue: 'local/a', options: [{ value: 'local/a', name: 'A' }, { value: 'local/b', name: 'B' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }
      ]
      await reply('opencode-init', { protocolVersion: 1, authMethods: [{ id: 'opencode-login' }] })
      await reply('opencode-auth', {})
      await reply('opencode-session', { sessionId: 'ses_live', configOptions: options })
      const created = await creating

      // The stage ran only local/a and lists no levels for local/b; that must not reach the cache.
      expect((await service.chatCatalog('opencode'))?.models).toEqual(full.models)
      expect(probe).toHaveBeenCalledTimes(1)
      await service.stop(created.id)
    } finally {
      probe.mockRestore()
      prepare.mockRestore()
      ready.mockRestore()
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })

  it('probes the whole OpenCode catalog after restart instead of reusing a partial stage snapshot', async () => {
    const model = (id: string, efforts: string[]) => ({ id, label: id, description: null, efforts, isDefault: false })
    const envKeys = ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const xdgConfig = path.join(root, 'xdg-partial-config')
    const configDir = path.join(xdgConfig, 'opencode')
    mkdirSync(configDir, { recursive: true })
    const configFile = path.join(configDir, 'opencode.jsonc')
    writeFileSync(configFile, '{}')
    process.env.XDG_CONFIG_HOME = xdgConfig
    delete process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG

    const probe = vi.spyOn(opencode, 'catalog')
    try {
      // The stage lists every model, but the levels of only the one it ran: the others must not
      // come back as taking none after a restart.
      const conversation = store.create('opencode', root, [root], randomUUID(), {})
      const stage = store.startStage(conversation.id, 'opencode', 'ses_hist', 0)
      const configOptions = [
        { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
        { id: 'model', name: 'Model', category: 'model', currentValue: 'local/a', options: [{ value: 'local/a', name: 'A' }, { value: 'local/b', name: 'B' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }
      ]
      ChatLog.of(path.join(root, 'sessions'), conversation.id, stage.id).append([
        { dir: 'out', at: 0, frame: { id: 'opencode-init', method: 'initialize' } },
        { dir: 'in', at: 1, frame: { id: 'opencode-init', result: { protocolVersion: 1, authMethods: [{ id: 'opencode-login' }] } } },
        { dir: 'out', at: 2, frame: { id: 'opencode-auth', method: 'authenticate' } },
        { dir: 'in', at: 3, frame: { id: 'opencode-auth', result: {} } },
        { dir: 'out', at: 4, frame: { id: 'opencode-session', method: 'session/new' } },
        { dir: 'in', at: 5, frame: { id: 'opencode-session', result: { sessionId: 'ses_hist', configOptions } } }
      ])
      const beforeStage = new Date(stage.startedAt - 10_000)
      utimesSync(configFile, beforeStage, beforeStage)

      // The config is older than the stage and unchanged, so a stage snapshot would be reused;
      // OpenCode's is partial, so the whole catalog is asked for instead.
      const full = { models: [model('local/a', ['low', 'high']), model('local/b', ['low', 'xhigh'])] }
      probe.mockResolvedValueOnce(full)
      service = serve()
      expect((await service.chatCatalog('opencode'))?.models).toEqual(full.models)
      expect(probe).toHaveBeenCalledTimes(1)
    } finally {
      probe.mockRestore()
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })

  it('takes the next OpenCode model and effort of a stopped chat from the whole catalog', async () => {
    const model = (id: string, efforts: string[]) => ({ id, label: id, description: null, efforts, isDefault: false })
    const envKeys = ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const xdgConfig = path.join(root, 'xdg-next-config')
    mkdirSync(path.join(xdgConfig, 'opencode'), { recursive: true })
    process.env.XDG_CONFIG_HOME = xdgConfig
    delete process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG

    const probe = vi.spyOn(opencode, 'catalog')
    try {
      const created = await service.create('opencode', [], undefined, { deferStart: true })
      const stage = store.startStage(created.id, 'opencode', 'ses_hist', 0)
      const configOptions = [
        { id: 'mode', name: 'Session Mode', category: 'mode', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
        { id: 'model', name: 'Model', category: 'model', currentValue: 'local/a', options: [{ value: 'local/a', name: 'A' }, { value: 'local/b', name: 'B' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }
      ]
      ChatLog.of(path.join(root, 'sessions'), created.id, stage.id).append([
        { dir: 'out', at: 0, frame: { id: 'opencode-init', method: 'initialize' } },
        { dir: 'in', at: 1, frame: { id: 'opencode-init', result: { protocolVersion: 1, authMethods: [{ id: 'opencode-login' }] } } },
        { dir: 'out', at: 2, frame: { id: 'opencode-auth', method: 'authenticate' } },
        { dir: 'in', at: 3, frame: { id: 'opencode-auth', result: {} } },
        { dir: 'out', at: 4, frame: { id: 'opencode-session', method: 'session/new' } },
        { dir: 'in', at: 5, frame: { id: 'opencode-session', result: { sessionId: 'ses_hist', configOptions } } }
      ])
      const full = { models: [model('local/a', ['low', 'high']), model('local/b', ['low', 'xhigh'])] }
      probe.mockResolvedValueOnce(full)

      await service.setOption(created.id, 'model', 'local/b')
      await service.setOption(created.id, 'effort', 'xhigh')
      expect(service.get(created.id).chatOptions).toMatchObject({ model: 'local/b', effort: 'xhigh' })
      expect(probe).toHaveBeenCalledTimes(1)
    } finally {
      probe.mockRestore()
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })

  it('hands off to the model and effort picked, refusing one the agent does not list before stopping anything', async () => {
    const created = await service.create('claude', [])
    const codex = await codexOpens(service.handoff(created.id, 'codex', '', false))
    await expect(service.handoff(created.id, 'claude', '', true, undefined, { model: 'opus' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.get(created.id)).toMatchObject({ agent: 'codex', sessionId: codex.sessionId })
    await service.handoff(created.id, 'claude', '', true, undefined, { model: 'haiku' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'haiku']))
    expect(service.get(created.id).chatOptions).toMatchObject({ model: 'haiku' })
  })

  it('hands off in the permission mode picked, refusing one the agent lacks before stopping anything', async () => {
    const created = await service.create('claude', [])
    await expect(service.handoff(created.id, 'codex', '', true, undefined, { permissionMode: 'auto' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.get(created.id)).toMatchObject({ agent: 'claude', sessionId: created.sessionId })
    const codex = await codexOpens(service.handoff(created.id, 'codex', '', true, undefined, { permissionMode: 'readOnly' }))
    expect(service.get(created.id).chatOptions).toMatchObject({ permissionMode: 'readOnly' })
    expect(daemon.written(codex.sessionId!).find((frame) => JSON.stringify(frame).includes('thread/start')))
      .toMatchObject({ params: { sandbox: 'read-only' } })
    await service.handoff(created.id, 'claude', '', true, undefined, { permissionMode: 'plan' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan']))
  })

  it('takes options for the next start while no agent runs, from what the last stage offered', async () => {
    const created = await service.create('claude', [])
    await service.stop(created.id)
    await service.setOption(created.id, 'model', 'sonnet')
    await service.setOption(created.id, 'effort', 'high')
    await service.setOption(created.id, 'permissionMode', 'plan')
    expect(service.get(created.id).chatOptions).toEqual({ permissionMode: 'plan', model: 'sonnet', effort: 'high', account: null })
    await expect(service.setOption(created.id, 'model', 'opus')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.setOption(created.id, 'effort', 'max')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.setOption(created.id, 'permissionMode', 'readOnly')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    // Haiku takes no effort, so the one chosen for Sonnet goes with it.
    await service.setOption(created.id, 'model', 'haiku')
    expect(service.get(created.id).chatOptions).toMatchObject({ model: 'haiku', effort: null })
    await service.setOption(created.id, 'model', 'sonnet')
    await service.setOption(created.id, 'effort', 'low')
    await service.continue(created.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan', '--model', 'sonnet', '--effort', 'low']))
  })

  it('takes models for an imported ZCode session before its first resume and keeps the choice across restarts', async () => {
    const catalog = vi.spyOn(zcode, 'catalog').mockResolvedValue({ models: [
      { id: 'zai/glm', label: 'GLM', description: null, efforts: ['disabled', 'enabled'], isDefault: true },
      { id: 'zai/flash', label: 'Flash', description: null, efforts: [], isDefault: false }
    ] })
    try {
      const created = await service.create('zcode', [], undefined, { deferStart: true })
      service.importStage(created.id, 'zcode', 'sess_imported', {
        entries: [{ at: 1, item: { id: 'u:old', kind: 'user', text: 'earlier message', images: [] } }], messages: []
      })
      expect(service.chatPage(created.id).items.find((item) => item.kind === 'state')).toMatchObject({ models: [] })
      await expect(service.setOption(created.id, 'model', 'unknown')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await service.setOption(created.id, 'model', 'zai/glm')
      await service.setOption(created.id, 'effort', 'enabled')
      expect(service.get(created.id).chatOptions).toMatchObject({ model: 'zai/glm', effort: 'enabled' })
      await service.setOption(created.id, 'model', 'zai/flash')
      await expect(service.setOption(created.id, 'effort', 'enabled')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      service = serve()
      expect(service.get(created.id).chatOptions).toMatchObject({ model: 'zai/flash', effort: null })
      expect(service.stages(created.id).at(-1)?.providerSessionId).toBe('sess_imported')
      expect(daemon.spawns).toEqual([])
    } finally { catalog.mockRestore() }
  })

  it('lets an idle chat agent go after 30 minutes, and never one with work in hand', async () => {
    const idle = await service.create('claude', [])
    await service.send(idle.id, 'first')
    await settle()
    daemon.reply = () => {}
    const busy = await service.create('claude', [])
    await service.send(busy.id, 'still going')
    await settle()
    await service.releaseIdle(Date.now() + 29 * 60_000)
    expect(service.get(idle.id).sessionId).not.toBeNull()
    await service.releaseIdle(Date.now() + 31 * 60_000)
    expect(service.get(idle.id)).toMatchObject({ sessionId: null, lastExit: { code: null } })
    expect(service.get(busy.id).sessionId).not.toBeNull()
  })

  it('lets every idle chat agent go at once when asked, as before an update, still not one at work', async () => {
    const idle = await service.create('claude', [])
    await service.send(idle.id, 'first')
    await settle()
    daemon.reply = () => {}
    const busy = await service.create('claude', [])
    await service.send(busy.id, 'still going')
    await settle()
    expect(await service.releaseIdle(Infinity)).toBe(1)
    expect(service.get(idle.id).sessionId).toBeNull()
    expect(service.get(busy.id).sessionId).not.toBeNull()
  })

  it('makes way for a handoff from an idle agent but not a working one, which a continue leaves as it is', async () => {
    const idle = await service.create('claude', [])
    expect((await codexOpens(service.handoff(idle.id, 'codex', '', false))).agent).toBe('codex')
    expect(daemon.killed).toEqual([{ sessionId: idle.sessionId, force: false }])

    daemon.reply = () => {}
    const working = await service.create('claude', [])
    await service.send(working.id, 'still going')
    await settle()
    await expect(service.handoff(working.id, 'codex', '', false)).rejects.toMatchObject({ reason: 'conversation-running' })
    const spawned = daemon.spawns.length
    expect((await service.continue(working.id)).sessionId).toBe(working.sessionId)
    expect(daemon.spawns).toHaveLength(spawned)
  })

  it.each(['develop', 'readOnly'] as const)('rejects handing off a %s profile before stopping or changing its session', async (capability) => {
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Reviewer', agent: 'claude', capability, archivedAt: null, createdAt: 1, updatedAt: 1 })
    const created = await service.create('claude', [], undefined, { profile })
    const spawned = daemon.spawns.length
    const killed = daemon.killed.length
    const options = store.chatOptions(created.id)
    await expect(service.handoff(created.id, 'codex', 'review this', true, true, { model: 'other' })).rejects.toMatchObject({ reason: 'profile-managed' })
    expect(service.get(created.id).agent).toBe('claude')
    expect(service.get(created.id).sessionId).toBe(created.sessionId)
    expect(store.chatOptions(created.id)).toEqual(options)
    expect(daemon.spawns).toHaveLength(spawned)
    expect(daemon.killed).toHaveLength(killed)
  })

  const task = { id: 'task-1', title: 'Chat me', agent: 'claude' as const }
  const exitPlanMode = (requestId: string) => ({
    type: 'control_request', request_id: requestId,
    request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Plan' }, tool_use_id: `toolu_${requestId}` }
  })

  const planRequest = { requestId: 'attention-plan', kind: 'approval', tool: 'ExitPlanMode', title: expect.any(String), decisions: expect.any(Array), open: 1 }

  it('lists task attention summaries before opening their chat and after a core restart', async () => {
    const started = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: true, session: 'new' })
    daemon.reply = () => {}
    await service.send(started.id, 'plan this')
    daemon.emit(started.sessionId!, exitPlanMode('attention-plan'))
    const chat = { turn: 'awaiting', request: planRequest, turnStartedAt: expect.any(Number) }
    expect(service.list(true)).toEqual([expect.objectContaining({ id: started.id, taskId: task.id, chat })])
    expect(service.list()).toEqual([])
    service = serve()
    await service.reconcile((await daemon.request('list', {})).sessions)
    expect(service.list(true)).toEqual([expect.objectContaining({ id: started.id, chat })])
    daemon.exit(started.sessionId!, 1)
    expect(service.list(true)).toEqual([expect.objectContaining({ id: started.id, sessionId: null, lastExit: { code: 1, at: expect.any(Number) } })])
    service = serve()
    await service.reconcile((await daemon.request('list', {})).sessions)
    expect(service.list(true)[0]?.lastExit?.code).toBe(1)
  })

  it('starts a task\'s chat afresh in plan mode, then goes on with the same session in the same folder', async () => {
    const started = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new' })
    expect(started).toMatchObject({ taskId: 'task-1', title: 'Chat me', titleLocked: true, workspacePath: realpathSync(root) })
    const first = daemon.spawns.at(-1)!.args
    expect(first).toEqual(expect.arrayContaining(['--permission-mode', 'plan', '--session-id']))
    await service.send(started.id, 'go')
    await settle()
    // Going on with the live agent leaves it as it is.
    await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'resume' })
    expect(daemon.spawns).toHaveLength(1)
    await service.stop(started.id)
    await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'resume' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', sessionArg(first)]))
    expect(service.list()).toEqual([])
    await expect(service.continue(started.id)).rejects.toMatchObject({ reason: 'task-conversation' })
    await expect(service.handoff(started.id, 'codex', '', true)).rejects.toMatchObject({ reason: 'task-conversation' })
    await expect(service.delete(started.id)).rejects.toMatchObject({ reason: 'task-conversation' })
  })

  it('drops a previous reasoning override when the next task stage selects another model', async () => {
    const first = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new', model: 'sonnet', effort: 'high' })
    await service.stop(first.id)
    const next = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new', model: 'haiku' })
    expect(next.chatOptions).toMatchObject({ model: 'haiku', effort: null })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'haiku']))
    expect(daemon.spawns.at(-1)?.args).not.toContain('--effort')
  })

  it('can explicitly return a task stage to the agent and model defaults', async () => {
    const first = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new', model: 'sonnet', effort: 'high' })
    await service.stop(first.id)
    const next = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new', model: null, effort: null })
    expect(next.chatOptions).toMatchObject({ model: null, effort: null })
    expect(daemon.spawns.at(-1)?.args).not.toContain('--model')
    expect(daemon.spawns.at(-1)?.args).not.toContain('--effort')
  })

  it('keeps a plan-only stage read-only across a core restart, and keeps its plan when asked', async () => {
    const web = mkdtempSync(path.join(root, 'web-'))
    const planning = await service.startForTask(task, { cwd: root, extraDirs: [web], planOnly: true, session: 'new', allowBypass: true })
    const args = daemon.spawns.at(-1)!.args
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'plan', '--disallowedTools', claudeEditDenials([realpathSync(root), realpathSync(web)]).join(',')]))
    expect(args).not.toContain('--allow-dangerously-skip-permissions')
    const [stage] = service.stages(planning.id)
    expect(stage?.planOnly).toBe(true)

    service = serve()
    await service.reconcile((await daemon.request('list', {})).sessions)
    daemon.emit(planning.sessionId!, exitPlanMode('plan-1'))
    await settle()
    await expect(service.respond(planning.id, 'plan-1', { decision: 'allow' })).rejects.toMatchObject({ reason: 'plan-only' })
    expect(await service.savePlan(planning.id, stage!.id, 'plan-1')).toEqual({ markdown: '# Plan', agent: 'claude' })
    expect(daemon.written(planning.sessionId!).at(-1)).toMatchObject({ response: { request_id: 'plan-1', response: { behavior: 'deny' } } })
  })

  it('starts a Claude stage moved to another folder from a handoff rather than resuming it', async () => {
    const worktree = mkdtempSync(path.join(root, 'wt-'))
    const planning = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: true, session: 'new' })
    await service.send(planning.id, 'hello')
    await settle()
    await service.stop(planning.id)
    const moved = await service.startForTask(task, { cwd: worktree, extraDirs: [], planOnly: false, session: 'resume' })
    expect(moved.workspacePath).toBe(realpathSync(worktree))
    const args = daemon.spawns.at(-1)!.args
    expect(args).not.toContain('--resume')
    expect(args).toEqual(expect.arrayContaining(['--allowedTools', expect.stringContaining('handoffs')]))
    const sessionId = service.get(moved.id).sessionId!
    expect(JSON.stringify(daemon.written(sessionId))).toContain('请先阅读 Antumi 移交文件')
    expect(service.stages(moved.id).map((each) => each.planOnly)).toEqual([true, false])
  })

  it('hands the chat to another agent the task goes on with, with a word from the user', async () => {
    const started = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new' })
    await service.send(started.id, 'Build an API')
    await settle()
    const codex = await codexOpens(service.startForTask({ ...task, agent: 'codex' }, {
      cwd: root, extraDirs: [], planOnly: false, session: 'resume', handoffNote: 'Check the tests'
    }))
    expect(codex.agent).toBe('codex')
    const handed = handoffFile(codex.sessionId!)
    expect(handed).toContain('Build an API')
    expect(handed).toContain('Check the tests')
    // A stage of its own starts afresh, with nothing handed on.
    await service.stop(started.id)
    const fresh = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new' })
    expect(JSON.stringify(daemon.written(fresh.sessionId!))).not.toContain('移交文件')
  })

  it('goes on with the same Claude session when only another directory is added', async () => {
    const web = mkdtempSync(path.join(root, 'web-'))
    const started = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new' })
    const first = daemon.spawns.at(-1)!.args
    await service.send(started.id, 'hello')
    await settle()
    const regrouped = await service.startForTask(task, { cwd: root, extraDirs: [web], planOnly: false, session: 'resume' })
    expect(regrouped.projectPaths).toEqual([realpathSync(root), realpathSync(web)])
    expect(daemon.spawns).toHaveLength(2)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', sessionArg(first), '--add-dir', realpathSync(web)]))
    expect(JSON.stringify(daemon.written(service.get(started.id).sessionId!))).not.toContain('请先阅读 Antumi 移交文件')
  })

  it('restarts an idle chat agent on its session to give it the additional projects, the primary kept', async () => {
    const app = mkdtempSync(path.join(root, 'app-'))
    const web = mkdtempSync(path.join(root, 'web-'))
    const created = await service.create('claude', [app])
    const first = daemon.spawns.at(-1)!.args
    await service.send(created.id, 'hello')
    await settle()
    const added = await service.setAdditionalProjects(created.id, [web])
    expect(added.projectPaths).toEqual([realpathSync(app), realpathSync(web)])
    expect(daemon.spawns).toHaveLength(2)
    expect(daemon.spawns.at(-1)).toMatchObject({ cwd: realpathSync(app) })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', sessionArg(first), '--add-dir', realpathSync(web)]))
    expect(projects.recent()).toContain(web)
    // The same list again changes nothing; the primary cannot come in as one of them.
    await service.setAdditionalProjects(created.id, [web])
    expect(daemon.spawns).toHaveLength(2)
    await expect(service.setAdditionalProjects(created.id, [app])).rejects.toMatchObject({ reason: 'duplicate-project' })
    await service.stop(created.id)
    const removed = await service.setAdditionalProjects(created.id, [])
    expect(removed.projectPaths).toEqual([realpathSync(app)])
    expect(removed.sessionId).toBeNull()
    expect(daemon.spawns).toHaveLength(2)
  })

  it('keeps the additional projects of a working agent, a task\'s chat and a projectless conversation', async () => {
    const web = mkdtempSync(path.join(root, 'web-'))
    daemon.reply = () => {}
    const working = await service.create('claude', [root])
    await service.send(working.id, 'still going')
    await settle()
    await expect(service.setAdditionalProjects(working.id, [web])).rejects.toMatchObject({ reason: 'chat-busy' })
    const scratch = await service.create('claude', [])
    await expect(service.setAdditionalProjects(scratch.id, [web])).rejects.toMatchObject({ reason: 'managed-workspace' })
    const started = await service.startForTask(task, { cwd: web, extraDirs: [], planOnly: false, session: 'new' })
    await expect(service.setAdditionalProjects(started.id, [root])).rejects.toMatchObject({ reason: 'task-conversation' })
  })

  it('adds a primary project without moving scratch files and continues the same chat from its history', async () => {
    const project = realpathSync(mkdtempSync(path.join(root, 'project-')))
    const scratch = await service.create('claude', [])
    const originalStage = service.stages(scratch.id)[0]!
    const originalFile = path.join(scratch.workspacePath, 'draft.txt')
    writeFileSync(originalFile, 'keep me')
    await service.send(scratch.id, 'Build the API')
    await settle()
    const history = service.messages(scratch.id)

    await expect(service.addProject(scratch.id, path.join(project, 'missing'))).rejects.toMatchObject({ reason: 'invalid-workspace' })
    expect(daemon.killed).toHaveLength(0)
    const added = await service.addProject(scratch.id, project)
    expect(added).toMatchObject({ id: scratch.id, projectPaths: [project], workspacePath: project, managedWorkspace: false, sessionId: null })
    expect(service.messages(scratch.id)).toEqual(history)
    expect(service.stages(scratch.id)[0]).toMatchObject({ id: originalStage.id, workspacePath: scratch.workspacePath })
    expect(daemon.spawns).toHaveLength(1)
    expect(readFileSync(originalFile, 'utf8')).toBe('keep me')
    expect(existsSync(path.join(project, 'draft.txt'))).toBe(false)
    await expect(service.addProject(scratch.id, root)).rejects.toMatchObject({ reason: 'conversation-project-fixed' })

    service = serve()
    const continued = await service.continue(scratch.id)
    expect(daemon.spawns.at(-1)?.cwd).toBe(project)
    expect(daemon.spawns.at(-1)?.args).not.toContain('--resume')
    expect(handoffFile(continued.sessionId!)).toContain('Build the API')
    expect(handoffFile(continued.sessionId!)).toContain(`当前目录：${project}`)
    await service.send(scratch.id, 'Keep going', [], true)
    await settle()
    expect(service.messages(scratch.id).some((message) => message.text === 'Keep going')).toBe(true)
    await service.stop(scratch.id)
    await service.continue(scratch.id)
    expect(daemon.spawns.at(-1)?.args).toContain('--resume')
  })

  it('waits for an idle chat and rejects a second project selection while stopping it', async () => {
    const project = realpathSync(mkdtempSync(path.join(root, 'project-')))
    const scratch = await service.create('claude', [])
    daemon.reply = () => {}
    await service.send(scratch.id, 'Still working')
    await expect(service.addProject(scratch.id, project)).rejects.toMatchObject({ reason: 'chat-busy' })
    expect(daemon.killed).toEqual([])

    daemon.emit(scratch.sessionId!, { type: 'result', subtype: 'success', terminal_reason: 'completed' })
    await settle()
    const request = daemon.request
    let release = () => {}
    const stopping = new Promise<void>((resolve) => { release = resolve })
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if (method === 'kill') await stopping
      return request(method, params)
    })
    const add = service.addProject(scratch.id, project)
    try {
      await vi.waitFor(() => expect(service.get(scratch.id).starting).toBe(true))
      await expect(service.addProject(scratch.id, root)).rejects.toMatchObject({ reason: 'chat-busy' })
      await expect(service.send(scratch.id, 'New turn')).rejects.toMatchObject({ reason: 'chat-busy' })
    } finally {
      release()
      await add
    }
    expect(service.get(scratch.id).projectPaths).toEqual([project])
  })

  it('moves a conversation to another project, keeping its history and going on there from a handoff', async () => {
    const app = realpathSync(mkdtempSync(path.join(root, 'app-')))
    const web = realpathSync(mkdtempSync(path.join(root, 'web-')))
    const moved = await service.create('claude', [app])
    const originalStage = service.stages(moved.id)[0]!
    await service.send(moved.id, 'Build the API')
    await settle()
    const history = service.messages(moved.id)

    await expect(service.moveToProject(moved.id, path.join(root, 'missing'))).rejects.toMatchObject({ reason: 'invalid-workspace' })
    expect(daemon.killed).toEqual([])
    expect(service.get(moved.id).projectPaths).toEqual([app])
    const moved2 = await service.moveToProject(moved.id, web)
    expect(moved2).toMatchObject({ id: moved.id, workspacePath: web, projectPaths: [web], managedWorkspace: false, sessionId: null })
    expect(service.messages(moved.id)).toEqual(history)
    expect(service.stages(moved.id)[0]).toMatchObject({ id: originalStage.id, workspacePath: app })
    expect(daemon.spawns).toHaveLength(1)
    expect(daemon.killed).toHaveLength(1)
    expect(projects.recent()).toContain(web)

    // Dropping a row on the project it already stands under changes nothing.
    await expect(service.moveToProject(moved.id, web)).resolves.toMatchObject({ workspacePath: web })
    expect(daemon.spawns).toHaveLength(1)

    service = serve()
    const continued = await service.continue(moved.id)
    expect(daemon.spawns.at(-1)?.cwd).toBe(web)
    expect(daemon.spawns.at(-1)?.args).not.toContain('--resume')
    expect(handoffFile(continued.sessionId!)).toContain('Build the API')
    expect(handoffFile(continued.sessionId!)).toContain(`当前目录：${web}`)
    await service.send(moved.id, 'Keep going')
    await settle()
    expect(service.messages(moved.id).some((message) => message.text === 'Keep going')).toBe(true)
    await service.stop(moved.id)
    await service.continue(moved.id)
    expect(daemon.spawns.at(-1)?.args).toContain('--resume')
  })

  it('moves a conversation between the projects it holds, the new primary first and the old one out', async () => {
    const app = realpathSync(mkdtempSync(path.join(root, 'app-')))
    const web = realpathSync(mkdtempSync(path.join(root, 'web-')))
    const docs = realpathSync(mkdtempSync(path.join(root, 'docs-')))
    const chat = await service.create('claude', [app], false, { deferStart: true })
    const widened = await service.setAdditionalProjects(chat.id, [web, docs])
    expect(widened.projectPaths).toEqual([app, web, docs])
    expect(daemon.spawns).toHaveLength(0)

    const toDocs = await service.moveToProject(chat.id, docs)
    expect(toDocs).toMatchObject({ workspacePath: docs, projectPaths: [docs, web], sessionId: null })
    // The old primary leaves the list and the other additional projects stay.
    const toWeb = await service.moveToProject(chat.id, web)
    expect(toWeb.projectPaths).toEqual([web])
    expect(toWeb.workspacePath).toBe(web)
    // A project the conversation already stands under: nothing changes, and nothing is restarted.
    const spawns = daemon.spawns.length
    const killed = daemon.killed.length
    await expect(service.moveToProject(chat.id, web)).resolves.toMatchObject({ workspacePath: web })
    expect(daemon.spawns).toHaveLength(spawns)
    expect(daemon.killed).toHaveLength(killed)
  })

  it('keeps read-only references through a move, except the one that becomes the primary', async () => {
    const app = realpathSync(mkdtempSync(path.join(root, 'app-')))
    const web = realpathSync(mkdtempSync(path.join(root, 'web-')))
    const docs = realpathSync(mkdtempSync(path.join(root, 'docs-')))
    const chat = await service.create('claude', [app], false, { deferStart: true, referencePaths: [web, docs] })
    const moved = await service.moveToProject(chat.id, web)
    expect(moved).toMatchObject({ workspacePath: web, projectPaths: [web], referencePaths: [docs] })

    const scratch = await service.create('claude', [], false, { deferStart: true, referencePaths: [docs] })
    const added = await service.addProject(scratch.id, app)
    expect(added).toMatchObject({ workspacePath: app, projectPaths: [app], referencePaths: [docs], managedWorkspace: false })
  })

  it('moves a projectless conversation into a project, keeping its history', async () => {
    const project = realpathSync(mkdtempSync(path.join(root, 'project-')))
    const scratch = await service.create('claude', [])
    const originalStage = service.stages(scratch.id)[0]!
    await service.send(scratch.id, 'Build the API')
    await settle()
    const history = service.messages(scratch.id)

    const moved = await service.moveToProject(scratch.id, project)
    expect(moved).toMatchObject({ id: scratch.id, workspacePath: project, projectPaths: [project], managedWorkspace: false, sessionId: null })
    expect(service.messages(scratch.id)).toEqual(history)
    expect(service.stages(scratch.id)[0]).toMatchObject({ id: originalStage.id, workspacePath: scratch.workspacePath })

    service = serve()
    const continued = await service.continue(scratch.id)
    expect(daemon.spawns.at(-1)?.cwd).toBe(project)
    expect(daemon.spawns.at(-1)?.args).not.toContain('--resume')
    expect(handoffFile(continued.sessionId!)).toContain('Build the API')
    expect(handoffFile(continued.sessionId!)).toContain(`当前目录：${project}`)
  })

  it('refuses to move a working, a task, an archived or a worktree copy conversation', async () => {
    const web = realpathSync(mkdtempSync(path.join(root, 'web-')))
    const lib = realpathSync(mkdtempSync(path.join(root, 'lib-')))
    daemon.reply = () => {}
    const working = await service.create('claude', [lib])
    await service.send(working.id, 'still going')
    await settle()
    await expect(service.moveToProject(working.id, web)).rejects.toMatchObject({ reason: 'chat-busy' })
    expect(daemon.killed).toEqual([])
    expect(service.get(working.id).projectPaths).toEqual([lib])

    const member = await service.create('claude', [lib], false, { deferStart: true }, null, undefined, { id: randomUUID(), title: 'Group' })
    await expect(service.moveToProject(member.id, web)).rejects.toMatchObject({ reason: 'discussion-member' })
    const tasked = { id: 'task-move', title: 'Move', agent: 'claude' as const }
    const started = await service.startForTask(tasked, { cwd: lib, extraDirs: [], planOnly: false, session: 'new' })
    await expect(service.moveToProject(started.id, web)).rejects.toMatchObject({ reason: 'task-conversation' })

    // Once its agent is stopped the same conversation may be put away, and an archived one moves nowhere.
    await service.stop(working.id)
    await service.setArchived(working.id, true)
    await expect(service.moveToProject(working.id, web)).rejects.toMatchObject({ reason: 'conversation-archived' })
    expect(service.get(working.id).projectPaths).toEqual([lib])
  })

  it('leaves a conversation running in a worktree copy with the repository it was made from', async () => {
    const web = realpathSync(mkdtempSync(path.join(root, 'web-')))
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
    const copy = await service.create('claude', [app], undefined, { worktree: true, deferStart: true })
    expect(copy.workspacePath).not.toBe(app)
    expect(service.get(copy.id).projectGroupPath).toBe(realpathSync(app))
    await expect(service.moveToProject(copy.id, web)).rejects.toMatchObject({ reason: 'worktree-conversation' })
    expect(service.get(copy.id).projectPaths).toEqual([copy.workspacePath])
  })

  it('refuses to move a conversation a saved agent runs, and one a channel owns', async () => {
    const web = realpathSync(mkdtempSync(path.join(root, 'web-')))
    const lib = realpathSync(mkdtempSync(path.join(root, 'lib-')))
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Writer', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const saved = await service.create('claude', [lib], false, { deferStart: true })
    store.setProfile(saved.id, profile)
    expect(service.configuration(saved.id).profileId).toBe(profile.id)
    await expect(service.moveToProject(saved.id, web)).rejects.toMatchObject({ reason: 'profile-managed' })
    expect(service.get(saved.id).projectPaths).toEqual([lib])

    // A conversation answering a chat platform keeps the agent that was set up for it.
    store.setChannel(saved.id, { channelId: randomUUID(), platform: 'slack', asker: 'U1', place: 'C1' })
    await expect(service.moveToProject(saved.id, web)).rejects.toMatchObject({ reason: 'channel-managed' })
  })

  // #44: a client readies the agent, then sends; nothing should let it go as idle in between.
  it('holds an agent readied for a message as awaiting it until one goes, and refuses one while it stops', async () => {
    const chat = await service.create('claude', [root], false, { deferStart: true })
    daemon.reply = () => {}
    const continued = await service.continue(chat.id, undefined, undefined, false, true)
    expect(service.awaitingMessage(chat.id)).toBe(true)
    await service.send(chat.id, 'First')
    expect(service.awaitingMessage(chat.id)).toBe(false)
    daemon.emit(continued.sessionId!, { type: 'result', subtype: 'success', terminal_reason: 'completed' })
    await settle()
    expect(service.agentIdle(chat.id)).toBe(true)
    expect(service.awaitingMessage(chat.id)).toBe(false)
    await service.continue(chat.id)
    expect(service.awaitingMessage(chat.id)).toBe(true)

    const request = daemon.request
    let release = () => {}
    const killing = new Promise<void>((resolve) => { release = resolve })
    let killed = false
    vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      if (method === 'kill') { killed = true; await killing }
      return request(method, params)
    })
    const stop = service.stop(chat.id)
    try {
      await vi.waitFor(() => expect(killed).toBe(true))
      await expect(service.send(chat.id, 'Too late')).rejects.toMatchObject({ reason: 'chat-busy' })
    } finally {
      release()
      await stop
    }
    expect(service.get(chat.id).sessionId).toBeNull()
    expect(service.messages(chat.id).some((message) => message.text === 'Too late')).toBe(false)
  })

  it('deletes a task\'s chat with its task, logs and all', async () => {
    const started = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new' })
    await service.deleteForTask(task.id)
    expect(() => service.get(started.id)).toThrow(expect.objectContaining({ reason: 'conversation-not-found' }))
    expect(existsSync(path.join(root, 'sessions', started.id))).toBe(false)
    await service.deleteForTask('no-such-task')
  })

  it('takes a running chat stage back after core restarts', async () => {
    const created = await service.create('claude', [])
    await service.send(created.id, 'first')
    await settle()
    const written = daemon.written(created.sessionId!).length

    service = serve()
    await service.reconcile((await daemon.request('list', {})).sessions)
    expect(daemon.written(created.sessionId!)).toHaveLength(written)
    await service.send(created.id, 'second')
    await settle()
    expect(service.messages(created.id).map((message) => message.text))
      .toEqual(['first', 'echo: first', 'second', 'echo: second'])
  })
  it('sends only images the store holds, each once, and notes them in the message it keeps', async () => {
    const created = await service.create('claude', [])
    await expect(service.send(created.id, 'see', [`${'b'.repeat(64)}.png`])).rejects.toMatchObject({ reason: 'attachment-not-found' })
    const stored = await attachmentsAt(root).put(pngBytes(4, 3))
    await service.send(created.id, 'see', [stored.id, stored.id])
    await settle()
    expect(daemon.written(created.sessionId!).at(-1)).toMatchObject({ message: { content: [{ type: 'image' }, { type: 'text', text: 'see' }] } })
    expect(service.chatPage(created.id).items.find((item) => item.kind === 'user')).toMatchObject({ images: [{ id: stored.id, width: 4, height: 3 }] })
    expect(service.messages(created.id)[0]?.text).toBe('see\n\n（附了 1 张图片）')
  })

  describe('with a plugin adding context to what the user sends', () => {
    const block = '（插件「Acme」补充的上下文「ABC-1」，由 Antumi 附上，不是用户说的话：\nLogin fails on Safari.\n补充的上下文到此为止。）'
    function contextPlugin() {
      const ask = vi.fn(async () => ({ title: 'ABC-1', text: 'Login fails on Safari.' }))
      const context = new PluginPromptContext({
        targets: () => [{ id: 'acme.tracker', name: 'Acme', declaration: { label: 'Keys', match: { pattern: '\\bABC-\\d+' } } }],
        ask, conversation: (id) => service.get(id), limits: new PluginRateLimits(),
        putText: (id, text) => attachmentsAt(root).putText(id, text), changed() {}, log() {}
      })
      context.rebuild()
      return { context, ask }
    }
    const sentText = (sessionId: string) => JSON.stringify(daemon.written(sessionId))

    it('sends the agent the user\'s words, then the plugin\'s context, kept as pasted text marked with the plugin', async () => {
      const created = await service.create('claude', [])
      const { context, ask } = contextPlugin()
      await withLimits(async (limits) => {
        await chatRpc(limits, undefined, undefined, undefined, context)['conversations.send']({ id: created.id, text: 'fix ABC-1 please', ref: randomUUID() }, connection)
      })
      await settle()
      expect(ask).toHaveBeenCalledTimes(1)
      expect(ask).toHaveBeenCalledWith('acme.tracker', created.id, 'fix ABC-1 please', expect.any(AbortSignal))
      const text = `fix ABC-1 please\n\n${block}`
      expect(sentText(created.sessionId!)).toContain(JSON.stringify(text).slice(1, -1))
      const item = service.chatPage(created.id).items.find((each) => each.kind === 'user')
      expect(item).toMatchObject({ kind: 'user', text })
      const reference = item?.kind === 'user' ? item.references?.[0] : undefined
      expect(reference).toMatchObject({ start: 'fix ABC-1 please\n\n'.length, end: text.length, target: { kind: 'file', relative: null, pasted: { lines: 1, origin: { plugin: 'acme.tracker', title: 'ABC-1', context: true } } } })
      expect(reference?.target.kind === 'file' ? readFileSync(reference.target.path, 'utf8') : null).toBe('Login fails on Safari.')
      expect(text.slice(0, 'fix ABC-1 please'.length)).toBe('fix ABC-1 please')
    })

    it('asks once for a message that waits behind a running turn, not again when it goes', async () => {
      const created = await service.create('claude', [])
      await service.settled(created.id)
      daemon.reply = () => {}
      await service.send(created.id, 'long work')
      const { context, ask } = contextPlugin()
      await withLimits(async (limits) => {
        await chatRpc(limits, undefined, undefined, undefined, context)['conversations.send']({ id: created.id, text: 'then ABC-1', queue: true, ref: randomUUID() }, connection)
        expect(service.chatPage(created.id).items.findLast((item) => item.kind === 'state')).toMatchObject({ queue: [{ text: `then ABC-1\n\n${block}` }] })
        daemon.emit(created.sessionId!, { type: 'result', subtype: 'success', terminal_reason: 'completed' })
        for (let n = 0; n < 50 && !sentText(created.sessionId!).includes('then ABC-1'); n++) await settle()
      })
      expect(sentText(created.sessionId!)).toContain(JSON.stringify(`then ABC-1\n\n${block}`).slice(1, -1))
      expect(ask).toHaveBeenCalledTimes(1)
    })

    it('never asks for what a plugin, a routine or delegation (service.send) or a queue release sends', async () => {
      const created = await service.create('claude', [])
      await service.settled(created.id)
      const { context, ask } = contextPlugin()
      const prepare = vi.spyOn(context, 'prepare')
      // What the plugin host, routines, schedules and delegations send goes straight to the service.
      await service.send(created.id, 'routine says ABC-1')
      const host = pluginConversationMethods({
        chats: service, origins: { recordMessage() {}, forgetMessage() {}, messagePlugin: () => null }, profiles: { saved: () => null, heldMode: async () => null },
        settings: () => ({}), recentProjects: () => [], limits: new PluginRateLimits()
      })
      const manifest = { id: 'other.plugin', version: '1.0.0', engines: { antumi: '*' }, contributes: { sources: [], pages: [] }, env: [] }
      await host['conversations.send']!({ id: created.id, text: 'plugin says ABC-1' }, { manifest, signal: AbortSignal.timeout(5000) })
      await withLimits(async (limits) => {
        await Promise.resolve(chatRpc(limits, undefined, undefined, undefined, context)['conversations.sendQueued']({ id: created.id }, connection)).catch(() => {})
      })
      expect(prepare).not.toHaveBeenCalled()
      expect(ask).not.toHaveBeenCalled()
    })

    it('costs a length check when no plugin declares prompt context', async () => {
      const created = await service.create('claude', [])
      const conversation = vi.fn((id: string) => service.get(id))
      const context = new PluginPromptContext({ targets: () => [], ask: vi.fn(), conversation, limits: new PluginRateLimits(), putText: vi.fn(), changed() {} })
      context.rebuild()
      expect(context.prepare(created.id, 'fix ABC-1')).toBeNull()
      await withLimits(async (limits) => {
        await chatRpc(limits, undefined, undefined, undefined, context)['conversations.send']({ id: created.id, text: 'fix ABC-1' }, connection)
      })
      expect(conversation).not.toHaveBeenCalled()
      expect(service.chatPage(created.id).items.find((each) => each.kind === 'user')).toMatchObject({ text: 'fix ABC-1' })
    })
  })

  describe('on a model provider', () => {
    const KEY = 'sk-gateway-secret-77'
    let providers: ModelProviderStore
    const gateway = (changes: Partial<ModelProviderInput> = {}): ModelProviderInput => ({
      id: null, name: 'Gateway', preset: 'custom', agents: ['claude'], apiKey: KEY,
      anthropic: { baseUrl: 'http://127.0.0.1:4000', auth: 'auth_token', env: {} }, openai: null,
      models: [{ id: 'gw-big', label: 'GW Big', contextWindow: null, maxOutput: null, efforts: [] }, { id: 'gw-small', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'gw-big', smallModel: 'gw-small', ...changes
    })
    beforeEach(async () => {
      const credentials = new CredentialStore(path.join(root, 'credentials.json'))
      await credentials.load()
      providers = new ModelProviderStore(path.join(root, 'model-providers.json'), credentials)
      await providers.load()
      service.setModelProviders(providers)
    })
    const lastSpawn = () => daemon.spawns.at(-1)!

    it('offers Fast only on declared Codex provider models and clears it on a model switch', async () => {
      const provider = await providers.save(gateway({
        agents: ['codex'], anthropic: null, openai: { responsesUrl: 'https://example.org/v1/responses', chatUrl: null },
        models: gateway().models.map((model) => ({ ...model, fast: model.id === 'gw-big', efforts: ['low'] }))
      }))
      const start = { modelProvider: provider.id, serviceTier: 'priority', effort: 'low', deferStart: true }
      const catalog = await service.chatCatalog('codex', provider.id)
      expect(catalog?.models[0]?.serviceTiers?.[0]?.id).toBe('priority')
      expect(catalog?.models[1]?.serviceTiers).toBeUndefined()
      await expect(service.create('codex', [], false, { ...start, model: 'gw-small' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      const chat = await service.create('codex', [], false, start)
      expect(service.get(chat.id).chatOptions).toMatchObject({ serviceTier: 'priority', effort: 'low' })
      await service.setOption(chat.id, 'serviceTier', 'inherit')
      expect(service.get(chat.id).chatOptions).not.toHaveProperty('serviceTier')
      await service.setOption(chat.id, 'serviceTier', 'priority')
      await service.setOption(chat.id, 'model', 'gw-small')
      expect(service.get(chat.id).chatOptions).not.toHaveProperty('serviceTier')
      await expect(service.setOption(chat.id, 'serviceTier', 'priority')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    })

    it.each(['model-b', null])('reuses a changed profile provider with model %s and starts without stale options', async (model) => {
      const providerA = await providers.save(gateway({
        name: 'Provider A', models: [{ id: 'model-a', label: null, contextWindow: null, maxOutput: null, efforts: ['high'] }],
        defaultModel: 'model-a', smallModel: 'model-a'
      }))
      const providerB = await providers.save(gateway({
        name: 'Provider B', models: [{ id: 'model-b', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
        defaultModel: 'model-b', smallModel: 'model-b'
      }))
      const profiles = new AgentProfileService(new AgentProfileStore(path.join(root, 'antumi.db')), service, { profile() {}, call() {} })
      service.setProfiles((id) => profiles.saved(id))
      try {
        const profile = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'develop', modelProvider: providerA.id, model: 'model-a', effort: 'high' })
        const source = await service.create('claude', [root], true, { profile, modelProvider: providerA.id, model: 'model-a', effort: 'high' })
        await service.stop(source.id)
        expect(service.configuration(source.id)).toMatchObject({ modelProvider: providerA.id, model: 'model-a', effort: 'high' })
        const live = profiles.save({ ...profile, modelProvider: providerB.id, model, effort: null }, profile.id)
        const configuration = service.configuration(source.id)
        expect(configuration).toMatchObject({ modelProvider: providerB.id, model, effort: null, profileId: profile.id })
        const created = await service.create(configuration.agent, configuration.projectPaths, true, {
          profile: live, modelProvider: configuration.modelProvider ?? undefined, model: configuration.model ?? undefined,
          effort: configuration.effort ?? undefined, permissionMode: configuration.permissionMode ?? undefined, deferStart: false
        })
        expect(created).toMatchObject({ modelProvider: providerB.id, profile: live, sessionId: expect.any(String) })
        expect(lastSpawn().args).toEqual(expect.arrayContaining(['--model', 'model-b']))
        expect(lastSpawn().args).not.toContain('model-a')
      } finally { await profiles.close() }
    })

    it('switches an idle native chat to a provider and back, handing history across routes', async () => {
      const saved = await providers.save(gateway())
      const created = await service.create('claude', [root])
      store.setChatOptions(created.id, { claude: { model: 'old-native-model', effort: 'high' } })
      await service.send(created.id, 'Remember the acceptance criteria')
      await settle()
      const switched = await service.setModelProvider(created.id, saved.id)
      expect(switched.modelProvider).toBe(saved.id)
      expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: KEY })
      expect(lastSpawn().args).toContain('gw-big')
      expect(handoffFile(switched.sessionId!)).toContain('Remember the acceptance criteria')
      expect(store.chatOptions(created.id).claude?.effort).toBeUndefined()
      await settle()
      const native = await service.setModelProvider(created.id, null)
      expect(native.modelProvider).toBeNull()
      expect(service.stages(created.id).at(-1)?.route).toBeNull()
      expect(lastSpawn().env?.ANTHROPIC_AUTH_TOKEN).not.toBe(KEY)
    })

    it('refuses unavailable providers and busy chats without changing their current route', async () => {
      const saved = await providers.save(gateway())
      const created = await service.create('claude', [root])
      await providers.remove(saved.id)
      await expect(service.setModelProvider(created.id, saved.id)).rejects.toMatchObject({ reason: 'model-provider-unavailable' })
      expect(service.get(created.id).modelProvider ?? null).toBeNull()
      const ready = await providers.save(gateway())
      daemon.reply = () => {}
      await service.send(created.id, 'still working')
      await expect(service.setModelProvider(created.id, ready.id)).rejects.toMatchObject({ reason: 'chat-busy' })
      expect(service.get(created.id).modelProvider ?? null).toBeNull()
      expect(daemon.spawns).toHaveLength(1)
    })

    it('serializes competing provider switches and preserves managed profiles', async () => {
      const first = await providers.save(gateway())
      const second = await providers.save(gateway({ name: 'Second gateway' }))
      const created = await service.create('claude', [root])
      const results = await Promise.allSettled([
        service.setModelProvider(created.id, first.id),
        service.setModelProvider(created.id, second.id)
      ])
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
      expect(daemon.spawns).toHaveLength(2)
      const selected = service.get(created.id).modelProvider
      store.setProfile(created.id, AgentProfile.parse({ id: randomUUID(), name: 'Fixed profile', agent: 'claude', modelProvider: selected, createdAt: 0, updatedAt: 0, archivedAt: null }))
      await expect(service.setModelProvider(created.id, null)).rejects.toMatchObject({ reason: 'profile-managed' })
      expect(service.get(created.id).modelProvider).toBe(selected)
    })

    it('retains the explicitly chosen provider after a failed restart and never falls back on retry', async () => {
      const saved = await providers.save(gateway())
      const created = await service.create('claude', [root])
      await service.stop(created.id)
      const launch = vi.spyOn(daemon, 'request')
      launch.mockRejectedValueOnce(new Error('spawn failed'))
      await expect(service.setModelProvider(created.id, saved.id)).rejects.toThrow('spawn failed')
      launch.mockRestore()
      service = serve()
      service.setModelProviders(providers)
      expect(service.get(created.id)).toMatchObject({ modelProvider: saved.id, providerChangePending: true })
      const resumed = await service.continue(created.id)
      expect(resumed.route?.reason).toBe('served')
      expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: KEY })
      await service.stop(created.id)
      await providers.remove(saved.id)
      await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'model-provider-unavailable' })
    })

    it('starts the agent on the provider, keeps the route with the stage, and resumes on the same route', async () => {
      const { id: providerId } = await providers.save(gateway())
      const created = await service.create('claude', [root], undefined, { modelProvider: providerId })
      expect(created).toMatchObject({ modelProvider: providerId, route: { providerId, name: 'Gateway', reason: 'served' } })
      expect(lastSpawn().env).toMatchObject({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000', ANTHROPIC_AUTH_TOKEN: KEY })
      expect(lastSpawn().args.join(' ')).not.toContain(KEY)
      expect(lastSpawn().args).toEqual(expect.arrayContaining(['--model', 'gw-big']))
      const [first] = service.stages(created.id)
      expect(first?.route).toMatchObject({ providerId, wire: 'anthropic', models: [{ id: 'gw-big' }, { id: 'gw-small' }] })
      expect(JSON.stringify(first?.route)).not.toContain(KEY)
      await service.send(created.id, 'hello')
      await settle()
      await service.stop(created.id)
      await service.continue(created.id)
      expect(lastSpawn().args).toEqual(expect.arrayContaining(['--resume', first!.providerSessionId]))
      expect(service.configuration(created.id).modelProvider).toBe(providerId)
    })

    it('hands off to an agent the provider does not serve on its own account, and back onto the provider', async () => {
      const { id: providerId } = await providers.save(gateway())
      const created = await service.create('claude', [root], undefined, { modelProvider: providerId })
      const [first] = service.stages(created.id)
      await service.send(created.id, 'Build an API')
      await settle()
      const codex = await codexOpens(service.handoff(created.id, 'codex', '', true))
      expect(codex.route).toMatchObject({ providerId, reason: 'agent-unsupported' })
      expect(service.stages(created.id).at(-1)?.route).toBeNull()
      expect(Object.values(lastSpawn().env ?? {})).not.toContain(KEY)
      const back = await service.handoff(created.id, 'claude', '', true)
      expect(back.route).toMatchObject({ reason: 'served' })
      expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: KEY })
      expect(lastSpawn().args).toEqual(expect.arrayContaining(['--resume', first!.providerSessionId]))
    })

    it('hands off onto the provider picked for the agent, over the account it last ran on here, and back to its own account', async () => {
      const { id: providerId } = await providers.save(gateway())
      const created = await service.create('claude', [root])
      const [first] = service.stages(created.id)
      await service.send(created.id, 'Build an API')
      await settle()
      await codexOpens(service.handoff(created.id, 'codex', '', true))
      await expect(service.handoff(created.id, 'claude', '', true, undefined, { modelProvider: 'nobody' })).rejects.toMatchObject({ reason: 'model-provider-unavailable' })
      const claude = await service.handoff(created.id, 'claude', '', true, undefined, { modelProvider: providerId })
      expect(claude).toMatchObject({ modelProvider: providerId, route: { providerId, reason: 'served' } })
      expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: KEY })
      // Its session on its own account would reach another account: it starts afresh from the handoff.
      expect(lastSpawn().args).not.toContain(first!.providerSessionId)
      await expect(service.handoff(created.id, 'codex', '', true, undefined, { modelProvider: providerId })).rejects.toMatchObject({ reason: 'model-provider-agent-unsupported' })
      const codex = await codexOpens(service.handoff(created.id, 'codex', '', true, undefined, { modelProvider: null }))
      expect(codex.modelProvider).toBeNull()
      expect(service.stages(created.id).at(-1)?.route).toBeNull()
      expect(Object.values(lastSpawn().env ?? {})).not.toContain(KEY)
    })

    it('sends small jobs where the provider says: its small model with its headers, the agent\'s own account, or nowhere', async () => {
      const saved = await providers.save(gateway({ headers: { 'User-Agent': 'proxy-client/1' } }))
      const created = await service.create('claude', [root], undefined, { modelProvider: saved.id })
      expect(service.quickProvider(created.id)).toMatchObject({ model: 'gw-small', headers: { 'User-Agent': 'proxy-client/1' } })
      await providers.save(gateway({ id: saved.id, apiKey: null, smallJobs: 'account' }))
      expect(service.quickProvider(created.id)).toBeUndefined()
      await providers.save(gateway({ id: saved.id, apiKey: null, smallJobs: 'off' }))
      expect(() => service.quickProvider(created.id)).toThrow(expect.objectContaining({ reason: 'model-provider-small-jobs-off' }))
      expect(() => service.quickProviderFor(saved.id, 'claude')).toThrow(expect.objectContaining({ reason: 'model-provider-small-jobs-off' }))
    })

    it('starts afresh from a handoff once the provider\'s address changed, and not at all once it is gone', async () => {
      const saved = await providers.save(gateway())
      const created = await service.create('claude', [root], undefined, { modelProvider: saved.id })
      await service.send(created.id, 'Fix the build')
      await settle()
      await service.stop(created.id)
      await providers.save(gateway({ id: saved.id, apiKey: 'sk-gateway-moved', anthropic: { baseUrl: 'http://127.0.0.1:4001', auth: 'auth_token', env: {} } }))
      const moved = await service.continue(created.id)
      expect(lastSpawn().args).not.toContain('--resume')
      expect(handoffFile(moved.sessionId!)).toContain('Fix the build')
      await service.stop(created.id)
      await providers.remove(saved.id)
      expect(service.get(created.id).route).toMatchObject({ reason: 'unavailable', name: 'Gateway' })
      await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'model-provider-unavailable' })
    })

    it('starts on the provider\'s default model, saying so, once the model it last ran is no longer served', async () => {
      const saved = await providers.save(gateway())
      const created = await service.create('claude', [root], undefined, { modelProvider: saved.id, model: 'gw-small' })
      expect(lastSpawn().args).toEqual(expect.arrayContaining(['--model', 'gw-small']))
      await service.stop(created.id)
      await providers.save(gateway({ id: saved.id, apiKey: null, models: [{ id: 'gw-big', label: 'GW Big', contextWindow: null, maxOutput: null, efforts: [] }], smallModel: 'gw-big' }))
      await service.continue(created.id)
      expect(lastSpawn().args).toEqual(expect.arrayContaining(['--model', 'gw-big']))
      expect(lastSpawn().args).not.toContain('gw-small')
      const notices = service.chatPage(created.id).items.flatMap((item) => (item.kind === 'notice' ? [item.text] : []))
      expect(notices).toContain('服务商不再提供上次用的模型 gw-small，这次改用它的默认模型 GW Big')
    })

    it('validates and resumes a legacy 1M provider selection with its effort', async () => {
      const model = 'claude-opus-5-5[1M]'
      const saved = await providers.save(gateway({ models: [
        { id: 'gw-big', label: 'GW Big', contextWindow: null, maxOutput: null, efforts: [] },
        { id: 'claude-opus-5-5', label: null, contextWindow: 1_000_000, maxOutput: null, efforts: ['high'] }
      ], smallModel: 'gw-big' }))
      await expect(service.validateStartOptions('claude', { model, effort: 'high' }, saved.id)).resolves.toBeUndefined()
      const created = await service.create('claude', [root], undefined, { modelProvider: saved.id })
      await service.stop(created.id)
      store.setChatOptions(created.id, { claude: { model, effort: 'high' } })
      await service.continue(created.id)
      expect(lastSpawn().args).toEqual(expect.arrayContaining(['--model', 'claude-opus-5-5[1m]', '--effort', 'high']))
      expect(service.chatPage(created.id).items.some((item) => item.kind === 'notice' && item.text.includes('服务商不再提供上次用的模型'))).toBe(false)
    })

    it('refuses a provider that does not serve the agent, and offers each agent the provider\'s models', async () => {
      const { id: providerId } = await providers.save(gateway())
      await expect(service.create('codex', [root], undefined, { modelProvider: providerId })).rejects.toMatchObject({ reason: 'model-provider-agent-unsupported' })
      await expect(service.create('claude', [root], undefined, { modelProvider: 'nobody' })).rejects.toMatchObject({ reason: 'model-provider-unavailable' })
      expect((await service.chatCatalog('claude', providerId))?.models.map((model) => [model.id, model.isDefault])).toEqual([['gw-big', true], ['gw-small', false]])
      expect(await service.chatCatalog('codex', providerId)).toBeNull()
      await expect(service.create('claude', [root], undefined, { modelProvider: providerId, model: 'sonnet' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    })

    describe('with models saved in settings since its stage started (#544)', () => {
      const row = (id: string) => ({ id, label: null, contextWindow: null, maxOutput: null, efforts: [] })

      it('picks from the provider\'s models as saved now once stopped, and starts on the one picked', async () => {
        const saved = await providers.save(gateway())
        const created = await service.create('claude', [root], undefined, { modelProvider: saved.id })
        await service.send(created.id, 'Fix the build')
        await settle()
        await service.stop(created.id)
        await providers.save(gateway({ id: saved.id, apiKey: null, models: [row('gw-big'), row('gw-new')], smallModel: 'gw-big' }))
        await expect(service.setOption(created.id, 'model', 'gw-small')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
        await service.setOption(created.id, 'model', 'gw-new')
        await service.continue(created.id)
        expect(lastSpawn().args).toEqual(expect.arrayContaining(['--model', 'gw-new']))
      })

      it('lets go of an idle stage that started before the provider had the model, and resumes the conversation on it', async () => {
        const saved = await providers.save(gateway())
        const created = await service.create('claude', [root], undefined, { modelProvider: saved.id })
        const [first] = service.stages(created.id)
        await service.send(created.id, 'Fix the build')
        await settle()
        await providers.save(gateway({ id: saved.id, apiKey: null, models: [...gateway().models, row('gw-new')] }))
        await service.setOption(created.id, 'model', 'gw-new')
        // Let go, not restarted: the next message starts it again.
        expect(service.get(created.id).sessionId).toBeNull()
        await service.continue(created.id)
        expect(lastSpawn().args).toEqual(expect.arrayContaining(['--resume', first!.providerSessionId, '--model', 'gw-new']))
      })

      it('refuses a model the provider no longer lists, though the running stage started with it', async () => {
        const saved = await providers.save(gateway())
        const created = await service.create('claude', [root], undefined, { modelProvider: saved.id })
        await service.send(created.id, 'Fix the build')
        await settle()
        await providers.save(gateway({ id: saved.id, apiKey: null, models: [row('gw-big')], smallModel: 'gw-big' }))
        await expect(service.setOption(created.id, 'model', 'gw-small')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
        expect(service.get(created.id).sessionId).not.toBeNull()
      })

      it('refuses a busy stage the model needs restarting for, leaving it running', async () => {
        const saved = await providers.save(gateway())
        const created = await service.create('claude', [root], undefined, { modelProvider: saved.id })
        await providers.save(gateway({ id: saved.id, apiKey: null, models: [...gateway().models, row('gw-new')] }))
        daemon.reply = () => {}
        await service.send(created.id, 'still working')
        await expect(service.setOption(created.id, 'model', 'gw-new')).rejects.toMatchObject({ reason: 'chat-busy' })
        expect(service.get(created.id).sessionId).not.toBeNull()
      })
    })

    it('forks onto the same provider, taking the session over only on its route', async () => {
      const { id: providerId } = await providers.save(gateway())
      const source = await service.create('claude', [], undefined, { modelProvider: providerId })
      await service.send(source.id, 'first')
      await settle()
      const stage = service.stages(source.id).at(-1)!
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant')!
      const fork = await service.fork(source.id, stage.id, reply.id)
      expect(fork).toMatchObject({ modelProvider: providerId, route: { reason: 'served' } })
      expect(lastSpawn().args).toEqual(expect.arrayContaining(['--resume', stage.providerSessionId, '--fork-session']))
      expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: KEY })
      expect(service.stages(fork.id).every((each) => each.route?.providerId === providerId)).toBe(true)
    })

    it('says an edit that forks starts from a handoff once the session ran on another route', async () => {
      const saved = await providers.save(gateway())
      const source = await service.create('claude', [root], undefined, { modelProvider: saved.id })
      await service.send(source.id, 'first')
      await settle()
      await service.send(source.id, 'second')
      await settle()
      await service.stop(source.id)
      await providers.save(gateway({ id: saved.id, apiKey: 'sk-gateway-moved', anthropic: { baseUrl: 'http://127.0.0.1:4001', auth: 'auth_token', env: {} } }))
      await service.continue(source.id)
      const second = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'second')!
      expect(await service.rewindCheck(source.id, second.stageId, second.id)).toMatchObject({ inPlace: false, forkHandoff: true })
      const fork = await service.fork(source.id, second.stageId, second.id)
      expect(lastSpawn().args).not.toContain('--resume')
      expect(handoffFile(service.get(fork.id).sessionId!)).toContain('first')
    })

    it('reuses observed model efforts on a provider when the provider left efforts empty, while preserving explicit provider efforts', async () => {
      const gemini = await providers.save({
        id: null, name: 'Gemini', preset: 'custom', apiKey: KEY, agents: ['antigravity'],
        anthropic: null, openai: null, gemini: { baseUrl: 'https://generativelanguage.googleapis.com' },
        models: [
          { id: 'gemini-4-neon', label: 'Neon', contextWindow: null, maxOutput: null, efforts: [] },
          { id: 'gemini-4-carbon', label: 'Carbon', contextWindow: null, maxOutput: null, efforts: ['low'] }
        ],
        defaultModel: 'gemini-4-neon', smallModel: 'gemini-4-carbon'
      })
      const catalog = vi.spyOn(antigravity, 'catalog').mockResolvedValueOnce({
        models: [
          { id: 'gemini-4-neon', label: 'Gemini 4 Neon', description: null, efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
          { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', description: null, efforts: ['low', 'medium', 'high'], isDefault: false }
        ]
      })
      try {
        await service.chatCatalog('antigravity')
        const offered = await service.chatCatalog('antigravity', gemini.id)
        expect(offered?.models.map((model) => [model.id, model.efforts])).toEqual([
          ['gemini-4-neon', ['low', 'medium', 'high', 'xhigh']],
          ['gemini-4-carbon', ['low']]
        ])
        await expect(service.validateStartOptions('antigravity', { permissionMode: 'acceptEdits', model: 'gemini-4-neon', effort: 'xhigh' }, gemini.id)).resolves.toBeUndefined()
        await expect(service.validateStartOptions('antigravity', { permissionMode: 'auto', model: 'gemini-4-neon', effort: 'xhigh' }, gemini.id)).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      } finally {
        catalog.mockRestore()
      }
    })

    describe('for ZCode, which runs each model at its own reasoning levels', () => {
      const LEVELS = ['low', 'high', 'max']
      const glm = () => gateway({ name: 'GLM', agents: ['zcode', 'claude'], models: [{ id: 'glm-5.4', label: null, contextWindow: null, maxOutput: null, efforts: ['high'] }], defaultModel: 'glm-5.4', smallModel: 'glm-5.4' })
      const efforts = async (agent: 'zcode' | 'claude', providerId: string) => (await service.chatCatalog(agent, providerId))?.models.map((model) => [model.id, model.efforts])
      const levels = (id: string) => ({ models: [{ id, label: 'glm-5.4', description: null, efforts: LEVELS, isDefault: true, autoMode: true }] })

      it('offers the levels ZCode reported for the provider\'s model over the provider\'s efforts', async () => {
        const saved = await providers.save(glm())
        const id = `antumi-${saved.id}/glm-5.4`
        // Not answered on the provider: what ZCode reported elsewhere for the model stands.
        const probe = vi.spyOn(zcode, 'providerCatalog').mockResolvedValue(null)
        const own = vi.spyOn(zcode, 'catalog').mockResolvedValueOnce(levels(id))
        try {
          await service.chatCatalog('zcode')
          expect(await efforts('zcode', saved.id)).toEqual([[id, LEVELS]])
          // Others run on what the provider lists.
          expect(await efforts('claude', saved.id)).toEqual([['glm-5.4', ['high']]])
        } finally { own.mockRestore() }
      })

      it('asks ZCode on the provider once a revision, in a launch folder removed after', async () => {
        const saved = await providers.save(glm())
        const id = `antumi-${saved.id}/glm-5.4`
        const folders: string[] = []
        const probe = vi.spyOn(zcode, 'providerCatalog').mockImplementation(async (stage, provider) => {
          expect(provider).toMatchObject({ providerId: saved.id, apiKey: KEY })
          const dir = launchDir(stage)
          mkdirSync(dir, { recursive: true })
          writeFileSync(path.join(dir, 'provider_config.json'), KEY)
          folders.push(dir)
          return levels(id)
        })
        expect(await efforts('zcode', saved.id)).toEqual([[id, LEVELS]])
        expect(await efforts('zcode', saved.id)).toEqual([[id, LEVELS]])
        expect(probe).toHaveBeenCalledTimes(1)
        expect(folders.length).toBe(1)
        expect(existsSync(folders[0]!)).toBe(false)
        await expect(service.validateStartOptions('zcode', { model: id, effort: 'max' }, saved.id)).resolves.toBeUndefined()
        await expect(service.validateStartOptions('zcode', { model: id, effort: 'medium' }, saved.id)).rejects.toMatchObject({ reason: 'chat-option-invalid' })
        expect(probe).toHaveBeenCalledTimes(1)
        await providers.save({ ...glm(), id: saved.id, apiKey: null })
        await service.chatCatalog('zcode', saved.id)
        expect(probe).toHaveBeenCalledTimes(2)
      })

      it('offers the provider\'s efforts where ZCode could not be asked, and asks again next time', async () => {
        const saved = await providers.save(glm())
        const id = `antumi-${saved.id}/glm-5.4`
        const probe = vi.spyOn(zcode, 'providerCatalog').mockRejectedValueOnce(new Rejection('zcode-cli-missing')).mockResolvedValueOnce(null).mockResolvedValueOnce(levels(id))
        expect(await efforts('zcode', saved.id)).toEqual([[id, ['high']]])
        expect(await efforts('zcode', saved.id)).toEqual([[id, ['high']]])
        expect(await efforts('zcode', saved.id)).toEqual([[id, LEVELS]])
        expect(probe).toHaveBeenCalledTimes(3)
      })
    })

    describe('its private home, which a gateway it started has to come down before', () => {
      const home = (id: string) => path.join(root, 'sessions', id, 'hermes-home')
      // A conversation on a provider, its stage opened on that provider, and nothing running behind it.
      async function on(saved: ModelProvider): Promise<Conversation> {
        const chat = await service.create('hermes', [root], true, { permissionMode: 'auto', modelProvider: saved.id, deferStart: true })
        store.startStage(chat.id, 'hermes', null, 0, undefined, false, providerRoute(saved, providerEndpoint(saved, 'hermes')!))
        return chat
      }

      // A provider store that tells the conversation service whenever a save writes another key, as the
      // settings window's does.
      async function keyed(): Promise<ModelProviderStore> {
        const keys = new CredentialStore(path.join(root, 'credentials.json'))
        await keys.load()
        let seq = 0
        const settings = new ModelProviderStore(path.join(root, 'model-providers.json'), keys, () => {}, (kind) => `${kind}-${++seq}`,
          async (id) => { await service.providerCredentialsChanged(id) })
        await settings.load()
        service.setModelProviders(settings)
        return settings
      }

      it('stops the gateway before the home goes, and takes the rest of the conversation with it', async () => {
        const saved = await providers.save(gateway({ agents: ['hermes'] }))
        const chat = await on(saved)
        mkdirSync(home(chat.id), { recursive: true })
        const asked: string[] = []
        vi.spyOn(hermes.launch!, 'cleanup').mockImplementation(async (stage, reason) => {
          asked.push(`${reason}:${existsSync(home(stage.conversationId)) ? 'home' : 'gone'}`)
          return true
        })

        await service.delete(chat.id)

        expect(asked).toEqual(['delete:home'])
        expect(existsSync(home(chat.id))).toBe(false)
        expect(store.get(chat.id)).toBeNull()
        // What no gateway is running in goes with the conversation.
        expect(existsSync(path.join(root, 'sessions', chat.id, 'stages'))).toBe(false)
      })

      it('keeps the home a gateway that will not come down is still running in', async () => {
        const saved = await providers.save(gateway({ agents: ['hermes'] }))
        const chat = await on(saved)
        mkdirSync(home(chat.id), { recursive: true })
        vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(false)

        await service.delete(chat.id)

        expect(existsSync(home(chat.id))).toBe(true)
        expect(existsSync(path.join(root, 'sessions', chat.id, 'stages'))).toBe(false)
        expect(store.get(chat.id)).toBeNull()
      })

      it('stops the old gateway before it starts on another provider', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await providers.save(onHost('Gateway B', '4002', 'sk-b'))
        const chat = await on(a)
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(false)
        const before = daemon.spawns.length

        // A gateway still serving on A's key and address is not something B may start over: the conversation
        // stays where it is, and the user retries once that gateway has gone.
        await expect(service.setModelProvider(chat.id, b.id)).rejects.toMatchObject({ reason: 'provider-route-busy' })
        expect(service.get(chat.id).modelProvider).toBe(a.id)
        expect(daemon.spawns).toHaveLength(before)
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id }), 'route')
        // A refused switch picks nothing: the conversation goes on running on the provider it stayed on.
        expect(store.chatOptions(chat.id).providerExplicit ?? false).toBe(false)

        // Its CLI is answered the way Hermes answers an ACP client: the handshake, then the session.
        const order: string[] = []
        cleanup.mockImplementation(async () => { order.push('cleanup'); return true })
        const request = daemon.request
        vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
          if (method.startsWith('spawn')) order.push('spawn')
          const result = await request(method, params)
          const write = method === 'write' ? daemon.writes.at(-1) : undefined
          if (!write?.frame || typeof write.frame !== 'object') return result
          const id = Reflect.get(write.frame, 'id')
          const call = Reflect.get(write.frame, 'method')
          if (call === 'initialize') {
            daemon.emit(write.sessionId, { id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
          }
          if (call === 'authenticate' || call === 'session/set_mode' || call === 'session/set_config_option') daemon.emit(write.sessionId, { id, result: {} })
          if (call === 'session/new' || call === 'session/load' || call === 'session/resume') {
            daemon.emit(write.sessionId, { id, result: { sessionId: 'thread', modes: { currentModeId: 'default', availableModes: ['default', 'accept_edits', 'dont_ask'].map((each) => ({ id: each, name: each })) } } })
          }
          if (call === 'session/prompt') daemon.emit(write.sessionId, { id, result: { stopReason: 'end_turn' } })
          return result
        })
        vi.spyOn(hermes.launch!, 'prepare').mockImplementation(async (_stage, _mcp, launch) => ({
          command: 'hermes', args: ['acp'], ...(launch.provider ? { env: hermesProviderEnv(launch.provider) } : {})
        }))

        const switched = await service.setModelProvider(chat.id, b.id)

        expect(switched.modelProvider).toBe(b.id)
        expect(order.indexOf('cleanup')).toBeLessThan(order.indexOf('spawn'))
        // The start the switch leads to finds its route already released, so the gateway is not asked to go twice.
        expect(order.filter((step) => step === 'cleanup')).toHaveLength(1)
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_API_KEY: 'sk-b' })
        expect(lastSpawn().env?.ANTHROPIC_BASE_URL).toContain('4002')
      })

      it('refuses a route switch a gateway it cannot answer about is still serving on', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await providers.save(onHost('Gateway B', '4002', 'sk-b'))
        const chat = await on(a)
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockRejectedValue(new Error('probe failed'))
        const before = daemon.spawns.length

        // An ask that cannot be answered tells nothing of whether the gateway went, and a gateway still serving on
        // A's key is not something B may start over: the user retries once the ask could be answered.
        await expect(service.setModelProvider(chat.id, b.id)).rejects.toMatchObject({ reason: 'provider-route-busy' })

        expect(service.get(chat.id).modelProvider).toBe(a.id)
        expect(daemon.spawns).toHaveLength(before)
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id }), 'route')
      })

      it('takes the provider back when the start cannot confirm the home', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await providers.save(onHost('Gateway B', '4002', 'sk-b'))
        const chat = await on(a)
        vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(true)
        vi.spyOn(hermes.launch!, 'prepare').mockRejectedValue(new Rejection('provider-route-busy', '无法确认上一个服务商的网关是否已退出，请稍后再试'))

        // The gateway went, and the start it clears the way for still cannot confirm the home: the switch is taken
        // back with it, so the conversation is not left named for a provider nothing started on.
        await expect(service.setModelProvider(chat.id, b.id)).rejects.toMatchObject({ reason: 'provider-route-busy' })

        expect(service.get(chat.id).modelProvider).toBe(a.id)
        expect(service.get(chat.id).agent).toBe('hermes')
        expect(store.stages(chat.id)).toHaveLength(1)
      })

      // A handoff and a task start have their own way in, so each releases the old route itself.
      it('hands a conversation to another agent on another provider only once the old gateway is gone', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes', 'claude'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await providers.save(onHost('Gateway B', '4002', 'sk-b'))
        const chat = await on(a)
        const previous = store.latestStage(chat.id, 'hermes')!
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(false)
        const before = daemon.spawns.length

        // The stage a handoff leaves belongs to Hermes, so Hermes is what is asked, and a gateway still serving on
        // A's key and address is not something B may start over.
        await expect(service.handoff(chat.id, 'claude', '', false, undefined, { modelProvider: b.id })).rejects
          .toMatchObject({ reason: 'provider-route-busy' })
        expect(daemon.spawns).toHaveLength(before)
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id, stageId: previous.id }), 'route')
        // A refused handoff takes back the provider it would have put on the conversation: it stays on the one it
        // ran on, with its agent and its one stage.
        expect(service.get(chat.id).modelProvider).toBe(a.id)
        expect(service.get(chat.id).agent).toBe('hermes')
        expect(store.stages(chat.id)).toHaveLength(1)

        cleanup.mockResolvedValue(true)
        const handed = await service.handoff(chat.id, 'claude', '', false, undefined, { modelProvider: b.id })

        expect(handed).toMatchObject({ agent: 'claude', modelProvider: b.id })
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'sk-b' })
        expect(lastSpawn().env?.ANTHROPIC_BASE_URL).toContain('4002')
      })

      it('leaves the gateway alone when the agent taking over runs on the route the conversation already has', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes', 'claude'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const chat = await on(a)
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup')

        // The handoff keeps the conversation on the provider it already runs on, so there is no old gateway to
        // bring down: taking the conversation over is not a route switch.
        const handed = await service.handoff(chat.id, 'claude', '', false)

        expect(handed).toMatchObject({ agent: 'claude', modelProvider: a.id })
        expect(cleanup).not.toHaveBeenCalled()
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'sk-a' })
      })

      it('brings down the gateway the agent it hands the conversation back to left on another provider', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes', 'claude'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await providers.save(onHost('Gateway B', '4002', 'sk-b'))
        const chat = await on(a)
        const previous = store.latestStage(chat.id, 'hermes')!

        // A handoff on the provider the conversation already runs on takes nothing down, and a switch of provider
        // only asks the agent taking the conversation over, which starts no gateway of its own.
        await service.handoff(chat.id, 'claude', '', false)
        await service.setModelProvider(chat.id, b.id)

        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(false)
        const prepare = vi.spyOn(hermes.launch!, 'prepare').mockRejectedValue(new Rejection('test-would-start', 'must not start'))
        const before = daemon.spawns.length

        // The conversation's newest stage runs on B, but the stage Hermes would attach to is still the one it opened
        // on A, and the gateway it left there serves on A's key: it has to go before Hermes runs on B.
        await expect(service.handoff(chat.id, 'hermes', '', false)).rejects.toMatchObject({ reason: 'provider-route-busy' })
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id, stageId: previous.id }), 'route')
        expect(prepare).not.toHaveBeenCalled()
        expect(daemon.spawns).toHaveLength(before)
        // Nothing opened on the refused handoff, so the stage Hermes has no gateway for is still the one on A, and
        // the provider the conversation runs on is the one the switch left it on.
        expect(store.latestStage(chat.id, 'hermes')).toMatchObject({ id: previous.id })
        expect(service.get(chat.id).modelProvider).toBe(b.id)
      })

      it('starts a task on another provider only once the gateway the stage it leaves is gone', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes', 'claude'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await providers.save(onHost('Gateway B', '4002', 'sk-b'))
        const taskId = 'task-reroute-hermes'
        const chat = store.create('hermes', realpathSync(root), [realpathSync(root)], randomUUID(), {}, { id: taskId, title: 'Hermes task' })
        store.setModelProvider(chat.id, a.id)
        store.startStage(chat.id, 'hermes', null, 0, undefined, false, providerRoute(a, providerEndpoint(a, 'hermes')!))
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(false)
        const before = daemon.spawns.length

        // A task's handoff to another agent names the provider the task runs on, and a gateway still serving on A's
        // key and address is not something B may start over.
        const reroute = () => service.startForTask({ id: taskId, title: 'Hermes task', agent: 'claude' },
          { cwd: root, extraDirs: [], planOnly: false, session: 'resume', handoffProvider: b.id })
        await expect(reroute()).rejects.toMatchObject({ reason: 'provider-route-busy' })
        expect(daemon.spawns).toHaveLength(before)
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id }), 'route')
        // A refused reroute takes the provider back, so the task's conversation stays on the one it ran on, with
        // its agent and its one stage.
        expect(service.get(chat.id).modelProvider).toBe(a.id)
        expect(service.get(chat.id).agent).toBe('hermes')
        expect(store.stages(chat.id)).toHaveLength(1)

        cleanup.mockResolvedValue(true)
        const started = await reroute()

        expect(started).toMatchObject({ agent: 'claude', modelProvider: b.id })
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'sk-b' })
        expect(lastSpawn().env?.ANTHROPIC_BASE_URL).toContain('4002')
      })

      it('stops only the private gateways of the conversations a changed key is no longer theirs', async () => {
        const rotated = await keyed()
        const first = await rotated.save(gateway({ name: 'Gateway A', agents: ['hermes'] }))
        const second = await rotated.save(gateway({ name: 'Gateway B', agents: ['hermes'] }))
        const one = await on(first)
        const two = await on(second)
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(true)

        await rotated.save(gateway({ id: first.id, name: 'Gateway A', agents: ['hermes'], apiKey: 'sk-gateway-rotated' }))

        expect(cleanup.mock.calls.map(([stage]) => stage.conversationId)).toEqual([one.id])
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: one.id }), 'credentials')
        // The other provider's conversation is untouched: it still runs on the key it started on.
        expect(store.latestStage(two.id, 'hermes')?.route?.providerId).toBe(second.id)
        // An edit that leaves the key alone stops nothing: both still run on the key they started on.
        cleanup.mockClear()
        await rotated.save(gateway({ id: first.id, name: 'Gateway A', agents: ['hermes'], apiKey: null }))
        expect(cleanup).not.toHaveBeenCalled()
        // Going does stop it, on the key the rotation just wrote.
        await service.delete(one.id)
        expect(cleanup).toHaveBeenCalledTimes(1)
        expect(cleanup).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: one.id }), 'delete')
      })

      it('leaves a key rotating under a provider the conversation has moved off alone', async () => {
        const rotated = await keyed()
        const first = await rotated.save(gateway({ name: 'Gateway A', agents: ['hermes'] }))
        const second = await rotated.save(gateway({ name: 'Gateway B', agents: ['hermes'] }))
        const chat = await service.create('hermes', [root], true, { permissionMode: 'auto', modelProvider: second.id, deferStart: true })
        // The conversation opened on A and has since been moved to B: the stage it left behind stays on record,
        // on the route it opened on.
        store.startStage(chat.id, 'hermes', null, 0, undefined, false, providerRoute(first, providerEndpoint(first, 'hermes')!))
        store.startStage(chat.id, 'hermes', null, 1, undefined, false, providerRoute(second, providerEndpoint(second, 'hermes')!))
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(true)

        // What A's new key has to do with nothing here: the gateway this conversation would reopen on runs on B's.
        await rotated.save(gateway({ id: first.id, name: 'Gateway A', agents: ['hermes'], apiKey: 'sk-gateway-rotated' }))
        expect(cleanup).not.toHaveBeenCalled()

        // B's own key going does stop it, and only the newest stage's route decides that.
        await rotated.save(gateway({ id: second.id, name: 'Gateway B', agents: ['hermes'], apiKey: 'sk-gateway-rotated' }))
        expect(cleanup).toHaveBeenCalledTimes(1)
        expect(cleanup).toHaveBeenCalledWith(
          expect.objectContaining({ conversationId: chat.id, stageId: store.latestStage(chat.id, 'hermes')!.id }),
          'credentials'
        )
      })

      it('does not stop a conversation a key rotation would have taken down with it', async () => {
        const rotated = await keyed()
        const onHost = (name: string, port: string, apiKey: string, id: string | null = null) => gateway({
          id, name, agents: ['hermes', 'zcode'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await rotated.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await rotated.save(onHost('Gateway B', '4002', 'sk-b'))
        // The conversation opened on A under Hermes, and has since been handed off: the stage on A keeps that
        // provider on record, while ZCode is what runs here now, on B.
        const chat = await on(a)
        store.update(chat.id, { agent: 'zcode' })
        store.startStage(chat.id, 'zcode', null, 1, undefined, false, providerRoute(b, providerEndpoint(b, 'zcode')!))
        store.setModelProvider(chat.id, b.id)
        const stop = vi.spyOn(service, 'stop')
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(true)

        // Rotating A's key has to leave the conversation running on B alone: the stage on A is a stage a switch
        // away left behind, and the gateway the conversation would reopen on runs on B's key.
        await rotated.save(onHost('Gateway A', '4001', 'sk-a2', a.id))

        expect(stop).not.toHaveBeenCalled()
        expect(cleanup).toHaveBeenCalledWith(
          expect.objectContaining({ conversationId: chat.id, stageId: store.latestStage(chat.id, 'hermes')!.id }),
          'credentials'
        )
        expect(cleanup).toHaveBeenCalledTimes(1)
        // Only the stage on A's key is released, and the conversation on B keeps running on its own key.
        expect(service.get(chat.id)).toMatchObject({ agent: 'zcode', modelProvider: b.id })
        expect(store.latestStage(chat.id, 'zcode')?.route?.providerId).toBe(b.id)
      })

      it.each(['chat-stop-timeout', 'conversation-running'] as const)('leaves the gateway alone when the conversation cannot be stopped (%s)', async (reason) => {
        const rotated = await keyed()
        const saved = await rotated.save(gateway({ agents: ['hermes'] }))
        const chat = await on(saved)
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(true)
        const mark = vi.spyOn(hermes.launch!, 'markStale').mockResolvedValue(undefined)
        const refused = reason === 'chat-stop-timeout' ? new Rejection(reason, '尚未确认智能体已停止，请重试') : new Rejection(reason)
        vi.spyOn(service, 'stop').mockRejectedValue(refused)

        await expect(rotated.save(gateway({ id: saved.id, name: 'Gateway', agents: ['hermes'], apiKey: 'sk-rotated' }))).resolves.toBeDefined()

        // Nothing the gateway holds goes down before the process on the old key is confirmed gone: a gateway
        // left running on that key is left alone rather than restarted under it.
        expect(cleanup).not.toHaveBeenCalled()
        // What stays running on the old key leaves the mark behind instead, so the next start on a provider
        // waits for it rather than attaching to it.
        expect(mark).toHaveBeenCalledWith(expect.objectContaining({
          conversationId: chat.id,
          stageId: store.latestStage(chat.id, 'hermes')!.id
        }))
      })

      it('turns away a launch that began before the key changed', async () => {
        const rotated = await keyed()
        const saved = await rotated.save(gateway({ agents: ['hermes'] }))
        const chat = await on(saved)
        let release!: () => void
        const gate = new Promise<void>((resolve) => { release = resolve })
        const mark = vi.spyOn(hermes.launch!, 'markStale').mockResolvedValue(undefined)
        vi.spyOn(hermes.launch!, 'prepare').mockImplementation(async (_stage, _mcp, launch) => {
          await gate
          return { command: 'hermes', args: ['acp'], ...(launch.provider ? { env: hermesProviderEnv(launch.provider) } : {}) }
        })
        const before = daemon.spawns.length
        const starting = service.continue(chat.id)
        await expect.poll(() => vi.mocked(hermes.launch!.prepare!).mock.calls.length).toBe(1)
        // Rotating the key while the start is still preparing: stop() cannot stop a process not yet spawned.
        await rotated.save(gateway({ id: saved.id, name: 'Gateway', agents: ['hermes'], apiKey: 'sk-rotated' }))
        release()
        await expect(starting).rejects.toMatchObject({ reason: 'provider-route-busy' })
        expect(daemon.spawns).toHaveLength(before)
        expect(mark).toHaveBeenCalled()
      })

      it('stops the live ACP before the gateway when the provider changes', async () => {
        const onHost = (name: string, port: string, apiKey: string) => gateway({
          name, agents: ['hermes'], apiKey,
          anthropic: { baseUrl: `http://127.0.0.1:${port}`, auth: 'auth_token', env: {} }
        })
        const a = await providers.save(onHost('Gateway A', '4001', 'sk-a'))
        const b = await providers.save(onHost('Gateway B', '4002', 'sk-b'))
        // Its CLI is answered the way Hermes answers an ACP client: the handshake, then the session.
        const order: string[] = []
        const request = daemon.request
        vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
          if (method === 'kill') order.push('stop')
          if (method.startsWith('spawn')) order.push('spawn')
          const result = await request(method, params)
          const write = method === 'write' ? daemon.writes.at(-1) : undefined
          if (!write?.frame || typeof write.frame !== 'object') return result
          const id = Reflect.get(write.frame, 'id')
          const call = Reflect.get(write.frame, 'method')
          if (call === 'initialize') {
            daemon.emit(write.sessionId, { id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
          }
          if (call === 'authenticate' || call === 'session/set_mode' || call === 'session/set_config_option') daemon.emit(write.sessionId, { id, result: {} })
          if (call === 'session/new' || call === 'session/load' || call === 'session/resume') {
            daemon.emit(write.sessionId, { id, result: { sessionId: 'thread', modes: { currentModeId: 'default', availableModes: ['default', 'accept_edits', 'dont_ask'].map((each) => ({ id: each, name: each })) } } })
          }
          if (call === 'session/prompt') daemon.emit(write.sessionId, { id, result: { stopReason: 'end_turn' } })
          return result
        })
        vi.spyOn(hermes.launch!, 'prepare').mockImplementation(async (_stage, _mcp, launch) => ({
          command: 'hermes', args: ['acp'], ...(launch.provider ? { env: hermesProviderEnv(launch.provider) } : {})
        }))
        vi.spyOn(hermes.launch!, 'cleanup').mockImplementation(async () => { order.push('cleanup'); return true })
        const chat = await service.create('hermes', [root], true, { permissionMode: 'auto', modelProvider: a.id })
        const oldSessionId = service.get(chat.id).sessionId
        expect(oldSessionId).not.toBeNull()
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_API_KEY: 'sk-a' })
        order.length = 0

        await service.setModelProvider(chat.id, b.id)

        // A process still running on the old key would reconnect and start its gateway again from an environment
        // that still holds it, so the process goes before the gateway, and the gateway before the new route.
        expect(order).toEqual(['stop', 'cleanup', 'spawn'])
        expect(daemon.killed.some((each) => each.sessionId === oldSessionId)).toBe(true)
        const moved = service.get(chat.id)
        expect(moved).toMatchObject({ modelProvider: b.id })
        expect(moved.sessionId).not.toBe(oldSessionId)
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_API_KEY: 'sk-b' })
        expect(lastSpawn().env?.ANTHROPIC_BASE_URL).toContain('4002')
      })

      it('reopens on the key just saved, not on one the old gateway still held', async () => {
        // Its CLI is answered the way Hermes answers an ACP client: the handshake, then the session.
        const request = daemon.request
        vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
          const result = await request(method, params)
          const write = method === 'write' ? daemon.writes.at(-1) : undefined
          if (!write?.frame || typeof write.frame !== 'object') return result
          const id = Reflect.get(write.frame, 'id')
          const call = Reflect.get(write.frame, 'method')
          if (call === 'initialize') {
            daemon.emit(write.sessionId, { id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
          }
          if (call === 'authenticate' || call === 'session/set_mode' || call === 'session/set_config_option') daemon.emit(write.sessionId, { id, result: {} })
          if (call === 'session/new' || call === 'session/load' || call === 'session/resume') {
            daemon.emit(write.sessionId, { id, result: { sessionId: 'thread', modes: { currentModeId: 'default', availableModes: ['default', 'accept_edits', 'dont_ask'].map((each) => ({ id: each, name: each })) } } })
          }
          if (call === 'session/prompt') daemon.emit(write.sessionId, { id, result: { stopReason: 'end_turn' } })
          return result
        })
        // Its private home is the one Antumi's launcher builds, and the key it hands the CLI is the store's.
        vi.spyOn(hermes.launch!, 'prepare').mockImplementation(async (_stage, _mcp, launch) => ({
          command: 'hermes', args: ['acp'], ...(launch.provider ? { env: hermesProviderEnv(launch.provider) } : {})
        }))
        const saved = await (await keyed()).save(gateway({ agents: ['hermes'], apiKey: KEY }))
        const chat = await service.create('hermes', [root], true, { permissionMode: 'auto', modelProvider: saved.id })
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_API_KEY: KEY })
        await service.stop(chat.id)
        const rotated = await keyed()
        await rotated.save(gateway({ id: saved.id, agents: ['hermes'], apiKey: 'sk-gateway-rotated' }))

        // The gateway on the old key was told to go before this start, so the new one opens on the new key.
        const reopened = await service.continue(chat.id)
        expect(reopened.sessionId).not.toBeNull()
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_API_KEY: 'sk-gateway-rotated' })
      })

      it('leaves a conversation of an agent with nothing beside its process running when a key rotates', async () => {
        // Claude starts nothing that outlives it: its next start reads the new key, so the turn it is on stays.
        const rotated = await keyed()
        const saved = await rotated.save(gateway({ agents: ['claude'], apiKey: KEY }))
        const chat = await service.create('claude', [root], true, { permissionMode: 'auto', modelProvider: saved.id })
        const sessionId = service.get(chat.id).sessionId
        expect(sessionId).not.toBeNull()

        await rotated.save(gateway({ id: saved.id, agents: ['claude'], apiKey: 'sk-rotated' }))

        expect(service.get(chat.id).sessionId).toBe(sessionId)
        expect(daemon.killed.some((each) => each.sessionId === sessionId)).toBe(false)
      })

      it('stops the ACP process before the gateway when a key rotates', async () => {
        // Its CLI is answered the way Hermes answers an ACP client: the handshake, then the session.
        const order: string[] = []
        const request = daemon.request
        vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
          if (method === 'kill') order.push('stop')
          const result = await request(method, params)
          const write = method === 'write' ? daemon.writes.at(-1) : undefined
          if (!write?.frame || typeof write.frame !== 'object') return result
          const id = Reflect.get(write.frame, 'id')
          const call = Reflect.get(write.frame, 'method')
          if (call === 'initialize') {
            daemon.emit(write.sessionId, { id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
          }
          if (call === 'authenticate' || call === 'session/set_mode' || call === 'session/set_config_option') daemon.emit(write.sessionId, { id, result: {} })
          if (call === 'session/new' || call === 'session/load' || call === 'session/resume') {
            daemon.emit(write.sessionId, { id, result: { sessionId: 'thread', modes: { currentModeId: 'default', availableModes: ['default', 'accept_edits', 'dont_ask'].map((each) => ({ id: each, name: each })) } } })
          }
          if (call === 'session/prompt') daemon.emit(write.sessionId, { id, result: { stopReason: 'end_turn' } })
          return result
        })
        vi.spyOn(hermes.launch!, 'prepare').mockImplementation(async (_stage, _mcp, launch) => ({
          command: 'hermes', args: ['acp'], ...(launch.provider ? { env: hermesProviderEnv(launch.provider) } : {})
        }))
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockImplementation(async () => { order.push('cleanup'); return true })
        const rotated = await keyed()
        const saved = await rotated.save(gateway({ agents: ['hermes'], apiKey: KEY }))
        const chat = await service.create('hermes', [root], true, { permissionMode: 'auto', modelProvider: saved.id })
        const oldSessionId = service.get(chat.id).sessionId
        expect(oldSessionId).not.toBeNull()
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_API_KEY: KEY })
        order.length = 0

        await rotated.save(gateway({ id: saved.id, agents: ['hermes'], apiKey: 'sk-rotated' }))

        // The process on the old key goes first: one still alive would reconnect and start the gateway again
        // from its own environment, which still holds the key just rotated away.
        expect(order).toEqual(['stop', 'cleanup'])
        expect(daemon.killed.some((each) => each.sessionId === oldSessionId)).toBe(true)
        expect(service.get(chat.id).sessionId).toBeNull()
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id }), 'credentials')

        const reopened = await service.continue(chat.id)
        expect(reopened.sessionId).not.toBeNull()
        expect(lastSpawn().env).toMatchObject({ ANTHROPIC_API_KEY: 'sk-rotated' })
      })

      it('refuses a switch to another provider while a launch has yet to open', async () => {
        const a = await providers.save(gateway({ name: 'Gateway A', agents: ['hermes'] }))
        const b = await providers.save(gateway({ name: 'Gateway B', agents: ['hermes'] }))
        const chat = await on(a)
        store.markLaunchPending(store.latestStage(chat.id, 'hermes')!.id, Date.now())
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(true)
        const before = daemon.spawns.length

        // A launch on the way up holds no session yet, so the conversation looks idle, but what it starts
        // will come up on the key it opened on: the switch waits for that launch to end.
        await expect(service.setModelProvider(chat.id, b.id)).rejects.toMatchObject({ reason: 'chat-busy' })

        expect(cleanup).not.toHaveBeenCalled()
        expect(daemon.spawns).toHaveLength(before)
        expect(service.get(chat.id).modelProvider).toBe(a.id)
        expect(store.pendingLaunch(chat.id)).not.toBeNull()
      })

      it('stops a launch still coming up on the old key before the gateway goes', async () => {
        const rotated = await keyed()
        const p = await rotated.save(gateway({ name: 'Gateway P', agents: ['hermes'], apiKey: 'sk-p' }))
        const q = await rotated.save(gateway({ name: 'Gateway Q', agents: ['hermes'], apiKey: 'sk-q' }))
        // The conversation opened on P and has since been moved to Q, while a launch on P has yet to open.
        const chat = await service.create('hermes', [root], true, { permissionMode: 'auto', modelProvider: q.id, deferStart: true })
        const stage = store.startStage(chat.id, 'hermes', null, 0, undefined, false, providerRoute(p, providerEndpoint(p, 'hermes')!))
        store.markLaunchPending(stage.id, Date.now())
        const stop = vi.spyOn(service, 'stop')
        const cleanup = vi.spyOn(hermes.launch!, 'cleanup').mockResolvedValue(true)

        // Q's key has nothing to do with it, but P's new key does: the launch that has yet to open would
        // start its gateway on that key, so the conversation goes first and its gateway only after.
        await rotated.save(gateway({ id: p.id, name: 'Gateway P', agents: ['hermes'], apiKey: 'sk-p-rotated' }))

        expect(stop).toHaveBeenCalledWith(chat.id)
        expect(stop.mock.invocationCallOrder[0]!).toBeLessThan(cleanup.mock.invocationCallOrder[0]!)
        // The stop went through the pending launch: nothing is left coming up on the key just rotated away.
        expect(store.pendingLaunch(chat.id)).toBeNull()
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id, stageId: stage.id }), 'credentials')
      })
    })
  })

  describe('forking at a message', () => {
    const userTexts = (id: string) => service.chatPage(id).items.flatMap((item) => (item.kind === 'user' ? [item.text] : []))
    const stageOf = (id: string) => service.stages(id).at(-1)!

    async function twoTurns() {
      const source = await service.create('claude', [])
      await service.send(source.id, 'first')
      await settle()
      await service.send(source.id, 'second')
      await settle()
      return source
    }

    it("forks through an agent's reply: the chat to there, the session from there, the same folder", async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant' && item.text === 'echo: first')!
      const fork = await service.fork(source.id, stage.id, reply.id)
      expect(fork).toMatchObject({ agent: 'claude', forkedFromId: source.id, title: `${service.get(source.id).title} · 分支`, titleLocked: true, workspacePath: source.workspacePath })
      expect(fork.projectPaths).toEqual(source.projectPaths)
      const spawn = daemon.spawns.at(-1)!
      expect(spawn.cwd).toBe(source.workspacePath)
      expect(spawn.args).toEqual(expect.arrayContaining(['--resume', stage.providerSessionId, '--resume-session-at', 'uuid-first', '--fork-session']))
      expect(spawn.args).not.toContain('--session-id')
      // The copied chat ends with the first turn; the second never happened here.
      expect(userTexts(fork.id)).toEqual(['first'])
      expect(service.chatPage(fork.id).items.filter((item) => item.kind === 'turn')).toHaveLength(1)
      expect(store.messages(fork.id).map((message) => message.text)).toEqual(['first', 'echo: first'])
      expect(service.stages(fork.id)).toHaveLength(2)
      expect(service.stages(fork.id)[0]?.endedAt).not.toBeNull()
      // The source goes on untouched.
      expect(userTexts(source.id)).toEqual(['first', 'second'])
      expect(service.get(source.id).sessionId).not.toBeNull()
    })

    it('forks before a user message, leaving that message for the user to send', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const second = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'second')!
      const fork = await service.fork(source.id, stage.id, second.id)
      await settle()
      expect(daemon.spawns.at(-1)!.args).toEqual(expect.arrayContaining(['--resume-session-at', 'uuid-first', '--fork-session']))
      expect(userTexts(fork.id)).toEqual(['first'])
      expect(service.chatPage(fork.id).items.filter((item) => item.kind === 'assistant').map((item) => item.text)).toEqual(['echo: first'])
      expect(store.messages(fork.id).map((message) => message.text)).toEqual(['first', 'echo: first'])
      expect(service.get(fork.id).chat?.turn).toBe('idle')
    })

    it('forks before the first message afresh, with nothing to resume', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const first = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'first')!
      const fork = await service.fork(source.id, stage.id, first.id)
      await settle()
      const args = daemon.spawns.at(-1)!.args
      expect(args).toContain('--session-id')
      expect(args).not.toContain('--resume')
      expect(userTexts(fork.id)).toEqual([])
      expect(JSON.stringify(daemon.written(service.get(fork.id).sessionId ?? ''))).not.toContain('移交文件')
    })

    it('edits a message where it is: the chat from it taken back, the session from the turn before, the files put back', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const second = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'second')!
      expect(await service.rewindCheck(source.id, stage.id, second.id)).toEqual({ inPlace: true, reason: null, files: true, preview: { canRewind: true, files: ['/work/a.txt'], insertions: 1, deletions: 1, error: null } })
      const checkpoint = daemon.written(stage.sessionId!).map((frame) => Reflect.get(Object(frame), 'uuid')).filter(Boolean)[1]
      const result = await service.rewind(source.id, stage.id, second.id, 'second, better', [], undefined, true)
      await settle()
      expect(result.files).toMatchObject({ canRewind: true, files: ['/work/a.txt'] })
      expect(daemon.spawns.at(-1)!.args).toEqual(expect.arrayContaining(['--resume', stage.providerSessionId, '--resume-session-at', 'uuid-first', '--fork-session']))
      const resumed = service.get(source.id).sessionId!
      expect(daemon.written(resumed)).toEqual(expect.arrayContaining([expect.objectContaining({ request: { subtype: 'rewind_files', user_message_id: checkpoint } })]))
      // The same conversation: what followed the message is gone from it, the edit in its place.
      expect(userTexts(source.id)).toEqual(['first', 'second, better'])
      expect(service.chatPage(source.id).items.filter((item) => item.kind === 'assistant').map((item) => item.text)).toEqual(['echo: first', 'echo: second, better'])
      expect(service.stages(source.id)[0]).toMatchObject({ id: stage.id, rewoundAt: second.at })
      expect(store.messages(source.id).map((message) => message.text)).toEqual(['first', 'echo: first', 'second, better', 'echo: second, better'])
      expect(service.chatPage(source.id).items.some((item) => item.kind === 'notice' && item.text === '已撤回 1 个文件的改动')).toBe(true)
      // A fork of it later leaves the taken-back turn behind too.
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant' && item.text === 'echo: second, better')!
      const fork = await service.fork(source.id, stageOf(source.id).id, reply.id)
      expect(userTexts(fork.id)).toEqual(['first', 'second, better'])
    })

    it('edits the first message afresh, and only forks where the message is not in the latest stage or the agent cannot', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const first = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'first')!
      await service.rewind(source.id, stage.id, first.id, 'first, better')
      await settle()
      expect(daemon.spawns.at(-1)!.args).toContain('--session-id')
      expect(userTexts(source.id)).toEqual(['first, better'])
      const edited = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'first, better')!
      expect(await service.rewindCheck(source.id, stage.id, first.id).catch((error: unknown) => error)).toMatchObject({ reason: 'chat-item-not-found' })
      expect(await service.rewindCheck(source.id, stageOf(source.id).id, edited.id)).toMatchObject({ inPlace: true })
      await service.stop(source.id)
      await service.continue(source.id)
      expect(await service.rewindCheck(source.id, edited.stageId, edited.id)).toMatchObject({ inPlace: false, reason: '只能在原处编辑最近这段对话里的消息' })
      await expect(service.rewind(source.id, edited.stageId, edited.id, 'again')).rejects.toMatchObject({ reason: 'rewind-unsupported' })
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant')!
      await expect(service.rewindCheck(source.id, reply.stageId, reply.id)).rejects.toMatchObject({ reason: 'invalid-params' })
    })

    it('says an edit that forks goes on from the session where the agent can, and not before the first message', async () => {
      const source = await twoTurns()
      await service.stop(source.id)
      await service.continue(source.id)
      const items = service.chatPage(source.id).items
      const first = items.find((item) => item.kind === 'user' && item.text === 'first')!
      const second = items.find((item) => item.kind === 'user' && item.text === 'second')!
      expect(await service.rewindCheck(source.id, second.stageId, second.id)).toMatchObject({ inPlace: false, reason: '只能在原处编辑最近这段对话里的消息', forkHandoff: false })
      expect(await service.rewindCheck(source.id, first.stageId, first.id)).toMatchObject({ inPlace: false, forkHandoff: false })
      const fork = await service.fork(source.id, second.stageId, second.id)
      expect(daemon.spawns.at(-1)!.args).toEqual(expect.arrayContaining(['--resume-session-at', 'uuid-first', '--fork-session']))
      expect(JSON.stringify(daemon.written(service.get(fork.id).sessionId ?? ''))).not.toContain('移交文件')
    })

    it("keeps a saved agent's whole profile, read-only workspace and reference folders on every fork", async () => {
      const profile = AgentProfile.parse({
        id: randomUUID(), name: 'Reviewer', agent: 'claude', capability: 'readOnly', instructions: 'Review only, never edit.',
        callableProfiles: [randomUUID()], callableSquads: [randomUUID()], archivedAt: null, createdAt: 1, updatedAt: 1
      })
      const referencePaths = [path.join(root, 'docs')]
      const source = await service.create('claude', [], undefined, { profile, readOnly: true, referencePaths })
      await service.send(source.id, 'first')
      await settle()
      await service.send(source.id, 'second')
      await settle()
      const kept = (id: string) => expect(service.get(id)).toMatchObject({ profile, workspaceReadOnly: true, referencePaths, parentConversationId: null })
      const replyIn = (id: string) => service.chatPage(id).items.find((item) => item.kind === 'assistant' && item.text === 'echo: first')!
      // Forked at a reply, and that fork forked again.
      const fork = await service.fork(source.id, stageOf(source.id).id, replyIn(source.id).id)
      kept(fork.id)
      const again = await service.fork(fork.id, replyIn(fork.id).stageId, replyIn(fork.id).id)
      kept(again.id)
      // An edit that cannot be made in place forks before the message instead.
      await service.stop(source.id)
      await service.continue(source.id)
      const second = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'second')!
      expect(await service.rewindCheck(source.id, second.stageId, second.id)).toMatchObject({ inPlace: false })
      const edited = await service.fork(source.id, second.stageId, second.id)
      kept(edited.id)
    })

    it('says which conversation a fork was made from before the fork\'s agent starts', async () => {
      const told: { id: string; sourceId: string; spawns: number }[] = []
      service = serve((event) => { if (event.type === 'forked') told.push({ id: event.id, sourceId: event.sourceId, spawns: daemon.spawns.length }) })
      const source = await twoTurns()
      const spawns = daemon.spawns.length
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant' && item.text === 'echo: first')!
      const fork = await service.fork(source.id, stageOf(source.id).id, reply.id)
      expect(told).toEqual([{ id: fork.id, sourceId: source.id, spawns }])
      expect(daemon.spawns.length).toBe(spawns + 1)
    })

    it('refuses a turn still going, a message it cannot find, and a task\'s conversation', async () => {
      const source = await service.create('claude', [])
      const stage = stageOf(source.id)
      daemon.reply = () => {}
      await service.send(source.id, 'slow')
      await settle()
      const slow = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'slow')!
      await expect(service.fork(source.id, stage.id, 'c:nothing:0')).rejects.toMatchObject({ reason: 'chat-item-not-found' })
      await expect(service.fork(source.id, randomUUID(), slow.id)).rejects.toMatchObject({ reason: 'stage-not-found' })
      // The user message itself can be forked before; nothing after it can.
      const fork = await service.fork(source.id, stage.id, slow.id)
      expect(userTexts(fork.id)).toEqual([])
      const task = store.create('claude', root, [root], randomUUID(), {}, { id: 'task-1', title: 'Dark mode' })
      await expect(service.fork(task.id, stage.id, slow.id)).rejects.toMatchObject({ reason: 'task-conversation' })
    })
  })

  it('fences no conversation of a read-only agent, refusing only a fence on an agent with no read-only mode', async () => {
    await expect(service.create('kimi', [], false, { readOnly: true })).rejects.toMatchObject({ reason: 'agent-read-only-unsupported' })
    expect(service.list()).toEqual([])
    expect(daemon.spawns).toEqual([])
    const reader = AgentProfile.parse({ id: randomUUID(), name: 'Reader', agent: 'gemini', capability: 'readOnly', archivedAt: null, createdAt: 0, updatedAt: 0 })
    const created = await service.create('gemini', [], false, { profile: reader, permissionMode: 'ask', deferStart: true, deferWorkspace: true })
    expect(service.get(created.id)).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: true, chatOptions: { permissionMode: 'ask' } })
  })

  it('starts whoever runs as an agent without the CLI\'s own memory, and leaves it to the user\'s own conversations', async () => {
    const memoryOff = (index: number) => {
      const { args } = daemon.spawns[index]!
      return args.includes('--settings') ? JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}') : null
    }
    const off = { autoMemoryEnabled: false, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } }
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Reviewer', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    // The user's own: a plain conversation and a task's chat.
    const plain = await service.create('claude', [root])
    await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new' })
    expect(memoryOff(0)).toBeNull()
    expect(memoryOff(1)).toBeNull()
    // A conversation with a saved agent, and one delegated to it.
    await service.create('claude', [root], false, { profile })
    await service.create('claude', [root], false, { profile, parentId: plain.id, callId: randomUUID(), readOnly: true })
    // A squad member with no profile of its own.
    await service.create('claude', [root], false, {}, null, randomUUID(), null, { runId: randomUUID(), readOnly: false })
    // Someone asking from a chat platform.
    service.setChannelTools({ mcp: () => ({ command: 'node', args: ['mcp.mjs'] }), tools: () => ['project_read'] })
    await service.create('claude', [], undefined, { profile, channel: { channelId: randomUUID(), platform: 'slack', asker: 'U1', place: 'C1' } })
    expect(daemon.spawns).toHaveLength(6)
    expect(daemon.clean.has(5)).toBe(true)
    for (const index of [2, 3, 4, 5]) expect(memoryOff(index), String(index)).toEqual(off)
    // Codex takes it as config overrides.
    await codexOpens(service.create('codex', []))
    expect(daemon.spawns[6]!.args.join(' ')).not.toContain('memories')
    await codexOpens(service.create('codex', [], false, { profile: { ...profile, agent: 'codex' } }), 'thread-2')
    expect(daemon.spawns[7]!.args).toEqual(expect.arrayContaining(['features.memories=false', 'memories.generate_memories=false', 'memories.use_memories=false']))
    // A task's chat once the task is a squad's: its leader, planning and then leading, with no
    // agent of its own and no run named on the conversation.
    service.setSquadLeader((conversation) => conversation.taskId === task.id)
    const planning = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: true, session: 'new' })
    expect(planning).toMatchObject({ planOnly: true, profile: null })
    expect(memoryOff(8)).toEqual(off)
    const leading = await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new', workspaceReadOnly: true })
    expect(leading.squadRunId ?? null).toBeNull()
    expect(memoryOff(9)).toEqual(off)
    expect(daemon.spawns).toHaveLength(10)
  })

  it('falls back from bypass to an unattended agent’s own careful mode when the agent does not support bypass', async () => {
    expect(await service.unattendedStartMode('kiro', 'bypass')).toBe('acceptEdits')
    expect(await service.unattendedStartMode('kiro', 'acceptEdits')).toBe('acceptEdits')
    expect(await service.unattendedStartMode('hermes', 'bypass')).toBe('auto')
    expect(await service.unattendedStartMode('claude', 'bypass')).toBe('bypass')
  })

  it('lists waiting squad, group chat and delegated members only when asked, without leaking non-waiting, archived, helper or locked ones', async () => {
    service.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 20, codex: 20 } }, () => {})
    service.setChannelTools({ mcp: () => ({ command: 'node', args: ['mcp.mjs'] }), tools: () => ['project_read'] })
    const profile = AgentProfile.parse({ id: randomUUID(), name: 'Agent', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const askApproval = (sessionId: string, requestId: string) => daemon.emit(sessionId, {
      type: 'control_request', request_id: requestId,
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' }, tool_use_id: `tool-${requestId}` }
    })

    const plain = await service.create('claude', [root])
    const openChannel = await service.create('claude', [root], false, {
      profile, channel: { channelId: randomUUID(), platform: 'slack', asker: 'U1', place: 'C1', open: true }
    })
    const lockedChannel = await service.create('claude', [], undefined, {
      profile, channel: { channelId: randomUUID(), platform: 'slack', asker: 'U2', place: 'C2' }
    })
    const helper = await service.create('claude', [], false, { helperOf: plain.id })
    const delegateWaiting = await service.create('claude', [root], false, { profile, parentId: plain.id, callId: randomUUID() })
    const delegateIdle = await service.create('claude', [root], false, { profile, parentId: plain.id, callId: randomUUID() })
    const squadWaiting = await service.create('claude', [root], false, {}, null, randomUUID(), null, { runId: randomUUID(), readOnly: false })
    const squadRunning = await service.create('claude', [root], false, {}, null, randomUUID(), null, { runId: randomUUID(), readOnly: false })
    const squadArchived = await service.create('claude', [root], false, {}, null, randomUUID(), null, { runId: randomUUID(), readOnly: false })
    const discussionIdle = await service.create('claude', [root], false, {}, null, randomUUID(), { id: randomUUID(), title: 'Idle member' })
    const discussionAsking = await codexOpens(service.create('codex', [root], false, {}, null, randomUUID(), { id: randomUUID(), title: 'Asking member' }))

    daemon.reply = () => {}
    await service.send(squadRunning.id, 'keep working')
    await service.send(squadWaiting.id, 'run checks')
    await service.send(squadArchived.id, 'archived work')
    await service.send(delegateWaiting.id, 'subtask')
    await service.send(helper.id, 'help')
    await service.send(lockedChannel.id, 'channel ask')
    await service.send(discussionAsking.id, 'check release')
    await settle()
    // Keep lockedChannel genuinely awaiting (deferring auto-refusal) to prove locked chats never leak.
    const deferLockedRefusal = vi.spyOn(service, 'respond').mockRejectedValueOnce(new Error('deferred'))
    askApproval(lockedChannel.sessionId!, 'req-locked')
    deferLockedRefusal.mockRestore()
    askApproval(helper.sessionId!, 'req-helper')
    askApproval(delegateWaiting.sessionId!, 'req-delegate')
    askApproval(squadWaiting.sessionId!, 'req-squad')
    askApproval(squadArchived.sessionId!, 'req-archived')
    store.setArchived(squadArchived.id, true)
    daemon.emit(discussionAsking.sessionId!, { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    daemon.emit(discussionAsking.sessionId!, {
      method: 'item/completed',
      params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', id: 'ask-1', text: 'Ship now?\n- Yes\n- No', delivery: 'async', questions: [{ title: 'Ship now?', options: ['Yes', 'No'] }] } }
    })
    daemon.emit(discussionAsking.sessionId!, { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } })

    expect(service.get(lockedChannel.id).chat?.turn).toBe('awaiting')
    expect(service.get(helper.id).chat?.turn).toBe('awaiting')
    expect(service.get(squadArchived.id).chat?.turn).toBe('awaiting')
    expect(service.get(squadWaiting.id).chat?.turn).toBe('awaiting')
    expect(service.get(delegateWaiting.id).chat?.turn).toBe('awaiting')
    expect(service.get(discussionAsking.id).chat).toMatchObject({ turn: 'idle', request: { async: true } })

    const ids = (items: Conversation[]) => items.map((each) => each.id).sort()
    await withLimits(async (limits) => {
      const rpc = chatRpc(limits)
      expect((await rpc['system.hello']({ protocolVersion: PROTOCOL_VERSION }, connection)).features).toContain('waiting-members')

      // Legacy callers omitting includeWaitingMembers see no squad or group chat members.
      expect(ids(await rpc['conversations.list']({ includeTasks: true, includeDelegates: true }, connection)))
        .toEqual([plain.id, openChannel.id, delegateWaiting.id, delegateIdle.id].sort())

      // includeWaitingMembers with includeDelegates adds waiting squad and group chat members only,
      // while skipping SQLite hydration for idle non-waiting members.
      const readOptions = vi.spyOn(store, 'chatOptions')
      const mobileSnapshot = await rpc['conversations.list']({ includeTasks: true, includeDelegates: true, includeWaitingMembers: true }, connection)
      expect(ids(mobileSnapshot))
        .toEqual([plain.id, openChannel.id, delegateWaiting.id, delegateIdle.id, squadWaiting.id, discussionAsking.id].sort())
      expect(readOptions).not.toHaveBeenCalledWith(discussionIdle.id)
      expect(readOptions).not.toHaveBeenCalledWith(squadRunning.id)
      readOptions.mockRestore()

      // Without includeDelegates, includeWaitingMembers also includes only waiting delegated members.
      expect(ids(await rpc['conversations.list']({ includeTasks: true, includeWaitingMembers: true }, connection)))
        .toEqual([plain.id, openChannel.id, delegateWaiting.id, squadWaiting.id, discussionAsking.id].sort())

      // Once the approval is answered, the squad member drops out of the snapshot again.
      await service.respond(squadWaiting.id, 'req-squad', { decision: 'allow' })
      expect(ids(await rpc['conversations.list']({ includeTasks: true, includeDelegates: true, includeWaitingMembers: true }, connection)))
        .toEqual([plain.id, openChannel.id, delegateWaiting.id, delegateIdle.id, discussionAsking.id].sort())
    })
  })

  it('applies configured agent defaults to new chats, preserves explicit overrides, and clears back to external default', async () => {
    service.setAgentDefaultModels({ claude: { model: 'sonnet', effort: 'high' } })
    await service.create('claude', [])
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'high']))

    // Explicit model wins and does not inherit the default's effort.
    await service.create('claude', [], true, { model: 'haiku' })
    const overridden = daemon.spawns.at(-1)?.args ?? []
    expect(overridden).toEqual(expect.arrayContaining(['--model', 'haiku']))
    expect(overridden).not.toContain('--effort')

    // Explicit effort alone keeps the configured default model while overriding effort.
    await service.create('claude', [], true, { effort: 'low' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'low']))

    // Clearing the configured default restores the agent's own external default.
    service.setAgentDefaultModels({ claude: null })
    await service.create('claude', [])
    const cleared = daemon.spawns.at(-1)?.args ?? []
    expect(cleared).not.toContain('--model')
    expect(cleared).not.toContain('--effort')
  })

  it('applies configured agent defaults to a delegated helper', async () => {
    const parent = await service.create('claude', [])
    service.setAgentDefaultModels({ claude: { model: 'sonnet', effort: 'high' } })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    await service.continue(helper.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'high']))
  })

  it('applies configured agent defaults when starting a task and respects explicit task model overrides', async () => {
    service.setAgentDefaultModels({ claude: { model: 'sonnet', effort: 'high' } })
    await service.startForTask(task, { cwd: root, extraDirs: [], planOnly: false, session: 'new' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'high']))

    await service.startForTask({ ...task, id: 'task-override' }, { cwd: root, extraDirs: [], planOnly: false, session: 'new', model: 'haiku' })
    const overridden = daemon.spawns.at(-1)?.args ?? []
    expect(overridden).toEqual(expect.arrayContaining(['--model', 'haiku']))
    expect(overridden).not.toContain('--effort')
  })

  it('ignores native agent default models when a conversation runs on a model provider', async () => {
    const credentials = new CredentialStore(path.join(root, 'provider-default-credentials.json'))
    await credentials.load()
    const providers = new ModelProviderStore(path.join(root, 'provider-default-providers.json'), credentials)
    await providers.load()
    const saved = await providers.save({
      id: null,
      name: 'Anthropic Proxy',
      preset: 'custom',
      anthropic: { baseUrl: 'https://proxy.example/anthropic', auth: 'auth_token', env: {} },
      openai: null,
      models: [{ id: 'proxy-model', label: 'Proxy Model', contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'proxy-model',
      smallModel: 'proxy-model',
      agents: ['claude'],
      apiKey: 'secret-key'
    })
    service.setModelProviders(providers)
    service.setAgentDefaultModels({ claude: { model: 'sonnet', effort: 'high' } })
    await service.create('claude', [], false, { modelProvider: saved.id })
    const args = daemon.spawns.at(-1)?.args ?? []
    expect(args).not.toEqual(expect.arrayContaining(['--model', 'sonnet']))
    expect(args).not.toContain('--effort')
  })

  it('validates effort, auto mode, speed tiers, and unattended modes against configured agentDefaultModels', async () => {
    const catalog = vi.spyOn(service, 'chatCatalog').mockResolvedValue({
      models: [
        { id: 'haiku', label: 'Haiku', description: null, efforts: ['low', 'medium'], isDefault: true, autoMode: false, serviceTiers: [] },
        { id: 'opus', label: 'Opus', description: null, efforts: ['low', 'medium', 'high', 'max'], isDefault: false, autoMode: true, serviceTiers: [{ id: 'fast', name: 'Fast', description: 'Fast tier' }] }
      ]
    })
    try {
      // Without agentDefaultModels, CLI default (haiku) rejects max effort, fast tier, and strict auto mode.
      await expect(service.validateStartOptions('claude', { effort: 'max' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await expect(service.validateStartOptions('claude', { permissionMode: 'auto', requirePermissionMode: true })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await expect(service.validateStartOptions('codex', { serviceTier: 'fast' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })

      // With agentDefaultModels set to opus, effort-only, strict auto mode, and fast tier pass without naming opus explicitly.
      service.setAgentDefaultModels({ claude: { model: 'opus', effort: 'high' }, codex: { model: 'opus', effort: 'high' } })
      await expect(service.validateStartOptions('claude', { effort: 'max' })).resolves.toBeUndefined()
      await expect(service.validateStartOptions('claude', { permissionMode: 'auto', requirePermissionMode: true })).resolves.toBeUndefined()
      await expect(service.validateStartOptions('codex', { serviceTier: 'fast' })).resolves.toBeUndefined()
      expect(await service.startModesFor('claude', undefined, null)).toContain('auto')
      // Naming haiku explicitly still validates against haiku rather than opus.
      await expect(service.validateStartOptions('claude', { model: 'haiku', effort: 'max' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    } finally {
      catalog.mockRestore()
    }
  })

  it('falls back from a retired installed-agent default only on a fresh provably complete catalog', async () => {
    const models = [{ id: 'haiku', label: 'Haiku', description: null, efforts: ['low'], isDefault: true }]
    const now = Date.now()
    const catalog = vi.spyOn(service, 'chatCatalog').mockResolvedValue({
      models, source: 'probe', complete: true, observedAt: now
    })
    service.setAgentDefaultModels({ claude: { model: 'retired', effort: 'high' } })

    // Authoritative (fresh, provably complete live probe): validation and launch both fall back to CLI default.
    await expect(service.validateStartOptions('claude', { effort: 'low' })).resolves.toBeUndefined()
    await service.create('claude', [], true, { effort: 'low' })
    expect(daemon.spawns.at(-1)?.args).not.toContain('retired')
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--effort', 'low']))
    await service.create('claude', [])
    expect(daemon.spawns.at(-1)?.args).not.toContain('--model')
    expect(daemon.spawns.at(-1)?.args).not.toContain('--effort')

    // Non-authoritative catalogs (live-but-incomplete, stale probe, stage-reused, cached, unproven, or null)
    // must never silently drop the configured default or misvalidate effort against the wrong CLI default.
    const nonAuthoritative = [
      { models, source: 'probe' as const, complete: false, observedAt: now },
      { models, source: 'probe' as const, complete: true, observedAt: now - 10 * 60_000 },
      { models, source: 'stage' as const, complete: false, observedAt: now },
      { models, source: 'cache' as const, complete: false, observedAt: now },
      { models },
      null
    ]
    for (const candidate of nonAuthoritative) {
      catalog.mockResolvedValue(candidate)
      await expect(service.validateStartOptions('claude', { effort: 'max' })).resolves.toBeUndefined()
      await service.create('claude', [])
      expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'retired', '--effort', 'high']))
    }
  })

  it('uses the launch account for default-model retirement, validation, and cached catalogs', async () => {
    service.setAccounts({
      activeOf: () => 'default',
      exists: (_agent, id) => id === 'default' || id === 'work',
      launch: async (_agent, picked) => ({ id: picked ?? 'default', env: null })
    })
    const priorCatalog = codex.catalog
    const catalog = vi.fn<NonNullable<typeof codex.catalog>>(async (_cwd, account) => ({
      source: 'probe', complete: true, observedAt: Date.now(),
      models: account?.id === 'work'
        ? [{ id: 'work-model', label: 'Work model', description: null, efforts: ['high'], isDefault: false }]
        : [{ id: 'personal-model', label: 'Personal model', description: null, efforts: ['low'], isDefault: true }]
    }))
    codex.catalog = catalog
    try {
      service.setAgentDefaultModels({ codex: { model: 'work-model' } })
      expect((await service.chatCatalog('codex'))?.models[0]?.id).toBe('personal-model')
      const work = await codexOpens(service.create('codex', [], false, { account: 'work', effort: 'high' }))
      expect(service.stages(work.id).at(-1)?.account).toBe('work')
      expect(daemon.written(work.sessionId!)).toContainEqual(expect.objectContaining({
        method: 'thread/start', params: expect.objectContaining({ model: 'work-model' })
      }))
      const personal = await codexOpens(service.create('codex', [], false, { effort: 'low' }), 'thread-2')
      const opening = daemon.written(personal.sessionId!).find((frame) => JSON.stringify(frame).includes('"method":"thread/start"'))
      expect(opening).toBeDefined()
      expect(opening).not.toHaveProperty('params.model')
      expect((await service.chatCatalog('codex', undefined, false, 'work'))?.models[0]?.id).toBe('work-model')
      expect(catalog.mock.calls.map(([, account]) => account?.id)).toEqual(['default', 'work'])
    } finally {
      if (priorCatalog) codex.catalog = priorCatalog
      else delete codex.catalog
    }
  })

  it('marks stage-reused native catalogs as non-authoritative so an older stage never retires a configured default', async () => {
    const prior = store.create('claude', root, [root], randomUUID(), {})
    const stage = store.startStage(prior.id, 'claude', 'prior-session', Date.now() - 1000)
    ChatLog.of(path.join(root, 'sessions'), prior.id, stage.id).append([
      { dir: 'out', at: 0, frame: { type: 'control_request', request_id: 'antumi-init', request: { subtype: 'initialize' } } },
      { dir: 'in', at: 1, frame: { type: 'control_response', response: { subtype: 'success', request_id: 'antumi-init', response: {
        models: [
          { value: 'default', defaultValue: 'haiku', displayName: 'Default' },
          { value: 'haiku', displayName: 'Haiku', supportedEffortLevels: ['low'] }
        ]
      } } } }
    ])
    const reused = await service.chatCatalog('claude')
    expect(reused).toMatchObject({ source: 'stage', complete: false, observedAt: stage.startedAt })
    service.setAgentDefaultModels({ claude: { model: 'opus-future', effort: 'max' } })
    await expect(service.validateStartOptions('claude', { effort: 'max' })).resolves.toBeUndefined()
    await service.create('claude', [])
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'opus-future', '--effort', 'max']))
  })

})
