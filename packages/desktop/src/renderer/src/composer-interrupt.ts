import { RpcError, type Conversation, type RpcConnection } from '@antumi/protocol'
import { create } from 'zustand'
import { perform, showError, useCore } from './core-store'
import { reasonText } from './labels'
import { t } from './i18n'

const INTERRUPT_WAIT_MS = 5000
type Target = { rpc: RpcConnection; id: string; sessionId: string; interruptTurnKey: string }
type Attempt = { target: Target; phase: 'waiting' | 'offered' | 'stopping'; error: string | null }
const useAttempts = create<Record<string, Attempt>>()(() => ({}))

function matches(conversation: Conversation | undefined, target: Target): boolean {
  return conversation?.id === target.id && conversation.sessionId === target.sessionId &&
    !conversation.starting && !conversation.chat?.betweenTurns && conversation.chat?.interruptTurnKey === target.interruptTurnKey &&
    (conversation.chat.turn === 'running' || conversation.chat.turn === 'awaiting')
}

function visible(attempt: Attempt | undefined, conversation: Conversation): Attempt | null {
  return attempt && matches(conversation, attempt.target) ? attempt : null
}

export function interruptFeedback(conversation: Conversation): Attempt | null {
  return visible(useAttempts.getState()[conversation.id], conversation)
}

export function useInterruptFeedback(conversation: Conversation): Attempt | null {
  return useAttempts(state => visible(state[conversation.id], conversation))
}

function problem(error: unknown): string {
  return error instanceof RpcError && error.reason ? reasonText(error.reason, error.message) : error instanceof Error ? error.message : String(error)
}

function update(target: Target, phase: Attempt['phase'], error: string | null = null): void {
  useAttempts.setState({ [target.id]: { target, phase, error } })
}

// Installed once per interrupted turn, not per view: two panes and the Esc shortcut share a single attempt.
export async function interruptFromComposer(conversation: Conversation): Promise<void> {
  const { rpc, conversations } = useCore.getState()
  const { id, sessionId } = conversation
  const interruptTurnKey = conversation.chat?.interruptTurnKey
  if (!rpc?.features.includes('chat-interrupt-recovery') || conversation.starting || !sessionId || !interruptTurnKey) {
    await perform(client => client.call('conversations.interrupt', { id }))
    return
  }
  const target = { rpc, id, sessionId, interruptTurnKey }
  if (!matches(conversations[id], target) || interruptFeedback(conversation)) return
  update(target, 'waiting')
  const timer = setTimeout(() => {
    const attempt = useAttempts.getState()[id]
    if (attempt?.target === target) update(target, 'offered', attempt.error)
  }, INTERRUPT_WAIT_MS)
  const unsubscribe = useCore.subscribe(state => {
    if (rpc !== state.rpc || !matches(state.conversations[id], target)) clear()
  })
  function clear() {
    clearTimeout(timer)
    unsubscribe()
    if (useAttempts.getState()[id]?.target !== target) return
    const { [id]: _done, ...rest } = useAttempts.getState()
    useAttempts.setState(rest, true)
  }
  try {
    await rpc.call('conversations.interrupt', { id, sessionId, interruptTurnKey })
  } catch (error) {
    const attempt = useAttempts.getState()[id]
    if (attempt?.target !== target || attempt.phase === 'stopping' || attempt.error !== null) return
    update(target, attempt.phase, t('ChatComposer.interruptFailed', { error: problem(error) }))
  }
}

export async function forceInterruptedTurn(conversation: Conversation): Promise<void> {
  const attempt = interruptFeedback(conversation)
  if (attempt?.phase !== 'offered') return
  const target = attempt.target
  const { rpc, id, sessionId, interruptTurnKey } = target
  if (rpc !== useCore.getState().rpc || !matches(useCore.getState().conversations[id], target)) return
  update(target, 'stopping')
  try {
    // The conversation notification, not this RPC returning, retires the attempt and the working UI.
    await rpc.call('conversations.stopInterruptedTurn', { id, sessionId, interruptTurnKey })
  } catch (error) {
    const message = t('ChatComposer.forceStopFailed', { error: problem(error) })
    if (useAttempts.getState()[id]?.target === target) update(target, 'offered', message)
    else {
      // The turn may be over while its process is still running. Report the failed explicit stop
      // without re-arming the old turn, or surfacing it against a replacement agent or core.
      const state = useCore.getState()
      if (state.rpc === rpc && state.conversations[id]?.sessionId === sessionId) showError(message)
    }
  }
}
