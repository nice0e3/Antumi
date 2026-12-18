import type { Conversation } from './conversation'
import type { Task } from './task'

export type OriginKind = 'delegated' | 'forked' | 'investigated'
// sourceId is always a conversation id; a task row stands for its chat.
export type ItemOrigin = { kind: OriginKind; sourceId: string }

// A delegated fork is shown as the member it now is, so delegation wins.
export function conversationOrigin(conversation: Pick<Conversation, 'parentConversationId' | 'forkedFromId'>): ItemOrigin | null {
  if (conversation.parentConversationId) return { kind: 'delegated', sourceId: conversation.parentConversationId }
  if (conversation.forkedFromId) return { kind: 'forked', sourceId: conversation.forkedFromId }
  return null
}

export function taskOrigin(task: Pick<Task, 'sourceInvestigationConversationId'>): ItemOrigin | null {
  return task.sourceInvestigationConversationId ? { kind: 'investigated', sourceId: task.sourceInvestigationConversationId } : null
}

export type LineageNode<T> = { item: T; origin: ItemOrigin | null; children: LineageNode<T>[] }

export type LineageKeys<T> = {
  conversationId: (item: T) => string | null
  origin: (item: T) => ItemOrigin | null
}

export type LineageOptions = { familyAt?: 'first' | 'root' }

type Entry<T> = { node: LineageNode<T>; parent: Entry<T> | null; top: Entry<T> | null; onPath: boolean }

// One level only: deeper descendants join the topmost ancestor present in this group, while
// keeping their direct origin. A source outside the group leaves the item a root with its label.
export function nestByOrigin<T>(items: readonly T[], keys: LineageKeys<T>, options: LineageOptions = {}): LineageNode<T>[] {
  const entries = items.map((item): Entry<T> => ({ node: { item, origin: keys.origin(item), children: [] }, parent: null, top: null, onPath: false }))
  const byId = new Map<string, Entry<T>>()
  for (const entry of entries) {
    const id = keys.conversationId(entry.node.item)
    if (id != null && !byId.has(id)) byId.set(id, entry)
  }
  for (const entry of entries) {
    const source = entry.node.origin ? byId.get(entry.node.origin.sourceId) : undefined
    entry.parent = source && source !== entry ? source : null
  }

  // Iterative walk so long chains cannot overflow the stack; members of a cycle become roots.
  for (const start of entries) {
    if (start.top) continue
    const path: Entry<T>[] = []
    let at = start
    while (!at.top && at.parent && !at.onPath) {
      at.onPath = true
      path.push(at)
      at = at.parent
    }
    for (const entry of path) entry.onPath = false
    const cycleAt = path.indexOf(at)
    if (cycleAt !== -1) {
      for (const entry of path.splice(cycleAt)) entry.top = entry
    } else if (!at.top) {
      at.top = at
    }
    for (const entry of path.reverse()) entry.top = entry.parent?.top ?? entry
  }

  for (const entry of entries) {
    if (entry.top && entry.top !== entry) entry.top.node.children.push(entry.node)
  }
  const roots: LineageNode<T>[] = []
  const placed = new Set<Entry<T>>()
  const byFirstMember = (options.familyAt ?? 'first') === 'first'
  for (const entry of entries) {
    const root = byFirstMember ? entry.top : entry
    if (!root || root.top !== root || placed.has(root)) continue
    placed.add(root)
    roots.push(root.node)
  }
  return roots
}

export function originCounts<T>(node: LineageNode<T>): Record<OriginKind, number> {
  const counts: Record<OriginKind, number> = { delegated: 0, forked: 0, investigated: 0 }
  for (const child of node.children) if (child.origin) counts[child.origin.kind]++
  return counts
}

// A folded family still shows the children that need the user, so nothing waiting hides.
export function childrenShownWhenFolded<T>(node: LineageNode<T>, keep: (item: T) => boolean): LineageNode<T>[] {
  return node.children.filter((child) => keep(child.item))
}
