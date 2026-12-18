import { DelegationDeliveryService } from './delegation-delivery-service'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CredentialStore } from './credential-store'
import { ModelProviderStore } from './model-providers'
import { agentCallOpen, agentUpdateMessage, delegationWritingMessage, rpcSchemas, ModelProvider, withoutDelegationWritingNote, withoutMessageNotes, type AgentKind, type AgentProfile, type AgentUsage } from '@antumi/protocol'
import { AgentProfileService, readyAgents, type ReadyAgent } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { AgentMemoryStore } from './agent-memory-store'
import { TaskStore } from './task-store'
import { ConversationStore } from './conversation-store'
import { ConversationService } from './conversation-service'
import { ProjectRegistry } from './project-registry'
import { AttachmentStore } from './attachment-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { STEER_TIMING } from './chat-host'
import { antigravity } from './agents/antigravity/antigravity-adapter'
import { codex } from './agents/codex/codex-adapter'

describe('reusable agent roles and delegated work', () => {
  let root: string
  let tasks: TaskStore
  let conversations: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let chats: ConversationService
  let store: AgentProfileStore
  let profiles: AgentProfileService
  let delivery: DelegationDeliveryService
  const bindDelivery = () => {
    delivery = new DelegationDeliveryService(path.join(root, 'antumi.db'), chats)
    delivery.register(profiles.deliverySource()); delivery.register(profiles.questionSource()); delivery.tick()
  }
  let reviewer: AgentProfile
  const deleted = vi.fn<(id: string) => void>()
  let parentId: string
  let ready: ReadyAgent[]
  let disabled: AgentKind[]
  let usage: AgentUsage[]
  // Windows worktree preparation starts several Git processes under the suite's 30-second budget.
  const waitFor = async (check: () => boolean) => { await expect.poll(check, { timeout: process.platform === 'win32' ? 15_000 : 5000 }).toBe(true) }
  const complete = (sessionId: string, text = 'verified the change', failed = false) => {
    daemon.emit(sessionId, { type: 'assistant', uuid: `a-${sessionId}-${daemon.writes.length}`, message: { id: `m-${sessionId}-${daemon.writes.length}`, content: [{ type: 'text', text }] }, parent_tool_use_id: null })
    daemon.emit(sessionId, { type: 'result', subtype: failed ? 'error_during_execution' : 'success', is_error: failed, result: text, terminal_reason: failed ? 'error' : 'completed', duration_ms: 5 })
  }
  // What a session was sent, as text.
  const sent = (sessionId: string) => daemon.written(sessionId).flatMap((frame) => {
    const message = typeof frame === 'object' && frame !== null && Reflect.get(frame, 'type') === 'user' ? Reflect.get(frame, 'message') : null
    return message ? [String(Reflect.get(message, 'content'))] : []
  })
  // A command the agent runs on in the background after its turn, as a dev server does.
  const background = (sessionId: string, id: string, command: string) => {
    daemon.emit(sessionId, { type: 'assistant', uuid: `a-${id}`, message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }] }, parent_tool_use_id: null })
    daemon.emit(sessionId, { type: 'system', subtype: 'task_started', task_id: `task-${id}`, tool_use_id: id, task_type: 'local_bash', is_backgrounded: true })
  }
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-profiles-')))
    const db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); conversations = new ConversationStore(db); projects = new ProjectRegistry(db)
    daemon = fakeChatDaemon(); daemon.reply = () => {}
    chats = new ConversationService(conversations, daemon, path.join(root, 'sessions'), (event) => {
      if (event.type === 'changed' || event.type === 'chatItems') { profiles.tick(); delivery?.tick() }
    }, projects, new AttachmentStore(path.join(root, 'attachments')))
    store = new AgentProfileStore(db)
    deleted.mockClear()
    ready = []; disabled = []; usage = []
    profiles = new AgentProfileService(store, chats, { profile: () => {}, deleted, call: () => delivery?.tick() }, undefined, undefined,
      { ready: () => ready, disabled: () => disabled, usage: () => usage })
    bindDelivery()
    conversations.onModeChange((id) => profiles.callerModeChanged(id))
    chats.setSquadGuard((conversation, byUser) => profiles.guard(conversation, byUser))
    chats.setCallCleanup((id) => profiles.cancelForParent(id))
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 6 } }, () => { profiles.tick(); delivery?.tick() })
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
    reviewer = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly', instructions: 'Find defects with evidence.' })
    const repo = path.join(root, 'project'); mkdirSync(repo)
    parentId = (await chats.create('claude', [repo], false, { permissionMode: 'ask' })).id
  })
  afterEach(async () => {
    await delivery.close(); await profiles.close(); projects.close(); conversations.close(); tasks.close()
    rmSync(root, { recursive: true, force: true })
  })
  it.each(['active', 'archived'])('deletes an %s profile and its memory while preserving the chat snapshot and releasing the name', async (status) => {
    const caller = profiles.save({ name: 'Lead', agent: 'claude', callableProfiles: [reviewer.id] })
    const chat = await chats.create('claude', [], false, { deferStart: true, profile: reviewer })
    const memories = new AgentMemoryStore(path.join(root, 'antumi.db'))
    try {
      memories.add({ profileId: reviewer.id, project: null, text: 'Verify the evidence', origin: 'user', status: 'active', source: null })
      memories.setEnabled(reviewer.id, false)
      memories.dismiss(reviewer.id, 'Old proposal')
      memories.saveNote({ conversationId: chat.id, providerSessionId: null, epoch: 0, builtAt: Date.now(), note: 'Old note' })

      if (status === 'archived') profiles.archive(reviewer.id, true)
      expect(profiles.deleteCheck(reviewer.id, () => [])).toEqual([])
      expect(profiles.delete(reviewer.id, () => [])).toEqual([])
      expect(profiles.delete(reviewer.id, () => [])).toEqual([])
      expect(deleted.mock.calls).toEqual([[reviewer.id]])
      expect(profiles.saved(reviewer.id)).toBeNull()
      expect(profiles.saved(caller.id)?.callableProfiles).toEqual([])
      expect(chats.get(chat.id).profile).toEqual(reviewer)
      expect(memories.list(reviewer.id)).toEqual([])
      expect(memories.settings(reviewer.id).enabled).toBe(true)
      expect(memories.dismissed(reviewer.id)).toEqual([])
      expect(memories.note(chat.id)).toBeNull()
      expect(profiles.save({ name: 'reviewer', agent: 'claude' }).id).not.toBe(reviewer.id)
    } finally {
      memories.close()
    }
  })

  it('rechecks named dependencies on delete and keeps an open delegation intact', async () => {
    const delegation = await profiles.dispatch(parentId, reviewer.id, 'Review the patch')
    const routine = { kind: 'routine' as const, name: 'Daily review' }
    expect(profiles.deleteCheck(reviewer.id, () => [])).toContainEqual({ kind: 'delegation', name: 'Review the patch' })
    expect(profiles.delete(reviewer.id, () => [routine])).toContainEqual(routine)
    expect(profiles.saved(reviewer.id)).not.toBeNull()
    expect(deleted).not.toHaveBeenCalled()
    await profiles.cancel(parentId, delegation.id)
    expect(profiles.deleteCheck(reviewer.id, () => [])).toEqual([])
    expect(profiles.delete(reviewer.id, () => [routine])).toEqual([routine])
    expect(profiles.delete(reviewer.id, () => [])).toEqual([])
    expect(store.call(delegation.id).profile).toEqual(reviewer)
  })

  it('sets an agent that answers from chat platforms apart from the user\'s own work', () => {
    const helper = profiles.save({ name: 'Slack helper', agent: 'claude', capability: 'develop', audience: 'channels', skills: [{ repo: 'r', skill: 's' }], mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    // Entry points do not destroy the configuration used when local use is enabled.
    expect(helper).toMatchObject({ audience: 'channels', capability: 'develop', delegationMode: null, skills: [{ repo: 'r', skill: 's' }], mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    expect(() => profiles.get(helper.id)).toThrow(expect.objectContaining({ reason: 'profile-for-channels' }))
    expect(profiles.available(parentId).map((profile) => profile.id)).not.toContain(helper.id)
    expect(() => profiles.save({ ...reviewer, callableProfiles: [helper.id] }, reviewer.id)).toThrow(expect.objectContaining({ reason: 'profile-for-channels' }))
    expect(profiles.save({ name: 'Codex helper', agent: 'codex', audience: 'channels' })).toMatchObject({ agent: 'codex', capability: 'readOnly', audience: 'channels' })
    expect(profiles.save({ name: 'Pi helper', agent: 'pi', audience: 'channels' })).toMatchObject({ agent: 'pi', capability: 'readOnly', audience: 'channels' })
    expect(() => profiles.save({ name: 'Cursor helper', agent: 'cursor', audience: 'channels' })).toThrow(expect.objectContaining({ reason: 'agent-no-lockdown' }))
  })

  it('offers no agent that only coordinates to delegate to, and refuses it when named', async () => {
    const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true })
    expect(profiles.available(parentId).map((profile) => profile.id)).not.toContain(lead.id)
    expect(profiles.targets(parentId).map((target) => target.profileId)).not.toContain(lead.id)
    expect(profiles.draftTargets().map((target) => target.profileId)).not.toContain(lead.id)
    await expect(profiles.dispatch(parentId, lead.id, 'Fix it')).rejects.toMatchObject({ reason: 'profile-coordinator', message: expect.stringContaining('Lead') })
    profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: false }, lead.id)
    expect(profiles.available(parentId).map((profile) => profile.id)).toContain(lead.id)
  })

  it('lets a coordinator delegate as anyone does, its instructions advising what to hand out', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true, callableProfiles: [reviewer.id, developer.id] })
    const coordinator = (await chats.create('claude', [path.join(root, 'project')], false, { permissionMode: 'ask', profile: profiles.get(lead.id) })).id
    expect(await profiles.dispatch(coordinator, developer.id, 'Implement it')).toMatchObject({ readOnly: false })
    const read = await profiles.dispatch(coordinator, reviewer.id, 'Find the cause')
    expect(read).toMatchObject({ readOnly: true, workspace: 'shared' })
    // Its member reads the projects the coordinator works in.
    await waitFor(() => store.call(read.id).state === 'running')
    expect(chats.get(read.conversationId)).toMatchObject({ projectPaths: [path.join(root, 'project')] })
  })

  it('keeps an agent on chat platforms one its agent kind can run on each connection as the user set it', () => {
    // On none yet, either way will do.
    const helper = profiles.save({ name: 'OpenCode helper', agent: 'opencode', capability: 'develop', audience: 'channels' })
    expect(helper).toMatchObject({ agent: 'opencode', permissions: null })
    expect(() => profiles.save({ name: 'Cursor helper', agent: 'cursor', capability: 'develop', audience: 'channels' })).toThrow(expect.objectContaining({ reason: 'agent-no-lockdown' }))
    // An open connection needs it to work with nobody watching; one that only reads is told so, on any kind.
    profiles.setChannelGuard((id) => (id === helper.id ? [true] : []))
    expect(profiles.save({ ...helper, instructions: 'Do what is asked.' }, helper.id).instructions).toBe('Do what is asked.')
    expect(() => profiles.save({ ...helper, agent: 'cursor' }, helper.id)).toThrow(expect.objectContaining({ reason: 'agent-unattended-unsupported' }))
    expect(profiles.save({ ...helper, agent: 'hermes', capability: 'readOnly' }, helper.id)).toMatchObject({ agent: 'hermes', capability: 'readOnly' })
    // A locked one, an agent kind that can be locked down, whatever the agent's own old setting says.
    profiles.setChannelGuard((id) => (id === helper.id ? [true, false] : []))
    expect(() => profiles.save({ ...helper, permissions: { channels: 'open' } }, helper.id)).toThrow(expect.objectContaining({ reason: 'agent-no-lockdown' }))
    expect(profiles.save({ ...helper, agent: 'claude' }, helper.id).agent).toBe('claude')
  })

  it('does not cancel a later turn’s delegation when the scoped interrupt waited in the operation queue', async () => {
    const dispatch = profiles.dispatch(parentId, reviewer.id, 'next turn')
    let current = true
    const stale = profiles.cancelForParent(parentId, () => current)
    current = false
    const call = await dispatch
    await stale
    expect(store.call(call.id).state).not.toBe('cancelled')
    await profiles.cancelForParent(parentId)
    expect(store.call(call.id).state).toBe('cancelled')
  })

  it('finishes a cancellation it started but rechecks the turn before cancelling the next delegation', async () => {
    const first = await profiles.dispatch(parentId, reviewer.id, 'first')
    const second = await profiles.dispatch(parentId, reviewer.id, 'second')
    let current = true
    const patch = store.patchCall.bind(store)
    vi.spyOn(store, 'patchCall').mockImplementation((id, update) => {
      if (update.state === 'cancelled') current = false
      return patch(id, update)
    })
    await profiles.cancelForParent(parentId, () => current)
    expect([first, second].filter((call) => store.call(call.id).state === 'cancelled')).toHaveLength(1)
    await profiles.cancelForParent(parentId)
  })

  it.each(['gemini', 'kimi'] as const)('saves a read-only agent on %s, which has no read-only mode, as reading is said rather than fenced', (agent) => {
    expect(profiles.save({ name: 'Reader', agent })).toMatchObject({ agent, capability: 'readOnly' })
    expect(profiles.save({ ...reviewer, agent }, reviewer.id)).toMatchObject({ agent, capability: 'readOnly' })
  })

  it('allows saving and dispatching a read-only Antigravity role in ask mode', async () => {
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 6, antigravity: 0 } }, () => { profiles.tick(); delivery?.tick() })
    const antiReader = profiles.save({ name: 'Antigravity reader', agent: 'antigravity', capability: 'readOnly' })
    expect(antiReader).toMatchObject({ agent: 'antigravity', capability: 'readOnly' })
    const call = await profiles.dispatch(parentId, antiReader.id, 'Inspect the repository')
    expect(call).toMatchObject({ state: 'queued', readOnly: true, permissionMode: 'ask', profile: { agent: 'antigravity', capability: 'readOnly' } })
    await profiles.cancelForParent(parentId)
  })

  it('delegates to a read-only agent with no read-only mode by its instructions, refusing it only under a fenced caller', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'gemini', capability: 'develop' })
    const reader = profiles.save({ name: 'Reader', agent: 'gemini', capability: 'readOnly' })
    expect(profiles.targets(parentId).find((target) => target.profileId === reader.id)).toMatchObject({ readOnly: true })
    expect(await profiles.dispatch(parentId, reader.id, 'Inspect')).toMatchObject({ readOnly: true, readOnlyByInstruction: true, permissionMode: 'ask' })
    await profiles.cancelForParent(parentId)
    conversations.setWorkspaceReadOnly(parentId, true)
    expect(profiles.targets(parentId).find((target) => target.profileId === reader.id)).toMatchObject({ readOnly: false })
    await expect(profiles.dispatch(parentId, developer.id, 'Inspect')).rejects.toMatchObject({
      reason: 'agent-read-only-unsupported', message: expect.stringContaining('当前会话只能委派支持只读的智能体')
    })
    expect(profiles.calls(parentId).filter((call) => call.profile.id === developer.id)).toEqual([])
  })

  it('delegates to a developing agent that only reads when the caller says so, and never the other way round', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop', delegationMode: 'acceptEdits' })
    const reader = profiles.save({ name: 'Reader', agent: 'claude', capability: 'readOnly' })
    expect(await profiles.dispatch(parentId, developer.id, 'Inspect', 'look', 'shared', undefined, undefined, 'readOnly'))
      .toMatchObject({ readOnly: true, readOnlyByInstruction: true, permissionMode: 'acceptEdits', profile: { id: developer.id } })
    await expect(profiles.dispatch(parentId, developer.id, 'Inspect', 'look-scoped', 'shared', ['src'], undefined, 'readOnly')).rejects.toMatchObject({ reason: 'invalid-params' })
    expect(await profiles.dispatch(parentId, developer.id, 'Fix', 'fix', 'shared', undefined, undefined, 'develop')).toMatchObject({ readOnly: false })
    expect(await profiles.dispatch(parentId, reader.id, 'Inspect', 'reader', 'shared', undefined, undefined, 'develop')).toMatchObject({ readOnly: true })
    await profiles.cancelForParent(parentId)
  })

  it('saves and dispatches an Antigravity developer with a non-default model and its effort', async () => {
    const probe = vi.spyOn(antigravity, 'catalog').mockResolvedValue({ models: [
      { id: 'flash', label: 'Flash', description: null, efforts: ['low', 'medium', 'high'], isDefault: true },
      { id: 'neon', label: 'Neon', description: null, efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: false }
    ] })
    try {
      await chats.send(parentId, 'Wait for delegated work')
      const developer = profiles.save({ name: 'Antigravity developer', agent: 'antigravity', capability: 'develop', delegationMode: 'acceptEdits', model: 'neon', effort: 'xhigh' })
      expect(profiles.get(developer.id)).toMatchObject({ model: 'neon', effort: 'xhigh' })
      const call = await profiles.dispatch(parentId, developer.id, 'Implement the change')
      expect(call).toMatchObject({ state: 'queued', permissionMode: 'acceptEdits', readOnly: false, profile: { capability: 'develop', model: 'neon', effort: 'xhigh' } })
      expect(probe).toHaveBeenCalledTimes(1)
      await profiles.cancelForParent(parentId)
    } finally { probe.mockRestore() }
  })

  it('uses one configured role locally and on channels without discarding local capabilities', async () => {
    const role = profiles.save({ name: 'Both', agent: 'claude', audience: 'both', capability: 'develop', skills: [{ repo: 'r', skill: 's' }], mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    profiles.setChannelGuard((id) => (id === role.id ? [false] : []))
    expect(profiles.get(role.id)).toEqual(role)
    expect(profiles.available(parentId).map((profile) => profile.id)).toContain(role.id)
    const call = await profiles.dispatch(parentId, role.id, 'Implement feature')
    expect(call.profile.skills).toEqual(role.skills)
    const channelOnly = profiles.save({ ...role, audience: 'channels' }, role.id)
    expect(channelOnly.skills).toEqual(role.skills)
    const restored = profiles.save({ ...channelOnly, audience: 'both' }, role.id)
    expect(restored).toMatchObject({ capability: 'develop', mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    expect(() => profiles.save({ ...restored, audience: 'user' }, role.id)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
  })

  it('keeps an agent with a channel answering from chat platforms, and out of the archive', () => {
    const helper = profiles.save({ name: 'Slack helper', agent: 'claude', audience: 'channels' })
    profiles.setChannelGuard((id) => (id === helper.id ? [false] : []))
    expect(() => profiles.save({ ...helper, audience: 'user' }, helper.id)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
    // A client from before audiences leaves it out, which must not take the agent off its platform.
    const { audience: _audience, ...old } = helper
    expect(() => profiles.save(old, helper.id)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
    expect(() => profiles.archive(helper.id, true)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
    expect(profiles.save({ ...helper, instructions: 'Answer in one line.' }, helper.id).instructions).toBe('Answer in one line.')
    profiles.setChannelGuard(() => [])
    expect(profiles.save({ ...helper, audience: 'user' }, helper.id).audience).toBe('user')
  })

  it('freezes role configuration, isolates history, hides the child and returns the result once', async () => {
    await chats.send(parentId, 'Implement a feature')
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the changed files', 'review-1')
    profiles.save({ ...reviewer, instructions: 'New instructions' }, reviewer.id)
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    expect(child).toMatchObject({ parentConversationId: parentId, agentCallId: call.id, workspaceReadOnly: true, profile: { instructions: reviewer.instructions } })
    expect(chats.list().map((item) => item.id)).toEqual([parentId])
    const spawn = daemon.spawns.at(-1)!
    expect(spawn.args.join(' ')).toContain(reviewer.instructions)
    expect(chats.messages(child.id).some((message) => message.text === 'Implement a feature')).toBe(false)
    complete(child.sessionId!, 'Found a missing timeout')
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Found a missing timeout' })
    expect(chats.get(child.id).sessionId).toBeNull()
    await profiles.reconcile()
    expect(chats.messages(parentId).filter((message) => message.text.includes('Found a missing timeout'))).toHaveLength(1)
    expect(await profiles.dispatch(parentId, reviewer.id, 'Review the changed files', 'review-1')).toMatchObject({ id: call.id })
  })
  it('limits role callers, refuses nested dispatch and caps a planning caller to read-only', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    conversations.setWorkspaceReadOnly(parentId, true)
    const call = await profiles.dispatch(parentId, developer.id, 'Analyze the implementation')
    expect(call.readOnly).toBe(true)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).workspaceReadOnly).toBe(true)
    await expect(profiles.dispatch(call.conversationId, reviewer.id, 'Nested work')).rejects.toMatchObject({ reason: 'agent-call-unavailable' })
    conversations.setProfile(parentId, profiles.save({ name: 'Restricted', agent: 'claude', callableProfiles: [] }))
    expect(profiles.available(parentId)).toEqual([])
    await expect(profiles.dispatch(parentId, reviewer.id, 'Not allowed')).rejects.toMatchObject({ reason: 'agent-call-forbidden', message: expect.stringContaining('没有能委派的智能体') })
    conversations.setProfile(parentId, profiles.save({ name: 'Caller', agent: 'claude', callableProfiles: [developer.id] }))
    // Named by its agent kind, a saved agent is refused with how to name the ones it may call.
    await expect(profiles.dispatch(parentId, { agent: 'claude' }, 'Wrongly named')).rejects.toMatchObject({ reason: 'agent-call-forbidden', message: expect.stringContaining(`「Developer」（只传 profileId ${developer.id}）`) })
  })
  it('lets a routine\'s run delegate only as an agent the user lets delegate with nobody watching, as it is saved now', async () => {
    const paths = chats.get(parentId).projectPaths
    const run = async (profile?: AgentProfile) => (await chats.create('claude', paths, true, profile ? { profile } : {}, { id: crypto.randomUUID(), title: 'Nightly' })).id
    // A bare agent's run, and one of an agent left as it was, delegate to nobody.
    expect(profiles.available(await run())).toEqual([])
    const usual = await run(profiles.save({ name: 'Night shift', agent: 'claude', capability: 'develop', callableProfiles: [reviewer.id] }))
    expect(profiles.available(usual)).toEqual([])
    await expect(profiles.dispatch(usual, reviewer.id, 'Look into it')).rejects.toMatchObject({ reason: 'agent-call-unavailable' })

    const lead = profiles.save({ name: 'Night lead', agent: 'claude', capability: 'develop', callableProfiles: [reviewer.id], permissions: { unattendedDelegation: true } })
    const allowed = await run(lead)
    expect(profiles.available(allowed).map((each) => each.id)).toEqual([reviewer.id])
    expect(profiles.delegates(allowed)).toBe(true)
    expect(await profiles.dispatch(allowed, reviewer.id, 'Look into it')).toMatchObject({ parentId: allowed, readOnly: true })
    // Taken back on the agent, it is gone for the run already open: the conversation's own copy does not keep it.
    const { id, archivedAt: _archived, createdAt: _created, updatedAt: _updated, ...fields } = lead
    profiles.save({ ...fields, permissions: null }, id)
    expect(profiles.available(allowed)).toEqual([])
    await expect(profiles.dispatch(allowed, reviewer.id, 'Once more')).rejects.toMatchObject({ reason: 'agent-call-unavailable' })
  })
  it('lets a platform conversation delegate only when open, as an agent the user lets delegate with nobody watching', async () => {
    chats.setDelegationAvailable((id) => profiles.delegates(id))
    const paths = chats.get(parentId).projectPaths
    const channel = { channelId: crypto.randomUUID(), platform: 'slack', asker: 'U1', place: 'C1' } as const
    const told = (id: string) => daemon.spawns.find((spawn) => spawn.args.join(' ').includes(id))?.args.join(' ') ?? ''
    const note = '用户用 @ 点名智能体时'
    const open = async (profile: AgentProfile) => (await chats.create('claude', paths, true, { profile, channel: { ...channel, open: true }, permissionMode: 'bypass' })).id

    const usual = await open(profiles.save({ name: 'Helper', agent: 'claude', capability: 'develop', audience: 'channels', callableProfiles: [reviewer.id] }))
    expect(profiles.available(usual)).toEqual([])
    expect(profiles.delegates(usual)).toBe(false)
    expect(told(usual)).not.toContain(note)
    await expect(profiles.dispatch(usual, reviewer.id, 'Look into it')).rejects.toMatchObject({ reason: 'agent-call-unavailable' })

    const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', audience: 'channels', callableProfiles: [reviewer.id], permissions: { unattendedDelegation: true } })
    const allowed = await open(lead)
    expect(profiles.available(allowed).map((each) => each.id)).toEqual([reviewer.id])
    expect(told(allowed)).toContain(note)
    expect(await profiles.dispatch(allowed, reviewer.id, 'Look into it')).toMatchObject({ parentId: allowed, readOnly: true })

    // Locked down for its asker, it never delegates, whatever its agent lets it do.
    const locked = (await chats.create('claude', [], true, { profile: lead, channel, deferStart: true })).id
    expect(profiles.available(locked)).toEqual([])
    expect(profiles.delegates(locked)).toBe(false)
    await profiles.cancelForParent(allowed)
  })
  it('calls a ready agent without a profile, read-only unless asked, never from a profile caller', async () => {
    ready = [{ agent: 'claude', modelProvider: null }]
    expect(profiles.targets(parentId)).toEqual([
      { profileId: reviewer.id, name: 'Reviewer', description: '', agent: 'claude', capability: 'readOnly', readOnly: true, quota: { state: 'unknown', window: null, stale: false }, model: null, modelProvider: null },
      { profileId: null, name: 'Claude Code', description: '', agent: 'claude', capability: null, readOnly: true, quota: { state: 'unknown', window: null, stale: false }, modelProvider: null }
    ])
    const call = await profiles.dispatch(parentId, { agent: 'claude' }, 'Look into the failure', 'direct-1')
    expect(call).toMatchObject({ readOnly: true, profile: { agent: 'claude', name: 'Claude Code', instructions: '', capability: 'readOnly', modelProvider: null } })
    expect(profiles.list().some((profile) => profile.id === call.profile.id)).toBe(false)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId)).toMatchObject({ parentConversationId: parentId, agentCallId: call.id, workspaceReadOnly: true })
    expect(await profiles.dispatch(parentId, { agent: 'claude' }, 'Look into the failure', 'direct-1')).toMatchObject({ id: call.id })
    await expect(profiles.dispatch(parentId, reviewer.id, 'Look into the failure', 'direct-1')).rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(profiles.dispatch(parentId, { agent: 'codex' }, 'Not ready')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
    await profiles.cancelForParent(parentId)
    expect(await profiles.dispatch(parentId, { agent: 'claude', capability: 'develop' }, 'Fix it')).toMatchObject({ readOnly: false, permissionMode: 'ask' })
    await profiles.cancelForParent(parentId)
    conversations.setProfile(parentId, profiles.save({ name: 'Restricted', agent: 'claude', callableProfiles: [] }))
    expect(profiles.targets(parentId).filter((target) => target.profileId === null)).toEqual([])
    await expect(profiles.dispatch(parentId, { agent: 'claude' }, 'Not allowed')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
  })

  it('applies configured agent default models to direct delegations and preserves explicit model overrides', async () => {
    ready = [{ agent: 'claude', modelProvider: null }]
    chats.setAgentDefaultModels({ claude: { model: 'sonnet', effort: 'high' } })
    const call = await profiles.dispatch(parentId, { agent: 'claude' }, 'Inspect the logs', 'default-model-1')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'high']))
    await profiles.cancelForParent(parentId)

    const overridden = await profiles.dispatch(parentId, { agent: 'claude', model: 'haiku' }, 'Quick check', 'default-model-2')
    await waitFor(() => store.call(overridden.id).state === 'running')
    const args = daemon.spawns.at(-1)?.args ?? []
    expect(args).toEqual(expect.arrayContaining(['--model', 'haiku']))
    expect(args).not.toContain('--effort')
    await profiles.cancelForParent(parentId)
  })
  it('passes a single delegation’s speed to its Codex conversation and rejects other targets', async () => {
    // The real catalog spawns Codex, which a CI runner does not have.
    const probe = vi.spyOn(codex, 'catalog').mockResolvedValue({ models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: null, efforts: [], isDefault: true, serviceTiers: [{ id: 'priority', name: 'Fast', description: '' }] }
    ] })
    onTestFinished(() => probe.mockRestore())
    ready = [{ agent: 'codex', modelProvider: null }, { agent: 'gemini', modelProvider: null }]
    const developer = profiles.save({ name: 'Sol', agent: 'codex', model: 'gpt-6.2-sol', capability: 'develop' })
    await expect(profiles.dispatch(parentId, { agent: 'gemini' }, 'Review', undefined, 'shared', undefined, undefined, undefined, 'priority'))
      .rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(profiles.dispatch(parentId, { agent: 'codex', modelProvider: 'custom' }, 'Review', undefined, 'shared', undefined, undefined, undefined, 'priority'))
      .rejects.toMatchObject({ reason: 'invalid-params' })

    await chats.send(parentId, 'Delegate')
    const call = await profiles.dispatch(parentId, developer.id, 'Implement', 'fast-call', 'shared', undefined, undefined, undefined, 'priority')
    expect(store.call(call.id).serviceTier).toBe('priority')
    await expect(profiles.dispatch(parentId, developer.id, 'Implement', 'fast-call', 'shared', undefined, undefined, undefined, 'default'))
      .rejects.toMatchObject({ reason: 'invalid-params' })

    const child = `pipe-${daemon.spawns.length + 1}`
    complete(chats.get(parentId).sessionId!, 'Delegated')
    const sentMethod = (method: string) => daemon.written(child).find((frame) => typeof frame === 'object' && frame !== null && Reflect.get(frame, 'method') === method)
    await waitFor(() => Boolean(sentMethod('initialize')))
    daemon.emit(child, { id: 'antumi-init', result: {} })
    await waitFor(() => Boolean(sentMethod('thread/start')))
    expect(sentMethod('thread/start')).toMatchObject({ params: { model: 'gpt-6.2-sol', serviceTier: 'priority' } })
    daemon.emit(child, { id: 'antumi-thread', result: { thread: { id: 'member-thread' }, model: 'gpt-6.2-sol', serviceTier: 'priority' } })
    daemon.emit(child, { id: 'antumi-models', result: { data: [{ id: 'gpt-6.2-sol', serviceTiers: [{ id: 'priority', name: 'Fast', description: '' }] }] } })
    await waitFor(() => store.call(call.id).state === 'running')
    await profiles.cancelForParent(parentId)
  })

  it('calls an agent with no read-only mode to read by its instructions', async () => {
    ready = [{ agent: 'gemini', modelProvider: null }]
    expect(profiles.targets(parentId).at(-1)).toMatchObject({ profileId: null, name: 'Gemini CLI', readOnly: true })
    expect(await profiles.dispatch(parentId, { agent: 'gemini' }, 'Read only')).toMatchObject({ readOnly: true, readOnlyByInstruction: true })
  })
  it('offers the agents that can start, on the provider that serves them where not signed in', () => {
    const tool = (name: 'claude' | 'codex' | 'cursor', fields: object) => ({ tool: name, status: 'ok' as const, version: '1.0.0', path: `/bin/${name}`, signedIn: false, ...fields })
    const environment = { checks: [tool('claude', {}), tool('codex', { signedIn: true }), tool('cursor', { status: 'missing' })], checkedAt: 0, searchPath: [] }
    const provider = ModelProvider.parse({ id: 'test', name: 'Test', preset: 'custom', anthropic: { baseUrl: 'https://api.example.com', auth: 'api_key', env: {} }, openai: null, models: [{ id: 'model', label: null, contextWindow: null, maxOutput: null, efforts: [] }], defaultModel: 'model', smallModel: 'model', agents: ['claude'], hasKey: true, revision: 0, createdAt: 0, updatedAt: 0 })
    expect(readyAgents(null, [], [])).toEqual([])
    expect(readyAgents(environment, [], [])).toEqual([{ agent: 'codex', modelProvider: null }])
    expect(readyAgents(environment, [provider], [])).toEqual([{ agent: 'claude', modelProvider: 'test' }, { agent: 'codex', modelProvider: null }])
    expect(readyAgents(environment, [provider], ['codex'])).toEqual([{ agent: 'claude', modelProvider: 'test' }])
  })
  it('delegates to nothing on an agent the user turned off', async () => {
    disabled = ['claude']
    expect(profiles.targets(parentId)).toEqual([])
    await expect(profiles.dispatch(parentId, reviewer.id, 'Review it')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
  })
  it('offers the same targets before and after a conversation is created', () => {
    ready = [{ agent: 'claude', modelProvider: null }, { agent: 'codex', modelProvider: 'test' }]
    const archived = profiles.save({ name: 'Archived', agent: 'claude' })
    profiles.archive(archived.id, true)
    profiles.save({ name: 'Channel only', agent: 'claude', audience: 'channels' })
    const before = conversations.list().length
    expect(profiles.draftTargets()).toEqual(profiles.targets(parentId))
    expect(profiles.draftTargets().map((target) => target.name)).toEqual(['Reviewer', 'Claude Code', 'Codex'])
    disabled = ['claude']
    ready = [{ agent: 'codex', modelProvider: 'test' }]
    expect(profiles.draftTargets().map((target) => target.name)).toEqual(['Codex'])
    expect(conversations.list()).toHaveLength(before)
  })
  it('applies a draft profile allow-list and hides direct agents and itself', () => {
    ready = [{ agent: 'claude', modelProvider: null }]
    const caller = profiles.save({ name: 'Coordinator', agent: 'claude', callableProfiles: [reviewer.id] })
    conversations.setProfile(parentId, caller)
    expect(profiles.draftTargets(caller.id)).toEqual(profiles.targets(parentId))
    expect(profiles.draftTargets(caller.id).map((target) => target.profileId)).toEqual([reviewer.id])
    profiles.save({ ...caller, callableProfiles: [] }, caller.id)
    expect(profiles.draftTargets(caller.id)).toEqual([])
    profiles.archive(caller.id, true)
    expect(() => profiles.draftTargets(caller.id)).toThrow(expect.objectContaining({ reason: 'profile-archived' }))
  })
  it('checks a provider delegation speed against the selected model before queuing it', async () => {
    const credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    const providers = new ModelProviderStore(path.join(root, 'model-providers.json'), credentials)
    await providers.load()
    chats.setModelProviders(providers)
    const provider = await providers.save({
      id: null, name: 'Gateway', preset: 'custom', agents: ['codex'], apiKey: 'fixture',
      anthropic: null, openai: { responsesUrl: 'https://example.org/v1/responses', chatUrl: null },
      models: ['alias', 'plain'].map((id) => ({ id, label: null, contextWindow: null, maxOutput: null, efforts: [], fast: id === 'alias' })),
      defaultModel: 'alias', smallModel: 'plain'
    })
    ready = [{ agent: 'codex', modelProvider: provider.id }]
    await chats.send(parentId, 'Delegate')
    const dispatch = (model: string) => profiles.dispatch(parentId, { agent: 'codex', model, capability: 'develop' },
      'Implement', undefined, 'shared', undefined, undefined, undefined, 'priority')
    await expect(dispatch('plain')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(await dispatch('alias')).toMatchObject({ serviceTier: 'priority', profile: { model: 'alias', modelProvider: provider.id } })
  })

  it('honors a direct delegation provider instead of its default native quota', async () => {
    const credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    const providers = new ModelProviderStore(path.join(root, 'model-providers.json'), credentials)
    await providers.load()
    chats.setModelProviders(providers)
    const provider = await providers.save({
      id: null, name: 'Delegation gateway', preset: 'custom', agents: ['claude'], apiKey: 'delegation-key',
      anthropic: { baseUrl: 'http://127.0.0.1:4000', auth: 'auth_token', env: {} }, openai: null,
      models: [{ id: 'delegate-model', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'delegate-model', smallModel: 'delegate-model'
    })
    ready = [{ agent: 'claude', modelProvider: null }]
    usage = [{ agent: 'claude', status: 'ok', plan: null, error: null, updatedAt: Date.now(), resetCredits: null,
      windows: [{ kind: 'session', model: null, usedPercent: 100, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 }] }]
    const call = await profiles.dispatch(parentId, { agent: 'claude', modelProvider: provider.id, model: 'delegate-model' }, 'Inspect the module')
    expect(call.profile.modelProvider).toBe(provider.id)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).modelProvider).toBe(provider.id)
    expect(daemon.spawns.at(-1)?.env?.ANTHROPIC_AUTH_TOKEN).toBe('delegation-key')
  })

  it('shows each target\'s quota and refuses one whose quota is used up', async () => {
    const resetsAt = Date.now() + 3_600_000
    const reading = (usedPercent: number, model: string | null = null): AgentUsage => ({ agent: 'claude', status: 'ok', plan: null, error: null, updatedAt: Date.now(), resetCredits: null,
      windows: [{ kind: 'session', model, usedPercent, windowMinutes: 300, resetsAt }] })
    ready = [{ agent: 'claude', modelProvider: null }, { agent: 'codex', modelProvider: 'test' }]
    usage = [reading(40)]
    expect(profiles.targets(parentId).map((target) => [target.name, target.quota.state, target.quota.window?.usedPercent ?? null])).toEqual([
      ['Reviewer', 'ok', 40], ['Claude Code', 'ok', 40], ['Codex', 'provider', null]
    ])
    usage = [reading(100)]
    await expect(profiles.dispatch(parentId, reviewer.id, 'Review it')).rejects.toMatchObject({ reason: 'agent-quota-exhausted' })
    await expect(profiles.dispatch(parentId, { agent: 'claude' }, 'Look into it')).rejects.toMatchObject({ reason: 'agent-quota-exhausted' })
    expect((await profiles.dispatch(parentId, { agent: 'codex' }, 'Look into it')).profile.modelProvider).toBe('test')
    // A cap on one model stops only a call that runs on it.
    usage = [reading(100, 'opus')]
    expect((await profiles.dispatch(parentId, { agent: 'claude', model: 'sonnet' }, 'Look into it')).state).toBe('queued')
    await expect(profiles.dispatch(parentId, { agent: 'claude', model: 'opus' }, 'Look into it')).rejects.toMatchObject({ reason: 'agent-quota-exhausted' })
  })
  it('lets a developing member work in the caller\'s mode, all-allowed included', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    expect((await profiles.dispatch(parentId, developer.id, 'Ask first')).permissionMode).toBe('ask')
    await profiles.cancelForParent(parentId)
    const repo = chats.get(parentId).projectPaths
    const trusted = (await chats.create('claude', repo, true, { permissionMode: 'bypass' })).id
    const call = await profiles.dispatch(trusted, developer.id, 'Implement it')
    expect(call).toMatchObject({ permissionMode: 'bypass', readOnly: false })
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).chatOptions?.permissionMode).toBe('bypass')
    expect(chats.allowsBypass(call.conversationId)).toBe(true)
  })
  it('runs a member in the mode its caller names, never wider than the caller\'s and never over the user\'s', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths
    const asking = (await chats.create('claude', repo, true, { permissionMode: 'ask' })).id
    await expect(profiles.dispatch(asking, developer.id, 'Implement it', 'wide', 'shared', undefined, 'bypass')).rejects.toMatchObject({ reason: 'mode-wider-than-caller', message: expect.stringContaining('ask') })
    expect(await profiles.dispatch(asking, developer.id, 'Implement it', 'same', 'shared', undefined, 'ask')).toMatchObject({ permissionMode: 'ask' })
    await profiles.cancelForParent(asking)
    const trusted = (await chats.create('claude', repo, true, { permissionMode: 'bypass' })).id
    expect(await profiles.dispatch(trusted, developer.id, 'Implement it', 'narrow', 'shared', undefined, 'acceptEdits')).toMatchObject({ permissionMode: 'acceptEdits' })
    expect(await profiles.dispatch(trusted, reviewer.id, 'Only read', 'reads', 'shared', undefined, 'ask')).toMatchObject({ permissionMode: 'ask', readOnlyByInstruction: true })
    await profiles.cancelForParent(trusted)
    // What the user set on the agent comes first, wider than the caller even.
    const held = profiles.save({ name: 'Held', agent: 'claude', capability: 'develop', permissions: { mode: 'bypass' } })
    expect(await profiles.dispatch(asking, held.id, 'Implement it', 'held', 'shared', undefined, 'ask')).toMatchObject({ permissionMode: 'bypass' })
  })
  it('holds a read-only member to reading by its instructions, in the caller\'s mode with nothing fenced', async () => {
    const trusted = (await chats.create('claude', chats.get(parentId).projectPaths, true, { permissionMode: 'bypass' })).id
    const call = await profiles.dispatch(trusted, reviewer.id, 'Only read')
    expect(call).toMatchObject({ permissionMode: 'bypass', readOnly: true, readOnlyByInstruction: true })
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId)).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: true, chatOptions: { permissionMode: 'bypass' } })
    const spawn = daemon.spawns.at(-1)!
    expect(spawn.args).toContain('--allow-dangerously-skip-permissions')
    expect(spawn.args).not.toContain('--disallowedTools')
    expect(JSON.stringify(daemon.written(chats.get(call.conversationId).sessionId!))).toContain('这次只读')
  })
  it('fences a member of a caller that only reads in its agent\'s read-only mode', async () => {
    const planning = (await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'plan' })).id
    const call = await profiles.dispatch(planning, reviewer.id, 'Only read')
    expect(call).toMatchObject({ permissionMode: 'ask', readOnly: true })
    expect(call.readOnlyByInstruction).toBeUndefined()
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId)).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: false })
    expect(daemon.spawns.at(-1)!.args).toContain('--disallowedTools')
  })
  it('lets a developing member work in the mode its profile names, but never edit for a caller that may only read', async () => {
    const trusted = profiles.save({ name: 'Trusted', agent: 'claude', capability: 'develop', delegationMode: 'bypass' })
    const call = await profiles.dispatch(parentId, trusted.id, 'Implement it')
    expect(call).toMatchObject({ permissionMode: 'bypass', readOnly: false })
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.allowsBypass(call.conversationId)).toBe(true)
    await profiles.cancelForParent(parentId)
    const planning = (await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'plan' })).id
    expect(await profiles.dispatch(planning, trusted.id, 'Look first')).toMatchObject({ readOnly: true, permissionMode: 'ask' })
  })
  it('keeps the mode the user sets on a read-only profile, in both fields', () => {
    expect(profiles.save({ name: 'Reader', agent: 'claude', capability: 'readOnly', delegationMode: 'bypass' })).toMatchObject({ delegationMode: 'bypass', permissions: { mode: 'bypass' } })
    expect(profiles.save({ name: 'Open reader', agent: 'claude', capability: 'readOnly', permissions: { mode: 'bypass', memory: 'direct' } }))
      .toMatchObject({ delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } })
  })
  it('holds a member to the mode its permissions name, whatever the caller\'s, and reads it in delegationMode too', async () => {
    const allowed = profiles.save({ name: 'Allowed', agent: 'claude', capability: 'develop', permissions: { mode: 'bypass', memory: 'direct' } })
    expect(allowed).toMatchObject({ delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } })
    const call = await profiles.dispatch(parentId, allowed.id, 'Implement it')
    expect(call).toMatchObject({ permissionMode: 'bypass', readOnly: false })
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.allowsBypass(call.conversationId)).toBe(true)
    await profiles.cancelForParent(parentId)
    expect(await profiles.heldMode(allowed)).toBe('bypass')
    // An agent with no mode that allows everything is held to the widest it has.
    expect(await profiles.heldMode(profiles.save({ name: 'Hermes', agent: 'hermes', capability: 'develop', permissions: { mode: 'bypass' } }))).toBe('auto')
    expect(await profiles.heldMode(profiles.save({ name: 'Unheld', agent: 'claude', capability: 'develop' }))).toBeNull()
  })
  it('keeps an agent\'s permissions for a writer that does not know them, which changes the mode alone', () => {
    const allowed = profiles.save({ name: 'Allowed', agent: 'claude', capability: 'develop', permissions: { mode: 'bypass', memory: 'direct' } })
    const { permissions: _unknown, id, archivedAt: _archived, createdAt: _created, updatedAt: _updated, ...known } = allowed
    expect(profiles.save({ ...known, description: 'Edited by a client from before' }, id)).toMatchObject({ delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } })
    expect(profiles.save({ ...known, delegationMode: 'acceptEdits' }, id)).toMatchObject({ delegationMode: 'acceptEdits', permissions: { mode: 'acceptEdits', memory: 'direct' } })
    expect(profiles.save({ ...known, delegationMode: null }, id)).toMatchObject({ delegationMode: null, permissions: { memory: 'direct' } })
    // One that knows them takes them all away with null.
    expect(profiles.save({ ...known, delegationMode: null, permissions: null }, id)).toMatchObject({ delegationMode: null, permissions: null })
  })
  it('keeps the mode of an agent saved over RPC by a writer that leaves delegationMode out', () => {
    const allowed = profiles.save({ name: 'Allowed', agent: 'claude', capability: 'develop', permissions: { mode: 'bypass', memory: 'direct' } })
    // What an old client or a raw call sends: the schema must not fill in a null the writer never wrote.
    const save = (raw: object) => { const { id, ...fields } = rpcSchemas['agentProfiles.save'].params.parse({ id: allowed.id, name: 'Allowed', agent: 'claude', capability: 'develop', ...raw }); return profiles.save(fields, id) }
    expect(save({ description: 'Edited' })).toMatchObject({ description: 'Edited', delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } })
    expect(save({ delegationMode: 'ask' })).toMatchObject({ delegationMode: 'ask', permissions: { mode: 'ask', memory: 'direct' } })
    expect(save({})).toMatchObject({ delegationMode: 'ask', permissions: { mode: 'ask', memory: 'direct' } })
    expect(save({ delegationMode: null })).toMatchObject({ delegationMode: null, permissions: { memory: 'direct' } })
    expect(save({})).toMatchObject({ delegationMode: null, permissions: { memory: 'direct' } })
  })
  it('keeps an agent\'s face for a writer that leaves it out, and takes the one it is given', () => {
    expect(profiles.save({ name: 'Plain', agent: 'claude' }).avatar).toBeUndefined()
    const face = profiles.save({ name: 'Face', agent: 'claude', avatar: { mascot: 'frog', color: 'mint' } })
    expect(face.avatar).toEqual({ mascot: 'frog', color: 'mint' })
    const { avatar: _unknown, id, archivedAt: _archived, createdAt: _created, updatedAt: _updated, ...known } = face
    expect(profiles.save({ ...known, description: 'Edited by a client from before' }, id).avatar).toEqual({ mascot: 'frog', color: 'mint' })
    const save = (raw: object) => { const { id: saved, ...fields } = rpcSchemas['agentProfiles.save'].params.parse({ id, name: 'Face', agent: 'claude', ...raw }); return profiles.save(fields, saved) }
    expect(save({ description: 'Over RPC' }).avatar).toEqual({ mascot: 'frog', color: 'mint' })
    expect(save({ avatar: { mascot: 'ghost', color: 'lilac' } }).avatar).toEqual({ mascot: 'ghost', color: 'lilac' })
    expect(profiles.saved(id)?.avatar).toEqual({ mascot: 'ghost', color: 'lilac' })
  })
  it('keeps an agent that only coordinates so for a writer that does not know it, and drops it once it only reads', () => {
    const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true })
    const { coordinator: _unknown, id, archivedAt: _archived, createdAt: _created, updatedAt: _updated, ...known } = lead
    expect(profiles.save({ ...known, description: 'Edited by a client from before' }, id).coordinator).toBe(true)
    expect(profiles.save({ ...known, coordinator: false }, id).coordinator).toBe(false)
    expect(profiles.save({ ...known, coordinator: true }, id).coordinator).toBe(true)
    expect(profiles.save({ ...known, capability: 'readOnly' }, id).coordinator).toBe(false)
    expect(profiles.save({ name: 'Plain', agent: 'claude', capability: 'develop' }).coordinator).toBeUndefined()
  })
  it('runs one developer at a time, holds off what would reach the caller by itself and cancels without deleting files', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const first = await profiles.dispatch(parentId, developer.id, 'Implement part one')
    const second = await profiles.dispatch(parentId, developer.id, 'Implement part two')
    await waitFor(() => store.call(first.id).state === 'running')
    expect(store.call(second.id).state).toBe('queued')
    // Nothing reaches the caller of itself while the member edits its directories.
    await expect(chats.send(parentId, 'Edit the same files')).rejects.toMatchObject({ reason: 'agent-call-writing' })
    await chats.stop(parentId)
    await expect(chats.continue(parentId)).rejects.toMatchObject({ reason: 'agent-call-writing' })
    await profiles.cancelForParent(parentId)
    expect(profiles.calls(parentId).map((call) => call.state)).toEqual(['cancelled', 'cancelled'])
    expect(chats.get(first.conversationId).sessionId).toBeNull()
    expect(profiles.calls(parentId).every((call) => call.delivered)).toBe(true)
  })
  it('lets the user go on talking to the caller while a member edits, telling its agent to keep its hands off', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const first = await profiles.dispatch(parentId, developer.id, 'Implement part one')
    const second = await profiles.dispatch(parentId, developer.id, 'Implement part two')
    await waitFor(() => store.call(first.id).state === 'running')
    // Stopped or not, the user readies the caller and writes to it.
    await chats.stop(parentId)
    const repo = chats.get(parentId).projectPaths[0]!
    await chats.continue(parentId, undefined, undefined, false, true)
    await chats.send(parentId, 'Why split it in two?', [], false, false, 'asked', undefined, true)
    const session = chats.get(parentId).sessionId!
    const told = sent(session).at(-1) ?? ''
    expect(told).toBe(delegationWritingMessage([`Developer 在 ${repo}`], 'Why split it in two?'))
    expect(withoutDelegationWritingNote(told)).toBe('Why split it in two?')
    expect(chats.get(parentId).chat?.turn).toBe('running')
    // Members still take turns, and a result waits for the caller's turn as it always did.
    expect(store.call(second.id).state).toBe('queued')
    complete(chats.get(first.conversationId).sessionId!, 'Part one built')
    await waitFor(() => store.call(first.id).state === 'completed')
    expect(store.call(first.id).delivered).toBe(false)
    expect(store.call(second.id)).toMatchObject({ state: 'queued', waiting: 'parent' })
    complete(session, 'Because the halves ship apart')
    await waitFor(() => store.call(second.id).state === 'running')
    // The first result still waits: the second member edits the caller's directories now.
    expect(store.call(first.id).delivered).toBe(false)
    complete(chats.get(second.conversationId).sessionId!, 'Part two built')
    await waitFor(() => [first, second].every((call) => store.call(call.id).delivered))
    const back = chats.messages(parentId).filter((message) => message.eventKey.includes('agent-result:'))
    expect(back).toHaveLength(1)
    expect(back[0]?.text).toContain('Part one built')
    expect(back[0]?.text).not.toContain('委派的成员正在修改文件')
  })
  it('returns results that come back together in one message, for one turn of the caller', async () => {
    const tester = profiles.save({ name: 'Tester', agent: 'claude', capability: 'readOnly' })
    const first = await profiles.dispatch(parentId, reviewer.id, 'Review it')
    const second = await profiles.dispatch(parentId, tester.id, 'Test it')
    await waitFor(() => [first, second].every((call) => store.call(call.id).state === 'running'))
    complete(chats.get(first.conversationId).sessionId!, 'Looks right')
    complete(chats.get(second.conversationId).sessionId!, 'Tests pass')
    await waitFor(() => [first, second].every((call) => store.call(call.id).delivered))
    const returned = chats.chatPage(parentId).items.filter((item) => item.kind === 'user' && item.id.startsWith('u:agent-result:'))
    expect(returned.map((item) => item.id)).toEqual([`u:agent-result:${first.id},${second.id}`])
    expect(chats.messages(parentId).filter((message) => message.text.includes('Looks right') && message.text.includes('Tests pass'))).toHaveLength(1)
  })
  it('does not send again a result the caller read through its status tool', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const review = await profiles.dispatch(parentId, reviewer.id, 'Review it')
    const work = await profiles.dispatch(parentId, developer.id, 'Build it')
    await waitFor(() => [review, work].every((call) => store.call(call.id).state === 'running'))
    // Held while the developer edits; read in the meantime.
    complete(chats.get(review.conversationId).sessionId!, 'Looks right')
    await waitFor(() => store.call(review.id).state === 'completed')
    expect((await profiles.read(parentId)).find((call) => call.id === review.id)).toMatchObject({ result: 'Looks right', delivered: true })
    complete(chats.get(work.conversationId).sessionId!, 'Built')
    await waitFor(() => store.call(work.id).delivered)
    expect(chats.chatPage(parentId).items.filter((item) => item.kind === 'user' && item.id.startsWith('u:agent-result:')).map((item) => item.id)).toEqual([`u:agent-result:${work.id}`])
    expect(chats.messages(parentId).some((message) => message.text.includes('Looks right'))).toBe(false)
  })
  it('sends failures back to the parent instead of treating them as success', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review')
    await waitFor(() => store.call(call.id).state === 'running')
    complete(chats.get(call.conversationId).sessionId!, 'Could not read the file', true)
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id).state).toBe('failed')
    expect(chats.messages(parentId).some((message) => message.text.includes('"state":"failed"'))).toBe(true)
  })
  describe('a member asking its caller', () => {
    const questionsBack = () => chats.chatPage(parentId).items.filter((item) => item.kind === 'user' && item.id.startsWith('u:agent-question:')).map((item) => item.id)

    it('lets a shared developer hand its question back between turns and resume after the answer', async () => {
      const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      const other = await chats.create('claude', chats.get(parentId).projectPaths, false, { deferStart: true })
      await chats.send(parentId, 'Delegate a small change')
      const call = await profiles.dispatch(parentId, developer.id, 'Change the theme color')
      complete(chats.get(parentId).sessionId!, 'Delegated')
      await waitFor(() => store.call(call.id).state === 'running')
      await chats.stop(parentId)
      const child = chats.get(call.conversationId)
      await profiles.ask(child.id, 'Blue or green?', ['Blue', 'Green'])

      await expect(chats.continue(parentId)).rejects.toMatchObject({ reason: 'agent-call-writing' })
      complete(child.sessionId!, 'Asked the caller')
      await expect.poll(questionsBack, { timeout: 2000 }).toEqual([`u:agent-question:${call.id}#1`])
      await waitFor(() => store.call(call.id).questions?.[0]?.delivered === true)
      expect(store.call(call.id).state).toBe('awaiting')
      const repo = chats.get(parentId).projectPaths[0]!
      const parentSession = chats.get(parentId).sessionId!
      expect(sent(parentSession).at(-1)).toContain(delegationWritingMessage([`Developer 在 ${repo}`], ''))
      await expect(chats.continue(other.id)).rejects.toMatchObject({ reason: 'agent-call-writing' })

      await profiles.reply(parentId, call.id, 'Blue', 'caller')
      await waitFor(() => store.call(call.id).waiting === 'parent')
      expect(store.call(call.id).state).toBe('queued')
      complete(parentSession, 'Answered the question')
      await waitFor(() => store.call(call.id).state === 'running')
      expect(sent(chats.get(child.id).sessionId!).at(-1)).toContain('回答：Blue')
      complete(chats.get(child.id).sessionId!, 'Set the color')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id).state).toBe('completed')
    })

    const asking = async () => {
      await chats.send(parentId, 'Get the module reviewed')
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      complete(chats.get(parentId).sessionId!, 'delegated')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      const question = await profiles.ask(child.id, 'Which branch?', ['main', 'dev'])
      complete(child.sessionId!, 'Asked the caller')
      return { call, child, question }
    }

    it('waits with the question open, hands it to the caller once, and goes on with the caller\'s answer', async () => {
      const { call, child, question } = await asking()
      await waitFor(() => questionsBack().length === 1)
      expect(questionsBack()).toEqual([`u:agent-question:${call.id}#1`])
      // The member's turn ended on asking: that ends nothing.
      expect(store.call(call.id)).toMatchObject({ state: 'awaiting', result: null, delivered: false, questions: [{ id: question.id, text: 'Which branch?', options: ['main', 'dev'], answer: null, delivered: true }] })
      const back = chats.messages(parentId).find((message) => message.eventKey.includes('agent-question:'))!
      expect(back.text).toContain('"questionId":"' + question.id + '"')
      expect(back.text).toContain('antumi_agent_reply')
      await expect(profiles.ask(child.id, 'Again?')).rejects.toMatchObject({ reason: 'agent-call-ask-asking' })
      complete(chats.get(parentId).sessionId!, 'answering')
      await profiles.reconcile()
      expect(questionsBack()).toHaveLength(1)
      const answered = await profiles.reply(parentId, call.id, 'main', 'caller')
      expect(answered.questions?.[0]).toMatchObject({ answer: 'main', answeredBy: 'caller' })
      await waitFor(() => sent(chats.get(child.id).sessionId ?? '').some((text) => text.includes('主会话回答了你的问题') && text.includes('回答：main')))
      await waitFor(() => store.call(call.id).state === 'running')
      await expect(profiles.reply(parentId, call.id, 'dev', 'user', question.id)).rejects.toMatchObject({ reason: 'agent-call-reply-answered', message: expect.stringContaining('主会话回答过：main') })
      complete(chats.get(child.id).sessionId!, 'Reviewed main')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Reviewed main' })
    })

    it('takes the user\'s answer from the card, and hands the caller nothing more', async () => {
      const { call, child } = await asking()
      // Answered before the caller's turn had it.
      await profiles.reply(parentId, call.id, 'dev', 'user')
      await waitFor(() => sent(chats.get(child.id).sessionId ?? '').some((text) => text.startsWith('用户回答了你的问题')))
      await profiles.reconcile()
      expect(questionsBack()).toEqual([])
      expect(store.call(call.id).questions?.[0]).toMatchObject({ answer: 'dev', answeredBy: 'user' })
    })

    it('ends an open question with the call, and hands over none the caller read in its status', async () => {
      const first = await asking()
      await waitFor(() => questionsBack().length === 1)
      await profiles.cancel(parentId, first.call.id)
      await expect(profiles.reply(parentId, first.call.id, 'main', 'caller')).rejects.toMatchObject({ reason: 'agent-call-reply-closed' })
      // Asked again by another member, and seen through the status tool before its turn could have it.
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review again')
      await waitFor(() => store.call(call.id).state === 'running')
      const busy = chats.get(parentId).sessionId
      if (busy) complete(busy, 'busy')
      await profiles.ask(call.conversationId, 'Which file?')
      expect((await profiles.read(parentId)).find((each) => each.id === call.id)?.questions?.[0]?.delivered).toBe(true)
      complete(chats.get(call.conversationId).sessionId!, 'Asked')
      await profiles.reconcile()
      expect(questionsBack()).toHaveLength(1)
    })

    it('lets only a member at work ask', async () => {
      await expect(profiles.ask(parentId, 'Anyone?')).rejects.toMatchObject({ reason: 'agent-call-ask-not-delegated' })
    })
  })
  describe('an agent\'s home conversation', () => {
    const modeOf = () => daemon.spawns.map((spawn) => spawn.args).filter((args) => args.includes('stream-json')).map((args) => args[args.indexOf('--permission-mode') + 1]).at(-1)
    beforeEach(() => { chats.setProfiles((id) => profiles.saved(id)) })

    it('opens once, pinned and not started, in the agent\'s projects and the mode the user holds it to', async () => {
      const repo = path.join(root, 'project')
      const worker = profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Ship it.', projectPaths: [repo], permissions: { mode: 'acceptEdits' } })
      const spawned = daemon.spawns.length
      const [home, again] = await Promise.all([profiles.openHome(worker.id), profiles.openHome(worker.id)])
      expect(again.id).toBe(home.id)
      expect(home).toMatchObject({ title: 'Worker', sessionId: null, projectPaths: [repo], profile: { id: worker.id }, chatOptions: { permissionMode: 'acceptEdits' } })
      expect(home.pinnedAt).toEqual(expect.any(Number))
      expect(daemon.spawns).toHaveLength(spawned)
      expect(profiles.saved(worker.id)).toMatchObject({ homeConversationId: home.id, projectPaths: [repo] })
      expect((await profiles.openHome(worker.id)).id).toBe(home.id)
      // An agent that only reads gets one that only reads, in a folder of its own.
      const reading = await profiles.openHome(reviewer.id)
      expect(reading).toMatchObject({ workspaceReadOnly: true, projectPaths: [], profile: { id: reviewer.id } })
      expect((await profiles.openHome(reviewer.id)).id).toBe(reading.id)
    })

    it('runs an agent that only reads in the mode the user set on it, wherever it goes', async () => {
      const careful = profiles.save({ name: 'Careful reader', agent: 'claude', capability: 'readOnly', permissions: { mode: 'acceptEdits' } })
      expect(profiles.get(careful.id)).toMatchObject({ delegationMode: 'acceptEdits', permissions: { mode: 'acceptEdits' } })
      expect(await profiles.openHome(careful.id)).toMatchObject({ readOnlyByInstruction: true, chatOptions: { permissionMode: 'acceptEdits' } })
      const trusted = (await chats.create('claude', chats.get(parentId).projectPaths, true, { permissionMode: 'bypass' })).id
      expect(await profiles.dispatch(trusted, careful.id, 'Only read')).toMatchObject({ readOnly: true, readOnlyByInstruction: true, permissionMode: 'acceptEdits' })
    })

    it('holds an agent that only reads to reading by its instructions, in a mode the user may switch, and hands its members its mode', async () => {
      const home = await profiles.openHome(reviewer.id)
      expect(home).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: true, chatOptions: { permissionMode: 'ask' } })
      await chats.continue(home.id)
      const spawn = daemon.spawns.at(-1)!.args
      expect(spawn).not.toContain('--disallowedTools')
      expect(JSON.stringify(spawn)).toContain('你只读，不改文件')
      await chats.setOption(home.id, 'permissionMode', 'acceptEdits')
      expect(chats.get(home.id).chatOptions?.permissionMode).toBe('acceptEdits')
      // Its members read too, told so, in its mode rather than fenced.
      const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      profiles.save({ ...reviewer, callableProfiles: [developer.id] }, reviewer.id)
      conversations.setProfile(home.id, profiles.get(reviewer.id))
      expect(await profiles.dispatch(home.id, developer.id, 'Look into it')).toMatchObject({ readOnly: true, readOnlyByInstruction: true, permissionMode: 'acceptEdits' })
    })

    it('goes on as the agent is saved now: its instructions and the mode it is held to take effect at the next start', async () => {
      const worker = profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Ship it.' })
      const home = await profiles.openHome(worker.id)
      const other = await chats.create('claude', [], true, { profile: profiles.get(worker.id), deferStart: true })
      await chats.continue(home.id)
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('Ship it.')
      await chats.stop(home.id)

      profiles.save({ name: 'Shipper', agent: 'claude', capability: 'develop', instructions: 'Review before shipping.', permissions: { mode: 'acceptEdits' } }, worker.id)
      await chats.continue(home.id)
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('Review before shipping.')
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).not.toContain('Ship it.')
      expect(modeOf()).toBe('acceptEdits')
      expect(chats.get(home.id)).toMatchObject({ title: 'Shipper', profile: { instructions: 'Review before shipping.' }, chatOptions: { permissionMode: 'acceptEdits' } })
      // Any other conversation of the agent's keeps it as it was when the conversation began.
      await chats.continue(other.id)
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('Ship it.')
      expect(chats.get(other.id).profile).toMatchObject({ instructions: 'Ship it.' })
    })

    it('lets an agent up with nothing to do go when it is edited, and one at work once its turn is over, so the next message has it as saved', async () => {
      const worker = profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Ship it.' })
      const home = await profiles.openHome(worker.id)
      await chats.continue(home.id)
      await chats.send(home.id, 'first', [])
      const session = chats.get(home.id).sessionId!
      // At work: it goes on as it was until the turn ends.
      profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Review before shipping.' }, worker.id)
      await profiles.reconcile()
      expect(chats.get(home.id).sessionId).toBe(session)
      complete(session)
      await waitFor(() => chats.get(home.id).sessionId === null)
      await chats.continue(home.id)
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('Review before shipping.')
      // Idle: it goes at once. A save that changes nothing leaves it up.
      await chats.send(home.id, 'second', [])
      const next = chats.get(home.id).sessionId!
      complete(next)
      await profiles.reconcile()
      // The session it went on with may keep the instructions it began with, so the first message
      // after the edit says the new ones, once.
      await chats.send(home.id, 'third', [])
      complete(next)
      await profiles.reconcile()
      expect(sent(next)).toEqual([agentUpdateMessage({ name: 'Worker', instructions: 'Review before shipping.' }, 'second'), 'third'])
      expect(chats.chatPage(home.id).items.flatMap((item) => item.kind === 'user' ? [withoutMessageNotes(item.text)] : [])).toEqual(['first', 'second', 'third'])
      profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Review before shipping.' }, worker.id)
      await profiles.reconcile()
      expect(chats.get(home.id).sessionId).toBe(next)
      // Nor does a new face, which its agent never sees.
      profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Review before shipping.', avatar: { mascot: 'frog', color: 'mint' } }, worker.id)
      await profiles.reconcile()
      expect(chats.get(home.id).sessionId).toBe(next)
      profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Ship on Fridays.' }, worker.id)
      await waitFor(() => chats.get(home.id).sessionId === null)
    })

    it('has the user\'s message sent while an edited home restarts wait for it and go to the agent as saved now', async () => {
      const worker = profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Ship it.' })
      const home = await profiles.openHome(worker.id)
      await chats.continue(home.id)
      await chats.send(home.id, 'first', [])
      const old = chats.get(home.id).sessionId!
      complete(old)
      await waitFor(() => chats.agentIdle(home.id))
      const request = daemon.request
      let release = () => {}
      const killing = new Promise<void>((resolve) => { release = resolve })
      let killed = false
      vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
        if (method === 'kill') { killed = true; await killing }
        return request(method, params)
      })
      profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Review before shipping.' }, worker.id)
      await waitFor(() => killed)
      // Sent as the save stops the old process: it waits for the restart rather than failing.
      const sending = chats.send(home.id, 'right after saving', [], false, false, undefined, undefined, true)
      release()
      await sending
      const next = chats.get(home.id).sessionId!
      expect(next).not.toBe(old)
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('Review before shipping.')
      expect(sent(next).map(withoutMessageNotes)).toEqual(['right after saving'])
      expect(sent(old)).toEqual(['first'])
    })

    it('goes on in a new Codex thread from a handoff once the agent\'s name or instructions change, as a resumed thread keeps its first ones', async () => {
      const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
      const frames = (sessionId: string) => daemon.written(sessionId).map((frame) => JSON.stringify(frame))
      // Answers a Codex start as app-server does: the handshake, then the thread asked for.
      const opens = async <T>(starting: Promise<T>, thread: string): Promise<{ result: T; sessionId: string; opened: string }> => {
        const sessionId = `pipe-${daemon.spawns.length + 1}`
        const asked = (method: string) => frames(sessionId).find((frame) => frame.includes(`"method":"${method}"`))
        while (!asked('initialize')) await settle()
        daemon.emit(sessionId, { id: 'antumi-init', result: {} })
        while (!asked('thread/start') && !asked('thread/resume')) await settle()
        const opened = asked('thread/resume') ? 'thread/resume' : 'thread/start'
        daemon.emit(sessionId, { id: 'antumi-thread', result: { thread: { id: thread }, model: 'gpt-x' } })
        return { result: await starting, sessionId, opened }
      }
      const turns = (sessionId: string) => daemon.written(sessionId).flatMap((frame) => {
        const params = typeof frame === 'object' && frame !== null && Reflect.get(frame, 'method') === 'turn/start' ? Reflect.get(frame, 'params') : null
        const input = params ? Reflect.get(params, 'input') : null
        return Array.isArray(input) ? [String(Reflect.get(input[0], 'text'))] : []
      })
      const answer = (sessionId: string, turn: string, text: string) => {
        daemon.emit(sessionId, { method: 'turn/started', params: { turn: { id: turn } } })
        daemon.emit(sessionId, { method: 'item/completed', params: { item: { type: 'agentMessage', id: `m-${turn}`, text } } })
        daemon.emit(sessionId, { method: 'turn/completed', params: { turn: { id: turn, status: 'completed', error: null } } })
      }
      const coder = profiles.save({ name: 'Coder', agent: 'codex', capability: 'develop', instructions: 'The word is ALPHA.' })
      const home = await profiles.openHome(coder.id)
      const first = await opens(chats.continue(home.id), 'thread-1')
      await chats.send(home.id, 'first', [])
      answer(first.sessionId, 'turn-1', 'ALPHA')
      await waitFor(() => chats.get(home.id).chat?.turn === 'idle')
      await chats.stop(home.id)

      profiles.save({ name: 'Coder Two', agent: 'codex', capability: 'develop', instructions: 'The word is BRAVO.' }, coder.id)
      const renewed = await opens(chats.continue(home.id), 'thread-2')
      expect(renewed.opened).toBe('thread/start')
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('The word is BRAVO.')
      // What was said so far reaches the new thread through a handoff, named in front of the next
      // message, which says why the thread is new: one turn, and the chat shows the message alone.
      await settle()
      expect(turns(renewed.sessionId)).toEqual([])
      await chats.send(home.id, 'second', [])
      const [carried] = turns(renewed.sessionId)
      expect(carried).toContain('换了新的会话接着聊')
      expect(carried!.endsWith('\n\nsecond')).toBe(true)
      expect(carried).not.toContain('The word is')
      const file = /移交文件 (\S+?)，/.exec(carried!)?.[1]
      expect(readFileSync(file!, 'utf8')).toContain('first')
      answer(renewed.sessionId, 'turn-2', 'BRAVO')
      await waitFor(() => chats.get(home.id).chat?.turn === 'idle')
      await chats.send(home.id, 'third', [])
      expect(turns(renewed.sessionId)).toHaveLength(2)
      expect(turns(renewed.sessionId).at(-1)).toBe('third')
      answer(renewed.sessionId, 'turn-3', 'BRAVO')
      await waitFor(() => chats.get(home.id).chat?.turn === 'idle')
      expect(chats.chatPage(home.id).items.flatMap((item) => item.kind === 'user' ? [withoutMessageNotes(item.text)] : [])).toEqual(['first', 'second', 'third'])
      await chats.stop(home.id)
      // Once renewed, it resumes that thread as any other start does.
      expect((await opens(chats.continue(home.id), 'thread-2')).opened).toBe('thread/resume')
    })

    it('opens a coordinator\'s home in its projects, tells it it only coordinates, and keeps it home when it stops', async () => {
      const repo = path.join(root, 'project')
      const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true, projectPaths: [repo], permissions: { mode: 'acceptEdits' } })
      const home = await profiles.openHome(lead.id)
      expect(home).toMatchObject({ projectPaths: [repo], workspacePath: repo, workspaceReadOnly: false, chatOptions: { permissionMode: 'acceptEdits' } })
      expect(home.referencePaths).toBeUndefined()
      await chats.continue(home.id)
      const spawn = daemon.spawns.at(-1)!
      expect(spawn.cwd).toBe(repo)
      // Nothing fences it: its instructions alone keep it from the code.
      expect(spawn.args).not.toContain('--disallowedTools')
      expect(JSON.stringify(spawn.args)).toContain('你只协调，不自己改项目里的代码。')
      await chats.stop(home.id)
      // Its way of working changed, it is the same home, told so with its next message.
      profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: false, projectPaths: [repo] }, lead.id)
      expect((await profiles.openHome(lead.id)).id).toBe(home.id)
    })

    it('opens a coordinator\'s own conversations in their projects as anyone\'s, and another home for one made reading them', async () => {
      const repo = path.join(root, 'project')
      const other = path.join(root, 'other'); mkdirSync(other)
      const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true, projectPaths: [repo] })
      const blank = await chats.create('claude', [], false, { profile: profiles.get(lead.id), deferStart: true })
      expect(await chats.addProject(blank.id, other)).toMatchObject({ projectPaths: [other] })
      const nightly = await chats.create('claude', [repo], true, { profile: profiles.get(lead.id), deferStart: true }, { id: crypto.randomUUID(), title: 'Nightly' })
      expect(nightly).toMatchObject({ projectPaths: [repo], workspacePath: repo })
      // A home from when a coordinator's projects were mounted as references is opened anew, in them.
      const mounted = await chats.create('claude', [], true, { profile: profiles.get(lead.id), referencePaths: [repo], deferStart: true })
      store.setHome(lead.id, mounted.id)
      const home = await profiles.openHome(lead.id)
      expect(home.id).not.toBe(mounted.id)
      expect(home).toMatchObject({ projectPaths: [repo] })
    })

    it('tells a home with no project that its agent came to coordinate, or stopped, with its next message', async () => {
      const lead = profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop' })
      const home = await profiles.openHome(lead.id)
      await chats.continue(home.id)
      await chats.send(home.id, 'first', [])
      const session = chats.get(home.id).sessionId!
      complete(session)
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).not.toContain('你只协调')
      profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true }, lead.id)
      await waitFor(() => chats.get(home.id).sessionId === null)
      expect((await profiles.openHome(lead.id)).id).toBe(home.id)
      await chats.continue(home.id)
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('你只协调，不自己改项目里的代码。')
      await chats.send(home.id, 'second', [])
      const next = chats.get(home.id).sessionId!
      expect(sent(next)[0]).toContain('你只协调，不自己改项目里的代码。')
      expect(withoutMessageNotes(sent(next)[0]!)).toBe('second')
      complete(next)
      profiles.save({ name: 'Lead', agent: 'claude', capability: 'develop', coordinator: false }, lead.id)
      await waitFor(() => chats.get(home.id).sessionId === null)
      await chats.continue(home.id)
      await chats.send(home.id, 'third', [])
      expect(sent(chats.get(home.id).sessionId!)[0]).toContain('你不再只协调')
    })

    it('is another once the user put it away, or the agent runs on another agent or stops developing', async () => {
      const worker = profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Ship it.' })
      const first = await profiles.openHome(worker.id)
      await chats.setArchived(first.id, true)
      const second = await profiles.openHome(worker.id)
      expect(second.id).not.toBe(first.id)

      profiles.save({ name: 'Worker', agent: 'codex', capability: 'develop', instructions: 'Ship it.' }, worker.id)
      const third = await profiles.openHome(worker.id)
      expect(third).toMatchObject({ agent: 'codex' })
      expect(third.id).not.toBe(second.id)
      // The one left behind goes on as the conversation it was.
      expect(chats.get(second.id)).toMatchObject({ agent: 'claude', archivedAt: null, profile: { agent: 'claude' } })

      profiles.save({ name: 'Worker', agent: 'codex', capability: 'readOnly', instructions: 'Ship it.' }, worker.id)
      const fourth = await profiles.openHome(worker.id)
      expect(fourth).toMatchObject({ workspaceReadOnly: true })
      expect(fourth.id).not.toBe(third.id)
    })

    it('is put away with its history and opened anew when the user asks', async () => {
      const worker = profiles.save({ name: 'Worker', agent: 'claude', capability: 'develop', instructions: 'Ship it.' })
      const first = await profiles.openHome(worker.id)
      const second = await profiles.resetHome(worker.id)
      expect(second.id).not.toBe(first.id)
      expect(chats.get(first.id)).toMatchObject({ pinnedAt: null })
      expect(chats.get(first.id).archivedAt).toEqual(expect.any(Number))
      expect(second.pinnedAt).toEqual(expect.any(Number))
      expect(profiles.saved(worker.id)).toMatchObject({ homeConversationId: second.id })
      await expect(profiles.openHome(crypto.randomUUID())).rejects.toMatchObject({ reason: 'profile-not-found' })
    })
  })

  it('finds a saved agent by id, archived or not, and none under an id nothing was saved with', () => {
    profiles.archive(reviewer.id, true)
    expect(profiles.saved(reviewer.id)).toMatchObject({ id: reviewer.id, archivedAt: expect.any(Number) })
    expect(profiles.saved('7a2d3b5f-2c3d-4e4f-9a0b-1c2d3e4f5a6b')).toBeNull()
  })
  it('restores queued work and archived roles do not change its saved snapshot', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    await chats.send(parentId, 'Working')
    const call = await profiles.dispatch(parentId, developer.id, 'Build later')
    profiles.archive(developer.id, true)
    expect(profiles.available(parentId).map((profile) => profile.id)).toEqual([reviewer.id])
    await delivery.close(); await profiles.close()
    store = new AgentProfileStore(path.join(root, 'antumi.db'))
    profiles = new AgentProfileService(store, chats, { profile: () => {}, call: () => delivery?.tick() })
    bindDelivery()
    complete(chats.get(parentId).sessionId!, 'ready')
    await profiles.reconcile()
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).profile?.archivedAt).toBeNull()
  })

  it('returns work to a task conversation and preserves its planning constraint', async () => {
    const parent = await chats.startForTask({ id: 'task-1', title: 'Plan a feature', agent: 'claude' }, {
      cwd: chats.get(parentId).workspacePath, extraDirs: [], planOnly: true, session: 'new', permissionMode: 'plan'
    })
    const call = await profiles.dispatch(parent.id, reviewer.id, 'Analyze the API')
    await waitFor(() => store.call(call.id).state === 'running')
    complete(chats.get(call.conversationId).sessionId!, 'API analysis complete')
    await waitFor(() => store.call(call.id).delivered)
    expect(chats.get(parent.id)).toMatchObject({ taskId: 'task-1', planOnly: true })
    expect(chats.messages(parent.id).some((message) => message.text.includes('API analysis complete'))).toBe(true)
  })

  it('runs developers whose scopes keep apart at once, and queues one that would meet another', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths[0]!
    for (const dir of ['sim', 'host', 'docs']) mkdirSync(path.join(repo, dir))
    const simulation = await profiles.dispatch(parentId, developer.id, 'Run the simulation', undefined, 'shared', ['sim'])
    const host = await profiles.dispatch(parentId, developer.id, 'Change the host tool', undefined, 'shared', [path.join(repo, 'host')])
    const bench = await profiles.dispatch(parentId, developer.id, 'Extend the test bench', undefined, 'shared', ['sim/tb'])
    const whole = await profiles.dispatch(parentId, developer.id, 'Tidy the project')
    expect(simulation.scope).toEqual([path.join(repo, 'sim')])
    await waitFor(() => store.call(simulation.id).state === 'running' && store.call(host.id).state === 'running')
    await waitFor(() => store.call(bench.id).waiting === 'writer' && store.call(whole.id).waiting === 'writer')
    expect([store.call(bench.id).state, store.call(whole.id).state]).toEqual(['queued', 'queued'])
    // Each member is told where it may edit.
    expect(sent(chats.get(simulation.conversationId).sessionId!).at(-1)).toContain('你只能修改这些目录里的文件：sim。')
    // Another conversation is told of the members only where it meets them, and nothing of its own goes.
    const elsewhere = await chats.create('claude', [path.join(repo, 'docs')], false, { permissionMode: 'ask' })
    await chats.send(elsewhere.id, 'Write the guide', [], false, false, undefined, undefined, true)
    expect(sent(chats.get(elsewhere.id).sessionId!).at(-1)).toBe('Write the guide')
    const above = await chats.create('claude', [repo], false, { permissionMode: 'ask', deferStart: true })
    await expect(chats.send(above.id, 'Edit by itself')).rejects.toMatchObject({ reason: 'agent-call-writing', message: expect.stringContaining(`Developer 在 ${path.join(repo, 'sim')}`) })
    await chats.continue(above.id, undefined, undefined, false, true)
    await chats.send(above.id, 'Where is the old project?', [], false, false, undefined, undefined, true)
    expect(sent(chats.get(above.id).sessionId!).at(-1)).toBe(delegationWritingMessage([`Developer 在 ${path.join(repo, 'sim')}`, `Developer 在 ${path.join(repo, 'host')}`], 'Where is the old project?'))
    complete(chats.get(above.id).sessionId!, 'In the parent folder')
    complete(chats.get(elsewhere.id).sessionId!, 'Written')
    complete(chats.get(simulation.conversationId).sessionId!, 'Simulation passed')
    await waitFor(() => store.call(bench.id).state === 'running')
    expect(store.call(whole.id).state).toBe('queued')
    await profiles.cancelForParent(parentId)
  })
  it('hands a result back while only members in the caller\'s scopes still edit, telling it where they are', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths[0]!
    const simulation = await profiles.dispatch(parentId, developer.id, 'Run the simulation', undefined, 'shared', ['sim'])
    const host = await profiles.dispatch(parentId, developer.id, 'Change the host tool', undefined, 'shared', ['host'])
    await waitFor(() => store.call(simulation.id).state === 'running' && store.call(host.id).state === 'running')
    complete(chats.get(host.conversationId).sessionId!, 'Host tool changed')
    await waitFor(() => store.call(host.id).delivered)
    expect(store.call(simulation.id).state).toBe('running')
    const told = sent(chats.get(parentId).sessionId!).at(-1) ?? ''
    expect(told.startsWith(delegationWritingMessage([`Developer 在 ${path.join(repo, 'sim')}`], ''))).toBe(true)
    expect(told).toContain('Host tool changed')
    // A member it did not scope still holds every result back.
    complete(chats.get(parentId).sessionId!, 'Merged the host change')
    const reader = await profiles.dispatch(parentId, reviewer.id, 'Review the host change')
    const whole = await profiles.dispatch(parentId, developer.id, 'Tidy the project')
    complete(chats.get(simulation.conversationId).sessionId!, 'Simulation passed')
    await waitFor(() => store.call(simulation.id).delivered && store.call(whole.id).state === 'running' && store.call(reader.id).state === 'running')
    complete(chats.get(parentId).sessionId!, 'Noted')
    complete(chats.get(reader.conversationId).sessionId!, 'Looks right')
    await waitFor(() => store.call(reader.id).state === 'completed')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(store.call(reader.id).delivered).toBe(false)
    await profiles.cancelForParent(parentId)
  })
  it('takes a scope only for a shared developer, inside what the caller may edit', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths[0]!
    const invalid = expect.objectContaining({ reason: 'invalid-params' })
    await expect(profiles.dispatch(parentId, developer.id, 'Edit', undefined, 'shared', ['../elsewhere'])).rejects.toEqual(invalid)
    await expect(profiles.dispatch(parentId, reviewer.id, 'Read', undefined, 'shared', ['sim'])).rejects.toEqual(invalid)
    await expect(profiles.dispatch(parentId, developer.id, 'Edit', undefined, 'worktree', ['sim'])).rejects.toEqual(invalid)
    expect((await profiles.dispatch(parentId, developer.id, 'Edit all', 'all', 'shared', ['.'])).scope).toBeNull()
    const made = await profiles.dispatch(parentId, developer.id, 'Start a module', 'module', 'shared', ['new-module'])
    expect(made.scope).toEqual([path.join(repo, 'new-module')])
    expect((await profiles.dispatch(parentId, developer.id, 'Start a module', 'module', 'shared', ['new-module'])).id).toBe(made.id)
    await expect(profiles.dispatch(parentId, developer.id, 'Start a module', 'module', 'shared', ['other-module'])).rejects.toEqual(invalid)
    await profiles.cancelForParent(parentId)
  })
  it('skips unrelated parents with only finished delegations when starting a writer', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const other = await chats.create('claude', [], false, { permissionMode: 'ask' })
    await profiles.dispatch(other.id, developer.id, 'Previous edit')
    await profiles.cancelForParent(other.id)
    // Nothing left to advance or deliver there, so any lookup of it comes from the writer check.
    expect(store.calls(other.id).every((call) => !agentCallOpen(call) && call.delivered)).toBe(true)

    const get = vi.spyOn(chats, 'get')
    onTestFinished(() => get.mockRestore())
    const writer = await profiles.dispatch(parentId, developer.id, 'Next edit')
    await waitFor(() => store.call(writer.id).state === 'running')
    expect(get).not.toHaveBeenCalledWith(other.id)
  })

  it('walks only callers with an open call or an undelivered result', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const done = await chats.create('claude', [], false, { permissionMode: 'ask' })
    await profiles.dispatch(done.id, developer.id, 'Finished edit')
    await profiles.cancelForParent(done.id)
    const call = await profiles.dispatch(parentId, developer.id, 'Open edit')
    expect(store.pendingParents()).toEqual([parentId])
    store.patchCall(call.id, { state: 'completed', delivered: false })
    expect(store.pendingParents()).toEqual([parentId])
    store.patchCall(call.id, { delivered: true })
    expect(store.pendingParents()).toEqual([])
  })

  it('serializes writers across conversations sharing a directory while readers run together', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const other = await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'ask' })
    const first = await profiles.dispatch(parentId, developer.id, 'Edit the module')
    await waitFor(() => store.call(first.id).state === 'running')
    const second = await profiles.dispatch(other.id, developer.id, 'Edit the same module')
    const reader = await profiles.dispatch(other.id, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(reader.id).state === 'running')
    expect(store.call(second.id).state).toBe('queued')
    await expect(chats.send(other.id, 'Edit while another writer runs')).rejects.toMatchObject({ reason: 'agent-call-writing' })
    // The user's own message goes, as between any two conversations in one project, with the note.
    await chats.continue(other.id, undefined, undefined, false, true)
    await chats.send(other.id, 'What does the module export?', [], false, false, undefined, undefined, true)
    expect(sent(chats.get(other.id).sessionId!).at(-1)).toBe(delegationWritingMessage([`Developer 在 ${chats.get(parentId).projectPaths[0]}`], 'What does the module export?'))
    complete(chats.get(other.id).sessionId!, 'A parser')
    await profiles.cancelForParent(parentId)
    profiles.tick()
    await waitFor(() => store.call(second.id).state === 'running')
    expect(chats.list(false, false, true).some((conversation) => conversation.id === second.conversationId)).toBe(true)
  })

  it('surfaces waiting directories when another conversation edits an overlapping project and resumes automatically on release', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const projectA = path.join(root, 'project-a')
    const projectB = path.join(root, 'project-b')
    const projectC = path.join(root, 'project-c')
    mkdirSync(projectA); mkdirSync(projectB); mkdirSync(projectC)

    await delivery.close()
    delivery = new DelegationDeliveryService(path.join(root, 'antumi.db'), chats, (id) => chats.refreshDelegation(id))
    delivery.register(profiles.deliverySource())
    delivery.register(profiles.questionSource())
    chats.setDelegationDelivery(delivery)

    const multi = await chats.create('claude', [projectA, projectB], false, { permissionMode: 'ask' })
    const other = await chats.create('claude', [projectB, projectC], false, { permissionMode: 'ask' })

    const writer = await profiles.dispatch(other.id, developer.id, 'Edit project B')
    await waitFor(() => store.call(writer.id).state === 'running')

    const first = await profiles.dispatch(multi.id, reviewer.id, 'Analyze project A')
    await waitFor(() => store.call(first.id).state === 'running')
    complete(chats.get(first.conversationId).sessionId!, 'Project A analysis done')
    await waitFor(() => store.call(first.id).state === 'completed')

    // Held conservatively because multi has write access to project B; only overlapping project B is reported.
    await expect.poll(() => chats.get(multi.id).delegationWaiting).toEqual({
      callIds: [first.id],
      reason: 'agent-call-writing',
      writers: [{ name: 'Developer', roots: [projectB] }]
    })
    expect(store.call(first.id).delivered).toBe(false)

    // Releasing project B automatically delivers the result and clears the waiting notice.
    complete(chats.get(writer.conversationId).sessionId!, 'Finished project B')
    await waitFor(() => store.call(first.id).delivered)
    expect(chats.get(multi.id).delegationWaiting).toBeNull()
    expect(chats.messages(multi.id).some((message) => message.text.includes('Project A analysis done'))).toBe(true)
  })

  it('does not block delivery on reference-only or fenced read-only overlap with another conversation writer', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const projectA = path.join(root, 'project-ref-a')
    const projectB = path.join(root, 'project-ref-b')
    mkdirSync(projectA); mkdirSync(projectB)

    const other = await chats.create('claude', [projectB], false, { permissionMode: 'ask' })
    const writer = await profiles.dispatch(other.id, developer.id, 'Edit project B')
    await waitFor(() => store.call(writer.id).state === 'running')

    // Parent mounts project B only as a read-only reference project: no writable overlap.
    const withRef = await chats.create('claude', [projectA, projectB], false, { permissionMode: 'ask', referencePaths: [projectB] })
    const refCall = await profiles.dispatch(withRef.id, reviewer.id, 'Inspect project A')
    await waitFor(() => store.call(refCall.id).state === 'running')
    complete(chats.get(refCall.conversationId).sessionId!, 'Ref parent result')
    await waitFor(() => store.call(refCall.id).delivered)

    // Fenced read-only (plan mode) parent is not blocked, but still receives the writing note
    // in case the user approves the plan and editing starts within the same turn.
    const fenced = await chats.create('claude', [projectA, projectB], false, { permissionMode: 'plan' })
    const fencedCall = await profiles.dispatch(fenced.id, reviewer.id, 'Plan project A')
    await waitFor(() => store.call(fencedCall.id).state === 'running')
    complete(chats.get(fencedCall.conversationId).sessionId!, 'Plan parent result')
    await waitFor(() => store.call(fencedCall.id).delivered)
    const fencedDelivered = sent(chats.get(fenced.id).sessionId!).at(-1) ?? ''
    expect(fencedDelivered.startsWith(delegationWritingMessage([`Developer 在 ${projectB}`], ''))).toBe(true)
    expect(fencedDelivered).toContain('Plan parent result')

    await profiles.cancelForParent(other.id)
  })

  it('marks the caller\'s own shared developer as own in delegationWaiting while holding sibling results', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths[0]!

    await delivery.close()
    delivery = new DelegationDeliveryService(path.join(root, 'antumi.db'), chats, (id) => chats.refreshDelegation(id))
    delivery.register(profiles.deliverySource())
    delivery.register(profiles.questionSource())
    chats.setDelegationDelivery(delivery)

    const writer = await profiles.dispatch(parentId, developer.id, 'Edit the whole project')
    const reader = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    await waitFor(() => store.call(writer.id).state === 'running' && store.call(reader.id).state === 'running')

    complete(chats.get(reader.conversationId).sessionId!, 'Looks good')
    await waitFor(() => store.call(reader.id).state === 'completed')

    await expect.poll(() => chats.get(parentId).delegationWaiting).toEqual({
      callIds: [reader.id],
      reason: 'agent-call-writing',
      writers: [{ name: 'Developer', roots: [repo], own: true }]
    })
    expect(store.call(reader.id).delivered).toBe(false)

    complete(chats.get(writer.conversationId).sessionId!, 'Edited')
    await waitFor(() => store.call(reader.id).delivered && store.call(writer.id).delivered)
    expect(chats.get(parentId).delegationWaiting).toBeNull()
  })

  it('starts a developing member once the caller\'s turn ends, leaving the dev server it runs alone', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    await chats.send(parentId, 'Start the dev server, then get the module built')
    const session = chats.get(parentId).sessionId!
    background(session, 'bg-parent', 'pnpm dev')
    const call = await profiles.dispatch(parentId, developer.id, 'Build the module')
    await waitFor(() => store.call(call.id).waiting === 'parent')
    expect(store.call(call.id).state).toBe('queued')
    complete(session, 'delegated')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(store.call(call.id).waiting).toBeNull()
    expect(chats.get(parentId)).toMatchObject({ sessionId: session, chat: { turn: 'running' } })
    complete(chats.get(call.conversationId).sessionId!, 'Built')
    await waitFor(() => store.call(call.id).delivered)
    expect(chats.get(parentId).sessionId).toBe(session)
    expect(chats.messages(parentId).some((message) => message.text.includes('Built'))).toBe(true)
  })

  it('starts a reading member while the caller works on, holding its result until the turn ends', async () => {
    await chats.send(parentId, 'Get a review, then keep going')
    const session = chats.get(parentId).sessionId!
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(store.call(call.id).waiting).toBeNull()
    expect(chats.get(parentId).chat?.turn).toBe('running')
    complete(chats.get(call.conversationId).sessionId!, 'No defects found')
    await waitFor(() => store.call(call.id).state === 'completed')
    await profiles.reconcile()
    expect(store.call(call.id).delivered).toBe(false)
    complete(session, 'Kept going')
    await waitFor(() => store.call(call.id).delivered)
    expect(chats.messages(parentId).some((message) => message.text.includes('No defects found'))).toBe(true)
  })

  it('frees an idle caller\'s slot while its members work', async () => {
    await chats.send(parentId, 'Get a review')
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(parentId).sessionId).not.toBeNull()
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => chats.get(parentId).sessionId === null)
    expect(store.call(call.id).state).toBe('running')
  })

  // #44: the user's continue and send are two calls; the launch's end must not let it go in between.
  it.each(['readOnly', 'scoped'] as const)('keeps a caller the user wakes while a %s member works until that turn is over', async (kind) => {
    await chats.send(parentId, 'Get the work done')
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    mkdirSync(path.join(chats.get(parentId).projectPaths[0]!, 'src'))
    const call = kind === 'readOnly'
      ? await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      : await profiles.dispatch(parentId, developer.id, 'Edit the module', undefined, 'shared', ['src'])
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => store.call(call.id).state === 'running' && chats.get(parentId).sessionId === null)
    const woken = await chats.continue(parentId, undefined, undefined, false, true)
    expect(woken.sessionId).not.toBeNull()
    delivery.tick(); await new Promise((resolve) => setTimeout(resolve, 30))
    expect(chats.get(parentId).sessionId).toBe(woken.sessionId)
    await chats.send(parentId, 'Anything back yet?', [], false, false, undefined, undefined, true)
    expect(chats.get(parentId).chat?.turn).toBe('running')
    expect(sent(woken.sessionId!).at(-1)).toContain('Anything back yet?')
    complete(woken.sessionId!, 'Still waiting on the member')
    await waitFor(() => chats.get(parentId).sessionId === null)
    expect(chats.messages(parentId).some((message) => message.role === 'assistant' && message.text === 'Still waiting on the member')).toBe(true)
    expect(store.call(call.id).state).toBe('running')
    await profiles.cancelForParent(parentId)
  })

  it('returns the caller slot through the delivery coordinator before starting a queued member', async () => {
    await chats.send(parentId, 'Get a review')
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 1 } }, () => { profiles.tick(); delivery?.tick() })
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    // The caller's own slot is the one it waits on, so it waits on the caller's turn, not on a slot.
    await waitFor(() => store.call(call.id).waiting === 'parent')
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => chats.get(parentId).chat?.turn === 'idle')
    await profiles.reconcile()
    await waitFor(() => chats.get(parentId).sessionId === null)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(store.call(call.id).waiting).toBeNull()
  })

  it('finishes a member that leaves a command running, stopping it and saying so', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Check the preview')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    background(child.sessionId!, 'bg-child', 'pnpm preview')
    complete(child.sessionId!, 'The preview is up on port 4173')
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id).state).toBe('completed')
    expect(store.call(call.id).result).toMatch(/^The preview is up on port 4173\n\n.*pnpm preview/)
    expect(chats.get(child.id).sessionId).toBeNull()
  })

  it('lets an edit start beside a dev server another conversation runs, and tells the member of it', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const other = await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'ask' })
    await chats.send(other.id, 'Run the dev server')
    const session = chats.get(other.id).sessionId!
    background(session, 'bg-other', 'pnpm dev --port 5173')
    const call = await profiles.dispatch(parentId, developer.id, 'Edit the module')
    await waitFor(() => store.call(call.id).waiting === 'writer')
    complete(session, 'The server runs')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(other.id).sessionId).toBe(session)
    expect(chats.messages(call.conversationId).some((message) => message.role === 'user' && message.text.includes('- pnpm dev --port 5173'))).toBe(true)
  })

  it('says a member waits for a free slot', async () => {
    const other = await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'ask' })
    await chats.send(other.id, 'Busy elsewhere')
    // Gone: an idle caller would be stopped to make room.
    await chats.stop(parentId)
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 1 } }, () => { profiles.tick(); delivery?.tick() })
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    await waitFor(() => store.call(call.id).waiting === 'capacity')
    expect(store.call(call.id).state).toBe('queued')
  })

  it('shows a member back at work as soon as its request is answered', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    daemon.emit(child.sessionId!, { type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_ask-1' } })
    await waitFor(() => store.call(call.id).state === 'awaiting')
    await chats.respond(child.id, 'ask-1', { decision: 'allow' })
    await waitFor(() => store.call(call.id).state === 'running')
    complete(child.sessionId!, 'Inspected')
    await waitFor(() => store.call(call.id).state === 'completed')
  })

  it('keeps an idle caller running while its only open member waits on the user', async () => {
    await chats.send(parentId, 'Get the module inspected')
    const session = chats.get(parentId).sessionId!
    const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    daemon.emit(child.sessionId!, { type: 'control_request', request_id: 'ask-2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_ask-2' } })
    await waitFor(() => store.call(call.id).state === 'awaiting')
    complete(session, 'delegated')
    await waitFor(() => chats.get(parentId).chat?.turn === 'idle')
    await profiles.reconcile()
    expect(chats.get(parentId).sessionId).toBe(session)
    // Back at work, the member is what the caller's slot goes to.
    await chats.respond(child.id, 'ask-2', { decision: 'allow' })
    await waitFor(() => store.call(call.id).state === 'running')
    await waitFor(() => chats.get(parentId).sessionId === null)
  })

  it('marks a vanished process as failed after reconciliation', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(call.id).state === 'running')
    await chats.stop(call.conversationId)
    await profiles.reconcile()
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id)).toMatchObject({ state: 'failed', delivered: true })
  })
  describe('a member in a worktree of its own', () => {
    let repo: string
    let developer: AgentProfile
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
    // What the member's conversation was sent first.
    const firstMessage = (conversationId: string) => chats.messages(conversationId).find((message) => message.role === 'user')?.text ?? ''
    beforeEach(async () => {
      repo = path.join(root, 'repo'); mkdirSync(repo)
      git(repo, 'init', '-q', '-b', 'main')
      writeFileSync(path.join(repo, 'a.txt'), 'a')
      git(repo, 'add', 'a.txt'); git(repo, 'commit', '-q', '-m', 'a')
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup: null })
      developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      parentId = (await chats.create('claude', [repo], false, { permissionMode: 'ask' })).id
    })

    it('works beside other members and the caller, on a branch from the caller\'s commit, and reports what git holds', async () => {
      const head = git(repo, 'rev-parse', 'HEAD')
      const first = await profiles.dispatch(parentId, developer.id, 'Rename the module', 'wt-1', 'worktree')
      const second = await profiles.dispatch(parentId, developer.id, 'Rename the other module', 'wt-2', 'worktree')
      expect(first).toMatchObject({ workspace: 'worktree', worktree: null, readOnly: false })
      await waitFor(() => store.call(first.id).state === 'running' && store.call(second.id).state === 'running')
      const laid = store.call(first.id).worktree!
      expect(laid).toMatchObject({ source: repo, base: head, stage: 'ready', setupFailures: [], outcome: null, removed: false })
      expect(laid.dir.startsWith(path.join(root, 'worktrees'))).toBe(true)
      expect(git(laid.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(laid.branch)
      expect(chats.get(first.conversationId).projectPaths).toEqual([laid.dir])
      expect(store.call(second.id).worktree!.dir).not.toBe(laid.dir)
      expect(firstMessage(first.conversationId)).toContain(`分支 \`${laid.branch}\``)
      // Neither member edits the caller's checkout: the caller goes on, and nothing reads as writing.
      expect(profiles.summary(parentId)).toMatchObject({ open: 2, writing: false })
      await chats.continue(parentId)
      await chats.send(parentId, 'Meanwhile, update the docs')
      expect(projects.recent()).not.toContain(laid.dir)
      // The member commits on its branch; its result carries what git says of it.
      writeFileSync(path.join(laid.dir, 'b.txt'), 'b')
      git(laid.dir, 'add', 'b.txt'); git(laid.dir, 'commit', '-q', '-m', 'b')
      writeFileSync(path.join(laid.dir, 'c.txt'), 'c')
      complete(chats.get(parentId).sessionId!, 'docs updated')
      complete(chats.get(first.conversationId).sessionId!, 'Renamed and committed')
      await waitFor(() => store.call(first.id).delivered)
      const done = store.call(first.id)
      expect(done.worktree!.outcome).toEqual({ branch: laid.branch, head: git(laid.dir, 'rev-parse', 'HEAD'), commits: 1, changes: 1, error: null })
      expect(done.result).toContain('Renamed and committed')
      expect(done.result).toContain(`（worktree 委派：分支 \`${laid.branch}\`，1 个提交，1 个未提交文件。有 1 个未提交文件留在 worktree 里`)
      const delivery = chats.messages(parentId).find((message) => message.eventKey.includes('agent-result:'))!
      expect(JSON.parse(delivery.text.split('\n')[1]!)).toMatchObject({ callId: first.id, worktree: { dir: laid.dir, branch: laid.branch, base: head, outcome: { commits: 1 } } })
      expect(store.call(second.id).state).toBe('running')
      await expect(profiles.resume(parentId, first.id)).rejects.toMatchObject({ reason: 'agent-call-resume-worktree' })
    })

    it('starts while the caller\'s turn goes on, as it edits nothing of the caller\'s', async () => {
      await chats.send(parentId, 'Rename things, and get the other module renamed meanwhile')
      const session = chats.get(parentId).sessionId!
      const call = await profiles.dispatch(parentId, developer.id, 'Rename the other module', 'wt-mid', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      expect(chats.get(parentId)).toMatchObject({ sessionId: session, chat: { turn: 'running' } })
      expect(store.call(call.id).worktree?.stage).toBe('ready')
      complete(chats.get(call.conversationId).sessionId!, 'Renamed')
      await waitFor(() => store.call(call.id).state === 'completed')
      // Its result waits for the caller's turn all the same.
      expect(store.call(call.id).delivered).toBe(false)
      complete(session, 'done for now')
      await waitFor(() => store.call(call.id).delivered)
    })

    it('refuses one the caller cannot carry: a reader, an uncommitted checkout, a plain folder', async () => {
      await expect(profiles.dispatch(parentId, reviewer.id, 'Review', 'r', 'worktree')).rejects.toMatchObject({ reason: 'invalid-params' })
      writeFileSync(path.join(repo, 'draft.txt'), 'draft')
      await expect(profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')).rejects.toMatchObject({ reason: 'delegation-dirty' })
      rmSync(path.join(repo, 'draft.txt'))
      const plain = (await chats.create('claude', [path.join(root, 'project')], false, { permissionMode: 'ask' })).id
      await expect(profiles.dispatch(plain, developer.id, 'Edit', 'e', 'worktree')).rejects.toMatchObject({ reason: 'invalid-params' })
      // The same reference with the other workspace is other work.
      await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await expect(profiles.dispatch(parentId, developer.id, 'Edit', 'e')).rejects.toMatchObject({ reason: 'invalid-params' })
    })

    it('runs the project\'s setup in the worktree before the member starts, and tells it what failed', async () => {
      const ran: string[] = []
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup: {
        requireTrusted: async (paths) => paths.map((repoPath) => ({ repoPath, topLevel: repoPath, config: { setup: 'pnpm install' }, hash: 'h' })),
        setUp: async (conversationId, worktrees) => { ran.push(...worktrees.map((each) => each.dir)); expect(chats.get(conversationId).projectPaths).toEqual([worktrees[0]!.dir]); return ['在 worktree 运行 `pnpm install` 失败'] }
      } })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      expect(ran).toEqual([store.call(call.id).worktree!.dir])
      expect(store.call(call.id).worktree).toMatchObject({ stage: 'ready', setupFailures: ['在 worktree 运行 `pnpm install` 失败'] })
      expect(firstMessage(call.conversationId)).toContain('项目的 setup 没有全部成功')
    })

    it('reads the worktree when a call is cancelled, and lets the folder go only afterwards', async () => {
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      expect(profiles.callOpen(call.id)).toBe(true)
      expect(profiles.worktreeCalls()).toEqual([{ dir: store.call(call.id).worktree!.dir, id: call.id, parentId, conversationId: call.conversationId, open: true }])
      await expect(profiles.confirmCallClosed(call.id)).rejects.toMatchObject({ reason: 'delegation-open' })
      await profiles.cancel(parentId, call.id)
      expect(store.call(call.id)).toMatchObject({ state: 'cancelled', worktree: { outcome: { commits: 0, changes: 0 } } })
      await profiles.confirmCallClosed(call.id)
      expect(store.call(call.id).worktree!.removed).toBe(false)
      await profiles.worktreeRemoved(call.id)
      expect(store.call(call.id).worktree!.removed).toBe(true)
      expect(profiles.worktreeCalls()).toEqual([])
    })

    it('forgets a deleted caller\'s calls, but one whose worktree is still there only once it goes', async () => {
      const plain = await profiles.dispatch(parentId, reviewer.id, 'Review', 'r')
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      await chats.delete(parentId)
      expect(conversations.get(call.conversationId)).toBeNull()
      await profiles.forgetCalls(parentId)
      expect(store.calls(parentId).map((each) => each.id)).toEqual([call.id])
      expect(profiles.worktreeCalls()).toMatchObject([{ id: call.id, open: false }])
      await profiles.worktreeRemoved(call.id)
      expect(store.calls(parentId)).toEqual([])
      expect(() => store.call(plain.id)).toThrow()
    })

    // A setup that waits to be let go, telling whether it was called off meanwhile.
    const heldSetup = () => {
      let release = () => {}
      const held = new Promise<void>((resolve) => { release = resolve })
      const seen: { aborted: boolean }[] = []
      const setup = {
        requireTrusted: async (paths: readonly string[]) => paths.map((repoPath) => ({ repoPath, topLevel: repoPath, config: { setup: 'pnpm install' }, hash: 'h' })),
        setUp: async (_id: string, _worktrees: readonly { dir: string }[], _setups: readonly unknown[], signal?: AbortSignal) => {
          await held
          seen.push({ aborted: signal?.aborted ?? false })
          return signal?.aborted ? [] : ['setup failed']
        }
      }
      return { setup, release: () => release(), seen }
    }

    it('calls a setup off when the call is cancelled while it runs, and settles the stage so nothing shows it setting up', async () => {
      const { setup, release, seen } = heldSetup()
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).worktree?.stage === 'setup')
      await profiles.cancel(parentId, call.id)
      expect(store.call(call.id)).toMatchObject({ state: 'cancelled', worktree: { stage: 'setup' } })
      release()
      await waitFor(() => store.call(call.id).worktree?.stage === 'ready')
      expect(seen).toEqual([{ aborted: true }])
      expect(store.call(call.id)).toMatchObject({ state: 'cancelled', worktree: { setupFailures: [] } })
    })

    it('runs a setup cut short by a restart again before the member starts', async () => {
      const { setup } = heldSetup()
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).worktree?.stage === 'setup')
      // A new process finds the record mid-setup, with no setup of its own running. The one that
      // started it goes first: two services over one record would race to start the member.
      const ran: string[] = []
      await delivery.close(); await profiles.close()
      store = new AgentProfileStore(path.join(root, 'antumi.db'))
      profiles = new AgentProfileService(store, chats, { profile: () => {}, call: () => delivery?.tick() }, undefined, undefined, { ready: () => ready, disabled: () => disabled, usage: () => usage })
      bindDelivery()
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup: { ...setup, setUp: async (_id: string, worktrees: readonly { dir: string }[]) => { ran.push(...worktrees.map((each) => each.dir)); return ['second run failed'] } } })
      await profiles.reconcile()
      await waitFor(() => store.call(call.id).worktree?.stage === 'ready')
      expect(ran).toEqual([store.call(call.id).worktree!.dir])
      await waitFor(() => store.call(call.id).state === 'running')
      expect(firstMessage(call.conversationId)).toContain('second run failed')
    })

    it('goes on in the same worktree when the user interrupts it to set it right', async () => {
      const call = await profiles.dispatch(parentId, developer.id, 'Rename the module', 'wt-redirect', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      const laid = store.call(call.id).worktree!
      const before = chats.get(call.conversationId).sessionId!
      writeFileSync(path.join(laid.dir, 'half.txt'), 'half done')
      await profiles.redirect(parentId, call.id, 'Keep the old name exported as an alias')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      expect(child.sessionId).not.toBe(before)
      expect(child.projectPaths).toEqual([laid.dir])
      // Nothing was laid out again, and nothing read as an end.
      expect(store.call(call.id).worktree).toEqual(laid)
      expect(readFileSync(path.join(laid.dir, 'half.txt'), 'utf8')).toBe('half done')
      const told = sent(child.sessionId!).at(-1) ?? ''
      expect(told).toContain('用户补充：Keep the old name exported as an alias')
      expect(told).toContain(`分支 \`${laid.branch}\``)
      git(laid.dir, 'add', 'half.txt'); git(laid.dir, 'commit', '-q', '-m', 'half')
      complete(child.sessionId!, 'Renamed, alias kept')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', attempt: 1, redirects: 1, worktree: { outcome: { branch: laid.branch, commits: 1, changes: 0 } } })
      // Once ended it is as any worktree call: not taken up again.
      await expect(profiles.redirect(parentId, call.id, 'One more')).rejects.toMatchObject({ reason: 'agent-call-redirect-not-running' })
    })

    it('stays queued while the repository is busy, and fails if the caller turned dirty meanwhile', async () => {
      let busy = true
      profiles.setGitLock(async (_dirs, run) => { if (busy) throw new (await import('./rejection')).Rejection('git-busy'); return run() })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).waiting === 'writer')
      expect(store.call(call.id)).toMatchObject({ state: 'queued', worktree: null })
      writeFileSync(path.join(repo, 'draft.txt'), 'draft')
      busy = false
      profiles.tick()
      await waitFor(() => store.call(call.id).state === 'failed')
      expect(store.call(call.id).error).toContain('未提交')
    })
  })
  describe('members on their caller\'s mode', () => {
    const developer = () => profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const caller = async (mode: string) => (await chats.create('claude', chats.get(parentId).projectPaths, true, { permissionMode: mode })).id

    it('follow the caller as the user switches its mode, wider and narrower, at once where the member runs', async () => {
      const id = await caller('ask')
      const call = await profiles.dispatch(id, developer().id, 'Implement it')
      expect(call).toMatchObject({ permissionMode: 'ask', modeSource: 'caller' })
      await waitFor(() => store.call(call.id).state === 'running')
      await chats.setOption(id, 'permissionMode', 'acceptEdits')
      await waitFor(() => store.call(call.id).permissionMode === 'acceptEdits')
      await waitFor(() => chats.get(call.conversationId).chatOptions?.permissionMode === 'acceptEdits')
      expect(daemon.written(chats.get(call.conversationId).sessionId!).some((frame) => JSON.stringify(frame).includes('"mode":"acceptEdits"'))).toBe(true)
      // A caller that goes to plan for a while leaves its members as they work.
      conversations.setChatOptions(id, { permissionMode: 'plan' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(store.call(call.id).permissionMode).toBe('acceptEdits')
      conversations.setChatOptions(id, { permissionMode: 'bypass' })
      await waitFor(() => store.call(call.id).permissionMode === 'bypass')
      expect(chats.allowsBypass(call.conversationId)).toBe(true)
      conversations.setChatOptions(id, { permissionMode: 'ask' })
      await waitFor(() => store.call(call.id).permissionMode === 'ask')
      await waitFor(() => chats.get(call.conversationId).chatOptions?.permissionMode === 'ask')
      // Taking back leave to bypass narrows what bypass gives.
      conversations.setChatOptions(id, { permissionMode: 'bypass' })
      await waitFor(() => store.call(call.id).permissionMode === 'bypass')
      conversations.setChatOptions(id, { allowBypass: false })
      await waitFor(() => store.call(call.id).permissionMode === 'acceptEdits')
    })

    it('leave a member on its agent\'s mode, the one its caller named, or a fence where they are', async () => {
      const id = await caller('acceptEdits')
      const held = profiles.save({ name: 'Held', agent: 'claude', capability: 'develop', permissions: { mode: 'ask' } })
      const agent = await profiles.dispatch(id, held.id, 'Held', 'held')
      const picked = await profiles.dispatch(id, developer().id, 'Picked', 'picked', 'shared', undefined, 'ask')
      const reader = await profiles.dispatch(id, reviewer.id, 'Read', 'read')
      expect(agent.modeSource).toBe('agent')
      expect(picked.modeSource).toBe('picked')
      expect(reader).toMatchObject({ modeSource: 'caller', readOnlyByInstruction: true, permissionMode: 'acceptEdits' })
      const planning = await caller('plan')
      const fenced = await profiles.dispatch(planning, reviewer.id, 'Fenced')
      expect(fenced.modeSource).toBe('fenced')
      conversations.setChatOptions(id, { permissionMode: 'bypass' })
      conversations.setChatOptions(planning, { permissionMode: 'bypass', allowBypass: true })
      // One that reads by its instructions runs in its caller's mode, so follows it.
      await waitFor(() => store.call(reader.id).permissionMode === 'bypass')
      await profiles.followCallers()
      expect(store.call(agent.id).permissionMode).toBe('ask')
      expect(store.call(picked.id).permissionMode).toBe('ask')
      expect(store.call(fenced.id).permissionMode).toBe('ask')
    })

    it('takes the caller\'s mode as it is now when a call goes on', async () => {
      const id = await caller('ask')
      const call = await profiles.dispatch(id, reviewer.id, 'Review it')
      await waitFor(() => store.call(call.id).state === 'running')
      complete(chats.get(call.conversationId).sessionId!, 'broke', true)
      await waitFor(() => store.call(call.id).delivered)
      // Ended, it follows nothing until it goes on; its agent is stopped.
      conversations.setChatOptions(id, { permissionMode: 'acceptEdits' })
      await waitFor(() => chats.get(call.conversationId).sessionId === null)
      expect(store.call(call.id).permissionMode).toBe('ask')
      await profiles.resume(id, call.id)
      await waitFor(() => store.call(call.id).state === 'running')
      expect(store.call(call.id).permissionMode).toBe('acceptEdits')
      expect(chats.get(call.conversationId).chatOptions?.permissionMode).toBe('acceptEdits')
    })

    it('brings open members of a core that did not follow in line once it starts', async () => {
      const id = await caller('ask')
      const legacy = await profiles.dispatch(id, developer().id, 'Implement it')
      await waitFor(() => store.call(legacy.id).state === 'running')
      // As a core before modeSource left it, its caller switched since.
      const { modeSource: _source, ...older } = store.call(legacy.id)
      store.saveCall({ ...older })
      conversations.onModeChange(() => {})
      conversations.setChatOptions(id, { permissionMode: 'acceptEdits' })
      conversations.onModeChange((changed) => profiles.callerModeChanged(changed))
      expect(store.call(legacy.id)).toMatchObject({ permissionMode: 'ask' })
      expect(store.call(legacy.id).modeSource).toBeUndefined()
      await profiles.followCallers()
      expect(store.call(legacy.id)).toMatchObject({ permissionMode: 'acceptEdits', modeSource: 'caller' })
      await waitFor(() => chats.get(legacy.conversationId).chatOptions?.permissionMode === 'acceptEdits')
    })
  })
  describe('going on with a call that stopped short', () => {
    const later = () => new Promise((resolve) => setTimeout(resolve, 5))

    it('goes on in its own conversation, telling it what changed since and the caller what came back', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the reminder change')
      await waitFor(() => store.call(call.id).state === 'running')
      complete(chats.get(call.conversationId).sessionId!, 'the run broke', true)
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'failed', attempt: 0 })
      expect(store.call(call.id).endedAt).not.toBeNull()
      // The caller goes on with the user for a turn before anyone comes back to the call.
      complete(chats.get(parentId).sessionId!, 'noted the failure')
      await later()
      await chats.send(parentId, 'rename the setting to reminderLead')
      complete(chats.get(parentId).sessionId!, 'renamed')
      expect(profiles.resumeCheck(parentId, call.id)).toEqual({ blocker: null, turnsSince: 1, redoneBy: null })

      const resumed = await profiles.resume(parentId, call.id, '接口改名了，按新名字看')
      expect(resumed).toMatchObject({ state: 'queued', attempt: 1, delivered: false, resumedFrom: { state: 'failed', error: 'the run broke', turnsSince: 1, note: '接口改名了，按新名字看' } })
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      expect(child.id).toBe(call.conversationId)
      const told = sent(child.sessionId!).at(-1) ?? ''
      expect(told).toContain('中断后主会话又进行了 1 轮')
      expect(told).toContain('用户补充：接口改名了，按新名字看')
      expect(told).toContain('Review the reminder change')

      complete(child.sessionId!, 'Found the overlap at midnight')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Found the overlap at midnight' })
      await waitFor(() => chats.messages(parentId).some((message) => message.text.includes('Found the overlap at midnight')))
      const back = chats.messages(parentId).findLast((message) => message.text.includes('Found the overlap at midnight'))?.text ?? ''
      expect(back).toContain('"resumed"')
      expect(back).toContain('"turnsSince":1')
      expect(back).toContain('Review the reminder change')
    })

    it('goes on after a cancel, and not with one done, never started, taken up too often, or editing past a read-only caller', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
      await waitFor(() => store.call(call.id).state === 'running')
      await profiles.cancel(parentId, call.id)
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBeNull()
      await profiles.resume(parentId, call.id)
      await waitFor(() => store.call(call.id).state === 'running')
      expect(sent(chats.get(call.conversationId).sessionId!).at(-1)).toContain('你之前的工作被取消了')
      complete(chats.get(call.conversationId).sessionId!, 'inspected')
      await waitFor(() => store.call(call.id).state === 'completed')
      await expect(profiles.resume(parentId, call.id)).rejects.toMatchObject({ reason: 'agent-call-resume-completed' })

      store.patchCall(call.id, { state: 'failed', attempt: 3 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('limit')
      store.patchCall(call.id, { attempt: 0, error: '成员启动中断，请重新委派' })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('not-started')
      store.patchCall(call.id, { error: 'error', readOnly: false })
      conversations.setWorkspaceReadOnly(parentId, true)
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('read-only')
    })

    it('says when a later call already did the same work', async () => {
      const first = await profiles.dispatch(parentId, reviewer.id, 'Review it', 'first')
      await waitFor(() => store.call(first.id).state === 'running')
      complete(chats.get(first.conversationId).sessionId!, 'broke', true)
      await waitFor(() => store.call(first.id).delivered)
      complete(chats.get(parentId).sessionId!, 'will retry')
      await later()
      const again = await profiles.dispatch(parentId, reviewer.id, 'Review it', 'again')
      await waitFor(() => store.call(again.id).state === 'running')
      complete(chats.get(again.conversationId).sessionId!, 'reviewed')
      await waitFor(() => store.call(again.id).state === 'completed')
      expect(profiles.resumeCheck(parentId, first.id).redoneBy).toBe(again.id)
    })
  })
  describe('the user interrupting a member to set it right', () => {
    it('stops it and has it go on in its own conversation with what they said, handing nothing back in between', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const before = chats.get(call.conversationId).sessionId!
      const redirected = await profiles.redirect(parentId, call.id, '  别看 generated 目录  ')
      expect(redirected).toMatchObject({ state: 'queued', attempt: 1, redirects: 1, delivered: false, result: null, error: null, endedAt: null,
        resumedFrom: { state: 'cancelled', redirected: true, note: '别看 generated 目录', turnsSince: 0 } })
      expect(chats.get(call.conversationId).sessionId).toBeNull()
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      expect(child.sessionId).not.toBe(before)
      const told = sent(child.sessionId!).at(-1) ?? ''
      expect(told).toContain('用户打断了你正在做的这一步')
      expect(told).toContain('用户补充：别看 generated 目录')
      expect(told).toContain('Review the module')
      expect(told).not.toContain('被取消')
      // The caller heard nothing of it: no result came back, cancelled or otherwise.
      expect(chats.messages(parentId).filter((message) => message.eventKey.includes('agent-result:'))).toEqual([])
      expect(chats.get(parentId).sessionId).toBeNull()

      complete(child.sessionId!, 'Reviewed, generated left out')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Reviewed, generated left out' })
      await waitFor(() => chats.messages(parentId).some((message) => message.text.includes('Reviewed, generated left out')))
      const back = chats.messages(parentId).filter((message) => message.eventKey.includes('agent-result:'))
      expect(back).toHaveLength(1)
      expect(back[0]?.text).toContain('用户打断并补充了说明')
      expect(back[0]?.text).not.toContain('"state":"cancelled"')
    })

    it('does not count against the times a call may be taken up again', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      await profiles.redirect(parentId, call.id, 'Look at the tests first')
      await waitFor(() => store.call(call.id).state === 'running')
      await profiles.redirect(parentId, call.id, 'And the fixtures')
      await waitFor(() => store.call(call.id).state === 'running')
      complete(chats.get(call.conversationId).sessionId!, 'the run broke', true)
      await waitFor(() => store.call(call.id).state === 'failed')
      expect(store.call(call.id)).toMatchObject({ attempt: 2, redirects: 2 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBeNull()
      // Three goes after a failure are still the limit, however often the user redirected it.
      store.patchCall(call.id, { attempt: 4 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBeNull()
      store.patchCall(call.id, { attempt: 5 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('limit')
    })

    it('refuses one that is not at work, another caller\'s, or one that would edit for a caller that may now only read', async () => {
      const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      await chats.send(parentId, 'Working')
      const queued = await profiles.dispatch(parentId, developer.id, 'Build later')
      await expect(profiles.redirect(parentId, queued.id, 'Start with the tests')).rejects.toMatchObject({ reason: 'agent-call-redirect-not-running' })
      expect(store.call(queued.id)).toMatchObject({ state: 'queued', attempt: 0 })
      complete(chats.get(parentId).sessionId!, 'delegated')
      await waitFor(() => store.call(queued.id).state === 'running')
      const elsewhere = path.join(root, 'elsewhere'); mkdirSync(elsewhere)
      const other = await chats.create('claude', [elsewhere], false, { permissionMode: 'ask' })
      await expect(profiles.redirect(other.id, queued.id, 'Not yours')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
      conversations.setWorkspaceReadOnly(parentId, true)
      await expect(profiles.redirect(parentId, queued.id, 'Start with the tests')).rejects.toMatchObject({ reason: 'agent-call-redirect-read-only' })
      expect(store.call(queued.id)).toMatchObject({ state: 'running', attempt: 0 })
      expect(chats.get(queued.conversationId).sessionId).not.toBeNull()
    })
  })
  describe('the user speaking to a member at work', () => {
    const timing = { ...STEER_TIMING }
    beforeEach(() => { STEER_TIMING.settleMs = 150 })
    afterEach(() => { Object.assign(STEER_TIMING, timing) })
    const turns = (id: string) => chats.chatPage(id).items.filter((item) => item.kind === 'turn')

    it('puts a message into the turn the member runs, and the call ends on that same turn', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      // Anything but a message into the turn is still the caller's to manage.
      expect(() => profiles.guardUser(child.id, true)).toThrow(expect.objectContaining({ reason: 'agent-call-managed' }))
      expect(() => profiles.guardUser(child.id)).not.toThrow()
      await chats.steer(child.id, 'Leave the generated files out of it', [], 'steer-1')
      expect(chats.chatPage(child.id).items.find((item) => item.id === 'u:steer-1')).toMatchObject({ kind: 'user', steer: true })
      expect(store.call(call.id).state).toBe('running')
      complete(child.sessionId!, 'Reviewed, generated files left out')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Reviewed, generated files left out' })
      expect(turns(child.id)).toHaveLength(1)
      // The work is over: nothing more goes in.
      await expect(chats.steer(child.id, 'One more thing')).rejects.toMatchObject({ reason: 'agent-call-managed' })
    })

    it('waits for the turn an agent runs for a message that came too late, and ends the call on that one', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      await chats.steer(child.id, 'Check the migration too')
      complete(child.sessionId!, 'Reviewed the module')
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      // The turn is over, and for a moment nothing says whether another follows.
      await pause(40)
      expect(store.call(call.id).state).toBe('running')
      // Claude read it after its turn ended and starts a turn of its own for it.
      daemon.emit(child.sessionId!, { type: 'system', subtype: 'init', session_id: 'late' })
      await pause(STEER_TIMING.settleMs + 100)
      expect(store.call(call.id).state).toBe('running')
      expect(chats.get(child.id).sessionId).toBe(child.sessionId)
      complete(child.sessionId!, 'Reviewed the module and the migration')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Reviewed the module and the migration' })
    })

    it('takes the caller passing a word on to its own member at work, and to no other', async () => {
      const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      await chats.send(parentId, 'Working')
      const queued = await profiles.dispatch(parentId, developer.id, 'Build later')
      // Not started yet: there is no turn to put it into.
      await expect(profiles.steer(parentId, queued.id, 'Start with the tests')).rejects.toMatchObject({ reason: 'chat-no-steer' })
      complete(chats.get(parentId).sessionId!, 'delegated')
      await waitFor(() => store.call(queued.id).state === 'running')
      const child = chats.get(queued.conversationId)
      const elsewhere = path.join(root, 'elsewhere'); mkdirSync(elsewhere)
      const other = await chats.create('claude', [elsewhere], false, { permissionMode: 'ask' })
      await expect(profiles.steer(other.id, queued.id, 'Not yours')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
      await profiles.steer(parentId, queued.id, 'Leave the generated files alone')
      expect(sent(child.sessionId!).at(-1)).toBe('Leave the generated files alone')
      expect(chats.chatPage(child.id).items.filter((item) => item.kind === 'user').at(-1)).toMatchObject({ text: 'Leave the generated files alone', steer: true })
      complete(child.sessionId!, 'Built, generated files untouched')
      await waitFor(() => store.call(queued.id).delivered)
      expect(store.call(queued.id)).toMatchObject({ state: 'completed', result: 'Built, generated files untouched', attempt: 0 })
      await expect(profiles.steer(parentId, queued.id, 'One more thing')).rejects.toMatchObject({ reason: 'agent-call-managed' })
    })

    it('refuses a message for a call that was cancelled, writing nothing to its agent', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      await profiles.cancel(parentId, call.id)
      await expect(chats.steer(child.id, 'Too late')).rejects.toMatchObject({ reason: 'agent-call-managed' })
      expect(daemon.written(child.sessionId!).filter((frame) => JSON.stringify(frame).includes('Too late'))).toEqual([])
    })
  })
})

