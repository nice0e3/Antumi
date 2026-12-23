import { z } from 'zod'
import { AgentKind } from './agent'
import { TaskImage } from './attachments'
import { TaskLaunchOptions, type ChatTurnActivity } from './chat'
import { SourceSnapshot, TaskSource } from './source'
import { TaskChannelSource } from './channel'
import type { AgentProfile } from './agent-profile'
import { checkTaskProfile, type TaskProfileBlocker, type TaskTaker } from './task-profile'

// A live delivery event, with a new identity each time the task is handed in.
export const TaskReviewNotice = z.object({ id: z.string().uuid(), taskId: z.string().uuid() })
export type TaskReviewNotice = z.infer<typeof TaskReviewNotice>

// pending: not handed to an agent yet · running: an agent works on it in the task's chat
// review: handed in, and the user has not judged the result · done: the user accepted it,
// or closed the task themselves · abandoned: cancelled, the user decided not to do it (before
// redoing kept the task, a task redone was abandoned for a new one: see derivedFrom)
export const TASK_STATUSES = ['pending', 'running', 'review', 'done', 'abandoned'] as const
export const TaskStatus = z.enum(TASK_STATUSES)
export type TaskStatus = z.infer<typeof TaskStatus>

export { AGENT_KINDS, AgentKind, isAgentKind } from './agent'

export { MAX_TASK_REPOS } from './task-limits'
export const MAX_DETAILS_LENGTH = 100_000

// A plan the agent proposed in the task's chat and the user kept: approved to carry out, or saved
// while the tasks it builds on were unfinished. Kept apart from the details, which stay the user's.
export const TaskPlan = z.object({
  markdown: z.string(),
  agent: AgentKind,
  approved: z.boolean(),
  // The chat item it came from, which the chat marks as kept; null when it has none.
  stageId: z.string().nullable(),
  requestId: z.string().nullable(),
  createdAt: z.number()
})
export type TaskPlan = z.infer<typeof TaskPlan>

// A compact, durable progress note for a task. It is intentionally task-scoped rather than a
// general agent memory: a new chat or provider session can continue from it after an overflow,
// a restart, or a manual stop. Older cores omit it.
export const TaskCheckpoint = z.object({
  summary: z.string().trim().min(1).max(12000),
  nextSteps: z.array(z.string().trim().min(1).max(1000)).max(12).default([]),
  updatedAt: z.number()
})
export type TaskCheckpoint = z.infer<typeof TaskCheckpoint>

// What a task's branch may be picked to start from: a local or remote-tracking branch by its full
// name, or HEAD for whatever the project has checked out.
export const START_HEAD = 'HEAD'

export function isStartRef(ref: string): boolean {
  return ref === START_HEAD || /^refs\/(heads|remotes)\/[^\s]+$/.test(ref)
}

// Why a branch did not start from the latest of what it was meant to: fetching failed, so the local
// copy was used, or the repo has no origin default branch, so it started from HEAD.
export const StartNote = z.enum(['fetch-failed', 'no-remote-default'])
export type StartNote = z.infer<typeof StartNote>

// Where a task's branch started in one repo, recorded when Antumi made the branch.
export const TaskStart = z.object({
  // As a person names it: origin/main, release/2.4, or the branch the project was on.
  ref: z.string(),
  commit: z.string(),
  note: StartNote.nullable().catch(null),
  at: z.number()
})
export type TaskStart = z.infer<typeof TaskStart>

// A go at a task the user had redone from scratch: why, and the branches its work was kept on, one
// per repo where it left any.
export const TaskAttempt = z.object({
  reason: z.string().nullable(),
  branches: z.array(z.object({ path: z.string(), branch: z.string() })),
  at: z.number()
})
export type TaskAttempt = z.infer<typeof TaskAttempt>

export const TaskRepo = z.object({
  // Absolute path of the repo (or plain folder) the user picked.
  path: z.string(),
  // Filled in by the first run and reused by later ones.
  worktreePath: z.string().nullable(),
  branch: z.string().nullable(),
  // What the user picked for this task's branch to start from. Null is the branch a dependency
  // left in the repo, when exactly one did, and otherwise origin's default branch.
  startRef: z.string().nullable().default(null),
  start: TaskStart.nullable().default(null),
  // An additional project the agent only reads, for reference: read where it is, with no worktree
  // or branch, and never edited. It need not be a git repo. The primary never is one. Older cores
  // leave it out.
  reference: z.boolean().optional()
})
export type TaskRepo = z.infer<typeof TaskRepo>

// What one of a task's repos could start from, for picking.
export const RepoStartOptions = z.object({
  path: z.string(),
  git: z.boolean(),
  // The branch the project has checked out, or its short commit when detached.
  current: z.string().nullable(),
  // What starts the branch when nothing is picked, by full name; null falls back to HEAD.
  fallback: z.string().nullable(),
  // Whether that is a dependency's branch rather than origin's default.
  stacked: z.boolean(),
  // Local branches, then remote-tracking ones, by full name.
  refs: z.array(z.string())
})
export type RepoStartOptions = z.infer<typeof RepoStartOptions>

export const Task = z.object({
  id: z.string(),
  title: z.string(),
  // English words for a branch name, for a title git cannot name one after; null until the agent's
  // small model gives them, or when the title serves. Older cores leave it out.
  slug: z.string().nullable().default(null),
  details: z.string(),
  status: TaskStatus,
  // Ordered: the first repo is primary; its working directory is the agent's cwd.
  repos: z.array(TaskRepo),
  // Ids of tasks that must be done before this one can run.
  dependsOn: z.array(z.string()),
  // One automatic start after all dependencies are accepted; absent on older cores.
  autoRun: z.boolean().optional(),
  agent: AgentKind.nullable(),
  squadId: z.string().uuid().nullable().optional(),
  // The saved agent it is given to (feature task-profiles), never with a squad: its chat runs as
  // that agent, with its instructions, memory and the mode the user holds it to. Core keeps `agent`
  // the one the saved agent runs on, so a client that does not know the field starts it all the
  // same. Older cores leave it out.
  profileId: z.string().uuid().nullable().optional(),
  // The abandoned task this one redoes, from before redoing kept the task.
  derivedFrom: z.string().nullable().default(null),
  // Why the task was cancelled (or, from before, given up for a redo).
  abandonReason: z.string().nullable().default(null),
  // The goes before this one, oldest first, each redone from scratch. Older cores leave it out.
  attempts: z.array(TaskAttempt).default([]),
  // The issue a task was imported from, and that issue's text as fetched.
  source: TaskSource.nullable().default(null),
  sourceSnapshot: SourceSnapshot.nullable().default(null),
  channelSource: TaskChannelSource.nullable().optional(),
  // Images the user attached, in order; kept out of the details so those stay plain text.
  images: z.array(TaskImage).default([]),
  // The agent has finished its turn and waits for the user.
  awaitingInput: z.boolean().default(false),
  // The chat the task runs in, made when it starts; null before then.
  conversationId: z.string().nullable().default(null),
  sourceInvestigationConversationId: z.string().uuid().nullable().optional(),
  sourceInvestigationOnly: z.boolean().optional(),
  plan: TaskPlan.nullable().default(null),
  // Latest durable progress note, saved as turns settle and readable by a fresh session.
  checkpoint: TaskCheckpoint.nullable().optional(),
  // The mode, model and effort a start by hand uses when it names none; a scheduled run takes the
  // model and effort, and the unattended mode. Older cores leave it out.
  launch: TaskLaunchOptions.default({}),
  // The plugin that created it (a plugin's id); absent when the user or Antumi did, and from older cores.
  plugin: z.string().max(120).optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Task = z.infer<typeof Task>

export type ProjectEditBlocker = 'task-running' | 'task-abandoned' | 'run-in-progress'

export function checkEditProjects(task: Pick<Task, 'status'>, launching = false): ProjectEditBlocker | null {
  if (launching) return 'run-in-progress'
  if (task.status === 'running') return 'task-running'
  return task.status === 'abandoned' ? 'task-abandoned' : null
}

export type StartEditBlocker = ProjectEditBlocker | 'branch-exists'

// A start only matters until the branch exists: a worktree laid out again keeps its branch.
export function checkEditStart(
  task: Pick<Task, 'status'>,
  repo: Pick<TaskRepo, 'branch'>,
  launching = false
): StartEditBlocker | null {
  return checkEditProjects(task, launching) ?? (repo.branch ? 'branch-exists' : null)
}

export type ReferenceEditBlocker = ProjectEditBlocker | 'primary-reference' | 'worktree-exists'

// Whether an additional project is only read. A project the agent has a worktree in stays one it
// edits, so that worktree's work is not left behind; a reference may become one to edit any time.
export function checkEditReference(
  task: Pick<Task, 'status' | 'repos'>,
  repo: Pick<TaskRepo, 'path' | 'branch' | 'worktreePath' | 'reference'>,
  launching = false
): ReferenceEditBlocker | null {
  const blocker = checkEditProjects(task, launching)
  if (blocker) return blocker
  if (task.repos[0]?.path === repo.path) return 'primary-reference'
  return !repo.reference && (repo.branch || repo.worktreePath) ? 'worktree-exists' : null
}

export type PrimaryChangeBlocker = 'primary-fixed'

// An agent's session keeps the cwd it began in, and a task's chat is one session from its first
// message on: from then, the primary project stays. Additional projects still come and go, as an
// agent can be given another directory mid-session.
export function checkChangePrimary(task: Pick<Task, 'conversationId'>): PrimaryChangeBlocker | null {
  return task.conversationId ? 'primary-fixed' : null
}

// `running` is entered only by starting or continuing, `review` only by the task being handed in
// (its agent does not end with the work), and `abandoned` only by cancelling. A finished task goes
// back to pending only by being redone from scratch; otherwise it continues in place. Moving to done
// is the user's say-so: accepting a result under review, or closing a task whose work was finished
// some other way.
const MANUAL_MOVES: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['done'],
  running: ['done'],
  review: ['done'],
  done: [],
  abandoned: []
}

export function manualMoves(from: TaskStatus): readonly TaskStatus[] {
  return MANUAL_MOVES[from]
}

export type MoveBlocker = 'invalid-transition'

export function checkMove(task: Pick<Task, 'status'>, to: TaskStatus): MoveBlocker | null {
  return MANUAL_MOVES[task.status].includes(to) ? null : 'invalid-transition'
}

// How a task starts: planning in a worktree and then carrying the plan out once what it builds
// on is done, or only planning, read-only in the projects, while it is not. `dependencies` are the
// tasks listed in `task.dependsOn`; only an accepted (done) one counts, as one under review may
// have failed.
export type StartKind = 'execute' | 'plan'

export function startKind(dependencies: readonly Pick<Task, 'status'>[]): StartKind {
  return dependencies.every((dependency) => dependency.status === 'done') ? 'execute' : 'plan'
}

export function checkStartMode(dependencies: readonly Pick<Task, 'status'>[], mode: string): 'dependencies-unfinished' | null {
  return mode !== 'plan' && startKind(dependencies) === 'plan' ? 'dependencies-unfinished' : null
}

// planning: the task's read-only chat is open and it still cannot run; it goes on by message.
export type StartBlocker = 'not-pending' | 'missing-repo' | 'missing-agent' | 'planning' | 'dependencies-unfinished' | TaskProfileBlocker

// profile: the saved agent the task is given to, as it is now (null once it is gone). A caller
// that does not have it leaves it out, and core asks again as it starts the task.
export function checkStart(task: Task, dependencies: readonly Pick<Task, 'status'>[], profile?: TaskTaker | null): StartBlocker | null {
  if (task.status !== 'pending') {
    return 'not-pending'
  }
  if (task.sourceInvestigationOnly || task.repos.length === 0) {
    return 'missing-repo'
  }
  if (!task.agent) {
    return 'missing-agent'
  }
  if (task.squadId && startKind(dependencies) === 'plan') return 'dependencies-unfinished'
  // Its planning can still be read, whatever became of the agent it was given to.
  if (task.conversationId && startKind(dependencies) === 'plan') return 'planning'
  return task.profileId && profile !== undefined ? checkTaskProfile(profile) : null
}

export type SubmitBlocker = 'not-running' | 'not-chat' | 'agent-working'

// A chat task goes for review when the user hands it in, never while its agent is mid-turn.
export function checkSubmit(task: Task, turn: ChatTurnActivity | null): SubmitBlocker | null {
  if (task.status !== 'running') {
    return 'not-running'
  }
  if (!task.conversationId) {
    return 'not-chat'
  }
  return turn === 'running' || turn === 'awaiting' ? 'agent-working' : null
}

export type ChatResumeBlocker = 'no-chat' | 'abandoned' | 'not-done' | 'missing-repo' | 'missing-agent' | 'blocked'

// A message to a chat task goes on with it: planning while pending, working while running, and
// reopening a finished one as continuing does.
export function checkChatResume(task: Task, dependencies: readonly Pick<Task, 'status'>[]): ChatResumeBlocker | null {
  if (!task.conversationId) {
    return 'no-chat'
  }
  if (task.status === 'abandoned') {
    return 'abandoned'
  }
  if (isFinished(task.status)) {
    return checkContinue(task, dependencies)
  }
  if (task.repos.length === 0) {
    return 'missing-repo'
  }
  return task.agent ? null : 'missing-agent'
}

export type TaskHandoffBlocker = ChatResumeBlocker | 'chat-busy'

// A task's chat goes to another agent where a message could go on with it, once its agent is idle:
// the new one picks up from what was said, so a turn cut short would be lost on the way.
export function checkTaskHandoff(task: Task, dependencies: readonly Pick<Task, 'status'>[], turn: ChatTurnActivity | null): TaskHandoffBlocker | null {
  const blocker = checkChatResume(task, dependencies)
  if (blocker) return blocker
  return turn === 'running' || turn === 'awaiting' ? 'chat-busy' : null
}

export type SavePlanBlocker = 'not-pending' | 'no-chat'

// Only a task that cannot run yet keeps a plan for later; a running one carries its plan out.
export function checkSavePlan(task: Task): SavePlanBlocker | null {
  if (task.status !== 'pending') {
    return 'not-pending'
  }
  return task.conversationId ? null : 'no-chat'
}

export type ContinueBlocker = 'not-done' | 'missing-repo' | 'missing-agent' | 'blocked'

// Continuing picks the finished work up again in its own worktree: under review, to change what
// the user found wrong; once accepted, to reopen it. It does so with the next message of its chat.
export function checkContinue(task: Task, dependencies: readonly Pick<Task, 'status'>[]): ContinueBlocker | null {
  if (!isFinished(task.status)) {
    return 'not-done'
  }
  if (task.repos.length === 0) {
    return 'missing-repo'
  }
  if (!task.agent) {
    return 'missing-agent'
  }
  return dependencies.some((dependency) => dependency.status !== 'done') ? 'blocked' : null
}

export type RedoBlocker = 'not-done'

// Redoing starts the task over on its own branch, the work so far kept on another: for a result
// handed in or accepted that took the wrong way.
export function checkRedo(task: Pick<Task, 'status'>): RedoBlocker | null {
  return isFinished(task.status) ? null : 'not-done'
}

export type CancelBlocker = 'task-done' | 'task-cancelled'

// Any task not yet accepted can be given up; its agent stops, and its chat and worktrees stay.
export function checkCancel(task: Pick<Task, 'status'>): CancelBlocker | null {
  if (task.status === 'done') return 'task-done'
  return task.status === 'abandoned' ? 'task-cancelled' : null
}

export type ReopenBlocker = 'not-cancelled' | 'task-redone'

// A cancelled task comes back as it was left; one abandoned for a redo, before redoing kept the
// task, has its successor carrying it on instead.
export function checkReopen(task: Pick<Task, 'status'>, redoneAs: Pick<Task, 'id'> | null): ReopenBlocker | null {
  if (task.status !== 'abandoned') return 'not-cancelled'
  return redoneAs ? 'task-redone' : null
}

// Where a reopened task comes back: to review with what its worktrees hold, else to pending.
export function reopenStatus(task: Pick<Task, 'repos'>): TaskStatus {
  return task.repos.some((repo) => repo.worktreePath !== null) ? 'review' : 'pending'
}

// The agent's work was handed in, accepted or not.
export function isFinished(status: TaskStatus): boolean {
  return status === 'review' || status === 'done'
}

export function taskPrompt(task: Pick<Task, 'title' | 'details'>): string {
  return `${task.title}\n\n${task.details}`.trim()
}

export function shortTaskId(id: string): string {
  return id.slice(0, 8)
}
