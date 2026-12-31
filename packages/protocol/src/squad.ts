import { z } from 'zod'
import { ModelProviderId } from './model-provider-id'
import { AgentProfile, DelegationMode } from './agent-profile'
import { AgentKind } from './agent'
import { agentMode, heldMode } from './agent-permissions'
import { agentDescriptor } from './agents'
import { ChatPermissionMode, COMMON_PERMISSION_MODES } from './chat'
import { handedOutMode } from './delegation-policy'
import { agentBypassMode, defaultStartMode, restorePermissionMode, leastAskingMode } from './unattended-permission'

export const SQUAD_TOOL_NAMES = { roster: 'antumi_squad_roster', dispatch: 'antumi_squad_dispatch', takeOver: 'antumi_squad_takeOver', finish: 'antumi_squad_finish' } as const

export const SquadMember = z.object({
  profileId: z.string().uuid().nullable().optional(),
  profile: AgentProfile.optional(),
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(60),
  agent: AgentKind,
  modelProvider: ModelProviderId.nullable().optional(),
  model: z.string().trim().min(1).max(200).nullable().default(null),
  effort: z.string().trim().min(1).max(200).nullable().default(null),
  role: z.string().trim().max(2000).default(''),
  // Not read for the leader, who works in the team's mode.
  capability: z.enum(['readOnly', 'develop']).default('readOnly'),
  // What a develop member works in, of the modes its agent offers before a start (feature
  // squad-member-modes); none lets core pick (squadMemberMode). The leader and read-only members
  // go by their instructions and the team's mode.
  permissionMode: ChatPermissionMode.nullable().catch(null).optional()
})
export type SquadMember = z.infer<typeof SquadMember>

// A team is its lead and at least one other; the most it holds, the lead included (#278 raised it
// from 5). A client older than the core it reads squads from refuses a team above its own limit.
export const MIN_SQUAD_MEMBERS = 2
export const MAX_SQUAD_MEMBERS = 8

export const SquadFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
  instructions: z.string().trim().max(10000).default(''),
  members: z.array(SquadMember).min(MIN_SQUAD_MEMBERS).max(MAX_SQUAD_MEMBERS),
  leaderId: z.string().uuid()
}).superRefine((squad, ctx) => {
  // The leader may edit and a team need not have a developer: the user holds each to its part
  // through the team's and members' instructions.
  if (!squad.members.some((member) => member.id === squad.leaderId)) ctx.addIssue({ code: 'custom', message: '队长必须是团队成员', params: { reason: 'squad-leader-missing' }, path: ['leaderId'] })
  if (new Set(squad.members.map((member) => member.id)).size !== squad.members.length || new Set(squad.members.map((member) => member.name.toLowerCase())).size !== squad.members.length) ctx.addIssue({ code: 'custom', message: '成员标识和名称不能重复', params: { reason: 'squad-member-duplicate' }, path: ['members'] })
})
export type SquadFields = z.input<typeof SquadFields>

export const Squad = SquadFields.safeExtend({
  id: z.string().uuid(),
  archivedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Squad = z.infer<typeof Squad>

export function agentSupportsReadOnly(agent: AgentKind): boolean {
  return agentDescriptor(agent).capabilities.readOnly !== false
}

export function agentSupportsSquadPlanning(agent: AgentKind, backend?: string | null): boolean {
  const descriptor = agentDescriptor(agent)
  if (descriptor.capabilities.squadPlanning === false) return false
  const modes = backend && descriptor.backendModes?.[backend] ? descriptor.backendModes[backend] : Object.keys(descriptor.modes)
  return modes.includes('plan')
}

export type SquadReadOnlyIssue = { memberId: string; memberName: string; agent: AgentKind }

// Read-only members on an agent kind without a read-only mode. The leader is not one of them.
export function squadReadOnlyIssues(squad: Pick<Squad, 'members' | 'leaderId'>): SquadReadOnlyIssue[] {
  return squad.members.filter((member) => member.id !== squad.leaderId && member.capability === 'readOnly' && !agentSupportsReadOnly(member.agent))
    .map((member) => ({ memberId: member.id, memberName: member.name, agent: member.agent }))
}

export const SquadWork = z.object({
  id: z.string().uuid(),
  memberId: z.string().uuid(),
  conversationId: z.string().uuid().nullable(),
  instruction: z.string().trim().min(1).max(20000),
  capability: z.enum(['readOnly', 'develop']),
  state: z.enum(['queued', 'starting', 'running', 'awaiting', 'completed', 'failed', 'cancelled']),
  result: z.string().nullable(),
  error: z.string().nullable(),
  delivered: z.boolean(),
  retryOf: z.string().uuid().nullable().optional(),
  // A refused task is retried by asking the leader to split it into smaller tasks. Each
  // split adds one to refusalRound; after three, the original instruction goes to the
  // refused member's fallback once. Zero is the original work before its first split.
  splitOf: z.string().uuid().nullable().optional(),
  refusalRound: z.number().int().min(0).max(3).nullable().optional(),
  refusalRootId: z.string().uuid().nullable().optional(),
  // Writable paths claimed by a develop work, in task-worktree coordinates. Absent keeps the old
  // shared-workspace path. Present gives the work its own branch/worktree and lets non-overlapping
  // claims run at the same time.
  scope: z.array(z.string()).max(64).optional(),
  // A scoped developer's private worktrees. In an umbrella workspace (a plain directory that holds
  // several Git repositories) each entry is one discovered Git child root: its `path` and `source`
  // are that child's original path, not the umbrella root.
  worktree: z.object({
    branch: z.string(),
    repos: z.array(z.object({ path: z.string(), source: z.string(), dir: z.string(), base: z.string() })).min(1),
    setupFailures: z.array(z.string()).optional()
  }).optional(),
  // Filled by the serial integration queue after the member's turn ends.
  merge: z.object({
    state: z.enum(['pending', 'merged', 'rejected']), detail: z.string().optional(),
    // The task's branch heads before this work was integrated, kept so a restart or a failed check
    // can roll back to the exact commits rather than to a partially merged tree.
    before: z.record(z.string(), z.string()).optional()
  }).optional(),
  // The leader judged a content-policy refusal correct and took the piece itself: its member did not
  // do it, the leader will once the rest has been delivered, and it is closed so the run can finish
  // without waiting on that member. Absent from runs before, whose refusals always went on to a split.
  takenOver: z.boolean().optional(),
  // A failed piece the leader waived with the run's finish (acknowledgeFailures): it did not and will
  // not run, the reason goes into the final summary, and it no longer holds the run back. Recorded,
  // never dropped, so the delivery states what was left out.
  dismissed: z.boolean().optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type SquadWork = z.infer<typeof SquadWork>

export const SquadRun = z.object({
  id: z.string().uuid(),
  taskId: z.string(),
  squad: Squad,
  leaderConversationId: z.string().uuid().nullable(),
  state: z.enum(['running', 'paused', 'review', 'cancelled']),
  // The team's mode: the one it was started or switched to, else its widest developer's. Its leader
  // and read-only members work no wider (squadReaderMode), and develop members without a mode of their
  // own in it.
  permissionMode: ChatPermissionMode,
  // What each develop member works in, by member id, settled when the run starts (feature
  // squad-member-modes), and any member's the user switched in its conversation since (feature
  // squad-member-mode-switch); absent from runs before, whose developers all work in permissionMode.
  memberModes: z.record(z.string(), ChatPermissionMode.catch('ask')).optional(),
  // Explicit choices in this run survive a later grant. Older runs did not track them.
  manualMemberIds: z.array(z.string()).optional(),
  // Only advertised for an independent run the desktop user may grant in place.
  canGrantBypass: z.boolean().optional(),
  allowBypass: z.boolean(),
  summary: z.string().nullable(),
  openingPending: z.object({
    setup: z.boolean(), worktrees: z.array(z.string()).optional(), handoffPath: z.string().nullable().optional(),
    automaticSource: z.boolean().optional()
  }).nullable().optional(),
  delivery: z.object({
    id: z.string(), workIds: z.array(z.string().uuid()), text: z.string(),
    wakeRetry: z.object({ failures: z.number().int().positive(), retryAt: z.number().nullable() }).optional()
  }).nullable().default(null),
  // How many times the run woke an idle leader to settle undischarged failed work after every member
  // piece had been delivered. Two wakes and the run pauses for the user instead of spinning.
  finishingNudge: z.number().int().nonnegative().optional(),
  works: z.array(SquadWork),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type SquadRun = z.infer<typeof SquadRun>

export const SquadPlanRef = z.object({ stageId: z.string().uuid(), requestId: z.string().min(1).max(200) })
export type SquadPlanRef = z.infer<typeof SquadPlanRef>

// The modes all of a team's developers share: what a core from before squad-member-modes starts
// and switches a team in.
export function squadModes(squad: Pick<Squad, 'members'>, allowBypass = false): ChatPermissionMode[] {
  return COMMON_PERMISSION_MODES.filter((mode) => mode !== 'plan' && mode !== 'readOnly' && (mode !== 'bypass' || allowBypass)
    && squad.members.filter((member) => member.capability === 'develop').every((member) => agentDescriptor(member.agent).startModes.includes(mode) || (mode === 'bypass' && agentDescriptor(member.agent).capabilities.bypass)))
}

// What a squad's leader or its read-only work runs in: the run's mode, so neither asks more than a
// developing member would, or the next one down its agent has. Read-only work is held to reading by
// its instructions; the leader by whatever the user wrote for it.
export function squadReaderMode(agent: AgentKind, mode: string, allowBypass: boolean): ChatPermissionMode {
  const { startModes, capabilities } = agentDescriptor(agent)
  return ChatPermissionMode.parse(handedOutMode({ caller: mode, allowsBypass: allowBypass, offered: [...startModes, ...(capabilities.bypass ? [agentBypassMode(agent)] : [])] }))
}

// What a team can be started or switched to as a whole: each developer without a mode of its own
// takes it as far as its agent goes (squadMemberMode), so its developers need not share one.
export function squadTeamModes(allowBypass = false): ChatPermissionMode[] {
  return COMMON_PERMISSION_MODES.filter((mode) => mode !== 'plan' && mode !== 'readOnly' && (mode !== 'bypass' || allowBypass))
}

// The team's mode where none was named: its widest developer's.
export function squadTeamMode(memberModes: readonly ChatPermissionMode[]): ChatPermissionMode {
  return (['bypass', 'auto', 'acceptEdits', 'ask'] as const).find((mode) => memberModes.includes(mode)) ?? 'ask'
}

// A develop member's own mode: the one the user set on the saved agent it is, else the one picked
// for it in the team; null for none (a team saved before members had modes).
export function squadMemberOwnMode(member: Pick<SquadMember, 'permissionMode' | 'profile'>): ChatPermissionMode | null {
  return (member.profile ? agentMode(member.profile) : null) ?? member.permissionMode ?? null
}

// What a develop member works in, the first of: its own mode; the team's (named by a client from
// before members had modes, or by the conversation that handed the team out); either one as far as
// its agent goes, never wider. Else the one its agent asks least in, else asking.
// offered: the modes its agent starts in where it runs, bypass only with leave.
export function squadMemberMode(member: Pick<SquadMember, 'agent' | 'permissionMode' | 'profile'>, offered: readonly ChatPermissionMode[], team?: ChatPermissionMode | null): ChatPermissionMode {
  for (const mode of [squadMemberOwnMode(member), team]) {
    const named = DelegationMode.safeParse(mode)
    if (named.success) {
      const native = restorePermissionMode(member.agent, named.data)
      if (offered.includes(native)) return native
      const held = heldMode({ delegationMode: named.data }, offered)
      if (held) return held
    }
  }
  return leastAskingMode(member.agent, offered) ?? (offered.includes('ask') ? 'ask' : defaultStartMode(member.agent, offered))
}

export function checkSquadStart(task: { status: string; repos: readonly unknown[]; sourceInvestigationOnly?: boolean }, dependencies: readonly { status: string }[], plan = false): string | null {
  if (task.status !== 'pending' && !(plan && task.status === 'running')) return 'not-pending'
  if (task.sourceInvestigationOnly || !task.repos.length) return 'missing-repo'
  return dependencies.some((dependency) => dependency.status !== 'done') ? 'dependencies-unfinished' : null
}

export function squadWorkOpen(work: Pick<SquadWork, 'state'>): boolean {
  return work.state === 'queued' || squadWorkActive(work)
}

// A piece that keeps the run from finishing: one still under way, or a failure the leader has neither
// taken over nor waived. Finish and the idle-leader wake read this, so neither one drifts.
export function squadWorkBlocking(work: Pick<SquadWork, 'state' | 'takenOver' | 'dismissed'>): boolean {
  return squadWorkOpen(work) || (work.state === 'failed' && !work.takenOver && !work.dismissed)
}

export function squadWorkActive(work: Pick<SquadWork, 'state'>): boolean {
  return work.state === 'starting' || work.state === 'running' || work.state === 'awaiting'
}
