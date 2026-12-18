import { z } from 'zod'
import { AgentKind } from './agent'
import { MAX_TASK_REPOS } from './task-limits'

// What a plugin reads of Antumi's own data through the host (docs/PLUGIN-SYSTEM-PLAN.md, 宿主 API):
// narrow records of their own, never the types clients use, so Antumi can change those freely.
// Core maps into them in one place per area (plugin-tasks.ts, plugin-conversations.ts, …). They
// carry no credential, account, provider payload or path outside a project or its worktree.

// Agent kinds stay plain strings in what a plugin reads: Antumi adds agents often, and a plugin
// built before one must still read a record that names it.
const AgentName = z.string().min(1).max(40)
const Id = z.string().min(1).max(200)
const Path = z.string().min(1).max(4096)
const Url = z.string().max(2000)

export const PLUGIN_LIST_LIMIT = 200
export const PLUGIN_TEXT_LIMIT = 16_000
export const PLUGIN_ITEMS_PAGE_LIMIT = 100
// A page of conversation items is cut before it passes this many bytes of JSON.
export const PLUGIN_ITEMS_PAGE_BYTES = 256 * 1024
export const PLUGIN_TOOL_EXCERPT = 1000
export const PLUGIN_DIFF_BYTES = 256 * 1024
export const PLUGIN_CHANGED_FILES_LIMIT = 500
export const PLUGIN_PROMPT_LIMIT = 16_000
export const PLUGIN_ANSWER_LIMIT = 8000
export const PLUGIN_SOURCE_MARKDOWN_LIMIT = 64 * 1024
export const PLUGIN_SOURCE_COMMENTS_LIMIT = 50
export const PLUGIN_SOURCE_COMMENT_LIMIT = 4000

// The issue a task or conversation came from.
export const PluginSourceRef = z.object({ provider: Id, instance: Id, key: Id, url: Url, title: z.string().max(500).nullable() })
export type PluginSourceRef = z.infer<typeof PluginSourceRef>

export const PLUGIN_TASK_STATUSES = ['pending', 'running', 'review', 'done', 'abandoned'] as const
export const PluginTaskStatus = z.enum(PLUGIN_TASK_STATUSES)
export type PluginTaskStatus = z.infer<typeof PluginTaskStatus>

// plugin: the plugin that created it, absent when the user did.
export const PluginTask = z.object({
  id: Id,
  title: z.string().max(1000),
  details: z.string().max(100_000),
  status: PluginTaskStatus,
  agent: AgentName.nullable(),
  // The saved agent it is given to, by its name.
  profileName: z.string().max(100).nullable(),
  // The first is primary. worktreePath: where its agent works, once it has started there.
  projects: z.array(z.object({ path: Path, branch: z.string().max(500).nullable(), worktreePath: Path.nullable(), reference: z.boolean() })),
  dependsOn: z.array(Id),
  source: PluginSourceRef.nullable(),
  conversationId: Id.nullable(),
  awaitingInput: z.boolean(),
  plugin: z.string().max(120).optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type PluginTask = z.infer<typeof PluginTask>

// stopped: no agent process · starting · idle: up, no turn running · running · waiting: on the user.
export const PLUGIN_CONVERSATION_STATES = ['stopped', 'starting', 'idle', 'running', 'waiting'] as const
export const PluginConversationState = z.enum(PLUGIN_CONVERSATION_STATES)
export type PluginConversationState = z.infer<typeof PluginConversationState>
export const PLUGIN_TURN_STATES = ['completed', 'interrupted', 'failed'] as const
export const PluginTurnState = z.enum(PLUGIN_TURN_STATES)
export type PluginTurnState = z.infer<typeof PluginTurnState>

// Titles and state only: what was said is conversations.items, under conversations:content.
export const PluginConversation = z.object({
  id: Id,
  title: z.string().max(1000),
  agent: AgentName,
  profileName: z.string().max(100).nullable(),
  // Empty where it works in a folder Antumi made for it rather than in a project.
  projects: z.array(Path),
  taskId: Id.nullable(),
  routineId: Id.nullable(),
  state: PluginConversationState,
  lastTurn: PluginTurnState.nullable(),
  archived: z.boolean(),
  pinned: z.boolean(),
  source: PluginSourceRef.nullable(),
  plugin: z.string().max(120).optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type PluginConversation = z.infer<typeof PluginConversation>

const ItemBase = z.object({ id: Id, at: z.number() })
export const PLUGIN_TOOL_STATUSES = ['running', 'done', 'failed', 'denied', 'interrupted'] as const
// What was said, as a plugin reads it: no reasoning, no raw tool output beyond an excerpt, images
// by count. truncated: the text was cut at PLUGIN_TEXT_LIMIT (an excerpt, at PLUGIN_TOOL_EXCERPT).
export const PluginChatItem = z.discriminatedUnion('kind', [
  // plugin: the plugin that sent it, absent for the user's own.
  ItemBase.extend({ kind: z.literal('user'), text: z.string().max(PLUGIN_TEXT_LIMIT), truncated: z.boolean(), images: z.number().int().nonnegative(), plugin: z.string().max(120).optional() }),
  ItemBase.extend({ kind: z.literal('assistant'), text: z.string().max(PLUGIN_TEXT_LIMIT), truncated: z.boolean(), streaming: z.boolean() }),
  ItemBase.extend({ kind: z.literal('tool'), name: z.string().max(200), summary: z.string().max(500), status: z.enum(PLUGIN_TOOL_STATUSES), excerpt: z.string().max(PLUGIN_TOOL_EXCERPT).nullable(), truncated: z.boolean() }),
  ItemBase.extend({
    kind: z.literal('turn'), state: PluginTurnState, durationMs: z.number().nullable(),
    failure: z.string().max(100).nullable(),
    usage: z.object({ input: z.number().nullable(), output: z.number().nullable(), total: z.number().nullable() }).nullable()
  })
])
export type PluginChatItem = z.infer<typeof PluginChatItem>

export const PLUGIN_FILE_STATES = ['added', 'modified', 'deleted', 'renamed', 'untracked'] as const
export const PluginChangedFile = z.object({
  path: Path, oldPath: Path.nullable(), state: z.enum(PLUGIN_FILE_STATES),
  additions: z.number().int().nullable(), deletions: z.number().int().nullable()
})
export type PluginChangedFile = z.infer<typeof PluginChangedFile>
// One project's changes: a task's since its branch started, a conversation's uncommitted ones.
// commits: since the branch started (a task) or the conversation did, null where not known.
export const PluginProjectChanges = z.object({
  path: Path, branch: z.string().max(500).nullable(), commits: z.number().int().nonnegative().nullable(),
  files: z.array(PluginChangedFile).max(PLUGIN_CHANGED_FILES_LIMIT), truncated: z.boolean()
})
export type PluginProjectChanges = z.infer<typeof PluginProjectChanges>

export const PluginPullRequest = z.object({
  project: Path,
  number: z.number().int().positive(),
  url: Url,
  headBranch: z.string().max(500),
  base: z.string().max(500),
  // null until Antumi first read it from the host.
  state: z.enum(['open', 'merged', 'closed']).nullable(),
  draft: z.boolean().nullable(),
  title: z.string().max(500).nullable(),
  mergeable: z.enum(['mergeable', 'conflicting', 'unknown']).nullable(),
  checks: z.object({ passed: z.number().int(), failed: z.number().int(), pending: z.number().int() }).nullable(),
  fetchedAt: z.number().nullable()
})
export type PluginPullRequest = z.infer<typeof PluginPullRequest>

export const PluginSourceItem = z.object({
  provider: Id, instance: Id, key: Id, title: z.string().max(500), url: Url,
  status: z.string().max(100), statusCategory: z.string().max(40), type: z.string().max(100),
  priority: z.string().max(100).nullable(), updatedAt: z.number().nullable(),
  conversationId: Id.nullable(), taskId: Id.nullable()
})
export type PluginSourceItem = z.infer<typeof PluginSourceItem>
export const PluginSourceInbox = z.object({
  provider: Id, instance: Id, name: z.string().max(100), active: z.boolean(),
  refreshedAt: z.number().nullable(), problem: z.string().max(100).nullable(),
  items: z.array(PluginSourceItem).max(PLUGIN_LIST_LIMIT), truncated: z.boolean()
})
export type PluginSourceInbox = z.infer<typeof PluginSourceInbox>
// The issue as last stored with a task made from it: untrusted text, never fetched for the plugin.
export const PluginSourceDetail = z.object({
  markdown: z.string().max(PLUGIN_SOURCE_MARKDOWN_LIMIT), truncated: z.boolean(), fetchedAt: z.number(),
  comments: z.array(z.object({
    id: Id, author: z.string().max(500), createdAt: z.number(), url: Url,
    markdown: z.string().max(PLUGIN_SOURCE_COMMENT_LIMIT), truncated: z.boolean()
  })).max(PLUGIN_SOURCE_COMMENTS_LIMIT)
})
export type PluginSourceDetail = z.infer<typeof PluginSourceDetail>

export const PluginAgents = z.object({
  agents: z.array(z.object({ kind: AgentName, label: z.string().max(100), ready: z.boolean(), disabled: z.boolean() })),
  saved: z.array(z.object({ id: Id, name: z.string().max(100), agent: AgentName, model: z.string().max(200).nullable(), capability: z.enum(['readOnly', 'develop']) })),
  teams: z.array(z.object({ id: Id, name: z.string().max(200) }))
})
export type PluginAgents = z.infer<typeof PluginAgents>

// Each agent's quota as what runs on it next sees it.
export const PluginUsage = z.object({
  agents: z.array(z.object({
    agent: AgentName,
    status: z.enum(['ok', 'signed-out', 'error']),
    plan: z.string().max(100).nullable(),
    windows: z.array(z.object({ kind: z.string().max(40), model: z.string().max(200).nullable(), usedPercent: z.number(), windowMinutes: z.number(), resetsAt: z.number().nullable() })),
    updatedAt: z.number()
  }))
})
export type PluginUsage = z.infer<typeof PluginUsage>

// A write the same click of the user's would not have done: reason is the code Antumi gives the
// user there (not-pending, dependencies-unfinished, channel-managed, …), message says it in words.
export const PluginRefusal = z.object({ ok: z.literal(false), reason: z.string().max(100), message: z.string().max(500) })
export type PluginRefusal = z.infer<typeof PluginRefusal>
export const pluginWriteResult = <T extends z.ZodRawShape>(shape: T) => z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), ...shape }), PluginRefusal])

const Ids = z.array(Id).max(20)
// What a start or an accept answers: the task's id and status, what the write itself tells, and
// the whole task only to a plugin that may read tasks (tasks:read).
const PluginTaskWritten = pluginWriteResult({ id: Id, status: PluginTaskStatus, task: PluginTask.optional() })
const Projects = z.array(Path).max(MAX_TASK_REPOS)
const Paging = { limit: z.number().int().min(1).max(PLUGIN_LIST_LIMIT).optional(), offset: z.number().int().min(0).max(1_000_000).optional() }
const WorkspaceTarget = z.union([z.object({ taskId: Id }), z.object({ conversationId: Id })])

// The data methods' params and results, spread into pluginHostMethods.
export const pluginDataMethods = {
  'tasks.list': { params: z.object({ status: z.array(PluginTaskStatus).max(5).optional(), ...Paging }), result: z.object({ tasks: z.array(PluginTask), total: z.number().int() }), scope: 'tasks:read' },
  'tasks.get': { params: z.object({ id: Id }), result: z.object({ task: PluginTask }), scope: 'tasks:read' },
  // projects: folders the user already works in (its recent projects), the first one primary.
  // Given to agent, or to the saved agent profileId, or to none for the user to pick.
  'tasks.create': {
    params: z.object({ title: z.string().trim().min(1).max(200), details: z.string().max(20_000).optional(), projects: Projects.optional(), agent: AgentKind.optional(), profileId: z.string().uuid().optional(), dependsOn: Ids.optional() }),
    result: pluginWriteResult({ task: PluginTask }), scope: 'tasks:write'
  },
  // As the user's start with nothing picked: in the mode the task or its saved agent holds.
  'tasks.start': { params: z.object({ id: Id }), result: PluginTaskWritten, scope: 'tasks:write' },
  // Accepts it as done, where the user could.
  'tasks.complete': { params: z.object({ id: Id }), result: PluginTaskWritten, scope: 'tasks:write' },
  // tasks: also those running a task. archived: only those put away, else none of them.
  'conversations.list': { params: z.object({ tasks: z.boolean().optional(), archived: z.boolean().optional(), ...Paging }), result: z.object({ conversations: z.array(PluginConversation), total: z.number().int() }), scope: 'conversations:read' },
  'conversations.get': { params: z.object({ id: Id }), result: z.object({ conversation: PluginConversation }), scope: 'conversations:read' },
  // Newest last; before: the cursor a previous page gave, for the items before it.
  'conversations.items': {
    params: z.object({ id: Id, before: z.string().min(1).max(1000).optional(), limit: z.number().int().min(1).max(PLUGIN_ITEMS_PAGE_LIMIT).optional() }),
    result: z.object({ items: z.array(PluginChatItem), before: z.string().max(1000).nullable() }), scope: 'conversations:content'
  },
  // With agent, or the saved agent profileId; in the mode the user starts new conversations in,
  // or holds that agent to. No mode, model or account can be given.
  'conversations.create': {
    params: z.object({ projects: Projects, agent: AgentKind.optional(), profileId: z.string().uuid().optional(), title: z.string().trim().min(1).max(100).optional() }),
    result: pluginWriteResult({ conversation: PluginConversation }), scope: 'conversations:send'
  },
  // Into the conversation's current mode, waiting behind a turn that runs. ref: the message's own,
  // which the turn it starts is known by.
  'conversations.send': {
    params: z.object({ id: Id, text: z.string().trim().min(1).max(PLUGIN_TEXT_LIMIT) }),
    result: pluginWriteResult({ ref: z.string().max(100) }), scope: 'conversations:send'
  },
  'workspace.changes': { params: WorkspaceTarget, result: z.object({ projects: z.array(PluginProjectChanges) }), scope: 'workspace:read' },
  'workspace.diff': {
    params: z.intersection(WorkspaceTarget, z.object({ project: Path, file: Path })),
    result: z.object({ diff: z.string(), truncated: z.boolean() }), scope: 'workspace:read'
  },
  'workspace.pullRequest': { params: z.object({ taskId: Id }), result: z.object({ pullRequests: z.array(PluginPullRequest) }), scope: 'workspace:read' },
  // What the user's sources last synced; nothing is fetched for the plugin.
  'sources.inbox': { params: z.object({ provider: Id.optional(), instance: Id.optional() }), result: z.object({ inboxes: z.array(PluginSourceInbox) }), scope: 'sources:read' },
  'sources.item': {
    params: z.object({ provider: Id, instance: Id, key: Id }),
    result: z.object({ item: PluginSourceItem.nullable(), detail: PluginSourceDetail.nullable() }), scope: 'sources:read'
  },
  'agents.list': { params: z.object({}), result: PluginAgents, scope: 'agents:read' },
  'usage.summary': { params: z.object({}), result: PluginUsage, scope: 'usage:read' },
  'routines.run': {
    params: z.object({ id: z.string().uuid() }),
    result: pluginWriteResult({ run: z.object({ id: Id, status: z.string().max(40), conversationId: Id.nullable() }) }), scope: 'routines:run'
  },
  // On the model the user picked for small jobs of agent (else of the agent last started).
  'model.ask': {
    params: z.object({ prompt: z.string().trim().min(1).max(PLUGIN_PROMPT_LIMIT), agent: AgentKind.optional() }),
    result: z.object({ text: z.string().max(PLUGIN_ANSWER_LIMIT), truncated: z.boolean(), model: z.string().max(200).nullable() }), scope: 'model:quick'
  },
  // A system notification on the computer; a click opens the task or conversation. shown: how many
  // windows were told.
  'notify': {
    params: z.object({ title: z.string().trim().min(1).max(80), body: z.string().max(300), open: z.object({ kind: z.enum(['task', 'conversation']), id: Id }).optional() }),
    result: z.object({ shown: z.number().int().nonnegative() }), scope: 'notify'
  }
} as const

// What notify asks a client to show (notification plugins.notification). Sent only to a client
// that declared it reads it (system.hello `reads`), and never to a phone.
export const PLUGIN_NOTIFICATIONS_READ = 'plugin-notifications'
// The same for views (plugin-views.ts), each sent only to a client declaring it and never to a
// phone: plugins.viewChanged; plugins.badgesChanged; chat cards as they are, which any other
// client gets as an info notice saying their fallback.
export const PLUGIN_VIEWS_READ = 'plugin-views'
export const PLUGIN_BADGES_READ = 'plugin-badges'
export const PLUGIN_CHAT_CARDS_READ = 'plugin-chat-cards'
// plugins.pageEvents, to the connection that subscribed with plugins.subscribe and to no other.
export const PLUGIN_PAGE_EVENTS_READ = 'plugin-page-events'
export const PluginNotification = z.object({
  id: z.string().uuid(),
  plugin: z.string().max(120),
  title: z.string().max(80),
  body: z.string().max(300),
  open: z.object({ kind: z.enum(['task', 'conversation']), id: Id }).nullable(),
  at: z.number()
})
export type PluginNotification = z.infer<typeof PluginNotification>
