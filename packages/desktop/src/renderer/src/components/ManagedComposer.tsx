import { useCallback, useRef } from 'react'
import { create } from 'zustand'
import { RpcError, type Conversation } from '@antumi/protocol'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft, useComposerDraft } from '../composer-drafts'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { currentShortcutLabel } from '../keyboard-shortcuts'
import { reasonText } from '../labels'
import type { ManagedInput } from '../managed-input'
import { usePreferences } from '../preferences'
import { useVoiceInput } from '../voice/use-voice-input'
import { sendsMessage, steersMessage } from './ChatComposer'
import { ChatAddMenu, ChatImageStrip, composerImageInput } from './ChatImages'
import { ChatOptionsBar, squadMemberModeSwitchable, type StateItem } from './ChatOptionsBar'
import { VoiceErrorNotice, VoiceInputButton, VoicePreviewBar } from './VoiceInputButton'

// Why the message did not go, in words for someone who still holds it.
function refusal(error: unknown): string {
  if (error instanceof RpcError && error.reason === 'delivery-uncertain') return t('ChatDelivery.uncertain')
  if (error instanceof RpcError && error.reason === 'chat-no-steer') return t('ManagedComposer.notTaken')
  if (error instanceof RpcError && error.reason) return reasonText(error.reason, error.message)
  return error instanceof Error ? error.message : String(error)
}

type PendingInput = { busy: boolean; uploading: number; failed: string | null }
const IDLE: PendingInput = { busy: false, uploading: 0, failed: null }
const usePendingInput = create<Record<string, PendingInput>>()(() => ({}))

function updateInput(id: string, update: (current: PendingInput) => Partial<PendingInput>) {
  const state = usePendingInput.getState()
  const current = state[id] ?? IDLE
  const next = { ...current, ...update(current) }
  if (next.busy || next.uploading || next.failed) usePendingInput.setState({ [id]: next })
  else if (state[id]) {
    const { [id]: _removed, ...remaining } = state
    usePendingInput.setState(remaining, true)
  }
}

// The one thing the user says to a member at work for another conversation: a message into the
// turn it runs, or, where its agent takes none, an interruption it goes on from with what they
// wrote. Either send key does it, as there is no other way for it to go. Refused (the turn just
// ended, say), the draft stays in the input with the reason under it.
export function ManagedComposer({ conversation, way, state = null }: { conversation: Conversation; way: ManagedInput; state?: StateItem | null }) {
  const { id } = conversation
  // A team member's mode is the user's to switch while it works (squad-member-mode-switch).
  const memberMode = useCore((s) => s.rpc?.features.includes('squad-member-mode-switch') ?? false) && squadMemberModeSwitchable(conversation)
  const draftKey = `managed:${id}`
  const { text, images } = useComposerDraft(draftKey)
  const { busy, uploading, failed } = usePendingInput((state) => state[id] ?? IDLE)
  const imagesSupported = useCore((state) => state.rpc?.features.includes('managed-steer-images') ?? false) && way === 'steer'
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const updateText = useCallback((next: string | ((current: string) => string)) => {
    const draft = composerDraft(draftKey)
    saveComposerDraft(draftKey, { ...draft, text: typeof next === 'function' ? next(draft.text) : next })
    updateInput(id, () => ({ failed: null }))
  }, [draftKey, id])
  const attached = composerImageInput(images, (update) => {
    const draft = composerDraft(draftKey)
    saveComposerDraft(draftKey, { ...draft, images: update(draft.images) })
  }, uploading, (update) => updateInput(id, (current) => ({ uploading: update(current.uploading) })))
  const voice = useVoiceInput({ textarea: inputRef, setText: updateText, disabled: busy, resetKey: id })
  const sendKey = currentShortcutLabel('send-message', usePreferences((state) => state.panelShortcuts))
  const hasImages = images.length > 0
  const imagesBlocked = hasImages && !imagesSupported
  const canSend = !busy && !voice.active && uploading === 0 && !imagesBlocked && Boolean(text.trim() || hasImages)
  const send = async () => {
    const { rpc } = useCore.getState()
    const pending = usePendingInput.getState()[id]
    if (!canSend || !rpc || pending?.busy || pending?.uploading) return
    updateInput(id, () => ({ busy: true, failed: null }))
    const sending = composerDraft(draftKey)
    const said = sending.text.trim()
    try {
      const { parentConversationId, agentCallId } = conversation
      if (way === 'redirect' && parentConversationId && agentCallId) await rpc.call('agentCalls.redirect', { id: parentConversationId, callId: agentCallId, note: said })
      else await rpc.call('conversations.send', {
        id, text: said, steer: true, ...(sending.images.length ? { images: sending.images.map((image) => image.id) } : {})
      })
      if (composerDraft(draftKey) === sending) saveComposerDraft(draftKey, EMPTY_DRAFT)
    } catch (error) {
      updateInput(id, () => ({ failed: refusal(error) }))
    } finally {
      updateInput(id, () => ({ busy: false }))
    }
  }
  return (
    <div className="chat-input-card managed-composer" data-way={way} data-working {...(imagesSupported && !busy ? attached.handlers : {})}>
      <ChatImageStrip images={images} uploading={uploading} onRemove={busy ? undefined : attached.remove} />
      <textarea
        ref={inputRef}
        className="chat-input"
        aria-label={t('ManagedComposer.messageToMember')}
        placeholder={t(way === 'redirect' ? 'ManagedComposer.redirectPlaceholder' : 'ManagedComposer.steerPlaceholder', { keys: sendKey ? `（${sendKey}）` : '' })}
        value={text}
        readOnly={busy}
        onChange={(event) => updateText(event.target.value)}
        onKeyDown={(event) => {
          if (voice.onKeyDown(event)) return
          if (!sendsMessage(event) && !steersMessage(event)) return
          event.preventDefault()
          void send()
        }}
      />
      <VoicePreviewBar voice={voice} />
      <VoiceErrorNotice voice={voice} />
      <div className="chat-options">
        {imagesSupported && <ChatAddMenu disabled={busy} onAdd={attached.add} />}
        {memberMode && <ChatOptionsBar conversation={conversation} state={state} permissionOnly />}
        <span className="chat-options-note managed-composer-note" role="status" data-failed={failed || imagesBlocked ? true : undefined}>
          {failed ?? t(busy && hasImages ? 'ChatDelivery.sending' : imagesBlocked ? 'ManagedComposer.imagesNeedSteer' : way === 'redirect' ? 'ManagedComposer.redirectHint' : 'ManagedComposer.steerHint')}
        </span>
        <span className="chat-dock-spacer" />
        <VoiceInputButton voice={voice} />
        <button type="button" className="button ghost chat-steer-button" disabled={!canSend} onClick={() => void send()}>{t(way === 'redirect' ? 'ManagedComposer.redirect' : 'ChatComposer.insertNow')}</button>
      </div>
    </div>
  )
}
