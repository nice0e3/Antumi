import { agentCallOpen, narrowerThanCaller, type AgentCall, type AgentCallModeSource, type Conversation } from '@antumi/protocol'
import { useAgentCalls } from './agent-calls'
import { modeLabel } from './components/ChatOptionsBar'
import { t } from './i18n'

function sourceText(source: AgentCallModeSource): string {
  switch (source) {
    case 'agent': return t('AgentProfiles.callModeFromAgent')
    case 'picked': return t('AgentProfiles.callModeFromPicked')
    case 'caller': return t('AgentProfiles.callModeFromCaller')
    case 'fenced': return t('AgentProfiles.callModeFromFence')
  }
}

// The mode a member works in and where it came from; an older core's call says only the mode.
// member: its own conversation, whose mode is the one it runs in where a switch to the call's was
// refused (bypass without leave), which then waits for its next start. narrower: an open member
// works in less than its caller does now, so asks the user more.
export function callModeText(call: AgentCall, caller: Conversation, member?: Conversation): { text: string; narrower: boolean } {
  const running = agentCallOpen(call) ? member?.chatOptions?.permissionMode ?? call.permissionMode : call.permissionMode
  const mode = modeLabel(call.profile.agent, running)
  const shown = call.modeSource ? `${mode} · ${sourceText(call.modeSource)}` : mode
  return {
    text: running === call.permissionMode ? shown : `${shown}${t('AgentProfiles.callModeNextStart', { mode: modeLabel(call.profile.agent, call.permissionMode) })}`,
    narrower: agentCallOpen(call) && narrowerThanCaller(running, caller.chatOptions?.permissionMode)
  }
}

// What an approval card of a delegated member says in place of switching the mode below its
// composer, which a member has none of: what mode it runs in and what changes it. Null for any
// other conversation.
export function useMemberModeHint(conversation: Conversation | undefined): string | null {
  const parentId = conversation?.agentCallId ? conversation.parentConversationId ?? null : null
  const { calls } = useAgentCalls(parentId)
  if (!conversation || !parentId) return null
  const call = calls?.find((each) => each.id === conversation.agentCallId)
  const running = conversation.chatOptions?.permissionMode ?? call?.permissionMode
  const mode = running ? modeLabel(conversation.agent, running) : t('AgentProfiles.callModeUnknown')
  switch (call?.modeSource) {
    case 'caller': return t('ChatRequestCards.memberModeFollowsCaller', { mode })
    case 'picked': return t('ChatRequestCards.memberModePicked', { mode })
    case 'agent': return t('ChatRequestCards.memberModeFromAgent', { mode })
    case 'fenced': return t('ChatRequestCards.memberModeFenced', { mode })
    default: return t('ChatRequestCards.memberModeFixed', { mode })
  }
}
