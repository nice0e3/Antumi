import { sortAgentGroups, type AgentGroup } from '@antumi/protocol'

// How the Agents page and the pickers that choose among saved agents sort them into groups. A
// profile whose group is gone (deleted from another window a moment ago) counts as ungrouped.

// Which agents the page shows: all of them, those in no group, or those in one group (its id).
export const ALL_GROUPS = 'all'
export const UNGROUPED = 'ungrouped'
export type GroupFilter = string

type Grouped = { groupId?: string | null }

export function groupOf(item: Grouped, groups: readonly Pick<AgentGroup, 'id'>[]): string | null {
  const id = item.groupId ?? null
  return id && groups.some((group) => group.id === id) ? id : null
}

// A filter that names a group no longer there falls back to all, rather than an empty list.
export function currentGroupFilter(filter: GroupFilter, groups: readonly Pick<AgentGroup, 'id'>[]): GroupFilter {
  if (filter === ALL_GROUPS) return filter
  if (filter === UNGROUPED) return groups.length > 0 ? filter : ALL_GROUPS
  return groups.some((group) => group.id === filter) ? filter : ALL_GROUPS
}

export function inGroupFilter(item: Grouped, filter: GroupFilter, groups: readonly Pick<AgentGroup, 'id'>[]): boolean {
  if (filter === ALL_GROUPS) return true
  const id = groupOf(item, groups)
  return filter === UNGROUPED ? id === null : id === filter
}

// How many of items each group holds, and how many none, as the filter chips show them.
export function groupCounts(items: readonly Grouped[], groups: readonly Pick<AgentGroup, 'id'>[]): { byGroup: Record<string, number>; ungrouped: number } {
  const byGroup: Record<string, number> = Object.fromEntries(groups.map((group) => [group.id, 0]))
  let ungrouped = 0
  for (const item of items) {
    const id = groupOf(item, groups)
    if (id) byGroup[id] = (byGroup[id] ?? 0) + 1
    else ungrouped++
  }
  return { byGroup, ungrouped }
}

// Items under their groups' names, groups by name and the ungrouped last, each keeping the order it
// was given. With no groups there is one section with no heading, so a list without groups looks as
// it always did.
export function groupSections<T>(items: readonly T[], groupIdOf: (item: T) => string | null | undefined, groups: readonly AgentGroup[], ungroupedLabel: string): { id: string; label: string | null; items: T[] }[] {
  if (groups.length === 0) return items.length > 0 ? [{ id: UNGROUPED, label: null, items: [...items] }] : []
  const known = new Set(groups.map((group) => group.id))
  const of = (item: T) => {
    const id = groupIdOf(item) ?? null
    return id && known.has(id) ? id : null
  }
  const sections = sortAgentGroups(groups).map((group) => ({ id: group.id, label: group.name, items: items.filter((item) => of(item) === group.id) }))
  return [...sections, { id: UNGROUPED, label: ungroupedLabel, items: items.filter((item) => of(item) === null) }].filter((section) => section.items.length > 0)
}

// The same, flat, each item carrying its section's name for a picker's headings.
export function withGroupSections<T extends object>(items: readonly T[], groupIdOf: (item: T) => string | null | undefined, groups: readonly AgentGroup[], ungroupedLabel: string): (T & { section?: string })[] {
  return groupSections(items, groupIdOf, groups, ungroupedLabel).flatMap((section) => section.items.map((item) => ({ ...item, section: section.label ?? undefined })))
}
