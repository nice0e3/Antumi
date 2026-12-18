import type { AgentProfile } from '@antumi/protocol'
import { agentHome, openAgentHome } from '../agent-home'
import { conversationGlyph, conversationState, timeAgo } from '../conversation-state'
import { useCore } from '../core-store'
import { useNow } from '../usage-format'
import './agent-work.css'

// The agent's home conversation as it stands, in its section of the agent's page: a row saying
// what it is doing, which opens it. Nothing while it has none; the section says so.
export function AgentHomeStatus({ profile }: { profile: AgentProfile }) {
  const now = useNow(60_000)
  const home = useCore((state) => { const current = state.agentProfiles[profile.id]; return current ? agentHome(current, state.conversations) : null })
  if (!home) return null
  const state = conversationState(home)
  return <div className="agent-work-group"><ul><li>
    <button type="button" className="agent-work-row" disabled={profile.archivedAt !== null} onClick={() => void openAgentHome(profile.id)}>
      <span className="agent-work-body">
        <span className="agent-work-title">{home.title}</span>
        {state.detail && <span className="agent-work-detail">{state.detail}</span>}
      </span>
      <span className="agent-work-state" data-waiting={conversationGlyph(home, false) === 'awaiting' || undefined}>{state.label}</span>
      <span className="agent-work-time">{timeAgo(home.updatedAt, now)}</span>
    </button>
  </li></ul></div>
}
