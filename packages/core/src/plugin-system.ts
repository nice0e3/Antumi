import path from 'node:path'
import { PLUGIN_BADGES_READ, agentReadiness, quotaTarget, type AgentKind, type AgentUsage, type ChatItem, type Conversation, type PluginInfo, type PullRequestLink, type QuotaAlert, type Task } from '@antumi/protocol'
import type { AgentAccountStore } from './agent-accounts'
import type { AgentProfileService } from './agent-profile-service'
import type { AttachmentStore } from './attachment-store'
import type { BrowserService } from './browser-service'
import type { ChatSettingsStore } from './chat-settings'
import type { ConversationService } from './conversation-service'
import type { CredentialStore } from './credential-store'
import type { EnvironmentService } from './environment-check'
import type { ModelProviderStore } from './model-providers'
import { pluginAgentMethods } from './plugin-agents'
import { PluginBadges, pluginBadgeMethods } from './plugin-badges'
import { pluginCardMethods } from './plugin-chat-cards'
import { pluginChatItem, pluginConversationMethods } from './plugin-conversations'
import { PluginData } from './plugin-data'
import { PluginEvents } from './plugin-events'
import { PluginHost } from './plugin-host'
import { pluginModelMethods } from './plugin-model'
import { pluginNotifyMethods, pluginReaders } from './plugin-notify'
import type { PluginOrigins } from './plugin-origins'
import { PluginPromptContext } from './plugin-prompt-context'
import { PluginRateLimits } from './plugin-rate-limits'
import { pluginRoutineMethods } from './plugin-routines'
import type { PluginRpcParts } from './plugin-rpc-handlers'
import { PluginService } from './plugin-service'
import { PluginSettingsStore } from './plugin-settings'
import { pluginSourceMethods } from './plugin-sources'
import { pluginStorageMethods } from './plugin-storage'
import { pluginTargetRefusal } from './plugin-targets'
import { pluginTaskMethods } from './plugin-tasks'
import { pluginUsageMethods } from './plugin-usage'
import { pluginRefreshMethods } from './plugin-view-refresh'
import { pluginWorkspaceMethods } from './plugin-workspace'
import type { ProjectRegistry } from './project-registry'
import type { PullRequestStore } from './pull-request-store'
import { accountQuickDeps, QuickRequests } from './quick-request'
import type { RoutineService } from './routine-service'
import type { Connection } from './rpc-server'
import type { SmallModelStore } from './small-model-store'
import type { SourceConfigStore } from './source-config'
import type { SourceService } from './source-service'
import type { SourceUpdates } from './source-updates'
import type { SquadService } from './squad-service'
import { taskUserActs, type TaskUserActDeps } from './task-user-acts'
import type { TaskService } from './task-service'
import type { UsageAnalytics } from './usage-analytics'

// What the plugin system reads of core when it starts. Main's own stores, passed narrow.
export type PluginStartDeps = {
  home: string
  version: string
  credentials: Pick<CredentialStore, 'get' | 'set' | 'delete'>
  sources: SourceService
  sourceConfig: SourceConfigStore
  sourceUpdates: Pick<SourceUpdates, 'setArrivals'>
  browser: Pick<BrowserService, 'pluginSession'>
  tasks: Pick<TaskService, 'find' | 'setCreatedListener'>
  conversations: Pick<ConversationService, 'get' | 'chatPage' | 'setLifecycleListener'>
  // A conversation as stored, null once deleted: what an event about it carries.
  storedConversation(id: string): Conversation | null
  origins: PluginOrigins
  clients(): Iterable<Connection>
  // The plugin listing changed, for clients to hear.
  listChanged(plugins: PluginInfo[]): void
}

// What the host's later method groups read, once the services they call exist.
export type PluginHostDeps = {
  tasks: Pick<TaskService, 'list' | 'find' | 'create' | 'changes' | 'diff'> & TaskUserActDeps['tasks']
  automatic: TaskUserActDeps['automatic']
  squads: Pick<SquadService, 'complete' | 'list'>
  profiles: Pick<AgentProfileService, 'saved' | 'heldMode' | 'list'>
  projects: Pick<ProjectRegistry, 'recent'>
  chatSettings: Pick<ChatSettingsStore, 'current'>
  conversations: Pick<ConversationService, 'list' | 'get' | 'chatPage' | 'attend' | 'continue' | 'send' | 'create' | 'startModesFor' | 'addPluginCard' | 'changes' | 'diff' | 'chatCatalog'>
  sources: Pick<SourceService, 'list' | 'inbox'>
  pullRequests: Pick<PullRequestStore, 'list'>
  environment: Pick<EnvironmentService, 'current'>
  modelProviders: Pick<ModelProviderStore, 'list'>
  standingUsage: { list(): readonly AgentUsage[] }
  routines: Pick<RoutineService, 'get' | 'runNow'>
  smallModels: SmallModelStore
  accounts: Pick<AgentAccountStore, 'launch' | 'home' | 'list'>
  analytics: Pick<UsageAnalytics, 'quick'>
  defaultAgent(): AgentKind | null
  attachments: Pick<AttachmentStore, 'putText'>
}

export type PluginSystem = {
  readonly service: PluginService
  // Second phase: the host's method groups that call services made after the plugins load, and
  // prompt context. Returns what the RPC layer reads.
  attachHost(deps: PluginHostDeps): PluginRpcParts
  // Core's own events, as plugins hear of them.
  chatItems(conversationId: string, items: readonly ChatItem[]): void
  conversationDeleted(id: string): void
  taskDeleted(id: string): void
  taskMoved(before: Task, after: Task): void
  quotaAlert(alert: QuotaAlert): void
  pullRequestsChanged(taskId: string, links: readonly PullRequestLink[]): void
  close(): Promise<void>
}

// Builds the plugin system: stores, host, service, events and schedules. Loads the installed
// plugins, then starts the events they listen to. Contributors join with service.addContributor
// once their store exists.
export async function startPlugins(deps: PluginStartDeps): Promise<PluginSystem> {
  const { home, sources, tasks, conversations, origins } = deps
  // Events and schedules on their way to plugins (plugin-events.ts); made once the plugin service is.
  let events: PluginEvents | undefined
  let promptContext: PluginPromptContext | undefined
  const data = new PluginData(path.join(home, 'plugin-data'))
  const settings = new PluginSettingsStore(path.join(home, 'plugin-settings.json'), deps.credentials)
  await settings.load()
  const badges = new PluginBadges(path.join(home, 'plugin-badges.json'), (change) => {
    for (const client of pluginReaders(deps.clients(), PLUGIN_BADGES_READ)) client.notify('plugins.badgesChanged', change)
  })
  await badges.load()
  // What a plugin's backend may call back into (plugin-host.ts): each group of methods registers here.
  const host = new PluginHost()
  // Each plugin's hourly limits on what it writes (plugin-rate-limits.ts), shared by every group.
  const limits = new PluginRateLimits()
  host.register(pluginStorageMethods(data, limits))
  // What a view, a badge or a view call is about, as a plugin may read it.
  const targets = { task: (id: string) => tasks.find(id), conversation: (id: string) => conversations.get(id) }
  const plugins = new PluginService(path.join(home, 'plugins'), deps.version, sources, deps.sourceConfig, [],
    (list) => {
      deps.listChanged(list)
      events?.rebuild()
      promptContext?.rebuild()
      // A plugin turned off or removed takes its badges with it.
      badges.retain(new Set(list.filter((plugin) => plugin.enabled).map((plugin) => plugin.id)))
    }, deps.browser, {
      host, data, settings,
      targets: (manifest, target) => pluginTargetRefusal(targets, manifest, target),
      events: {
        installed: (id) => events?.lifecycle(id, 'plugin.installed', {}),
        updated: (id, previousVersion) => events?.lifecycle(id, 'plugin.updated', { previousVersion }),
        uninstalling: (id) => events?.uninstalling(id) ?? Promise.resolve(),
        reset: (id) => events?.reset(id),
        paused: (id) => events?.paused(id) ?? null,
        learned: () => {
          events?.rebuild()
          promptContext?.rebuild()
        }
      },
      promptContext: { paused: (id) => promptContext?.paused(id) ?? null, reset: (id) => promptContext?.reset(id) }
    })
  await plugins.load()
  const started = new PluginEvents({
    targets: () => plugins.eventTargets(), manifestOf: (id) => plugins.enabledManifest(id), deliverEvents: (id, batch, signal) => plugins.deliverEvents(id, batch, signal),
    deliverSchedule: (id, schedule) => plugins.deliverSchedule(id, schedule), changed: () => plugins.refresh()
  })
  events = started
  started.rebuild()
  // Listeners that raise nothing until the events exist, so they are set only now.
  sources.setArrivals({
    listening: () => started.listening('source.itemArrived'),
    arrived: (provider, instance, keys) => { for (const key of keys) started.emit('source.itemArrived', () => ({ key: `${provider}/${instance}/${key}`, data: { provider, instance, key } })) }
  })
  deps.sourceUpdates.setArrivals({
    listening: () => started.listening('source.commentArrived'),
    arrived: ({ provider, instance, key }) => started.emit('source.commentArrived', () => ({ key: `${provider}/${instance}/${key}`, data: { provider, instance, key } }))
  })
  // A conversation is held to what a plugin may read (pluginVisible); one a plugin itself
  // sent into raises no turn.ended or request.waiting for it, the others hear of it.
  conversations.setLifecycleListener({
    created: (conversation) => started.emit('conversation.created', () => ({ key: conversation.id, data: { conversationId: conversation.id, taskId: conversation.taskId ?? null }, conversation })),
    archived: (conversation) => started.emit('conversation.archived', () => ({ key: conversation.id, data: { conversationId: conversation.id, taskId: conversation.taskId ?? null }, conversation }))
  })
  tasks.setCreatedListener((task) => started.emit('task.created', () => ({ key: task.id, data: { taskId: task.id } })))

  return {
    service: plugins,
    attachHost(core: PluginHostDeps): PluginRpcParts {
      const { chatSettings, profiles } = core
      // A plugin's reads and writes of Antumi's own data (plugin-host-records.ts), each group under its
      // scopes; writes are held to the user's own rules and to each plugin's hourly limits.
      // A plugin's start and accept are the user's own (rpc-handlers' tasks.start and tasks.move to done).
      const taskActs = taskUserActs({ tasks: core.tasks, automatic: core.automatic, squads: core.squads })
      host.register(pluginTaskMethods({
        list: () => core.tasks.list(), find: (id) => core.tasks.find(id), profileName: (id) => profiles.saved(id)?.name ?? null, recentProjects: () => core.projects.recent(),
        profileAgent: (id) => profiles.saved(id)?.agent ?? null, disabledAgents: () => chatSettings.current().disabledAgents ?? [],
        create: (fields, plugin) => core.tasks.create(fields, undefined, undefined, plugin),
        start: (id) => taskActs.start(id, false),
        complete: (id) => taskActs.move(id, 'done'),
        limits
      }))
      host.register(pluginConversationMethods({ chats: core.conversations, origins, profiles, settings: () => chatSettings.current(), recentProjects: () => core.projects.recent(), limits }))
      host.register(pluginWorkspaceMethods({
        task: (id) => core.tasks.find(id), conversation: (id) => core.conversations.get(id),
        taskChanges: (id) => core.tasks.changes(id), taskDiff: (id, project, file) => core.tasks.diff(id, project, file),
        conversationChanges: (id) => core.conversations.changes(id), conversationDiff: (id, project, file) => core.conversations.diff(id, project, file),
        pullRequests: (taskId) => core.pullRequests.list(taskId)
      }))
      host.register(pluginSourceMethods({ list: () => core.sources.list(), inbox: (provider, instance) => core.sources.inbox(provider, instance), tasks: () => core.tasks.list() }))
      host.register(pluginAgentMethods({ readiness: (agent) => agentReadiness(agent, core.environment.current(), chatSettings.current().disabledAgents ?? [], core.modelProviders.list()), profiles: () => profiles.list(), squads: () => core.squads.list() }))
      host.register(pluginUsageMethods({ standing: () => core.standingUsage.list() }))
      host.register(pluginRoutineMethods({ exists: (id) => core.routines.get(id) !== null, runNow: (id) => core.routines.runNow(id), limits }))
      host.register(pluginModelMethods({
        quick: new QuickRequests(accountQuickDeps((agent) => core.conversations.chatCatalog(agent), core.smallModels, core.accounts, (facts) => core.analytics.quick(facts))),
        smallJobModel: (agent) => chatSettings.current().titleModels?.[agent], defaultAgent: core.defaultAgent,
        disabledAgents: () => chatSettings.current().disabledAgents ?? [], limits
      }))
      host.register(pluginNotifyMethods({ clients: deps.clients, task: (id) => core.tasks.find(id), conversation: (id) => core.conversations.get(id), limits }))
      // What plugins show of their own: views changing, badges and chat cards (plugin-views.ts).
      host.register(pluginRefreshMethods({ clients: deps.clients, limits }))
      host.register(pluginBadgeMethods({ ...targets, badges, limits }))
      host.register(pluginCardMethods({ chats: core.conversations, limits }))
      // Context plugins add to what the user sends, counted against the same hourly message limit.
      const context = new PluginPromptContext({
        targets: () => plugins.promptContextTargets(),
        ask: (id, conversationId, text, signal) => plugins.askPromptContext(id, conversationId, text, signal),
        conversation: (id) => core.conversations.get(id), limits,
        putText: (conversationId, text) => core.attachments.putText(conversationId, text),
        changed: () => plugins.refresh()
      })
      promptContext = context
      context.rebuild()
      return { origins, badges, pages: started, promptContext: context }
    },
    // A turn that ended and a request that waits, as plugins hear of them. Neither reaches the plugin
    // whose own message started the turn. Looked at only where some plugin listens.
    chatItems(conversationId, items) {
      if (!started.listening('turn.ended') && !started.listening('request.waiting')) return
      for (const item of items) {
        if (item.kind === 'turn') {
          started.emit('turn.ended', () => {
            const conversation = deps.storedConversation(conversationId)
            const turn = pluginChatItem(item, () => null)
            if (!conversation || turn?.kind !== 'turn') return null
            return {
              key: conversationId, conversation, skip: origins.turnPlugin(conversationId, item.id),
              data: { conversationId, taskId: conversation.taskId ?? null, outcome: turn.state, failure: turn.failure, durationMs: turn.durationMs, usage: turn.usage }
            }
          })
        } else if ((item.kind === 'approval' || item.kind === 'question') && item.resolution === null && !(item.kind === 'question' && item.async)) {
          started.emit('request.waiting', () => {
            const conversation = deps.storedConversation(conversationId)
            if (!conversation) return null
            // The turn it is raised in is the one the newest user message began.
            const sent = origins.involves(conversationId) ? conversations.chatPage(conversationId).items.findLast((each) => each.kind === 'user' && each.id.startsWith('u:')) : undefined
            return {
              key: `${conversationId}|${item.requestId}`, conversation, skip: sent ? origins.messagePlugin(conversationId, sent.id.slice(2)) : null,
              data: { conversationId, taskId: conversation.taskId ?? null, kind: item.kind }
            }
          })
        }
      }
    },
    conversationDeleted(id) { badges.forget({ kind: 'conversation', id }) },
    taskDeleted(id) {
      started.emit('task.deleted', () => ({ key: id, data: { taskId: id } }))
      badges.forget({ kind: 'task', id })
    },
    taskMoved(before, after) {
      started.emit('task.statusChanged', () => ({ key: after.id, data: { taskId: after.id, before: before.status, after: after.status } }))
    },
    quotaAlert(alert) {
      started.emit('quota.alert', () => ({
        key: `${quotaTarget(alert)}|${alert.window}|${alert.model ?? ''}`,
        data: { agent: alert.target.kind === 'agent' ? alert.target.agent : null, window: alert.window, model: alert.model, level: alert.level, resetsAt: alert.resetsAt }
      }))
    },
    pullRequestsChanged(taskId, links) {
      started.emit('pullRequest.changed', () => {
        const pullRequests = links.map((link) => ({ number: link.number, state: link.status?.state ?? null, draft: link.status?.draft ?? null }))
        return { key: taskId, data: { taskId, pullRequests }, same: JSON.stringify(pullRequests) }
      })
    },
    async close() {
      started.close()
      await plugins.close()
      await badges.close()
    }
  }
}
