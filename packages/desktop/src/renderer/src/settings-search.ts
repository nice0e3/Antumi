import { messageSearchText } from './i18n'

// What settings search reads of a page or a tab.
export type SearchablePanel = { id: string; title: string; description?: string; keywords?: readonly string[] }

// tabs show as a switch above the page; rows are parts of one page, each with an id of its own
// (a task source's row): search and links reach them, and the page opens that row.
export type SectionParts<P extends SearchablePanel> = { tabs?: readonly P[]; action?: P; rows?: readonly P[] }

export function matchesTerms(terms: readonly string[], needle: string): boolean {
  return terms.some((term) => messageSearchText(term).toLowerCase().includes(needle))
}

export function matches(panel: SearchablePanel, needle: string): boolean {
  return matchesTerms([panel.title, panel.description ?? '', ...(panel.keywords ?? [])], needle)
}

export function sectionPanels<P extends SearchablePanel>(section: P & SectionParts<P>): readonly P[] {
  const tabs: readonly P[] = section.tabs ?? [section]
  return [...tabs, ...(section.action ? [section.action] : []), ...(section.rows ?? [])]
}

export function matchesTitle(title: string, needle: string): boolean {
  const currentTitle = title.toLowerCase()
  if (currentTitle === needle) return true
  const translated = messageSearchText(title).toLowerCase()
  return translated === `${currentTitle} ${needle}` || translated === `${needle} ${currentTitle}`
}

export function searchPanel<P extends SearchablePanel>(section: P & SectionParts<P>, needle: string): P | undefined {
  if (!needle) return undefined
  const panels = sectionPanels(section)
  return panels.find((panel) => matchesTitle(panel.title, needle)) ?? panels.find((panel) => matches(panel, needle))
}
