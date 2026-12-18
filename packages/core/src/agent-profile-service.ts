import type { DelegationResultSource } from './delegation-delivery-service'
import { randomUUID } from 'node:crypto'
import { adapterOf } from './agents'
import { savedFallbackProfile } from '@antumi/protocol'
import { detectRefusal, REFUSAL_REROUTE_MARK } from './refusal-detect'
import { AGENT_CALL_NOT_STARTED, MAX_OPEN_HANDED_OUT, CallerQuestion, answerToSend, callerAnswerMessage, checkAnswerQuestion, latestQuestion, checkAskCaller, openQuestion, type AnswerQuestionBlocker, type AskCallerBlocker, type CallerQuestionAnswerer, agentMode, agentCallModeSource, callerFenced, callerMode, checkCallerMode, handedOutMode, handedOutModeSource, type DelegationMode, homeFollows, isHome, savedPermissions, savedCoordinator, takesWork, AGENT_KINDS, ChatPermissionMode, agentCallOpen, agentBypassMode, agentDescriptor, agentSupportsReadOnly, forChannels, allowsChannels, checkChannelConnections, canDelegate, callerReadOnly, checkRedirectAgentCall, checkResumeAgentCall, type AgentCallRedirectBlocker, type AgentCallResumeCheck, agentReadiness, AgentCall, AgentProfile, quotaVerdict, type AgentCallWorkspace, type AgentCallWorktree, type AgentKind, type AgentProfileDeletionBlocker, type AgentProfileFields, type AgentUsage, type ChatItem, type Conversation, type DelegationQuota, type DelegationTarget, type DelegationWriter, type DirectAgentCall, type Environment, type ModelProvider, agentGroupNameTaken, type AgentGroup } from '@antumi/protocol'
import type { ConversationService } from './conversation-service'
import { AgentProfileStore } from './agent-profile-store'
import { backgroundWork } from './background-work'
import { delegationScopeNote, overlapping, resolveDelegationScope, sameScope } from './delegation-scope'
import { committedHead, describeWorktreeOutcome, isGitCheckout, layOutDelegationWorktree, readWorktreeOutcome, worktreeMemberNote } from './delegation-worktree'
import type { TrustedSetup } from './project-config'
import { Rejection } from './rejection'
import { gitTopLevel } from './workspace'
import type { WorktreeSetup } from './worktree-setup'
import { worktreeRoots, type WorktreeRootsInput } from './worktree-roots'

type DeletionDependencies = (conversations: readonly Conversation[]) => AgentProfileDeletionBlocker[]
type Chats = Pick<ConversationService, 'get' | 'listAll' | 'create' | 'setPinned' | 'setArchived' | 'awaitingMessage' | 'continue' | 'resumeDelegation' | 'send' | 'stop' | 'interrupt' | 'chatPage' | 'messages' | 'capacityAvailable' | 'validateStartOptions' | 'turnOver' | 'agentIdle' | 'allowsBypass' | 'steerUnsettled' | 'steer' | 'followCallerMode'>
// What the user set an agent up as, apart from when they last saved it and the face it shows,
// which its agent never sees.
const configured = ({ updatedAt: _at, avatar: _face, ...profile }: AgentProfile) => JSON.stringify(profile)
// The message each go of a call is sent as: a call taken up again is sent anew, and its turn is the
// one after that message, not one of an earlier go.
const refOf = (call: Pick<AgentCall, 'id' | 'attempt'>) => call.attempt > 0 ? `agent-call:${call.id}#${call.attempt}` : `agent-call:${call.id}`
// The message the member's current step went as: the answer to its latest question of this go,
// once given, or else the call's own. The step's turn ending is what ends the call.
const stepRef = (call: AgentCall) => {
  const answered = answerToSend(call)
  return answered ? `agent-reply:${call.id}#${answered.number}` : refOf(call)
}

// An agent ready to be called as it is, and the provider it runs on when not on its own account.
export type ReadyAgent = { agent: AgentKind; modelProvider: string | null }
// Whatever might start and the user has not turned off: signed in, on a provider, or one whose
// sign-in shows only once it runs.
const STARTABLE = new Set(['ready', 'unknown-auth', 'authorize-on-use'])
export function readyAgents(environment: Environment | null, providers: readonly ModelProvider[], disabled: readonly AgentKind[]): ReadyAgent[] {
  return AGENT_KINDS.flatMap((agent) => {
    const readiness = agentReadiness(agent, environment, disabled, providers)
    if (!STARTABLE.has(readiness.state)) return []
    return [{ agent, modelProvider: readiness.state === 'ready' && readiness.via === 'provider' ? readiness.provider.id : null }]
  })
}

// What delegating asks of the machine: the agents ready to be called as they are, those the user
// turned off, and each agent's quota as what runs on it next sees it.
export type DelegationSources = { ready(): readonly ReadyAgent[]; disabled(): readonly AgentKind[]; usage(): readonly AgentUsage[] }
const NO_SOURCES: DelegationSources = { ready: () => [], disabled: () => [], usage: () => [] }
const resetClock = (at: number) => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

// Refuses a mode a caller names for what it hands out that is wider than its own now (checkCallerMode).
export function requirePickedMode(picked: DelegationMode | undefined, caller: Pick<Conversation, 'chatOptions'>, allowsBypass: boolean): void {
  if (!picked || !checkCallerMode(picked, caller.chatOptions?.permissionMode, allowsBypass)) return
  const own = callerMode(caller.chatOptions?.permissionMode, allowsBypass)
  throw new Rejection('mode-wider-than-caller', `permissionMode ${picked} 比当前会话的权限模式 ${own} 宽，不能指定；只能指定不比它宽的模式，不传就跟当前会话的模式`)
}
const busy = (conversation: Conversation) => conversation.starting || conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting'
const failure = (error: unknown) => error instanceof Error ? error.message : String(error)
// A call with a member at work, or about to be.
const underway = (call: Pick<AgentCall, 'state'>) => ['starting', 'running', 'awaiting'].includes(call.state)
const conversationRoots = (conversation: Conversation) => conversation.projectPaths.length ? conversation.projectPaths : [conversation.workspacePath]
// What laying a member's worktree out takes: where Antumi keeps worktrees, and the project's setup.
export type DelegationWorkspaces = { root: WorktreeRootsInput; setup: Pick<WorktreeSetup, 'requireTrusted' | 'setUp'> | null }
// Holds the repository's lock for run, so no git operation of the user's runs in the source
// meanwhile. The lock alone: `worktree add` touches refs and worktree records, not the source's
// checkout, so an agent at work there (a dev server left running, say) is no reason to wait.
export type GitLock = <T>(dirs: readonly string[], run: () => Promise<T>) => Promise<T>
export class AgentProfileService {
  private chain: Promise<unknown> = Promise.resolve()
  private scheduled = false
  private closed = false
  private workspaces: DelegationWorkspaces | null = null
  private gitLock: GitLock = (_dirs, run) => run()
  // Calls whose worktree's setup runs now, outside the chain: a long install must not hold it.
  // Cancelling the call calls the setup off through its controller.
  private readonly settingUp = new Map<string, AbortController>()
  constructor(private readonly store: AgentProfileStore, private readonly chats: Chats,
    private readonly events: { profile: (profile: AgentProfile) => void; deleted?: (id: string) => void; call: (call: AgentCall) => void; groups?: (groups: AgentGroup[]) => void },
    private readonly stopTerminals: (id: string) => Promise<void> = async () => {},
    private readonly scopeAllowed: (conversation: Conversation) => boolean = () => true,
    private readonly sources: DelegationSources = NO_SOURCES) {}

  // Whether an agent is on a chat platform: it then stays one that can answer there, and is not
  // archived until taken off (docs/CHANNELS.md).
  // Each connection's open says what its agent kind must be able to do there (checkChannelConnections).
  private connections: (id: string) => readonly boolean[] = () => []
  private onChannel(id: string): boolean { return this.connections(id).length > 0 }
  setChannelGuard(connections: (id: string) => readonly boolean[]): void { this.connections = connections }
  // What else a conversation has handed out and not ended (its tasks), counted against the same limit.
  private openElsewhere: (id: string) => number = () => 0
  setOpenElsewhere(count: (id: string) => number): void { this.openElsewhere = count }
  setWorkspaces(workspaces: DelegationWorkspaces): void { this.workspaces = workspaces }
  setGitLock(lock: GitLock): void { this.gitLock = lock }
  list(): AgentProfile[] { return this.store.list() }
  // The profile as saved, archived or not; null for an id nothing was saved under: what a direct
  // call runs as has an id too, made up for that call.
  saved(id: string): AgentProfile | null { return this.store.find(id) }
  get(id: string): AgentProfile {
    const profile = this.store.get(id)
    if (profile.archivedAt !== null) throw new Rejection('profile-archived', '智能体已归档')
    // One set to answer from chat platforms is for nothing else: not a conversation, a delegation or a team.
    if (forChannels(profile)) throw new Rejection('profile-for-channels', '这个智能体只在聊天平台上回答，不能用在会话、委派或团队里')
    return profile
  }
  // groupId: the group a new profile goes in; an existing one stays in its own. createWithId: an
  // import keeps the id it came with, so references to it in the same file stay whole.
  save(fields: AgentProfileFields, id?: string, groupId?: string | null, options: { createWithId?: boolean } = {}): AgentProfile {
    if (this.list().some((profile) => profile.id !== id && profile.name.toLocaleLowerCase() === fields.name.trim().toLocaleLowerCase())) throw new Rejection('profile-name-taken', '已有同名智能体')
    for (const target of fields.callableProfiles ?? []) {
      if (target === id) throw new Rejection('profile-self-call', '不能调用自己')
      this.get(target)
    }
    const channels = allowsChannels(fields)
    const existing = id ? this.store.find(id) : null
    const coordinator = savedCoordinator(existing, fields)
    const inheritCodingRules = fields.inheritCodingRules !== undefined ? fields.inheritCodingRules : existing?.inheritCodingRules
    const fallbackProfileId = savedFallbackProfile(existing, fields)
    for (const target of fields.fallbackProfileId ? [fields.fallbackProfileId] : []) {
      if (target === id) throw new Rejection('profile-self-call', '兜底智能体不能是自己')
      this.get(target)
    }
    const permitted = {
      ...fields,
      ...savedPermissions(existing, fields),
      ...(coordinator === undefined ? {} : { coordinator }),
      ...(inheritCodingRules === undefined ? {} : { inheritCodingRules }),
      ...(fallbackProfileId === undefined ? {} : { fallbackProfileId })
    }
    // As it will be saved, on each connection as that is set.
    const unfit = channels ? checkChannelConnections(permitted, id ? this.connections(id) : []) : null
    if (unfit) throw new Rejection(unfit, `${agentDescriptor(fields.agent).label} 不能接入聊天平台`)
    if (id && this.onChannel(id) && !channels) throw new Rejection('profile-has-channels', '先移除这个智能体的聊天平台接入')
    // A profile being created files into its group, including one an import names an id for. An
    // existing one keeps the group it is in.
    if (!existing && groupId) this.store.group(groupId)
    const profile = this.store.save(permitted, id, groupId ?? null, options)
    this.events.profile(profile)
    if (profile.homeConversationId) {
      this.staleHomes.add(profile.homeConversationId)
      this.tick()
    }
    return profile
  }
  // A home conversation takes its agent as saved when its process starts
  // (ConversationService.followingHome). So the agent of one edited since is let go once it has
  // nothing to do, as an idle one is in time, and the next message starts it as the agent is saved
  // now; one at work, or readied for a message on its way, goes on a later pass.
  private readonly staleHomes = new Set<string>()
  private async refreshHomes(): Promise<void> {
    for (const id of this.staleHomes) {
      const home = this.found(id)
      const saved = home?.profile ? this.store.find(home.profile.id) : null
      // Saved again as it was, there is nothing new to start with.
      if (!home?.profile || !home.sessionId || !saved || !isHome(home, saved) || configured(saved) === configured(home.profile)) {
        this.staleHomes.delete(id)
        continue
      }
      if (!this.chats.agentIdle(id) || this.chats.awaitingMessage(id)) continue
      this.staleHomes.delete(id)
      await this.chats.stop(id).catch((error: unknown) => console.error('[antumi-core] restarting an agent\'s home conversation failed', error))
    }
  }
  // The mode the user holds a developing agent to, as its agent has it: the next one down where it
  // lacks that one (handedOutMode). Null where they set none.
  async heldMode(profile: AgentProfile): Promise<ChatPermissionMode | null> {
    const mode = agentMode(profile)
    if (!mode) return null
    const adapter = adapterOf(profile.agent)
    const onProvider = Boolean(profile.modelProvider)
    const backend = adapter.resolveBackend ? await adapter.resolveBackend(onProvider) : undefined
    return ChatPermissionMode.parse(handedOutMode({ user: mode, caller: null, allowsBypass: false, offered: adapter.permissionModesFor?.(backend, onProvider) ?? adapter.permissionModes }))
  }
  // Its home conversation: the one it has, or one opened now. Pinned, under the agent's name, and
  // started only by its first message, so opening it spends nothing. It runs in the agent's
  // projects, or a folder of its own, in the mode the user holds the agent to, and may be allowed
  // everything later, as a conversation the user opens may: a run sent into it with nobody watching
  // goes on without starting it again. One the user archived or deleted, or opened while the agent
  // ran on another agent or could do more or less than it can now (homeFollows), is no longer its
  // home: another is opened.
  openHome(id: string): Promise<Conversation> {
    return this.homes(id, () => this.home(id))
  }
  // Puts its home conversation away, where its history stays to read, and opens another: for a
  // conversation grown too long, or one whose agent keeps instructions it was given long ago.
  resetHome(id: string): Promise<Conversation> {
    return this.homes(id, async () => {
      const profile = this.get(id)
      const current = profile.homeConversationId ? this.found(profile.homeConversationId) : null
      if (current && current.archivedAt == null) {
        this.chats.setPinned(current.id, false)
        await this.chats.setArchived(current.id, true)
      }
      this.events.profile(this.store.setHome(id, null))
      return this.home(id)
    })
  }
  private async home(id: string): Promise<Conversation> {
    const profile = this.get(id)
    const current = profile.homeConversationId ? this.found(profile.homeConversationId) : null
    if (current && homeFollows(current, profile)) return current
    // One that only reads is told so, not fenced: it starts in its agent's read-only mode where it
    // has one, as a conversation the user opens does, and the user may switch it.
    const reading = profile.capability !== 'develop' && agentSupportsReadOnly(profile.agent) ? agentDescriptor(profile.agent).readOnlyMode : undefined
    const held = await this.heldMode(profile)
    const opened = await this.chats.create(profile.agent, profile.projectPaths ?? [], true, {
      permissionMode: held ?? reading,
      model: profile.model ?? undefined, effort: profile.effort ?? undefined, modelProvider: profile.modelProvider ?? undefined, profile, deferStart: true, title: profile.name
    })
    this.events.profile(this.store.setHome(id, opened.id))
    return this.chats.setPinned(opened.id, true)
  }
  // One at a time for an agent: two asked at once would each open one.
  private readonly openingHomes = new Map<string, Promise<unknown>>()
  private homes<T>(id: string, open: () => Promise<T>): Promise<T> {
    const next = (this.openingHomes.get(id) ?? Promise.resolve()).then(open, open)
    const settled = next.catch(() => {})
    this.openingHomes.set(id, settled)
    void settled.then(() => { if (this.openingHomes.get(id) === settled) this.openingHomes.delete(id) })
    return next
  }
  private found(conversationId: string): Conversation | null {
    try { return this.chats.get(conversationId) } catch { return null }
  }
  // Groups are only for the user to find agents by: nothing else reads them.
  groups(): AgentGroup[] { return this.store.groups() }
  saveGroup(name: string, id?: string): AgentGroup {
    if (agentGroupNameTaken(this.store.groups(), name, id)) throw new Rejection('agent-group-name-taken', '已有同名分组')
    const group = this.store.saveGroup(name, id)
    this.events.groups?.(this.store.groups())
    return group
  }
  deleteGroup(id: string): void {
    const ungrouped = this.store.deleteGroup(id)
    this.events.groups?.(this.store.groups())
    ungrouped.forEach((profile) => this.events.profile(profile))
  }
  // Archived profiles move too: archiving keeps an agent's group.
  setGroup(ids: readonly string[], groupId: string | null): AgentProfile[] {
    if (groupId) this.store.group(groupId)
    const moved = this.store.setGroup(ids, groupId)
    moved.forEach((profile) => this.events.profile(profile))
    return ids.map((id) => this.store.get(id))
  }
  archive(id: string, archived: boolean): AgentProfile {
    if (archived && this.onChannel(id)) throw new Rejection('profile-has-channels', '先移除这个智能体的聊天平台接入')
    const profile = this.store.archive(id, archived)
    this.events.profile(profile)
    return profile
  }
  deleteCheck(id: string, dependencies: DeletionDependencies): AgentProfileDeletionBlocker[] {
    const profile = this.store.get(id)
    const related = this.chats.listAll().filter((conversation) => conversation.profile?.id === id)
    const parents = new Set(related.map((conversation) => conversation.id))
    const blockers = dependencies(related)
    if (this.openingHomes.has(id)) blockers.push({ kind: 'conversation', name: profile.name })
    for (const conversation of related) {
      if (busy(conversation) || conversation.preparing || (conversation.sessionId && !conversation.chat)) {
        blockers.push({ kind: 'conversation', name: conversation.title })
      }
    }
    for (const call of this.store.calls()) {
      if (agentCallOpen(call) && (call.profile.id === id || parents.has(call.parentId))) {
        blockers.push({ kind: 'delegation', name: call.instruction.slice(0, 120).replace(/\n[\s\S]*/, '') })
      }
    }
    return blockers
  }
  delete(id: string, dependencies: DeletionDependencies): AgentProfileDeletionBlocker[] {
    if (!this.store.find(id)) return []
    const blockers = this.deleteCheck(id, dependencies)
    if (blockers.length) return blockers
    const changed = this.store.delete(id)
    this.events.deleted?.(id)
    changed.forEach((profile) => this.events.profile(profile))
    return []
  }
  guardUser(id: string, changing = false): void {
    const conversation = this.chats.get(id)
    if (conversation.parentConversationId && changing) throw new Rejection('agent-call-managed', '请在主会话管理委派')
    if (conversation.parentConversationId) this.guard(conversation)
  }
  busy(id: string): boolean { return this.store.calls(id).some(agentCallOpen) }
  summary(id: string): Conversation['delegation'] {
    if (this.closed) return undefined
    const calls = this.store.calls(id).filter(agentCallOpen)
    // A member in a worktree of its own edits nothing of the caller's.
    return calls.length ? { open: calls.length, awaiting: calls.filter((call) => call.state === 'awaiting').length,
      writing: calls.some((call) => !call.readOnly && call.state !== 'queued' && call.workspace !== 'worktree') } : undefined
  }
  // Whether the call is open, for cleaning its worktree: one still at work keeps it.
  callOpen(callId: string): boolean {
    try { return agentCallOpen(this.store.call(callId)) } catch { return false }
  }
  // Every call's worktree still on disk as far as it knows, for the cleanup page to attribute by
  // folder: a member's conversation may not exist yet, or may be gone.
  worktreeCalls(): { dir: string; id: string; parentId: string; conversationId: string; open: boolean }[] {
    return this.store.calls().flatMap((call) => call.worktree && !call.worktree.removed
      ? [{ dir: call.worktree.dir, id: call.id, parentId: call.parentId, conversationId: call.conversationId, open: agentCallOpen(call) }] : [])
  }
  // Asked in the call's own order right before its worktree goes, in case it was taken up since.
  async confirmCallClosed(callId: string): Promise<void> {
    await this.serially(async () => {
      if (agentCallOpen(this.store.call(callId))) throw new Rejection('delegation-open', '委派还在进行')
    })
  }
  // The user cleaned the call's worktree away; noted so nothing goes looking for it.
  async worktreeRemoved(callId: string): Promise<void> {
    await this.serially(async () => {
      const call = this.store.call(callId)
      if (call.worktree) this.patch(call.id, { worktree: { ...call.worktree, removed: true } })
      if (!this.lookup(call.parentId)) this.store.deleteCall(call.id)
    })
  }
  // The calls of a caller that is gone, or of every one gone: each goes once nothing is left on
  // disk of it, as the cleanup page tells a worktree's delegation by its call.
  async forgetCalls(parentId?: string): Promise<void> {
    await this.serially(async () => {
      for (const call of this.store.calls(parentId)) {
        if (call.worktree && !call.worktree.removed) continue
        if (!this.lookup(call.parentId)) this.store.deleteCall(call.id)
      }
    })
  }
  deliverySource(): DelegationResultSource {
    return {
      name: 'agent', parents: () => this.store.pendingParents(),
      pending: (id) => this.store.calls(id).filter((call) => !agentCallOpen(call) && !call.delivered).map((call) => ({
        source: 'agent', key: call.id, version: call.attempt,
        body: { kind: 'agent', callId: call.id, name: call.profile.name, state: call.state, result: call.result?.slice(0, 20000) ?? null, error: call.error, ...resumedNote(call), ...worktreeNote(call) }
      })),
      acknowledge: (entries) => { for (const entry of entries) { const call = this.store.call(entry.key); if (call.attempt === entry.version && !call.delivered) this.patch(call.id, { delivered: true }) } },
      active: (id) => this.store.calls(id).some((call) => ['queued', 'starting', 'running'].includes(call.state)),
      writing: (id) => this.store.calls(id).some((call) =>
        !call.readOnly && underway(call) && call.workspace === 'shared' && !this.allowsCallerTurn(call)),
      writingBlockers: (id) => this.writingBlockers(id)
    }
  }
  // A member's open question, handed to its caller after the caller's turn, as a result is, but in
  // a message of its own (agent-question:<callId>#<n>); once, across restarts too.
  questionSource(): DelegationResultSource {
    const asking = (calls: readonly AgentCall[]) => calls.flatMap((call) => {
      const asked = openQuestion(call)
      return asked && !asked.question.delivered ? [{ call, ...asked }] : []
    })
    return {
      name: 'agent-question', parents: () => [...new Set(asking(this.store.calls()).map(({ call }) => call.parentId))],
      pending: (id) => asking(this.store.calls(id)).map(({ call, question, number }) => ({
        source: 'agent-question', key: call.id, version: number,
        body: { kind: 'agent-question', callId: call.id, name: call.profile.name, questionId: question.id, number, question: question.text, options: question.options }
      })),
      acknowledge: (entries) => {
        for (const entry of entries) {
          const call = this.store.call(entry.key)
          const asked = openQuestion(call)
          if (asked?.number === entry.version && !asked.question.delivered) this.patch(call.id, { questions: delivered(call, asked.question.id) })
        }
      },
      active: () => false,
      writing: () => false
    }
  }
  // By the caller's agent as it is saved now: whether a run of it nobody watches may delegate is the
  // user's to give and to take back, not what the conversation froze when it started.
  private canDelegate(parent: Conversation): boolean {
    return this.scopeAllowed(parent) && canDelegate(parent, false, parent.profile ? this.store.find(parent.profile.id) : null)
  }
  available(id: string): AgentProfile[] {
    if (this.closed) return []
    const parent = this.chats.get(id)
    if (!this.canDelegate(parent)) return []
    return this.availableTo(parent.profile)
  }
  private availableTo(caller: AgentProfile | null | undefined): AgentProfile[] {
    const disabled = this.sources.disabled()
    // One that only coordinates takes no delegation.
    return this.list().filter((profile) => profile.archivedAt === null && !forChannels(profile) && takesWork(profile) && profile.id !== caller?.id && !disabled.includes(profile.agent)
      && (!caller || caller.callableProfiles.includes(profile.id)))
  }
  // Whether the conversation may hand work out now, whoever to.
  mayDelegate(id: string): boolean { return !this.closed && this.canDelegate(this.chats.get(id)) }
  // The agents it may call as they are: none for one running as a saved agent.
  directAgents(id: string): ReadyAgent[] { return this.agents(id) }

  // Who this conversation may delegate to, and how to name each: said after a refusal, as an agent
  // that named one wrongly (a saved agent by its agent kind) otherwise takes it as unreachable.
  private callable(id: string): string {
    const saved = this.available(id).map((each) => `「${each.name}」（只传 profileId ${each.id}）`)
    const direct = this.agents(id).map((each) => `外部智能体 ${each.agent}（传 agent）`)
    const all = [...saved, ...direct]
    return all.length ? `能委派的：${all.join('、')}。` : '这个会话没有能委派的智能体。'
  }
  // A conversation running as a profile calls only the profiles it lists.
  private agents(id: string): ReadyAgent[] {
    if (this.closed) return []
    const parent = this.chats.get(id)
    return this.canDelegate(parent) && !parent.profile ? [...this.sources.ready()] : []
  }
  delegates(id: string): boolean { return this.available(id).length > 0 || this.agents(id).length > 0 }
  // Everyone it can delegate to, profiles first, each with what it has left.
  targets(id: string): DelegationTarget[] {
    return this.describeTargets(this.available(id), this.agents(id), this.closed ? false : callerFenced(this.chats.get(id)))
  }
  draftTargets(profileId?: string): DelegationTarget[] {
    if (this.closed) return []
    const profile = profileId ? this.get(profileId) : null
    return this.describeTargets(this.availableTo(profile), profile ? [] : this.sources.ready(), false)
  }
  // readOnly on each: whether it can work read-only for this caller. Any can, told to; under a
  // caller fenced in a read-only mode, only one whose agent has a read-only mode to fence it in.
  private describeTargets(profiles: readonly AgentProfile[], agents: readonly ReadyAgent[], fenced: boolean): DelegationTarget[] {
    const reads = (agent: AgentKind) => !fenced || agentSupportsReadOnly(agent)
    return [
      ...profiles.map((profile) => ({ profileId: profile.id, name: profile.name, description: profile.description, agent: profile.agent,
        capability: profile.capability, readOnly: reads(profile.agent), quota: this.quota(profile.agent, profile.model, profile.modelProvider),
        ...(agentDescriptor(profile.agent).capabilities.serviceTiers ? { model: profile.model, modelProvider: profile.modelProvider } : {}) })),
      ...agents.map(({ agent, modelProvider }) => ({ profileId: null, name: agentDescriptor(agent).label, description: '', agent,
        capability: null, readOnly: reads(agent), quota: this.quota(agent, null, modelProvider), modelProvider }))
    ]
  }
  private quota(agent: AgentKind, model: string | null, modelProvider: string | null): DelegationQuota {
    if (modelProvider) return { state: 'provider', window: null, stale: false }
    return quotaVerdict(this.sources.usage().find((entry) => entry.agent === agent), Date.now(), model)
  }
  calls(id: string): AgentCall[] { this.chats.get(id); return this.store.calls(id) }
  // The delegations to a saved agent that have not ended, whoever called.
  openCallsTo(profileId: string): AgentCall[] { return this.store.calls().filter((call) => call.profile.id === profileId && agentCallOpen(call)) }
  // The calls as the caller's own status tool reads them: a finished result it sees there counts as
  // returned, so it is not sent again, with a turn of the caller's for it.
  read(id: string): Promise<AgentCall[]> {
    return this.serially(async () => {
      for (const call of this.calls(id)) {
        if (!agentCallOpen(call) && !call.delivered) this.patch(call.id, { delivered: true })
        // An open question it sees there is not handed to it again.
        const asked = openQuestion(call)
        if (asked && !asked.question.delivered) this.patch(call.id, { questions: delivered(call, asked.question.id) })
      }
      return this.store.calls(id)
    })
  }
  // target: a saved profile's id, or an agent called as it is. workspace: where a developing
  // member works; a worktree of its own needs the caller's one writable project committed.
  // scope: the directories a shared developing member may edit, see AgentCall.scope.
  // picked: the mode the caller names for the member, never wider than its own (handedOutMode).
  // asked: the capability the caller names for a saved profile; it may only narrow, so a developing
  // profile asked to read does, and a reading one stays reading however it is asked.
  async dispatch(id: string, target: string | DirectAgentCall, instruction: string, ref?: string, workspace: AgentCallWorkspace = 'shared', scope?: readonly string[], picked?: DelegationMode, asked?: 'readOnly' | 'develop', serviceTier?: string): Promise<AgentCall> {
    return this.serially(async () => {
      const parent = this.chats.get(id)
      if (!this.canDelegate(parent)) throw new Rejection('agent-call-unavailable', '当前会话不能委派子任务')
      if (scope && workspace === 'worktree') throw new Rejection('invalid-params', 'worktree 委派在自己的目录里工作，不需要 scope')
      const scoped = scope ? await resolveDelegationScope(scope, this.callerWritable(parent), parent.referencePaths ?? []) : null
      const existing = ref ? this.store.calls(id).find((call) => call.ref === ref) : null
      if (existing) {
        const same = typeof target === 'string' ? existing.profile.id === target
          : existing.profile.agent === target.agent && !this.list().some((profile) => profile.id === existing.profile.id)
        if (!same || existing.instruction !== instruction.trim() || existing.workspace !== workspace || !sameScope(existing.scope, scoped) || existing.serviceTier !== serviceTier) throw new Rejection('invalid-params', '委派引用已经用于其他工作')
        return existing
      }
      const profile = typeof target === 'string' ? this.available(id).find((each) => each.id === target) : this.direct(id, target)
      const named = typeof target === 'string' ? this.store.find(target) : null
      if (!profile && named && !takesWork(named)) throw new Rejection('profile-coordinator', `「${named.name}」只协调，不接委派；代码活用 antumi_task_dispatch 派给别的智能体`)
      if (!profile) throw new Rejection('agent-call-forbidden', `此会话不能调用这个智能体。${this.callable(id)}`)
      if (serviceTier && !agentDescriptor(profile.agent).capabilities.serviceTiers) {
        throw new Rejection('invalid-params', '该智能体不支持指定速度档')
      }
      const quota = this.quota(profile.agent, profile.model, profile.modelProvider)
      if (quota.state === 'exhausted') {
        const reset = quota.window?.resetsAt ? `，${resetClock(quota.window.resetsAt)} 重置` : ''
        throw new Rejection('agent-quota-exhausted', `${profile.name} 的额度已用完${reset}。请换一个智能体，或等额度恢复后再委派`)
      }
      if (this.store.calls(id).filter(agentCallOpen).length + this.openElsewhere(id) >= MAX_OPEN_HANDED_OUT) throw new Rejection('agent-call-limit', '请先等待已有委派完成')
      requirePickedMode(picked, parent, this.chats.allowsBypass(id))
      const readOnlyCaller = callerReadOnly(parent)
      // Fenced in its agent's read-only mode only under a caller that itself reads in one, plans or
      // is fenced; any other read-only member is told to read, in the mode the order gives it.
      const fencedCaller = callerFenced(parent)
      const readOnly = profile.capability === 'readOnly' || asked === 'readOnly' || readOnlyCaller
      if (scope && readOnly) throw new Rejection('invalid-params', '只读委派不修改文件，不需要 scope')
      if (fencedCaller && !agentSupportsReadOnly(profile.agent)) {
        throw new Rejection('agent-read-only-unsupported', `${agentDescriptor(profile.agent).label} 不支持只读模式，当前会话只能委派支持只读的智能体`)
      }
      // Read-only is a role, held by the member's instructions: it works in the mode the caller
      // named, or else the caller's, so it asks no more than the caller would. Under a caller fenced
      // in a read-only mode, its agent's read-only mode fences it.
      const permissionMode = fencedCaller ? agentDescriptor(profile.agent).readOnlyMode
        : handedOutMode({ user: agentMode(profile), picked, caller: parent.chatOptions?.permissionMode, allowsBypass: this.chats.allowsBypass(id), offered: await this.offeredModes(profile) })
      const modeSource = handedOutModeSource({ user: agentMode(profile), picked, fenced: fencedCaller })
      await this.chats.validateStartOptions(profile.agent, { permissionMode, model: profile.model, effort: profile.effort, serviceTier }, profile.modelProvider ?? undefined)
      if (workspace === 'worktree') await this.checkWorktreeSource(parent, readOnly)
      const at = Date.now()
      const call = AgentCall.parse({ id: randomUUID(), parentId: id, conversationId: randomUUID(), profile, instruction, workspace, worktree: null,
        permissionMode, modeSource, readOnly, serviceTier, ...(readOnly && !fencedCaller ? { readOnlyByInstruction: true } : {}), ref: ref ?? null, scope: scoped, state: 'queued', result: null, error: null, delivered: false, createdAt: at, updatedAt: at })
      this.announce(this.store.saveCall(call))
      this.tick()
      return call
    })
  }
  // The modes its agent can start in, where it runs as the profile has it.
  private async offeredModes(profile: AgentProfile): Promise<readonly string[]> {
    const adapter = adapterOf(profile.agent)
    const onProvider = Boolean(profile.modelProvider)
    const backend = adapter.resolveBackend ? await adapter.resolveBackend(onProvider) : undefined
    return adapter.permissionModesFor?.(backend, onProvider) ?? adapter.permissionModes
  }
  // A caller's mode or leave to bypass changed (ConversationStore.onModeChange): its open members on
  // its mode follow it. Cards already waiting stay the user's; each agent takes the mode when it
  // applies one, which for some (Codex) is its next turn.
  callerModeChanged(id: string): void {
    if (this.closed) return
    void this.serially(async () => {
      for (const call of this.store.calls(id).filter(agentCallOpen)) await this.followCaller(call)
    }).catch((error: unknown) => console.error('[antumi-core] members following their caller\'s mode failed', error))
  }
  // Once a start: open members that should be on their caller's mode and are not (a caller switched
  // under a core that did not follow) take it, and calls from before modeSource get it written.
  private followedAtStart = false
  async followCallers(): Promise<void> {
    if (this.followedAtStart) return
    this.followedAtStart = true
    await this.serially(async () => {
      if (this.closed) return
      for (const call of this.store.calls().filter(agentCallOpen)) await this.followCaller(call)
    })
  }
  // A member on its caller's mode takes the one the caller's mode gives it now (handedOutMode),
  // on the call and in its own conversation: at once where its agent runs, else at its next start.
  // restarting: its agent is about to start again, which takes the mode its conversation holds, so
  // that is put right even where the call's was (an agent that refused the switch while it ran).
  private async followCaller(call: AgentCall, restarting = false): Promise<void> {
    const source = agentCallModeSource(call)
    if (!call.modeSource) call = this.patch(call.id, { modeSource: source })
    if (source !== 'caller') return
    const parent = this.lookup(call.parentId)
    // A caller that plans or reads for a while has not asked its members to change how they work.
    if (!parent || parent.archivedAt != null || callerReadOnly(parent)) return
    const allowsBypass = this.chats.allowsBypass(parent.id)
    const mode = handedOutMode({ caller: parent.chatOptions?.permissionMode, allowsBypass, offered: await this.offeredModes(call.profile) })
    const changed = mode !== this.store.call(call.id).permissionMode
    if (changed) this.patch(call.id, { permissionMode: mode })
    const member = this.lookup(call.conversationId)
    if (!member || !(changed || (restarting && !member.sessionId && member.chatOptions?.permissionMode !== mode))) return
    // An agent that refuses the mode while it runs (one started without leave to bypass) keeps
    // the one it has until it next starts.
    await this.chats.followCallerMode(member.id, mode, allowsBypass && mode === agentBypassMode(call.profile.agent))
      .catch((error: unknown) => console.error('[antumi-core] switching a member\'s mode failed', error))
  }
  // The caller's one writable project, which a member's worktree would come from.
  private writableProjects(parent: Conversation): string[] {
    return parent.projectPaths.filter((project) => !(parent.referencePaths ?? []).includes(project))
  }
  // Where the caller may edit: its writable projects, or the folder of its own a conversation
  // with none works in.
  private callerWritable(parent: Conversation): string[] {
    return parent.projectPaths.length ? this.writableProjects(parent) : [parent.workspacePath]
  }
  // Refuses a worktree delegation the caller cannot carry: a member that only reads has no use
  // for one; the branch comes from one git project, committed, so it starts from what the caller
  // sees; the project's setup must be trusted before anything is laid out. Checked again when it
  // is laid out: the caller may edit before its turn ends.
  private async checkWorktreeSource(parent: Conversation, readOnly: boolean): Promise<string> {
    if (readOnly) throw new Rejection('invalid-params', '只读委派不需要独立 worktree')
    if (!this.workspaces) throw new Rejection('delegation-worktree-unavailable', '这个 core 不支持 worktree 委派')
    const writable = this.writableProjects(parent)
    const source = writable[0]
    if (writable.length !== 1 || !source || !(await isGitCheckout(source))) throw new Rejection('invalid-params', 'worktree 委派只支持恰好一个可写的 Git 项目；多项目、非 Git 目录或没有项目的会话请用 shared')
    await committedHead(source)
    if (this.workspaces.setup) await this.workspaces.setup.requireTrusted([source])
    return source
  }
  // The profile a direct call runs as: the agent's own settings, no instructions, read-only unless asked.
  private direct(id: string, target: DirectAgentCall): AgentProfile | null {
    const ready = this.agents(id).find((each) => each.agent === target.agent)
    if (!ready) return null
    const { label } = agentDescriptor(target.agent)
    const capability = target.capability ?? 'readOnly'
    const at = Date.now()
    return AgentProfile.parse({ id: randomUUID(), name: label, agent: target.agent, model: target.model ?? null, effort: target.effort ?? null,
      modelProvider: target.modelProvider !== undefined ? target.modelProvider : ready.modelProvider, capability, archivedAt: null, createdAt: at, updatedAt: at })
  }
  // What a conversation must pass to start or take a message. A member takes none once its call is
  // over. Any other is held off while a member edits directories it shares, but only from what
  // happens by itself (a result handed back, a scheduled run, a routine): two agents must not come
  // to edit the same files with nobody deciding it. The user's own message goes, as it would from
  // another conversation in the same project, and what comes back is who edits where, for a note
  // that tells its agent to keep its hands off (delegationWritingMessage); null with no one editing.
  // Its own scoped members or members paused for its answer let it go on with that note. They
  // still hold their directories against another writer.
  guard(conversation: Conversation, byUser = false): string[] | null {
    if (this.closed) throw new Rejection('core-stopping')
    if (conversation.agentCallId) {
      const call = this.store.call(conversation.agentCallId)
      if (this.closed || !agentCallOpen(call)) throw new Rejection('agent-call-managed', '委派已经结束')
      return null
    }
    const writers = this.writersOver(conversation)
    if (!writers.length) return null
    const where = writers.map(({ call, roots }) => `${call.profile.name} 在 ${roots.join('、')}`)
    if (!byUser && this.blockingWriters(conversation, writers).length) {
      throw new Rejection('agent-call-writing', `委派的成员正在修改文件（${where.join('；')}），完成后才能继续当前会话`)
    }
    return where
  }
  private allowsCallerTurn(call: AgentCall): boolean {
    if (call.scope) return true
    if (call.workspace !== 'shared' || !openQuestion(call)) return false
    const child = this.lookup(call.conversationId)
    return child !== null && !child.chat?.request && !this.working(child)
  }
  // Overlapping shared writers that hold off an automatic turn on `conversation`. Shared between
  // `guard` and delivery's `writingBlockers` so automatic checks never drift apart.
  private blockingWriters(conversation: Conversation, writers = this.writersOver(conversation)): { call: AgentCall; roots: string[] }[] {
    if (!writers.length || callerFenced(conversation)) return []
    return writers.filter(({ call }) => !(call.parentId === conversation.id && this.allowsCallerTurn(call)))
  }
  // Shared writers currently holding directories that block automatic delivery to `parentId`.
  private writingBlockers(parentId: string): DelegationWriter[] {
    const parent = this.lookup(parentId)
    if (!parent) return []
    return this.blockingWriters(parent).map(({ call, roots }) => ({
      name: call.profile.name, roots, ...(call.parentId === parent.id ? { own: true } : {})
    }))
  }
  // Filter before looking up parents: each lookup reads that parent's delegation history.
  private activeWriters(): { call: AgentCall; roots: string[] }[] {
    return this.store.underwayCalls().flatMap((call) => {
      const owner = !call.readOnly && underway(call) ? this.lookup(call.parentId) : null
      const roots = owner ? this.writableRoots(call, owner) : []
      return roots.length ? [{ call, roots }] : []
    })
  }
  // The members editing directories that lie in, or hold, one of the conversation's writable ones,
  // keeping only the overlapping roots so unrelated projects are not blamed.
  private writersOver(conversation: Conversation): { call: AgentCall; roots: string[] }[] {
    const targetRoots = this.callerWritable(conversation)
    if (!targetRoots.length) return []
    return this.activeWriters().flatMap(({ call, roots }) => {
      const overlap = roots.filter((root) => overlapping([root], targetRoots))
      return overlap.length ? [{ call, roots: overlap }] : []
    })
  }
  // The directories a developing member edits: its scope, or else the caller's writable ones; or
  // its worktree alone, none until that is laid out.
  private writableRoots(call: AgentCall, owner: Conversation): string[] {
    if (call.readOnly) return []
    if (call.workspace === 'worktree') return call.worktree ? [call.worktree.dir] : []
    return call.scope ?? this.callerWritable(owner)
  }
  async cancel(parentId: string, callId: string): Promise<AgentCall> {
    return this.serially(async () => {
      const call = this.store.call(callId)
      if (call.parentId !== parentId) throw new Rejection('agent-call-forbidden')
      if (!agentCallOpen(call)) return call
      await this.stopChild(call)
      const cancelled = await this.end(call.id, { state: 'cancelled', error: '用户取消了委派' })
      this.tick()
      return cancelled
    })
  }
  // What going on with a call would mean now; blocker says why it cannot.
  resumeCheck(parentId: string, callId: string): AgentCallResumeCheck {
    const call = this.store.call(callId)
    if (call.parentId !== parentId) throw new Rejection('agent-call-forbidden')
    const parent = this.lookup(parentId)
    const since = call.endedAt ?? call.updatedAt
    // The user's own turns since it stopped; a delivery of results is Antumi's, not theirs.
    const turnsSince = parent ? this.chats.messages(parent.id).filter((message) => message.role === 'user' && message.createdAt > since && !message.eventKey.includes('agent-result:') && !message.eventKey.includes('agent-question:')).length : 0
    const redoneBy = this.store.calls(parentId).find((other) => other.id !== call.id && other.createdAt > since && other.state === 'completed'
      && other.profile.agent === call.profile.agent && other.profile.id === call.profile.id && other.instruction === call.instruction)?.id ?? null
    return { blocker: this.resumeBlocker(call, parent), turnsSince, redoneBy }
  }

  private resumeBlocker(call: AgentCall, parent: Conversation | null): AgentCallResumeCheck['blocker'] {
    const blocked = checkResumeAgentCall(call, parent && parent.archivedAt == null ? { readOnly: callerReadOnly(parent) } : null)
    if (blocked) return blocked
    if (!this.lookup(call.conversationId)) return 'gone'
    return this.quota(call.profile.agent, call.profile.model, call.profile.modelProvider).state === 'exhausted' ? 'quota' : null
  }

  // A call that stopped short goes on in its own conversation, where it left off: it queues as a
  // new one would, and its result comes back to the caller marked as this call's, taken up again.
  async resume(parentId: string, callId: string, note?: string): Promise<AgentCall> {
    return this.serially(async () => {
      const call = this.store.call(callId)
      // Going on would need the worktree laid out and set up again, and its branch checked; not yet.
      if (call.workspace === 'worktree') throw new Rejection('agent-call-resume-worktree', 'worktree 委派不支持续跑，请重新委派')
      const check = this.resumeCheck(parentId, callId)
      if (check.blocker) throw new Rejection(`agent-call-resume-${check.blocker}`, RESUME_BLOCKED[check.blocker])
      const state = call.state === 'cancelled' ? 'cancelled' : 'failed'
      const resumed = this.patch(call.id, {
        state: 'queued', attempt: call.attempt + 1, result: null, error: null, delivered: false, waiting: null, endedAt: null,
        resumedFrom: { state, error: call.error, endedAt: call.endedAt, turnsSince: check.turnsSince, note: note?.trim() || null }
      })
      this.tick()
      return resumed
    })
  }

  // A member asks its caller (checkAskCaller): the call waits with the question open until it is
  // answered or the call ends, whatever the member's turn does meanwhile; the question goes to the
  // caller once that one's turn is over. conversationId: the member's own.
  async ask(conversationId: string, text: string, options: readonly string[] = []): Promise<CallerQuestion> {
    return this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const member = this.chats.get(conversationId)
      const call = member.agentCallId ? this.store.call(member.agentCallId) : null
      const blocker = checkAskCaller(call)
      if (blocker || !call) throw new Rejection(`agent-call-ask-${blocker ?? 'not-delegated'}`, ASK_BLOCKED[blocker ?? 'not-delegated'])
      const question = CallerQuestion.parse({ id: randomUUID(), text: text.trim(), options: options.map((option) => option.trim()), askedAt: Date.now(), attempt: call.attempt })
      this.patch(call.id, { state: 'awaiting', questions: [...(call.questions ?? []), question] })
      return question
    })
  }

  // The caller's answer, or the user's from the card, to a member's open question (checkAnswerQuestion).
  // The member goes on in its own conversation with it, queued as a call taken up again is, so it
  // waits its turn for a slot and for the caller's directories as any member does.
  async reply(parentId: string, callId: string, answer: string, by: CallerQuestionAnswerer, questionId?: string): Promise<AgentCall> {
    return this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const call = this.store.call(callId)
      if (call.parentId !== parentId) throw new Rejection('agent-call-forbidden')
      const parent = this.lookup(parentId)
      const blocker = checkAnswerQuestion(call, questionId ?? null, by, parent && parent.archivedAt == null ? { readOnly: callerReadOnly(parent) } : null)
      const question = questionId ? call.questions?.find((each) => each.id === questionId) : latestQuestion(call)?.question
      if (blocker === 'answered' && question) throw new Rejection('agent-call-reply-answered', `这个问题已经由${question.answeredBy === 'user' ? '用户' : '主会话'}回答过：${question.answer ?? ''}`)
      if (blocker || !question) throw new Rejection(`agent-call-reply-${blocker ?? 'not-found'}`, REPLY_BLOCKED[blocker ?? 'not-found'])
      if (!this.lookup(call.conversationId)) throw new Rejection('agent-call-reply-gone', RESUME_BLOCKED.gone)
      const at = Date.now()
      const questions = (call.questions ?? []).map((each) => each.id === question.id ? { ...each, answer: answer.trim(), answeredAt: at, answeredBy: by, delivered: true } : each)
      const answered = this.patch(call.id, { state: 'queued', waiting: null, questions })
      this.tick()
      return answered
    })
  }

  // The caller passes a word on to a member at work, as the user told it to: into the turn the
  // member runs, where the user's own message in its conversation goes, or not at all.
  async steer(parentId: string, callId: string, text: string): Promise<void> {
    await this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const call = this.store.call(callId)
      if (call.parentId !== parentId) throw new Rejection('agent-call-forbidden')
      if (!agentCallOpen(call)) throw new Rejection('agent-call-managed', '委派已经结束')
      if (call.state === 'queued' || call.state === 'starting' || !this.lookup(call.conversationId)) throw new Rejection('chat-no-steer', '成员还在排队或启动，没有正在进行的回合，消息没有发送')
      await this.chats.steer(call.conversationId, text)
    })
  }

  // The user interrupts a member at work to set it right: its agent is stopped and the call goes
  // straight back to the queue, to go on in its own conversation with what they said, as a call
  // taken up again does. One step, never through cancelled, so nothing is handed back to the caller
  // in between. A worktree member goes on too: its worktree is laid out and set up already.
  async redirect(parentId: string, callId: string, note: string): Promise<AgentCall> {
    return this.serially(async () => {
      if (this.closed) throw new Rejection('core-stopping')
      const call = this.store.call(callId)
      if (call.parentId !== parentId) throw new Rejection('agent-call-forbidden')
      const parent = this.lookup(parentId)
      const blocker = checkRedirectAgentCall(call, parent && parent.archivedAt == null ? { readOnly: callerReadOnly(parent) } : null)
        ?? (this.lookup(call.conversationId) ? null : 'not-running')
      if (blocker) throw new Rejection(`agent-call-redirect-${blocker}`, REDIRECT_BLOCKED[blocker])
      await this.stopChild(call)
      const redirected = this.patch(call.id, {
        state: 'queued', attempt: call.attempt + 1, redirects: (call.redirects ?? 0) + 1, result: null, error: null, delivered: false, waiting: null, endedAt: null,
        resumedFrom: { state: 'cancelled', error: null, endedAt: Date.now(), turnsSince: 0, note: note.trim(), redirected: true }
      })
      this.tick()
      return redirected
    })
  }

  async cancelForParent(id: string, stillCurrent?: () => boolean): Promise<void> {
    await this.serially(async () => {
      if (stillCurrent?.() === false) return
      for (const call of this.store.calls(id)) {
        // Stopping an earlier child can outlive the parent turn that requested it.
        if (stillCurrent?.() === false) return
        if (agentCallOpen(call)) await this.stopChild(call)
        if (agentCallOpen(call) || !call.delivered) await this.end(call.id, { state: agentCallOpen(call) ? 'cancelled' : call.state, delivered: true })
      }
    })
  }
  // Ends a call, reading what its worktree holds first, where it has one: its branch is what the
  // caller merges, so the facts come from git, not the member's account. Reading never blocks the end.
  private async end(id: string, patch: Partial<AgentCall>): Promise<AgentCall> {
    const call = this.store.call(id)
    if (call.worktree && !call.worktree.removed && !call.worktree.outcome && agentCallOpen(call)) {
      const outcome = await readWorktreeOutcome(call.worktree.dir, call.worktree.base)
      const now = this.store.call(id)
      if (now.worktree) this.patch(id, { worktree: { ...now.worktree, outcome } })
    }
    return this.patch(id, patch)
  }
  // The refused call fails with the refusal on record; the same instruction continues as its own
  // new call to the fallback, dispatched outside the reconcile chain (dispatch serializes on its
  // own, and awaiting it here would deadlock the chain this advance runs in). One hop: a rerouted
  // instruction carries the marker and is never rerouted again.
  private scheduleRefusalReroute(call: AgentCall, result: string): boolean {
    const refusal = detectRefusal(result)
    if (!refusal) return false
    const fallbackProfileId = call.profile.fallbackProfileId
    if (!fallbackProfileId || fallbackProfileId === call.profile.id) return false
    if (call.instruction.includes(REFUSAL_REROUTE_MARK)) return false
    const fallback = this.store.find(fallbackProfileId)
    if (!fallback || fallback.archivedAt !== null || forChannels(fallback) || !takesWork(fallback)) return false
    void (async () => {
      try {
        await this.end(call.id, {
          state: 'failed', result: null, delivered: true, endedAt: Date.now(),
          error: `成员被内容策略拒绝（${refusal.detail}），已自动改派给「${fallback.name}」`
        })
        await this.dispatch(call.parentId, fallbackProfileId,
          `${REFUSAL_REROUTE_MARK}\n${call.instruction}`, undefined, call.workspace, call.scope ?? undefined)
      } catch (error: unknown) {
        console.error('[antumi-core] refusal reroute failed', error)
        this.patch(call.id, { error: `改派失败：${error instanceof Error ? error.message : String(error)}` })
      }
    })()
    return true
  }
  private async stopChild(call: AgentCall): Promise<void> {
    // A setup still copying or about to run its command runs nothing more.
    this.settingUp.get(call.id)?.abort()
    const conversation = this.lookup(call.conversationId)
    if (!conversation) return
    if (this.working(conversation)) await this.chats.interrupt(conversation.id)
    await this.chats.stop(conversation.id)
    await this.stopTerminals(conversation.id)
  }
  private lookup(id: string): Conversation | null {
    try { return this.chats.get(id) } catch (error) {
      if (error instanceof Rejection && error.reason === 'conversation-not-found') return null
      throw error
    }
  }
  tick(): void {
    if (this.closed || this.scheduled) return
    this.scheduled = true
    setImmediate(() => {
      this.scheduled = false
      void this.reconcile().catch((error: unknown) => console.error('[antumi-core] advancing agent calls failed', error))
    })
  }
  reconcile(): Promise<void> {
    return this.serially(async () => {
      if (this.closed) return
      await this.refreshHomes()
      for (const id of this.store.pendingParents()) await this.advance(id)
    })
  }
  private async advance(id: string): Promise<void> {
    const parent = this.lookup(id)
    if (!parent || parent.archivedAt != null) {
      for (const call of this.store.calls(id).filter((call) => agentCallOpen(call) || !call.delivered)) {
        await this.stopChild(call)
        await this.end(call.id, { state: agentCallOpen(call) ? 'cancelled' : call.state, delivered: true })
      }
      return
    }
    for (const call of this.store.calls(id).filter((each) => agentCallOpen(each) && each.state !== 'queued')) {
      const child = this.lookup(call.conversationId)
      if (!child) { await this.end(call.id, { state: 'failed', error: AGENT_CALL_NOT_STARTED }); continue }
      if (child.chat?.turn === 'awaiting' || child.chat?.request?.async) {
        if (call.state !== 'awaiting') this.patch(call.id, { state: 'awaiting' })
        continue
      }
      // Asked its caller: it waits for the answer, whatever its turn does meanwhile.
      if (openQuestion(call)) {
        if (call.state !== 'awaiting') this.patch(call.id, { state: 'awaiting' })
        continue
      }
      // Answered, it is back at work until its turn ends.
      if (call.state === 'awaiting') this.patch(call.id, { state: 'running' })
      if (this.working(child)) continue
      // The user's message into its turn may yet run on as one more turn: that one's end is the call's.
      if (this.chats.steerUnsettled(child.id)) continue
      const items = this.chats.chatPage(child.id).items
      const at = items.findIndex((item) => item.id === `u:${stepRef(call)}`)
      const sent = at >= 0
      const ended = sent ? items.slice(at + 1).findLast((item) => item.kind === 'turn') : null
      if (ended?.kind === 'turn') {
        const result = this.chats.messages(child.id).findLast((message) => message.role === 'assistant' && message.complete)?.text ?? ''
        // Content-policy refusal reroute (feature agent-refusal-fallback): the same instruction
        // goes to the agent's fallback instead of failing the caller's task outright.
        if (this.scheduleRefusalReroute(call, result)) continue
        // The member's own leftovers go with it; its result may still speak of them as running.
        const left = backgroundWork(items)
        await this.stopChild(call)
        const stopped = left.length ? `\n\n（委派结束时，已停止成员留在后台的命令：${left.join('；')}）` : ''
        const finished = await this.end(call.id, { state: ended.state === 'completed' && result.trim() ? 'completed' : 'failed', result: result.trim() ? `${result.trim()}${stopped}` : null,
          error: ended.state === 'completed' ? (result.trim() ? null : '没有返回结果') : ended.error ?? ended.state })
        const { worktree } = finished
        if (finished.result && worktree?.outcome) this.patch(call.id, { result: `${finished.result}\n\n${describeWorktreeOutcome(worktree.branch, worktree.outcome)}` })
      } else if (!sent && child.sessionId) {
        await this.chats.send(child.id, this.message(call, parent), [], false, false, stepRef(call))
        this.patch(call.id, { state: 'running' })
      } else if (!child.sessionId && !child.starting) {
        await this.stopChild(call)
        await this.end(call.id, { state: 'failed', error: '运行已中断，完成状态无法确认' })
      }
    }
    const current = this.chats.get(id)
    const calls = this.store.calls(id)
    // A member that edits nothing of the caller's (one that only reads, or edits a worktree of its
    // own) starts while the caller's turn goes on; one that edits the caller's directories waits
    // for that turn, and every result does.
    const working = this.working(current)
    // One list, split once: what the turn holds back and what may start now cannot drift apart.
    const waiting = calls.filter((call) => call.state === 'queued')
    const held = working ? waiting.filter((call) => !call.readOnly && call.workspace !== 'worktree') : []
    this.waitOn(held, 'parent')
    const queued = waiting.filter((call) => !held.includes(call))
    for (const call of queued) {
      // Answered while its turn still runs: the answer goes once that turn is over.
      const asker = answerToSend(call) ? this.lookup(call.conversationId) : null
      if (asker && this.working(asker)) continue
      // What it would edit, against every edit under way: another member's, or a conversation's
      // (a member's own conversation stands in the caller's directories; its call says where it edits).
      const roots = this.writableRoots(call, current)
      if (roots.length && (this.activeWriters().some((writer) => writer.call.id !== call.id && overlapping(writer.roots, roots))
        || this.chats.listAll().some((other) => other.id !== id && !other.agentCallId && !other.workspaceReadOnly && this.working(other) && overlapping(conversationRoots(other), roots)))) {
        this.waitOn([call], 'writer')
        continue
      }
      // An answered member whose agent is still up already holds its slot.
      if (!this.chats.capacityAvailable(call.profile.agent, asker ? call.conversationId : null)) {
        // The slot the caller holds frees when its turn ends: then the turn is what it waits for.
        this.waitOn([call], working && this.chats.capacityAvailable(call.profile.agent, current.id) ? 'parent' : 'capacity')
        continue
      }
      if (call.workspace === 'worktree') {
        if (!call.worktree) { await this.layOut(call, current); continue }
        if (call.worktree.stage !== 'ready') {
          // A setup this process is not running was cut short by a restart: it runs again.
          if (!this.settingUp.has(call.id)) await this.resumeSetup(call)
          continue
        }
        this.patch(call.id, { state: 'starting' })
        try {
          await this.followCaller(call, true)
          await this.chats.continue(call.conversationId)
          const now = this.store.call(call.id)
          await this.chats.send(call.conversationId, this.message(now, current), [], false, false, stepRef(now))
          this.patch(call.id, { state: 'running' })
        } catch (error) {
          await this.stopChild(call)
          await this.end(call.id, { state: 'failed', error: failure(error) })
        }
        continue
      }
      this.patch(call.id, { state: 'starting' })
      // Taken up again, or answered: its own conversation goes on, its agent's session with it where it can.
      if ((call.attempt > 0 || answerToSend(call)) && this.lookup(call.conversationId)) {
        try {
          await this.followCaller(call, true)
          await this.chats.continue(call.conversationId)
          await this.chats.send(call.conversationId, this.message(call, current), [], false, false, stepRef(call))
          this.patch(call.id, { state: 'running' })
        } catch (error) {
          await this.stopChild(call)
          this.patch(call.id, { state: 'failed', error: failure(error) })
        }
        continue
      }
      try {
        const profile = call.profile
        await this.chats.create(profile.agent, current.projectPaths.length ? current.projectPaths : [current.workspacePath], call.permissionMode === agentBypassMode(profile.agent),
          { permissionMode: call.permissionMode, model: profile.model ?? undefined, effort: profile.effort ?? undefined, serviceTier: call.serviceTier,
            modelProvider: profile.modelProvider ?? undefined, profile, parentId: id, callId: call.id, readOnly: call.readOnly, readOnlyByInstruction: call.readOnlyByInstruction,
            referencePaths: current.referencePaths, deferStart: true }, null, call.conversationId)
        await this.chats.continue(call.conversationId)
        await this.chats.send(call.conversationId, this.prompt(call, current), [], false, false, refOf(call))
        this.patch(call.id, { state: 'running' })
      } catch (error) {
        await this.stopChild(call)
        this.patch(call.id, { state: 'failed', error: failure(error) })
      }
    }
  }
  // Lays a worktree member's worktree out and opens its conversation there, with the project's
  // setup to follow outside the chain. A repository busy with a git operation of the user's keeps
  // the call queued; anything else that fails ends it, and what was laid out stays.
  private async layOut(call: AgentCall, current: Conversation): Promise<void> {
    const workspaces = this.workspaces
    const source = this.writableProjects(current)[0]
    if (!workspaces || !source) { await this.end(call.id, { state: 'failed', error: '这个 core 不支持 worktree 委派' }); return }
    let layout: Awaited<ReturnType<typeof layOutDelegationWorktree>>
    let setups: TrustedSetup[]
    try {
      setups = workspaces.setup ? await workspaces.setup.requireTrusted([source]) : []
      layout = await this.gitLock([source], async () => layOutDelegationWorktree(call.conversationId, source, await worktreeRoots(workspaces.root).forId(call.conversationId)))
    } catch (error) {
      if (error instanceof Rejection && error.reason === 'git-busy') { this.waitOn([call], 'writer'); return }
      await this.end(call.id, { state: 'failed', error: failure(error) })
      return
    }
    const stage = layout.created && setups.length && workspaces.setup ? 'setup' : 'ready'
    const worktree: AgentCallWorktree = { source, dir: layout.dir, branch: layout.branch, base: layout.base, stage, setupFailures: [], outcome: null, removed: false }
    this.patch(call.id, { worktree })
    try {
      const profile = call.profile
      await this.chats.create(profile.agent, [layout.dir], call.permissionMode === agentBypassMode(profile.agent),
        { permissionMode: call.permissionMode, model: profile.model ?? undefined, effort: profile.effort ?? undefined, serviceTier: call.serviceTier,
          modelProvider: profile.modelProvider ?? undefined, profile, parentId: current.id, callId: call.id, readOnly: call.readOnly, readOnlyByInstruction: call.readOnlyByInstruction,
          referencePaths: current.referencePaths, deferStart: true, unlisted: true }, null, call.conversationId)
    } catch (error) {
      await this.end(call.id, { state: 'failed', error: failure(error) })
      return
    }
    if (stage !== 'setup' || !workspaces.setup) return
    this.runSetup(call.id, call.conversationId, workspaces.setup, { topLevel: layout.topLevel, dir: layout.dir }, setups)
  }
  // Setup runs in the member's name, in a tab of its own, so cancelling the call stops it. Its
  // failures go to the member in its first message, as a task's do; they end nothing. A call that
  // ended meanwhile still has its stage settled, so nothing shows it as setting up for good.
  private runSetup(callId: string, conversationId: string, setup: NonNullable<DelegationWorkspaces['setup']>, worktree: { topLevel: string; dir: string }, setups: readonly TrustedSetup[]): void {
    const controller = new AbortController()
    this.settingUp.set(callId, controller)
    void setup.setUp(conversationId, [worktree], setups, controller.signal)
      .then((failures) => failures, (error: unknown) => [`setup 没有运行：${failure(error)}`])
      .then((failures) => this.serially(async () => {
        this.settingUp.delete(callId)
        const now = this.store.call(callId)
        if (!now.worktree) return
        this.patch(callId, { worktree: { ...now.worktree, stage: 'ready', setupFailures: controller.signal.aborted ? now.worktree.setupFailures : failures } })
        if (agentCallOpen(now)) this.tick()
      }))
  }
  // A setup found under way in the record but not in this process was cut short by a restart.
  // What it left cannot be told, so it runs again from the start, after any tab of its own is
  // stopped; a project that no longer runs setup, or whose config lost its trust, is settled too.
  private async resumeSetup(call: AgentCall): Promise<void> {
    const { worktree } = call
    const setup = this.workspaces?.setup
    if (!worktree) return
    await this.stopTerminals(call.conversationId)
    let setups: TrustedSetup[]
    try {
      setups = setup ? await setup.requireTrusted([worktree.source]) : []
    } catch (error) {
      await this.end(call.id, { state: 'failed', error: failure(error) })
      return
    }
    const topLevel = await gitTopLevel(worktree.source)
    if (!setup || !setups.length || !topLevel) { this.patch(call.id, { worktree: { ...worktree, stage: 'ready' } }); return }
    this.runSetup(call.id, call.conversationId, setup, { topLevel, dir: worktree.dir }, setups)
  }
  // What the member's current step is sent: the answer to its question, or else its task.
  private message(call: AgentCall, parent: Conversation): string {
    const answered = answerToSend(call)
    return answered ? callerAnswerMessage(answered.question) : this.prompt(call, parent)
  }
  // A member that edits is told what other agents left running in the same directories (a dev
  // server, a watcher): its edits may meet them, and they are not its to stop. One in a worktree
  // of its own meets no file of theirs, but shares their ports and services.
  private prompt(call: AgentCall, parent: Conversation): string {
    const isolated = call.workspace === 'worktree' ? call.worktree : null
    const running = call.readOnly ? [] : this.chats.listAll()
      .filter((other) => other.sessionId && other.id !== call.conversationId && overlapping(conversationRoots(other), conversationRoots(parent)))
      .flatMap((other) => backgroundWork(this.chats.chatPage(other.id).items))
    const listed = running.map((each) => `- ${each}`).join('\n')
    const note = !running.length ? '' : isolated
      ? `\n\n其他会话还有这些命令留在后台运行（端口、数据库这类资源是共用的），不要停止或重启：\n${listed}`
      : `\n\n这些目录里还有其他会话留在后台运行的命令，修改文件时留意它们，不要停止或重启：\n${listed}`
    const where = isolated ? `\n\n${worktreeMemberNote(isolated, isolated.setupFailures)}` : call.scope ? `\n\n${delegationScopeNote(call.scope, conversationRoots(parent)[0] ?? parent.workspacePath)}` : ''
    const reads = call.readOnly ? '这次只读：只阅读、分析和审查，可以运行不改动项目的命令（查看、检索、类型检查这类），不要修改、新建或删除文件，也不要提交、切换分支或运行会写入项目的命令。需要改动时在结果里写明，由主会话安排。' : ''
    const task = `这是一个由主会话委派的子任务。仅完成以下工作，返回具体结果、证据和验证情况。${reads}需要用户批准的操作仍通过正常审批处理。不要继续委派，也不要把后续事项记进用户待办；交给主会话汇总。${note}${where}\n\n${call.instruction}`
    return call.attempt > 0 && call.resumedFrom ? resumePrompt(call.resumedFrom, task) : task
  }
  // On a turn, waiting on the user or starting. A command or subagent left running in the background
  // is not: it may run for hours, as a dev server does, and the turn that started it is over.
  private working(conversation: Conversation): boolean {
    return conversation.starting || (busy(conversation) && !this.chats.turnOver(conversation.id))
  }
  private waitOn(calls: readonly AgentCall[], waiting: NonNullable<AgentCall['waiting']>): void {
    for (const call of calls) if (call.waiting !== waiting) this.patch(call.id, { waiting })
  }
  // A call that comes to an end notes when, for going on from it later to tell what happened since.
  private patch(id: string, patch: Partial<AgentCall>): AgentCall {
    const ends = patch.state !== undefined && !agentCallOpen({ state: patch.state }) && agentCallOpen(this.store.call(id))
    return this.announce(this.store.patchCall(id, { ...(patch.state && patch.state !== 'queued' ? { waiting: null } : {}), ...(ends ? { endedAt: Date.now() } : {}), ...patch }))
  }
  private announce(call: AgentCall): AgentCall { this.events.call(call); return call }
  private serially<T>(action: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => {}).then(action)
    this.chain = next
    return next
  }
  async close(): Promise<void> { this.closed = true; await this.chain.catch(() => {}); this.store.close() }
}

const RESUME_BLOCKED: Record<NonNullable<AgentCallResumeCheck['blocker']>, string> = {
  open: '这项委派还在进行，不需要继续',
  completed: '这项委派已经完成；要追问请重新委派',
  'not-started': '这项委派没有启动成功，没有可接着做的进度，请重新委派',
  limit: '这项委派已经续跑多次，请重新委派',
  'read-only': '主会话现在只读，不能继续会修改文件的委派',
  'parent-gone': '主会话已不在或已归档',
  quota: '这个智能体的额度已用完，请等额度恢复后再继续',
  gone: '这项委派的子会话已不在，请重新委派'
}

const ASK_BLOCKED: Record<AskCallerBlocker, string> = {
  'not-delegated': '只有被委派的成员能向主会话提问',
  closed: '这项委派已经结束',
  'not-working': '成员还没开始工作',
  asking: '上一个问题还没有回答，先结束这一轮等回答',
  limit: `这项委派已经问了太多问题，按最合理的假设继续，并在结果里写明`
}

const REPLY_BLOCKED: Record<AnswerQuestionBlocker, string> = {
  'not-found': '这项委派没有在等回答的问题',
  answered: '这个问题已经回答过',
  closed: '这项委派已经结束',
  superseded: '成员已经接着做了，这个问题不用再回答',
  'parent-gone': '主会话已不在或已归档',
  'read-only': '主会话现在只读，不能让会修改文件的委派接着做'
}

// The call's questions with this one marked handed to the caller.
function delivered(call: AgentCall, questionId: string): CallerQuestion[] {
  return (call.questions ?? []).map((each) => each.id === questionId ? { ...each, delivered: true } : each)
}

const REDIRECT_BLOCKED: Record<AgentCallRedirectBlocker, string> = {
  'not-running': '成员现在没有在工作，没有可打断的回合',
  'read-only': '主会话现在只读，不能让会修改文件的委派接着做',
  'parent-gone': '主会话已不在或已归档'
}

// What a call taken up again is told: why it stopped, what may have changed since, what the user
// added, and the task again in case its agent's session could not be kept.
function resumePrompt(from: NonNullable<AgentCall['resumedFrom']>, task: string): string {
  const again = '完成原任务后返回具体结果、证据和验证情况。原任务如下（备查；你还记得之前的进度就接着做，不必从头开始）：'
  // Interrupted by the user to be set right: nothing failed, and their note is the point.
  if (from.redirected) {
    return ['用户打断了你正在做的这一步，要你按下面的补充调整后接着做。之前已经改动的文件都还在：先看清当前状态（比如 git 改动），被打断的那一步可能只做了一半；不要从头重做。',
      '', `用户补充：${from.note ?? ''}`, '', again, '', task].join('\n')
  }
  const why = from.state === 'cancelled' ? '被取消' : `中断（${from.error ?? '原因不明'}）`
  const since = from.turnsSince > 0
    ? `中断后主会话又进行了 ${from.turnsSince} 轮，项目文件可能已被修改。先检查当前状态（比如 git 改动），再从中断处继续，不要覆盖别人的改动。`
    : '请从中断处继续。'
  return [`你之前的工作${why}了。${since}`, ...(from.note ? ['', `用户补充：${from.note}`] : []), '', again, '', task].join('\n')
}

// Where a worktree member worked and what it left, for the caller to merge.
function worktreeNote(call: AgentCall) {
  if (!call.worktree) return {}
  const { dir, branch, base, outcome } = call.worktree
  return { worktree: { dir, branch, base, outcome } }
}

// A result of a call taken up again, as the caller reads it: the task it was, when and why it had
// stopped, and how much the caller did since, so an old task's result is not taken for a new order.
function resumedNote(call: AgentCall) {
  if (call.attempt === 0 || !call.resumedFrom) return {}
  const from = call.resumedFrom
  return { resumed: {
    attempt: call.attempt + 1, instruction: call.instruction.slice(0, 500),
    stoppedAt: from.endedAt ? new Date(from.endedAt).toLocaleString('zh-CN', { hour12: false }) : null,
    stoppedBecause: from.redirected ? '用户打断并补充了说明' : from.state === 'cancelled' ? '已取消' : from.error, turnsSince: from.turnsSince, note: from.note
  } }
}

