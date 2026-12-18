import type { ConversationSort as SortBy, Discussion } from '@antumi/protocol'
import { itemArchived, itemPinned, sortItems, type ListItem } from './conversation-list-items'

// The conversation list split around its 群聊 section: a pinned group chat is a row there and
// listed nowhere else, even while a search passes it over. An archived one stays with the archived,
// as unpinning waits until it is taken out again.
// query: the search, '' when there is none; found: whether a row answers it, as the groups ask.
export function arrangePinnedDiscussions(items: readonly ListItem[], { sort, query, found }: {
  sort: SortBy
  query: string
  found: (item: ListItem) => boolean
}): { discussions: Discussion[]; rest: ListItem[] } {
  const pinned: ListItem[] = []
  const rest: ListItem[] = []
  for (const item of items) (item.kind === 'discussion' && itemPinned(item) && !itemArchived(item) ? pinned : rest).push(item)
  const shown = query !== '' ? pinned.filter(found) : pinned
  return { discussions: sortItems(shown, sort).flatMap((item) => item.kind === 'discussion' ? [item.discussion] : []), rest }
}
