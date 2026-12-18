import { z } from 'zod'
import { AgentKind } from './agent'
import { SkillRef } from './skills'
import { ModelProviderId } from './model-provider'
import { MAX_TASK_REPOS } from './task'
import { UsageWindow } from './usage'
import { CallerQuestion, MAX_CALLER_QUESTIONS } from './caller-question'
import { ChatServiceTierId } from './chat'

// The modes a developing profile may be set to work in when delegated to, least to most left to it.
export const DELEGATION_MODES = ['ask', 'acceptEdits', 'auto', 'bypass'] as const
export const DelegationMode = z.enum(DELEGATION_MODES)
export type DelegationMode = z.infer<typeof DelegationMode>

// What the user lets an agent do, wherever it runs (feature agent-permissions; the rules read them
// through agent-permissions.ts). Each one left out, the agent goes as it did before there were any.
// Only the user sets them: Antumi's MCP tools don't.
export const AgentPermissions = z.object({
  // The mode it works in whoever calls it, and whether or not anyone watches. With nobody
  // watching, one other than bypass waits for the user instead of being answered for them.
  mode: DelegationMode.optional(),
  // What it was before each connection had its own (ChannelFields.open): read once to upgrade its
  // connections, and kept as it was for clients from before. Core no longer writes or reads it.
  channels: z.enum(['locked', 'open']).optional(),
  // A run of it nobody watches may delegate and call teams.
  unattendedDelegation: z.boolean().optional(),
  // direct: what it saves to its memory takes effect at once, even where it would wait for the user.
  memory: z.enum(['confirm', 'direct']).optional()
})
export type AgentPermissions = z.infer<typeof AgentPermissions>

// Ids stored as they are, so a client that does not know one draws the face it would have anyway.
export const AgentProfileAvatar = z.object({ mascot: z.string().min(1).max(40), color: z.string().min(1).max(40) })
export type AgentProfileAvatar = z.infer<typeof AgentProfileAvatar>

export const AgentProfileFields = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(2000).default(''),
  instructions: z.string().trim().max(20000).default(''),
  agent: AgentKind,
  model: z.string().trim().min(1).max(200).nullable().default(null),
  effort: z.string().trim().min(1).max(200).nullable().default(null),
  modelProvider: ModelProviderId.nullable().default(null),
  capability: z.enum(['readOnly', 'develop']).default('readOnly'),
  // What a developing profile works in when delegated to, whatever the caller's mode; null, the
  // caller's (feature agent-profile-delegation-mode). Only the user sets it: Antumi's MCP tools don't.
  delegationMode: DelegationMode.nullable().default(null),
  skills: z.array(SkillRef).max(100).nullable().default(null),
  mcpServers: z.array(z.string().min(1).max(200)).max(100).nullable().default(null),
  callableProfiles: z.array(z.string().uuid()).max(100).default([]),
  callableSquads: z.array(z.string().uuid()).max(100).default([]),
  // Entry points share a role; channel runs always have their own restricted capabilities.
  audience: z.enum(['user', 'channels', 'both']).default('user'),
  // Left out by a writer that does not know them (a client from before, an import), which keeps
  // what the agent has; null takes them all away. Core keeps mode and delegationMode the same
  // (savedPermissions). Older cores leave it out.
  permissions: AgentPermissions.nullable().optional(),
  // The projects its home conversation works in (feature agent-home); left out or empty, a folder
  // of its own. A writer that does not know the field keeps what the agent has.
  projectPaths: z.array(z.string().trim().min(1)).max(MAX_TASK_REPOS).optional(),
  // A developing agent that only coordinates (feature agent-coordinator): its conversations read
  // the projects and hand code work out as tasks (agent-coordinator.ts). Only the user sets it; a
  // writer that does not know the field keeps what the agent has.
  coordinator: z.boolean().optional(),
  // The face the user rerolled for it (feature agent-avatar), by mascot and colour id; left out,
  // its face comes from its id. Only the desktop sets it, Antumi's MCP tools don't; a writer that
  // does not know the field keeps what the agent has.
  avatar: AgentProfileAvatar.optional(),
  // Whether conversations running as this saved agent inherit platform coding rules when enabled
  // globally (feature coding-rules); left out means true. A writer that does not know the field
  // keeps what the agent has.
  inheritCodingRules: z.boolean().optional(),
  // Where refused work goes (feature agent-refusal-fallback, agent-refusal-fallback.ts): the agent
  // to hand the same instruction to when this one's result is refused on content-policy grounds.
  // Left out, a writer that does not know the field keeps what the agent has; null clears it. Only
  // the user sets it; a writer that does not know the field keeps what the agent has.
  fallbackProfileId: z.string().uuid().nullable().optional()
})
export type AgentProfileFields = z.input<typeof AgentProfileFields>

// What a new agent is drafted from (agentProfiles.draft, feature agent-profile-draft): what the user
// wants in their words, and the agents to ask in order, each with the model the user picked for its
// small jobs and the provider it runs on; the first that takes quick requests answers.
export const AgentProfileDraftAsk = z.object({
  description: z.string().trim().min(1).max(2000),
  agents: z.array(z.object({ agent: AgentKind, model: z.string().trim().min(1).max(200).optional(), modelProvider: ModelProviderId.nullable().optional() })).min(1).max(40)
})
export type AgentProfileDraftAsk = z.input<typeof AgentProfileDraftAsk>
// A draft fills the form and nothing more: the user reviews it before anything is saved.
export const AgentProfileDraft = AgentProfileFields.pick({ name: true, description: true, instructions: true, capability: true }).extend({
  // The agent that answered and the model it answered on.
  agent: AgentKind,
  model: z.string().nullable()
})
export type AgentProfileDraft = z.infer<typeof AgentProfileDraft>

// A Markdown file fetched from a link (agentProfiles.fetchMarkdown, feature agent-profile-markdown-url):
// its text, the file name from the path and the https URL actually read once a page link is made raw.
export const AgentProfileMarkdownFetch = z.object({ url: z.string().trim().min(1).max(2000) })
export const AgentProfileMarkdownFetched = z.object({ text: z.string(), name: z.string().nullable(), url: z.string() })

// The Markdown files under a GitHub folder or repository link (agentProfiles.listMarkdown, feature
// agent-profile-markdown-folder), each with the raw link agentProfiles.fetchMarkdown reads. At most
// MAX_LISTED_AGENT_MARKDOWN; truncated says there were more.
export const MAX_LISTED_AGENT_MARKDOWN = 200
export const AgentProfileMarkdownListing = z.object({
  files: z.array(z.object({ path: z.string(), name: z.string(), url: z.string() })).max(MAX_LISTED_AGENT_MARKDOWN),
  truncated: z.boolean()
})
export type AgentProfileMarkdownListing = z.infer<typeof AgentProfileMarkdownListing>

// Whether an agent is set to answer from chat platforms alone.
export function forChannels(profile: { audience?: 'user' | 'channels' | 'both' }): boolean {
  return profile.audience === 'channels'
}
export function allowsChannels(profile: { audience?: 'user' | 'channels' | 'both' }): boolean {
  return profile.audience === 'channels' || profile.audience === 'both'
}
// homeConversationId: its home conversation, the one that stays (feature agent-home): where the
// user finds it, and where a routine may send its runs. Core opens and names it; no client or tool
// sets it. Null or left out, it has none yet.
export const AgentProfile = AgentProfileFields.extend({
  id: z.string().uuid(), archivedAt: z.number().nullable(), createdAt: z.number(), updatedAt: z.number(),
  homeConversationId: z.string().uuid().nullable().optional(),
  // The group it is filed under (feature agent-groups); null or left out, none. Not a field the
  // editor saves: only agentProfiles.setGroup, and agentProfiles.save on creating, set it.
  groupId: z.string().uuid().nullable().optional()
})
export type AgentProfile = z.infer<typeof AgentProfile>

// How much an agent has left as a delegation to it would find it: its account's tightest window as
// quotaVerdict reads it, or `provider` where it runs on a model provider, which has no such quota.
export const DelegationQuota = z.object({
  state: z.enum(['ok', 'tight', 'exhausted', 'unknown', 'provider']), window: UsageWindow.nullable(), stale: z.boolean()
})
export type DelegationQuota = z.infer<typeof DelegationQuota>
// Whom a conversation can delegate to: a saved profile, or (profileId null) an agent ready on this
// machine called as it is. capability: the profile's, null where the caller picks it. readOnly:
// whether it can work with its folders read-only.
export const DelegationTarget = z.object({
  profileId: z.string().uuid().nullable(), name: z.string(), description: z.string(), agent: AgentKind,
  capability: z.enum(['readOnly', 'develop']).nullable(), readOnly: z.boolean(), quota: DelegationQuota,
  // The provider an agent called as it is would run on, whose models a caller picks from; null
  // on its own account. Older cores leave it out.
  modelProvider: ModelProviderId.nullable().optional(),
  model: z.string().nullable().optional()
})
export type DelegationTarget = z.infer<typeof DelegationTarget>
export const AgentProfileDeletionBlocker = z.object({
  kind: z.enum(['conversation', 'delegation', 'task', 'team', 'routine', 'source', 'discussionPreset', 'channel']),
  name: z.string()
})
export type AgentProfileDeletionBlocker = z.infer<typeof AgentProfileDeletionBlocker>

export const DirectAgentCall = z.object({
  agent: AgentKind,
  modelProvider: ModelProviderId.nullable().optional(),
  model: z.string().trim().min(1).max(200).optional(),
  effort: z.string().trim().min(1).max(200).optional(),
  capability: z.enum(['readOnly', 'develop']).optional()
})
export type DirectAgentCall = z.infer<typeof DirectAgentCall>

// Where a developing member works: in the caller's own directories (shared), one such member at a
// time unless their scopes keep them apart; or in a worktree of its own on a branch from the caller's commit (worktree), beside the
// caller and others like it, for the caller to merge (feature delegation-worktree).
export const AgentCallWorkspace = z.enum(['shared', 'worktree'])
export type AgentCallWorkspace = z.infer<typeof AgentCallWorkspace>
export const MAX_AGENT_CALL_SCOPE = 20
export const AgentCallScope = z.array(z.string().trim().min(1).max(4000)).min(1).max(MAX_AGENT_CALL_SCOPE)
// What git read in the member's worktree when the call ended; null fields it could not read.
export const AgentCallWorktreeOutcome = z.object({
  // The branch checked out, which should be the call's own; the member may have switched.
  branch: z.string().nullable(), head: z.string().nullable(),
  // Commits since the base, and uncommitted files, untracked ones included.
  commits: z.number().int().nullable(), changes: z.number().int().nullable(),
  error: z.string().nullable()
})
export type AgentCallWorktreeOutcome = z.infer<typeof AgentCallWorktreeOutcome>
export const AgentCallWorktree = z.object({
  // The caller's checkout the worktree came from: a task's worktree where the caller is a task.
  source: z.string(),
  dir: z.string(), branch: z.string(),
  // The commit the branch starts from, read before setup ran.
  base: z.string(),
  // Laying out: the worktree is made, then the project's setup runs, then the member starts.
  stage: z.enum(['setup', 'ready']).default('ready'),
  setupFailures: z.array(z.string()).default([]),
  outcome: AgentCallWorktreeOutcome.nullable().default(null),
  // The user cleaned the worktree away; its branch and commits remain.
  removed: z.boolean().default(false)
})
export type AgentCallWorktree = z.infer<typeof AgentCallWorktree>

export const AgentCallModeSource = z.enum(['agent', 'picked', 'caller', 'fenced'])
export type AgentCallModeSource = z.infer<typeof AgentCallModeSource>
export const AgentCall = z.object({
  id: z.string().uuid(), parentId: z.string().uuid(), conversationId: z.string().uuid(),
  profile: AgentProfile, instruction: z.string().trim().min(1).max(20000),
  ref: z.string().nullable().default(null),
  permissionMode: z.string(), readOnly: z.boolean(),
  serviceTier: ChatServiceTierId.optional(),
  // A read-only call held to reading by its instructions, in the caller's mode (see
  // Conversation.readOnlyByInstruction). Left out, its agent's read-only mode fences it.
  readOnlyByInstruction: z.boolean().optional(),
  // Where permissionMode came from: the user's setting on its agent (agent), the mode the caller's
  // agent named (picked), the caller's own (caller), which it follows as the user switches the
  // caller's, or its agent's read-only mode under a caller fenced in one (fenced). Older cores leave
  // it out; agentCallModeSource reads such a call.
  modeSource: AgentCallModeSource.optional(),
  // Older cores leave both out: shared, with no worktree.
  workspace: AgentCallWorkspace.default('shared'),
  worktree: AgentCallWorktree.nullable().default(null),
  // The directories a shared developing member may edit, absolute; null edits all the caller's.
  // Members whose scopes do not overlap work at once (feature delegation-scope).
  scope: AgentCallScope.nullable().default(null),
  state: z.enum(['queued', 'starting', 'running', 'awaiting', 'completed', 'failed', 'cancelled']),
  result: z.string().nullable(), error: z.string().nullable(), delivered: z.boolean(),
  // What a queued call waits for: the caller's turn to end, another edit in the same directories to
  // finish, or a free slot under the concurrency limits.
  waiting: z.enum(['parent', 'writer', 'capacity']).nullable().optional(),
  // How many times it was taken up again after it stopped short (feature agent-call-resume), when it
  // last ended, and what the latest go on from: how it had ended, how many turns the caller took
  // since, and what the user added. Older cores leave them out.
  attempt: z.number().int().nonnegative().default(0),
  endedAt: z.number().nullable().default(null),
  resumedFrom: z.object({
    state: z.enum(['failed', 'cancelled']), error: z.string().nullable(), endedAt: z.number().nullable(),
    turnsSince: z.number().int().nonnegative(), note: z.string().nullable(),
    // The user interrupted it at work to add the note (feature agent-call-redirect); it never ended.
    // Recorded as cancelled, which is how a core without the feature reads it.
    redirected: z.boolean().optional()
  }).nullable().default(null),
  // How many of its attempts were the user redirecting it, which do not count against
  // MAX_AGENT_CALL_RESUMES. Older cores leave it out, and count them.
  redirects: z.number().int().nonnegative().optional(),
  // What the member asked its caller, and the answers (feature agent-call-questions): the call is
  // awaiting while one is open. Older cores leave it out.
  questions: z.array(CallerQuestion).max(MAX_CALLER_QUESTIONS).optional(),
  createdAt: z.number(), updatedAt: z.number()
})
export type AgentCall = z.infer<typeof AgentCall>
export function agentCallOpen(call: Pick<AgentCall, 'state'>): boolean {
  return ['queued', 'starting', 'running', 'awaiting'].includes(call.state)
}

// A call is taken up again at most this many times, so a caller cannot retry it without end.
export const MAX_AGENT_CALL_RESUMES = 3
// The reason a call never got its own conversation, which leaves nothing to go on from.
export const AGENT_CALL_NOT_STARTED = '成员启动中断，请重新委派'

export type AgentCallResumeBlocker = 'open' | 'completed' | 'not-started' | 'limit' | 'read-only' | 'parent-gone'

// Whether a call that stopped short can go on in its own conversation, where it left off. One still
// at work, or done, has nothing to go on with; one whose conversation never started has nowhere to.
// A call that edits goes on only while the caller may still edit: going on never widens what the
// user allowed. `caller`: null when the conversation that sent it is gone or archived.
export function checkResumeAgentCall(call: Pick<AgentCall, 'state' | 'error' | 'attempt' | 'readOnly' | 'redirects'>, caller: { readOnly: boolean } | null): AgentCallResumeBlocker | null {
  if (agentCallOpen(call)) return 'open'
  if (call.state === 'completed') return 'completed'
  if (call.error === AGENT_CALL_NOT_STARTED) return 'not-started'
  if (call.attempt - (call.redirects ?? 0) >= MAX_AGENT_CALL_RESUMES) return 'limit'
  if (!caller) return 'parent-gone'
  return !call.readOnly && caller.readOnly ? 'read-only' : null
}

export type AgentCallRedirectBlocker = 'not-running' | 'read-only' | 'parent-gone'

// Whether the user may interrupt a member at work and have it go on, in its own conversation, with
// what they add: only one whose agent is up (a queued one has nothing to interrupt, an ended one
// goes on through checkResumeAgentCall), and, as with going on, one that edits only while the
// caller may still edit.
export function checkRedirectAgentCall(call: Pick<AgentCall, 'state' | 'readOnly'>, caller: { readOnly: boolean } | null): AgentCallRedirectBlocker | null {
  if (call.state !== 'running' && call.state !== 'awaiting') return 'not-running'
  if (!caller) return 'parent-gone'
  return !call.readOnly && caller.readOnly ? 'read-only' : null
}

// What going on means now, for the user to weigh it: how many turns the caller took since the call
// stopped, and a later call that did the same work, if one finished.
export const AgentCallResumeCheck = z.object({
  blocker: z.enum(['open', 'completed', 'not-started', 'limit', 'read-only', 'parent-gone', 'quota', 'gone']).nullable(),
  turnsSince: z.number().int().nonnegative(),
  redoneBy: z.string().uuid().nullable()
})
export type AgentCallResumeCheck = z.infer<typeof AgentCallResumeCheck>

export const AGENT_CALL_TOOLS = {
  list: 'antumi_agent_list', dispatch: 'antumi_agent_dispatch', status: 'antumi_agent_status', cancel: 'antumi_agent_cancel', resume: 'antumi_agent_resume',
  steer: 'antumi_agent_steer',
  // agent-call-questions: the caller answers a member's question; the member asks with askCaller.
  reply: 'antumi_agent_reply', askCaller: 'antumi_ask_caller'
} as const
