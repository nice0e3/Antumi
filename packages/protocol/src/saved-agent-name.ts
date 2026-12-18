import type { AgentProfile } from './agent-profile'

// A call's row names the agent it went to by what the call was given, its id. This reads it as the
// name the agent is saved under, where there is one: the id whole, or cut off after its start by a
// driver that shortened the line («fb17b355-…»). Anything else, an id that is not a saved agent's
// or names two, is left as it was.
export function savedAgentName(subject: string, agents: Iterable<Pick<AgentProfile, 'id' | 'name'>>): string {
  const start = subject.trim().replace(/(…|\.{3})$/, '').toLowerCase()
  if (!/^[0-9a-f][0-9a-f-]{7,}$/.test(start)) return subject
  const found = [...agents].filter((agent) => agent.id.toLowerCase().startsWith(start))
  return found.length === 1 && found[0]?.name ? found[0].name : subject
}
