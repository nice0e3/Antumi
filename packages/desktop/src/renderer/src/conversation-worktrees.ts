import { checkCleanWorktree, type ManagedWorktree } from '@antumi/protocol'
import { t } from './i18n'
import { showError, useCore } from './core-store'
import { reasonText } from './labels'
import { cleanWorktrees } from './worktree-store'

// Whether core cleans an archived conversation's worktree and lays it out again when it is taken out.
export function archivedWorktreesSupported(): boolean {
  return useCore.getState().rpc?.features.includes('archived-worktrees') ?? false
}

// The worktrees a conversation goes by that could go once it is archived or deleted: no task's or
// planning checkout, and none holding anything that would be lost. A delegation's only for one of the
// members going with it (delegated), whose call has ended. Core looks at each again as it cleans.
export function cleanableOnceAway(list: readonly ManagedWorktree[], conversationId: string, delegated = false): string[] {
  return list
    .filter((worktree) => worktree.conversationId === conversationId && !worktree.taskId && (delegated || !worktree.agentCall) && !worktree.planning)
    .filter((worktree) => checkCleanWorktree({ ...worktree, conversationArchived: true, inUse: false }, null) === null)
    .map((worktree) => worktree.path)
}

// Read from core as it stands: the list kept for the status bar may predate the conversation.
// Only theirs, as looking at every worktree takes seconds; an older core lists every one anyway.
// delegates: the members going with them, whose worktrees core lists under the member's id.
export async function worktreesToOffer(conversationIds: readonly string[], delegates: readonly string[] = []): Promise<string[]> {
  const { own, delegated } = await worktreesToOfferByOwner(conversationIds, delegates)
  return [...own, ...delegated]
}

// The same, telling theirs from their members': only theirs are laid out again when taken out.
export async function worktreesToOfferByOwner(conversationIds: readonly string[], delegates: readonly string[] = []): Promise<{ own: string[]; delegated: string[] }> {
  const rpc = useCore.getState().rpc
  if (!rpc || !archivedWorktreesSupported()) return { own: [], delegated: [] }
  const list = await rpc.call('worktrees.list', { conversationIds: [...conversationIds, ...delegates] }).catch(() => null)
  if (!list) return { own: [], delegated: [] }
  return { own: conversationIds.flatMap((id) => cleanableOnceAway(list, id)), delegated: delegates.flatMap((id) => cleanableOnceAway(list, id, true)) }
}

// Cleans them, saying which stayed and why; true when every one went.
export async function cleanAway(paths: readonly string[]): Promise<boolean> {
  const results = await cleanWorktrees(paths)
  if (!results) return false
  const failed = results.filter((result) => !result.removed)
  if (failed.length > 0) {
    const reasons = [...new Set(failed.map((result) => reasonText(result.reason ?? 'worktree-failed', result.reason ?? '')))]
    showError(t('WorktreeManager.worktreesWereNotCleaned', { value1: failed.length, value2: reasons.join('；') }))
  }
  return failed.length === 0
}
