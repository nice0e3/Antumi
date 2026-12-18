import type { Conversation, SquadRun } from '@antumi/protocol'

export type TurnStopDeps = {
  conversations: { get(id: string): Pick<Conversation, 'agentCallId' | 'parentConversationId'>; interrupt(id: string): Promise<void> }
  profiles?: { cancel(parentId: string, callId: string): Promise<unknown>; cancelForParent(id: string): Promise<void> }
  squads?: { roster(id: string): Pick<SquadRun, 'id' | 'leaderConversationId' | 'state'> | null; control(id: string, action: 'stop'): Promise<unknown> }
}

// Stops the turn a conversation runs together with the work it handed out: its agent calls, or the
// squad's run it leads. A call left going would start (one waiting for the turn to end) or come
// back to wake the agent. Whether stopping is the user taking over is for the caller to say.
// check: run again once the calls are cancelled, before the turn itself is stopped.
export async function stopTurn({ conversations, profiles, squads }: TurnStopDeps, id: string, check?: () => void): Promise<void> {
  const child = conversations.get(id)
  if (child.agentCallId && child.parentConversationId) { await profiles?.cancel(child.parentConversationId, child.agentCallId); return }
  await profiles?.cancelForParent(id)
  check?.()
  const run = squads?.roster(id)
  if (run?.leaderConversationId === id && run.state === 'running') await squads?.control(run.id, 'stop')
  else await conversations.interrupt(id)
}
