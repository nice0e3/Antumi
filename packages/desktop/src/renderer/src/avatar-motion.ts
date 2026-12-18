import type { AgentCall } from '@antumi/protocol'
import type { PinnedAgentState } from './pinned-agent-status'

// How a large agent face moves (data-avatar-motion, keyframes in styles.css): swaying at work,
// tilting its head while it waits on an answer, one hop as a run finishes before the user's eyes,
// greyed and sunk once it failed. Only on the agent cards and delegation cards; in the list, however large, the rings speak.
export type AvatarMotion = 'running' | 'awaiting' | 'done' | 'failed'

// An agent as a whole, as its pinned row rings it: that never draws a failure, so neither does
// this. `justFinished` is true for a moment after it stopped running while shown.
export function agentAvatarMotion(state: PinnedAgentState, justFinished: boolean): AvatarMotion | undefined {
  if (state !== 'idle') return state
  return justFinished ? 'done' : undefined
}

// A delegation, as its card reads it: a member asking its caller waits as one asking for approval
// does. `justFinished` is the card's own, true for a moment after the call closed while shown.
export function callAvatarMotion(call: Pick<AgentCall, 'state'>, asking: boolean, justFinished: boolean): AvatarMotion | undefined {
  if (call.state === 'awaiting' || asking) return 'awaiting'
  if (call.state === 'running' || call.state === 'starting') return 'running'
  if (call.state === 'failed') return 'failed'
  return call.state === 'completed' && justFinished ? 'done' : undefined
}
