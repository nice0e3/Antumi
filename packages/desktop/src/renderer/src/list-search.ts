// Narrowing the Agents page's cards: the tab picks a status, the search box narrows it to the
// cards whose name or description contains what was typed.
export type ListSearchTab = 'active' | 'archived'

// Blank after trimming is the same as an empty box.
export function searchNeedle(query: string): string {
  return query.trim().toLowerCase()
}

export function matchesListSearch(item: { name: string; description: string }, query: string): boolean {
  const needle = searchNeedle(query)
  return !needle || item.name.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle)
}

// The tab's cards in their given order, narrowed by the search.
export function narrowList<T extends { name: string; description: string; archivedAt: number | null }>(items: readonly T[], tab: ListSearchTab, query: string): T[] {
  return items.filter((item) => (tab === 'archived' ? item.archivedAt !== null : item.archivedAt === null) && matchesListSearch(item, query))
}
