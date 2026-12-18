import type { AgentProfile, Conversation, ConversationSort as SortBy } from '@antumi/protocol'
import { arrangeItems, itemArchived, sortItems, type ListItem } from './conversation-list-items'
import type { Preferences } from './preferences'

type Kinds = Preferences['conversationKinds']

// The saved agent a row runs as: a conversation held as it, or a task given to it. A task given to
// a team is none's: its chat runs as the team's leader, which leads it and was not given it.
export function itemAgent(item: ListItem): string | null {
  if (item.kind === 'discussion') return null
  if (item.kind === 'task') return item.task.squadId ? null : item.task.profileId ?? item.conversation.profile?.id ?? null
  return item.conversation.profile?.id ?? null
}

export type PinnedAgentEntry = { profile: AgentProfile; items: ListItem[] }

// The conversation list split around its 智能体 section: each pinned agent with the rows that run as
// it, and the rest, left to the groups as before. A pinned agent's home is its row in the section,
// so it is listed nowhere else. Agents not pinned keep their rows where they were.
// items: every row the list holds, archived ones too. homes: each pinned agent's home, by agent.
// query: the search, '' when there is none; found: whether a row answers it, as the groups ask.
export function arrangePinnedAgents(items: readonly ListItem[], options: {
  agents: readonly AgentProfile[]
  homes: ReadonlyMap<string, Conversation>
  sort: SortBy
  kinds: Kinds
  showArchived: boolean
  query: string
  found: (item: ListItem) => boolean
}): { agents: PinnedAgentEntry[]; rest: ListItem[] } {
  const { agents, homes, sort, kinds, showArchived, query, found } = options
  const pinned = new Set(agents.map((profile) => profile.id))
  const homeIds = new Set([...homes.values()].map((home) => home.id))
  const held = new Map<string, ListItem[]>()
  const rest: ListItem[] = []
  for (const item of items) {
    if (homeIds.has(item.id)) continue
    const agent = itemAgent(item)
    if (agent && pinned.has(agent)) held.set(agent, [...held.get(agent) ?? [], item])
    else rest.push(item)
  }
  const needle = query.toLowerCase()
  const entries = agents.flatMap((profile) => {
    const own = held.get(profile.id) ?? []
    // Found by its name, or by what was said in its home: it shows with all it holds, as a
    // project found by name does.
    const home = homes.get(profile.id)
    const named = query !== '' && (profile.name.toLowerCase().includes(needle) || (home !== undefined && found({ kind: 'conversation', id: home.id, conversation: home })))
    const shown = query !== '' ? own.filter((item) => named || found(item)) : own.filter((item) => showArchived || !itemArchived(item))
    if (query !== '' && !named && shown.length === 0) return []
    // Kept to tasks or group chats, an agent with none of them is only in the way.
    if (kinds !== 'all' && kinds !== 'conversations' && shown.length === 0) return []
    // Pinned ones first, as the list has them, and archived ones last.
    const active = arrangeItems(shown.filter((item) => !itemArchived(item)), 'none', sort).flatMap((group) => group.items)
    return [{ profile, items: [...active, ...sortItems(shown.filter(itemArchived), sort)] }]
  })
  return { agents: entries, rest }
}
