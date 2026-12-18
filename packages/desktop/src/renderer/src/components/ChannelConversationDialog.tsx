import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Conversation } from '@antumi/protocol'
import { useOccludesBrowser } from '../browser-occlusion'
import { perform, useCore } from '../core-store'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { ChannelOrigin } from './ChannelOrigin'
import { ConversationChat } from './ConversationChat'
import { readOnlySurface } from './chat-surface'
import { CloseIcon } from './icons'
import './agent-channels.css'

// The whole of a conversation locked down for a chat platform's asker, read over the agent's page:
// core lists no such conversation, so it is fetched by id and shown with nothing to answer in it.
export function ChannelConversationDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [conversation, setConversation] = useState<Conversation | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    let live = true
    void perform((rpc) => rpc.call('conversations.get', { id: conversationId })).then((loaded) => {
      if (!live) return
      if (loaded) setConversation(loaded)
      else setError(useCore.getState().error ?? t('ChannelConversation.loadFailed'))
    })
    return () => { live = false }
  }, [conversationId])
  const surface = useMemo(() => (conversation ? readOnlySurface(conversation) : null), [conversation])
  const close = () => {
    dialog.current?.close()
    onClose()
  }
  return <dialog ref={dialog} className="modal channel-conversation-dialog" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); close() }}
    onClick={(event) => { if (event.target === event.currentTarget) close() }}>
    <header className="modal-header channel-conversation-header">
      <div className="channel-conversation-heading">
        <h2 id={titleId}>{conversation?.title ?? t('ChannelConversation.full')}</h2>
        {conversation && <p className="muted">
          {conversation.profile?.name ?? agentLabel(conversation.agent)}{' · '}<ChannelOrigin conversation={conversation} full />
        </p>}
      </div>
      <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button>
    </header>
    {error ? <p className="modal-error" role="alert">{error}</p>
      : conversation && surface ? <ConversationChat conversation={conversation} surface={surface} />
        : <p className="squad-block-hint muted">…</p>}
  </dialog>
}
