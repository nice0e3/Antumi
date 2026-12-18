import { useShortcutHint } from '../keyboard-shortcuts'
import { t } from '../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Conversation } from '@antumi/protocol'
import { perform, useCore } from '../core-store'
import { ensureHelper, helperDraftKey, helperModel, helperProvider, useHelper } from '../helper-conversations'
import { keepInitialMessage, sendInitialMessage } from '../initial-messages'
import { useChat } from '../chat-state'
import { composeMessage, readQuotes, removeQuote, replaceQuotes, setQuoteNote, setQuotes, useQuotes } from '../chat-quotes'
import { QuoteCards } from './ChatQuoteCards'
import { usePreferences } from '../preferences'
import { useChatTypeface } from '../chat-typeface'
import { confirmQuota } from './AgentQuota'
import { ConversationChat } from './ConversationChat'
import { conversationSurface } from './chat-surface'
import { AgentRoutePicker } from './AgentRoutePicker'
import { HelperModePicker, helperMode, helperModes, useHelperCatalog } from './HelperModelPicker'
import { sendsMessage } from './ChatComposer'
import { EnterIcon } from './icons'
import { composerDraft, saveComposerDraft, EMPTY_DRAFT } from '../composer-drafts'
import { askConfirm } from '../confirm-dialog'
import { useVoiceInput } from '../voice/use-voice-input'
import { VoiceErrorNotice, VoiceInputButton, VoicePreviewBar } from './VoiceInputButton'

function HelperDraft({ parent }: { parent: Conversation }) {
  const sendLabel = useShortcutHint('send-message', t('ChatComposer.send'))
  const draftKey = helperDraftKey(parent.id)
  const [text, setText] = useState(() => composerDraft(draftKey).text)
  const quotes = useQuotes(draftKey)
  const contextSupported = useCore((state) => state.rpc?.features.includes('helper-context') ?? false)
  const withContext = usePreferences((state) => state.helperContext)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [choice, setChoice] = useState<{ model: string | null; effort: string | null } | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const updateText = useCallback((next: string | ((current: string) => string)) => {
    setText((current) => {
      const value = typeof next === 'function' ? next(current) : next
      saveComposerDraft(draftKey, { ...EMPTY_DRAFT, text: value })
      return value
    })
  }, [draftKey])
  const voice = useVoiceInput({ textarea: inputRef, setText: updateText, disabled: busy, resetKey: parent.id })
  const rpc = useCore((state) => state.rpc)
  const catalog = useHelperCatalog(parent.agent, helperProvider(parent))
  // The small model picked for the agent's own jobs means nothing on a provider.
  const preference = usePreferences((state) => state.quickModels[parent.agent])
  const fallbackModel = (helperProvider(parent) ? null : preference) || helperModel(parent, catalog ?? null)
  const model = choice?.model ?? fallbackModel
  const effort = choice?.effort ?? null
  const offered = helperModes(parent.agent, catalog, model)
  const permissionMode = helperMode(offered, picked)
  const empty = !text.trim() && quotes.length === 0
  const send = async () => {
    if (busy || voice.active || empty || !rpc || catalog === undefined || !await confirmQuota(parent.agent, model)) return
    setBusy(true)
    // Taken out first: once the helper exists, what the draft still quotes moves to its input.
    const sent = quotes
    replaceQuotes(draftKey, [])
    const helper = await ensureHelper(parent, { model, effort, permissionMode, context: contextSupported && withContext })
    if (helper) {
      keepInitialMessage(helper.id, sent.length ? composeMessage(sent, text) : text.trim(), [])
      saveComposerDraft(draftKey, EMPTY_DRAFT)
      void sendInitialMessage(helper.id, rpc)
    } else replaceQuotes(draftKey, sent)
    setBusy(false)
  }
  const typeface = useChatTypeface()
  return <div className="helper-draft chat-view" data-variant="compact" {...typeface}>
    <p className="helper-empty muted">{t('HelperPanel.askASmallModelAboutSelectedContentOr')}</p>
    <div className="chat-dock"><div className="chat-input-card">
      {quotes.length > 0 && <QuoteCards quotes={quotes} onNote={(id, note) => setQuoteNote(draftKey, id, note)} onRemove={(id) => removeQuote(draftKey, id)} onDone={() => inputRef.current?.focus()} />}
      <textarea ref={inputRef} className="chat-input" aria-label={t('ChatContextMenu.askHelper')} placeholder={t('ChatComposer.askHelper')} autoFocus value={text} disabled={busy} onChange={(event) => updateText(event.target.value)} onKeyDown={(event) => { if (voice.onKeyDown(event)) return; if (sendsMessage(event)) { event.preventDefault(); void send() } }} />
      <VoicePreviewBar voice={voice} />
      <VoiceErrorNotice voice={voice} />
      <div className="chat-options">
        {catalog !== undefined && <HelperModePicker agent={parent.agent} offered={offered} mode={permissionMode} disabled={busy} onMode={setPicked} />}
        {contextSupported && <label className="helper-context-toggle" data-tooltip={t('HelperPanel.withContextHint')}>
          <input type="checkbox" checked={withContext} disabled={busy} onChange={(event) => usePreferences.setState({ helperContext: event.target.checked })} />
          {t('HelperPanel.withContext')}
        </label>}
        <span className="chat-dock-spacer" />
        {/* The helper runs where its parent does: the provider shows, locked, and an unpicked model is the helper's own. */}
        <AgentRoutePicker agent={parent.agent} catalog={catalog} choice={{ model: choice?.model ?? undefined, effort: effort ?? undefined }} defaultSelection={fallbackModel ? { model: fallbackModel } : undefined}
          modelProvider={helperProvider(parent) ?? null} onProvider={() => {}} providerLocked remember={false} align="end" placement="above" disabled={busy}
          onChange={(next) => setChoice({ model: next.model ?? null, effort: next.effort ?? null })} />
        <VoiceInputButton voice={voice} />
        <button type="button" className="chat-input-button" data-tooltip-side="top-end" aria-label={sendLabel} data-tooltip={busy ? t('HelperPanel.startingHelper') : sendLabel} disabled={busy || voice.active || empty || catalog === undefined} onClick={() => void send()}>
          <EnterIcon />
        </button>
      </div>
    </div></div>
  </div>
}

export function HelperPanel({ parent }: { parent: Conversation }) {
  const helper = useHelper(parent.id)
  const [busy, setBusy] = useState(false)
  const quotes = useQuotes(helper?.id ?? helperDraftKey(parent.id))
  const page = useChat((state) => helper ? state[helper.id] : undefined)
  // What was quoted to the draft before the helper was known here goes on to the helper.
  useEffect(() => {
    if (!helper) return
    const drafted = readQuotes(helperDraftKey(parent.id))
    if (!drafted.length) return
    replaceQuotes(helper.id, [...readQuotes(helper.id), ...drafted])
    setQuotes(helperDraftKey(parent.id), [])
  }, [helper?.id, parent.id])
  const reset = async () => {
    if (!helper || busy) return
    const hasContent = Boolean(quotes.length || composerDraft(helper.id).text.trim() || helper.sessionId || helper.lastExit || helper.starting || page?.items.some((item) => item.kind === 'user'))
    if (hasContent && !await askConfirm({ message: t('HelperPanel.clearHelperHistoryAndStartANewConversation'), confirm: t('ConfirmDialog.clearAndRestart'), danger: true })) return
    setBusy(true)
    const deleted = await perform((rpc) => rpc.call('conversations.delete', { id: helper.id }))
    if (deleted) {
      setQuotes(helper.id, [])
      saveComposerDraft(helper.id, EMPTY_DRAFT)
      saveComposerDraft(helperDraftKey(parent.id), EMPTY_DRAFT)
    }
    setBusy(false)
  }
  const base = helper ? conversationSurface(helper) : null
  return <section className="helper-panel" data-parent-id={parent.id} aria-label={t('HelperPanel.helper')}>
    <header className="helper-header"><button type="button" className="button ghost" disabled={!helper || busy} onClick={() => void reset()}>{t('HelperPanel.newConversation')}</button></header>
    {helper && base ? <ConversationChat key={helper.id} conversation={helper} variant="compact" surface={{ ...base, fork: null, handoff: null, changes: null, showPlan: () => {}, showBrowser: () => {}, showChanges: () => {}, showFileChange: () => {}, inProject: () => false }} /> : <HelperDraft key={parent.id} parent={parent} />}
  </section>
}
