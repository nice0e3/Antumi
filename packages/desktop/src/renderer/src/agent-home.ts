import { isHome, type AgentProfile, type Conversation } from '@antumi/protocol'
import { askConfirm } from './confirm-dialog'
import { perform, selectConversation, useCore } from './core-store'
import { t } from './i18n'

export function useAgentHomeSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-home') ?? false)
}

// The agent's home conversation, where this window has it and it is one still: core opens another
// once it was archived, or the agent changed what it runs on (isHome).
export function agentHome(profile: AgentProfile, conversations: Readonly<Record<string, Conversation>>): Conversation | null {
  const conversation = profile.homeConversationId ? conversations[profile.homeConversationId] : undefined
  return conversation && isHome(conversation, profile) ? conversation : null
}

// Brings it to the front: the one known here, else the one core has, or opens now.
export async function openAgentHome(id: string): Promise<void> {
  const state = useCore.getState()
  const profile = state.agentProfiles[id]
  if (!profile || profile.archivedAt !== null) return
  const known = agentHome(profile, state.conversations)
  if (known) {
    selectConversation(known.id)
    return
  }
  const home = await perform((rpc) => rpc.call('agentProfiles.openHome', { id }))
  if (home) show(id, home)
}

// Puts the one it has away and opens another, once the user says so: what was said there is no
// longer before the agent, though its memory is.
export async function resetAgentHome(id: string): Promise<void> {
  const profile = useCore.getState().agentProfiles[id]
  if (!profile || profile.archivedAt !== null) return
  if (!await askConfirm({ message: t('AgentHome.resetConfirm', { name: profile.name }), confirm: t('AgentHome.reset') })) return
  const home = await perform((rpc) => rpc.call('agentProfiles.resetHome', { id }))
  if (home) show(id, home)
}

// Core tells of both in its own time; the window goes there now.
function show(id: string, home: Conversation): void {
  useCore.setState((state) => {
    const profile = state.agentProfiles[id]
    return {
      conversations: { ...state.conversations, [home.id]: home },
      agentProfiles: profile ? { ...state.agentProfiles, [id]: { ...profile, homeConversationId: home.id } } : state.agentProfiles
    }
  })
  selectConversation(home.id)
}
