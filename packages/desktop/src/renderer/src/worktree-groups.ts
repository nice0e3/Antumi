import { t } from './i18n'
import { reasonText } from './labels'
import { checkCleanWorktree, type Conversation, type ManagedWorktree, type Task, type WorktreeCleanBlocker } from '@antumi/protocol'

export type WorktreeRow = { worktree: ManagedWorktree; task: Task | null; conversation: Conversation | null; blocker: WorktreeCleanBlocker | null }

// Cleanable: a finished task's or an archived conversation's, safe to go. Orphaned: its task or
// conversation was deleted, the easiest to forget. Attention: holds something only the user can
// decide on. Active: its task is under way, or its conversation is in use.
export type WorktreeGroupId = 'cleanable' | 'orphaned' | 'attention' | 'active'
export type WorktreeGroup = { id: WorktreeGroupId; rows: WorktreeRow[] }

export const GROUP_ORDER: readonly WorktreeGroupId[] = ['cleanable', 'orphaned', 'attention', 'active']

export function worktreeRows(
  worktrees: readonly ManagedWorktree[],
  tasks: Readonly<Record<string, Task>>,
  conversations: Readonly<Record<string, Conversation>> = {}
): WorktreeRow[] {
  return worktrees.map((worktree) => {
    const task = worktree.taskId ? (tasks[worktree.taskId] ?? null) : null
    const conversation = worktree.conversationId ? (conversations[worktree.conversationId] ?? null) : null
    return { worktree, task, conversation, blocker: checkCleanWorktree(worktree, task) }
  })
}

function groupOf(row: WorktreeRow): WorktreeGroupId {
  if (row.blocker === 'conversation-open' || row.blocker === 'delegation-open') return 'active'
  // A delegation's worktree is its call's, cleanable once that ended, whether or not the caller is still there.
  if (!row.task && !row.worktree.agentCall && !row.worktree.conversationArchived) return 'orphaned'
  if (row.blocker === 'task-active') return 'active'
  return row.blocker ? 'attention' : 'cleanable'
}

// Oldest first within each: the longer one has lain untouched, the likelier it is forgotten.
export function groupWorktrees(rows: readonly WorktreeRow[]): WorktreeGroup[] {
  const sorted = [...rows].sort((a, b) => a.worktree.touchedAt - b.worktree.touchedAt)
  return GROUP_ORDER.map((id) => ({ id, rows: sorted.filter((row) => groupOf(row) === id) })).filter((group) => group.rows.length > 0)
}

export type WorktreeSummary = { count: number; bytes: number; counting: boolean; cleanable: number }

export function worktreeSummary(rows: readonly WorktreeRow[]): WorktreeSummary {
  return {
    count: rows.length,
    bytes: rows.reduce((sum, row) => sum + (row.worktree.size ?? 0), 0),
    counting: rows.some((row) => row.worktree.size === null),
    cleanable: rows.filter((row) => row.blocker === null).length
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

// What stands out about a worktree, in a few words: why it is kept, or how its commits stand.
export function worktreeState({ worktree, blocker }: Pick<WorktreeRow, 'worktree' | 'blocker'>): { text: string; warn: boolean } {
  const state = (text: string, reason?: WorktreeCleanBlocker) => ({
    text: blocker && blocker !== reason ? `${reasonText(blocker, blocker)} · ${text}` : text,
    warn: reason !== undefined
  })
  if (worktree.changes === null) return state(worktree.repo === null ? t('worktreeGroups.itsRepositoryCannotBeFound') : t('labels.cannotReadItsGitStatus'), 'worktree-unreadable')
  if (worktree.inUse) return state(t('worktreeGroups.agentIsStillOpen'), 'worktree-in-use')
  if (worktree.changes > 0) return state(t('worktreeGroups.uncommittedFiles', { value1: worktree.changes }), 'worktree-dirty')
  if (worktree.alone) return state(t('worktreeGroups.hasCommitsThatExistOnlyHere'), 'worktree-alone')
  if (worktree.locked) return state(t('labels.lockedWithGitWorktreeLock'), 'worktree-locked')
  if (worktree.planning) return state(t('worktreeGroups.readOnlyPlanningCheckout'))
  // Merged on the host, by squash or rebase, its commits still read as unmerged below.
  if (worktree.pullRequest?.state === 'merged') return state(t('PullRequest.worktreeMerged', { number: worktree.pullRequest.number }))
  if (!worktree.unmerged) return state(t('ConversationInspector.noUncommittedChanges'))
  const { count, into, matchingCommit } = worktree.unmerged
  if (matchingCommit) return state(t('worktreeGroups.sameTree', { into, commit: matchingCommit.slice(0, 8) }))
  return state(count > 0 ? t('worktreeGroups.commitsNotMergedInto', { count, into }) : t('worktreeGroups.mergedInto', { into }))
}
