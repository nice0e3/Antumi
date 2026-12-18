import { agentDescriptor } from './agents'
import type { AgentKind } from './agent'

export type ChannelProfileBlocker = 'agent-no-lockdown' | 'agent-unattended-unsupported'

type Answering = { agent: AgentKind; capability?: 'readOnly' | 'develop' }

// Whether an agent may answer from a connection on the agent kind it runs on, asked when the agent
// or the connection is saved and as a thread starts. open: what the user chose for that connection
// (ChannelFields.open). One open runs as a routine's run of the agent does (routineProfileRun), so
// it needs what that needs: an agent kind that works with nobody watching; one that only reads is
// told so, whatever its kind. One kept locked down needs a kind that can be.
export function checkChannelProfile(profile: Answering, open: boolean): ChannelProfileBlocker | null {
  const { capabilities } = agentDescriptor(profile.agent)
  if (!open) return capabilities.lockdown ? null : 'agent-no-lockdown'
  return capabilities.unattended ? null : 'agent-unattended-unsupported'
}

// What keeps an agent from answering on the connections it has, each as it is set (the first
// that fails), or, with none yet, from answering on a chat platform either way: then the reason a
// locked one would give, as the one connections start as.
export function checkChannelConnections(profile: Answering, opens: readonly boolean[]): ChannelProfileBlocker | null {
  if (opens.length === 0) return checkChannelProfile(profile, true) && checkChannelProfile(profile, false)
  for (const open of opens) {
    const unfit = checkChannelProfile(profile, open)
    if (unfit) return unfit
  }
  return null
}
