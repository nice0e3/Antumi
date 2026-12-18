import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { leadsSquad, workspaceReadOnlyFor,
  AGENT_KINDS,
  agentInstructionDelivery,
  codingRulesBudget,
  evaluateCodingRules,
  isCodingRuleSnapshotStale,
  isHelper,
  isLocked,
  normalizeRuleProjectKey,
  type AgentKind,
  type AgentProfile,
  type CodingRule,
  type CodingRuleFields,
  type CodingRuleSkipReason,
  type CodingRulesPreview,
  type Conversation,
  type ConversationRuleSnapshots,
  type ConversationStage,
  type NativeRuleFile,
  type StageRuleSnapshot
} from '@antumi/protocol'
import { CodingRuleStore } from './coding-rule-store'
import { projectGroupPath } from './git-workspaces'
import { discoverNativeRuleFiles } from './native-rule-discovery'
import { Rejection } from './rejection'

type Eligibility = { ok: true } | { ok: false; reason: CodingRuleSkipReason }

export type CodingRuleServiceDeps = {
  changed: (rules: CodingRule[]) => void
  snapshotsChanged: (conversationId: string) => void
  profileFor?: (id: string) => AgentProfile | null
  resolveProject?: (folder: string) => Promise<string>
  discoverNative?: (projectPaths: readonly string[], agents: readonly AgentKind[]) => Promise<NativeRuleFile[]>
  now?: () => number
}

// Resolves a project directory to its canonical Git main checkout (or realpath for non-Git folders),
// ensuring rules attached to a repository automatically match all task/delegation worktrees on
// Windows, macOS (including /var -> /private/var), and Linux.
async function defaultResolveProject(folder: string): Promise<string> {
  const grouped = await projectGroupPath(folder)
  if (grouped) return grouped
  return realpath(folder).catch(() => path.resolve(folder))
}

const stageKey = (conversationId: string, stageId: string) => `${conversationId}\0${stageId}`

export class CodingRuleService {
  private enabled = false
  // Frozen rendered text per (conversationId, stageId), so launch and reconnect stay identical.
  private readonly started = new Map<string, string | null>()
  private readonly resolveProject: (folder: string) => Promise<string>
  private readonly discoverNative: (projectPaths: readonly string[], agents: readonly AgentKind[]) => Promise<NativeRuleFile[]>
  private readonly now: () => number

  constructor(
    private readonly store: CodingRuleStore,
    private readonly deps: CodingRuleServiceDeps
  ) {
    this.resolveProject = deps.resolveProject ?? defaultResolveProject
    this.discoverNative = deps.discoverNative ?? ((projects, agents) => discoverNativeRuleFiles(projects, agents))
    this.now = deps.now ?? Date.now
  }

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
  }

  list(): CodingRule[] {
    return this.store.list()
  }

  async save(input: CodingRuleFields & { id?: string }): Promise<CodingRule> {
    const projectPath = input.scope === 'project' && input.projectPath
      ? await this.resolveProject(input.projectPath)
      : input.projectPath ?? null
    const saved = this.store.save({ ...input, projectPath })
    this.deps.changed(this.store.list())
    return saved
  }

  delete(id: string): void {
    if (this.store.delete(id)) {
      this.deps.changed(this.store.list())
    }
  }

  reorder(ids: readonly string[]): CodingRule[] {
    const next = this.store.reorder(ids)
    this.deps.changed(next)
    return next
  }

  eligible(conversation: Conversation): Eligibility {
    if (!this.enabled) return { ok: false, reason: 'feature-off' }
    // Locked chat-platform sessions, group chats and lightweight helpers stay isolated from coding rules.
    if (isLocked(conversation) || conversation.discussionId || isHelper(conversation)) {
      return { ok: false, reason: 'unsupported-session' }
    }
    if (conversation.codingRulesDisabled) {
      return { ok: false, reason: 'conversation-opt-out' }
    }
    const profile = conversation.profile
      ? (this.deps.profileFor?.(conversation.profile.id) ?? conversation.profile)
      : null
    if (profile?.inheritCodingRules === false) {
      return { ok: false, reason: 'profile-opt-out' }
    }
    return { ok: true }
  }

  workModeOf(conversation: Conversation, stage?: Pick<ConversationStage, 'planOnly'>): 'develop' | 'readOnly' {
    if (stage?.planOnly || conversation.planOnly || workspaceReadOnlyFor(conversation) || (conversation.profile?.capability === 'readOnly' && !leadsSquad(conversation))) {
      return 'readOnly'
    }
    return 'develop'
  }

  // Prepares and freezes the rules snapshot for a starting stage. Zero overhead when disabled.
  // resumedStageId: set where the stage goes on with a provider session an earlier stage ran (a
  // resume or a native fork), naming that stage, or null where none is known. Such a session keeps
  // the instructions it began with and takes none newer (Claude Code 2.1.310 and codex-cli 0.173,
  // tried), so it goes on with the rules that stage was given, or with none: what the snapshot
  // says is what the session holds. Rules changed since reach it in a new session.
  async prepareForStage(
    conversation: Conversation,
    stage: ConversationStage,
    fixedInstructionChars: number,
    hasMemory: boolean,
    resumedStageId?: string | null
  ): Promise<string | null> {
    const key = stageKey(conversation.id, stage.id)
    if (!this.enabled) {
      this.started.set(key, null)
      return null
    }
    const check = this.eligible(conversation)
    if (!check.ok) {
      this.started.set(key, null)
      return null
    }
    const budgetChars = codingRulesBudget(fixedInstructionChars, hasMemory)
    if (resumedStageId !== undefined) {
      const prior = resumedStageId ? this.store.snapshot(conversation.id, resumedStageId) : null
      if (!prior || prior.snapshot.agent !== stage.agent || prior.renderedNote.length > budgetChars) {
        this.started.set(key, null)
        return null
      }
      this.store.saveSnapshot({ ...prior.snapshot, stageId: stage.id }, prior.renderedNote)
      const note = prior.renderedNote || null
      this.started.set(key, note)
      this.deps.snapshotsChanged(conversation.id)
      return note
    }
    const rules = this.store.list()
    if (rules.length === 0) {
      this.started.set(key, null)
      return null
    }
    const resolvedProjects = await this.canonicalProjects(conversation.projectPaths)
    const workMode = this.workModeOf(conversation, stage)
    const evaluation = evaluateCodingRules(rules, {
      agent: stage.agent,
      projectPaths: resolvedProjects,
      workMode,
      budgetChars,
      selectedRuleIds: conversation.codingRuleIds ?? null
    })
    const snapshot: StageRuleSnapshot = {
      conversationId: conversation.id,
      stageId: stage.id,
      agent: stage.agent,
      delivery: agentInstructionDelivery(stage.agent),
      builtAt: this.now(),
      totalChars: evaluation.totalChars,
      budgetChars: evaluation.budgetChars,
      applied: evaluation.applied,
      skippedByBudget: evaluation.skippedByBudget,
      unmatched: evaluation.unmatched
    }
    const rendered = evaluation.rendered ?? ''
    this.store.saveSnapshot(snapshot, rendered)
    this.started.set(key, evaluation.rendered)
    this.deps.snapshotsChanged(conversation.id)
    if (evaluation.skippedByBudget.length > 0) {
      console.warn('[antumi-core] coding rules skipped by budget', {
        conversationId: conversation.id,
        stageId: stage.id,
        applied: evaluation.applied.length,
        skipped: evaluation.skippedByBudget.length,
        totalChars: evaluation.totalChars,
        budgetChars: evaluation.budgetChars
      })
    }
    return evaluation.rendered
  }

  // Synchronous lookup for roleInstructions() and chatStage() reconnects.
  given(conversationId: string, stageId?: string | null): string | null {
    if (!stageId) return null
    const key = stageKey(conversationId, stageId)
    if (this.started.has(key)) return this.started.get(key) ?? null
    const stored = this.store.snapshot(conversationId, stageId)
    const note = stored?.renderedNote ? stored.renderedNote : null
    this.started.set(key, note)
    return note
  }

  // A fork's copied stage shows, and its session goes on with, what the source's stage was given.
  copySnapshot(from: { conversationId: string; stageId: string }, to: { conversationId: string; stageId: string }): void {
    const source = this.store.snapshot(from.conversationId, from.stageId)
    if (source) this.store.saveSnapshot({ ...source.snapshot, conversationId: to.conversationId, stageId: to.stageId }, source.renderedNote)
  }

  dropConversation(conversationId: string): void {
    const prefix = `${conversationId}\0`
    for (const key of this.started.keys()) {
      if (key.startsWith(prefix)) this.started.delete(key)
    }
    this.store.dropSnapshots(conversationId)
  }

  async preview(params: {
    projectPaths: readonly string[]
    agent: AgentKind
    workMode: 'develop' | 'readOnly'
    profileId?: string | null
    allNativeFiles?: boolean
    selectedRuleIds?: readonly string[] | null
  }): Promise<CodingRulesPreview> {
    const resolvedProjects = await this.canonicalProjects(params.projectPaths)
    const rules = this.store.list()
    const profile = params.profileId ? this.deps.profileFor?.(params.profileId) ?? null : null
    const nativeAgents = params.allNativeFiles ? AGENT_KINDS : [params.agent]
    const nativeFiles = await this.discoverNative(params.projectPaths, nativeAgents).catch(() => [])
    if (profile?.inheritCodingRules === false) {
      return {
        delivery: agentInstructionDelivery(params.agent),
        totalChars: 0,
        budgetChars: codingRulesBudget(0, false),
        applied: [],
        skippedByBudget: [],
        unmatched: rules.map((rule) => ({
          id: rule.id, name: rule.name, scope: rule.scope, projectPath: rule.projectPath, reason: 'profile-opt-out'
        })),
        nativeFiles,
        rendered: null
      }
    }
    const evaluation = evaluateCodingRules(rules, {
      agent: params.agent,
      projectPaths: resolvedProjects,
      workMode: params.workMode,
      selectedRuleIds: params.selectedRuleIds ?? null
    })
    return {
      delivery: agentInstructionDelivery(params.agent),
      totalChars: evaluation.totalChars,
      budgetChars: evaluation.budgetChars,
      applied: evaluation.applied,
      skippedByBudget: evaluation.skippedByBudget,
      unmatched: evaluation.unmatched,
      nativeFiles,
      rendered: evaluation.rendered
    }
  }

  // Fail-closed read for one-click import: only files actually discovered by discoverNativeRuleFiles
  // may be read, verified by canonical realpath and capped at 512 KB.
  async readNativeFile(
    filePath: string,
    projectPaths: readonly string[] = []
  ): Promise<{ path: string; displayPath: string; content: string }> {
    const targetReal = await realpath(filePath).catch(() => null)
    if (!targetReal) throw new Rejection('coding-rule-native-not-found', '找不到该原生规则文件')
    const targetKey = normalizeRuleProjectKey(targetReal)
    const discovered = await this.discoverNative(projectPaths, AGENT_KINDS).catch(() => [])
    let matched: NativeRuleFile | null = null
    for (const candidate of discovered) {
      const candidateReal = await realpath(candidate.path).catch(() => null)
      if (candidateReal && normalizeRuleProjectKey(candidateReal) === targetKey) {
        matched = candidate
        break
      }
    }
    if (!matched) {
      throw new Rejection('coding-rule-native-not-found', '仅允许导入已识别的原生规则文件')
    }
    const info = await stat(targetReal).catch(() => null)
    if (!info?.isFile() || info.size > 512 * 1024) {
      throw new Rejection('coding-rule-native-too-large', '原生规则文件过大或不可读（上限 512 KB）')
    }
    const content = (await readFile(targetReal, 'utf8')).replace(/^\uFEFF/, '')
    return { path: matched.path, displayPath: matched.displayPath, content }
  }

  async conversationSnapshots(conversation: Conversation): Promise<ConversationRuleSnapshots> {
    const stored = this.store.snapshots(conversation.id)
    const rules = this.store.list()
    const resolvedProjects = await this.canonicalProjects(conversation.projectPaths)
    const workMode = this.workModeOf(conversation)
    const stages = stored.map(({ snapshot }) => ({
      ...snapshot,
      stale: this.enabled && !conversation.codingRulesDisabled
        ? isCodingRuleSnapshotStale(snapshot, rules, {
          agent: snapshot.agent,
          projectPaths: resolvedProjects,
          workMode,
          selectedRuleIds: conversation.codingRuleIds ?? null
        })
        : false
    }))
    const agents = [...new Set([conversation.agent, ...stages.map((stage) => stage.agent)])]
    const nativeFiles = await this.discoverNative(conversation.projectPaths, agents).catch(() => [])
    return { stages, nativeFiles }
  }

  private async canonicalProjects(projectPaths: readonly string[]): Promise<string[]> {
    const unique = [...new Set(projectPaths.filter(Boolean))]
    return Promise.all(unique.map((folder) => this.resolveProject(folder)))
  }
}
