import { WechatRemoteNotification, WechatRemoteStatus } from './wechat-remote'
import { DanmakuCorpusInfo, DanmakuCorpusParams, DanmakuGenerateParams, DanmakuGenerateResult, DanmakuStatus, DanmakuStatusParams, DanmakuTone } from './danmaku'
import { AgentProxySettings, AgentProxyStatus, AgentProxyTestResult } from './agent-proxy'
import { ProviderImportPreview, ProviderImportResult } from './provider-import'
import { ConfigTransferBundle, ConfigTransferCategory, ConfigTransferImportRequest, ConfigTransferImportResult, ConfigTransferPreview, ConfigTransferPreviewRequest } from './config-transfer'
import { z } from 'zod'
import { AutoInvestigationConfig, AutoInvestigationInfo, AutoInvestigationPage, AutoInvestigationRun, SourceFixInfo } from './source'
import { SourceCommentOptions, SourceCommentPage, SourceDeliveryInfo, SourceUpdateTarget, SourceUpdateSummary, SourceUpdates } from './source-comments'
import { MAX_SOURCE_REPORT, MAX_WRITEBACK_COMMENT, SOURCE_REPORT_LIMIT, SourceOutcome, SourceTaskDraft, SourceTaskProposal, SourceTransitions, SourceWrite, SourceWriteback, SourceWritePlan } from './source-writeback'
import { SourceWritebackConfig, WritebackLane, WritebackOptions, WritebackPerson } from './source-writeback-rules'
import { BrowserDownload, BrowserDownloadAction, BrowserUploadOptions } from './browser'
import { ChatReference } from './chat-reference'
import { AgentGroup, AgentGroupName } from './agent-group'
import { AgentProfile, AgentProfileDeletionBlocker, AgentProfileDraft, AgentProfileDraftAsk, AgentProfileMarkdownListing, AgentProfileFields, AgentProfileMarkdownFetch, AgentProfileMarkdownFetched, DelegationMode, AgentCall, AgentCallResumeCheck, AgentCallScope, AgentCallWorkspace, DelegationTarget, DirectAgentCall } from './agent-profile'
import { CallerAnswerText, CallerQuestion, CallerQuestionAnswerer, CallerQuestionOptions, CallerQuestionText } from './caller-question'
import { AgentMemory, ConversationMemory, MemoryId, MemoryInput, MemoryScope, MemoryWrite } from './agent-memory'
import { gitParams, GitProject, GitTarget, GitBranch, GitStatus, GitHistory, GitDetail, GitComparison, GitAction, GitResult, GitOutgoing } from './git'
import { AgentKind, isAgentKind, MAX_DETAILS_LENGTH, MAX_TASK_REPOS, RepoStartOptions, Task, TaskStatus } from './task'
import { ATTACHMENT_CHUNK_BYTES, AttachmentId, AttachmentInfo, Base64Chunk, ImageRef, MAX_ATTACHMENT_BYTES, MAX_CHAT_IMAGES, MAX_TASK_IMAGES } from './attachments'
import { LoginNotice, LoginPrompt, SourceDescriptor, SourceId, SourceInbox, SourceIssuePreview, SourceProblem } from './source'
import { PluginApproval, PluginId, PluginInfo, PluginInspection, PluginInstallSource, PluginPageFiles, PluginPageId, PluginPageMethod, PluginVersion, RecommendedPlugin } from './plugin'
import { PluginSettingsChange, PluginSettingsState } from './plugin-settings'
import { PluginCommandArgs, PluginCommandId, PluginCommandResult } from './plugin-commands'
import { PluginNotification } from './plugin-host-records'
import { PluginPageEvents, PluginPageEventNames, PluginPageSubscribed } from './plugin-page'
import { PluginMentionAnswer, PluginMentionRequest } from './plugin-mentions'
import { PluginStyleFiles } from './plugin-styles'
import { PluginBadge, PluginBadgesChange, PluginViewChanged, PluginViewId, PluginViewShown, PluginViewTarget } from './plugin-views'
import { UiLocale } from './localization'
import { PluginMarket } from './plugin-market'
import { PetId, PetLibraryState, PetResourceData, PetConflictStrategy, PetImportResult, PetLocalScanCandidate, PetCommunityEntry, PetCommunitySearchParams, PetCommunitySearchResult, PetCommunityPreviewResult } from './pet'
import { QuotaAlert } from './quota-alert'
import { AgentUsage, ResetCreditOutcome } from './usage'
import { UsageFilter, UsageHistory, UsageScanStatus, UsageForecast, UsageAutomationPolicy, UsageAutomationState } from './usage-analytics'
import { AgentStats, ConversationStats } from './agent-stats'
import { DashboardParams, DashboardStats } from './dashboard'
import { CommitPushResult, CommitResult, Conversation, ConversationConfiguration, ConversationMessage, ConversationSearchHit, ConversationStage, FileRewind, ProjectBranches, ProjectHead, PushResult } from './conversation'
import { ChatCatalog, ChatServiceTierId, ChatCommand, ChatDecision, ChatImage, ChatItemList, ChatOption, ChatPermissionMode, ChatSettings, DisabledAgents, TaskLaunchOptions } from './chat'
import { TranslateLanguage, Translation } from './translation'
import { FileDiff, FolderChanges, RepoChanges } from './changes'
import { Terminal, TerminalCommand, TerminalCommandFields, TerminalOutput, TerminalRun } from './terminal'
import { PortList, PortRef } from './ports'
import { ProjectConfig, ProjectConfigInfo } from './project-config'
import { ProjectColors } from './project-color'
import { ChatCommandFields, SavedChatCommand } from './chat-commands'
import { CodingRule, CodingRuleFields, CodingRulesPreview, ConversationRuleSnapshots } from './coding-rules'
import { ProjectFileMatch } from './project-files'
import { DirectoryListing, FileRead, FileWrite, MAX_FILE_PREVIEW_BYTES, ResolvedFile } from './files'
import { AgentPreviewRef, VisualizationFile } from './visualization'
import { ManagedWorktree, WorktreeCleanResult } from './worktree'
import { ProjectChoice } from './project-choice'
import { browserActions, BrowserAction, BrowserCaptureOptions, BrowserConsole, BrowserPageContext, BrowserNavigateTo, BrowserNavigation, BrowserScreenshot, BrowserScreenshotOptions, BrowserSnapshot, BrowserStatus, BrowserTab, BrowserTabId, BrowserUrl, BrowserViewport } from './browser'
import { ComputerAwakeMode, ComputerAwakeStatus } from './awake'
import { AgentCliStatus, AgentCliUpgrade } from './agent-cli'
import { Environment } from './environment'
import { RequestedTarget, ScheduledRun, ScheduledRunList } from './schedule'
import { CronExpression, CronPreview, Routine, RoutineFields, RoutineList, RoutineSummary } from './routine'
import { WireEntry, WirePage, WireUsage } from './wire'
import { Discussion, DiscussionAction, DiscussionCreate, DiscussionFormat, DiscussionFormatAsk, DiscussionList, DiscussionMemberFields, DiscussionMessageInput, DiscussionPost, DiscussionTextFile, DiscussionTextName, hasDiscussionMessage } from './discussion'
import { DiscussionPreset, DiscussionPresetFields, DiscussionPresetName } from './discussion-preset'

import { SquadCall, SquadCallTarget } from './squad-call'
import { TaskCall, TaskCallBrief, TaskCallMessageText, TaskCallTitle } from './task-call'
import { Squad, SquadFields, SquadRun, SquadWork, SquadPlanRef } from './squad'
import { KnowledgeFolder, KnowledgeVault } from './knowledge'
import { CommitSha, LocalSkillFolder, RecommendedSkillRepo, SkillActivation, SkillRepo, SkillRepoId, SkillSearchResult, SkillUpdateCheck } from './skills'
import { MAX_TODO_BATCH_ITEMS, TodoBatchFailure, TodoBatchTarget, TodoList, TodoOwner, TodoText, TodoTitle } from './todos'
import { BriefCheckInput, BriefItemDraft, BriefSnapshot, MAX_BRIEF_ITEMS } from './task-brief'
import { McpImportCandidate, McpImportItem, McpProbe, McpServer, McpServerInput, McpServerName } from './mcp'
import { ModelProvider, ModelProviderId, ModelProviderInput, ModelProviderModels, ModelProviderModelsQuery, ModelProviderProbe } from './model-provider'
import { AccountCheckin, AccountCheckinClaim, AccountCredits, AccountKey, AgentAccount, AgentAccountId, AgentAccounts, BrowserSignInState } from './agent-account'
import { ExternalSession, ExternalSessionRef } from './session-import'
import { ProjectStarIdentity, ProjectStarResult, ProjectStarStatus } from './project-star'
import { AgentPullRequestRun, PullRequestDraft, PullRequestEligibility, PullRequestHandoffKind, PullRequestLink, PullRequestMergeMethod } from './pull-request'
import { Bookmark, BookmarkFields, BookmarkImport, MAX_BOOKMARKS } from './bookmarks'
import { BrowserHistoryEntry, BrowserHistorySearch } from './browser-history'
import { BrowserSite } from './browser-sites'
import { TaskReviewNotice } from './task'
import { WorkFailureNotice } from './work-failure'
import { MOBILE_EXTRA_HOSTS_MAX, MobileAccess, MobileBridgeAddress, MobileBridgeCode, MobileBridgeToken, MobileExtraHost, MobileOfflinePreferences, MobilePairing, MobilePort, MobilePushSubscription, MobilePushUrl, MobileRelayServer, MobileRelaySetup, MobileStatus } from './mobile'
import { AgentWork } from './agent-work'
import { Channel, ChannelInput, ChannelReadiness, ChannelRequest, ChannelTaskFeedback, ChannelTaskReport, ChannelToolCall, ChannelToolSpec } from './channel'

// Bump only for breaking changes; additive optional fields keep the version.
// The largest frame this wire accepts on one message. A config transfer travels as a single frame;
// the ceiling only bounds a runaway client on a loopback, token-gated socket.
export const RPC_MAX_FRAME_BYTES = 64 * 1024 * 1024

export const PROTOCOL_VERSION = 20

const TaskRef = z.object({ id: z.string().min(1) })
const TaskTitle = z.string().trim().min(1).max(200)
// Everything but the title, shared by create and update.
const TaskFields = z.object({
  details: z.string().max(MAX_DETAILS_LENGTH).optional(),
  // Each list replaces the task's current one.
  // The first repo is primary; reordering preserves each repo's worktree.
  repos: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS).optional(),
  dependsOn: z.array(z.string().trim().min(1)).max(50).optional(),
  agent: AgentKind.nullable().optional(),
  squadId: z.string().uuid().nullable().optional(),
  // The saved agent it is given to (Task.profileId, feature task-profiles); naming one takes the
  // task off any squad and sets its agent, and naming an agent or a squad takes it off this one.
  profileId: z.string().uuid().nullable().optional()
})
const CreateTaskFields = TaskFields.extend({ title: TaskTitle, launch: TaskLaunchOptions.optional(), images: z.array(ImageRef).max(MAX_TASK_IMAGES).optional() })
const SessionRef = z.object({ sessionId: z.string().min(1) })
const InstanceRef = z.object({ provider: SourceId, instance: SourceId })
// Trimmed only: a provider may normalize its own keys (Jira upper-cases them) before core checks them.
const IssueRef = InstanceRef.extend({ key: z.string().trim().min(1).max(160) })
const FlowRef = z.object({ flowId: z.string().min(1).max(64) })
const Ok = z.object({ ok: z.literal(true) })
const AccountRef = z.object({ agent: AgentKind, id: AgentAccountId })

// A newer core checks every agent it knows, including ones this client cannot run.
const UnknownCliStatus = z.object({ agent: z.string().min(1).refine((agent) => !isAgentKind(agent)) })
export const UnknownAgentCliChange = z.object({ status: UnknownCliStatus })
const AgentCliStatusList = z.array(AgentCliStatus.or(UnknownCliStatus.transform(() => null)))
  .transform((statuses) => statuses.filter((status) => status !== null))

const PullRequestTaskParams = z.object({ taskId: z.string().min(1) })
const PullRequestRepoParams = PullRequestTaskParams.extend({ repoPath: z.string().min(1) })
const PullRequestBase = z.string().trim().min(1).max(500)
const ConversationRef = z.object({ id: z.string().uuid() })
const InterruptTarget = z.object({ sessionId: z.string().min(1), interruptTurnKey: z.string().min(1) })
// A plugin of WorkBuddy's marketplaces: <name>@<marketplace>, what it says it does, who made it, and whether it is installed.
export const WorkbuddyPlugin = z.object({ id: z.string(), name: z.string(), marketplace: z.string(), description: z.string(), author: z.string().nullable(), version: z.string().nullable(), category: z.string().nullable(), installed: z.boolean() })
export type WorkbuddyPlugin = z.infer<typeof WorkbuddyPlugin>
const DiscussionRef = z.object({ id: z.string().uuid() })
const FileScopeParams = z.object({ conversationId: z.string().uuid().optional(), roots: z.array(z.string().min(1).max(32_768)).min(1).max(20).optional() })
// The usage window kinds this client reads; an older client names none, and reads session and weekly.
const UsageParams = z.object({ windowKinds: z.array(z.string()).optional() })
// What core can do beyond this protocol version's baseline; an older core sends none.
// codebuddy-native-permission-modes: CodeBuddy and WorkBuddy accept explicit dontAsk and fullAccess selections.
// chat-options: a chat stage's permission mode, model and effort can be changed (conversations.setOption).
// chat-images: conversations.send takes images; an older core would drop them unnoticed.
// source-investigate-images: sources.investigate attaches uploaded images to the first instruction.
// source-issue-preview: reads an issue and its comments without importing or investigating it.
// source-auto-investigation: durable discovery, bounded automatic investigations in a picked permission mode, and history.
// source-hub-tasks: an automatic investigation is an ordinary conversation in the picked mode, told by
// its note (DEFAULT_INVESTIGATION_PROMPT when empty), and opens its issue's task with sources.createTask.
// conversation-projects: a conversation's additional projects can change (conversations.setAdditionalProjects).
// conversation-add-project: a projectless conversation can continue in a project (conversations.addProject).
// conversation-move-project: a conversation can move to another project (conversations.moveToProject).
// browser: core hosts a browser for chat agents (the browser.* methods).
// usage-limit: core continues a chat whose turn hit a usage limit once it lifts (usageLimit items).
// agent-stats: core keeps each task run and reports how each agent's went (agents.stats).
// conversation-stats: core keeps each chat turn and reports what each agent's cost (agents.conversationStats).
// prompt-suggestions: core keeps the chat settings (system.chatSettings) and reports a chat's suggested next message.
// environment: core checks for git and the agent CLIs on its path (system.environment).
// chat-commands: core keeps the user's own slash commands for the chat composer (chatCommands.*).
// chat-command-pins: a few of them can be pinned above the composer (chatCommands.pin).
// file-mentions: core searches projects' files and folders for the composer's @ menu (projects.searchFiles).
// file-preview: core resolves chat file references and reads their text (files.resolve, files.read).
// inline-visualizations: core reads a Codex reply's HTML within the owning stage's folders.
// archived-worktrees: worktrees.clean takes an archived conversation's worktree, which core lays out again
//   from its branch when the conversation is taken out; core cleans idle ones that hold nothing (worktreeCleanDays).
// file-editor: core lists project folders and saves edited project files (files.list, files.write).
// dashboard: core adds up runs and turns by day for the dashboard (dashboard.stats).
// git-commit-branches: core lists the branches holding a commit (git.containing).
// task-handoff: a task's chat can go to another agent (tasks.handoff), and one going on with another agent is handed the chat.
// handoff-model: a handoff takes the model and effort the agent starts in (conversations.handoff, tasks.handoff).
// handoff-mode: a handoff takes the permission mode the agent starts in, too.
// handoff-images: conversations.handoff and tasks.handoff attach images to the first message.
// handoff-provider: a handoff takes the model provider the agent runs on, null its own account.
// conversation-todos: core keeps each conversation's to-dos, which its agent writes too (todos.*).
// task-briefs: a task's brief keeps a prioritized checklist and progress, saved as a file and
//   updated by its agent (taskBriefs.get, taskBriefs.plan, taskBriefs.check).
// todo-overview: core gathers what is left to do across conversations, for the overview (todos.open).
// terminal-color-prompt: terminals.open takes colorPrompt, a prompt in colour for a zsh whose prompt the user never set.
// git-commit-actions: git.execute takes tag and detach, for a commit in the history.
// git-update: git.execute takes update, and status says when a rebase can be carried on.
// git-push-target: git.outgoing lists what a push sends; push takes from and keeps an upstream it has;
// git.execute takes track.
// git-favorites: git.favorite saves branch favorites, included in git.status, across a repository's worktrees.
// git-projects: git.openProject lists checkouts; git.* also accepts a project target without a chat.
// git-branch-browser: status includes commit tags, recent checkouts and task bindings.
// git-rebase: execute rebases the current ordinary branch onto a selected ref.
// git-cherry-pick: execute takes cherryPick and revert, and status says when one of them can be carried on.
// git-amend: execute's commit takes amend, which needs no changes to fold in.
// git-force-push: execute's push takes force, with a lease on the remote branch as last fetched.
// project-files: the files.* methods take project folders (roots) in place of a conversation, for the files panel
//   browsing a project no conversation is on.
// project-icons: core finds the icon a project keeps where projects usually do (projects.icon).
// project-config: core copies files and runs setup in new worktrees and check before review, from a
// project's .antumi/project.json, once the user trusts its commands (projects.config, projects.trustConfig).
// project-config-edit: core writes that file as the user filled it in (projects.writeConfig), and
// suggests what to fill it with (projects.suggestConfig).
// conversation-references: history_read resolves explicit antumi://conversation/<id> references.
// chat-references: user messages and queues retain the composer's explicit reference targets.
// pasted-text: a long paste is uploaded as an attachment and kept as a text file the conversation's
//   agent reads without asking (attachments.commitText).
// pull-request-base-branches: lists the remote branches a task's PR can target.
// pull-requests-gitlab: opens and follows merge requests on GitLab too (PullRequestRepo.host
//   'gitlab'), sent only to a client that reads them (system.hello `reads`).
// pull-requests-cnb: opens and follows CNB PRs, gated independently by system.hello `reads`.
// plugin-update-check: inspect installed plugin releases without installing them (plugins.checkUpdates).
// deferred-workspace: open before model and workspace preparation; continue may skip worktree setup.
// chat-queue-order: queued messages may move up or down (conversations.moveQueued).
// plugin-pages: a plugin may ship pages the desktop frames (PluginInfo.pages, plugins.pageFiles, plugins.pageCall; docs/PLUGINS.md).
// plugin-packs: a plugin may have no backend and contribute skills, chat commands, MCP servers and pets (PluginInfo.code / contributions / skipped).
// plugin-access: plugins list what they read and write (PluginInfo.access, plugins.inspect); a switch that widens it needs acceptAccess.
// plugin-market: a market of scanned releases from an index (plugins.market, plugins.installMarket; PluginInfo.scanned / flagged).
// plugin-approval: installs and switches take the PluginApproval the user saw and refuse any other package; a widening refusal's payload lists what was added (PluginInspection.sha256 / added, PluginAccessAdded).
// plugin-host: a plugin's backend calls back into Antumi during a call, keeps its own data and gets a call context (PluginInfo.hasData, plugins.uninstall deleteData).
// plugin-settings: a plugin declares its own settings and secrets, which core keeps (plugins.settings / saveSettings, PluginInfo.settings / settingsMissing).
// plugin-events: core delivers events and schedules to plugins that declare them (plugins.resumeEvents, PluginInfo.eventsPaused).
// plugin-commands: a plugin's declared command runs when the user asks (plugins.command); a plugin slash command may run one (SavedChatCommand.run).
// plugin-views: a plugin declares panels and overview cards (PluginInfo.views), drawn from plugins.view or framed as a page; an action runs plugins.command with args.view and may ask for refresh; plugins.viewChanged when the plugin says so.
// plugin-badges: plugins put badges on tasks and conversations (plugins.badges, plugins.badgesChanged).
// plugin-page-events: a visible page or frame view hears events through plugins.subscribe and plugins.pageEvents (a client reading PLUGIN_PAGE_EVENTS_READ).
// plugin-chat-cards: plugins put cards in conversations, a chat item of kind pluginCard for a client reading PLUGIN_CHAT_CARDS_READ and an info notice of its fallback for any other.
// plugin-mentions: a plugin offers sources of `@` references (PluginInfo.mentions, plugins.mention); a picked item is attached as pasted text with ChatReferenceTarget pasted.origin.
// plugin-styles: a plugin ships Markdown themes and palettes as data (PluginInfo.contributions, plugins.styleFiles).
// plugin-prompt-context: a plugin adds context to a matching message a person sends (PluginInfo.promptContext / promptContextPaused, plugins.resumePromptContext), attached after their text as pasted text with origin context.
// plugin-dev: a plugin author loads a directory in place and it reloads as the files change (plugins.installDev / inspectDev / reloadDev, PluginInfo.dev; ChatSettings.pluginDeveloperMode).
// chat-page-resume: a chat page cut short by a limit says where its stage goes on (ChatPage.resume,
//   conversations.chatItems `beforeItem`).
// agent-process-check: Antumi's MCP server acts for its conversation only from under that conversation's
//   running agent process (conversations.ownsProcess).
// provider-models-current: a conversation on a model provider takes the provider's models as saved now,
//   not as its last stage started (conversations.setOption model), so clients may offer those.
export const CORE_FEATURES = ['provider-selection-v2', 'deferred-workspace', 'chat-queue-order', 'agent-proxy', 'squad-calls', 'mobile', 'wechat-remote', 'source-auto-investigation', 'chat-references', 'conversation-references', 'agent-profiles', 'pets', 'pets-ecosystem', 'pets-community-thumbnails', 'plugins', 'plugin-recommendations', 'plugin-packages', 'chat-options', 'codebuddy-native-permission-modes', 'dsh-native-permission-presets', 'chat-images', 'task-start', 'worktrees', 'conversation-branches', 'conversation-commit-push', 'find-file', 'conversation-projects', 'conversation-add-project', 'conversation-move-project', 'browser', 'browser-collaboration', 'browser-file-transfers', 'keep-awake', 'terminal-commands', 'bookmarks', 'browser-history', 'usage-limit', 'agent-stats', 'conversation-stats', 'prompt-suggestions', 'environment', 'conversation-pin', 'schedules', 'chat-commands', 'file-mentions', 'plan-modes', 'agent-terminals', 'schedule-images', 'dashboard', 'task-conversation-summaries', 'routines', 'ports', 'conversation-fork', 'conversation-configuration', 'conversation-commit-steps', 'conversation-worktrees', 'conversation-start-branch', 'wire-log', 'file-preview', 'deferred-conversation-start', 'agent-cli-installation', 'agent-cli-maintenance', 'task-launch-options', 'git-management', 'git-commit-branches', 'task-handoff', 'handoff-model', 'handoff-mode', 'task-launch', 'discussions', 'discussion-members', 'discussion-projects', 'discussion-topics', 'discussion-requirements', 'discussion-model-providers', 'discussion-presets', 'task-cancel', 'task-redo-in-place', 'conversation-archive', 'discussion-archive', 'translate', 'commit-message', 'squads', 'squad-leader-planning', 'conversation-todos', 'task-briefs', 'knowledge-base', 'knowledge-base-kind', 'skills-library', 'skills-search', 'skills-activation', 'skills-import-folder', 'mcp-servers', 'source-investigate', 'source-investigate-images', 'source-issue-preview', 'todo-overview', 'conversation-helper', 'small-model-stats', 'terminal-color-prompt', 'git-commit-actions', 'file-editor', 'project-config', 'project-config-edit', 'model-providers', 'git-update', 'git-push-target', 'git-cherry-pick', 'git-amend', 'git-force-push', 'task-auto-run', 'session-import', 'agent-accounts', 'usage-analytics', 'task-references', 'release-idle-chats', 'project-star', 'git-favorites', 'project-files', 'git-projects', 'git-branch-browser', 'git-rebase', 'direct-agent-calls', 'discussion-formats', 'discussion-format-suggest', 'discussion-attachments', 'agent-call-resume', 'delegation-worktree', 'pasted-text', 'task-conversation-rows', 'inline-visualizations', 'archived-worktrees', 'model-provider-models', 'skills-local', 'model-provider-headers', 'provider-model-images', 'provider-codex-fast', 'source-comments-v1', 'pull-requests', 'pull-request-base-branches', 'pull-requests-gitlab', 'pull-requests-cnb', 'browser-sites', 'chat-command-pins', 'agent-profile-delegation-mode', 'attachment-sweep', 'mobile-handoff', 'channels', 'chat-catalog-problem', 'chat-catalog-refresh', 'channel-readiness', 'channel-tasks', 'plugin-pages', 'plugin-browser-sessions', 'account-keys', 'conversation-accounts', 'handoff-images', 'handoff-provider', 'source-writeback', 'cc-switch-import', 'plugin-update-check', 'source-writeback-lanes', 'source-writeback-per-type', 'source-auto-fix', 'source-agent-task-proposals', 'project-choices', 'project-suggestions', 'source-hub-tasks', 'source-task-drafts', 'source-start-repair', 'source-repair-permission', 'source-investigation-tasks', 'source-investigation-configured-permissions', 'draft-mention-targets', 'channel-task-reports', 'channel-task-cards', 'channel-platform-tools', 'channel-follow-ups', 'managed-steer', 'managed-steer-images', 'agent-call-redirect', 'delegation-chat', 'mobile-push', 'delegation-scope', 'mobile-push-harmony', 'mobile-translate', 'mobile-conversation-actions', 'agent-memory', 'agent-memory-review', 'mobile-todos', 'mobile-agent-calls', 'mobile-background', 'chat-interrupt-settle', 'conversation-rewind', 'mobile-push-failure-v2', 'mobile-push-task-review', 'mobile-offline-alerts', 'quota-alerts', 'new-api-quota', 'new-api-quota-refresh', 'mobile-task-chat-resume', 'chat-queue-edit', 'chat-queue-edit-receipt', 'chat-turn-retry-receipt', 'task-turn-retry', 'chat-send-attempt', 'scoped-agent-previews', 'worktree-root', 'worktree-branch-clean', 'chat-command-discovery', 'agent-process-check', 'squad-permission-mode', 'mobile-mentions', 'mobile-draft-completions', 'mobile-project-folders', 'account-notices', 'account-sign-in-link', 'source-run-reconcile', 'source-tracker-questions', 'source-rework', 'danmaku', 'chat-interrupt-recovery', 'account-credits', 'account-browser-sign-in', 'account-browser-sign-in-agents', 'account-checkin-status', 'workbuddy-images', 'workbuddy-video', 'workbuddy-plugins', 'model-provider-gemini', 'default-permission-mode', 'routine-conversation-mode', 'routine-cron', 'mobile-routines', 'project-colors', 'discussion-member-modes', 'project-icons', 'unattended-allowed', 'agent-permissions', 'routine-profiles', 'agent-home', 'task-profiles', 'channel-task-profile', 'agent-work', 'channel-open', 'source-profiles', 'source-squads', 'agent-call-questions', 'agent-work-tools', 'task-calls', 'agent-coordinator', 'routine-todos', 'agent-patrol', 'agent-mobile', 'channel-connection-open', 'read-only-by-instruction', 'caller-permission-mode', 'agent-avatar', 'agent-groups', 'discussion-profiles', 'team-call-waiting', 'wechat-agents', 'agent-profile-deletion', 'agent-profile-active-deletion', 'coding-rules', 'squad-member-modes', 'squad-member-mode-switch', 'squad-member-model-switch', 'chat-start-report', 'mobile-file-attachments', 'mobile-disabled-agents', 'waiting-members', 'mobile-routine-run', 'chat-page-resume', 'discussion-free', 'mobile-conversation-pin', 'conversation-retire-impact', 'config-transfer', 'chat-export', 'delegation-service-tier', 'chat-service-tier', 'todo-batch-check', 'mobile-self-revoke', 'account-own-checkin', 'agent-profile-draft', 'agent-profile-markdown-url', 'agent-profile-markdown-folder', 'helper-context', 'provider-models-current', 'plugin-packs', 'plugin-access', 'plugin-market', 'plugin-dev', 'plugin-version-inspect', 'plugin-host', 'plugin-settings', 'plugin-events', 'plugin-commands', 'plugin-views', 'plugin-badges', 'plugin-chat-cards', 'plugin-page-events', 'plugin-mentions', 'plugin-prompt-context', 'plugin-styles', 'plugin-approval'] as const
// todo-batch-check: check multiple to-do items across conversations in one pass per source conversation, saving and broadcasting once per changed conversation (todos.checkMany).
// provider-codex-fast: ProviderModel.fast lets a Responses model offer priority. On these models
// conversations.setOption(serviceTier, 'inherit') clears an override.
// chat-service-tier: a conversation whose agent lists speed tiers (Codex, Claude Code) takes one when created (conversations.create serviceTier) and between turns (conversations.setOption serviceTier); its state item and chatOptions show it.
// coding-rules: opt-in cross-agent coding rules (codingRules.*, ChatSettings.codingRulesEnabled, AgentProfileFields.inheritCodingRules, Conversation.codingRulesDisabled, Conversation.codingRuleIds).
// discussion-presets: named reusable group chat configurations.
// agent-profile-draft: a new agent's name, expertise, instructions and capability drafted from the user's words on an agent's small model (agentProfiles.draft); it fills the form and saves nothing.
// agent-profile-markdown-url: core fetches an agent's Markdown definition from an https link, a GitHub, Gitee or GitLab file page made raw (agentProfiles.fetchMarkdown); it returns text and saves nothing.
// agent-profile-markdown-folder: core lists the Markdown files under a GitHub folder or repository link (agentProfiles.listMarkdown) for importing several agents at once; it saves nothing.
// team-call-waiting: a team call says who of its team waits on the user (SquadCall.waiting); its approvals show above the caller's composer, a chat platform's asker and a routine's run hear of them as of a delegation's.
// discussion-profiles: a group chat member may be a saved agent (DiscussionMemberFields.profileId): its instructions and memory, read-only, with its agent and model.
// wechat-agents: personal WeChat may be given saved agents (wechatRemote.bindAgent / setAgentAccess, WechatRemoteStatus.authorizedAgentIds / agentId): it talks to the agent's home conversation, follows it when it is replaced, and a message starts it under the agent's own permissions.
// source-profiles: source automation's hub may run as a saved agent (AutoInvestigationConfig.profileId), and its proposal may give the issue's task to one (SourceTaskProposal.profileId): its own callable agents, or itself where it develops.
// task-profiles: a task may be given to a saved agent that develops (Task.profileId): its chat runs as that agent, and an unattended start goes as the user holds the agent, waiting for them where its mode asks.
// channel-task-profile: a chat platform connection names the saved agent the tasks it collects are given to (ChannelFields.taskProfileId).
// agent-work: agentProfiles.work lists what a saved agent has on its hands: its tasks, the open delegations to it and its routines' latest runs.
// channel-open: a connection whose conversations are open answers in an open conversation (ConversationChannel.open): the agent's own skills, MCP, memory and mode, in the connection's projects, as a routine's run of it goes.
// channel-connection-open: whether a connection's conversations are open is the connection's (ChannelFields.open), chosen by the user when they set it up, no longer the agent's permissions.channels.
// agent-home: a saved agent has a home conversation that stays (AgentProfile.homeConversationId, agentProfiles.openHome / resetHome) and follows the agent as it is edited; a routine may send its runs there (RoutineTarget into home).
// routine-profiles: a routine may run a saved agent (RoutineTarget kind profile), in the mode the user holds it to: one that asks waits for them, and a run still waiting has the next occurrence skipped (previous-awaiting).
// agent-permissions: the user sets what an agent may do wherever it runs (AgentProfile.permissions): its mode, whether a write to its memory waits for them, and more as entries come to read them.
// unattended-allowed: every run nobody watches is allowed everything; the careful mode is gone, ChatSettings.unattendedMode always reads bypass, and unattendedWidened tells a home that had it.
// agent-groups: saved agents filed under named groups (agentGroups.*, agentProfiles.setGroup).
// model-provider-gemini: core supports Gemini API endpoints on model providers (for Antigravity via local agy).
// session-import: core lists the sessions agents ran outside Antumi and imports them as conversations (sessionImports.*).
// agent-accounts: Claude and Codex sign in to several accounts, one active each, and a usage limit
// moves the agent to the next with quota (accounts.*); usage readings name their account.
// model-providers: core keeps the user's model providers (modelProviders.*) and starts a conversation or task's agent on one.
// knowledge-base: core hands agents the user's local knowledge base and lists the vaults Obsidian knows (knowledge.*).
// knowledge-base-kind: Markdown folders and Obsidian use their own prompts and skills; missing kind means Obsidian.
// skills-library: core installs Agent Skills repositories pinned to a commit and hands bundles of them to agents (skills.*).
// skills-search: core searches the open skills.sh registry (skills.search) so users find repositories to install.
// mcp-servers: core keeps the user's MCP servers and hands them to the agents picked at each start (mcpServers.*).
// task-launch-options: tasks.start accepts the first stage's mode, model and reasoning effort.
// task-launch: a task keeps them (Task.launch, set by tasks.update and by each start by hand).
// task-auto-run: tasks.update arms a task for one unattended start after its dependencies finish.
// discussion-members: members join and leave a group chat midway; discussion-projects: its projects but the first change.
// discussion-topics: the user moves a group chat on to a new topic (discussions.newTopic, Discussion.topicStart, DiscussionPost.topic).
// discussion-requirements: discussions.create accepts shared requirements, applied to every turn.
// discussion-model-providers: each discussion member may run on one of the user's model providers.
// translate: conversations.translate; commit-message: git.commitMessage.
// conversation-archive: conversations.setArchived, Conversation.archivedAt; discussion-archive: discussions.setArchived, Discussion.archivedAt.
// conversation-pin: conversations.setPinned, Conversation.pinnedAt.
// task-cancel: tasks.cancel and tasks.reopen; task-redo-in-place: tasks.redo keeps the task, its earlier goes in Task.attempts.
// deferred-conversation-start: create can return before launching; send takes a ref for safe retries.
// routines: core runs routines, rules that open a conversation on a schedule, and keeps their runs (routines.*). A
// client without it shows the conversations they opened among the others, since it does not read routineId.
// conversation-fork: a free conversation can be forked at one of its messages into a new one (conversations.fork).
// conversation-configuration: conversations.configuration returns settings for a fresh conversation.
// discussions: core runs group chats, agents discussing a topic in rounds (discussions.*).
// discussion-formats: discussions.create takes a format other than the round table (Discussion.format, DiscussionPost.stage).
// discussion-format-suggest: discussions.suggestFormat.
// discussion-free: discussions.create takes format free, a chat members answer in turn (DiscussionPost.skipped).
// discussion-member-modes: each group chat member's permission mode is picked with it (DiscussionMemberFields.permissionMode, DiscussionMember.permissionMode).
// squad-member-modes: each develop member of a team has its own permission mode (SquadMember.permissionMode, squadMemberMode, SquadRun.memberModes);
//   squads.start's permissionMode is optional and only for developers without one, and a team is no longer refused for developers that share no mode.
// squad-member-mode-switch: conversations.setOption takes permissionMode for a member of a running team, for the rest of its run (SquadRun.memberModes).
// squad-member-model-switch: squads.setMemberModel picks a model and effort for one member, including the leader, in the current run only.
// mobile-agent-calls: phones may list agent calls without consuming delivery and receive agentCalls.changed.
// agent-call-resume: agentCalls.resume and agentCalls.resumeCheck, AgentCall.attempt and resumedFrom, the antumi_agent_resume tool.
// managed-steer: conversations.send with steer alone goes into the running turn of a delegation's or a squad's member, and never starts one (AgentDescriptor.capabilities.managedSteer); agentCalls.steer does the same for the caller's agent, through the antumi_agent_steer tool.
// managed-steer-images: an image sent into a member’s turn waits for the agent to take it.
// delegation-chat: conversations.send, conversations.continue and tasks.resumeChat go through while a delegated member edits directories the conversation shares, the message carrying a note for its agent (delegationWritingMessage); what core sends by itself is still refused with agent-call-writing.
// read-only-by-instruction: a saved agent that only reads is held to reading by its instructions (READ_ONLY note, Conversation.readOnlyByInstruction), never fenced in its agent's read-only mode: its conversations run in the mode picked (the read-only one by default where its agent has one), it may run on an agent with no read-only mode, and a routine's 这次只读 is a line in the run's message. A team's leader and read-only members, held so since, take any agent kind too. Only a member of a caller that reads in a read-only mode, plans or is fenced is still fenced.
// caller-permission-mode: agentCalls.dispatch, taskCalls.dispatch and squadCalls.dispatch take permissionMode, the mode the caller names for the work, refused where wider than its own now (checkCallerMode); a mode the user set on the agent comes first (handedOutMode), and a team keeps the one named (SquadCall.pickedMode).
// agent-patrol: a routine may be marked as an agent's patrol (Routine.patrol), which the agent's page turns on and off; the management tools leave the mark alone.
// agent-mobile: phones may list saved agents and their work, open an agent's home conversation (agentProfiles.openHome; an older core makes none for a phone and refuses with agent-home-missing), see the tasks a conversation handed out, answer a member's or a handed-out task's question as the user, and send a handed-out task back at review (MOBILE_METHODS).
// routine-todos: a routine's run reads the to-dos its routine's other runs left undone (todos.routineOpen), so user_todo_list shows them and it does not write them down again.
// agent-work-tools: a conversation that may delegate has antumi_work_list: what it handed out, by whom each waits on, and, running as a saved agent, that agent's own work.
// task-calls: a conversation that may delegate hands code work out as ordinary board tasks (taskCalls.*, the antumi_task_* tools), given to an agent it may delegate to that takes tasks. Each comes back to it when it reaches review, fails or is cancelled, as a result does, and its questions (conversations.askCaller from the task's conversation) as a member's do, answered by agentCalls.reply with the task call's id.
// agent-call-questions: a delegated member asks its caller (conversations.askCaller, the antumi_ask_caller tool), the call waits with the question in AgentCall.questions, the caller is handed it after its turn as a message of its own (u:agent-question:<callId>#<n>), and the caller (antumi_agent_reply) or the user (agentCalls.reply) answers, which has the member go on.
// agent-call-redirect: agentCalls.redirect interrupts a member at work and has it go on in its own conversation with the user's note, never ending the call (AgentCall.redirects, resumedFrom.redirected).
// delegation-worktree: agentCalls.dispatch takes workspace; a developing member may work in a worktree of its own (AgentCall.workspace, AgentCall.worktree, ManagedWorktree.agentCall).
// delegation-scope: agentCalls.dispatch takes scope, the directories a shared developing member may edit; members whose scopes do not overlap work at once, and a result comes back while only scoped members still edit, with the note (AgentCall.scope).
// agent-profile-delegation-mode: a developing profile may name the mode it works in when delegated to (AgentProfile.delegationMode).
// agent-memory: core keeps what each saved agent remembers from one run to the next, which the agent writes too and the user reads, edits and accepts (agentMemories.*, AgentMemory).
// conversation-rewind: conversations.rewindCheck and conversations.rewind edit a user message where it is, hiding what followed (ConversationStage.rewoundAt).
// chat-interrupt-settle: conversations.interrupt with settle answers once the turn has ended and an agent stopped with it has gone.
// agent-memory-review: a small model proposes entries from what the user said to or about an agent, each waiting for the user (origin review, AgentMemory.quote); agentMemories.list says and agentMemories.configure sets whether it runs (review).
// mobile-push: a phone may register its own push endpoint (mobile.pushKey, mobile.setPush), which
// core sends encrypted pushes to (docs/MOBILE.md, 通知).
// mobile-push-task-review: mobile.setPush accepts the receiver's task review capability.
// quota-alerts: core sends quota.alert when an account's or New API provider's quota runs low, out or
//   back, and mobile.setPush accepts quotaPairedAt for those pushes.
// new-api-quota: model providers take newApiThreshold and report newApiQuota.
// new-api-quota-refresh: refresh a monitored custom provider's New API quota on demand (modelProviders.refreshQuota).
// worktree-root: new worktrees go under the folder ChatSettings.worktreeRoot picks, checked when set;
//   worktrees laid out before stay where they are and are still listed and cleaned.
// worktree-branch-clean: worktrees.clean takes deleteBranch, and each result may carry the branch's outcome.
// mobile-push-failure-v2: mobile.setPush accepts the phone receiver's failure payload version.
// mobile-push-harmony: mobile.setPush also takes a HarmonyOS phone's Push Kit token, which core
// has a Huawei service account to push to; absent while it has none (docs/MOBILE.md, 鸿蒙推送).
// mobile-translate: a phone that operates may call conversations.translate; translate alone says
// only that the desktop may.
// mobile-conversation-actions: operating phones may archive and delete free conversations.
// mobile-conversation-pin: operating phones may pin them too (conversations.setPinned);
// conversation-pin alone says only that the desktop may.
// mobile-self-revoke: a phone may remove its own pairing (mobile.revoke) and no other device's;
// old cores refuse the call, so the phone offers it only when core says so.
// mobile-todos: a phone reads a conversation's to-dos (todos.list, todos.changed) and, operating,
// ticks them (todos.check); conversation-todos alone says only that the desktop may.
// mobile-routine-run: a phone that operates may start one run of a routine now (routines.runNow),
// as the computer's "run once"; mobile-routines alone says only that it reads them.
// mobile-background: a phone that operates may stop one piece of background work
// (conversations.stopBackground).
// mobile-task-chat-resume: a phone with operate access can ready an existing task chat via tasks.resumeChat.
// chat-interrupt-recovery: interrupt and an explicit process stop can be scoped to a particular session and turn.
// chat-queue-edit-receipt: repeating cancelQueued(requireQueued) also acknowledges a committed withdrawal.
// chat-turn-retry-receipt: retryTurn can reconcile delivery without starting another attempt.
// task-turn-retry: retryTurn for a task chat goes through the task's normal resume path.
// chat-send-attempt: watchChat can look up the receipt for a particular send of the same ref.
// mobile-mentions: a phone that operates may look up what an @ or a / in its input offers: the
// conversation's files (conversations.searchFiles), the agents and teams it may call
// (agentCalls.targets, squadCalls.targets) and the user's own commands (chatCommands.list).
// account-credits: a WorkBuddy account may be given the user's own token, so its credits are read and its day's check-in claimed (accounts.setCredits / clearCredits / setCheckin).
// account-browser-sign-in: a WorkBuddy account may be signed in in the browser, renewed by core (accounts.beginBrowserSignIn / browserSignInState; AgentAccount.creditsFrom).
// account-browser-sign-in-agents: every agent whose descriptor has accountBrowserSignIn may add accounts by signing in in the browser, not WorkBuddy alone.
// account-checkin-status: the account page reads today's check-in and may claim it (accounts.checkinStatus / claimCheckin), and the answer says what the service did or did not say.
// account-own-checkin: an account whose descriptor has accountCheckin (TRAE's) reads and claims the day's check-in with its own sign-in once the user turns it on (accounts.setCheckinEnabled, AgentAccounts.checkinAgents), and may claim it every day for the user it was turned on for (accounts.checkinStatus / claimCheckin / setCheckin); accounts.checkinChanged tells pages what core read or claimed; AccountCheckin.blocked and the device-used outcome say why this computer cannot claim one.
// workbuddy-images: a WorkBuddy conversation may draw with its account's image models (workbuddy.imageModels, workbuddy.drawImage), the credits spent being the account's.
// workbuddy-video: a WorkBuddy conversation may film with its account's video models (workbuddy.videoModels / startVideo / followVideo), the finished video downloaded into the conversation's own folder.
// workbuddy-plugins: the user installs and removes WorkBuddy's plugins from its two marketplaces (workbuddy.plugins / installPlugin / uninstallPlugin); a WorkBuddy start loads what is installed.
// mobile-handoff: a phone may hand a free conversation to another agent (conversations.handoff in MOBILE_METHODS).
// mobile-file-attachments: a phone may upload any file into its conversation for the agent to read (attachments.commitFile).
// default-permission-mode: ChatSettings.defaultPermissionMode, and phones read it through mobile.chatDefaults / mobile.chatDefaultsChanged.
// project-colors: ChatSettings.projectColors, mirrored to phones through mobile.chatDefaults / mobile.chatDefaultsChanged.
// mobile-disabled-agents: ChatSettings.disabledAgents, mirrored to phones through mobile.chatDefaults / mobile.chatDefaultsChanged.
// waiting-members: conversations.list accepts includeWaitingMembers to also return squad, group chat and delegated members currently waiting on the user.
// channels: agents answer colleagues from chat platforms, locked down (channels.*, channelTools.call, Conversation.channel; docs/CHANNELS.md).
// channel-task-reports: a task from a chat platform is followed back in its thread (ChannelFields.reportTasks, channels.taskReports, channels.taskReportsChanged; docs/CHANNEL-LOOP.md).
// channel-follow-ups: in a thread the bot answered and only the asker spoke in, the asker goes on without a mention (ChannelFields.followUps).
// channel-platform-tools: a channel may give its agent the platform's own tools, used as the bot (ChannelFields.platformTools, docLocation, docAccess; channelTools.list).
// channel-task-cards: the owner starts it and the asker accepts or sends it back on the platform's cards (ChannelFields.ownerUsers and taskCards, channels.taskFeedback, channels.continueTask, channels.taskFeedbackChanged).
// wire-log: core can record what passes between it and chat agents (ChatSettings.wireLog) and serves it (debug.*).
// Whether a start may offer running with nothing asked and nothing sandboxed; the conversation
// keeps what its latest start said.
const AllowBypass = z.boolean().optional()
// The mode, model and effort an agent takes over with; absent keeps what it last ran in this chat.
const HandoffOptions = TaskLaunchOptions.pick({ permissionMode: true, model: true, effort: true }).extend({
  references: z.array(ChatReference).max(1000).optional(),
  images: z.array(AttachmentId).max(MAX_CHAT_IMAGES).optional(),
  // Becomes the conversation's (Conversation.modelProvider), and must serve the agent; null puts it
  // on its own account. Needs handoff-provider.
  modelProvider: ModelProviderId.nullable().optional()
})
// One page of a conversation's chat history; `before` fetches the page older than it, null when none is left.
// truncated: a limit cut the oldest stage of the page short, and paging back goes on before it.
// resume: where the stage cut short goes on, for a client that pages through it rather than past
// it: conversations.chatItems with `before` its stage and `beforeItem` its item. Needs chat-page-resume.
const ChatPage = z.object({
  items: ChatItemList, before: z.string().nullable(), truncated: z.boolean().optional(),
  resume: z.object({ stage: z.string().uuid(), item: z.string() }).optional()
})
const ChatPageLimit = z.number().int().min(1).max(1000)
// Browser calls from an agent name the conversation they act for, and a tab of that conversation.
const BrowserConversationRef = z.object({ conversationId: z.string().uuid() })
const BrowserTabRef = BrowserConversationRef.extend({ tabId: BrowserTabId })

export const rpcMethods = {
  'pets.importLocal': { params: z.object({ path: z.string().min(1).max(4096), conflict: PetConflictStrategy.optional(), source: z.enum(['local', 'codex']).optional() }), result: PetImportResult },
  'pets.scanLocal': { params: z.object({}), result: z.array(PetLocalScanCandidate) },
  'pets.communitySearch': { params: PetCommunitySearchParams, result: PetCommunitySearchResult },
  'pets.communityPreview': { params: z.object({ slug: z.string().min(1).max(128), spritesheetUrl: z.string().url().optional(), spriteVersion: z.union([z.literal(1), z.literal(2)]).optional(), thumbnail: z.boolean().optional() }), result: PetCommunityPreviewResult },
  'pets.communityInstall': { params: z.object({ slug: z.string().min(1).max(128), entry: PetCommunityEntry.optional(), conflict: PetConflictStrategy.optional() }), result: PetImportResult },
  'pets.list': { params: z.object({ refresh: z.boolean().optional() }), result: PetLibraryState },
  'pets.install': { params: z.object({ id: PetId }), result: PetLibraryState },
  'pets.cancel': { params: z.object({ id: PetId }), result: Ok },
  'pets.remove': { params: z.object({ id: PetId }), result: PetLibraryState },
  'pets.read': { params: z.object({ id: PetId }), result: PetResourceData },
  'plugins.recommended': { params: z.object({}), result: z.array(RecommendedPlugin) },
  'plugins.installRecommended': { params: z.object({ id: PluginId }), result: PluginInfo },
  // refresh: fetch the index now. Without it an index fetched within the hour answers from memory or disk.
  'plugins.market': { params: z.object({ refresh: z.boolean().optional() }), result: PluginMarket },
  // Installs the release the market lists, checked against its hash and access list; for an installed
  // plugin it is an update, and acceptAccess and approval work as for plugins.install.
  'plugins.installMarket': { params: z.object({ id: PluginId, acceptAccess: z.boolean().optional(), approval: PluginApproval.optional() }), result: PluginInfo },
  'plugins.list': { params: z.object({}), result: z.array(PluginInfo) },
  'plugins.checkUpdates': { params: z.object({ refresh: z.boolean().optional() }), result: z.array(PluginInfo) },
  // approval: what the user was shown (PluginApproval); core installs nothing else. A version that
  // adds to an installed plugin's access beyond it is refused with 'plugin-access-widened' and the
  // old version keeps running. acceptAccess, from a client before approvals, accepts only what core
  // last reported in PluginUpdate.accessAdded for that version. Without either a first install goes
  // ahead as it always did. A package with the id of a plugin installed from elsewhere is refused.
  'plugins.install': { params: z.object({ source: PluginInstallSource, acceptAccess: z.boolean().optional(), approval: PluginApproval.optional() }), result: PluginInfo },
  // A package's manifest facts, staged and thrown away: nothing is installed and no code runs.
  'plugins.inspect': { params: z.object({ source: PluginInstallSource }), result: PluginInspection },
  // The latest stable release's ZIP packages, so a project address can be installed without naming a file.
  'plugins.githubPackages': { params: z.object({ repository: PluginInstallSource.options[1].shape.repository }), result: z.object({ tag: z.string().min(1).max(128), packages: z.array(z.string().min(1).max(200)).min(1).max(50) }) },
  'plugins.update': { params: z.object({ id: PluginId, acceptAccess: z.boolean().optional(), approval: PluginApproval.optional() }), result: PluginInfo },
  'plugins.setEnabled': { params: z.object({ id: PluginId, enabled: z.boolean() }), result: PluginInfo },
  // Only with the developer switch on (ChatSettings.pluginDeveloperMode); path is on core's machine.
  'plugins.installDev': { params: z.object({ path: z.string().min(1).max(4096) }), result: PluginInfo },
  'plugins.inspectDev': { params: z.object({ path: z.string().min(1).max(4096) }), result: PluginInspection },
  // Starts delivering to a plugin whose events were paused after repeated failures.
  'plugins.resumeEvents': { params: z.object({ id: PluginId }), result: PluginInfo },
  // Asks a plugin whose prompt context was paused after failures again (PluginInfo.promptContextPaused).
  'plugins.resumePromptContext': { params: z.object({ id: PluginId }), result: PluginInfo },
  'plugins.reloadDev': { params: z.object({ id: PluginId }), result: PluginInfo },
  // What a version kept on disk asks for, so switching to it can list what it adds; nothing is run.
  'plugins.inspectVersion': { params: z.object({ id: PluginId, version: PluginVersion }), result: PluginInspection },
  // A kept version cannot change on disk, so acceptAccess alone accepts what it adds.
  'plugins.rollback': { params: z.object({ id: PluginId, version: PluginVersion, acceptAccess: z.boolean().optional(), approval: PluginApproval.optional() }), result: PluginInfo },
  // deleteData: also remove what core keeps for it (PluginInfo.hasData); left out, it stays for a
  // reinstall. Its settings and secrets go either way.
  'plugins.uninstall': { params: z.object({ id: PluginId, deleteData: z.boolean().optional() }), result: Ok },
  // page: a page's id, or a frame view's (feature plugin-views): the two share one namespace.
  'plugins.pageFiles': { params: z.object({ id: PluginId, page: PluginPageId }), result: PluginPageFiles },
  // locale: the client's interface language, which the backend gets in its call context.
  // A visible page's live events (feature plugin-page-events), tied to this connection: events is
  // everything it wants, replacing what it asked before; the answer is the part core will send.
  // At most 14 names and 8 subscriptions per connection; no plugin process starts for one.
  'plugins.subscribe': { params: z.object({ id: PluginId, page: PluginPageId, events: PluginPageEventNames }), result: PluginPageSubscribed },
  'plugins.unsubscribe': { params: z.object({ id: PluginId, page: PluginPageId }), result: Ok },
  'plugins.pageCall': { params: z.object({ id: PluginId, page: PluginPageId, method: PluginPageMethod, params: z.unknown(), locale: UiLocale.optional() }), result: z.object({ result: z.unknown() }) },
  // A plugin's own settings (feature plugin-settings): secrets read back only as whether they are set.
  'plugins.settings': { params: z.object({ id: PluginId }), result: PluginSettingsState },
  // Runs one of the plugin's declared commands (feature plugin-commands); args is what the user acted on.
  'plugins.command': { params: z.object({ id: PluginId, command: PluginCommandId, args: PluginCommandArgs.optional(), locale: UiLocale.optional() }), result: PluginCommandResult },
  'plugins.saveSettings': { params: z.object({ id: PluginId, values: PluginSettingsChange }), result: PluginSettingsState },
  // A declarative view's content (feature plugin-views); target: the task or conversation a panel
  // follows, which the plugin must be able to read. Refused for a frame view, whose files and calls
  // go through plugins.pageFiles and plugins.pageCall.
  'plugins.view': { params: z.object({ id: PluginId, view: PluginViewId, target: PluginViewTarget.optional(), locale: UiLocale.optional() }), result: z.object({ view: PluginViewShown }) },
  // Every plugin's badges (feature plugin-badges); plugins.badgesChanged then tells what changes.
  'plugins.badges': { params: z.object({}), result: z.object({ badges: z.array(PluginBadge) }) },
  // Searches one of a plugin's `@` sources, or resolves the item picked (feature plugin-mentions);
  // the answer is the action's. conversationId: the one being written in, which the plugin must be
  // able to read. A newer search of the same source replaces one still waiting to start.
  'plugins.mention': { params: z.intersection(PluginMentionRequest, z.object({ id: PluginId, locale: UiLocale.optional() })), result: PluginMentionAnswer },
  // The Markdown themes and palettes a plugin declares, as parsed JSON (feature plugin-styles): the
  // desktop holds those libraries, and core may be on another machine.
  'plugins.styleFiles': { params: z.object({ id: PluginId }), result: PluginStyleFiles },
  'agentProfiles.list': { params: z.object({}), result: z.array(AgentProfile) },
  // delegationMode left out keeps the saved mode (a writer from before the field); null clears it. groupId: the group a new
  // profile goes in (feature agent-groups); an existing one keeps its own.
  'agentProfiles.save': { params: AgentProfileFields.extend({ id: z.string().uuid().optional(), delegationMode: DelegationMode.nullable().optional(), groupId: z.string().uuid().nullable().optional() }), result: AgentProfile },
  'agentProfiles.draft': { params: AgentProfileDraftAsk, result: AgentProfileDraft },
  'agentProfiles.fetchMarkdown': { params: AgentProfileMarkdownFetch, result: AgentProfileMarkdownFetched },
  'agentProfiles.listMarkdown': { params: AgentProfileMarkdownFetch, result: AgentProfileMarkdownListing },
  'agentProfiles.archive': { params: z.object({ id: z.string().uuid(), archived: z.boolean() }), result: AgentProfile },
  'agentProfiles.deleteCheck': { params: z.object({ id: z.string().uuid() }), result: z.array(AgentProfileDeletionBlocker) },
  'agentProfiles.delete': { params: z.object({ id: z.string().uuid() }), result: z.array(AgentProfileDeletionBlocker) },
  // Its home conversation (feature agent-home): opened once, pinned, started only by its first
  // message, and the same one from then on. resetHome puts the one it has away and opens another.
  'agentProfiles.openHome': { params: z.object({ id: z.string().uuid() }), result: Conversation },
  'agentProfiles.resetHome': { params: z.object({ id: z.string().uuid() }), result: Conversation },
  'agentProfiles.work': { params: z.object({ id: z.string().uuid() }), result: AgentWork },
  'agentProfiles.available': { params: ConversationRef, result: z.array(AgentProfile) },
  // Groups the Agents page files saved agents under (feature agent-groups), by name. Deleting one
  // leaves its agents ungrouped; setGroup moves agents into one, or out of any with null.
  'agentGroups.list': { params: z.object({}), result: z.array(AgentGroup) },
  'agentGroups.save': { params: z.object({ id: z.string().uuid().optional(), name: AgentGroupName }), result: AgentGroup },
  'agentGroups.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  'agentProfiles.setGroup': { params: z.object({ ids: z.array(z.string().uuid()).min(1).max(500), groupId: z.string().uuid().nullable() }), result: z.array(AgentProfile) },
  // A saved agent's memory (see agent-memory.ts), as the user reads and edits it. enabled: whether
  // its conversations run with it; off keeps the entries. save adds an entry, or rewrites the one
  // named, as the user's own and in use at once; project: a project's path (core files it under its
  // main checkout), or null for everywhere. accept puts a waiting entry to use. Needs agent-memory.
  // review: whether the review proposes entries for it; a core without agent-memory-review leaves
  // it out. configure sets either or both.
  'agentMemories.list': { params: z.object({ profileId: z.string().uuid() }), result: z.object({ memories: z.array(AgentMemory), enabled: z.boolean(), review: z.boolean().optional() }) },
  'agentMemories.save': { params: z.object({ profileId: z.string().uuid(), id: MemoryId.optional(), text: MemoryInput, project: z.string().min(1).max(4096).nullable() }), result: AgentMemory },
  'agentMemories.remove': { params: z.object({ id: MemoryId }), result: Ok },
  'agentMemories.accept': { params: z.object({ id: MemoryId }), result: AgentMemory },
  'agentMemories.clear': { params: z.object({ profileId: z.string().uuid() }), result: Ok },
  'agentMemories.configure': { params: z.object({ profileId: z.string().uuid(), enabled: z.boolean().optional(), review: z.boolean().optional() }), result: Ok },
  // The same memory as an agent writes it, through Antumi's MCP server acting for a conversation:
  // core works out whose memory that is, where the entry applies and whether it waits for the user.
  // scope: absent, the conversation's project when it has exactly one, else everywhere. replaces:
  // an entry this one takes the place of. Nothing here says how fresh the memory the agent read
  // was: core goes by what it recorded when it gave the conversation its note. note: a caller
  // leaving an entry for an agent it may call. agentMemories.scope answers with the memory the
  // conversation runs with, null when it runs with none: its agent is then given no tool for one.
  // forget answers with the words of the entry it removed (text), which an older core leaves out.
  // readHistory: the history tools handed the conversation's agent what these conversations said
  // and what these tasks say of themselves; core counts it as outside content having reached the
  // conversation where any of them holds text from outside.
  'agentMemories.scope': { params: z.object({ conversationId: z.string().uuid() }), result: ConversationMemory.nullable() },
  'agentMemories.remember': { params: z.object({ conversationId: z.string().uuid(), text: MemoryInput, scope: MemoryScope.optional(), replaces: MemoryId.optional() }), result: MemoryWrite },
  'agentMemories.forget': { params: z.object({ conversationId: z.string().uuid(), id: MemoryId }), result: Ok.extend({ text: z.string().optional() }) },
  'agentMemories.note': { params: z.object({ conversationId: z.string().uuid(), profileId: z.string().uuid(), text: MemoryInput, scope: MemoryScope.optional() }), result: MemoryWrite },
  'agentMemories.readHistory': { params: z.object({ conversationId: z.string().uuid(), conversations: z.array(z.string().min(1).max(100)).max(200).optional(), tasks: z.array(z.string().min(1).max(100)).max(200).optional() }), result: Ok },
  // read: from the caller's own status tool, whose reading returns the finished results it sees.
  'agentCalls.list': { params: ConversationRef.extend({ read: z.boolean().optional() }), result: z.array(AgentCall) },
  // Profiles and ready agents a conversation can delegate to, with their quota (feature direct-agent-calls).
  'agentCalls.targets': { params: ConversationRef, result: z.array(DelegationTarget) },
  // A saved profile by profileId, or, on a core with direct-agent-calls, an agent as it is.
  'agentCalls.dispatch': { params: ConversationRef.extend({ profileId: z.string().uuid().optional(), ...DirectAgentCall.partial().shape, instruction: AgentCall.shape.instruction, ref: z.string().min(1).max(200).optional(), workspace: AgentCallWorkspace.optional(), scope: AgentCallScope.optional(), permissionMode: DelegationMode.optional(), serviceTier: ChatServiceTierId.optional() }), result: AgentCall },
  'agentCalls.cancel': { params: ConversationRef.extend({ callId: z.string().uuid() }), result: AgentCall },
  // A call that stopped short, taken up again in its own conversation where it left off, with what
  // the user adds; and, before that, what going on would mean. Needs agent-call-resume.
  'agentCalls.resumeCheck': { params: ConversationRef.extend({ callId: z.string().uuid() }), result: AgentCallResumeCheck },
  'agentCalls.resume': { params: ConversationRef.extend({ callId: z.string().uuid(), note: z.string().trim().max(4000).optional() }), result: AgentCall },
  // The caller passing a word on to its member at work: into the turn the member runs, as the
  // user's own message there goes, or refused with the reason. Needs managed-steer.
  'agentCalls.steer': { params: ConversationRef.extend({ callId: z.string().uuid(), text: z.string().trim().min(1).max(4000) }), result: Ok },
  // Interrupts a member at work and puts its call back in the queue to go on, in the same
  // conversation, with the user's note: one step, so the caller is never told it was cancelled.
  // Needs agent-call-redirect.
  'agentCalls.redirect': { params: ConversationRef.extend({ callId: z.string().uuid(), note: z.string().trim().min(1).max(4000) }), result: AgentCall },
  // Answers a member's open question and has it go on: by the caller's tool, or the user from the
  // delegation card (by left out). questionId: the one answered, refused if it is no longer open.
  // Needs agent-call-questions.
  // On a core with task-calls, callId may be a task call's, which answers with that call.
  'agentCalls.reply': { params: ConversationRef.extend({ callId: z.string().uuid(), questionId: z.string().uuid().optional(), answer: CallerAnswerText, by: CallerQuestionAnswerer.optional() }), result: z.union([AgentCall, TaskCall]) },
  // A delegated member's question to its caller, by the member's conversation (id); it then ends
  // its turn and waits. Needs agent-call-questions; with task-calls, a handed-out task's
  // conversation asks the conversation that handed it out.
  'conversations.askCaller': { params: ConversationRef.extend({ text: CallerQuestionText, options: CallerQuestionOptions.optional() }), result: CallerQuestion },
  'squadCalls.targets': { params: ConversationRef, result: z.array(SquadCallTarget) },
  'squadCalls.dispatch': { params: ConversationRef.extend({ squadId: z.string().uuid(), instruction: z.string().trim().min(1).max(20000), ref: z.string().min(1).max(200), images: z.array(AttachmentId).max(MAX_TASK_IMAGES).optional(), permissionMode: DelegationMode.optional() }), result: SquadCall },
  'squadCalls.list': { params: ConversationRef.extend({ read: z.boolean().optional() }), result: z.array(SquadCall) },
  'squadCalls.cancel': { params: ConversationRef.extend({ callId: z.string().uuid() }), result: SquadCall },
  // A board task handed out by a conversation (feature task-calls): given to a saved agent
  // (profileId) or an agent as it is (agent, with model, effort and provider), in some of the
  // conversation's projects (its writable ones when left out), planning first where plan is set.
  // ref: the caller's own; the same one again returns the task it made.
  'taskCalls.dispatch': { params: ConversationRef.extend({ title: TaskCallTitle, brief: TaskCallBrief, projects: z.array(z.string().trim().min(1).max(4000)).min(1).max(MAX_TASK_REPOS).optional(),
    profileId: z.string().uuid().optional(), ...DirectAgentCall.omit({ capability: true }).partial().shape, plan: z.boolean().optional(), ref: z.string().min(1).max(200), permissionMode: DelegationMode.optional() }), result: TaskCall },
  // read: from the caller's own status tool, whose reading returns the outcomes it sees.
  'taskCalls.list': { params: ConversationRef.extend({ read: z.boolean().optional() }), result: z.array(TaskCall) },
  // A follow-up to the task's conversation: the caller's (by left out), or the user's sending it back at review.
  'taskCalls.message': { params: ConversationRef.extend({ callId: z.string().uuid(), text: TaskCallMessageText, by: CallerQuestionAnswerer.optional() }), result: TaskCall },
  'taskCalls.cancel': { params: ConversationRef.extend({ callId: z.string().uuid() }), result: TaskCall },
  // The call a task's conversation (id) works on; null for one no conversation handed out.
  'taskCalls.ofConversation': { params: ConversationRef, result: TaskCall.nullable() },
  'squads.list': { params: z.object({}), result: z.array(Squad) },
  'squads.create': { params: SquadFields, result: Squad },
  'squads.update': { params: SquadFields.safeExtend({ id: z.string().uuid() }), result: Squad },
  'squads.archive': { params: z.object({ id: z.string().uuid(), archived: z.boolean() }), result: Squad },
  'squads.activeRuns': { params: z.object({}), result: z.array(SquadRun) },
  'squads.runs': { params: TaskRef, result: z.array(SquadRun) },
  // planFirst: the leader plans with the user before the squad runs; the squad then starts on the
  // approved plan with plan set. Needs squad-leader-planning.
  'squads.start': { params: TaskRef.extend({ squadId: z.string().uuid(), permissionMode: ChatPermissionMode.optional(), allowBypass: AllowBypass, plan: SquadPlanRef.optional(), planFirst: z.boolean().optional() }), result: Task },
  'squads.control': { params: z.object({ id: z.string().uuid(), action: z.enum(['stop', 'resume']) }), result: SquadRun },
  'squads.grantBypass': { params: z.object({ id: z.string().uuid() }), result: SquadRun },
  'squads.setPermissionMode': { params: z.object({ id: z.string().uuid(), permissionMode: ChatPermissionMode }), result: SquadRun },
  'squads.setMemberModel': { params: TaskLaunchOptions.pick({ model: true, effort: true }).required().extend({ id: z.string().uuid(), memberId: z.string().uuid() }), result: SquadRun },
  'squads.retry': { params: z.object({ id: z.string().uuid(), workId: z.string().uuid() }), result: SquadRun },
  'squads.roster': { params: ConversationRef, result: SquadRun.nullable() },
  'squads.dispatch': { params: ConversationRef.extend({ memberId: z.string().uuid(), instruction: SquadWork.shape.instruction, capability: SquadWork.shape.capability, retryOf: z.string().uuid().optional(), splitOf: z.string().uuid().optional(), scope: SquadWork.shape.scope }), result: SquadWork },
  // The leader taking over the one piece a member's refusal was right about, to write itself once the
  // rest has been delivered, while the run goes on without it.
  'squads.takeOver': { params: ConversationRef.extend({ workId: z.string().uuid(), reason: z.string().trim().min(1).max(2000) }), result: SquadRun },
  'squads.finish': { params: ConversationRef.extend({
    summary: z.string().trim().min(1).max(20000),
    // Failed works the leader gives up on with the delivery: each is marked dismissed with a note,
    // the summary has to say what was left out, and none of them holds the run back any more.
    acknowledgeFailures: z.array(z.string().uuid()).max(100).optional()
  }), result: Ok },
  'git.openProject': { params: z.object({ path: z.string().min(1) }), result: GitProject },
  'git.status': { params: GitTarget, result: GitStatus },
  'git.favorite': { params: gitParams({ ref: GitBranch.shape.ref, favorite: z.boolean() }), result: Ok },
  'git.history': { params: gitParams({ ref: z.string(), query: z.string().max(500).default(''), offset: z.number().int().nonnegative().default(0), tips: z.array(z.string()).optional() }), result: GitHistory },
  'git.detail': { params: gitParams({ sha: z.string(), parent: z.string().optional() }), result: GitDetail },
  // The local and remote branches holding a commit, apart from its detail: on a large repository
  // walking every branch takes a moment the detail need not wait for.
  'git.containing': { params: gitParams({ sha: z.string() }), result: z.array(z.object({ name: z.string(), remote: z.boolean() })) },
  'git.diff': { params: gitParams({ base: z.string().nullable(), sha: z.string(), file: z.string() }), result: FileDiff },
  'git.compare': { params: gitParams({ ref: z.string(), direct: z.boolean().default(false) }), result: GitComparison },
  'git.execute': { params: gitParams({ action: GitAction }), result: GitResult },
  // Needs git-push-target.
  'git.outgoing': { params: gitParams({ remote: z.string().min(1).max(200), name: z.string().min(1).max(500) }), result: GitOutgoing },
  // A message for committing everything the repo holds, written by the target's agent from the diff,
  // the project's commit rules and its last commits, as a quick request on the model picked (else
  // its cheapest). Needs commit-message.
  'git.commitMessage': { params: gitParams({ model: z.string().trim().min(1).max(200).optional() }), result: z.object({ message: z.string(), model: z.string().nullable() }) },
  'system.hello': {
    params: z.object({
      protocolVersion: z.number().int(),
      // Core's phone gateway, for the paired phone this connection carries: core then holds it to
      // what MOBILE_METHODS lets that device do. Needs mobile.
      // channel-tools: Antumi's MCP server for a conversation opened for a chat platform's asker,
      // which then may call channelTools.call for that conversation and nothing else. Needs channels.
      client: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('mobile'), deviceId: z.string().min(1).max(100) }),
        z.object({ kind: z.literal('channel-tools'), conversationId: z.string().uuid() })
      ]).optional(),
      // What this client reads beyond the protocol version (CLIENT_READS), so core sends it nothing
      // its schemas would refuse; an older core ignores it, an older client names nothing.
      reads: z.array(z.string().max(100)).max(100).optional()
    }),
    result: z.object({
      protocolVersion: z.number().int(),
      serverVersion: z.string(),
      features: z.array(z.string()).optional(),
      // The home folder of the user core runs as, which project paths are under: core may run on
      // another machine than the app. Older cores leave it out.
      home: z.object({ path: z.string(), windows: z.boolean() }).optional(),
      // Where worktrees go while ChatSettings.worktreeRoot is null. Needs worktree-root.
      worktreesDefault: z.string().optional(),
      // The largest frame this core accepts on one message, so a client can pre-check a large
      // request before sending. Older cores leave it out.
      maxFrameBytes: z.number().int().positive().optional()
    })
  },
  'system.awakeStatus': { params: z.object({}), result: ComputerAwakeStatus },
  'support.starStatus': { params: z.object({}), result: ProjectStarStatus },
  'support.star': { params: z.object({ identity: ProjectStarIdentity }), result: ProjectStarResult },
  // Each takes the conversation whose folders the files belong to, or the folders themselves
  // (feature project-files); one of the two.
  'files.resolve': { params: FileScopeParams.extend({ path: z.string().min(1).max(32_768) }), result: ResolvedFile.nullable() },
  'files.read': { params: FileScopeParams.extend({ path: z.string().min(1).max(32_768) }), result: FileRead },
  'visualizations.read': { params: z.object({ conversationId: z.string().uuid(), stageId: z.string().uuid(), path: z.string().min(1).max(32_768) }), result: VisualizationFile.nullable() },
  'previews.directory': { params: AgentPreviewRef.pick({ conversationId: true }), result: z.object({ path: z.string() }) },
  'previews.check': { params: AgentPreviewRef, result: z.object({ external: z.boolean() }) },
  'previews.grant': { params: AgentPreviewRef, result: Ok },
  'previews.read': { params: AgentPreviewRef.extend({ resource: z.string().min(1).max(32_768).optional() }), result: z.object({ data: z.string() }).nullable() },
  'files.list': { params: FileScopeParams.extend({ path: z.string().min(1).max(32_768) }), result: DirectoryListing },
  'files.write': {
    params: FileScopeParams.extend({ path: z.string().min(1).max(32_768), text: z.string().max(MAX_FILE_PREVIEW_BYTES), expectedMtimeMs: z.number().nullable() }),
    result: FileWrite
  },
  'system.setAwakeMode': { params: z.object({ mode: ComputerAwakeMode }), result: ComputerAwakeStatus },
  'system.agentProxyStatus': { params: z.object({ refresh: z.boolean().optional() }), result: AgentProxyStatus },
  'system.testAgentProxy': { params: z.object({ settings: AgentProxySettings.pick({ mode: true, manual: true }).optional(), targetUrl: z.string().trim().url().max(500).optional() }), result: AgentProxyTestResult },
  'system.chatSettings': { params: z.object({}), result: ChatSettings },
  'system.setChatSettings': { params: ChatSettings.partial(), result: ChatSettings },
  // The vaults Obsidian's registry lists on this machine, the open one first; none headless.
  'knowledge.vaults': { params: z.object({}), result: z.array(KnowledgeVault) },
  'knowledge.inspect': { params: z.object({ path: z.string().min(1).max(32_768) }), result: KnowledgeFolder },
  'skills.list': { params: z.object({}), result: z.array(SkillRepo) },
  'skills.recommended': { params: z.object({}), result: z.array(RecommendedSkillRepo) },
  // The skills in the folders agents load by themselves (~/.claude/skills and the like), as they are.
  'skills.local': { params: z.object({}), result: z.array(LocalSkillFolder) },
  // Searches the open skills.sh registry (feature skills-search); results install over the same
  // git path as the rest, so a hit is the repository the skill lives in, not the skill alone.
  'skills.search': { params: z.object({ query: z.string().trim().min(1).max(200) }), result: z.array(SkillSearchResult) },
  // Clones the repository and pins it at its head; https only.
  'skills.install': { params: z.object({ url: z.string().trim().min(1).max(500) }), result: SkillRepo },
  // Import a single SKILL.md folder on the machine running core.
  'skills.importFolder': { params: z.object({ path: z.string().min(1).max(32_768) }), result: SkillRepo },
  'skills.setActivation': { params: z.object({ id: SkillRepoId, activation: SkillActivation }), result: SkillRepo },
  // The pinned README, or the manifest itself for a single imported folder.
  'skills.readme': { params: z.object({ id: SkillRepoId }), result: z.object({ text: z.string().nullable() }) },
  // Fetches and tells what an update would bring, without moving the pin.
  'skills.checkUpdate': { params: z.object({ id: SkillRepoId }), result: SkillUpdateCheck },
  // Moves the pin to the commit the user saw in the check.
  'skills.update': { params: z.object({ id: SkillRepoId, commit: CommitSha, allowUnavailable: z.boolean().optional() }), result: SkillRepo },
  'skills.rollback': { params: z.object({ id: SkillRepoId }), result: SkillRepo },
  'skills.remove': { params: z.object({ id: SkillRepoId }), result: Ok },
  'mcpServers.list': { params: z.object({}), result: z.array(McpServer) },
  // Adds a server, or replaces one (previousName), from the next start of each agent it goes to.
  'mcpServers.save': { params: McpServerInput, result: McpServer },
  'mcpServers.setEnabled': { params: z.object({ name: McpServerName, enabled: z.boolean() }), result: McpServer },
  'mcpServers.remove': { params: z.object({ name: McpServerName }), result: Ok },
  // Connects to a saved server as an agent would and lists its tools.
  'mcpServers.probe': { params: z.object({ name: McpServerName }), result: McpProbe },
  // The servers Claude, Codex and Cursor have in their own configuration, and taking some in.
  'mcpServers.importable': { params: z.object({}), result: z.array(McpImportCandidate) },
  'mcpServers.import': { params: z.object({ items: z.array(McpImportItem).min(1).max(64), agents: z.array(AgentKind) }), result: z.array(McpServer) },
  // Native and desktop histories outside Antumi; importing again merges new and completed records.
  'sessionImports.list': { params: z.object({}), result: z.object({ sessions: z.array(ExternalSession), warnings: z.array(z.object({ agent: AgentKind, message: z.string() })).optional() }) },
  'sessionImports.import': { params: z.object({ sessions: z.array(ExternalSessionRef).min(1).max(100) }), result: z.object({ conversations: z.array(Conversation) }) },
  'modelProviders.previewCcSwitch': { params: z.object({ directory: z.string().trim().max(4096).optional() }), result: ProviderImportPreview },
  'modelProviders.importCcSwitch': { params: z.object({ token: z.string().min(1).max(100), ids: z.array(z.string().min(1).max(100)).min(1).max(500) }), result: ProviderImportResult },
  'modelProviders.list': { params: z.object({}), result: z.array(ModelProvider) },
  // Adds a provider (id null) or replaces one, from the next start of each agent on it.
  'modelProviders.save': { params: ModelProviderInput, result: ModelProvider },
  'modelProviders.remove': { params: z.object({ id: ModelProviderId }), result: Ok },
  // One small request per endpoint and model, as an agent would send it.
  'modelProviders.probe': { params: z.object({ id: ModelProviderId }), result: ModelProviderProbe },
  // The models the endpoints list, before or after the provider is saved.
  'modelProviders.fetchModels': { params: ModelProviderModelsQuery, result: ModelProviderModels },
  // Re-reads a monitored custom provider's New API quota on demand.
  'modelProviders.refreshQuota': { params: z.object({ id: ModelProviderId }), result: ModelProvider },
  // Settings carried between two homes: what is exported, what an import would change, and the
  // import itself. Credentials never travel; they are kept where they are or filled in again.
  'config.export': { params: z.object({ categories: z.array(ConfigTransferCategory).min(1).max(6).optional() }), result: ConfigTransferBundle },
  // content: the file as the user picked it. pathMappings: folders chosen here, so the actions shown
  // account for where each project will live. Parsing never looks a path up, runs an MCP command,
  // opens a URL or writes.
  'config.previewImport': { params: ConfigTransferPreviewRequest, result: ConfigTransferPreview },
  // conflicts: keep the target's own entry or overwrite it; pathMappings: a folder here for one there.
  'config.import': { params: ConfigTransferImportRequest, result: ConfigTransferImportResult },
  'accounts.list': { params: z.object({}), result: AgentAccounts },
  // Adds an account and signs it in, in a terminal (terminals.*) the user follows; the account is
  // there, signed out, until the sign-in ends well.
  // With key, for an agent that takes API keys (its descriptor's accountKeys): signed in with it at
  // once, and no terminal. Needs account-keys.
  'accounts.add': { params: z.object({ agent: AgentKind, label: z.string().trim().max(60).nullable(), key: AccountKey.optional(), site: z.string().min(1).max(20).optional(), browserEdition: z.string().min(1).max(40).optional() }), result: z.object({ account: AgentAccount, terminal: Terminal.optional() }) },
  // Replaces the API key, or the edition, of an account that signs in with one. Needs account-keys.
  'accounts.setKey': { params: AccountRef.extend({ key: AccountKey }), result: AgentAccount },
  // The token and user id the user gives a WorkBuddy account so that its credits are read and, where it is on, its day's check-in
  // is claimed (docs/WORKBUDDY.md); kept as the key is, never sent back. Needs account-credits.
  'accounts.setCredits': { params: AccountRef.extend({ credits: AccountCredits }), result: AgentAccount },
  // Begins the account's sign-in in the browser, as WorkBuddy's own app does it: gives the page to open, and goes on waiting for the
  // user to finish there (up to five minutes); accounts.browserSignInState says how it stands. The session is kept and renewed by
  // core. Needs account-browser-sign-in.
  'accounts.beginBrowserSignIn': { params: AccountRef, result: z.object({ url: z.string() }) },
  'accounts.browserSignInState': { params: AccountRef, result: BrowserSignInState },
  // The image models the WorkBuddy account a conversation runs as lists, and a drawing with one of them, the pictures stored as
  // attachments. Only for a conversation of the WorkBuddy agent; the credits are that account's. Needs workbuddy-images.
  'workbuddy.imageModels': { params: z.object({ conversationId: z.string().uuid() }), result: z.object({ models: z.array(z.object({ id: z.string(), name: z.string(), edits: z.boolean() })) }) },
  'workbuddy.drawImage': { params: z.object({ conversationId: z.string().uuid(), model: z.string().min(1).max(100), prompt: z.string().min(1).max(4000), size: z.string().max(20).optional(), count: z.number().int().min(1).max(4).optional(), quality: z.string().max(20).optional() }), result: z.object({ images: z.array(ChatImage), model: z.string() }) },
  // The video models the WorkBuddy account a conversation runs as lists (with what each takes), a video started with one, and a task
  // followed: while it goes, its state; once done, the video downloaded into the conversation's folder and its path. The credits are
  // the account's. Needs workbuddy-video.
  'workbuddy.videoModels': { params: z.object({ conversationId: z.string().uuid() }), result: z.object({ models: z.array(z.object({ id: z.string(), name: z.string(), fromImage: z.boolean(), resolutions: z.array(z.string()), ratios: z.array(z.string()), seconds: z.array(z.number()), audio: z.enum(['switchable', 'always-on', 'none']), maxPrompt: z.number() })) }) },
  'workbuddy.startVideo': { params: z.object({ conversationId: z.string().uuid(), model: z.string().min(1).max(100), prompt: z.string().min(1).max(2500), negativePrompt: z.string().max(2500).optional(), seconds: z.number().int().min(1).max(60).optional(), resolution: z.string().max(10).optional(), aspectRatio: z.string().max(10).optional(), sound: z.boolean().optional(), firstFrame: z.string().max(15_000_000).optional(), lastFrame: z.string().max(15_000_000).optional() }), result: z.object({ task: z.string(), model: z.string() }) },
  'workbuddy.followVideo': { params: z.object({ conversationId: z.string().uuid(), task: z.string().min(3).max(300) }), result: z.discriminatedUnion('state', [z.object({ state: z.literal('waiting') }), z.object({ state: z.literal('running') }), z.object({ state: z.literal('failed'), error: z.string() }), z.object({ state: z.literal('done'), path: z.string(), credits: z.number().nullable() })]) },
  // WorkBuddy's plugins: those its two marketplaces offer (downloaded on the first ask) and which are installed; installing or
  // removing one, which takes effect from the next WorkBuddy start. They are third-party code the agent runs. Needs workbuddy-plugins.
  'workbuddy.plugins': { params: z.object({}), result: z.object({ plugins: z.array(WorkbuddyPlugin) }) },
  'workbuddy.installPlugin': { params: z.object({ id: z.string().min(3).max(210) }), result: WorkbuddyPlugin },
  'workbuddy.uninstallPlugin': { params: z.object({ id: z.string().min(3).max(210) }), result: z.object({ ok: z.literal(true) }) },
  // Takes the token away: no balance is read and no check-in claimed. Needs account-credits.
  'accounts.clearCredits': { params: AccountRef, result: AgentAccount },
  // Whether the account claims each day's check-in by itself (only where the service has one, and a token is held). Needs account-credits;
  // with the account's own sign-in instead of a token, account-own-checkin.
  'accounts.setCheckin': { params: AccountRef.extend({ checkin: z.boolean() }), result: AgentAccount },
  // Turns on or off the check-in of an agent whose accounts claim it with their own sign-in (descriptor accountCheckin): off,
  // nothing reads their sign-in for it, and every account's daily claim goes off with it. Needs account-own-checkin.
  'accounts.setCheckinEnabled': { params: z.object({ agent: AgentKind, enabled: z.boolean() }), result: AgentAccounts },
  // Today's check-in on the service that has one, read for the account with the token it holds. Says which day (and zone) it
  // is for, and never turns an unanswered field into "not checked in". Needs account-checkin-status.
  'accounts.checkinStatus': { params: AccountRef, result: AccountCheckin },
  // Claims today's, once the service says it is open and not yet done; the answer says what happened and where today stands.
  // The account's balance is read again when this call claimed it. Needs account-checkin-status.
  'accounts.claimCheckin': { params: AccountRef, result: AccountCheckinClaim },
  // The web address an account's sign-in terminal printed for the user to open (account-sign-in-link), while
  // that sign-in runs; null before it prints one or once it is over. Read from what the terminal printed, not
  // from the screen, so a terminal that wraps it at its width, as every Windows and Mac one does, still gives
  // it whole.
  'accounts.signInLink': { params: AccountRef, result: z.object({ url: z.string().nullable() }) },
  // Signs an account in again, in a terminal.
  'accounts.login': { params: AccountRef, result: Terminal },
  'accounts.rename': { params: AccountRef.extend({ label: z.string().trim().max(60).nullable() }), result: AgentAccount },
  // Signs it out and drops its folder; the default account stays.
  'accounts.remove': { params: AccountRef, result: Ok },
  // The account the agent's next processes start on; those running keep theirs.
  'accounts.activate': { params: AccountRef, result: AgentAccounts },
  'accounts.setAutoSwitch': { params: z.object({ autoSwitch: z.boolean() }), result: AgentAccounts },
  // What of git and the agent CLIs core finds on its path; the last answer, unless asked to look again.
  'system.environment': { params: z.object({ refresh: z.boolean().optional() }), result: Environment },
  'system.agentCliStatus': { params: z.object({ agent: AgentKind.optional(), refresh: z.boolean().optional() }), result: AgentCliStatusList },
  'system.upgradeAgentCli': { params: z.object({ agent: AgentKind }), result: AgentCliUpgrade },
  'system.cancelAgentCliUpgrade': { params: z.object({ agent: AgentKind }), result: AgentCliStatus },
  'system.installAgentCli': { params: z.object({ agent: AgentKind }), result: Terminal },
  // A conversation's wire log: one stage's page (the newest stage without stageId), and the stages that have one.
  'debug.wire': { params: ConversationRef.extend({ stageId: z.string().optional(), before: z.number().int().nonnegative().optional() }), result: WirePage },
  // New entries of the conversation's wire log arrive as debug.wireEntries while watched.
  'debug.watchWire': { params: ConversationRef, result: Ok },
  'debug.unwatchWire': { params: ConversationRef, result: Ok },
  'debug.wireUsage': { params: z.object({}), result: WireUsage },
  // Deletes every wire log; what is left, which a stage still writing may already have added to.
  'debug.clearWire': { params: z.object({}), result: WireUsage },
  'tasks.list': {
    params: z.object({ status: TaskStatus.optional() }),
    result: z.array(Task)
  },
  'tasks.get': { params: TaskRef, result: Task },
  'tasks.create': {
    params: CreateTaskFields,
    result: Task
  },
  'tasks.update': {
    params: TaskFields.extend({
      id: TaskRef.shape.id,
      title: TaskTitle.optional(),
      autoRun: z.boolean().optional(),
      // Replaces the task's launch (see Task.launch); core clears it when the agent changes.
      launch: TaskLaunchOptions.optional(),
      // Where each named repo's branch is to start (see TaskRepo.startRef); others keep theirs.
      starts: z.array(z.object({ path: z.string().trim().min(1), ref: z.string().min(1).max(500).nullable() })).max(MAX_TASK_REPOS).optional(),
      // Which named additional projects are only read, for reference (see TaskRepo.reference).
      references: z.array(z.object({ path: z.string().trim().min(1), reference: z.boolean() })).max(MAX_TASK_REPOS).optional()
    }),
    result: Task
  },
  // What each of the task's repos could start from, read from git on every call.
  'tasks.startOptions': { params: TaskRef, result: z.array(RepoStartOptions) },
  'tasks.move': { params: TaskRef.extend({ status: TaskStatus }), result: Task },
  // Starts a task handed in or accepted over from scratch (checkRedo): its work so far goes on a
  // branch of its own, its branch starts again, and it is pending, with the reason for its next
  // agent. Returns the task. Before task-redo-in-place, it returned a new task that took over.
  'tasks.redo': { params: TaskRef.extend({ reason: z.string().trim().max(500).optional() }), result: Task },
  // Gives a task up (checkCancel): its agent stops, what it did stays. Needs task-cancel.
  'tasks.cancel': { params: TaskRef.extend({ reason: z.string().trim().max(500).optional() }), result: Task },
  // Brings a cancelled task back (checkReopen, reopenStatus). Needs task-cancel.
  'tasks.reopen': { params: TaskRef, result: Task },
  // A task runs in its chat. start plans first, then carries the plan out in the task's worktree,
  // or only plans while its dependencies are unfinished. resumeChat readies its agent before a
  // message, reopening a finished task as continuing does. submit hands a running one in for
  // review. savePlan keeps a plan-only stage's plan for when the task can run.
  'tasks.start': { params: TaskRef.extend({ allowBypass: AllowBypass }).extend(TaskLaunchOptions.shape), result: Task },
  'tasks.resumeChat': { params: TaskRef.extend({ allowBypass: AllowBypass }), result: Task },
  'tasks.submit': { params: TaskRef, result: Task },
  // Gives the task to another agent, which goes on with its chat at once from a handoff (see checkTaskHandoff).
  'tasks.handoff': { params: TaskRef.extend({ agent: AgentKind, note: z.string().max(10000), allowBypass: AllowBypass }).extend(HandoffOptions.shape), result: Task },
  'tasks.savePlan': { params: TaskRef.extend({ stageId: z.string().uuid(), requestId: z.string().min(1).max(200) }), result: Task },
  // Durable progress note for a task: the worker can leave next steps, and a fresh session can
  // resume from it without replaying the overflowing transcript.
  'tasks.saveCheckpoint': { params: TaskRef.extend({ summary: z.string().trim().min(1).max(12000), nextSteps: z.array(z.string().trim().min(1).max(1000)).max(12).optional() }), result: Task },
  'tasks.continueFromCheckpoint': { params: TaskRef, result: Task },
  'tasks.delete': { params: TaskRef, result: Ok },
  // Appended on the server, so uploads that finish together do not overwrite each other.
  'tasks.addImages': { params: TaskRef.extend({ images: z.array(ImageRef).min(1).max(MAX_TASK_IMAGES) }), result: Task },
  'tasks.updateImage': { params: TaskRef.extend({ attachmentId: AttachmentId, name: ImageRef.shape.name }), result: Task },
  'tasks.removeImage': { params: TaskRef.extend({ attachmentId: AttachmentId }), result: Task },
  // Each repo's worktree, read on every call. A repo without one yet has no branch. Older cores lack it.
  'tasks.branches': { params: TaskRef, result: z.array(ProjectHead) },
  // What the agent changed in each worktree since its branch started, read on every call.
  'tasks.changes': { params: TaskRef, result: z.array(RepoChanges) },
  // One file of those changes; `repo` is the path the user picked, `file` a path from the change list.
  'tasks.diff': { params: TaskRef.extend({ repo: z.string().min(1), file: z.string().min(1) }), result: FileDiff },
  'conversations.list': { params: z.object({ includeTasks: z.boolean().optional(), includeSquads: z.boolean().optional(), includeDelegates: z.boolean().optional(), includeWaitingMembers: z.boolean().optional() }), result: z.array(Conversation) },
  'conversations.get': { params: ConversationRef, result: Conversation },
  // Why the conversation's latest start failed, as redacted plain text for a bug report; null
  // unless that start failed while launching its agent (kept in memory only, so none after a restart).
  'conversations.startReport': { params: ConversationRef, result: z.object({ text: z.string() }).nullable() },
  'conversations.configuration': { params: ConversationRef, result: ConversationConfiguration },
  // Whether a process runs under an agent process Antumi started for the conversation and that still
  // runs, which Antumi's MCP server asks of itself before acting for it; null: core cannot tell (an
  // older daemon). A channel-tools connection may ask it for its own conversation. Needs agent-process-check.
  'conversations.ownsProcess': { params: ConversationRef.extend({ pid: z.number().int().positive() }), result: z.object({ owns: z.boolean().nullable() }) },
  // A parent's helper, reached here because list and search exclude it. Needs conversation-helper.
  'conversations.helper': { params: ConversationRef, result: Conversation.nullable() },
  'conversations.create': {
    // permissionMode, model and effort: what the first start begins with, from what the agent has.
    params: z.object({
      agent: AgentKind,
      profileId: z.string().uuid().optional(),
      // Primary (cwd) first; other directories are available to the agent in place.
      projectPaths: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS),
      // Each project, which must then be a git repo, gets a worktree on a new branch from its HEAD,
      // and the conversation works there instead. Needs conversation-worktrees.
      worktree: z.boolean().optional(),
      // The primary project's branch, by full name (refs/heads/… or refs/remotes/…): with a
      // worktree, the one it starts from (a remote one fetched first); without, the one the project
      // is switched to before the agent starts, as conversations.switchBranch would. Needs
      // conversation-start-branch.
      branch: z.string().trim().min(1).max(500).optional(),
      allowBypass: AllowBypass,
      permissionMode: ChatPermissionMode.optional(),
      deferStart: z.boolean().optional(),
      // With deferStart, save model and workspace preparation for the first continue. Needs deferred-workspace.
      deferWorkspace: z.boolean().optional(),
      helperOf: z.string().uuid().optional(),
      // With helperOf: the helper's first message also gives it the parent's latest visible messages
      // to read, as background. Needs helper-context.
      helperContext: z.boolean().optional(),
      model: z.string().trim().min(1).max(200).optional(),
      effort: z.string().trim().min(1).max(200).optional(),
      // The model provider it runs on (Conversation.modelProvider), which must serve the agent; a
      // helper runs on its parent's. Needs model-providers.
      modelProvider: ModelProviderId.optional(),
      // The account it runs on, kept for it (conversations.setAccount). Needs conversation-accounts.
      account: AgentAccountId.optional(),
      // Opt this conversation out of platform coding rules (feature coding-rules).
      codingRulesDisabled: z.boolean().optional(),
      // Optional per-conversation rule subset selected at creation time; null/omitted uses default auto-matching.
      codingRuleIds: z.array(z.string().uuid()).max(100).nullable().optional(),
      // The speed tier it starts at, one its model lists ('default' is Standard); left out, Codex's
      // own default. Needs chat-service-tier.
      serviceTier: ChatServiceTierId.optional()
    }),
    result: Conversation
  },
  // What the agent offers a new chat: the models its latest chat stage listed, or, when it never
  // ran one, what it lists when asked; on a model provider, that provider's. null when it cannot
  // be asked.
  // With chat-catalog-refresh, an explicit refresh probes the CLI instead of reusing its last list.
  'conversations.chatCatalog': { params: z.object({ agent: AgentKind, modelProvider: ModelProviderId.optional(), refresh: z.boolean().optional(), account: AgentAccountId.optional() }), result: ChatCatalog.nullable() },
  // The files and folders of a conversation's own projects (its working folder when it has none)
  // that match query, as projects.searchFiles finds them: what an @ in its input may name. A phone
  // gets this rather than projects.searchFiles, which reads any folder it is given. Needs
  // mobile-mentions.
  'conversations.searchFiles': { params: ConversationRef.extend({ query: z.string().max(200) }), result: z.array(ProjectFileMatch) },
  // Before a phone starts a conversation, search only projects it could select for that conversation.
  'mobile.draftCompletions': {
    params: z.object({
      agent: AgentKind, projectPaths: z.array(z.string().trim().min(1)).min(1).max(MAX_TASK_REPOS),
      modelProvider: ModelProviderId.optional(), permissionMode: ChatPermissionMode,
      kind: z.enum(['mention', 'command']), query: z.string().max(200)
    }),
    result: z.object({
      commands: z.array(ChatCommand).optional(), files: z.array(ProjectFileMatch).optional(),
      agents: z.array(DelegationTarget).optional(), squads: z.array(SquadCallTarget).optional()
    })
  },
  // The same delegation choices before a conversation exists. Needs draft-mention-targets.
  'conversations.mentionTargets': {
    params: z.object({ profileId: z.string().uuid().optional(), permissionMode: ChatPermissionMode.optional(), allowBypass: z.boolean().optional() }),
    result: z.object({ agents: z.array(DelegationTarget), squads: z.array(SquadCallTarget) })
  },
  // Why the agent's last chatCatalog came back null, when it said: reason is a Rejection's, message
  // its own words. null when it listed models or failed without saying. Needs chat-catalog-problem.
  'conversations.chatCatalogProblem': { params: z.object({ agent: AgentKind }), result: z.object({ reason: z.string(), message: z.string(), detail: z.string().optional() }).nullable() },
  // Commands in a draft's selected environment, or a free conversation's saved environment.
  // No conversation or model turn is started. Needs chat-command-discovery.
  'conversations.chatCommands': {
    params: z.union([
      ConversationRef,
      z.object({ agent: AgentKind, projectPaths: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS), profileId: z.string().uuid().optional(), account: AgentAccountId.optional(), modelProvider: ModelProviderId.optional() })
    ]),
    result: z.array(ChatCommand).nullable()
  },
  // A reply of the conversation's put into another language by its own agent, on the smallest model
  // it has, in a one-off request with no tools that is kept nowhere. Needs translate.
  // model: the one the user picked for translating with this agent; without it, quickModel's.
  'conversations.translate': { params: ConversationRef.extend({ text: z.string().min(1).max(60_000), to: TranslateLanguage, model: z.string().trim().min(1).max(200).optional() }), result: Translation },
  // Replaces every project but the primary (see checkEditAdditionalProjects); an idle chat agent
  // restarts on its session to be given them.
  'conversations.setAdditionalProjects': {
    params: ConversationRef.extend({ projectPaths: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS - 1) }),
    result: Conversation
  },
  'conversations.addProject': {
    params: ConversationRef.extend({ projectPath: z.string().trim().min(1) }),
    result: Conversation
  },
  // Moves a standalone conversation to another project: its primary project becomes projectPath,
  // its other additional projects stay and the old primary is dropped. A live idle agent stops;
  // the next start continues from the conversation's history in the new folder. Needs
  // conversation-move-project.
  'conversations.moveToProject': {
    params: ConversationRef.extend({ projectPath: z.string().trim().min(1) }),
    result: Conversation
  },
  'conversations.rename': { params: ConversationRef.extend({ title: z.string().trim().min(1).max(200) }), result: Conversation },
  // Keeps it at the top of the conversation list, without counting as activity.
  'conversations.setPinned': { params: ConversationRef.extend({ pinned: z.boolean() }), result: Conversation },
  // A conversation's to-dos (see todos.ts). add starts a group, or adds to the open group of that
  // title (or the one named), skipping items it already holds; check and remove take a whole group
  // when no item is named. Each answers with the list as it now stands.
  'todos.list': { params: ConversationRef, result: TodoList },
  // Every conversation with something left to do, with its whole list, for the overview. Needs todo-overview.
  'todos.open': { params: z.object({}), result: z.array(z.object({ conversationId: z.string(), groups: TodoList })) },
  // What the other runs of this conversation's routine left undone, only their open groups and undone
  // items; none for a conversation no routine opened. Needs routine-todos.
  'todos.routineOpen': { params: ConversationRef, result: z.array(z.object({ conversationId: z.string(), groups: TodoList })) },
  'todos.add': {
    params: ConversationRef.extend({
      title: TodoTitle,
      note: z.string().trim().max(120).nullable().optional(),
      groupId: z.string().optional(),
      items: z.array(z.object({ text: TodoText, owner: TodoOwner.default('user') })).min(1).max(30)
    }),
    result: TodoList
  },
  'todos.check': { params: ConversationRef.extend({ groupId: z.string(), itemId: z.string().optional(), done: z.boolean() }), result: TodoList },
  // Checks multiple to-do items grouped by source conversation, saving and broadcasting once per
  // changed conversation. Answers only the items it could not check: the lists come by todos.changed.
  // Needs todo-batch-check.
  'todos.checkMany': {
    params: z.object({ items: z.array(TodoBatchTarget).min(1).max(MAX_TODO_BATCH_ITEMS), done: z.boolean() }),
    result: z.object({ failed: z.array(TodoBatchFailure) })
  },
  'todos.edit': { params: ConversationRef.extend({ groupId: z.string(), itemId: z.string().optional(), text: TodoText }), result: TodoList },
  'todos.remove': { params: ConversationRef.extend({ groupId: z.string(), itemId: z.string().optional() }), result: TodoList },
  // A task's brief (task-briefs): the prioritized checklist and saved progress for the
  // conversation's task, or for a squad member's own work. get reads it, plan splits or replaces
  // the checklist, and check ticks an item and records what was verified. Each answers the
  // brief's path and current progress; the file itself is rewritten on every change.
  'taskBriefs.get': { params: ConversationRef, result: BriefSnapshot },
  'taskBriefs.plan': {
    params: ConversationRef.extend({ items: z.array(BriefItemDraft).min(1).max(MAX_BRIEF_ITEMS) }),
    result: BriefSnapshot
  },
  'taskBriefs.check': { params: ConversationRef.extend(BriefCheckInput.shape), result: BriefSnapshot },
  // Puts a free conversation away, read-only, or takes it out again. Its agent must be idle, and is
  // let go. Needs conversation-archive.
  'conversations.setArchived': { params: ConversationRef.extend({ archived: z.boolean() }), result: Conversation },
  // Readies a free conversation's agent for a message. A stopped one (by the user, or let go after
  // sitting idle) starts again on its agent's session, under a new sessionId; one already up stays
  // as it is, the turn it runs included. A task's conversation is readied with tasks.resumeChat.
  'conversations.continue': { params: ConversationRef.extend({ allowBypass: AllowBypass, skipProjectSetup: z.boolean().optional() }), result: Conversation },
  'conversations.handoff': {
    params: ConversationRef.extend({ agent: AgentKind, note: z.string().max(10000), stopRunning: z.boolean(), allowBypass: AllowBypass }).extend(HandoffOptions.shape),
    result: Conversation
  },
  // A new conversation with the same agent and projects, holding the chat up to a message: through
  // the turn an agent's message belongs to, or up to (not including) a user message, which the
  // client then offers in the new chat's input. The agent's own session is forked where it can
  // be, so the new agent remembers what the chat shows, and no more.
  'conversations.fork': { params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1) }), result: Conversation },
  // Whether one of the user's messages can be edited where it is (conversations.rewind), and if not
  // why, so the client forks instead. files: its agent keeps a checkpoint of the files from when it
  // went; preview: what putting them back would change, where the agent is running to say.
  // forkHandoff, where it forks instead: the fork's agent cannot go on from this session, so it
  // starts on the chat so far as a handoff, sent as soon as the fork is made. Absent from older core.
  'conversations.rewindCheck': {
    params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1) }),
    result: z.object({ inPlace: z.boolean(), reason: z.string().nullable(), files: z.boolean(), preview: FileRewind.nullable(), forkHandoff: z.boolean().optional() })
  },
  // Edits one of the user's messages where it is: the chat from it on is taken back (the stage's
  // rewoundAt hides it, the logs keep it), the agent goes on from the turn before it, and the new
  // text goes in its place. With restoreFiles, the files the agent changed since are put back first;
  // files says what was.
  'conversations.rewind': {
    params: ConversationRef.extend({
      stageId: z.string().uuid(),
      itemId: z.string().min(1),
      text: z.string().trim().max(100000),
      images: z.array(AttachmentId).max(MAX_CHAT_IMAGES).optional(),
      references: z.array(ChatReference).max(1000).optional(),
      restoreFiles: z.boolean().optional()
    }).refine((params) => params.text !== '' || (params.images?.length ?? 0) > 0, { message: 'a message needs text or an image' }),
    result: z.object({ files: FileRewind.nullable() })
  },
  // A message for the agent, text and/or images already uploaded (attachments.commit),
  // in the order they show. With queue, one sent while a turn runs waits its turn behind any
  // already waiting; with steer, it goes into the running turn (state.steerable says whether the
  // agent takes that); with neither, the agent must be idle. The agent must be running either way:
  // a stopped conversation is refused (chat-not-running) until conversations.continue has readied
  // it, so a sender that cannot know the state calls that first, then sends with queue.
  'conversations.send': {
    params: ConversationRef.extend({
      text: z.string().trim().max(100000),
      images: z.array(AttachmentId).max(MAX_CHAT_IMAGES).optional(),
      queue: z.boolean().optional(),
      ref: z.string().uuid().optional(),
      deliveryAttempt: z.string().uuid().optional(),
      steer: z.boolean().optional(),
      references: z.array(ChatReference).max(1000).optional()
    }).refine((params) => params.text !== '' || (params.images?.length ?? 0) > 0, { message: 'a message needs text or an image' }),
    result: Ok
  },
  // Moves a waiting message one place without releasing held messages.
  'conversations.moveQueued': { params: ConversationRef.extend({ ref: z.string().min(1), direction: z.enum(['up', 'down']) }), result: Ok },
  // Drops a waiting message (the ref from state.queue), or every one without a ref.
  'conversations.cancelQueued': { params: ConversationRef.extend({ ref: z.string().optional(), requireQueued: z.boolean().optional() }), result: Ok },
  // Releases a message a failed turn held (the first without a ref) to go out when the agent is
  // idle; with now, takes it out of the queue and sends it at once, into the running turn if need be.
  'conversations.sendQueued': { params: ConversationRef.extend({ ref: z.string().optional(), now: z.boolean().optional() }), result: Ok },
  // Whether core continues the chat on its own once the usage limit a usageLimit item reports lifts.
  'conversations.setUsageLimitAutoContinue': {
    params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1).max(300), autoContinue: z.boolean() }),
    result: Ok
  },
  // Continues now, the way core would once the limit lifts. Refused while another try is under way.
  'conversations.retryUsageLimit': {
    params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1).max(300) }),
    result: Ok
  },
  // Restarts an agent's process after its current turn produced no events or failed, then resends
  // the original user message, only after an explicit click. syncOnly checks the existing attempt.
  'conversations.retryTurn': {
    params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1).max(300), syncOnly: z.boolean().optional() }),
    result: Ok
  },
  'conversations.resolveDelegationDelivery': {
    params: ConversationRef.extend({ batchId: z.string().uuid(), action: z.enum(['retry', 'markHandled']) }),
    result: Ok
  },
  // Switches one of the stage's options to a value its state item offers. The
  // conversation remembers it for its next start.
  'conversations.setOption': { params: ConversationRef.extend({ option: ChatOption, value: z.string().trim().min(1).max(200) }), result: Ok },
  // The account its agent runs on from its next start, kept for the conversation; null follows the
  // agent's active account. An idle agent is stopped so the next message resumes it there.
  // Needs conversation-accounts.
  'conversations.setModelProvider': { params: ConversationRef.extend({ modelProvider: ModelProviderId.nullable() }), result: Conversation },
  'conversations.setAccount': { params: ConversationRef.extend({ account: AgentAccountId.nullable() }), result: Conversation },
  // Ends the running turn. Cursor's process goes with it; the next message starts another.
  // With settle, answers once the turn has ended, and an agent stopped along with it has gone, so a
  // message sent next starts a turn of its own (chat-interrupt-settle).
  'conversations.interrupt': { params: ConversationRef.extend({ ...InterruptTarget.partial().shape, settle: z.boolean().optional() })
    .refine(({ sessionId, interruptTurnKey }) => (sessionId === undefined) === (interruptTurnKey === undefined)), result: Ok },
  'conversations.stopInterruptedTurn': { params: ConversationRef.extend(InterruptTarget.shape), result: Conversation },
  // Stops one piece of background work, apart from the turn: a tool item marked stoppable.
  'conversations.stopBackground': { params: ConversationRef.extend({ itemId: z.string().min(1).max(200) }), result: Ok },
  // Answers an approval or question item. answers maps question ids to options or text, with
  // separate free-text fields for forms that supply them.
  'conversations.respond': {
    params: ConversationRef.extend({
      requestId: z.string().min(1).max(200),
      decision: ChatDecision,
      // One of the approval's choices, which then says what the answer lets through; decision is
      // what it amounts to, for a core that offers none.
      choice: z.string().min(1).max(200).optional(),
      // For a plan carried out: the permission mode to carry it out in, one the stage offers.
      mode: ChatPermissionMode.optional(),
      message: z.string().trim().max(2000).optional(),
      answers: z.record(z.string().max(500), z.array(z.string().max(2000)).max(20)).optional()
    }),
    result: Ok
  },
  // The latest page of chat items; this connection then receives conversations.chatItems and
  // conversations.chatDelta for the conversation until it unwatches.
  // limit: the latest that many items of the stage rather than all of it, before then naming the
  // rest; a stage has no cap of its own, which a phone cannot take in one go. Needs mobile.
  'conversations.watchChat': {
    params: ConversationRef.extend({ limit: ChatPageLimit.optional(), delivery: z.object({ ref: z.string().uuid(), attempt: z.string().uuid() }).optional() }),
    result: ChatPage.extend({ deliveryStatus: z.enum(['submitted', 'undelivered', 'queued', 'uncertain']).optional() })
  },
  'conversations.unwatchChat': { params: ConversationRef, result: Ok },
  // Omit before to read the latest page without subscribing (chat-export).
  // beforeItem resumes a page cut within the stage named by before (ChatPage.resume).
  'conversations.chatItems': { params: ConversationRef.extend({ before: z.string().uuid().optional(), beforeItem: z.string().optional(), limit: ChatPageLimit.optional() }), result: ChatPage },
  'conversations.stop': { params: ConversationRef, result: Conversation },
  // Lets every chat agent with nothing to do go now rather than after its idle wait, as before an
  // app update; the next message starts each again on the same session.
  'conversations.releaseIdle': { params: z.object({}), result: z.object({ released: z.number().int() }) },
  'conversations.delete': { params: ConversationRef, result: Ok },
  // What archiving or deleting these touches beyond themselves, for the confirmation to say
  // (feature conversation-retire-impact). delegates: the members they delegated to, at any depth,
  // which go with them; runningDelegates: delegations among them still at work, which a delete
  // stops; dispatched: tasks and team runs they handed out not yet ended, which keep running on the
  // board; terminals: commands their agents started that still run.
  'conversations.retireImpact': {
    params: z.object({ ids: z.array(z.string()).min(1).max(1000) }),
    result: z.object({ delegates: z.array(z.string()), runningDelegates: z.number().int(), dispatched: z.number().int(), terminals: z.number().int() })
  },
  'conversations.messages': { params: ConversationRef, result: z.array(ConversationMessage) },
  'conversations.stages': { params: ConversationRef, result: z.array(ConversationStage) },
  // Messages only: clients match titles and projects themselves. Older cores lack it.
  // Read on every call: the agent works in the project folders themselves, so either it or
  // the user can switch branches at any time. Older cores lack it.
  'conversations.branches': { params: ConversationRef, result: z.array(ProjectHead) },
  // What each project could switch to (see checkSwitchBranch); read from git on every call.
  'conversations.branchOptions': { params: ConversationRef, result: z.array(ProjectBranches) },
  // The same for a project no conversation has yet, for a new one to start on (feature
  // conversation-start-branch).
  'projects.branches': { params: z.object({ path: z.string().trim().min(1) }), result: ProjectBranches },
  // Checks out a branch by its full name in one project; a remote one gets a local branch tracking it.
  'conversations.switchBranch': { params: ConversationRef.extend({ project: z.string().min(1), ref: z.string().min(1).max(500) }), result: Conversation },
  // Makes a branch at the project's HEAD and checks it out, uncommitted changes and all.
  'conversations.createBranch': { params: ConversationRef.extend({ project: z.string().min(1), name: z.string().trim().min(1).max(200) }), result: Conversation },
  // Stages every change in one project, commits it, then pushes its current branch.
  'conversations.commitPush': {
    params: ConversationRef.extend({ project: z.string().min(1), message: z.string().trim().min(1).max(10_000) }),
    result: CommitPushResult
  },
  // The two halves of it on their own (feature conversation-commit-steps): committing every
  // change, and pushing the current branch with what it has.
  'conversations.commit': {
    params: ConversationRef.extend({ project: z.string().min(1), message: z.string().trim().min(1).max(10_000) }),
    result: CommitResult
  },
  'conversations.push': { params: ConversationRef.extend({ project: z.string().min(1) }), result: PushResult },
  // Each project's uncommitted changes and the commits since the conversation started.
  'conversations.changes': { params: ConversationRef, result: z.array(FolderChanges) },
  'conversations.diff': { params: ConversationRef.extend({ project: z.string().min(1), file: z.string().min(1) }), result: FileDiff },
  // includeTasks: hits in tasks' chats too, for a client that lists them (feature task-conversation-rows).
  'conversations.search': { params: z.object({ query: z.string().trim().min(1).max(200), includeTasks: z.boolean().optional(), includeDelegates: z.boolean().optional() }), result: z.array(ConversationSearchHit) },
  // The browser core hosts (feature `browser`). The agent's side, from its MCP tools: every call
  // names the conversation it acts for, and sees only that conversation's tabs. A screenshot is
  // stored as an attachment; snapshots are AI-mode aria snapshots whose refs the actions take.
  'browser.tabs': { params: BrowserConversationRef, result: z.array(BrowserTab) },
  // A new tab for the conversation, at the URL when one is given, held at the viewport when one is.
  'browser.open': { params: BrowserConversationRef.extend({ url: BrowserUrl.optional(), viewport: BrowserViewport.nullable().optional() }), result: BrowserNavigation },
  // The first visit to a site outside local development hosts asks the user in the chat; the
  // outcome says whether the page loaded, the user refused, or they have not answered yet.
  'browser.navigate': { params: BrowserTabRef.extend({ to: BrowserNavigateTo, viewport: BrowserViewport.nullable().optional() }), result: BrowserNavigation },
  // Holds the tab at a size for the agent's layout, or lets it follow the panel again (null).
  'browser.setViewport': { params: BrowserTabRef.extend({ viewport: BrowserViewport.nullable() }), result: BrowserTab },
  'browser.snapshot': { params: BrowserTabRef, result: BrowserSnapshot },
  'browser.screenshot': { params: BrowserTabRef.extend(BrowserScreenshotOptions.shape), result: BrowserScreenshot },
  'browser.click': { params: BrowserTabRef.extend(browserActions.click.shape), result: BrowserAction },
  'browser.type': { params: BrowserTabRef.extend(browserActions.type.shape), result: BrowserAction },
  'browser.press': { params: BrowserTabRef.extend(browserActions.press.shape), result: BrowserAction },
  'browser.hover': { params: BrowserTabRef.extend(browserActions.hover.shape), result: BrowserAction },
  'browser.scroll': { params: BrowserTabRef.extend(browserActions.scroll.shape), result: BrowserAction },
  'browser.select': { params: BrowserTabRef.extend(browserActions.select.shape), result: BrowserAction },
  'browser.wait': { params: BrowserTabRef.extend(browserActions.wait.shape), result: BrowserAction },
  // The page's console, errors and failed requests, since the tab opened or its last navigation.
  'browser.console': { params: BrowserTabRef.extend({ sinceNavigation: z.boolean().optional(), requestId: z.string().max(80).optional() }), result: BrowserConsole },
  'browser.upload': { params: BrowserTabRef.extend(BrowserUploadOptions.shape), result: BrowserAction },
  'browser.downloads': { params: z.object({ conversationId: z.string().uuid().optional(), tabId: BrowserTabId.optional() }), result: z.array(BrowserDownload) },
  'browser.downloadAction': { params: z.object({ id: z.string().uuid(), action: BrowserDownloadAction }), result: Ok },
  'browser.close': { params: BrowserTabRef, result: Ok },
  // The user's side, from the app. status answers from the app's host, connecting when it is not.
  'browser.status': { params: z.object({}), result: BrowserStatus },
  // The conversation's tabs; this connection then receives browser.tabsChanged for it until it
  // unwatches, and may view and drive its tabs meanwhile.
  'browser.watch': { params: BrowserConversationRef, result: z.array(BrowserTab) },
  'browser.unwatch': { params: BrowserConversationRef, result: Ok },
  // Every tab there is, the user's own included, for the browser panel; then browser.tabsChanged
  // for all of them until unwatchAll.
  'browser.watchAll': { params: z.object({}), result: z.array(BrowserTab) },
  'browser.unwatchAll': { params: z.object({}), result: Ok },
  // Navigating a tab from the panel holds the agent's calls on it off for a few seconds; handBack
  // ends that at once. The panel's own size presets go through userViewport.
  'browser.userNavigate': { params: z.object({ tabId: BrowserTabId, to: BrowserNavigateTo }), result: BrowserTab },
  'browser.userViewport': { params: z.object({ tabId: BrowserTabId, viewport: BrowserViewport.nullable() }), result: BrowserTab },
  // For a conversation the connection watches, or, with none, a tab of the user's own.
  'browser.newTab': { params: z.object({ conversationId: z.string().uuid().optional(), url: BrowserUrl.optional() }), result: BrowserTab },
  'browser.closeTab': { params: z.object({ tabId: BrowserTabId }), result: Ok },
  'browser.handBack': { params: z.object({ tabId: BrowserTabId }), result: Ok },
  'browser.userScreenshot': { params: z.object({ tabId: BrowserTabId }), result: AttachmentInfo },
  'browser.shareTab': { params: z.object({ tabId: BrowserTabId, conversationId: z.string().uuid().nullable() }), result: BrowserTab },
  'browser.capture': { params: z.object({ tabId: BrowserTabId }).extend(BrowserCaptureOptions.shape), result: BrowserPageContext.nullable() },
  'browser.cancelCapture': { params: z.object({ tabId: BrowserTabId }), result: Ok },
  'browser.devtools': { params: z.object({ tabId: BrowserTabId }), result: Ok },
  'browser.userConsole': { params: z.object({ tabId: BrowserTabId, requestId: z.string().max(80).optional() }), result: BrowserConsole },
  // An upload in chunks; core checks and stores the image on commit.
  'attachments.begin': {
    params: z.object({ size: z.number().int().nonnegative().max(MAX_ATTACHMENT_BYTES) }),
    result: z.object({ uploadId: z.string() })
  },
  'attachments.append': {
    params: z.object({ uploadId: z.string().min(1).max(64), offset: z.number().int().nonnegative(), data: Base64Chunk }),
    result: Ok
  },
  'attachments.commit': { params: z.object({ uploadId: z.string().min(1).max(64) }), result: AttachmentInfo },
  // The upload as a file in the conversation's own folder: what the phone picked for its agent to read.
  'attachments.commitFile': {
    params: z.object({ uploadId: z.string().min(1).max(64), conversationId: z.string().uuid(), name: z.string().trim().min(1).max(255) }),
    result: z.object({ path: z.string(), size: z.number().int().nonnegative() })
  },
  // The upload as a text file for the conversation's agent to read, by its path on core's machine.
  'attachments.commitText': {
    params: z.object({ uploadId: z.string().min(1).max(64), conversationId: z.string().uuid() }),
    result: z.object({ path: z.string() })
  },
  'attachments.commitDiscussionText': {
    params: z.object({ uploadId: z.string().min(1).max(64), name: DiscussionTextName }),
    result: DiscussionTextFile
  },
  'attachments.stat': { params: z.object({ id: AttachmentId }), result: AttachmentInfo },
  'attachments.read': {
    params: z.object({
      id: AttachmentId,
      offset: z.number().int().nonnegative(),
      length: z.number().int().min(1).max(ATTACHMENT_CHUNK_BYTES)
    }),
    result: z.object({ data: z.string() })
  },
  // How much the store holds, and how much of it nothing refers to and nobody touched for a week.
  // Reads every conversation's logs, so it takes a while. Needs attachment-sweep.
  'attachments.usage': { params: z.object({}), result: z.object({ files: z.number().int(), bytes: z.number(), unusedFiles: z.number().int(), unusedBytes: z.number() }) },
  // Removes those, and pasted text kept for conversations that are gone.
  'attachments.sweep': { params: z.object({}), result: z.object({ files: z.number().int(), bytes: z.number() }) },
  // Shells in the app's own terminal panel; their output flows through sessions.*.
  'ports.list': { params: z.object({}), result: PortList },
  'ports.stop': { params: PortRef, result: Ok },
  'terminals.list': { params: z.object({}), result: z.array(Terminal) },
  // colorPrompt: a zsh whose prompt the user never set gets one in colour, with the git branch.
  'terminals.open': { params: z.object({ cwd: z.string().optional(), colorPrompt: z.boolean().optional() }), result: Terminal },
  'terminals.close': { params: z.object({ id: z.string().uuid() }), result: Ok },
  // An agent's own terminals, called by Antumi's MCP server for the conversation it serves: run a
  // command in a new tab the user sees, read the end of what it printed, stop it. A conversation
  // reaches only the terminals it opened.
  'terminals.run': {
    params: z.object({ conversationId: z.string().uuid(), command: z.string().trim().min(1).max(4000), cwd: z.string().optional() }),
    result: TerminalRun
  },
  'terminals.read': {
    params: z.object({ conversationId: z.string().uuid(), id: z.string().uuid(), tail: z.number().int().min(200).max(50_000).optional() }),
    result: TerminalOutput
  },
  // close: agent tools stop and remove their tab together; omitted by older clients that keep logs.
  'terminals.stop': { params: z.object({ conversationId: z.string().uuid(), id: z.string().uuid(), close: z.boolean().optional() }), result: Ok.extend({ closed: z.boolean().optional() }) },
  // Commands kept for the terminal panel, oldest first. Saving without an id adds one.
  'terminalCommands.list': { params: z.object({}), result: z.array(TerminalCommand) },
  'terminalCommands.save': { params: TerminalCommandFields.extend({ id: z.string().uuid().optional() }), result: TerminalCommand },
  'terminalCommands.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  // Bookmarks for the built-in browser, oldest first, one per address: adding one already kept
  // returns that one. An import skips what is kept already, and what does not fit.
  'bookmarks.list': { params: z.object({}), result: z.array(Bookmark) },
  'bookmarks.add': { params: BookmarkFields, result: Bookmark },
  'bookmarks.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  'bookmarks.import': { params: z.object({ bookmarks: z.array(BookmarkFields).max(MAX_BOOKMARKS) }), result: BookmarkImport },
  // The pages the browser went to, latest or most visited first. Deleting names a page by its address and who opened it.
  'browserHistory.search': { params: BrowserHistorySearch, result: z.array(BrowserHistoryEntry) },
  'browserHistory.delete': { params: BrowserHistoryEntry.pick({ url: true, conversationId: true }), result: Ok },
  'browserHistory.clear': { params: z.object({}), result: Ok },
  // Sites allowed in every conversation (ALLOW_SITE_ALWAYS), and taking one back. Needs browser-sites.
  'browser.sites': { params: z.object({}), result: z.array(BrowserSite) },
  // The phone link (docs/MOBILE.md): the gateway, pairing and paired devices. Needs mobile.
  // Agents on chat platforms. Needs channels. A channel is saved whole; its credentials go in
  // and never come back (Channel.stored says which are kept).
  'channels.list': { params: z.object({ profileId: z.string().uuid().optional() }), result: z.array(Channel) },
  'channels.save': { params: ChannelInput, result: Channel },
  // With every question asked of it and the conversations they were answered in.
  'channels.remove': { params: z.object({ id: z.string().uuid() }), result: z.array(Channel) },
  // Newest first; `before` (a createdAt) pages back, null when none is left.
  'channels.requests': { params: z.object({ channelId: z.string().uuid(), before: z.number().optional(), limit: z.number().int().min(1).max(200).default(50) }), result: z.object({ items: z.array(ChannelRequest), before: z.number().nullable() }) },
  'channels.toolCalls': { params: z.object({ requestId: z.string().uuid() }), result: z.array(ChannelToolCall) },
  // Needs channel-readiness.
  'channels.readiness': { params: z.object({}), result: ChannelReadiness },
  // What was posted back in the thread a task came from, oldest first. Needs channel-task-reports.
  'channels.taskReports': { params: z.object({ taskId: z.string().min(1) }), result: z.array(ChannelTaskReport) },
  // Why it was sent back on a card, oldest first; and going on with the latest reason not yet
  // handed to its agent, as the owner's click would. Need channel-task-cards.
  'channels.taskFeedback': { params: z.object({ taskId: z.string().min(1) }), result: z.array(ChannelTaskFeedback) },
  'channels.continueTask': { params: z.object({ taskId: z.string().min(1) }), result: z.array(ChannelTaskFeedback) },
  // A tool of a locked-down agent, run by core over the projects its channel has. The only method
  // a channel-tools connection may call, and only for its own conversation.
  'channelTools.call': { params: z.object({ conversationId: z.string().uuid(), tool: z.string().min(1).max(100), arguments: z.unknown().optional() }), result: z.object({ text: z.string(), isError: z.boolean() }) },
  // The tools that conversation has now, as its MCP server lists them; a channel-tools connection's other method.
  'channelTools.list': { params: z.object({ conversationId: z.string().uuid() }), result: z.array(ChannelToolSpec) },
  'wechatRemote.status': { params: z.object({}), result: WechatRemoteStatus },
  'wechatRemote.beginPairing': { params: z.object({}), result: WechatRemoteStatus },
  'wechatRemote.cancelPairing': { params: z.object({ id: z.string().uuid() }), result: WechatRemoteStatus },
  'wechatRemote.submitPin': { params: z.object({ id: z.string().uuid(), pin: z.string().regex(/^\d{4,8}$/) }), result: WechatRemoteStatus },
  'wechatRemote.confirmPairing': { params: z.object({ id: z.string().uuid(), conversationId: z.string().uuid() }), result: WechatRemoteStatus },
  'wechatRemote.bindConversation': { params: z.object({ conversationId: z.string().uuid(), retainAllowed: z.boolean().optional() }), result: WechatRemoteStatus },
  'wechatRemote.setConversationAccess': { params: z.object({ conversationId: z.string().uuid(), allowed: z.boolean() }), result: WechatRemoteStatus },
  // The same for a saved agent, which WeChat then follows to whichever home conversation it has.
  'wechatRemote.bindAgent': { params: z.object({ profileId: z.string().uuid(), retainAllowed: z.boolean().optional() }), result: WechatRemoteStatus },
  'wechatRemote.setAgentAccess': { params: z.object({ profileId: z.string().uuid(), allowed: z.boolean() }), result: WechatRemoteStatus },
  'wechatRemote.setNotification': { params: z.object({ kind: WechatRemoteNotification, enabled: z.boolean() }), result: WechatRemoteStatus },
  'wechatRemote.setEnabled': { params: z.object({ enabled: z.boolean() }), result: WechatRemoteStatus },
  'wechatRemote.remove': { params: z.object({}), result: WechatRemoteStatus },
  'mobile.status': { params: z.object({}), result: MobileStatus },
  'mobile.setEnabled': { params: z.object({ enabled: z.boolean() }), result: MobileStatus },
  'mobile.setPort': { params: z.object({ port: MobilePort }), result: MobileStatus },
  'mobile.setPushUrl': { params: z.object({ url: MobilePushUrl.nullable() }), result: MobileStatus },
  // The folder operating phones may start conversations under (null stops sharing), and the
  // folders directly in one of its directories, the shared folder itself when no path is given.
  'mobile.setProjectRoot': { params: z.object({ path: z.string().min(1).nullable() }), result: MobileStatus },
  'mobile.projectFolders': { params: z.object({ path: z.string().min(1).optional() }), result: z.object({ path: z.string(), folders: z.array(z.string()) }) },
  // Replaces the user's own addresses; phones learn them on their next connection.
  'mobile.setExtraHosts': { params: z.object({ hosts: z.array(MobileExtraHost).max(MOBILE_EXTRA_HOSTS_MAX) }), result: MobileStatus },
  // The relay through the user's own server: keys are made the first time and kept when the
  // server changes; removing it forgets them.
  'mobile.setRelay': { params: MobileRelayServer, result: MobileStatus },
  'mobile.removeRelay': { params: z.object({}), result: MobileStatus },
  'mobile.relaySetup': { params: z.object({}), result: MobileRelaySetup },
  // The bridge on the user's own server: its address, and the script that installs it there.
  // `token`: an invitation from the bridge's owner, spent the first time the bridge lets this computer in.
  // `code`: the bridge's shared code, kept until the bridge lets this computer in with it.
  'mobile.setBridge': { params: z.object({ address: MobileBridgeAddress, token: MobileBridgeToken.optional(), code: MobileBridgeCode.optional() }), result: MobileStatus },
  'mobile.removeBridge': { params: z.object({}), result: MobileStatus },
  // Whether to also use the nodes the bridge grants. Not for phones.
  'mobile.setBridgeNodes': { params: z.object({ enabled: z.boolean() }), result: MobileStatus },
  'mobile.bridgeInstallScript': { params: z.object({}), result: z.object({ script: z.string() }) },
  // A new one-time code, replacing any open pairing. The gateway must be running.
  'mobile.beginPairing': { params: z.object({}), result: MobilePairing },
  'mobile.cancelPairing': { params: z.object({}), result: MobileStatus },
  // The user's answer once a phone completed the handshake: an access, or null to refuse it.
  'mobile.confirmPairing': { params: z.object({ pairingId: z.string().min(1).max(100), access: MobileAccess.nullable() }), result: MobileStatus },
  'mobile.setAccess': { params: z.object({ deviceId: z.string().min(1).max(100), access: MobileAccess }), result: MobileStatus },
  // Ends the device's connections at once; what it already sent stays done.
  'mobile.revoke': { params: z.object({ deviceId: z.string().min(1).max(100) }), result: MobileStatus },
  // From a phone only: this computer's VAPID public key, which the phone registers its push
  // endpoint with, then the endpoint and its Web Push keys, or null to stop pushes to it.
  'mobile.pushKey': { params: z.object({}), result: z.object({ key: z.string() }) },
  'mobile.setPush': { params: z.object({ subscription: MobilePushSubscription.nullable() }), result: Ok },
  'mobile.setOfflineAlerts': { params: MobileOfflinePreferences, result: z.object({ closedThrough: z.number().int().nonnegative() }) },
  // The chat defaults a phone needs for new conversations and project badges without exposing desktop-only ChatSettings.
  'mobile.chatDefaults': { params: z.object({}), result: z.object({ defaultPermissionMode: ChatPermissionMode.nullable(), projectColors: ProjectColors.optional(), disabledAgents: DisabledAgents.optional() }) },
  'browser.forgetSite': { params: BrowserSite.pick({ host: true }), result: Ok },
  // The user's own chat commands, oldest first. Saving without an id adds one.
  'chatCommands.list': { params: z.object({}), result: z.array(SavedChatCommand) },
  'chatCommands.save': { params: ChatCommandFields.extend({ id: z.string().uuid().optional() }), result: SavedChatCommand },
  'chatCommands.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  'chatCommands.pin': { params: z.object({ id: z.string().uuid(), pinned: z.boolean() }), result: SavedChatCommand },
  // Unified cross-agent coding rules (feature coding-rules), off by default in ChatSettings.
  'codingRules.list': { params: z.object({}), result: z.array(CodingRule) },
  'codingRules.save': { params: CodingRuleFields.extend({ id: z.string().uuid().optional() }), result: CodingRule },
  'codingRules.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  'codingRules.reorder': { params: z.object({ ids: z.array(z.string().uuid()).max(200) }), result: z.array(CodingRule) },
  'codingRules.preview': {
    params: z.object({
      projectPaths: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS),
      agent: AgentKind,
      workMode: z.enum(['develop', 'readOnly']).default('develop'),
      profileId: z.string().uuid().nullable().optional(),
      allNativeFiles: z.boolean().optional(),
      selectedRuleIds: z.array(z.string().uuid()).max(100).nullable().optional()
    }),
    result: CodingRulesPreview
  },
  // Fail-closed read of a discovered native rule file for one-click import into platform rules.
  'codingRules.readNativeFile': {
    params: z.object({
      path: z.string().trim().min(1).max(4096),
      projectPaths: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS).optional()
    }),
    result: z.object({ path: z.string(), displayPath: z.string(), content: z.string() })
  },
  'codingRules.conversationSnapshots': { params: ConversationRef, result: ConversationRuleSnapshots },
  'sessions.attach': {
    params: SessionRef.extend({
      fromOffset: z.number().int().nonnegative().optional(),
      maxChars: z.number().int().nonnegative().optional()
    }),
    result: z.object({ buffer: z.string(), bufferStart: z.number().int(), endOffset: z.number().int(), exited: z.boolean() })
  },
  'sessions.detach': { params: SessionRef, result: Ok },
  'sessions.write': { params: SessionRef.extend({ data: z.string() }), result: Ok },
  'sessions.resize': {
    params: SessionRef.extend({
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000)
    }),
    result: Ok
  },
  // Project paths any task or conversation has used, most recent first; kept after they are gone.
  'projects.recent': { params: z.object({}), result: z.array(z.string()) },
  // Cached checkout identities for immediate display, plus paths to refresh in the background.
  'projects.suggestions': { params: z.object({}), result: z.object({ paths: z.array(z.string()), choices: z.array(ProjectChoice) }) },
  // Checkout identity for project pickers; additive, needs project-choices.
  'projects.describe': { params: z.object({ paths: z.array(z.string().min(1)).max(100) }), result: z.array(ProjectChoice) },
  // Every worktree Antumi laid out, with what git says of each; sizes come as they are counted.
  // With conversationIds, only those conversations'; older cores ignore it and list every one.
  'worktrees.list': { params: z.object({ conversationIds: z.array(z.string().min(1)).max(500).optional() }), result: z.array(ManagedWorktree) },
  // Removes each worktree checkCleanWorktree allows, as it stands now. Branches stay unless
  // deleteBranch (worktree-branch-clean) asks for a finished task's to go once proven merged.
  'worktrees.clean': { params: z.object({ paths: z.array(z.string().min(1)).min(1).max(500), deleteBranch: z.boolean().optional() }), result: z.array(WorktreeCleanResult) },
  'projects.forget': { params: z.object({ path: z.string().min(1) }), result: Ok },
  // The project's own icon (a favicon, an app icon) as a data URL, or null when it keeps none
  // where projects usually do. Needs project-icons.
  'projects.icon': { params: z.object({ path: z.string().min(1) }), result: z.string().nullable() },
  // The project's .antumi/project.json as its checkout has it, or null when it has none.
  'projects.config': { params: z.object({ path: z.string().min(1) }), result: ProjectConfigInfo.nullable() },
  // Trusts the commands the user was shown, by their hash; ones changed since are refused again.
  'projects.trustConfig': { params: z.object({ path: z.string().min(1), hash: z.string().min(1).max(200) }), result: Ok },
  // Writes the project's .antumi/project.json as the user filled it in, its commands allowed as
  // written; with nothing in it, the file goes. Answers with what it now holds. Needs project-config-edit.
  'projects.writeConfig': { params: z.object({ path: z.string().min(1), config: ProjectConfig }), result: ProjectConfigInfo.nullable() },
  // A config to start the form from, read off the project's files (its lockfiles, a setup written
  // for another worktree tool), and what it was read from. Needs project-config-edit.
  'projects.suggestConfig': { params: z.object({ path: z.string().min(1) }), result: z.object({ config: ProjectConfig, from: z.array(z.string()) }) },
  // Files in these project folders whose path ends in `path` (a bare name, or a tail of one),
  // tracked or untracked but not ignored: absolute, the shallowest first, at most 20.
  'projects.findFile': {
    params: z.object({ roots: z.array(z.string().min(1)).min(1).max(20), path: z.string().min(1).max(1000) }),
    result: z.array(z.string())
  },
  // Files and folders in these project folders that fuzzily match `query`, tracked or untracked but
  // not ignored, the best first; an empty query gives each project's top level.
  'projects.searchFiles': {
    params: z.object({ roots: z.array(z.string().min(1)).min(1).max(20), query: z.string().max(200) }),
    result: z.array(ProjectFileMatch)
  },
  // What older clients call projects.recent / projects.forget.
  'repos.recent': { params: z.object({}), result: z.array(z.string()) },
  'repos.forget': { params: z.object({ path: z.string().min(1) }), result: Ok },
  'usage.list': { params: UsageParams, result: z.array(AgentUsage) },
  'usage.history': { params: UsageFilter, result: UsageHistory },
  'usage.scan': { params: z.object({}), result: UsageScanStatus },
  'usage.forecasts': { params: z.object({}), result: z.array(UsageForecast) },
  'usage.automation': { params: z.object({}), result: UsageAutomationState },
  'usage.configureAutomation': { params: UsageAutomationPolicy, result: UsageAutomationState },
  'usage.retryReset': { params: z.object({ id: z.string().min(1).max(300) }), result: UsageAutomationState },
  // Refetches now instead of waiting for the next poll; core rate-limits repeats.
  'usage.refresh': { params: UsageParams, result: z.array(AgentUsage) },
  // Spends one of the agent's resets where its credits say `usable`: the one `creditId` names, or
  // without one whichever the service picks. Then reads its usage again (usage.changed). The client
  // picks the request id and sends the same one on a retry, so a request that timed out is never
  // spent twice.
  'usage.useResetCredit': {
    params: z.object({ agent: AgentKind, account: AgentAccountId.optional(), requestId: z.string().uuid(), creditId: z.string().min(1).max(200).optional() }),
    result: z.object({ outcome: ResetCreditOutcome })
  },
  'agents.stats': { params: z.object({}), result: z.array(AgentStats) },
  'agents.conversationStats': { params: z.object({}), result: z.array(ConversationStats) },
  'dashboard.stats': { params: DashboardParams, result: DashboardStats },
  // Runs that start on their own once their time comes and their agent has quota again, one per
  // agent at a time, in list order: the open ones, then the recently settled. reorder takes the
  // open ones' ids in their new order; clear drops the settled ones from the list.
  'schedules.list': { params: z.object({}), result: ScheduledRunList },
  // Only task and conversation targets are the client's to create; core makes the resume runs.
  'schedules.create': { params: z.object({ target: RequestedTarget, notBefore: z.number().nullable() }), result: ScheduledRun },
  'schedules.update': {
    params: z.object({ id: z.string().uuid(), notBefore: z.number().nullable().optional(), text: z.string().trim().max(100000).optional() }),
    result: ScheduledRun
  },
  'schedules.reorder': { params: z.object({ ids: z.array(z.string().uuid()).max(500) }), result: Ok },
  'schedules.cancel': { params: z.object({ id: z.string().uuid() }), result: ScheduledRun },
  // Starts it now, without waiting for its time or its agent's quota.
  'schedules.runNow': { params: z.object({ id: z.string().uuid() }), result: ScheduledRun },
  'schedules.clear': { params: z.object({}), result: Ok },
  'mobile.routines': { params: z.object({}), result: z.array(RoutineSummary) },
  // Routines: rules that send instructions on a schedule, unattended.
  // Each occurrence becomes a scheduled run with the routine's id; the list carries only each
  // routine's latest run and how many are unread, runs pages through the rest, newest first.
  'routines.list': { params: z.object({}), result: RoutineList },
  'routines.previewCron': { params: z.object({ expression: CronExpression }), result: CronPreview },
  'routines.create': { params: RoutineFields, result: Routine },
  'routines.update': { params: z.object({ id: z.string().uuid() }).merge(RoutineFields.partial()), result: Routine },
  'routines.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  // Starts a run now, without waiting for the schedule or the quota; refused while one is at work.
  'routines.runNow': { params: z.object({ id: z.string().uuid() }), result: ScheduledRun },
  'routines.runs': {
    params: z.object({ routineId: z.string().uuid(), before: z.number().nullable().optional(), limit: z.number().int().min(1).max(50).default(50) }),
    result: ScheduledRunList
  },
  // The user looked at a run's result (its conversation), or at all of a routine's.
  'routines.markSeen': { params: z.object({ runId: z.string().uuid() }), result: Ok },
  'routines.markConversationSeen': { params: ConversationRef, result: Ok },
  'routines.markAllSeen': { params: z.object({ routineId: z.string().uuid() }), result: Ok },
  // Group chats, newest activity first. A member's conversation is a conversation of its own, with
  // the group chat's id on it; the chat behind each member's posts is read there.
  'discussions.list': { params: z.object({}), result: DiscussionList },
  'discussions.get': { params: DiscussionRef, result: Discussion },
  // Opens a conversation for each member and starts the first round at once.
  'discussions.create': { params: DiscussionCreate, result: Discussion },
  // The format a new group chat suits, judged from what was written by a member agent's small model
  // in one quick request. The page shows its own guess meanwhile. Needs discussion-format-suggest.
  'discussions.suggestFormat': { params: DiscussionFormatAsk, result: z.object({ format: DiscussionFormat, model: z.string().nullable() }) },
  // Every post, oldest first.
  'discussions.posts': { params: DiscussionRef, result: z.array(DiscussionPost) },
  // The user's word. Naming members (mentions) asks only them, and they must be idle; otherwise it
  // goes to every member in the next round, and starts one when the discussion is not running.
  'discussions.post': {
    params: DiscussionRef.merge(DiscussionMessageInput).extend({ mentions: z.array(z.string().uuid()).max(5).default([]) }).refine(hasDiscussionMessage),
    result: DiscussionPost
  },
  // A new topic, once nothing is out (checkNewDiscussionTopic): every member answers it alone first,
  // with what was said before as background, then the rounds and the summary go as for the first.
  'discussions.newTopic': { params: DiscussionRef.merge(DiscussionMessageInput).refine(hasDiscussionMessage), result: DiscussionPost },
  'discussions.readText': {
    params: DiscussionRef.extend({
      postId: z.string().uuid(), fileId: DiscussionTextFile.shape.id,
      offset: z.number().int().nonnegative(), length: z.number().int().min(1).max(ATTACHMENT_CHUNK_BYTES)
    }),
    result: z.object({ data: Base64Chunk })
  },
  // See checkDiscussionAction.
  'discussions.control': { params: DiscussionRef.extend({ action: DiscussionAction }), result: Discussion },
  'discussions.rename': { params: DiscussionRef.extend({ title: z.string().trim().min(1).max(200) }), result: Discussion },
  // See checkAddDiscussionMember and checkRemoveDiscussionMember. Needs discussion-members.
  'discussions.addMember': { params: DiscussionRef.extend({ member: DiscussionMemberFields }), result: Discussion },
  'discussions.removeMember': { params: DiscussionRef.extend({ memberId: z.string().uuid() }), result: Discussion },
  // Every project but the first, which stays (see checkEditDiscussionProjects). Needs discussion-projects.
  'discussions.setProjects': { params: DiscussionRef.extend({ projectPaths: z.array(z.string().trim().min(1)).min(1).max(MAX_TASK_REPOS) }), result: Discussion },
  'discussions.setPinned': { params: DiscussionRef.extend({ pinned: z.boolean() }), result: Discussion },
  // Puts a group chat away, read-only, or takes it out again (checkArchiveDiscussion). Needs
  // discussion-archive.
  'discussions.setArchived': { params: DiscussionRef.extend({ archived: z.boolean() }), result: Discussion },
  // Stops its members and deletes it with their conversations; their folders stay.
  'discussions.delete': { params: DiscussionRef, result: Ok },
  // Named reusable group chat configurations (feature discussion-presets).
  'discussionPresets.list': { params: z.object({}), result: z.array(DiscussionPreset) },
  'discussionPresets.save': { params: DiscussionPresetFields.safeExtend({ id: z.string().uuid().optional() }), result: DiscussionPreset },
  'discussionPresets.saveFromDiscussion': {
    params: z.object({
      discussionId: z.string().uuid(),
      name: DiscussionPresetName,
      description: z.string().trim().max(2000).optional()
    }),
    result: DiscussionPreset
  },
  'discussionPresets.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  'sources.list': { params: z.object({}), result: z.array(SourceDescriptor) },
  'sources.saveAutoInvestigation': { params: InstanceRef.extend({ config: AutoInvestigationConfig }), result: SourceDescriptor },
  'sources.fix': { params: ConversationRef, result: SourceFixInfo.nullable() },
  // An automatic investigation opening its issue's task, by its source_task_create tool: checked,
  // created and queued to start at once, or refused with why. Needs source-hub-tasks.
  'sources.createTask': { params: ConversationRef.extend({ task: SourceTaskProposal }), result: Task },
  'sources.proposeTask': {
    params: ConversationRef.extend({ task: SourceTaskProposal }),
    result: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('task'), task: Task }),
      z.object({ kind: z.literal('draft'), startsAfterReply: z.literal(true).optional() })
    ])
  },
  'sources.taskDraft': { params: ConversationRef, result: SourceTaskDraft.nullable() },
  'sources.createTaskFromDraft': {
    params: ConversationRef.extend({ draftId: SourceTaskDraft.shape.id, task: CreateTaskFields }),
    result: Task
  },
  'sources.startRepair': {
    params: ConversationRef.extend({ draftId: SourceTaskDraft.shape.id, permissionMode: ChatPermissionMode.optional() }),
    result: Task
  },
  'sources.autoInvestigations': { params: InstanceRef.extend({ cursor: z.string().optional(), limit: z.number().int().min(1).max(100).default(30) }), result: AutoInvestigationPage },
  'sources.retryAutoInvestigation': { params: ConversationRef, result: AutoInvestigationRun },
  'sources.cancelAutoInvestigation': { params: ConversationRef, result: AutoInvestigationRun },
  // An automatic run by its id, which is its conversation's: what a source block shows of it, a
  // stop (sourceRunStop) included. Needs source-run-reconcile.
  'sources.autoInvestigation': { params: ConversationRef, result: AutoInvestigationRun.nullable() },
  // Going on from a stop for the issue's change, in whichever stage it is: the issue as it is now
  // becomes the run's start, and its agent is told to go on. Needs source-run-reconcile.
  'sources.continueAutoInvestigation': { params: ConversationRef, result: AutoInvestigationRun },
  // Non-secret settings only; changing one marked bindsCredential signs the instance out.
  'sources.saveSettings': {
    params: InstanceRef.extend({
      settings: z.record(z.string().max(32), z.string().max(4000)),
      enabled: z.boolean().optional()
    }),
    result: SourceDescriptor
  },
  // Starts a sign-in flow owned by this connection; prompts arrive as sources.loginPrompt. The
  // client picks the flow id, so it knows it before the first prompt can arrive.
  'sources.login': { params: InstanceRef.extend({ flowId: z.string().uuid() }), result: FlowRef },
  'sources.answer': { params: FlowRef.extend({ promptId: z.string().min(1).max(64), value: z.string().max(4000) }), result: Ok },
  'sources.cancelLogin': { params: FlowRef, result: Ok },
  // Forgets the stored credential; settings stay.
  'sources.disconnect': { params: InstanceRef, result: Ok },
  'sources.updateSummaries': { params: z.object({}), result: z.array(SourceUpdateSummary) },
  'sources.updates': { params: z.object({ target: SourceUpdateTarget, before: z.number().int().positive().optional() }), result: SourceUpdates },
  'sources.refreshUpdates': { params: z.object({ target: SourceUpdateTarget }), result: SourceUpdateSummary },
  'sources.setWatching': { params: z.object({ target: SourceUpdateTarget, watching: z.boolean() }), result: SourceUpdateSummary },
  'sources.markUpdatesSeen': { params: z.object({ target: SourceUpdateTarget, through: z.number().int().nonnegative() }), result: SourceUpdateSummary },
  'sources.sendUpdates': { params: z.object({ target: SourceUpdateTarget, requestId: z.string().uuid(), through: z.number().int().nonnegative() }), result: SourceDeliveryInfo },
  'sources.inbox': { params: z.object({}), result: z.array(SourceInbox) },
  'sources.refresh': { params: InstanceRef, result: SourceInbox },
  // Read-only inbox details; images can follow the text. Needs source-issue-preview.
  'sources.issue': { params: IssueRef.extend({ images: z.boolean().optional() }), result: SourceIssuePreview },
  'sources.issueComments': { params: IssueRef.extend({ options: SourceCommentOptions }), result: SourceCommentPage },
  // Turns an issue into a pending task that carries the issue's text as a snapshot.
  'sources.import': { params: IssueRef.extend({ agent: AgentKind.nullable().optional() }), result: Task },
  // Opens a conversation to look into an issue, handed the issue's text the way a handoff is, in
  // a mode that reads and plans unless another is asked for.
  'sources.investigate': {
    params: IssueRef.extend({
      agent: AgentKind,
      projectPaths: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS),
      worktree: z.boolean().optional(),
      branch: z.string().trim().min(1).max(500).optional(),
      // What the user adds, shown as their first message.
      note: z.string().trim().max(100000).optional(),
      images: z.array(AttachmentId).max(MAX_CHAT_IMAGES).optional(),
      references: z.array(ChatReference).max(1000).optional(),
      allowBypass: AllowBypass,
      permissionMode: ChatPermissionMode.optional(),
      model: z.string().trim().min(1).max(200).optional(),
      effort: z.string().trim().min(1).max(200).optional(),
      modelProvider: ModelProviderId.optional()
    }),
    result: Conversation
  },
  // Fetches the issue of a conversation whose fetch failed or was cut off, and starts its agent on it.
  'sources.retryInvestigation': { params: z.object({ id: z.string().uuid() }), result: Conversation },
  'sources.dismiss': { params: IssueRef, result: SourceInbox },
  'sources.restore': { params: IssueRef, result: SourceInbox },
  // Fetches the task's issue again and replaces its snapshot.
  'sources.resync': { params: z.object({ taskId: z.string().min(1) }), result: Task },
  // Writing back to the issue a task or conversation came from (docs/SOURCE-WRITEBACK.md).
  'sources.writeback': { params: z.object({ target: SourceUpdateTarget }), result: SourceWriteback },
  'sources.writebackTransitions': { params: z.object({ target: SourceUpdateTarget }), result: SourceTransitions },
  'sources.writebackTransition': { params: z.object({ target: SourceUpdateTarget, id: z.string().min(1).max(500) }), result: SourceWrite },
  'sources.writebackComment': { params: z.object({ target: SourceUpdateTarget, markdown: z.string().min(1).max(MAX_WRITEBACK_COMMENT) }), result: SourceWrite },
  'sources.writebackRetry': { params: z.object({ id: z.string().uuid() }), result: SourceWrite },
  // lanes and options left out stay as they are, so a client from before them loses nothing.
  'sources.saveWriteback': { params: InstanceRef.extend({ config: SourceWritebackConfig, lanes: z.array(WritebackLane).max(50).optional(), options: WritebackOptions.optional() }), result: SourceDescriptor },
  // Adds someone whose replies to a question on the issue may wake its run (WritebackOptions
  // responders), as a comment of theirs names them. Needs source-tracker-questions.
  'sources.allowReplies': { params: InstanceRef.extend({ person: WritebackPerson }), result: SourceDescriptor },
  // What the rules would write for a task at a stage it has not reached; writes nothing. Needs source-writeback-lanes.
  'sources.writebackPlan': { params: z.object({ target: SourceUpdateTarget, trigger: SourceWritePlan.shape.trigger }), result: SourceWritePlan },
  // The agent's summary for the issue, saved by its source_report tool; never posted by it.
  'sources.saveReport': {
    params: z.object({
      conversationId: z.string().min(1), text: z.string().min(1).max(MAX_SOURCE_REPORT),
      outcome: SourceOutcome.optional(),
      verification: z.string().max(SOURCE_REPORT_LIMIT).optional(), question: z.string().max(SOURCE_REPORT_LIMIT).optional(), blocker: z.string().max(SOURCE_REPORT_LIMIT).optional()
    }),
    result: SourceWriteback
  },
  // Pull requests for a task's branches (feature pull-requests): one per repo the task writes to.
  // check: whether each can have one opened, and the one it has. draft: a title and description
  // from the small model. create: pushes the branch when the remote lacks its commits, then opens
  // it; `from` is the branch the client saw, refused (git-branch-changed) when the worktree is on
  // another by now. refresh: asks the host again now. unlink: forgets the pull request, and never
  // attaches that one to the task again by its branch.
  'pullRequests.check': { params: PullRequestTaskParams.extend({ repoPath: z.string().min(1).optional() }), result: z.array(PullRequestEligibility) },
  'pullRequests.baseBranches': { params: PullRequestRepoParams, result: z.array(z.string()) },
  'pullRequests.draft': { params: PullRequestRepoParams.extend({ base: PullRequestBase }), result: PullRequestDraft },
  'pullRequests.create': {
    params: PullRequestRepoParams.extend({ base: PullRequestBase, title: z.string().trim().min(1).max(256), body: z.string().max(65_536), draft: z.boolean(), from: z.string().min(1).max(500) }),
    result: PullRequestLink
  },
  'pullRequests.list': { params: PullRequestTaskParams, result: z.array(PullRequestLink) },
  // Every task's, for a client just connected.
  'pullRequests.listAll': { params: z.object({}), result: z.array(PullRequestLink) },
  'pullRequests.refresh': { params: PullRequestTaskParams.extend({ repoPath: z.string().min(1).optional() }), result: z.array(PullRequestLink) },
  'pullRequests.unlink': { params: PullRequestRepoParams, result: Ok },
  // This client has the task's pull requests on screen, or no longer; core follows those often,
  // and any other still open, now and then.
  'pullRequests.watch': { params: PullRequestTaskParams.extend({ open: z.boolean() }), result: Ok },
  // Sends the failed checks or the review comments named into the task's chat for its agent to
  // work on; a task handed in goes back to running, as any message to it does. Refused while the
  // agent is mid-turn (chat-busy).
  'pullRequests.handoff': { params: PullRequestRepoParams.extend({ kind: PullRequestHandoffKind, ids: z.array(z.string().min(1).max(200)).min(1).max(50) }), result: Task },
  // Merges on the host, only while its head is still the commit the client saw; the remote branch
  // stays, as the worktree holds it.
  'pullRequests.merge': { params: PullRequestRepoParams.extend({ method: PullRequestMergeMethod, expectedHeadSha: z.string().regex(/^[0-9a-f]{40}$/) }), result: PullRequestLink },
  // An agent opening a pull request for its task, called by Antumi's MCP server for the
  // conversation it serves; the user confirms in the chat where the agent asks nothing itself.
  'pullRequests.agentCreate': {
    params: z.object({ conversationId: z.string().uuid(), repoPath: z.string().min(1).optional(), base: PullRequestBase.optional(), title: z.string().trim().min(1).max(256), body: z.string().max(65_536), draft: z.boolean() }),
    result: AgentPullRequestRun
  },
  // A batch of short lines on what is running, written by a small model from summaries of it; kept
  // to play again. Needs danmaku.
  'danmaku.generate': { params: DanmakuGenerateParams, result: DanmakuGenerateResult },
  // Who would write them, who may be picked to, and what writing them has cost. Needs danmaku.
  'danmaku.status': { params: DanmakuStatusParams, result: DanmakuStatus },
  // The lines kept. Needs danmaku.
  'danmaku.corpus': { params: DanmakuCorpusParams, result: DanmakuCorpusInfo },
  'danmaku.clearCorpus': { params: z.object({ tone: DanmakuTone.optional() }), result: DanmakuCorpusInfo }
} as const

export const rpcNotifications = {
  'usage.analyticsChanged': z.object({}),
  // Every pull request of the task (pullRequests.list) after one is opened, refreshed or forgotten.
  'pullRequests.changed': z.object({ taskId: z.string(), links: z.array(PullRequestLink) }),
  'git.changed': z.object({}),
  'system.awakeChanged': z.object({ status: ComputerAwakeStatus }),
  'system.chatSettingsChanged': z.object({ settings: ChatSettings }),
  'mobile.chatDefaultsChanged': z.object({ defaultPermissionMode: ChatPermissionMode.nullable(), projectColors: ProjectColors.optional(), disabledAgents: DisabledAgents.optional() }),
  // Every installed skills repository (skills.list) after one is installed, updated, rolled back or removed.
  'skills.changed': z.object({ repos: z.array(SkillRepo) }),
  // Every MCP server (mcpServers.list) after one is added, changed or removed.
  'mcpServers.changed': z.object({ servers: z.array(McpServer) }),
  // Every model provider (modelProviders.list) after one is added, changed or removed.
  'modelProviders.changed': z.object({ providers: z.array(ModelProvider) }),
  // The accounts (accounts.list) after one is added, signed in, changed, removed or made active.
  'accounts.changed': z.object({ accounts: AgentAccounts }),
  // Why a sign-in that was meant to add an account added none (account-notices): it signed in as the account
  // another already is, so it was dropped. Said to every client, since the account is gone from the list
  // before anyone could read a mark on it. agent: whose sign-in; same: the id of the account it duplicated.
  'accounts.notice': z.object({ kind: z.literal('duplicate'), agent: AgentKind, same: AgentAccountId }),
  // Where an account's check-in stands now that core read or claimed it, by the page or by the daily claim (account-own-checkin):
  // an open account page shows it without asking again.
  'accounts.checkinChanged': z.object({ agent: AgentKind, id: AgentAccountId, status: AccountCheckin }),
  'system.agentCliChanged': z.object({ status: AgentCliStatus }),
  'system.environmentChanged': z.object({ environment: Environment }),
  // Entries just added to a stage's wire log; only to connections watching the conversation's.
  'debug.wireEntries': z.object({ conversationId: z.string(), stageId: z.string(), entries: z.array(WireEntry) }),
  // The whole list (schedules.list) whenever a run in it changes.
  'schedules.changed': z.object({ runs: ScheduledRunList }),
  // Every routine (routines.list) whenever one, or one of its runs, changes.
  'routines.changed': z.object({ routines: RoutineList }),
  'mobile.routinesChanged': z.object({ routines: z.array(RoutineSummary) }),
  // A group chat changed: its state, its members' status, or a post was added or settled.
  'agentProfiles.changed': z.object({ profile: AgentProfile }),
  'agentProfiles.deleted': z.object({ id: z.string().uuid() }),
  // Every group (agentGroups.list) whenever one is made, renamed or deleted.
  'agentGroups.changed': z.object({ groups: z.array(AgentGroup) }),
  // Only that it changed: a client showing that agent's memory lists it again.
  'agentMemories.changed': z.object({ profileId: z.string() }),
  'agentCalls.changed': z.object({ call: AgentCall }),
  'squadCalls.changed': z.object({ call: SquadCall }),
  'taskCalls.changed': z.object({ call: TaskCall }),
  'squads.changed': z.object({ squad: Squad }),
  'squads.runChanged': z.object({ run: SquadRun }),
  'discussions.changed': z.object({ discussion: Discussion }),
  'discussions.deleted': DiscussionRef,
  // Posts added or changed; to every connection, as there are few and they are short.
  'discussions.posts': z.object({ discussionId: z.string(), posts: z.array(DiscussionPost) }),
  'discussionPresets.changed': z.object({ presets: z.array(DiscussionPreset) }),
  'conversations.workFailed': WorkFailureNotice,
  'tasks.reviewReady': TaskReviewNotice,
  // ordinaryTask: task ownership as of the change. Older cores leave it out.
  'conversations.changed': z.object({ conversation: Conversation, ordinaryTask: z.boolean().optional() }),
  'conversations.deleted': ConversationRef,
  // A conversation's to-dos as they now stand; to every connection, as they are few and short.
  'todos.changed': z.object({ conversationId: z.string(), groups: TodoList }),
  // Items added or changed, newest revision each; only to connections watching the conversation.
  'conversations.chatItems': z.object({ conversationId: z.string(), items: ChatItemList, replaceStage: z.string().optional() }),
  // Text streamed onto an assistant or reasoning item the client already holds. Item ids are
  // unique within a stage only; an older core leaves the stage out.
  'conversations.chatDelta': z.object({ conversationId: z.string(), stageId: z.string().optional(), itemId: z.string(), append: z.string() }),
  'tasks.changed': z.object({ task: Task }),
  'tasks.deleted': z.object({ id: z.string() }),
  'wechatRemote.changed': z.object({ status: WechatRemoteStatus }),
  'mobile.changed': z.object({ status: MobileStatus }),
  'channels.changed': z.object({ channels: z.array(Channel) }),
  'channels.taskReportsChanged': z.object({ taskId: z.string(), reports: z.array(ChannelTaskReport) }),
  'channels.taskFeedbackChanged': z.object({ taskId: z.string(), feedback: z.array(ChannelTaskFeedback) }),
  'sessions.data': z.object({ sessionId: z.string(), data: z.string(), offset: z.number().int() }),
  'sessions.exit': z.object({ sessionId: z.string(), exitCode: z.number() }),
  'quota.alert': QuotaAlert,
  'usage.changed': z.object({ usage: AgentUsage }),
  'terminals.changed': z.object({ terminals: z.array(Terminal) }),
  'terminalCommands.changed': z.object({ commands: z.array(TerminalCommand) }),
  'bookmarks.changed': z.object({ bookmarks: z.array(Bookmark) }),
  // Only that it changed: a client asks again for what it shows.
  'browserHistory.changed': z.object({}),
  'chatCommands.changed': z.object({ commands: z.array(SavedChatCommand) }),
  'codingRules.changed': z.object({ rules: z.array(CodingRule) }),
  'codingRules.snapshotsChanged': z.object({ conversationId: z.string() }),
  // The hosted browser: its status to every connection; a conversation's tabs to the connections
  // watching them (browser.watch).
  'browser.changed': z.object({ status: BrowserStatus }),
  'browser.showTab': z.object({ tabId: z.string() }),
  'browser.tabsChanged': z.object({ conversationId: z.string().nullable(), tabs: z.array(BrowserTab) }),
  'browser.downloadsChanged': z.object({ downloads: z.array(BrowserDownload) }),
  // Worktrees were cleaned, or their sizes counted: list them again.
  'worktrees.changed': z.object({}),
  'plugins.changed': z.object({ plugins: z.array(PluginInfo) }),
  // A plugin's notify (plugin-host-records.ts): only to clients reading PLUGIN_NOTIFICATIONS_READ.
  'plugins.notification': PluginNotification,
  // Only to clients reading PLUGIN_VIEWS_READ and PLUGIN_BADGES_READ, never to a phone.
  'plugins.viewChanged': PluginViewChanged,
  'plugins.badgesChanged': PluginBadgesChange,
  // Events for a page the connection subscribed (plugins.subscribe): only to it, only if it reads PLUGIN_PAGE_EVENTS_READ, never to a phone.
  'plugins.pageEvents': PluginPageEvents,
  'pets.changed': PetLibraryState,
  'sources.listChanged': z.object({ sources: z.array(SourceDescriptor) }),
  'sources.autoInvestigationChanged': InstanceRef.extend({ info: AutoInvestigationInfo, run: AutoInvestigationRun.optional() }),
  'sources.updatesChanged': z.object({ summaries: z.array(SourceUpdateSummary) }),
  'sources.writebackChanged': z.object({ writeback: SourceWriteback }),
  'sources.inboxChanged': z.object({ inbox: SourceInbox }),
  // Sent only to the connection that started the flow.
  'sources.loginPrompt': z.object({ flowId: z.string(), promptId: z.string(), prompt: LoginPrompt }),
  'sources.loginNotice': z.object({ flowId: z.string(), notice: LoginNotice }),
  'sources.loginFinished': z.object({
    flowId: z.string(),
    provider: SourceId,
    instance: SourceId,
    account: z.string().nullable(),
    problem: SourceProblem.nullable()
  })
} as const

export type RpcMethod = keyof typeof rpcMethods
export type RpcParams<M extends RpcMethod> = z.input<(typeof rpcMethods)[M]['params']>
export type RpcParsedParams<M extends RpcMethod> = z.output<(typeof rpcMethods)[M]['params']>
export type RpcResult<M extends RpcMethod> = z.output<(typeof rpcMethods)[M]['result']>

export type RpcNotificationName = keyof typeof rpcNotifications
export type RpcNotificationParams<N extends RpcNotificationName> = z.output<
  (typeof rpcNotifications)[N]
>

// Typed views: indexing these with a generic M yields M's own schema, where
// indexing the raw literals widens to the union of every method's schema.
export const rpcSchemas: {
  [M in RpcMethod]: { params: z.ZodType<RpcParsedParams<M>>; result: z.ZodType<RpcResult<M>> }
} = rpcMethods
export const rpcNotificationSchemas: {
  [N in RpcNotificationName]: z.ZodType<RpcNotificationParams<N>>
} = rpcNotifications

export function isRpcMethod(name: string): name is RpcMethod {
  return Object.hasOwn(rpcMethods, name)
}

export function isRpcNotificationName(name: string): name is RpcNotificationName {
  return Object.hasOwn(rpcNotifications, name)
}

export const RPC_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  // Domain failures; `data.reason` carries a stable code the UI can localize.
  rejected: -32000
} as const

export const RpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.number(),
  method: z.string(),
  params: z.unknown().optional()
})

// Order matters: z.unknown() accepts a missing key, so the error shape must be
// tried before the result shape or every error would parse as a result.
export const RpcFrame = z.union([
  RpcRequest,
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.number().nullable(),
    error: z.object({
      code: z.number(),
      message: z.string(),
      // payload: what a refusal says beyond its reason, in a shape the method documents.
      data: z.object({ reason: z.string(), payload: z.unknown().optional() }).optional()
    })
  }),
  z.object({ jsonrpc: z.literal('2.0'), id: z.number(), result: z.unknown() }),
  z.object({ jsonrpc: z.literal('2.0'), method: z.string(), params: z.unknown() })
])
export type RpcFrame = z.infer<typeof RpcFrame>

// Written by core on startup; clients discover port and token from it.
export const CoreEndpoint = z.object({
  port: z.number().int(),
  token: z.string(),
  pid: z.number().int(),
  protocolVersion: z.number().int(),
  // The core's package version, so an app newer than the core serving its home can replace it.
  // Older cores leave it out, which reads as outdated.
  version: z.string().optional()
})
export type CoreEndpoint = z.infer<typeof CoreEndpoint>

export function coreUrl(endpoint: Pick<CoreEndpoint, 'port' | 'token'>): string {
  return `ws://127.0.0.1:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`
}
