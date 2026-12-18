// How antumi_agent_list stays small with many saved agents: past this many it lists them
// compactly, and a query narrows them to full entries.
export const COMPACT_ABOVE = 20
const COMPACT_DESCRIPTION = 80
export const MAX_QUERY = 200

interface Searchable { name: string, description: string }

// Whitespace-separated words, plus the whole query: CJK text has no spaces to split on.
function termsOf(query: string): string[] {
  const whole = query.trim().toLowerCase()
  return [...new Set([...whole.split(/\s+/), whole])].filter(Boolean)
}

// Agents with any term in their name or description, most terms first, then name hits, then as given.
export function searchAgents<T extends Searchable>(agents: readonly T[], query: string): T[] {
  const terms = termsOf(query)
  return agents.map((agent, index) => {
    const name = agent.name.toLowerCase()
    const description = agent.description.toLowerCase()
    return { agent, index, hits: terms.filter((term) => name.includes(term) || description.includes(term)).length, names: terms.filter((term) => name.includes(term)).length }
  }).filter((entry) => entry.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.names - a.names || a.index - b.index).map((entry) => entry.agent)
}

export function shortDescription(text: string): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()]
  return chars.length > COMPACT_DESCRIPTION ? `${chars.slice(0, COMPACT_DESCRIPTION).join('')}…` : chars.join('')
}

export const compactNote = (count: number) => `共 ${count} 个已保存的智能体，这里只列了名称和简介；用 query（做这件事的关键词）搜索，得到完整信息后再委派。`
export const broadNote = (count: number) => `query 匹配到 ${count} 个已保存的智能体，这里只列了名称和简介；换更具体的关键词得到完整信息。`
export const noMatchNote = (count: number) => `${count} 个已保存的智能体里没有匹配 query 的，换个关键词再试。`

// What to show of the saved agents: all of them, the ones a query finds, or a compact list.
// A query that is a saved agent's exact id returns just that agent.
export function pickSaved<T extends Searchable>(saved: readonly T[], query: string | undefined, idOf: (agent: T) => string | null | undefined = () => undefined): { shown: T[], compact: boolean, note?: string } {
  const text = query?.trim()
  if (text) {
    const exact = saved.find((agent) => idOf(agent)?.toLowerCase() === text.toLowerCase())
    if (exact) return { shown: [exact], compact: false }
    const shown = searchAgents(saved, text)
    if (!shown.length) return { shown, compact: false, note: noMatchNote(saved.length) }
    // A broad word can match most of them, which is the long list again.
    return shown.length > COMPACT_ABOVE ? { shown, compact: true, note: broadNote(shown.length) } : { shown, compact: false }
  }
  return saved.length > COMPACT_ABOVE ? { shown: [...saved], compact: true, note: compactNote(saved.length) } : { shown: [...saved], compact: false }
}
