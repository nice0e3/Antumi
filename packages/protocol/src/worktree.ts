import { z } from 'zod'
import type { Task } from './task'

// A git worktree Antumi laid out under its worktrees folder: a task's, a planning checkout, a
// conversation's, or one whose task or conversation was deleted. The user cleans them up; Antumi
// removes one of its own accord only once it provably holds nothing (ChatSettings.worktreeCleanDays).
export const ManagedWorktree = z.object({
  path: z.string(),
  // The project it belongs to: the repo's main working tree; null when git cannot say.
  repo: z.string().nullable(),
  // Null when it has no branch checked out, as a planning checkout has not.
  branch: z.string().nullable(),
  // The task it was laid out for, while that task is still there.
  taskId: z.string().nullable(),
  // The conversation it was laid out for, while that conversation is still there. Older cores leave it out.
  conversationId: z.string().nullable().optional(),
  // That conversation is archived: its worktree can go, and is laid out again from its branch when
  // the conversation is taken out (feature archived-worktrees). Older cores leave it out.
  conversationArchived: z.boolean().optional(),
  // The delegation it was laid out for (feature delegation-worktree): open while the member works.
  // Its parent conversation may be gone by now.
  agentCall: z.object({ id: z.string(), parentId: z.string(), open: z.boolean() }).nullable().optional(),
  planning: z.boolean(),
  // Uncommitted files, untracked ones included; null when git could not read it.
  changes: z.number().int().nullable(),
  // Commits on it that origin's default branch lacks; null when the repo has no such branch.
  unmerged: z.object({ count: z.number().int(), into: z.string(), matchingCommit: z.string().optional() }).nullable(),
  // Its task's pull request on the host (feature pull-requests): merged by squash, its commits
  // still read as unmerged above. Older cores leave it out.
  pullRequest: z.object({ number: z.number().int(), url: z.string(), state: z.enum(['open', 'merged', 'closed']) }).nullable().optional(),
  // Checked out at a commit no branch or other ref has, which only this worktree still holds.
  alone: z.boolean(),
  // Its task's or conversation's agent is open in it: a terminal still running, or a chat mid-turn.
  inUse: z.boolean().default(false),
  locked: z.boolean(),
  // When git last touched it (its index), else when its folder changed.
  touchedAt: z.number(),
  // Bytes on disk; null until counted, which happens in the background.
  size: z.number().nullable()
})
export type ManagedWorktree = z.infer<typeof ManagedWorktree>

// Why a task's branch was kept when the user asked for it to go with its worktree. A reason added
// later reaches older clients as a plain string, which they show as kept.
export type WorktreeBranchKeep = 'no-base' | 'not-merged' | 'archived' | 'task-active' | 'task-dependency' | 'checked-out' | 'branch-changed' | 'branch-check-failed'

export const WorktreeBranchResult = z.object({
  name: z.string(),
  deleted: z.boolean(),
  // Null once deleted; otherwise a WorktreeBranchKeep.
  reason: z.string().nullable(),
  // The branch the merge was checked against.
  base: z.string().optional()
})
export type WorktreeBranchResult = z.infer<typeof WorktreeBranchResult>

export const WorktreeCleanResult = z.object({
  path: z.string(), removed: z.boolean(), reason: z.string().nullable(),
  branch: WorktreeBranchResult.optional()
})
export type WorktreeCleanResult = z.infer<typeof WorktreeCleanResult>

export type WorktreeCleanBlocker = 'task-active' | 'conversation-open' | 'delegation-open' | 'worktree-in-use' | 'worktree-locked' | 'worktree-unreadable' | 'worktree-dirty' | 'worktree-alone'

// Cleaning a worktree loses nothing when it holds nothing uncommitted: its commits stay on its
// branch, from which continuing the task, or taking an archived conversation out, lays it out
// again. A task still under way keeps its own, and so does a conversation not archived. A
// delegation's goes once the call ends: its branch is what the caller merges, not the folder.
export function checkCleanWorktree(
  worktree: Pick<ManagedWorktree, 'changes' | 'locked' | 'alone' | 'inUse' | 'conversationId' | 'conversationArchived' | 'agentCall'>,
  task: Pick<Task, 'status'> | null
): WorktreeCleanBlocker | null {
  if (task && task.status !== 'done' && task.status !== 'abandoned') return 'task-active'
  if (worktree.agentCall?.open) return 'delegation-open'
  if (worktree.conversationId && !worktree.agentCall && !worktree.conversationArchived) return 'conversation-open'
  if (worktree.inUse) return 'worktree-in-use'
  if (worktree.locked) return 'worktree-locked'
  if (worktree.changes === null) return 'worktree-unreadable'
  if (worktree.changes > 0) return 'worktree-dirty'
  return worktree.alone ? 'worktree-alone' : null
}
