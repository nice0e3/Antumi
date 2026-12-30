import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { AgentProxyService } from './agent-proxy'
import { CcSwitchImport } from './cc-switch-import'
import type { SquadCallService } from './squad-call-service'
import type { TaskCallService } from './task-call-service'
import { homedir } from 'node:os'
import type { AgentProfileService } from './agent-profile-service'
import { agentWork } from './agent-work'
import type { AgentMemoryService } from './agent-memory-service'
import { AgentMemoryReviews } from './agent-memory-review'
import type { AgentCliMaintenance } from './agent-cli-maintenance'
import { suggestForProject } from './project-config-suggest'
import { describeProjects } from './project-choices'
import { EMPTY_BASELINE, type SmallModelStore } from './small-model-store'
import { GitService } from './git-service'
import type { GitFavoriteStore } from './git-favorite-store'
import { codexSpritesheetFile, workspaceReadOnlyFor, isCodexPetResource, PET_PNG_READ, SourceDeliveryInfo, channelPlatform, DEFAULT_INSTANCE, taskCallOpen, type ChannelInput, type AgentProfileDeletionBlocker, type Conversation, agentDescriptor, agentSupportsReadOnly, canBindWechatAgent, isHome, checkExecutorProfile, isLocked, CORE_FEATURES, PROTOCOL_VERSION, RPC_MAX_FRAME_BYTES, type ChatPermissionMode, type PullRequestLink, type RpcParsedParams } from '@antumi/protocol'
import packageJson from '../package.json' with { type: 'json' }
import type { AgentRunStore } from './agent-run-store'
import type { ChatTurnStore } from './chat-turn-store'
import type { AttachmentStore } from './attachment-store'
import type { AttachmentUploads } from './attachment-uploads'
import type { BrowserService } from './browser-service'
import type { SessionHost } from './daemon-client'
import { findFiles, searchFiles } from './file-search'
import { projectIcon } from './project-icon'
import { ConversationFiles, fileScope } from './conversation-files'
import { codexPreviewRoot, readCodexVisualization } from './agents/codex/codex-visualizations'
import { ConversationPreviews } from './conversation-previews'
import type { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import { sendSourceRunMessage } from './source-run-reconcile'
import { localSkillFolders } from './local-skills'
import type { PluginService } from './plugin-service'
import type { PetLibrary } from './pet-library'
import type { SourceWriteback } from './source-writeback'
import { condensedReport, condensePrompt } from './source-report-prompt'
import type { SourceUpdates } from './source-updates'
import type { SourceService } from './source-service'
import type { Connection, RpcHandlers } from './rpc-server'
import { holdToChannelTools, ownsChannelTools, readsAgent, readsTask } from './rpc-server'
import { fitMobileChatPage } from './mobile-chat-page'
import { conversationOwnsProcess } from './agent-process-check'
import type { TaskService } from './task-service'
import type { UsageLimitResumes } from './usage-limit-resume'
import { readableUsage, type UsageService } from './usage-service'
import type { ConversationService } from './conversation-service'
import type { TerminalCommandStore } from './terminal-commands'
import type { BookmarkStore } from './bookmarks'
import type { BrowserHistoryStore } from './browser-history'
import type { BrowserSiteStore } from './browser-sites'
import type { ChatAnswer } from './chat-driver'
import type { WechatRemoteService } from './wechat-remote'
import type { MobileService } from './mobile-service'
import type { ChannelService } from './channel-service'
import type { ChatCommandStore } from './chat-commands'
import type { CodingRuleService } from './coding-rule-service'
import type { ConfigTransferService } from './config-transfer'
import type { TerminalService } from './terminal-service'
import type { ProjectConfigStore } from './project-config'
import type { WorktreeService } from './worktree-service'
import type { ComputerAwakeService } from './computer-awake-service'
import type { ChatSettingsStore } from './chat-settings'
import type { EnvironmentService } from './environment-check'
import type { ScheduleService } from './schedule-service'
import { routineSummary, type RoutineService } from './routine-service'
import type { SquadService } from './squad-service'
import { taskUserActs } from './task-user-acts'
import type { TodoStore } from './todo-store'
import type { DiscussionService } from './discussion-service'
import type { DiscussionPresetService } from './discussion-preset-service'
import { AgentTerminals } from './agent-terminals'
import { AgentCliInstaller } from './agent-cli-installation'
import { dashboardSince, summarizeDashboard } from './dashboard-stats'
import { PortService } from './port-service'
import type { WireLog } from './wire-log'
import { cleanSlug, slugPrompt } from './branch-slug'
import { cleanCommitMessage, commitContext, commitMessagePrompt } from './commit-message'
import { accountQuickDeps, QuickRequests } from './quick-request'
import { chatItemsFor } from './plugin-chat-cards'
import { withPromptAddition, type PromptAddition } from './plugin-prompt-context'
import { pluginFeatureReady, pluginRpcHandlers, type PluginRpcParts } from './plugin-rpc-handlers'
import { TranslationService } from './translation-service'
import { FormatSuggestions } from './discussion-format-suggestion'
import { AgentDrafts } from './agent-profile-draft'
import { fetchAgentMarkdown } from './agent-markdown-url'
import { listAgentMarkdown } from './agent-markdown-folder'
import { DanmakuService } from './danmaku-service'
import { DanmakuRoutes } from './danmaku-route'
import type { DanmakuCorpusStore } from './danmaku-corpus'
import { inspectKnowledgeFolder, readObsidianVaults } from './obsidian-vaults'
import type { SkillsLibrary } from './skills-library'
import { searchSkills } from './skills-search'
import type { McpServerStore } from './mcp-servers'
import type { ModelProviderStore } from './model-providers'
import type { AgentAccountStore } from './agent-accounts'
import type { SessionImports } from './session-imports'
import type { UsageAnalytics } from './usage-analytics'
import type { UsageAutomation } from './usage-automation'
import type { ProjectStar } from './project-star'
import { GitHubClient } from './github-client'
import { GitLabClient } from './gitlab-client'
import { CnbClient } from './cnb-client'
import { eligibilityFor, hostsRead, linkFor, linksFor } from './pull-request-readers'
import { AgentPullRequests } from './agent-pull-requests'
import { parsePullRequestDraft, pullRequestPrompt } from './pull-request-draft'
import { PullRequestService } from './pull-request-service'
import type { PullRequestStore } from './pull-request-store'
import { SWEEP_GRACE_MS, type AttachmentSweeper } from './attachment-sweep'
import { stopTurn } from './turn-stop'
import { drawImage, imageModels } from './agents/workbuddy/workbuddy-images'
import { workbuddyDrawing } from './agents/workbuddy/workbuddy-drawing'
import { workbuddyFilming } from './agents/workbuddy/workbuddy-filming'
import type { WorkbuddyPlugins } from './agents/workbuddy/workbuddy-plugins'
import { startVideo, videoModels, videoStatus } from './agents/workbuddy/workbuddy-video'
import { downloadVideo } from './agents/workbuddy/workbuddy-download'
import { EXECUTOR_UNFIT } from './source-hub'

const OK = { ok: true } as const

export function createRpcHandlers(
  service: TaskService,
  conversations: ConversationService,
  projects: ProjectRegistry,
  gitFavorites: GitFavoriteStore,
  sessions: SessionHost,
  usage: UsageService,
  sources: SourceService,
  attachments: { store: AttachmentStore; uploads: AttachmentUploads; sweeper?: AttachmentSweeper },
  terminals: TerminalService,
  worktrees: WorktreeService,
  browser: BrowserService,
  awake: ComputerAwakeService,
  terminalCommands: TerminalCommandStore,
  limits: UsageLimitResumes,
  runs: AgentRunStore,
  turns: ChatTurnStore,
  chatSettings: ChatSettingsStore,
  environment: EnvironmentService,
  schedules: ScheduleService,
  chatCommands: ChatCommandStore,
  routines: RoutineService,
  discussions: DiscussionService,
  wire: WireLog,
  gitChanged: () => void = () => {},
  squads?: SquadService,
  todos?: TodoStore,
  plugins?: PluginService,
  skills?: SkillsLibrary,
  mcpServers?: McpServerStore,
  smallModels?: SmallModelStore,
  projectConfigs?: ProjectConfigStore,
  modelProviders?: ModelProviderStore,
  sessionImports?: SessionImports,
  accounts?: AgentAccountStore,
  cliMaintenance?: AgentCliMaintenance,
  analytics?: UsageAnalytics,
  automation?: UsageAutomation,
  pets?: PetLibrary,
  projectStar?: ProjectStar,
  profiles?: AgentProfileService,
  bookmarks?: BookmarkStore,
  browserHistory?: BrowserHistoryStore,
  sourceUpdates?: SourceUpdates,
  pullRequestStore?: { store: PullRequestStore; changed: (taskId: string, links: PullRequestLink[]) => void; ready?: (service: PullRequestService) => void },
  browserSites?: BrowserSiteStore,
  mobile?: MobileService,
  channels?: ChannelService,
  squadCalls?: SquadCallService,
  writeback?: SourceWriteback,
  agentProxy?: AgentProxyService,
  wechat?: WechatRemoteService,
  memories?: AgentMemoryService,
  danmakuCorpus?: DanmakuCorpusStore,
  workbuddyPlugins?: WorkbuddyPlugins,
  discussionPresets?: DiscussionPresetService,
  taskCalls?: TaskCallService,
  codingRules?: CodingRuleService,
  configTransfer?: ConfigTransferService,
  // The running plugin system's origins, badges, page events and prompt context.
  pluginParts?: PluginRpcParts
): RpcHandlers {
  const savingChannels = new Set<ChannelInput>()
  const pluginOrigins = pluginParts?.origins
  const promptContext = pluginParts?.promptContext
  const profileDeletionDependencies = (id: string) => (related: readonly Conversation[]): AgentProfileDeletionBlocker[] => {
    const blockers: AgentProfileDeletionBlocker[] = []
    const tasks = service.list()
    const taskNames = new Map(tasks.map((task) => [task.id, task.title]))
    for (const task of tasks) {
      if (task.profileId === id && task.status !== 'done' && task.status !== 'abandoned') blockers.push({ kind: 'task', name: task.title })
    }
    for (const team of squads?.list() ?? []) {
      if (team.members.some((member) => member.profileId === id)) blockers.push({ kind: 'team', name: team.name })
    }
    for (const run of squads?.activeRuns() ?? []) {
      if (run.squad.members.some((member) => member.profileId === id)) blockers.push({ kind: 'task', name: taskNames.get(run.taskId) ?? run.squad.name })
    }
    for (const conversation of related) {
      for (const call of taskCalls?.list(conversation.id) ?? []) {
        if (taskCallOpen(call)) blockers.push({ kind: 'delegation', name: call.title })
      }
    }
    const parents = new Set(related.map((conversation) => conversation.id))
    for (const call of squadCalls?.openCallsUsingProfile(id, parents) ?? []) {
      blockers.push({ kind: 'delegation', name: taskNames.get(call.taskId) ?? call.squad.name })
    }
    for (const routine of routines.list()) {
      if (routine.target.kind === 'profile' && routine.target.profileId === id) blockers.push({ kind: 'routine', name: routine.title })
    }
    const sourceConfigs = sources.automatic?.configurationsUsingProfile(id) ?? []
    if (sourceConfigs.length) {
      const names = new Map(sources.list().map((source) => [source.provider, source.name]))
      for (const { provider, instance } of sourceConfigs) {
        const name = names.get(provider) ?? provider
        blockers.push({ kind: 'source', name: instance === DEFAULT_INSTANCE ? name : `${name} · ${instance}` })
      }
    }
    for (const preset of discussionPresets?.list() ?? []) {
      if (preset.members.some((member) => member.profileId === id)) blockers.push({ kind: 'discussionPreset', name: preset.name })
    }
    for (const channel of channels?.list() ?? []) {
      if (channel.profileId === id || channel.taskProfileId === id) {
        const platform = channelPlatform(channel.platform).label
        blockers.push({ kind: 'channel', name: channel.tenantName ? `${platform} · ${channel.tenantName}` : platform })
      }
    }
    for (const channel of savingChannels) {
      if (channel.profileId === id || channel.taskProfileId === id) blockers.push({ kind: 'channel', name: channelPlatform(channel.platform).label })
    }
    return blockers
  }
  const writer = (): SourceWriteback => {
    if (!writeback) throw new Rejection('source-writeback-unavailable')
    return writeback
  }
  const mobileService = (): MobileService => {
    if (!mobile) throw new Rejection('mobile-unavailable')
    return mobile
  }
  const wechatService = (): WechatRemoteService => {
    if (!wechat) throw new Rejection('wechat-unavailable')
    return wechat
  }
  const hello = () => ({ protocolVersion: PROTOCOL_VERSION, serverVersion: packageJson.version, home: { path: homedir(), windows: process.platform === 'win32' }, worktreesDefault: worktrees.defaultRoot(), maxFrameBytes: RPC_MAX_FRAME_BYTES, features: CORE_FEATURES.filter((feature) => (feature !== 'agent-proxy' || Boolean(agentProxy)) && (!['agent-profiles', 'mobile-agent-calls', 'agent-groups', 'agent-profile-deletion', 'agent-profile-active-deletion', 'agent-permissions', 'routine-profiles', 'agent-home', 'task-profiles', 'agent-work', 'source-profiles', 'agent-call-questions', 'agent-work-tools', 'agent-coordinator', 'agent-mobile', 'caller-permission-mode', 'read-only-by-instruction', 'agent-avatar', 'agent-profile-draft', 'agent-profile-markdown-url', 'agent-profile-markdown-folder'].includes(feature) || Boolean(profiles)) && (!['agent-memory', 'agent-memory-review'].includes(feature) || Boolean(memories)) && (feature !== 'project-star' || Boolean(projectStar)) && (feature !== 'bookmarks' || Boolean(bookmarks)) && (feature !== 'browser-history' || Boolean(browserHistory)) && (feature !== 'browser-sites' || Boolean(browserSites)) && (!['pets', 'pets-ecosystem', 'pets-community-thumbnails'].includes(feature) || Boolean(pets)) && (!['squads', 'source-squads', 'squad-permission-mode', 'squad-member-modes', 'squad-member-mode-switch', 'squad-member-model-switch'].includes(feature) || Boolean(squads)) && (feature !== 'squad-calls' || Boolean(squadCalls)) && (feature !== 'task-calls' || Boolean(taskCalls && profiles)) && pluginFeatureReady(feature, plugins, pluginParts) && (!['skills-library', 'skills-search', 'skills-activation', 'skills-import-folder'].includes(feature) || Boolean(skills)) && (feature !== 'mcp-servers' || Boolean(mcpServers)) && (feature !== 'small-model-stats' || Boolean(smallModels)) && (!['model-providers', 'model-provider-models', 'model-provider-gemini', 'new-api-quota-refresh', 'cc-switch-import'].includes(feature) || Boolean(modelProviders)) && (feature !== 'agent-accounts' || Boolean(accounts)) && (!['pull-requests', 'pull-requests-gitlab', 'pull-requests-cnb'].includes(feature) || Boolean(pullRequests)) && (!['mobile', 'mobile-project-folders', 'mobile-draft-completions'].includes(feature) || Boolean(mobile)) && (feature !== 'mobile-push-harmony' || Boolean(mobile?.pushesToHarmony())) && (feature !== 'wechat-remote' || Boolean(wechat)) && (feature !== 'wechat-agents' || Boolean(wechat && profiles)) && (!['channels', 'channel-readiness', 'channel-tasks', 'channel-task-reports', 'channel-task-cards', 'channel-platform-tools'].includes(feature) || Boolean(channels)) && (feature !== 'channel-task-profile' || Boolean(channels && profiles)) && (feature !== 'attachment-sweep' || Boolean(attachments.sweeper)) && (feature !== 'discussion-presets' || Boolean(discussionPresets)) && (feature !== 'coding-rules' || Boolean(codingRules)) && (feature !== 'config-transfer' || Boolean(configTransfer)) && (!['source-writeback', 'source-writeback-lanes', 'source-writeback-per-type'].includes(feature) || Boolean(writeback))) })
  const presetService = (): DiscussionPresetService => {
    if (!discussionPresets) throw new Rejection('discussion-presets-unavailable')
    return discussionPresets
  }
  const codingRuleService = (): CodingRuleService => {
    if (!codingRules) throw new Rejection('coding-rules-unavailable')
    return codingRules
  }
  const transferService = (): ConfigTransferService => {
    if (!configTransfer) throw new Rejection('config-transfer-unavailable')
    return configTransfer
  }
  const channelService = (): ChannelService => {
    if (!channels) throw new Rejection('channels-unavailable')
    return channels
  }
  // A conversation locked down for a chat platform's asker is core's to speak in: the user reads
  // it, may stop or delete it, and changes nothing else of it from here.
  const notChannel = (id: string): void => {
    if (isLocked(conversations.get(id))) throw new Rejection('channel-managed', 'this conversation answers a chat platform; change it from its agent')
  }
  // New tasks on a phone are limited to recent projects.
  const requireRecentForPhone = (connection: Connection, paths: readonly string[]): void => {
    if (!connection.mobile) return
    const recent = new Set(projects.recent())
    if (!paths.every((each) => recent.has(each))) throw new Rejection('mobile-project-not-recent', 'pick a recent project')
  }
  const phoneProject = (folder: string, recent: readonly string[]) => recent.includes(folder) ? folder : mobileService().sharedProject(folder)
  const teamCalls = () => { if (!squadCalls) throw new Rejection('squad-calls-unavailable'); return squadCalls }
  const handedOutTasks = () => { if (!taskCalls) throw new Rejection('task-calls-unavailable'); return taskCalls }
  const profileService = () => {
    if (!profiles) throw new Rejection('profile-unavailable')
    return profiles
  }
  const memoryService = () => {
    if (!memories) throw new Rejection('agent-memory-unavailable')
    return memories
  }
  const bookmarkStore = (): BookmarkStore => {
    if (!bookmarks) throw new Rejection('bookmarks-unavailable')
    return bookmarks
  }
  const siteStore = (): BrowserSiteStore => {
    if (!browserSites) throw new Rejection('browser-sites-unavailable')
    return browserSites
  }
  const historyStore = (): BrowserHistoryStore => {
    if (!browserHistory) throw new Rejection('browser-history-unavailable')
    return browserHistory
  }
  const petLibrary = (): PetLibrary => {
    if (!pets) throw new Rejection('pets-unavailable')
    return pets
  }
  const maintenance = (): AgentCliMaintenance => {
    if (!cliMaintenance) throw new Rejection('agent-cli-maintenance-unavailable')
    return cliMaintenance
  }
  const git = new GitService(service, conversations, gitFavorites, gitChanged)
  const pullRequests = pullRequestStore ? new PullRequestService(service, git, pullRequestStore.store, new GitHubClient(sources), {
    gitlab: new GitLabClient(sources),
    cnb: new CnbClient(sources),
    changed: pullRequestStore.changed,
    chat: {
      turnOver: (id) => conversations.turnOver(id),
      resumeChat: (taskId) => service.resumeChat(taskId).then(() => {}),
      send: (id, text, ref) => ref ? sendSourceRunMessage(conversations, id, text, ref) : conversations.send(id, text),
      putText: (id, text) => attachments.store.putText(id, Buffer.from(text, 'utf8'))
    },
    accepting: { enabled: () => chatSettings.current().pullRequestAutoAccept ?? false, accept: (taskId) => { service.move(taskId, 'done') } }
  }) : undefined
  if (pullRequests) pullRequestStore?.ready?.(pullRequests)
  const requirePullRequests = (): PullRequestService => {
    if (!pullRequests) throw new Rejection('pull-requests-unavailable')
    return pullRequests
  }
  // An agent's own pull requests, asked about in the chat where the agent asks nothing for MCP tools.
  const agentPullRequests = pullRequests ? new AgentPullRequests(
    (id) => { const conversation = conversations.get(id); return { agent: conversation.agent, taskId: conversation.taskId ?? null, readOnly: conversation.workspaceReadOnly ?? false } },
    pullRequests,
    (id, title, detail) => conversations.askPullRequest(id, title, detail)
  ) : undefined
  const requireAgentPullRequests = (): AgentPullRequests => {
    if (!agentPullRequests) throw new Rejection('pull-requests-unavailable')
    return agentPullRequests
  }
  const requireProjectConfigs = (): ProjectConfigStore => {
    if (!projectConfigs) throw new Rejection('project-config-unavailable')
    return projectConfigs
  }
  conversations.setGitGuard((dirs) => git.guardAgent(dirs))
  service.setGitGuard((dirs) => git.guardAgent(dirs))
  conversations.setGitPreparation((dirs, run, options) => options.requireIdle ? git.withRepositories(dirs, run, options) : git.withRepositoryLock(dirs, run))
  worktrees.setGitRemoval((dirs, run) => git.withRepositoryLock(dirs, run))
  profiles?.setGitLock((dirs, run) => git.withRepositoryLock(dirs, run))
  const files = new ConversationFiles((id) => conversations.get(id))
  const previewProjects = (id: string) => {
    const conversation = conversations.get(id)
    return [...new Set([conversation.workspacePath, ...conversation.projectPaths, ...(conversation.referencePaths ?? [])])]
  }
  const codexScope = (stage: ReturnType<ConversationService['stages']>[number], roots: readonly string[]) => ({
    roots, threadId: stage.providerSessionId, startedAt: stage.startedAt,
    home: stage.account ? accounts?.home(stage.agent, stage.account) : undefined
  })
  const previews = new ConversationPreviews((id) => [
    ...previewProjects(id).map((path) => ({ path })), conversations.previewRoot(id),
    ...conversations.stages(id).flatMap((stage) => agentDescriptor(stage.agent).inlineVisualizations === 'codex'
      ? codexPreviewRoot(codexScope(stage, [])) : [])
  ])
  const quick = new QuickRequests(accountQuickDeps((agent) => conversations.chatCatalog(agent), smallModels, accounts, (facts) => analytics?.quick(facts)))
  const translations = new TranslationService(quick)
  // Asked as the conversation's own small jobs are: its agent, its pick, its provider.
  const reviews = memories && profiles ? new AgentMemoryReviews({
    memories,
    chats: conversations,
    calls: (id) => profiles.calls(id),
    ask: async (id, prompt) => {
      const { agent } = conversations.get(id)
      return (await quick.ask(agent, prompt, chatSettings.current().titleModels[agent], {
        kind: 'memory', conversationId: id, baseline: () => conversations.costBaseline(id)
      }, conversations.quickProvider(id))).text
    },
    failed: (error) => console.error('[antumi-core] memory review failed', error)
  }) : null
  const formatSuggestions = new FormatSuggestions(quick)
  const agentDrafts = new AgentDrafts(quick, (id, agent) => conversations.quickProviderFor(id, agent))
  const danmaku = danmakuCorpus ? new DanmakuService({
    quick,
    corpus: danmakuCorpus,
    smallModels,
    routes: new DanmakuRoutes({
      environment: () => environment.current(),
      disabledAgents: () => chatSettings.current().disabledAgents ?? [],
      providers: () => modelProviders?.list() ?? [],
      providerFor: (id, agent) => conversations.quickProviderFor(id, agent),
      conversation: (id) => conversations.get(id),
      conversationProvider: (id) => conversations.quickProvider(id),
      smallJobModel: (agent) => chatSettings.current().titleModels[agent]
    })
  }) : null
  const danmakuService = (): DanmakuService => {
    if (!danmaku) throw new Rejection('danmaku-unavailable')
    return danmaku
  }
  conversations.setTitleGenerator(async (conversation, prompt) => (await quick.ask(conversation.agent, prompt,
    chatSettings.current().titleModels[conversation.agent], {
      kind: 'title', conversationId: conversation.id, baseline: () => conversations.costBaseline(conversation.id)
    }, conversations.quickProvider(conversation.id))).text)
  // The small model rewrites an agent's last reply as an issue's summary when it drafted none.
  writeback?.setCondenser(async (conversationId, platform, reply, guidance, audience) => {
    const conversation = conversations.get(conversationId)
    const { text } = await quick.ask(conversation.agent, condensePrompt(platform, reply, guidance, audience), chatSettings.current().titleModels[conversation.agent], undefined, conversations.quickProvider(conversationId))
    return condensedReport(text)
  })
  service.setBranchNamer(async (agent, title, modelProvider) => cleanSlug((await quick.ask(agent, slugPrompt(title), undefined, undefined,
    modelProvider ? conversations.quickProviderFor(modelProvider, agent) : undefined)).text))
  const cliInstaller = new AgentCliInstaller(environment, terminals)
  const ports = new PortService(sessions, () => ({ terminals: terminals.list(), conversations: conversations.listAll(), tasks: service.list() }))
  // An agent's own terminals: run in the conversation's folder unless it names another, and
  // asked about in the chat where the agent asks nothing for Antumi's MCP tools.
  const agentTerminals = new AgentTerminals(
    (id) => {
      const conversation = conversations.get(id)
      return { agent: conversation.agent, cwd: conversation.workspacePath }
    },
    (id, cwd, command) => terminals.run(id, cwd, command),
    (id, command, cwd) => conversations.askTerminal(id, command, cwd)
  )
  // A page of chat items as clients see them: a usage limit with what core means to do about it.
  const page = (id: string, before: string | undefined, limit: number | undefined, connection: Connection, beforeItem?: string) => {
    const result = conversations.chatPage(id, before, limit, beforeItem)
    const items = limits.decorate(smallModels?.decorate(result.items) ?? result.items)
    const decorated = { ...result, items: chatItemsFor(connection, pluginOrigins?.decorate(id, items) ?? items) }
    return connection.mobile ? fitMobileChatPage(decorated) : decorated
  }
  // The user going on with a task themselves: source automation no longer acts on it.
  const userActs = taskUserActs({ tasks: service, automatic: () => sources.automatic, squads })
  const userTask = userActs.takeover
  const userActed = async <T>(id: string, act: () => Promise<T>): Promise<T> => {
    conversations.attend(id)
    const since = limits.mark()
    const result = await act()
    limits.cancelFor(id, since)
    return result
  }
  // A message of the user's own takes an automatic run over; answering what its agent asked does not.
  const userSent = async <T>(id: string, act: () => Promise<T>): Promise<T> => {
    const result = await userActed(id, act)
    sources.automatic?.takeover(id)
    return result
  }
  const taskChatReadyForPhone = (id: string): void => {
    const conversation = conversations.get(id)
    if (conversation.taskId) service.checkChatSend(conversation.taskId, conversation)
  }
  const guardChatChanges = (id: string): void => {
    const conversation = conversations.get(id)
    notChannel(id)
    profiles?.guardUser(id, true)
    squads?.guardUser(id, true)
    if (conversation.archivedAt != null) throw new Rejection('conversation-archived')
  }
  const guardTaskChat = (taskId: string, conversationId: string): void => {
    if (conversations.get(conversationId).taskId !== taskId) throw new Rejection('task-conversation')
    guardChatChanges(conversationId)
  }
  const resumeTaskChat = (id: string, allowBypass?: boolean, fromPhone = false) => {
    const { conversationId } = service.get(id)
    if (fromPhone) {
      if (!conversationId) throw new Rejection('no-chat')
      guardTaskChat(id, conversationId)
    }
    if (!conversationId) return service.resumeChat(id, allowBypass, true)
    return userActed(conversationId, () => {
      sources.automatic?.userResuming(conversationId)
      return service.resumeChat(id, allowBypass, true)
    })
  }
  // addition: what plugins added after the user's text, which goes to the agent with it; what reads
  // the user's words (repair replies, memory review) gets theirs alone.
  const sendUserMessage = ({ id, text, images, queue, steer, ref, references, deliveryAttempt }: RpcParsedParams<'conversations.send'>, beforeSend?: () => void, addition?: PromptAddition) => {
    notChannel(id)
    const sent = addition ? withPromptAddition(text, references, addition) : { text, references }
    let repair: ReturnType<NonNullable<typeof sources.automatic>['beforeUserReply']>
    return userSent(id, async () => {
      // A delegation's or a squad's member only takes a message into the turn it is running.
      const { parentConversationId, squadRunId } = conversations.get(id)
      if (steer && !queue && (parentConversationId || squadRunId)) {
        profiles?.guardUser(id)
        squads?.guardUser(id)
        await conversations.steer(id, sent.text, images, ref, sent.references, deliveryAttempt)
      } else {
        profiles?.guardUser(id, true)
        squads?.guardUser(id, true)
        const messageRef = ref ?? randomUUID()
        repair = sources.automatic?.beforeUserReply(id, text, messageRef, !queue && !steer)
        try {
          await conversations.send(id, sent.text, images, queue, steer, messageRef, sent.references, true, beforeSend, deliveryAttempt)
        } catch (error) {
          repair?.(false)
          throw error
        }
      }
      reviews?.userSaid(id, text)
      return OK
    }).then((result) => {
      repair?.(true)
      return result
    })
  }
  const interruptUserTurn = async (id: string, check?: () => void, settle = false, target?: { sessionId: string; interruptTurnKey: string }) => {
    if (target && !conversations.matchesInterruptTurn(id, target.sessionId, target.interruptTurnKey)) return OK
    check?.()
    sources.automatic?.cancelRepairReply(id)
    const { agentCallId, parentConversationId } = conversations.get(id)
    if (target) {
      // Only ordinary chats expose a target. Do not redirect a stale click to a new managed run.
      await profiles?.cancelForParent(id, () => conversations.matchesInterruptTurn(id, target.sessionId, target.interruptTurnKey))
      await conversations.interrupt(id, target)
    } else await stopTurn({ conversations, profiles, squads }, id, check)
    if (settle && !(agentCallId && parentConversationId)) await conversations.settled(id)
    return OK
  }
  const respondAsUser = async (id: string, requestId: string, answer: ChatAnswer) => {
    notChannel(id)
    squads?.guardUser(id)
    conversations.userAnswers(id, requestId)
    await conversations.respond(id, requestId, answer)
    sources.automatic?.answered(id)
    return OK
  }
  const continueAsUser = (id: string, allowBypass?: boolean, skipProjectSetup?: boolean, beforeStart?: () => void) => {
    notChannel(id)
    return userActed(id, () => {
      profiles?.guardUser(id, true)
      squads?.guardUser(id, true)
      sources.automatic?.userResuming(id)
      return conversations.continue(id, allowBypass, undefined, skipProjectSetup, true, beforeStart)
    })
  }
  wechat?.setActions({
    send: (id, text, ref, check) => sendUserMessage({ id, text, ref, queue: false, steer: false }, check),
    interrupt: interruptUserTurn,
    resume: (id, check, agentId) => {
      const beforeStart = () => {
        check()
        // An agent's home starts in the agent's own permissions: the user gave WeChat the agent
        // knowing so. Any other conversation only goes on as it already ran, asking first.
        if (agentId) {
          const profile = profiles?.saved(agentId)
          if (!profile || !canBindWechatAgent(profile) || !isHome(conversations.get(id), profile)) throw new Rejection('wechat-binding-unavailable')
        } else if (conversations.allowsBypass(id) || ['bypass', 'fullAccess', 'danger-full-access'].includes(conversations.get(id).chatOptions?.permissionMode ?? '') ||
            !conversations.stages(id).length) throw new Rejection('wechat-resume-permission')
      }
      beforeStart()
      return continueAsUser(id, undefined, true, beforeStart)
    },
    respond: respondAsUser
  })
  const squadService = () => {
    if (!squads) throw new Rejection('squad-unavailable')
    return squads
  }
  const skillsLibrary = () => {
    if (!skills) throw new Rejection('skills-unavailable')
    return skills
  }
  const mcpServerStore = () => {
    if (!mcpServers) throw new Rejection('mcp-unavailable')
    return mcpServers
  }
  // Drawing with a conversation's own WorkBuddy account (workbuddy-drawing.ts).
  const drawing = workbuddyDrawing({
    conversations: { get: (id) => conversations.get(id), accountOf: (id, agent) => conversations.accountOf(id, agent) },
    accounts: { drawAuth: async (agent, id) => { if (!accounts) throw new Rejection('accounts-unavailable'); return accounts.drawAuth(agent, id) } },
    store: attachments.store,
    imageModels,
    drawImage
  })
  // Filming with a conversation's own WorkBuddy account (workbuddy-filming.ts); a finished video goes into the conversation's folder.
  const filming = workbuddyFilming({
    conversations: { get: (id) => conversations.get(id), accountOf: (id, agent) => conversations.accountOf(id, agent), outputDirectory: (id) => conversations.previewDirectory(id) },
    accounts: { drawAuth: async (agent, id) => { if (!accounts) throw new Rejection('accounts-unavailable'); return accounts.drawAuth(agent, id) } },
    models: videoModels,
    startVideo,
    videoStatus,
    download: downloadVideo
  })
  const workbuddyPluginStore = () => {
    if (!workbuddyPlugins) throw new Rejection('workbuddy-plugins-unavailable')
    return workbuddyPlugins
  }
  const accountStore = () => {
    if (!accounts) throw new Rejection('accounts-unavailable')
    return accounts
  }
  const imports = () => {
    if (!sessionImports) throw new Rejection('session-import-unavailable')
    return sessionImports
  }
  const ccSwitchImport = modelProviders ? new CcSwitchImport(modelProviders) : null
  const ccSwitchImporter = () => {
    if (!ccSwitchImport) throw new Rejection('model-providers-unavailable')
    return ccSwitchImport
  }
  const modelProviderStore = () => {
    if (!modelProviders) throw new Rejection('model-providers-unavailable')
    return modelProviders
  }
  // A conversation's to-dos, once it is known to be one.
  const todosOf = (id: string) => {
    if (!todos) throw new Rejection('todos-unavailable')
    conversations.get(id)
    return todos
  }
  // A task brief belongs either to the task's conversation or to one squad member's work.
  const briefOf = (id: string): { scopeId: string; key: string } => {
    const conversation = conversations.get(id)
    if (conversation.taskId) return { scopeId: conversation.taskId, key: 'task' }
    if (conversation.squadRunId) {
      const member = squads?.briefOfConversation(id)
      if (member) return { scopeId: member.taskId, key: member.key }
    }
    throw new Rejection('task-brief-unavailable', '这条会话没有任务说明书')
  }
  const createFromSourceDraft = async (id: string, draftId: string, task: RpcParsedParams<'tasks.create'>) => {
    const automatic = sources.automatic
    const run = automatic?.pending(id)
    const draft = automatic?.taskDraft(id)
    if (!automatic || !run || draft?.id !== draftId) throw new Rejection('source-draft-changed', '任务草稿已更新，请重新打开')
    const conversation = conversations.get(id)
    if (!conversation.source || conversation.archivedAt != null) throw new Rejection('not-found', '分析事项的来源不存在')
    const reserved = service.taskForInvestigation(id)
    const context = await sources.taskDraftContext(run, conversation.source, reserved?.sourceInvestigationOnly ? reserved.id : undefined)
    const created = await service.createTask(task, { ...context, squad: run.squad, repos: draft.task.repos, link: automatic.draftLink(id, draftId) })
    sources.fixLinked(created)
    automatic.draftConsumed(id)
    return created
  }

  const startRepair = async (id: string, draftId: string, requestedMode?: ChatPermissionMode) => {
    const reserved = service.taskForInvestigation(id)
    const existing = reserved?.sourceInvestigationOnly ? null : reserved
    const isSameRepair = (task: NonNullable<typeof existing>) => task.id === draftId || service.sourceRepairDraftId(task.id) === draftId
    if (existing && !isSameRepair(existing)) throw new Rejection('source-draft-changed', '这个事项已有其他任务')
    const draft = sources.automatic?.taskDraft(id)
    const proposal = draft?.id === draftId ? draft.task : null
    const squadId = existing ? existing.squadId : draft?.squadId
    const squad = squadId ? sources.automatic?.pending(id)?.squad : undefined
    // A draft given to a saved agent starts as the agent is saved now.
    const given = !existing && proposal?.profileId ? profiles?.saved(proposal.profileId) ?? null : null
    if (!existing && proposal?.profileId) {
      const blocker = checkExecutorProfile(given)
      if (!given || blocker) throw new Rejection(blocker ?? 'profile-not-found', EXECUTOR_UNFIT[blocker ?? 'profile-not-found'])
    }
    const agent = existing?.agent ?? given?.agent ?? proposal?.agent
    if (!agent) throw new Rejection('source-draft-changed', '任务草稿已更新，请重新打开')
    if (existing && existing.status !== 'pending' && existing.status !== 'running') return existing
    if (existing?.conversationId && conversations.sourceDeliveryReceipt(id, `source-draft-start:${existing.id}`, 'uncertain')?.state === 'submitted') return existing
    const permissionMode = requestedMode ?? existing?.launch.permissionMode ?? (given ? await profiles?.heldMode(given) : null) ?? (squad ? 'ask' : await conversations.interactiveRepairMode(agent))
    const launch = existing?.launch ?? (given ? { model: given.model, effort: given.effort, modelProvider: given.modelProvider } : proposal)
    if (launch && !squadId && (requestedMode || !existing)) {
      await conversations.validateStartOptions(agent, { permissionMode, model: launch.model, effort: launch.effort, requirePermissionMode: requestedMode !== undefined }, launch.modelProvider ?? undefined)
    }
    if (!existing && proposal) {
      const origin = conversations.get(id)
      const configured = sources.automatic?.pending(id)?.config?.projectPaths ?? []
      const registered = new Set(await Promise.all([...projects.recent(), ...configured, ...origin.projectPaths].map((dir) => realpath(dir).catch(() => null))))
      for (const { path } of proposal.repos) {
        const project = await realpath(path).catch(() => null)
        if (!project || !registered.has(project)) throw new Rejection('source-project-unknown', '请在执行方案里选择已登记的项目')
      }
    }
    const current = service.taskForInvestigation(id)
    const linked = current?.sourceInvestigationOnly ? null : current
    if (linked && !isSameRepair(linked)) throw new Rejection('source-draft-changed', '这个事项已有其他任务')
    const task = linked ?? (proposal && await createFromSourceDraft(id, draftId, {
      title: proposal.title, details: proposal.details, repos: proposal.repos.map(({ path }) => path), agent,
      dependsOn: proposal.dependsOn,
      ...(squadId ? { squadId } : given ? { profileId: given.id, launch: { permissionMode } } : { launch: { modelProvider: proposal.modelProvider, model: proposal.model, effort: proposal.effort, permissionMode } })
    }))
    if (!task) throw new Rejection('source-draft-changed', '任务草稿已更新，请重新打开')
    sources.automatic?.takeover(id)
    if (squad && squad.id === task.squadId) return squadService().start(task.id, requestedMode === 'bypass', { permissionMode, source: { squad, automatic: false } })
    return service.start(task.id, requestedMode === 'bypass', undefined, { permissionMode })
  }
  sources.automatic?.setRepairStarter(startRepair)

  return {
    'support.starStatus': () => projectStar?.check() ?? { state: 'unavailable' },
    'support.star': ({ identity }) => projectStar?.star(identity) ?? { ok: false, problem: 'unavailable' },
    // A client that does not read GitLab links is sent none (pull-request-readers).
    'pullRequests.check': async ({ taskId, repoPath }, connection) => eligibilityFor(connection, await requirePullRequests().check(taskId, repoPath)),
    'pullRequests.baseBranches': ({ taskId, repoPath }) => requirePullRequests().baseBranches(taskId, repoPath),
    'pullRequests.draft': async ({ taskId, repoPath, base }) => {
      const task = service.get(taskId)
      if (!task.agent) throw new Rejection('missing-agent')
      const context = await requirePullRequests().draftContext(taskId, repoPath, base)
      const { conversationId } = task
      const answer = await quick.ask(task.agent, pullRequestPrompt(context), undefined, {
        kind: 'pullRequest', conversationId, baseline: () => conversationId ? conversations.costBaseline(conversationId) : EMPTY_BASELINE
      }, conversationId ? conversations.quickProvider(conversationId) : undefined)
      return { ...parsePullRequestDraft(answer.text, context), model: answer.model }
    },
    'pullRequests.create': async (fields, connection) => linkFor(connection, await requirePullRequests().create(fields, { hosts: hostsRead(connection) })),
    'pullRequests.list': ({ taskId }, connection) => linksFor(connection, requirePullRequests().list(taskId)),
    'pullRequests.listAll': (_, connection) => linksFor(connection, requirePullRequests().listAll()),
    'pullRequests.refresh': async ({ taskId, repoPath }, connection) => linksFor(connection, await requirePullRequests().refresh(taskId, repoPath, true)),
    'pullRequests.unlink': ({ taskId, repoPath }) => { requirePullRequests().unlink(taskId, repoPath); return OK },
    'pullRequests.watch': ({ taskId, open }, connection) => { requirePullRequests().watch(taskId, open, connection); return OK },
    'pullRequests.merge': async ({ taskId, repoPath, method, expectedHeadSha }, connection) => linkFor(connection, await requirePullRequests().merge(taskId, repoPath, method, expectedHeadSha)),
    'pullRequests.agentCreate': ({ conversationId, ...fields }) => requireAgentPullRequests().run(conversationId, fields),
    'pullRequests.handoff': ({ taskId, repoPath, kind, ids }) => {
      const { conversationId } = service.get(taskId)
      const run = () => requirePullRequests().handoff(taskId, repoPath, kind, ids)
      return conversationId ? userSent(conversationId, run) : run()
    },
    ...pluginRpcHandlers(plugins, pluginParts),
    'agentProfiles.draft': (ask) => agentDrafts.draft(ask),
    'agentProfiles.fetchMarkdown': ({ url }) => fetchAgentMarkdown(url),
    'agentProfiles.listMarkdown': ({ url }) => listAgentMarkdown(url),
    'agentProfiles.list': (_params, connection) => profileService().list().filter((profile) => readsAgent(connection, profile.agent)),
    'agentProfiles.save': ({ id, groupId, ...fields }) => profileService().save(fields, id, groupId),
    'agentProfiles.setGroup': ({ ids, groupId }) => profileService().setGroup(ids, groupId),
    'agentGroups.list': () => profileService().groups(),
    'agentGroups.save': ({ id, name }) => profileService().saveGroup(name, id),
    'agentGroups.delete': ({ id }) => { profileService().deleteGroup(id); return OK },
    'agentProfiles.archive': ({ id, archived }) => profileService().archive(id, archived),
    'agentProfiles.deleteCheck': ({ id }) => profileService().deleteCheck(id, profileDeletionDependencies(id)),
    'agentProfiles.delete': ({ id }) => profileService().delete(id, profileDeletionDependencies(id)),
    'agentProfiles.openHome': ({ id }) => profileService().openHome(id),
    'agentProfiles.resetHome': ({ id }) => profileService().resetHome(id),
    'agentProfiles.work': ({ id }) => {
      if (!profileService().saved(id)) throw new Rejection('profile-not-found', '智能体不存在')
      const connections = channels?.list(id) ?? []
      return agentWork(id, {
        tasks: service.list(), channels: connections, calls: profileService().openCallsTo(id),
        title: (conversationId) => { try { return conversations.get(conversationId).title } catch { return '' } },
        routines: routines.list(), runs: (routineId, limit) => routines.runs(routineId, null, limit),
        // Its open threads and its own conversations are among the listed ones.
        conversations: conversations.list(),
        handedOut: (conversationId) => ({
          calls: profileService().calls(conversationId), teams: squadCalls?.list(conversationId) ?? [], tasks: taskCalls?.list(conversationId) ?? []
        })
      })
    },
    'agentProfiles.available': ({ id }) => profileService().available(id),
    'agentMemories.list': ({ profileId }) => memoryService().list(profileId),
    'agentMemories.save': ({ profileId, id, text, project }) => memoryService().save(profileId, text, project, id),
    'agentMemories.remove': ({ id }) => { memoryService().remove(id); return OK },
    'agentMemories.accept': ({ id }) => memoryService().accept(id),
    'agentMemories.clear': ({ profileId }) => { memoryService().clear(profileId); return OK },
    'agentMemories.configure': ({ profileId, ...settings }) => { memoryService().configure(profileId, settings); return OK },
    'agentMemories.scope': ({ conversationId }) => memoryService().of(conversationId),
    'agentMemories.remember': ({ conversationId, ...input }) => memoryService().remember(conversationId, input),
    'agentMemories.forget': ({ conversationId, id }) => ({ ...OK, text: memoryService().forget(conversationId, id).text }),
    'agentMemories.note': ({ conversationId, profileId, ...input }) => memoryService().note(conversationId, profileId, input),
    'agentMemories.readHistory': ({ conversationId, ...read }) => { memoryService().readHistory(conversationId, read); return OK },
    'agentCalls.list': ({ id, read }, connection) => {
      // Reading on a phone observes progress; only the caller's own status tool consumes delivery.
      if (connection.mobile && read) throw new Rejection('mobile-not-allowed', 'a phone cannot consume a delegation result')
      return read ? profileService().read(id) : profileService().calls(id)
    },
    'agentCalls.targets': ({ id }) => profileService().targets(id),
    'conversations.mentionTargets': (options) => ({ agents: profileService().draftTargets(options.profileId), squads: teamCalls().draftTargets(options) }),
    'agentCalls.dispatch': ({ id, profileId, agent, modelProvider, model, effort, capability, instruction, ref, workspace, scope, permissionMode, serviceTier }) => {
      const target = profileId && !agent ? profileId : agent && !profileId ? { agent, modelProvider, model, effort, capability } : null
      if (!target) throw new Rejection('invalid-params', '请指定 profileId 或 agent 之一')
      return profileService().dispatch(id, target, instruction, ref, workspace, scope, permissionMode, capability, serviceTier)
    },
    'agentCalls.cancel': ({ id, callId }) => profileService().cancel(id, callId),
    'agentCalls.resumeCheck': ({ id, callId }) => profileService().resumeCheck(id, callId),
    'agentCalls.resume': ({ id, callId, note }) => profileService().resume(id, callId, note),
    'agentCalls.redirect': ({ id, callId, note }) => profileService().redirect(id, callId, note),
    'agentCalls.steer': async ({ id, callId, text }) => { await profileService().steer(id, callId, text); return OK },
    // One answer tool for both: a task call's question is answered as a member's is.
    'agentCalls.reply': ({ id, callId, questionId, answer, by }, connection) => {
      // A phone answers as the user, never as the caller's agent.
      if (connection.mobile && by && by !== 'user') throw new Rejection('mobile-not-allowed', 'a phone answers as the user')
      return taskCalls?.owns(callId)
        ? taskCalls.reply(id, callId, answer, by ?? 'user', questionId)
        : profileService().reply(id, callId, answer, by ?? 'user', questionId)
    },
    'conversations.askCaller': ({ id, text, options }) => !conversations.get(id).agentCallId && taskCalls?.ofConversation(id)
      ? taskCalls.ask(id, text, options)
      : profileService().ask(id, text, options),
    'squadCalls.targets': ({ id }) => teamCalls().targets(id),
    'squadCalls.dispatch': ({ id, squadId, instruction, ref, images, permissionMode }) => teamCalls().dispatch(id, squadId, instruction, ref, images, permissionMode),
    'squadCalls.list': ({ id, read }) => teamCalls().list(id, read),
    'squadCalls.cancel': ({ id, callId }) => teamCalls().cancel(id, callId),
    'taskCalls.dispatch': ({ id, ...input }) => handedOutTasks().dispatch(id, input),
    'taskCalls.list': ({ id, read }, connection) => {
      if (connection.mobile && read) throw new Rejection('mobile-not-allowed', 'a phone cannot consume a delegation result')
      return handedOutTasks().list(id, read)
    },
    'taskCalls.message': ({ id, callId, text, by }, connection) => {
      // A phone sends a task back from its acceptance card, in the user's words, and nothing else.
      if (connection.mobile && (by !== 'user' || handedOutTasks().list(id).find((call) => call.id === callId)?.state !== 'review')) {
        throw new Rejection('mobile-not-allowed', 'a phone sends a handed-out task back only at review, as the user')
      }
      return handedOutTasks().message(id, callId, text, by ?? 'caller')
    },
    'taskCalls.cancel': ({ id, callId }) => handedOutTasks().cancel(id, callId),
    'taskCalls.ofConversation': ({ id }) => handedOutTasks().ofConversation(id),
    'squads.list': () => squadService().list(),
    'squads.create': (fields) => squadService().create(fields),
    'squads.update': ({ id, ...fields }) => squadService().update(id, fields),
    'squads.archive': ({ id, archived }) => squadService().archive(id, archived),
    'squads.activeRuns': () => squadService().activeRuns(),
    'squads.runs': ({ id }) => squadService().runs(id),
    'squads.start': ({ id, squadId, plan, planFirst, permissionMode, allowBypass }) => squadService().start(id, allowBypass, { permissionMode }, squadId, plan, planFirst),
    'squads.control': ({ id, action }) => squadService().control(id, action),
    'squads.grantBypass': ({ id }) => squadService().grantBypass(id),
    'squads.setPermissionMode': ({ id, permissionMode }) => squadService().setPermissionMode(id, permissionMode),
    'squads.setMemberModel': ({ id, memberId, model, effort }) => squadService().setMemberModel(id, memberId, { model, effort }),
    'squads.retry': ({ id, workId }) => squadService().retry(id, workId),
    'squads.roster': ({ id }) => squadService().roster(id),
    'squads.dispatch': ({ id, memberId, instruction, capability, retryOf, splitOf, scope }) => squadService().dispatch(id, memberId, instruction, capability, retryOf, splitOf, scope),
    'squads.takeOver': ({ id, workId, reason }) => squadService().takeOver(id, workId, reason),
    'squads.finish': async ({ id, summary, acknowledgeFailures }) => { await squadService().finish(id, summary, acknowledgeFailures); return OK },
    'git.openProject': async ({ path }) => {
      const project = await git.openProject(path)
      projects.remember([project.project])
      return project
    },
    'git.status': (target) => git.status(target),
    'git.favorite': async ({ ref, favorite, ...target }) => { await git.favorite(target, ref, favorite); return OK },
    'git.history': ({ ref, offset, query, tips, ...target }) => git.history(target, ref, offset, query, tips),
    'git.detail': ({ sha, parent, ...target }) => git.detail(target, sha, parent),
    'git.containing': ({ sha, ...target }) => git.containing(target, sha),
    'git.diff': ({ base, sha, file, ...target }) => git.diff(target, base, sha, file),
    'git.compare': ({ ref, direct, ...target }) => git.compare(target, ref, direct),
    'git.execute': ({ action, ...target }) => git.execute(target, action),
    'git.outgoing': ({ remote, name, ...target }) => git.outgoing(target, remote, name),
    'git.commitMessage': async ({ model, ...target }) => {
      const { agent, dir } = git.writer(target)
      const context = await commitContext(dir)
      const conversationId = target.kind === 'conversation' ? target.id : target.kind === 'task' ? service.get(target.id).conversationId : null
      const answer = await quick.ask(agent, commitMessagePrompt(context), model, {
        kind: 'commitMessage', conversationId,
        baseline: () => conversationId ? conversations.costBaseline(conversationId) : EMPTY_BASELINE
      }, conversationId ? conversations.quickProvider(conversationId) : undefined)
      return { message: cleanCommitMessage(answer.text), model: answer.model }
    },
    'pets.list': ({ refresh }) => petLibrary().list(refresh),
    'pets.install': ({ id }) => petLibrary().install(id),
    'pets.cancel': ({ id }) => { petLibrary().cancel(id); return OK },
    'pets.remove': ({ id }) => petLibrary().remove(id),
    'pets.read': async ({ id }, connection) => {
      const resource = await petLibrary().read(id)
      if (isCodexPetResource(resource) && codexSpritesheetFile(resource.manifest) === 'spritesheet.png' && !connection.reads?.has(PET_PNG_READ)) {
        throw new Rejection('pet-client-upgrade-required', 'PNG pets require a newer Antumi client')
      }
      return resource
    },
    'pets.importLocal': ({ path, conflict, source }, connection) => petLibrary().importLocal(path, conflict, source, connection.reads?.has(PET_PNG_READ) ?? false),
    'pets.scanLocal': () => petLibrary().scanLocal(),
    'pets.communitySearch': (params) => petLibrary().communitySearch(params),
    'pets.communityPreview': async (params, connection) => {
      const preview = await petLibrary().communityPreview(params)
      if (preview.mimeType === 'image/png' && !connection.reads?.has(PET_PNG_READ)) {
        throw new Rejection('pet-client-upgrade-required', 'PNG pet previews require a newer Antumi client')
      }
      return preview
    },
    'pets.communityInstall': (params, connection) => petLibrary().communityInstall(params, connection.reads?.has(PET_PNG_READ) ?? false),
    'system.hello': ({ client, reads }, connection) => {
      connection.reads = new Set(reads ?? [])
      if (client?.kind === 'mobile') mobileService().authorize(connection, client.deviceId)
      // From here on the connection may only run that conversation's tools.
      if (client?.kind === 'channel-tools') {
        if (!conversations.get(client.conversationId).channel) throw new Rejection('channel-not-found', 'this conversation answers no channel')
        holdToChannelTools(connection, client.conversationId)
      }
      return hello()
    },
    'channels.list': ({ profileId }) => channelService().list(profileId),
    'channels.save': async (input) => {
      // Saving credentials can yield before the connection's profile references are on disk.
      savingChannels.add(input)
      try { return await channelService().save(input) }
      finally { savingChannels.delete(input) }
    },
    'channels.remove': ({ id }) => channelService().remove(id),
    'channels.requests': ({ channelId, before, limit }) => channelService().requests(channelId, before ?? null, limit),
    'channels.readiness': () => channelService().readiness(),
    'channels.toolCalls': ({ requestId }) => channelService().toolCalls(requestId),
    'channels.taskReports': ({ taskId }) => channelService().taskReports(taskId),
    'channels.taskFeedback': ({ taskId }) => channelService().taskFeedback(taskId),
    'channels.continueTask': ({ taskId }) => userTask(taskId, () => channelService().continueTask(taskId)),
    'channelTools.call': ({ conversationId, tool, arguments: args }, connection) => {
      // Only Antumi's MCP server for that conversation asks, never a client for another's.
      if (!ownsChannelTools(connection, conversationId)) throw new Rejection('channel-tools-only', 'only a channel conversation\'s own tools may call this')
      return channelService().callTool(conversationId, tool, args)
    },
    'channelTools.list': ({ conversationId }, connection) => {
      if (!ownsChannelTools(connection, conversationId)) throw new Rejection('channel-tools-only', 'only a channel conversation\'s own tools may list these')
      return channelService().toolSpecs(conversationId)
    },
    'wechatRemote.status': (_, connection) => {
      const status = wechatService().status()
      connection.watchingWechat = true
      return status
    },
    'wechatRemote.beginPairing': () => wechatService().beginPairing(),
    'wechatRemote.cancelPairing': ({ id }) => wechatService().cancelPairing(id),
    'wechatRemote.submitPin': ({ id, pin }) => wechatService().submitPin(id, pin),
    'wechatRemote.confirmPairing': ({ id, conversationId }) => wechatService().confirmPairing(id, conversationId),
    'wechatRemote.bindConversation': ({ conversationId, retainAllowed }) => wechatService().bindConversation(conversationId, retainAllowed),
    'wechatRemote.setConversationAccess': ({ conversationId, allowed }) => wechatService().setConversationAccess(conversationId, allowed),
    'wechatRemote.bindAgent': ({ profileId, retainAllowed }) => { profileService(); return wechatService().bindAgent(profileId, retainAllowed) },
    'wechatRemote.setAgentAccess': ({ profileId, allowed }) => { profileService(); return wechatService().setAgentAccess(profileId, allowed) },
    'wechatRemote.setNotification': ({ kind, enabled }) => wechatService().setNotification(kind, enabled),
    'wechatRemote.setEnabled': ({ enabled }) => wechatService().setEnabled(enabled),
    'wechatRemote.remove': () => wechatService().remove(),
    'mobile.status': () => mobileService().status(),
    'mobile.setEnabled': ({ enabled }) => mobileService().setEnabled(enabled),
    'mobile.setPort': ({ port }) => mobileService().setPort(port),
    'mobile.setPushUrl': ({ url }) => mobileService().setPushUrl(url),
    'mobile.setProjectRoot': ({ path }) => mobileService().setProjectRoot(path),
    'mobile.projectFolders': ({ path }) => mobileService().projectFolders(path),
    'mobile.setExtraHosts': ({ hosts }) => mobileService().setExtraHosts(hosts),
    'mobile.setRelay': ({ server, port, bandwidth }) => mobileService().setRelay(server, port, bandwidth ?? null),
    'mobile.removeRelay': () => mobileService().removeRelay(),
    'mobile.relaySetup': () => mobileService().relaySetup(),
    'mobile.setBridge': ({ address, token, code }) => mobileService().setBridge(address, { ...(token ? { token } : {}), ...(code ? { code } : {}) }),
    'mobile.removeBridge': () => mobileService().removeBridge(),
    'mobile.setBridgeNodes': ({ enabled }) => mobileService().setBridgeNodes(enabled),
    'mobile.bridgeInstallScript': () => mobileService().bridgeInstallScript(),
    'mobile.beginPairing': () => mobileService().beginPairing(),
    'mobile.cancelPairing': () => mobileService().cancelPairing(),
    'mobile.confirmPairing': ({ pairingId, access }) => mobileService().confirmPairing(pairingId, access),
    'mobile.setAccess': ({ deviceId, access }) => mobileService().setAccess(deviceId, access),
    'mobile.revoke': ({ deviceId }, connection) => mobileService().revoke(deviceId, connection),
    'mobile.pushKey': (_params, connection) => mobileService().pushKey(connection),
    'mobile.setPush': ({ subscription }, connection) => { mobileService().setPush(connection, subscription); return OK },
    'mobile.setOfflineAlerts': (preferences, connection) => mobileService().setOfflineAlerts(connection, preferences),
    'mobile.chatDefaults': () => {
      const current = chatSettings.current()
      return { defaultPermissionMode: current.defaultPermissionMode, projectColors: current.projectColors, disabledAgents: current.disabledAgents }
    },
    'files.resolve': ({ conversationId, roots, path }) => files.resolve(fileScope(conversationId, roots), path),
    'files.read': ({ conversationId, roots, path }) => files.read(fileScope(conversationId, roots), path),
    'visualizations.read': ({ conversationId, stageId, path }) => {
      const roots = previewProjects(conversationId)
      const stage = conversations.stages(conversationId).find((each) => each.id === stageId)
      if (!stage || agentDescriptor(stage.agent).inlineVisualizations !== 'codex') throw new Rejection('visualization-unsupported')
      return readCodexVisualization(codexScope(stage, roots), path, [conversations.previewRoot(conversationId)], previews.granted(conversationId, path))
    },
    'previews.directory': async ({ conversationId }) => ({ path: await conversations.previewDirectory(conversationId) }),
    'previews.check': ({ conversationId, path }) => previews.check(conversationId, path),
    'previews.grant': async ({ conversationId, path }) => { await previews.grant(conversationId, path); return OK },
    'previews.read': async ({ conversationId, path, resource }) => {
      const bytes = await previews.read(conversationId, path, resource)
      return bytes ? { data: bytes.toString('base64') } : null
    },
    'files.list': ({ conversationId, roots, path }) => files.list(fileScope(conversationId, roots), path),
    'files.write': ({ conversationId, roots, path, text, expectedMtimeMs }) => files.write(fileScope(conversationId, roots), path, text, expectedMtimeMs),
    'system.awakeStatus': () => awake.status(),
    'system.setAwakeMode': ({ mode }) => awake.setMode(mode),
    'system.agentProxyStatus': ({ refresh }) => { if (!agentProxy) throw new Rejection('agent-proxy-unavailable'); return agentProxy.status(refresh) },
    'system.testAgentProxy': (params) => { if (!agentProxy) throw new Rejection('agent-proxy-unavailable'); return agentProxy.test(params) },
    'system.chatSettings': () => chatSettings.current(),
    'system.setChatSettings': (patch) => chatSettings.update(patch),
    'knowledge.vaults': () => readObsidianVaults(),
    'knowledge.inspect': ({ path }) => inspectKnowledgeFolder(path),
    'skills.list': () => [...skillsLibrary().list()],
    'skills.recommended': () => [...skillsLibrary().recommended()],
    'skills.local': () => localSkillFolders(),
    'skills.search': ({ query }) => { skillsLibrary(); return searchSkills(query) },
    'skills.install': ({ url }) => skillsLibrary().install(url),
    'skills.importFolder': ({ path }) => skillsLibrary().importFolder(path),
    'skills.setActivation': ({ id, activation }) => skillsLibrary().setActivation(id, activation),
    'skills.readme': async ({ id }) => ({ text: await skillsLibrary().readme(id) }),
    'skills.checkUpdate': ({ id }) => skillsLibrary().checkUpdate(id),
    'skills.update': ({ id, commit, allowUnavailable }) => skillsLibrary().update(id, commit, allowUnavailable),
    'skills.rollback': ({ id }) => skillsLibrary().rollback(id),
    'skills.remove': async ({ id }) => { await skillsLibrary().remove(id); return OK },
    'mcpServers.list': () => [...mcpServerStore().list()],
    'mcpServers.save': (input) => mcpServerStore().save(input),
    'mcpServers.setEnabled': ({ name, enabled }) => mcpServerStore().setEnabled(name, enabled),
    'mcpServers.remove': async ({ name }) => { await mcpServerStore().remove(name); return OK },
    'mcpServers.probe': ({ name }) => mcpServerStore().probe(name),
    'mcpServers.importable': () => mcpServerStore().importable(),
    'mcpServers.import': ({ items, agents }) => mcpServerStore().import(items, agents),
    'sessionImports.list': async () => ({ sessions: await imports().list(), warnings: imports().diagnostics() }),
    'sessionImports.import': async ({ sessions }) => ({ conversations: await imports().import(sessions) }),
    'modelProviders.previewCcSwitch': ({ directory }) => ccSwitchImporter().preview(directory),
    'modelProviders.importCcSwitch': ({ token, ids }) => ccSwitchImporter().import(token, ids),
    'modelProviders.list': () => modelProviderStore().list(),
    'modelProviders.save': (input) => modelProviderStore().save(input),
    'modelProviders.remove': async ({ id }) => { await modelProviderStore().remove(id); return OK },
    'modelProviders.probe': ({ id }) => modelProviderStore().probe(id),
    'modelProviders.fetchModels': (query) => modelProviderStore().fetchModels(query),
    'config.export': ({ categories }) => transferService().export(categories),
    'config.previewImport': ({ content, pathMappings }) => transferService().preview(content, { pathMappings }),
    'config.import': (request) => transferService().import(request),
    'modelProviders.refreshQuota': ({ id }) => modelProviderStore().refreshQuota(id),
    'accounts.list': () => accountStore().list(),
    'accounts.add': ({ agent, label, key, site, browserEdition }) => accountStore().add(agent, label, key, site, browserEdition),
    'accounts.setKey': ({ agent, id, key }) => accountStore().setKey(agent, id, key),
    'accounts.setCredits': ({ agent, id, credits }) => accountStore().setCredits(agent, id, credits),
    'workbuddy.imageModels': ({ conversationId }) => drawing.models(conversationId),
    'workbuddy.drawImage': (request) => drawing.draw(request),
    'workbuddy.plugins': async () => ({ plugins: await workbuddyPluginStore().list() }),
    'workbuddy.installPlugin': ({ id }) => workbuddyPluginStore().install(id),
    'workbuddy.uninstallPlugin': async ({ id }) => { await workbuddyPluginStore().uninstall(id); return OK },
    'workbuddy.videoModels': ({ conversationId }) => filming.models(conversationId),
    'workbuddy.startVideo': (request) => filming.start(request),
    'workbuddy.followVideo': (request) => filming.follow(request),
    'accounts.beginBrowserSignIn': ({ agent, id }) => accountStore().beginBrowserSignIn(agent, id),
    'accounts.browserSignInState': async ({ agent, id }) => accountStore().browserSignInState(agent, id),
    'accounts.clearCredits': ({ agent, id }) => accountStore().clearCredits(agent, id),
    'accounts.setCheckin': ({ agent, id, checkin }) => accountStore().setCheckin(agent, id, checkin),
    'accounts.setCheckinEnabled': ({ agent, enabled }) => accountStore().setCheckinEnabled(agent, enabled),
    'accounts.checkinStatus': ({ agent, id }) => accountStore().checkinStatus(agent, id),
    'accounts.claimCheckin': async ({ agent, id }) => {
      const result = await accountStore().claimCheckin(agent, id)
      // Refresh the balance before replying so both readings update together.
      if (result.outcome === 'claimed' || result.outcome === 'already-claimed') await usage.readAccount(agent, id)
      return result
    },
    'accounts.login': ({ agent, id }) => accountStore().login(agent, id),
    'accounts.signInLink': async ({ agent, id }) => {
      const terminal = accountStore().loginTerminal(agent, id)
      return { url: terminal ? await terminals.firstWebAddress(terminal) : null }
    },
    'accounts.rename': ({ agent, id, label }) => accountStore().rename(agent, id, label),
    'accounts.remove': async ({ agent, id }) => { await accountStore().remove(agent, id); return OK },
    'accounts.activate': async ({ agent, id }) => {
      const accounts = await accountStore().activate(agent, id)
      conversations.invalidateCli(agent)
      return accounts
    },
    'accounts.setAutoSwitch': ({ autoSwitch }) => accountStore().setAutoSwitch(autoSwitch),
    'debug.wire': ({ id, stageId, before }) => {
      const known = new Map(conversations.stages(id).map((stage) => [stage.id, stage]))
      const stages = wire.stages(id)
        .map((found) => {
          const stage = known.get(found.stageId)
          return {
            stageId: found.stageId,
            agent: stage?.agent ?? null,
            startedAt: stage?.startedAt ?? found.createdAt,
            endedAt: stage ? stage.endedAt : null,
            bytes: found.bytes,
            file: wire.file(id, found.stageId)
          }
        })
        .sort((a, b) => b.startedAt - a.startedAt)
      const shown = stages.find((stage) => stage.stageId === stageId) ?? stages[0]
      if (!shown) return { stages, stageId: null, entries: [], before: null }
      return { stages, stageId: shown.stageId, ...wire.page(id, shown.stageId, before) }
    },
    'debug.watchWire': ({ id }, connection) => {
      conversations.get(id)
      connection.wiring.add(id)
      return OK
    },
    'debug.unwatchWire': ({ id }, connection) => { connection.wiring.delete(id); return OK },
    'debug.wireUsage': () => wire.usage(),
    'debug.clearWire': () => wire.clear(),
    'system.agentCliStatus': ({ agent, refresh }) => maintenance().list(agent, refresh),
    'system.upgradeAgentCli': ({ agent }) => maintenance().upgrade(agent),
    'system.cancelAgentCliUpgrade': ({ agent }) => maintenance().cancel(agent),
    'system.environment': ({ refresh }) => environment.check(refresh ?? false),
    'system.installAgentCli': ({ agent }) => cliInstaller.install(agent),
    'tasks.list': ({ status }, connection) => service.list(status).filter((task) => readsTask(connection, task)),
    'tasks.get': ({ id }, connection) => {
      const task = service.get(id)
      if (!readsTask(connection, task)) throw new Rejection('agent-client-unsupported', '请更新客户端后查看此任务')
      return task
    },
    'tasks.create': (params, connection) => {
      // A squad is set up on the computer, with the agent profiles it runs.
      if (connection.mobile && params.squadId) throw new Rejection('mobile-not-allowed', 'squads are set up on the computer')
      requireRecentForPhone(connection, params.repos ?? [])
      return service.createTask(params)
    },
    'tasks.update': (params) => userTask(params.id, () => service.update(params)),
    'tasks.startOptions': ({ id }) => service.startOptions(id),
    'tasks.move': ({ id, status }) => userActs.move(id, status),
    'tasks.redo': ({ id, reason }) => userTask(id, () => service.redo(id, reason)),
    'tasks.cancel': ({ id, reason }) => userTask(id, () => service.cancel(id, reason)),
    'tasks.reopen': ({ id }) => userTask(id, () => service.reopen(id)),
    'tasks.start': ({ id, allowBypass, ...options }) => userActs.start(id, allowBypass, options),
    // Going on by hand in a task's chat is the user acting there, as in a free conversation.
    'tasks.resumeChat': ({ id, allowBypass }, connection) => resumeTaskChat(id, allowBypass, Boolean(connection.mobile)),
    'tasks.submit': ({ id }) => userTask(id, () => service.submitChecked(id)),
    'tasks.handoff': ({ id, agent, note, allowBypass, permissionMode, model, effort, references, images, modelProvider }) => service.handoff(id, agent, note, allowBypass, { permissionMode, model, effort, references, images, modelProvider }),
    'tasks.savePlan': ({ id, stageId, requestId }) => service.savePlan(id, stageId, requestId),
    'tasks.saveCheckpoint': ({ id, summary, nextSteps }) => service.saveCheckpoint(id, { summary, nextSteps }),
    'tasks.continueFromCheckpoint': ({ id }) => userTask(id, () => service.continueFromCheckpoint(id)),
    'tasks.delete': async ({ id }) => {
      await service.delete(id)
      return OK
    },
    'tasks.addImages': ({ id, images }) => service.addImages(id, images),
    'tasks.updateImage': ({ id, attachmentId, name }) => service.updateImage(id, attachmentId, name),
    'tasks.removeImage': ({ id, attachmentId }) => service.removeImage(id, attachmentId),
    'tasks.branches': ({ id }) => service.branches(id),
    'tasks.changes': ({ id }) => service.changes(id),
    'tasks.diff': ({ id, repo, file }) => service.diff(id, repo, file),
    'conversations.list': ({ includeTasks, includeSquads, includeDelegates, includeWaitingMembers }, connection) =>
      conversations.list(includeTasks, includeSquads, includeDelegates, includeWaitingMembers).filter((chat) => readsAgent(connection, chat.agent)),
    'conversations.get': ({ id }) => conversations.get(id),
    'conversations.startReport': ({ id }) => conversations.startReport(id),
    'conversations.configuration': ({ id }) => conversations.configuration(id),
    'conversations.ownsProcess': async ({ id, pid }, connection) => {
      if (connection.channelTools && !ownsChannelTools(connection, id)) throw new Rejection('channel-tools-only', 'only a channel conversation\'s own tools may ask this')
      const stageId = conversations.stages(id).findLast((stage) => stage.endedAt === null)?.id
      return { owns: await conversationOwnsProcess((params) => sessions.request('processUnder', params), id, pid, stageId) }
    },
    'conversations.helper': ({ id }) => conversations.helper(id),
    'conversations.create': async ({ agent, projectPaths, worktree, branch, allowBypass, permissionMode, model, effort, serviceTier, deferStart, deferWorkspace, helperOf, helperContext, modelProvider, profileId, account, codingRulesDisabled, codingRuleIds }, connection) => {
      if (connection.mobile && (helperOf || profileId)) throw new Rejection('mobile-project-not-recent', 'pick a recent project')
      if (connection.mobile) {
        const recent = projects.recent()
        projectPaths = await Promise.all(projectPaths.map((folder) => phoneProject(folder, recent)))
      }
      const profile = profileId ? profileService().get(profileId) : undefined
      if (profile && (profile.agent !== agent || helperOf)) throw new Rejection('invalid-params', '智能体配置与会话不匹配')
      // A start that picks no mode takes the one the user holds the agent to; allowing everything
      // there is theirs, given on the agent, so the start need not say it may.
      const held = profile && permissionMode === undefined ? await profileService().heldMode(profile) : null
      // One that only reads is told so rather than fenced: the mode picked goes, by default its
      // agent's read-only one where it has one, as the composer offers first.
      const reading = profile?.capability === 'readOnly' && agentSupportsReadOnly(agent) ? agentDescriptor(agent).readOnlyMode : undefined
      return conversations.create(agent, projectPaths, held === 'bypass' || held === 'danger-full-access' ? true : allowBypass, { permissionMode: permissionMode ?? held ?? reading,
        model: model ?? profile?.model ?? undefined, effort: effort ?? (model && model !== profile?.model ? undefined : profile?.effort ?? undefined), worktree, branch, deferStart, deferWorkspace, helperOf, helperContext: helperOf ? helperContext : undefined,
        codingRulesDisabled: codingRulesDisabled ? true : undefined,
        codingRuleIds: codingRuleIds ?? undefined,
        modelProvider: profile?.modelProvider ?? modelProvider, profile, ...(account ? { account } : {}), ...(serviceTier ? { serviceTier } : {}) })
    },
    'conversations.chatCatalog': ({ agent, modelProvider, refresh, account }, connection) => conversations.chatCatalog(agent, modelProvider, !connection.mobile && refresh, connection.mobile ? undefined : account),
    'conversations.chatCatalogProblem': ({ agent }) => conversations.chatCatalogProblem(agent),
    'conversations.chatCommands': (params) => {
      if ('id' in params) {
        const conversation = conversations.get(params.id)
        if (conversation.taskId || conversation.discussionId || isLocked(conversation) || conversation.archivedAt != null) return null
        return conversations.chatCommands(conversation.agent, conversation.projectPaths, {
          cwd: conversation.workspacePath, profile: conversation.profile ?? undefined,
          account: conversation.chatOptions?.account ?? undefined, modelProvider: conversation.modelProvider ?? undefined
        })
      }
      const profile = params.profileId ? profileService().get(params.profileId) : undefined
      if (profile && profile.agent !== params.agent) throw new Rejection('invalid-params', '智能体配置与会话不匹配')
      return conversations.chatCommands(params.agent, params.projectPaths, { ...params, profile })
    },
    'conversations.translate': ({ id, text, to, model }) => translations.translate(conversations.get(id).agent, text, to, model, { kind: 'translation', conversationId: id, baseline: () => conversations.costBaseline(id) }, conversations.quickProvider(id)),
    'conversations.setAdditionalProjects': ({ id, projectPaths }) => conversations.setAdditionalProjects(id, projectPaths),
    'conversations.addProject': ({ id, projectPath }) => conversations.addProject(id, projectPath),
    'conversations.moveToProject': ({ id, projectPath }) => conversations.moveToProject(id, projectPath),
    'conversations.rename': ({ id, title }) => { notChannel(id); return conversations.rename(id, title) },
    'conversations.setPinned': ({ id, pinned }) => { notChannel(id); return conversations.setPinned(id, pinned) },
    'todos.list': ({ id }) => todosOf(id).list(id),
    'todos.open': () => {
      if (!todos) throw new Rejection('todos-unavailable')
      return todos.open()
    },
    'todos.routineOpen': ({ id }) => {
      const store = todosOf(id)
      const { routineId } = conversations.get(id)
      if (!routineId) return []
      return store.openInRoutine(id, routineId, (other) => { try { return conversations.get(other).routineId ?? null } catch { return null } })
    },
    'todos.add': ({ id, ...group }) => todosOf(id).add(id, group),
    'todos.check': ({ id, groupId, itemId, done }) => todosOf(id).check(id, groupId, itemId, done),
    'todos.checkMany': ({ items, done }) => {
      if (!todos) throw new Rejection('todos-unavailable')
      const valid: typeof items = []
      const failed: Array<{ conversationId: string; groupId: string; itemId: string; reason: string }> = []
      const known = new Map<string, boolean>()
      for (const item of items) {
        let exists = known.get(item.conversationId)
        if (exists === undefined) {
          try {
            conversations.get(item.conversationId)
            exists = true
          } catch {
            exists = false
          }
          known.set(item.conversationId, exists)
        }
        if (exists) valid.push(item)
        else failed.push({ ...item, reason: 'conversation-not-found' })
      }
      return { failed: [...failed, ...(valid.length > 0 ? todos.checkMany(valid, done) : [])] }
    },
    'todos.edit': ({ id, groupId, itemId, text }) => todosOf(id).edit(id, groupId, itemId, text),
    'todos.remove': ({ id, groupId, itemId }) => todosOf(id).remove(id, groupId, itemId),
    'taskBriefs.get': ({ id }) => {
      const { scopeId, key } = briefOf(id)
      return conversations.briefSnapshot(scopeId, key)
    },
    'taskBriefs.plan': ({ id, items }) => {
      const { scopeId, key } = briefOf(id)
      return conversations.planTaskBrief(scopeId, key, items)
    },
    'taskBriefs.check': ({ id, item, done, note }) => {
      const { scopeId, key } = briefOf(id)
      return conversations.checkTaskBrief(scopeId, key, {
        ...(item !== undefined ? { item } : {}),
        ...(done !== undefined ? { done } : {}),
        ...(note !== undefined ? { note } : {})
      })
    },
    'conversations.setArchived': ({ id, archived }) => { notChannel(id); return conversations.setArchived(id, archived) },
    'conversations.continue': ({ id, allowBypass, skipProjectSetup }) => continueAsUser(id, allowBypass, skipProjectSetup),
    'conversations.handoff': ({ id, agent, note, stopRunning, allowBypass, permissionMode, model, effort, references, images, modelProvider }) => { sources.automatic?.takeover(id); return conversations.handoff(id, agent, note, stopRunning, allowBypass, { permissionMode, model, effort, references, images, modelProvider }) },
    'conversations.fork': ({ id, stageId, itemId }) => conversations.fork(id, stageId, itemId),
    'conversations.rewindCheck': ({ id, stageId, itemId }) => conversations.rewindCheck(id, stageId, itemId),
    'conversations.rewind': ({ id, stageId, itemId, text, images, references, restoreFiles }) => {
      notChannel(id)
      return userSent(id, async () => {
        profiles?.guardUser(id, true)
        squads?.guardUser(id, true)
        // Sent again in its place, the edited message gets fresh context as a new one does.
        const addition = await promptContext?.prepare(id, text, undefined, references)
        const sent = addition ? withPromptAddition(text, references, addition) : { text, references }
        const result = await conversations.rewind(id, stageId, itemId, sent.text, images, sent.references, restoreFiles)
        reviews?.userSaid(id, text)
        return result
      })
    },
    // A mode the user picks is theirs to answer for: a run nobody watched stops answering for them.
    'conversations.setModelProvider': ({ id, modelProvider }) => { notChannel(id); profiles?.guardUser(id, true); squads?.guardUser(id, true); return conversations.setModelProvider(id, modelProvider) },
    'conversations.setAccount': ({ id, account }) => { notChannel(id); profiles?.guardUser(id, true); squads?.guardUser(id, true); return conversations.setAccount(id, account) },
    'conversations.setOption': async ({ id, option, value }) => {
      notChannel(id); profiles?.guardUser(id, true)
      // A team member's mode is the user's to adjust for the rest of its run; the rest stays the team's.
      const member = option === 'permissionMode' && squads && conversations.get(id).squadRunId
      if (!member) squads?.guardUser(id, true)
      if (option === 'permissionMode') conversations.attend(id)
      if (member) await squads.setMemberMode(id, value)
      else await conversations.setOption(id, option, value)
      return OK
    },
    'conversations.send': (params, connection) => {
      const check = () => {
        const { taskId } = conversations.get(params.id)
        if (taskId && service.isLaunching(taskId) && service.get(taskId).sourceInvestigationConversationId === params.id) {
          throw new Rejection('run-in-progress')
        }
        if (connection.mobile) taskChatReadyForPhone(params.id)
      }
      check()
      // Where a person's message from a client enters (and conversations.rewind, an edited one sent
      // again): plugins may add context to it here, and nowhere a plugin, routine, channel,
      // delegation or queue sends from.
      const adding = promptContext?.prepare(params.id, params.text, params.ref, params.references)
      if (!adding) return sendUserMessage(params, check)
      return adding.then((addition) => sendUserMessage(params, check, addition ?? undefined))
    },
    'conversations.moveQueued': ({ id, ref, direction }) => { notChannel(id); conversations.moveQueued(id, ref, direction); return OK },
    'conversations.cancelQueued': ({ id, ref, requireQueued }) => { notChannel(id); conversations.cancelQueued(id, ref, requireQueued); return OK },
    'conversations.sendQueued': ({ id, ref, now }, connection) => {
      notChannel(id)
      if (connection.mobile) {
        taskChatReadyForPhone(id)
        profiles?.guardUser(id, true)
        squads?.guardUser(id, true)
      }
      return userSent(id, async () => { await conversations.sendQueued(id, ref, now); return OK })
    },
    'conversations.setUsageLimitAutoContinue': ({ id, stageId, itemId, autoContinue }) => { notChannel(id);
      if (autoContinue) sources.automatic?.takeover(id)
      limits.setAutoContinue(id, stageId, itemId, autoContinue)
      return OK
    },
    'conversations.retryUsageLimit': async ({ id, stageId, itemId }) => { notChannel(id); await limits.retry(id, stageId, itemId); sources.automatic?.answered(id); return OK },
    'conversations.retryTurn': async ({ id, stageId, itemId, syncOnly }) => {
      guardChatChanges(id)
      const { taskId } = conversations.get(id)
      if (syncOnly) {
        await conversations.retryTurn(id, stageId, itemId, undefined, true)
        return OK
      }
      if (taskId) service.checkResumeChat(taskId, id)
      await userActed(id, () => conversations.retryTurn(id, stageId, itemId, taskId ? {
        resume: () => {
          service.checkResumeChat(taskId, id)
          return service.resumeChat(taskId, undefined, true)
        },
        checkSend: () => service.checkChatSend(taskId, conversations.get(id))
      } : undefined))
      sources.automatic?.answered(id)
      return OK
    },
    'conversations.resolveDelegationDelivery': async ({ id, batchId, action }) => { notChannel(id); await conversations.resolveDelegationDelivery(id, batchId, action); return OK },
    'conversations.interrupt': ({ id, settle, sessionId, interruptTurnKey }) => interruptUserTurn(id, undefined, settle, sessionId && interruptTurnKey ? { sessionId, interruptTurnKey } : undefined),
    'conversations.stopInterruptedTurn': async ({ id, sessionId, interruptTurnKey }) => {
      const current = () => conversations.matchesInterruptTurn(id, sessionId, interruptTurnKey)
      if (!current()) return conversations.get(id)
      // A call the turn handed out after the interrupt would come back and wake the stopped agent.
      await profiles?.cancelForParent(id, current)
      if (!current()) return conversations.get(id)
      // No await between matching the turn and stop() reserving its owned session.
      const stopped = await userActed(id, () => conversations.stop(id))
      sources.automatic?.takeover(id, 'user-stopped')
      return stopped
    },
    'conversations.stopBackground': async ({ id, itemId }) => { notChannel(id); await conversations.stopBackground(id, itemId); return OK },
    'conversations.respond': ({ id, requestId, ...answer }) => respondAsUser(id, requestId, answer),
    // Read after subscribing, so an item that changes in between reaches the client either way.
    'conversations.watchChat': ({ id, limit, delivery }, connection) => {
      connection.watching.add(id)
      const result = page(id, undefined, limit, connection)
      return delivery ? { ...result, deliveryStatus: conversations.sendDeliveryStatus(id, delivery.ref, delivery.attempt) } : result
    },
    'conversations.unwatchChat': ({ id }, connection) => { connection.watching.delete(id); return OK },
    'conversations.chatItems': ({ id, before, beforeItem, limit }, connection) => page(id, before, limit, connection, beforeItem),
    // Any idle time will do: Infinity is past every agent's last activity.
    'conversations.releaseIdle': async () => ({ released: await conversations.releaseIdle(Infinity) }),
    'conversations.stop': async ({ id }) => {
      const stopped = await userActed(id, async () => {
        const child = conversations.get(id)
        if (child.agentCallId && child.parentConversationId) { await profiles?.cancel(child.parentConversationId, child.agentCallId); return conversations.get(id) }
        await profiles?.cancelForParent(id)
        const run = squads?.roster(id)
        if (run?.leaderConversationId === id && run.state === 'running') await squads?.control(run.id, 'stop')
        return conversations.stop(id)
      })
      sources.automatic?.takeover(id, 'user-stopped')
      return stopped
    },
    'conversations.delete': async ({ id }) => { if (service.taskForInvestigation(id)) throw new Rejection('task-conversation', '请从关联任务管理这条会话'); profiles?.guardUser(id, true); await profiles?.cancelForParent(id); squads?.guardUser(id, true); await conversations.delete(id); return OK },
    'conversations.retireImpact': ({ ids }) => {
      const delegates = conversations.delegatesOf(ids)
      const callers = [...ids, ...delegates]
      const owners = new Set(callers)
      const sum = (count: (id: string) => number) => callers.reduce((total, id) => total + count(id), 0)
      return {
        delegates,
        runningDelegates: sum((id) => profiles?.summary(id)?.open ?? 0),
        dispatched: sum((id) => (taskCalls?.summary(id).open ?? 0) + (squadCalls?.summary(id).open ?? 0)),
        terminals: terminals.list().filter((terminal) => terminal.conversationId != null && owners.has(terminal.conversationId) && !terminal.exited).length
      }
    },
    'conversations.messages': ({ id }) => conversations.messages(id),
    'conversations.stages': ({ id }) => conversations.stages(id),
    'conversations.branches': ({ id }) => conversations.branches(id),
    'conversations.branchOptions': ({ id }) => conversations.branchOptions(id),
    'projects.branches': async ({ path }, connection) => {
      return conversations.projectBranchOptions(connection.mobile ? await phoneProject(path, projects.recent()) : path)
    },
    'conversations.switchBranch': async ({ id, project, ref }) => { await git.execute({ kind: 'conversation', id, project }, { kind: 'switch', ref }); return conversations.get(id) },
    'conversations.createBranch': async ({ id, project, name }) => { await git.execute({ kind: 'conversation', id, project }, { kind: 'create', name, ref: 'HEAD', checkout: true }); return conversations.get(id) },
    'conversations.commitPush': async ({ id, project, message }) => { const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'commit', message, push: true }); return { commit: result.commit ?? '', branch: result.branch ?? '', upstream: result.upstream ?? '' } },
    'conversations.commit': async ({ id, project, message }) => { const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'commit', message, push: false }); return { commit: result.commit ?? '', branch: result.branch ?? '' } },
    'conversations.push': async ({ id, project }) => { const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'push' }); return { branch: result.branch ?? '', upstream: result.upstream ?? '' } },
    'conversations.search': ({ query, includeTasks, includeDelegates }) => conversations.search(query, includeTasks, includeDelegates),
    'conversations.changes': ({ id }) => conversations.changes(id),
    'conversations.diff': ({ id, project, file }) => conversations.diff(id, project, file),
    // The agent's side: its MCP server is launched for one conversation and names it here. The
    // token in core.json already grants everything, so this scopes correctness, not trust.
    'browser.tabs': ({ conversationId }) => browser.agentTabs(conversationId),
    'browser.open': ({ conversationId, url, viewport }) => browser.open(conversationId, url, viewport),
    'browser.navigate': ({ conversationId, tabId, to, viewport }) => browser.navigate(conversationId, tabId, to, viewport),
    'browser.setViewport': ({ conversationId, tabId, viewport }) => browser.setViewport(conversationId, tabId, viewport),
    'browser.snapshot': ({ conversationId, tabId }) => browser.snapshot(conversationId, tabId),
    'browser.screenshot': ({ conversationId, tabId, ...options }) => browser.screenshot(conversationId, tabId, options),
    'browser.click': ({ conversationId, tabId, ...params }) => browser.click(conversationId, tabId, params),
    'browser.type': ({ conversationId, tabId, ...params }) => browser.type(conversationId, tabId, params),
    'browser.press': ({ conversationId, tabId, ...params }) => browser.press(conversationId, tabId, params),
    'browser.hover': ({ conversationId, tabId, ...params }) => browser.hover(conversationId, tabId, params),
    'browser.scroll': ({ conversationId, tabId, ...params }) => browser.scroll(conversationId, tabId, params),
    'browser.select': ({ conversationId, tabId, ...params }) => browser.select(conversationId, tabId, params),
    'browser.wait': ({ conversationId, tabId, ...params }) => browser.wait(conversationId, tabId, params),
    'browser.console': ({ conversationId, tabId, sinceNavigation, requestId }) => browser.console(conversationId, tabId, sinceNavigation ?? false, requestId),
    'browser.upload': ({ conversationId, tabId, ref, files }) => browser.upload(conversationId, tabId, ref, files),
    'browser.downloads': ({ conversationId, tabId }, connection) => browser.downloads(connection, conversationId, tabId),
    'browser.downloadAction': async ({ id, action }, connection) => { await browser.downloadAction(connection, id, action); return OK },
    'browser.close': async ({ conversationId, tabId }) => {
      await browser.close(conversationId, tabId)
      return OK
    },
    // The user's side.
    'browser.status': () => browser.status(),
    'browser.watch': ({ conversationId }, connection) => browser.watch(connection, conversationId),
    'browser.unwatch': ({ conversationId }, connection) => {
      browser.unwatch(connection, conversationId)
      return OK
    },
    'browser.watchAll': (_params, connection) => browser.watchAll(connection),
    'browser.unwatchAll': (_params, connection) => {
      browser.unwatchAll(connection)
      return OK
    },
    'browser.userNavigate': ({ tabId, to }, connection) => browser.userNavigate(connection, tabId, to),
    'browser.userViewport': ({ tabId, viewport }, connection) => browser.userViewport(connection, tabId, viewport),
    'browser.newTab': ({ conversationId, url }, connection) => browser.newTab(connection, conversationId ?? null, url),
    'browser.closeTab': async ({ tabId }, connection) => {
      await browser.closeTab(connection, tabId)
      return OK
    },
    'browser.handBack': ({ tabId }, connection) => {
      browser.handBack(connection, tabId)
      return OK
    },
    'browser.userScreenshot': ({ tabId }, connection) => browser.userScreenshot(connection, tabId),
    'browser.shareTab': ({ tabId, conversationId }, connection) => {
      if (conversationId) {
        const target = conversations.get(conversationId)
        if (target.archivedAt != null) throw new Rejection('conversation-archived', '请先恢复会话再共享标签页')
      }
      return browser.shareTab(connection, tabId, conversationId)
    },
    'browser.capture': ({ tabId, mode, accent }, connection) => browser.capture(connection, tabId, mode, accent),
    'browser.cancelCapture': async ({ tabId }, connection) => { await browser.cancelCapture(connection, tabId); return OK },
    'browser.devtools': async ({ tabId }, connection) => { await browser.devtools(connection, tabId); return OK },
    'browser.userConsole': ({ tabId, requestId }, connection) => browser.userConsole(connection, tabId, requestId),
    'attachments.begin': ({ size }, connection) => ({ uploadId: attachments.uploads.begin(connection, size) }),
    'attachments.append': ({ uploadId, offset, data }, connection) => {
      attachments.uploads.append(connection, uploadId, offset, data)
      return OK
    },
    'attachments.commit': ({ uploadId }, connection) => attachments.uploads.commit(connection, uploadId),
    'attachments.commitFile': async ({ uploadId, conversationId, name }, connection) => {
      conversations.get(conversationId)
      return attachments.uploads.commitFile(connection, uploadId, conversationId, name)
    },
    'attachments.commitText': async ({ uploadId, conversationId }, connection) => {
      conversations.get(conversationId)
      return { path: await attachments.uploads.commitText(connection, uploadId, conversationId) }
    },
    'attachments.commitDiscussionText': ({ uploadId, name }, connection) => attachments.uploads.commitDiscussionText(connection, uploadId, name),
    'attachments.stat': async ({ id }) => {
      const info = await attachments.store.info(id)
      if (!info) {
        throw new Rejection('attachment-not-found', `no image ${id}`)
      }
      return info
    },
    'attachments.read': async ({ id, offset, length }) => ({
      data: Buffer.from(await attachments.store.read(id, offset, length)).toString('base64')
    }),
    'attachments.usage': () => {
      if (!attachments.sweeper) throw new Rejection('unsupported', 'this core does not sweep attachments')
      return attachments.sweeper.usage(SWEEP_GRACE_MS)
    },
    'attachments.sweep': () => {
      if (!attachments.sweeper) throw new Rejection('unsupported', 'this core does not sweep attachments')
      return attachments.sweeper.sweep(SWEEP_GRACE_MS)
    },
    'ports.list': () => ports.list(),
    'ports.stop': async (ref) => { await ports.stop(ref); return OK },
    'terminals.list': () => terminals.list(),
    'terminals.open': ({ cwd, colorPrompt }) => terminals.open(cwd, colorPrompt),
    'terminals.run': ({ conversationId, command, cwd }) => {
      if (workspaceReadOnlyFor(conversations.get(conversationId))) throw new Rejection('read-only-workspace')
      return agentTerminals.run(conversationId, command, cwd)
    },
    'terminals.read': ({ conversationId, id, tail }) => terminals.read(conversationId, id, tail),
    'terminals.stop': async ({ conversationId, id, close }) => {
      await terminals.stop(conversationId, id, close)
      return { ...OK, closed: close ?? false }
    },
    'terminals.close': async ({ id }) => {
      await terminals.kill(id)
      return OK
    },
    'terminalCommands.list': () => terminalCommands.list(),
    'terminalCommands.save': (params) => terminalCommands.save(params),
    'terminalCommands.delete': ({ id }) => {
      terminalCommands.delete(id)
      return OK
    },
    'bookmarks.list': () => bookmarkStore().list(),
    'bookmarks.add': (params) => bookmarkStore().add(params),
    'bookmarks.delete': ({ id }) => {
      bookmarkStore().delete(id)
      return OK
    },
    'bookmarks.import': ({ bookmarks: imported }) => bookmarkStore().import(imported),
    'browser.sites': () => siteStore().list(),
    'browser.forgetSite': ({ host }) => {
      siteStore().forget(host)
      return OK
    },
    'browserHistory.search': ({ query, agents, limit, order }) => historyStore().search(query, agents, limit, order),
    'browserHistory.delete': ({ url, conversationId }) => {
      historyStore().delete(url, conversationId)
      return OK
    },
    'browserHistory.clear': () => {
      historyStore().clear()
      return OK
    },
    'chatCommands.list': () => chatCommands.list(),
    'chatCommands.save': (params) => chatCommands.save(params),
    'chatCommands.delete': ({ id }) => {
      chatCommands.delete(id)
      return OK
    },
    'chatCommands.pin': ({ id, pinned }) => chatCommands.pin(id, pinned),
    'codingRules.list': () => codingRuleService().list(),
    'codingRules.save': (params) => codingRuleService().save(params),
    'codingRules.delete': ({ id }) => {
      codingRuleService().delete(id)
      return OK
    },
    'codingRules.reorder': ({ ids }) => codingRuleService().reorder(ids),
    'codingRules.preview': (params) => codingRuleService().preview(params),
    'codingRules.readNativeFile': ({ path, projectPaths }) => codingRuleService().readNativeFile(path, projectPaths),
    'codingRules.conversationSnapshots': ({ id }) => codingRuleService().conversationSnapshots(conversations.get(id)),
    'sessions.attach': async ({ sessionId, fromOffset, maxChars }, connection) => {
      // A panel-owned pipe prints a login helper's messages; an agent pipe carries private protocol
      // frames. Check before subscribing, while preserving older clients' direct PTY attachments.
      if (!terminals.owns(sessionId) && (await sessions.request('attach', { sessionId, maxChars: 0 })).io === 'pipe') {
        throw new Rejection('chat-session', 'this session runs in chat mode')
      }
      connection.attached.add(sessionId)
      try {
        const { buffer, bufferStart, endOffset, exited } = await sessions.request('attach', {
          sessionId,
          ...(fromOffset !== undefined ? { fromOffset } : {}),
          ...(maxChars !== undefined ? { maxChars } : {})
        })
        let start = Math.max(bufferStart, Math.min(fromOffset ?? bufferStart, endOffset))
        if (maxChars !== undefined) start = Math.max(start, endOffset - maxChars)
        return { buffer: buffer.slice(start - bufferStart), bufferStart: start, endOffset, exited }
      } catch (error) {
        connection.attached.delete(sessionId)
        throw error
      }
    },
    'sessions.detach': ({ sessionId }, connection) => {
      connection.attached.delete(sessionId)
      return OK
    },
    // Keystrokes go to the terminal panel's shells only: anything else the daemon runs is an agent
    // or the browser, reading JSON on its stdin.
    'sessions.write': async ({ sessionId, data }) => {
      if (!terminals.owns(sessionId)) throw new Rejection('chat-session', 'this session runs in chat mode')
      await sessions.request('write', { sessionId, data })
      return OK
    },
    'sessions.resize': async ({ sessionId, cols, rows }) => {
      if (!terminals.owns(sessionId)) return OK
      await sessions.request('resize', { sessionId, cols, rows })
      return OK
    },
    'projects.recent': () => projects.recent(),
    'projects.suggestions': () => projects.suggestions(),
    'projects.describe': ({ paths }) => describeProjects(paths, (choice) => projects.rememberChoices([choice]), projects.suggestions().choices),
    'worktrees.list': ({ conversationIds }) => worktrees.list(conversationIds),
    'worktrees.clean': ({ paths, deleteBranch }) => worktrees.clean(paths, deleteBranch),
    'projects.findFile': ({ roots, path }) => findFiles(roots, path),
    'projects.searchFiles': ({ roots, query }) => searchFiles(roots, query),
    'projects.icon': ({ path }) => projectIcon(path),
    'mobile.draftCompletions': async ({ agent, projectPaths, modelProvider, permissionMode, kind, query }) => {
      const recent = projects.recent()
      const roots = await Promise.all(projectPaths.map((folder) => phoneProject(folder, recent)))
      if (kind === 'command') return { commands: await conversations.chatCommands(agent, roots, { modelProvider }) ?? [] }
      const files = await searchFiles(roots, query)
      if (agentDescriptor(agent).capabilities.antumiMcp === false) return { files, agents: [], squads: [] }
      return {
        files, agents: profiles?.draftTargets() ?? [],
        squads: squadCalls?.draftTargets({ permissionMode, allowBypass: true }).filter((target) => target.reason === null) ?? []
      }
    },
    'conversations.searchFiles': ({ id, query }) => {
      const conversation = conversations.get(id)
      return searchFiles(conversation.projectPaths.length ? conversation.projectPaths : [conversation.workspacePath], query)
    },
    'projects.forget': ({ path }) => {
      projects.forget(path)
      return OK
    },
    'projects.config': ({ path }) => requireProjectConfigs().info(path),
    'projects.writeConfig': ({ path, config }) => requireProjectConfigs().write(path, config),
    'projects.suggestConfig': ({ path }) => suggestForProject(path),
    'projects.trustConfig': async ({ path, hash }) => {
      await requireProjectConfigs().trust(path, hash)
      return OK
    },
    'repos.recent': () => projects.recent(),
    'repos.forget': ({ path }) => {
      projects.forget(path)
      return OK
    },
    'usage.list': ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, usage.list()),
    'usage.refresh': async ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, await usage.requestRefresh()),
    'usage.history': (filter) => { if (!analytics) throw new Rejection('usage-unavailable'); return analytics.history(filter) },
    'usage.scan': async () => { if (!analytics) throw new Rejection('usage-unavailable'); await analytics.scan(); return analytics.status() },
    'usage.forecasts': () => analytics?.forecasts(usage.list()) ?? [],
    'usage.automation': () => automation?.state() ?? { policies: [], recent: [] },
    'usage.configureAutomation': (policy) => { if (!automation) throw new Rejection('usage-unavailable'); return automation.configure(policy) },
    'usage.retryReset': async ({ id }) => { if (!automation) throw new Rejection('usage-unavailable'); return automation.retry(id) },
    'usage.useResetCredit': async ({ agent, account, requestId, creditId }) => ({ outcome: automation
      ? await automation.manual(agent, account ?? 'default', requestId, creditId) : await usage.useResetCredit(agent, requestId, creditId, account) }),
    'agents.stats': () => runs.stats(),
    'agents.conversationStats': () => turns.stats(),
    'dashboard.stats': ({ includeSmallModels, ...params }) => {
      const options = { ...params, now: Date.now() }
      const since = dashboardSince(options)
      return summarizeDashboard(runs.endedSince(since), turns.endedSince(since), options, includeSmallModels ? smallModels?.statsSince(since) : undefined)
    },
    'schedules.list': () => schedules.list(),
    'schedules.create': ({ target, notBefore }) => schedules.create(target, notBefore),
    'schedules.update': ({ id, notBefore, text }) => schedules.update(id, { notBefore, text }),
    'schedules.reorder': ({ ids }) => { schedules.reorder(ids); return OK },
    'schedules.cancel': ({ id }) => schedules.cancel(id),
    'schedules.runNow': ({ id }) => schedules.runNow(id),
    'schedules.clear': () => { schedules.clear(); return OK },
    'mobile.routines': () => routines.list().map(routineSummary),
    'routines.list': () => routines.list(),
    'routines.previewCron': ({ expression }) => routines.previewCron(expression),
    'routines.create': (fields) => routines.create(fields),
    'routines.update': ({ id, ...patch }) => routines.update(id, patch),
    'routines.delete': ({ id }) => { routines.delete(id); return OK },
    'routines.runNow': ({ id }) => routines.runNow(id),
    'routines.runs': ({ routineId, before, limit }) => routines.runs(routineId, before ?? null, limit),
    'routines.markSeen': ({ runId }) => { routines.markSeen(runId); return OK },
    'routines.markConversationSeen': ({ id }) => { routines.markConversationSeen(id); return OK },
    'routines.markAllSeen': ({ routineId }) => { routines.markAllSeen(routineId); return OK },
    'discussions.list': () => discussions.list(),
    'discussions.get': ({ id }) => discussions.get(id),
    'discussions.create': (fields) => discussions.create(fields),
    'discussions.suggestFormat': (ask) => formatSuggestions.suggest(ask),
    'discussions.posts': ({ id }) => discussions.posts(id),
    'discussions.post': ({ id, text, mentions, images, files }) => discussions.post(id, text, mentions, { images, files }),
    'discussions.newTopic': ({ id, text, images, files }) => discussions.newTopic(id, text, { images, files }),
    'discussions.readText': async ({ id, postId, fileId, offset, length }) => ({
      data: Buffer.from(await discussions.readText(id, postId, fileId, offset, length)).toString('base64')
    }),
    'discussions.control': ({ id, action }) => discussions.control(id, action),
    'discussions.rename': ({ id, title }) => discussions.rename(id, title),
    'discussions.addMember': ({ id, member }) => discussions.addMember(id, member),
    'discussions.removeMember': ({ id, memberId }) => discussions.removeMember(id, memberId),
    'discussions.setProjects': ({ id, projectPaths }) => discussions.setProjects(id, projectPaths),
    'discussions.setPinned': ({ id, pinned }) => discussions.setPinned(id, pinned),
    'discussions.setArchived': ({ id, archived }) => discussions.setArchived(id, archived),
    'discussions.delete': async ({ id }) => { await discussions.delete(id); return OK },
    'discussionPresets.list': () => presetService().list(),
    'discussionPresets.save': ({ id, ...fields }) => presetService().save(fields, id),
    'discussionPresets.saveFromDiscussion': ({ discussionId, name, description }) => presetService().saveFromDiscussion(discussionId, name, description),
    'discussionPresets.delete': ({ id }) => { presetService().delete(id); return OK },
    'sources.list': () => sources.list(),
    'sources.saveAutoInvestigation': ({ provider, instance, config }) => sources.saveAutoInvestigation(provider, instance, config),
    'sources.fix': ({ id }) => sources.automatic?.pending(id)?.fix ?? null,
    'sources.autoInvestigations': ({ provider, instance, cursor, limit }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.list(provider, instance, cursor, limit)
    },
    'sources.retryAutoInvestigation': ({ id }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.retry(id)
    },
    'sources.cancelAutoInvestigation': ({ id }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.cancel(id)
    },
    'sources.autoInvestigation': ({ id }) => sources.automatic?.run(id) ?? null,
    // Core's own go-ahead, not the user's message: the run stays automatic.
    'sources.continueAutoInvestigation': ({ id }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.proceed(id)
    },
    'sources.saveSettings': (params) => sources.saveSettings(params),
    'sources.login': ({ provider, instance, flowId }, connection) => ({
      flowId: sources.login(connection, provider, instance, flowId)
    }),
    'sources.answer': ({ flowId, promptId, value }, connection) => {
      sources.answer(connection, flowId, promptId, value)
      return OK
    },
    'sources.cancelLogin': ({ flowId }, connection) => {
      sources.cancelLogin(connection, flowId)
      return OK
    },
    'sources.disconnect': async ({ provider, instance }) => {
      await sources.disconnect(provider, instance)
      return OK
    },
    'sources.updateSummaries': () => sourceUpdates?.summaries() ?? [],
    'sources.updates': ({ target, before }) => { if (!sourceUpdates) throw new Rejection('source-comments-unavailable'); return sourceUpdates.page(target, before) },
    'sources.refreshUpdates': ({ target }) => { if (!sourceUpdates) throw new Rejection('source-comments-unavailable'); return sourceUpdates.refresh(target) },
    'sources.setWatching': ({ target, watching }) => { if (!sourceUpdates) throw new Rejection('source-comments-unavailable'); return sourceUpdates.watching(target, watching) },
    'sources.markUpdatesSeen': ({ target, through }) => { if (!sourceUpdates) throw new Rejection('source-comments-unavailable'); return sourceUpdates.seen(target, through) },
    'sources.sendUpdates': ({ target, requestId, through }) => {
      if (!sourceUpdates) throw new Rejection('source-comments-unavailable')
      const id = target.kind === 'task' ? service.get(target.id).conversationId : target.id
      if (!id) throw new Rejection('no-chat')
      return userSent(id, () => { profiles?.guardUser(id, true); squads?.guardUser(id, true); return sourceUpdates.send(target, requestId, through).then((delivery) => SourceDeliveryInfo.parse(delivery)) })
    },
    'sources.inbox': () => sources.inboxes(),
    'sources.refresh': ({ provider, instance }) => sources.refresh(provider, instance),
    'sources.issue': ({ provider, instance, key, images }) => sources.issue(provider, instance, key, images),
    'sources.issueComments': ({ provider, instance, key, options }) => sources.issueComments(provider, instance, key, options),
    'sources.import': ({ provider, instance, key, agent }) => sources.import(provider, instance, key, agent ?? null),
    'sources.investigate': ({ provider, instance, key, ...options }) => sources.investigate(provider, instance, key, options),
    'sources.retryInvestigation': ({ id }) => sources.retryInvestigation(id),
    'sources.dismiss': ({ provider, instance, key }) => sources.dismiss(provider, instance, key),
    'sources.restore': ({ provider, instance, key }) => sources.restore(provider, instance, key),
    'sources.resync': ({ taskId }) => sources.resync(taskId),
    'sources.writeback': ({ target }) => writer().view(target),
    'sources.writebackTransitions': ({ target }) => writer().transitions(target),
    'sources.writebackTransition': ({ target, id }) => writer().transition(target, id),
    'sources.writebackComment': ({ target, markdown }) => writer().comment(target, markdown),
    'sources.writebackRetry': ({ id }) => writer().retry(id),
    'sources.saveWriteback': ({ provider, instance, config, lanes, options }) => sources.saveWriteback(provider, instance, config, lanes, options),
    'sources.allowReplies': ({ provider, instance, person }) => sources.allowReplies(provider, instance, person),
    'sources.writebackPlan': ({ target, trigger }) => writer().plan(target, trigger),
    // A task's chat writes for the task, an investigation for itself.
    'sources.saveReport': ({ conversationId, text, ...result }) => {
      const conversation = conversations.get(conversationId)
      return writer().saveReport(conversation.taskId ? { kind: 'task', id: conversation.taskId } : { kind: 'conversation', id: conversation.id }, text, result)
    },
    'sources.createTask': ({ id, task }) => {
      if (!sources.automatic) throw new Rejection('invalid-configuration', '事项自动化尚未就绪')
      return sources.automatic.createTask(id, task)
    },
    'sources.proposeTask': ({ id, task }) => {
      if (!sources.automatic) throw new Rejection('source-investigate-unavailable')
      return sources.automatic.proposeTask(id, task)
    },
    'sources.taskDraft': ({ id }) => sources.automatic?.taskDraft(id) ?? null,
    'sources.createTaskFromDraft': ({ id, draftId, task }) => createFromSourceDraft(id, draftId, task),
    'sources.startRepair': ({ id, draftId, permissionMode }) => startRepair(id, draftId, permissionMode),
    'danmaku.generate': (params) => danmakuService().generate(params),
    'danmaku.status': (params) => danmakuService().status(params),
    'danmaku.corpus': (params) => danmakuService().corpus(params),
    'danmaku.clearCorpus': ({ tone }) => danmakuService().clearCorpus(tone)
  }
}
