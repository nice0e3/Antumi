import { conversationRecordFeed } from './conversation-record-feed'
import { useMemo, useSyncExternalStore } from 'react'
import { delegatesUnattended, type AgentCall, type ChatItem, type Conversation, type RpcConnection } from '@antumi/protocol'
import { perform, selectConversation, useCore } from './core-store'
import { agentQuestionCallIds, agentResultCallIds } from './delegation-delivery'

export async function openAgentCall(call: AgentCall): Promise<void> {
  const child = await perform((rpc) => rpc.call('conversations.get', { id: call.conversationId }))
  if (!child) return
  useCore.setState((state) => ({ conversations: { ...state.conversations, [child.id]: child } }))
  selectConversation(child.id)
}

type CallsSnapshot = { calls: readonly AgentCall[] | null; error: string | null }
const EMPTY: CallsSnapshot = { calls: null, error: null }
const EMPTY_FEED = { getSnapshot: () => EMPTY, subscribe: (_listener: () => void) => () => {} }
const feeds = new WeakMap<RpcConnection, Map<string, ReturnType<typeof createCallsFeed>>>()

function createCallsFeed(rpc: RpcConnection, id: string) {
  return conversationRecordFeed(() => rpc.call('agentCalls.list', { id }), (receive) => rpc.on('agentCalls.changed', ({ call }) => { if (call.parentId === id) receive(call) }))
}

// Chat cards and the inspector share one subscription; late list replies cannot undo live updates.
export function agentCallsFeed(rpc: RpcConnection, id: string) {
  let pool = feeds.get(rpc)
  if (!pool) { pool = new Map(); feeds.set(rpc, pool) }
  let feed = pool.get(id)
  if (!feed) { feed = createCallsFeed(rpc, id); pool.set(id, feed) }
  return feed
}

export function useAgentCalls(id: string | null): CallsSnapshot {
  const rpc = useCore((state) => state.rpc)
  const feed = useMemo(() => rpc && id && rpc.features.includes('agent-profiles') ? agentCallsFeed(rpc, id) : EMPTY_FEED, [rpc, id])
  return useSyncExternalStore(feed.subscribe, feed.getSnapshot, EMPTY_FEED.getSnapshot)
}

export function isAgentCallResult(item: Pick<ChatItem, 'kind' | 'id'>): boolean {
  return agentResultCallIds(item).length > 0
}
export function isAgentCallQuestion(item: Pick<ChatItem, 'kind' | 'id'>): boolean {
  return agentQuestionCallIds(item).length > 0
}
// What core handed the caller of its members (results, questions): Antumi's, not the user's words.
export function isAgentCallDelivery(item: Pick<ChatItem, 'kind' | 'id'>): boolean {
  return isAgentCallResult(item) || isAgentCallQuestion(item)
}

// The inspector on its 委派 page; with a call, on that one, picked out and open.
export function showAgentCalls(inspector: 'task' | 'conversation', callId: string | null = null): void {
  if (inspector === 'task') useCore.setState({ inspectorOpen: true, taskInspectorTab: 'delegation', agentCallFocus: callId })
  else useCore.setState({ conversationInspectorOpen: true, conversationInspectorTab: 'delegation', agentCallFocus: callId })
}

export function useAgentCallsSupported(conversation: Conversation | undefined): boolean {
  const supported = useCore((state) => state.rpc?.features.includes('agent-profiles') ?? false)
  // A routine's run delegates only as an agent the user lets delegate with nobody watching, as it is saved now.
  const unattended = useCore((state) => { const saved = conversation?.profile ? state.agentProfiles[conversation.profile.id] : undefined; return Boolean(saved && delegatesUnattended(saved)) })
  return supported && Boolean(conversation && !conversation.parentConversationId && !conversation.discussionId && !conversation.squadRunId && (!conversation.routineId || unattended) && !conversation.helperOf)
}
