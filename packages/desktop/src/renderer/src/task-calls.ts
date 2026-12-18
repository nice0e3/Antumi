import { useMemo, useSyncExternalStore } from 'react'
import type { RpcConnection, TaskCall } from '@antumi/protocol'
import { useCore } from './core-store'
import { conversationRecordFeed } from './conversation-record-feed'

const EMPTY: { calls: readonly TaskCall[] | null; error: string | null } = { calls: null, error: null }
const EMPTY_FEED = { getSnapshot: () => EMPTY, subscribe: (_listener: () => void) => () => {} }
function createFeed(rpc: RpcConnection, id: string) {
  return conversationRecordFeed(() => rpc.call('taskCalls.list', { id }), (receive) => rpc.on('taskCalls.changed', ({ call }) => { if (call.parentId === id) receive(call) }))
}
const feeds = new WeakMap<RpcConnection, Map<string, ReturnType<typeof createFeed>>>()

// The board tasks a conversation handed out, on a core with task-calls; one subscription each.
export function useTaskCalls(id: string | null) {
  const rpc = useCore((state) => state.rpc)
  const feed = useMemo(() => {
    if (!rpc || !id || !rpc.features.includes('task-calls')) return EMPTY_FEED
    let pool = feeds.get(rpc)
    if (!pool) { pool = new Map(); feeds.set(rpc, pool) }
    let found = pool.get(id)
    if (!found) { found = createFeed(rpc, id); pool.set(id, found) }
    return found
  }, [rpc, id])
  return useSyncExternalStore(feed.subscribe, feed.getSnapshot, EMPTY_FEED.getSnapshot)
}

// Shared with the phone, which answers and accepts them in the caller's chat the same way.
export { taskCallsToReview as tasksToReview, taskCallsWaitingOnUser as tasksWaitingOnYou } from '@antumi/protocol'

// Of the tasks back for review, the one shown in full above the composer (the one picked while it
// is still there, else the one waiting longest) and the others, left to a compact list.
export function reviewFocus<T extends { call: { id: string } }>(back: readonly T[], picked: string | null): { shown: T | null; others: T[] } {
  const shown = back.find((entry) => entry.call.id === picked) ?? back[0] ?? null
  return { shown, others: back.filter((entry) => entry !== shown) }
}
