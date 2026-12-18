// The sections of a saved agent's page, in the order the page lists them (one being made has only
// its configuration). The list never grows or shrinks with what it has on: each ability
// has one section holding its settings and what it is doing, so nothing moves when it is turned on.
// Its permissions sit with what they govern: the mode beside the agent and model in config, saving
// to memory in memory, delegating unattended beside the agents it may call.
export const AGENT_PAGE_SECTIONS = ['config', 'home', 'work', 'routines', 'channels', 'memory'] as const
export type AgentPageSection = (typeof AGENT_PAGE_SECTIONS)[number]

// The abilities the page can open on, in the order it looks at them.
const STANDING = ['home', 'work', 'routines', 'channels'] as const
type Standing = (typeof STANDING)[number]

// Whether this core and this agent can have the section at all (config always can): never whether
// it is empty, which the section says itself.
export type AgentPageSupport = Record<Exclude<AgentPageSection, 'config'>, boolean>

// What each ability has going on: a home conversation, work on its hands, a routine that runs it,
// a connection or a thread on a chat platform. It decides only where the page opens.
export type AgentPageActivity = Record<Standing, boolean>

export function agentPageSections(support: AgentPageSupport): AgentPageSection[] {
  return AGENT_PAGE_SECTIONS.filter((section) => section === 'config' || support[section])
}

// Where the page opens, and where it goes when the one picked is not there: the first ability with
// something going on, else its configuration.
export function agentPageSection(sections: readonly AgentPageSection[], picked: AgentPageSection | null, activity: AgentPageActivity): AgentPageSection {
  if (picked && sections.includes(picked)) return picked
  return STANDING.find((section) => sections.includes(section) && activity[section]) ?? 'config'
}
