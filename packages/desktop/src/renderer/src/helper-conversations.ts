import { useEffect } from 'react'
import { agentDescriptor, canHaveHelper, quickModel, type ChatCatalog, type ChatPermissionMode, type Conversation, type RpcConnection } from '@antumi/protocol'
import { perform, showView, useCore } from './core-store'
import type { InspectorTab } from './components/Inspector'
import { addQuote } from './chat-quotes'
import { usePreferences } from './preferences'
import { providerSmallModel } from './model-provider-choice'

// The model provider a helper runs on: its parent's, where the parent's agent runs on one.
export function helperProvider(parent: Pick<Conversation, 'modelProvider' | 'route'>): string | undefined {
  return parent.route?.reason === 'served' ? parent.modelProvider ?? undefined : undefined
}

// On a provider, its small model as the agent names it (Claude adds [1m], OpenCode the provider).
export function helperModel(parent: Conversation, catalog: ChatCatalog | null): string | null {
  const providerId = helperProvider(parent)
  const provider = providerId ? useCore.getState().modelProviders.find((each) => each.id === providerId) : undefined
  if (provider) return providerSmallModel(catalog, provider.smallModel)
  return usePreferences.getState().quickModels[parent.agent] || quickModel(agentDescriptor(parent.agent).quickModels, catalog)
}

export function helperFor(conversations: Readonly<Record<string, Conversation>>, parentId: string): Conversation | null {
  return Object.values(conversations).find((conversation) => conversation.helperOf === parentId) ?? null
}

export function helperWaiting(conversations: Readonly<Record<string, Conversation>>, parentId: string): boolean {
  return helperFor(conversations, parentId)?.chat?.turn === 'awaiting'
}

export function useHelperSupported(parent: Conversation | undefined): boolean {
  const supported = useCore((state) => state.rpc?.features.includes('conversation-helper') ?? false)
  return supported && Boolean(parent && canHaveHelper(parent))
}

// Whether a new helper may be given the main conversation's latest messages.
export function helperContextSupported(): boolean {
  return useCore.getState().rpc?.features.includes('helper-context') ?? false
}

// The helper's tab, wherever one can be opened: first once it exists, last while it is only a
// draft, so it never becomes what an inspector opens on by itself.
export function withHelperTab(tabs: readonly InspectorTab[], supported: boolean, helper: Conversation | null): InspectorTab[] {
  if (!supported) return [...tabs]
  return helper ? ['helper', ...tabs] : [...tabs, 'helper']
}

// What a new helper's draft holds before it exists: its text, quotes and choices.
export function helperDraftKey(parentId: string): string {
  return `helper:${parentId}`
}

function remember(conversation: Conversation): Conversation {
  useCore.setState((state) => ({ conversations: { ...state.conversations, [conversation.id]: conversation } }))
  return conversation
}

async function readHelper(rpc: RpcConnection, parentId: string): Promise<Conversation | null> {
  let changed: Conversation | null = null
  const deleted = new Set<string>()
  const offChanged = rpc.on('conversations.changed', ({ conversation }) => { if (conversation.helperOf === parentId) changed = conversation })
  const offDeleted = rpc.on('conversations.deleted', ({ id }) => deleted.add(id))
  try {
    const found = await rpc.call('conversations.helper', { id: parentId })
    const latest = changed ?? found
    return latest && !deleted.has(latest.id) ? latest : null
  } finally { offChanged(); offDeleted() }
}

export function useHelper(parentId: string | null): Conversation | null {
  const rpc = useCore((state) => state.rpc)
  const helper = useCore((state) => parentId ? helperFor(state.conversations, parentId) : null)
  useEffect(() => {
    if (!parentId || !rpc?.features.includes('conversation-helper')) return
    let current = true
    void readHelper(rpc, parentId).then((found) => {
      if (current && found && useCore.getState().rpc === rpc) remember(found)
    }).catch(() => {})
    return () => { current = false }
  }, [rpc, parentId])
  return helper
}

// A double click shares discovery and creation; uniqueness is also enforced by core.
const pending = new WeakMap<RpcConnection, Map<string, Promise<Conversation | null>>>()
export function ensureHelper(parent: Conversation, choice?: { model: string | null; effort: string | null; permissionMode: ChatPermissionMode; context?: boolean }): Promise<Conversation | null> {
  const rpc = useCore.getState().rpc
  if (!rpc?.features.includes('conversation-helper') || !canHaveHelper(parent)) return Promise.resolve(null)
  const known = helperFor(useCore.getState().conversations, parent.id)
  if (known) return Promise.resolve(known)
  let creates = pending.get(rpc)
  if (!creates) { creates = new Map(); pending.set(rpc, creates) }
  const existing = creates.get(parent.id)
  if (existing) return existing
  const result = perform(async () => {
    const found = await readHelper(rpc, parent.id)
    if (found) return remember(found)
    const providerId = helperProvider(parent)
    const catalog = choice ? null : await rpc.call('conversations.chatCatalog', { agent: parent.agent, ...(providerId ? { modelProvider: providerId } : {}) })
    const model = choice ? choice.model : helperModel(parent, catalog)
    const created = await rpc.call('conversations.create', {
      agent: parent.agent, projectPaths: parent.projectPaths, helperOf: parent.id,
      deferStart: true, permissionMode: choice?.permissionMode ?? 'ask', allowBypass: true,
      ...(model ? { model } : {}), ...(choice?.effort ? { effort: choice.effort } : {}),
      ...(choice?.context && rpc.features.includes('helper-context') ? { helperContext: true } : {})
    })
    return remember(created)
  }).finally(() => creates.delete(parent.id))
  creates.set(parent.id, result)
  return result
}

export function focusChatInput(id: string): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`.chat-view[data-conversation-id="${id}"] .chat-input`)?.focus())
}

// The helper's input, or its draft's while there is none yet.
function focusHelperInput(parentId: string): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`.helper-panel[data-parent-id="${parentId}"] .chat-input`)?.focus())
}

// Opens the helper's tab beside the conversation: one that exists, else a draft, which creates it
// with its first message, given the main conversation's context or not as the user chooses there.
export function openHelper(parent: Conversation, inspector: 'task' | 'conversation'): void {
  if (inspector === 'task') {
    useCore.setState({ inspectorOpen: true, taskInspectorTab: 'helper' })
    showView('chat')
  } else useCore.setState({ conversationInspectorOpen: true, conversationInspectorTab: 'helper' })
  focusHelperInput(parent.id)
}

export function handToHelper(parent: Conversation, selection: string, inspector: 'task' | 'conversation'): void {
  if (!selection.trim() || !useCore.getState().rpc?.features.includes('conversation-helper') || !canHaveHelper(parent)) return
  const helper = helperFor(useCore.getState().conversations, parent.id)
  addQuote(helper?.id ?? helperDraftKey(parent.id), null, selection)
  openHelper(parent, inspector)
}

// The conversation in front, as the helper's parent: the selected one, or the selected task's chat.
function frontParent(): { parent: Conversation; inspector: 'task' | 'conversation' } | null {
  const s = useCore.getState()
  const id = s.section === 'conversations' ? s.selectedConversationId
    : s.section === 'tasks' && s.selectedId ? s.tasks[s.selectedId]?.conversationId ?? null : null
  const parent = id ? s.conversations[id] : undefined
  if (!parent || !s.rpc?.features.includes('conversation-helper') || !canHaveHelper(parent)) return null
  return { parent, inspector: s.section === 'tasks' ? 'task' : 'conversation' }
}

// The helper shortcut: opens the helper of the conversation in front; shown already, closes it.
export function toggleHelper(): boolean {
  const front = frontParent()
  if (!front) return false
  const s = useCore.getState()
  const shown = front.inspector === 'task'
    ? s.inspectorOpen && s.taskInspectorTab === 'helper' && s.view === 'chat'
    : s.conversationInspectorOpen && s.conversationInspectorTab === 'helper'
  if (shown) useCore.setState(front.inspector === 'task' ? { inspectorOpen: false } : { conversationInspectorOpen: false })
  else openHelper(front.parent, front.inspector)
  return true
}
