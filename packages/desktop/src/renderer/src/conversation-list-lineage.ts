import { childrenShownWhenFolded, isHelper, originCounts, type Conversation, type ConversationSort as SortBy, type ItemOrigin, type LineageNode, type OriginKind, type Task } from '@antumi/protocol'
import { t } from './i18n'
import { groupKey, itemArchived, itemFamilies, itemPinned, itemSourceKey, itemWaiting, type ListItem } from './conversation-list-items'
import { isListedConversation } from './search-palette'
import type { Preferences } from './preferences'

type GroupBy = Preferences['conversationGroup']

// A delegated agent's conversation, which the list holds only where it explains itself (visibleItems).
export function delegatedMember(conversation: Conversation): boolean {
  return Boolean(conversation.parentConversationId) && !isHelper(conversation) && conversation.archivedAt == null &&
    !conversation.discussionId && !conversation.squadRunId && !conversation.channel && !conversation.taskId && !conversation.routineId
}

export function listCandidate(conversation: Conversation): boolean {
  return isListedConversation(conversation) || delegatedMember(conversation)
}

const isMember = (item: ListItem) => item.kind === 'conversation' && Boolean(item.conversation.parentConversationId)

// A delegated member is listed under its caller (the caller's row in the same project's group, not
// pinned or archived), while it waits on the user, while it is open, or pinned by the user. A search
// (`match`) lists whatever it finds, members included. Everything else is listed as it was.
export function visibleItems(items: readonly ListItem[], { by, selected, match }: { by: GroupBy; selected: string | null; match: ((item: ListItem) => boolean) | null }): ListItem[] {
  if (match) return items.filter(match)
  const shown = new Set(items.filter((item) => !isMember(item) || itemWaiting(item) || item.id === selected || itemPinned(item)))
  if (by === 'project') joinCallers(items, shown, (caller, item) => groupKey(caller, 'project') === groupKey(item, 'project'))
  return items.filter((item) => shown.has(item))
}

// Adds to `shown` each member whose caller is shown, not pinned or archived, and listed with it (`together`).
function joinCallers(items: readonly ListItem[], shown: Set<ListItem>, together: (caller: ListItem, item: ListItem) => boolean): void {
  const callers = new Map<string, ListItem>()
  for (const item of items) {
    const key = itemSourceKey(item)
    if (key !== null && !callers.has(key)) callers.set(key, item)
  }
  // A member of a member nests once its caller does, so repeat until nothing more joins.
  let joined = true
  while (joined) {
    joined = false
    for (const item of items) {
      if (shown.has(item) || item.kind !== 'conversation' || !item.conversation.parentConversationId) continue
      const caller = callers.get(item.conversation.parentConversationId)
      if (!caller || !shown.has(caller) || itemPinned(caller) || itemArchived(caller) || !together(caller, item)) continue
      shown.add(item)
      joined = true
    }
  }
}

// A pinned agent's rows (pinned-agent-items), as visibleItems lists a project's: a delegated member
// only where it explains itself, here under its caller among the same agent's rows.
export function pinnedAgentRows(items: readonly ListItem[], selected: string | null): ListItem[] {
  const shown = new Set(visibleItems(items, { by: 'none', selected, match: null }))
  joinCallers(items, shown, () => true)
  return items.filter((item) => shown.has(item))
}

// A pinned agent's rows as families: its pinned rows first and its archived ones last stand alone,
// the rest nest under their source as a project's group does, and not while searching.
export function pinnedAgentFamilies(items: readonly ListItem[], { sort, searching }: { sort: SortBy; searching: boolean }): LineageNode<ListItem>[] {
  const active = items.filter((item) => !itemArchived(item))
  return [
    ...itemFamilies(active.filter(itemPinned), { nest: false, sort }),
    ...itemFamilies(active.filter((item) => !itemPinned(item)), { nest: !searching, sort }),
    ...itemFamilies(items.filter(itemArchived), { nest: false, sort })
  ]
}

// A folded family still shows what waits on the user and the row that is open.
export function foldedChildren(family: LineageNode<ListItem>, selected: string | null): LineageNode<ListItem>[] {
  return childrenShownWhenFolded(family, (item) => itemWaiting(item) || item.id === selected)
}

const COUNT_MESSAGE = { delegated: 'ConversationList.familyDelegated', forked: 'ConversationList.familyForked', investigated: 'ConversationList.familyInvestigated' } as const

// 「2 委派 · 1 分叉 · 1 任务」
export function familySummary(family: LineageNode<ListItem>): string {
  const counts = originCounts(family)
  return (['delegated', 'forked', 'investigated'] as const).filter((kind) => counts[kind] > 0).map((kind) => t(COUNT_MESSAGE[kind], { count: counts[kind] })).join(' · ')
}

const RELATION_MESSAGE = { delegated: 'ConversationList.childDelegated', forked: 'ConversationList.childForked', investigated: 'ConversationList.childInvestigated' } as const

// A child row's tag, said from its root's side: 「由此委派」.
export function relationLabel(kind: OriginKind): string {
  return t(RELATION_MESSAGE[kind])
}

export type OriginTarget = { kind: 'conversation' | 'task'; id: string }
export type OriginSource = { label: string; target: OriginTarget | null }

const SOURCE_MESSAGE = { delegated: 'ConversationList.delegatedFrom', forked: 'ConversationList.forkedFrom', investigated: 'ConversationList.investigatedFrom' } as const

// Where a row came from, named for a row standing apart from its source. A task's chat goes by the
// task's title and opens as the task. A gone fork source is still told of; a delegated member goes
// with its caller, and an investigation's absence says nothing worth a line.
export function originSource(origin: ItemOrigin | null, conversations: Readonly<Record<string, Conversation>>, tasks: Readonly<Record<string, Task>>): OriginSource | null {
  if (!origin) return null
  const source = conversations[origin.sourceId]
  if (!source) return origin.kind === 'forked' ? { label: t('ConversationList.forkedFromDeleted'), target: null } : null
  const task = source.taskId ? tasks[source.taskId] : undefined
  const owner = task?.conversationId === source.id ? task : undefined
  return {
    label: t(SOURCE_MESSAGE[origin.kind], { value1: owner?.title ?? source.title }),
    target: owner ? { kind: 'task', id: owner.id } : { kind: 'conversation', id: source.id }
  }
}
