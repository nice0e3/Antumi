import { appendComposerInsertion, useComposerInsertions } from '../composer-insertions'
import { beginQueuedEdit, queueEditConnection, recoverQueuedEdit, recoverQueuedEdits } from '../queued-message-edits'
import { useComposerCommandRuns } from '../composer-command-runs'
import { mergeComposerImages } from '../browser-context'
import { getLocale, t, tr } from '../i18n'
import { HelperStartOptions } from './HelperModelPicker'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { EditorView } from '@codemirror/view'
import { hasReadOnlyFence, chatReferencesIn, chatReferencesFor, hasLeadingChatReference, commandOf, type ChatReference, agentDescriptor, canReuseConversation, channelPlatform, isLocked, type ChatImage, type ChatItem, type ChatQueued, type Conversation, type SavedChatCommand } from '@antumi/protocol'
import { perform, useChatImagesSupported, useChatOptionsSupported, useCore, useFileMentionsSupported, usePastedTextSupported, useScheduleImagesSupported, useSchedulesSupported } from '../core-store'
import { useComposerFiles } from '../composer-files'
import { useComposerHistory } from '../composer-history'
import { agentEntries, antumiEntries, commandQuery, expandPrompt, isAgentCommand, takesArguments, typedRunCommand } from '../chat-commands'
import { commandArgs, runPluginCommand } from '../plugin-command-run'
import { useAgentCommands } from '../agent-command-catalog'
import { composeMessage, parseQuotes, readQuotes, removeQuote, replaceQuotes, setQuoteNote, setQuotes, useQuotes, type ChatQuote } from '../chat-quotes'
import { takeDraft } from '../chat-drafts'
import { endMessageEdit, messageEditOf, setMessageEditSubmitting, setRestoreFiles, useMessageEdit, type MessageEdit } from '../message-edits'
import { messageReferences, shiftMentions, readMentionedText, writeMentionedText } from '../chat-mentions'
import { saidText, useChat, usePlans } from '../chat-state'
import { QuoteCards } from './ChatQuoteCards'
import { agentLabel } from '../labels'
import { currentShortcutLabel, isShortcut, recordingShortcut, useShortcutLabel } from '../keyboard-shortcuts'
import { usePreferences } from '../preferences'
import { workingPlaceholder } from '../composer-placeholder'
import { forceInterruptedTurn, interruptFromComposer, useInterruptFeedback } from '../composer-interrupt'
import { focusChatInput } from '../helper-conversations'
import { useChatSurface } from './chat-surface'
import { ChatAddMenu, ChatImageStrip, useComposerImages } from './ChatImages'
import { useChatCommandMenu } from './ChatCommandMenu'
import { useChatMentionMenu } from './ChatMentionMenu'
import { MentionField, useMentionedText } from './ChatMentionField'
import { ChatOptionsBar, switchesProvider, type RepairPermission } from './ChatOptionsBar'
import { RouteBadge } from './RouteBadge'
import { HandoffAgentPicker, HandoffModePicker, HandoffModelPicker, HandoffProviderPicker, useComposerHandoff } from './ChatHandoff'
import { ArrowUpIcon, ArrowDownIcon, ChevronDownIcon, ClockIcon, CloseIcon, EnterIcon, PencilIcon, StopIcon } from './icons'
import { SchedulePicker } from './SchedulePicker'
import { createSchedule } from '../schedules'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft, useQueuedEdits, type ComposerDraft } from '../composer-drafts'
import { useOccludesBrowser } from '../browser-occlusion'
import { sendWayKeys, sendWays, type SendWay } from '../chat-send-ways'
import { sendToNewConversation, useReuseConversationSupported } from './ConversationActions'
import { useInitialMessages } from '../initial-messages'
import { usePermissionSwitching } from '../permission-switching'
import { keepChatDelivery, NO_DELIVERIES, useChatDeliveries, withQueuedDeliveries } from '../chat-deliveries'
import { sendChatDelivery } from '../chat-delivery-send'
import { useVoiceInput } from '../voice/use-voice-input'
import { VoiceErrorNotice, VoiceInputButton, VoicePreviewBar } from './VoiceInputButton'

export function sendsMessage(event: KeyboardEvent<HTMLElement>): boolean {
  return !event.repeat && isShortcut('send-message', event.nativeEvent)
}

export function sendsToNewConversation(event: KeyboardEvent<HTMLElement>): boolean {
  return !event.repeat && isShortcut('send-new-conversation', event.nativeEvent)
}

export function steersMessage(event: KeyboardEvent<HTMLElement>): boolean {
  return !event.repeat && isShortcut('steer-message', event.nativeEvent)
}

// What Mod+Enter does in the composer: interrupt-and-send or steer while working, and plain send
// when idle or editing a previous message.
export function steerShortcutMode({ working, editing, canInterruptSend }: {
  working: boolean
  editing: boolean
  canInterruptSend: boolean
}): 'send' | 'steer' | 'interrupt-send' {
  if (canInterruptSend) return 'interrupt-send'
  if (working && !editing) return 'steer'
  return 'send'
}

function takesSuggestion(event: KeyboardEvent<HTMLElement>): boolean {
  return !event.repeat && isShortcut('accept-suggestion', event.nativeEvent)
}

// Images from two sources in order, each once.
export function mergeImages(first: readonly ChatImage[], second: readonly ChatImage[]): ChatImage[] {
  const known = new Set(first.map((image) => image.id))
  return [...first, ...second.filter((image) => !known.has(image.id))]
}

type StateItem = Extract<ChatItem, { kind: 'state' }>

// A waiting message as its row reads it: what the user wrote, and how many passages it quotes.
export function queuedText(entry: Pick<ChatQueued, 'text' | 'references'>): string {
  const { quotes, body } = parseQuotes(readMentionedText(entry.text, entry.references).text)
  const quoted = quotes.length ? t('ChatComposer.quotes', { value1: quotes.length }) : ''
  return `${quoted}${body}` || t('ChatComposer.imagesOnly')
}

// Sends what the input holds later, unattended: once its time comes and the agent has quota again.
// An empty input schedules carrying out the plan the chat has; with no plan, it schedules nothing.
function ScheduleSendButton({ conversationId, text, references, quotes, images, disabledReason, onScheduled }: {
  conversationId: string
  // What the input holds, which the picker starts from and lets the user change there.
  text: string
  references: ChatReference[]
  quotes: readonly ChatQuote[]
  // The pictures in the input, by their names in core's attachment store, which keeps them.
  images: readonly string[]
  disabledReason: string | null
  onScheduled: () => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const planned = usePlans(conversationId).length > 0
  const close = useCallback(() => setOpen(false), [])
  const toggle = () => {
    if (!open) setDraft(text)
    setOpen(!open)
  }
  const extras = [images.length ? t('ChatComposer.images', { value1: images.length }) : null, quotes.length ? t('ChatComposer.quotes_242', { value1: quotes.length }) : null].filter(Boolean)
  return (
    <span className="menu-anchor chat-schedule-anchor">
      <button
        type="button"
        className="tool-button chat-schedule-button"
        aria-label={t('ChatComposer.scheduleMessage')}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabledReason !== null}
        data-tooltip={disabledReason ?? t('ChatComposer.scheduleSendWhenQuotaResetsOrAtA')}
        data-tooltip-side="top-end"
        onClick={toggle}
      >
        <ClockIcon />
      </button>
      {open && (
        <SchedulePicker
          title={t('ChatComposer.scheduleMessage')}
          align="end"
          empty={!planned && draft.trim() === '' && quotes.length === 0 && images.length === 0}
          onSchedule={async (notBefore) => {
            const message = composeMessage(quotes, draft)
            const run = await createSchedule({ kind: 'conversation', conversationId, text: message.trim(), references: chatReferencesFor(draft, message.trim(), shiftMentions(references, text, draft, null)), ...(images.length ? { images: [...images] } : {}) }, notBefore)
            if (run) onScheduled()
            return run !== null
          }}
          onClose={close}
        >
          {/* The message itself, written or changed here; empty, the agent carries out the chat's plan. */}
          <textarea
            className="input schedule-message"
            rows={3}
            value={draft}
            aria-label={t('ChatComposer.instructionsToSendToAgentWhenDue')}
            placeholder={planned ? t('ChatComposer.instructionsWhenDueLeaveEmptyToImplementThe') : t('ChatComposer.messageToSendWhenDue')}
            onChange={(event) => setDraft(event.target.value)}
          />
          {extras.length > 0 && (
            <div className="schedule-extras">
              {extras.map((extra) => <span key={extra} className="schedule-extra">{tr('ChatComposer.attach', { extra: extra })}</span>)}
            </div>
          )}
        </SchedulePicker>
      )}
    </span>
  )
}

// The messages waiting above the input, in the order they will go: one per turn as each ends. A
// failed turn holds them; the first is released from the header, any of them from its row. Each
// can be edited back into the input, dropped, or, where the agent takes it, put into the running
// turn at once.
// now: how a waiting message goes at once, into the running turn or after stopping it; null: it waits.
type SendNow = 'steer' | 'interrupt' | null

function QueuedRow({ entry, index, count, pending, now, onMove, onEdit, onRelease, onNow, onCancel }: {
  entry: ChatQueued
  index: number
  count?: number
  // Still on its way to core, which knows no ref to act on yet.
  pending?: boolean
  onMove?: (ref: string, direction: 'up' | 'down') => void
  now: SendNow
  onEdit?: (entry: ChatQueued) => void
  onRelease: (ref: string) => void
  onNow: (ref: string) => void
  onCancel: (ref: string) => void
}) {
  return (
    <>
      {index >= 0 && <span className="chat-queued-index">{index + 1}.</span>}
      <span className="chat-queued-text" title={readMentionedText(entry.text, entry.references).text}>{queuedText(entry)}</span>
      {entry.images.length > 0 && <span className="chat-queued-images">{tr('ChatComposer.images', { value1: entry.images.length })}</span>}
      {!pending && <span className="chat-queued-actions">
        {onMove && count !== undefined && count > 1 && <>
          <button type="button" className="chat-queued-action" disabled={index === 0} aria-label={t('ChatComposer.moveUp')} data-tooltip={t('ChatComposer.moveUp')} data-tooltip-side="top-end" onClick={() => onMove(entry.ref, 'up')}><ArrowUpIcon /></button>
          <button type="button" className="chat-queued-action" disabled={index === count - 1} aria-label={t('ChatComposer.moveDown')} data-tooltip={t('ChatComposer.moveDown')} data-tooltip-side="top-end" onClick={() => onMove(entry.ref, 'down')}><ArrowDownIcon /></button>
        </>}
        {entry.held && index > 0 && (
          <button type="button" className="chat-queued-action" aria-label={t('ChatComposer.sendThisMessage')} data-tooltip={t('ChatComposer.sendThisMessage')} data-tooltip-side="top-end" onClick={() => onRelease(entry.ref)}><EnterIcon /></button>
        )}
        {now && (
          <button type="button" className="chat-queued-action" aria-label={t(now === 'steer' ? 'ChatComposer.insertIntoTheCurrentTurnImmediately' : 'ChatComposer.interruptAndSendQueued')} data-tooltip={t(now === 'steer' ? 'ChatComposer.insertNow' : 'ChatComposer.interruptAndSend')} data-tooltip-side="top-end" onClick={() => onNow(entry.ref)}><EnterIcon /></button>
        )}
        {onEdit && entry.ref && <button type="button" className="chat-queued-action" aria-label={t('ChatComposer.editInComposer')} data-tooltip={t('chatTools.edit')} data-tooltip-side="top-end" onClick={() => onEdit(entry)}><PencilIcon /></button>}
        <button type="button" className="chat-queued-action" aria-label={t('ChatCommandSettings.delete')} data-tooltip={t('ChatCommandSettings.delete')} data-tooltip-side="top-end" onClick={() => onCancel(entry.ref)}><CloseIcon /></button>
      </span>}
    </>
  )
}

// The messages waiting to go, at the top of the dock. One shows as it is; several fold to a line
// saying how many and which goes next, opening on a click. A failed turn holds them; the first is
// released from the header, any other from its row. Each can be edited back into the input,
// dropped, or, where the agent takes it, put into the running turn at once.
function QueuedList({ queue, pending, held, now, ...actions }: {
  queue: readonly ChatQueued[]
  pending: ReadonlySet<string>
  onMove?: (ref: string, direction: 'up' | 'down') => void
  held: boolean
  now: SendNow
  onEdit?: (entry: ChatQueued) => void
  onRelease: (ref: string) => void
  onNow: (ref: string) => void
  onCancel: (ref: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [first] = queue
  if (first && queue.length === 1) {
    return (
      <div className="chat-queue chat-queue-one chat-queued" data-held={held || undefined}>
        <span className="chat-queue-label">{held ? t('ChatComposer.previousTurnUnfinishedNotSent') : t('ChatComposer.sendAfterThisTurn')}</span>
        <QueuedRow entry={first} index={-1} pending={pending.has(first.ref)} now={now} {...actions} />
      </div>
    )
  }
  return (
    <div className="chat-queue" data-held={held || undefined}>
      <div className="chat-queue-head">
        <button type="button" className="chat-queue-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="chat-queue-label">{held ? t('ChatComposer.unsentMessages', { value1: queue.length }) : t('ChatComposer.queuedMessages', { value1: queue.length })}</span>
          {!open && first && <span className="chat-queue-next">{tr('ChatComposer.next', { value1: <span>{queuedText(first)}</span> })}</span>}
          <span className="chat-tool-chevron" aria-hidden="true"><ChevronDownIcon /></span>
        </button>
        {held && first && <button type="button" className="link-button" onClick={() => actions.onRelease(first.ref)}>{t('ChatComposer.resumeSendingTheFirstMessage')}</button>}
      </div>
      {open && (
        <ol className="chat-queue-list">
          {queue.map((entry, index) => (
            <li key={entry.ref} className="chat-queued" data-held={entry.held || undefined}>
              <QueuedRow entry={entry} index={index} count={queue.length} pending={pending.has(entry.ref)} now={now} {...actions} />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

// Over the input while one of the user's messages is edited where it is: what sending it does, the
// files the agent could put back, and the way out.
function EditingBanner({ conversationId, editing, onCancel }: { conversationId: string; editing: MessageEdit; onCancel: () => void }) {
  const { preview } = editing
  const detail = !preview?.canRewind ? '' : preview.files.length === 0 ? t('ChatComposer.restoreFilesNothing')
    : t('ChatComposer.restoreFilesPreview', { count: preview.files.length, insertions: preview.insertions, deletions: preview.deletions })
  return (
    <div className="chat-queue chat-queue-one chat-editing">
      <span className="chat-queue-label">{t('ChatComposer.editingMessage')}</span>
      {editing.files && (
        <label className="chat-editing-files" title={[...(preview?.files ?? []), t('ChatComposer.restoreFilesHint')].join('\n')}>
          <input type="checkbox" checked={editing.restoreFiles} disabled={editing.submitting} onChange={(event) => setRestoreFiles(conversationId, event.target.checked)} />
          {t('ChatComposer.restoreFiles')}{detail}
        </label>
      )}
      <button type="button" className="link-button" disabled={editing.submitting} onClick={onCancel}>{t('ChatComposer.cancelEdit')}</button>
    </div>
  )
}

type SendRow = { way: SendWay; label: string; disabled: boolean; run: () => void }

// Over send (or stop): every way the input can go now, each with its keys, as Claude's desktop app
// shows them. A row also does what it names, for whoever reaches for the pointer.
function SendCard({ rows, note, children }: { rows: readonly SendRow[]; note: string | null; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const later = (next: boolean, delay: number) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(next), delay)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <span
      className="chat-send-anchor"
      // As slow to come as a tooltip; a moment to go, so the pointer can cross to the card.
      onPointerEnter={() => later(true, open ? 0 : 300)}
      onPointerLeave={() => later(false, 120)}
      onClickCapture={() => later(false, 0)}
    >
      {children}
      {open && <SendCardRows rows={rows} note={note} />}
    </span>
  )
}

function SendCardRows({ rows, note }: { rows: readonly SendRow[]; note: string | null }) {
  const shortcuts = usePreferences((state) => state.panelShortcuts)
  useOccludesBrowser()
  return (
    <div className="chat-send-card" role="group" aria-label={t('ChatComposer.waysToSend')}>
      {note && <div className="chat-send-card-note">{note}</div>}
      {rows.map((row) => (
        <button key={row.way} type="button" className="chat-send-card-row" disabled={row.disabled} onClick={row.run}>
          <span>{row.label}</span>
          <span className="chat-send-card-keys">{sendWayKeys(row.way, shortcuts).map((key) => <kbd key={key}>{key}</kbd>)}</span>
        </button>
      ))}
    </div>
  )
}

type ComposerProps = { conversation: Conversation; state: StateItem | null; onSendNow: () => void; compact?: boolean; dockHidden?: boolean; repairPermission?: RepairPermission }
type ComposerInput = ReturnType<typeof useMentionedText> & {
  attached: ReturnType<typeof useComposerImages>
  quotes: readonly ChatQuote[]
  onQuoteNote: (id: string, note: string) => void
  onRemoveQuote: (id: string) => void
}

export function ChatComposer(props: ComposerProps) {
  return <ConversationComposer key={props.conversation.id} {...props} />
}

// The ordinary draft stays live while the editor shows a historical message. Insertions and
// uploads started in the ordinary draft still belong to it.
function ConversationComposer(props: ComposerProps) {
  const { id } = props.conversation
  const [draft] = useState(() => composerDraft(id))
  const input = useMentionedText(draft)
  const attached = useComposerImages(draft.images)
  const quotes = useQuotes(id)
  const restoredDraft = useRef<ComposerDraft | null>(null)
  useComposerInsertions(id, (insertion) => {
    if (insertion.draft) {
      restoredDraft.current = insertion.draft
      input.setValue(insertion.draft)
      attached.setImages([...insertion.draft.images])
      replaceQuotes(id, insertion.draft.quotes ?? [])
    } else {
      input.setValue((current) => appendComposerInsertion(current, insertion))
      attached.setImages((current) => mergeComposerImages(current, insertion.images))
    }
  })
  useLayoutEffect(() => {
    if (restoredDraft.current && input.value !== restoredDraft.current) return
    restoredDraft.current = null
    saveComposerDraft(id, { ...input.value, images: attached.images, quotes })
  }, [id, input.value, attached.images, quotes])
  const editing = useMessageEdit(id)
  const queueEditRpc = useCore((state) => queueEditConnection(state.rpc))
  useEffect(() => {
    if (queueEditRpc && !editing) recoverQueuedEdits(id)
  }, [id, queueEditRpc, editing])
  // A fork leaves the message it stopped before in the new conversation's input.
  useEffect(() => {
    const offered = takeDraft(id)
    if (!offered) return
    const { quotes: quoted, body } = parseQuotes(saidText(offered.text))
    input.setValue(readMentionedText(body, chatReferencesIn(offered.text, body, offered.references)))
    if (quoted.length > 0) setQuotes(id, quoted)
    attached.setImages([...offered.images])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  return <>
    {editing && <HistoryComposer {...props} editing={editing} />}
    <ComposerBody {...props} hidden={Boolean(editing)} input={{
      ...input, attached, quotes,
      onQuoteNote: (quoteId, note) => setQuoteNote(id, quoteId, note),
      onRemoveQuote: (quoteId) => removeQuote(id, quoteId)
    }} />
  </>
}

function HistoryComposer({ editing, ...props }: ComposerProps & { editing: MessageEdit }) {
  const input = useMentionedText(editing.draft.current)
  const attached = useComposerImages(editing.draft.current.images)
  const [quotes, setHistoryQuotes] = useState<readonly ChatQuote[]>(() => editing.draft.current.quotes ?? [])
  useLayoutEffect(() => {
    editing.draft.current = { ...input.value, images: attached.images, quotes }
  }, [editing.draft, input.value, attached.images, quotes])
  return <ComposerBody {...props} editing={editing} input={{
    ...input, attached, quotes,
    onQuoteNote: (id, note) => setHistoryQuotes((current) => current.map((quote) => quote.id === id ? { ...quote, note } : quote)),
    onRemoveQuote: (id) => setHistoryQuotes((current) => current.filter((quote) => quote.id !== id))
  }} />
}

// Enter sends when idle and queues while the agent works. The historical editor confirms a rewind.
function ComposerBody({ conversation, state, onSendNow, repairPermission, compact = false, input, editing, hidden = false, dockHidden = false }: ComposerProps & {
  input: ComposerInput; editing?: MessageEdit; hidden?: boolean
}) {
  const shortcuts = usePreferences((state) => state.panelShortcuts)
  const suggestionKey = useShortcutLabel('accept-suggestion')
  const steerKey = currentShortcutLabel('steer-message', shortcuts)
  const sendKey = currentShortcutLabel('send-message', shortcuts)
  const sendLabel = [t('ChatComposer.send'), sendKey].filter(Boolean).join(' · ')
  const interruptLabel = [t('ChatComposer.interrupt'), currentShortcutLabel('interrupt-turn', shortcuts)].filter(Boolean).join(' · ')
  const sendHint = sendKey ? t('ChatComposer.sendKeyHint', { keys: sendKey }) : ''
  const { id } = conversation
  const initialMessage = useInitialMessages((messages) => messages[id])
  const surface = useChatSurface()
  const { value: draftValue, setText, setValue, attached, quotes } = input
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const deliveries = useChatDeliveries((messages) => messages[id] ?? NO_DELIVERIES)
  const delivering = deliveries.some((message) => message.phase === 'sending')
  const queueEditRpc = useCore((state) => queueEditConnection(state.rpc))
  const queuedEdits = useQueuedEdits(id)
  const queueOrderSupported = useCore((state) => state.rpc?.features.includes('chat-queue-order') ?? false)
  // A member editing this conversation's directories: an older core refuses any message meanwhile;
  // a newer one takes the user's, telling the agent to keep its hands off the files.
  const memberEditing = Boolean(conversation.delegation?.writing)
  const delegationChat = useCore((state) => state.rpc?.features.includes('delegation-chat') ?? false)
  const imagesSupported = useChatImagesSupported()
  const deliveryRefsSupported = useCore((state) => !state.rpc || state.rpc.features.includes('deferred-conversation-start'))
  const optionsSupported = useChatOptionsSupported()
  const providerSwitchable = useCore((s) => switchesProvider(conversation, s.rpc?.features ?? []))
  const schedulesSupported = useSchedulesSupported()
  const scheduleImagesSupported = useScheduleImagesSupported()
  const mentionsSupported = useFileMentionsSupported()
  const pastedTextSupported = usePastedTextSupported()
  const running = conversation.sessionId !== null
  const switchingPermission = usePermissionSwitching(id) !== null
  // An older core reports only the first waiting message, without a ref to act on it by.
  const reported: readonly ChatQueued[] = !running || !state ? []
    : state.queue.length > 0 ? state.queue
      : state.queued ? [{ ref: '', text: state.queued.text, held: state.queued.held, images: state.queued.images }] : []
  const queue = useMemo(() => withQueuedDeliveries(reported, deliveries), [reported, deliveries])
  const pendingQueued = useMemo(() => new Set(queue.slice(reported.length).map((entry) => entry.ref)), [queue, reported])
  const steerable = Boolean(state?.steerable)
  const turn = conversation.chat?.turn ?? null
  // With only background work left running, the turn is over: a message starts the next one.
  const betweenTurns = running && Boolean(conversation.chat?.betweenTurns)
  const idle = running && (turn === 'idle' || betweenTurns)
  const working = running && !betweenTurns && (turn === 'running' || turn === 'awaiting')
  const opening = running && Boolean(conversation.starting)
  const interruptible = working || (opening && !switchingPermission)
  // An older core takes a message only between turns.
  const queueable = optionsSupported && working
  const stopped = !running
  // An issue's conversation takes nothing until its agent has started on the issue.
  const preparing = conversation.preparing ?? null
  const initialBlocksInput = Boolean(initialMessage && (!initialMessage.released || initialMessage.phase !== 'failed'))
  const starting = Boolean(conversation.starting) || (stopped && busy) || initialBlocksInput || preparing !== null
  // Keep the editor writable while a process starts or restarts (e.g. bypass switch); only sending waits.
  const inputReadOnly = initialBlocksInput || preparing !== null
  const editorRef = useRef<EditorView | null>(null)
  const voice = useVoiceInput({
    input: editorRef,
    setText,
    disabled: hidden || inputReadOnly,
    hidden: hidden || dockHidden,
    resetKey: id
  })
  const inputHistory = useComposerHistory({
    conversationId: id,
    input: editorRef,
    draft: draftValue,
    disabled: hidden || Boolean(editing) || inputReadOnly || voice.active
  })
  const { value } = inputHistory
  const { text } = value
  const mentionMenu = useChatMentionMenu({
    conversationId: conversation.id, value, setText, setValue, roots: conversation.projectPaths,
    cwd: conversation.workspacePath, agent: conversation.agent, input: editorRef, suppressed: inputHistory.browsing
  })
  const files = useComposerFiles({
    conversationId: id, cwd: conversation.workspacePath, input: mentionMenu.inputProps.input, setValue, addImages: attached.add,
    images: imagesSupported, mentions: mentionsSupported, pastes: pastedTextSupported, readOnly: inputReadOnly
  })
  const initialHint = initialBlocksInput && initialMessage ? initialMessage.phase === 'failed' ? t('ChatComposer.retryTheFirstMessageAboveFirst') : initialMessage.phase === 'sending' ? t('ChatComposer.sendingFirstMessage') : t('ChatComposer.starting', { value1: agentLabel(conversation.agent) }) : null
  const canTake = !hidden && !voice.active && (idle || queueable || stopped) && !busy && !editing?.submitting && !delivering && !starting && !switchingPermission && !surface.sendBlocker && (delegationChat || !memberEditing) && attached.uploading === 0 && files.pasting === 0
  const canSend = canTake && (text.trim() !== '' || attached.images.length > 0 || quotes.length > 0)
  // What the agent guesses comes next, as Claude Code shows it: grey in the empty input, Tab or →
  // takes it, typing anything else puts it away for good.
  const [dismissed, setDismissed] = useState<string | null>(null)
  const offered = idle ? conversation.chat?.suggestion ?? null : null
  // Another agent picked in the agent switch: the next send hands the chat to it instead.
  const handoff = useComposerHandoff(conversation, attached.images)
  const handingOff = editing || hidden ? null : handoff.target?.agent ?? null
  // The toolbar shows for a running agent's state, or for the next start's saved choices.
  const optionsBar = Boolean(repairPermission) || optionsSupported && (conversation.sessionId !== null ? Boolean(state) : Boolean(conversation.chatOptions))
  const suggestion = !editing && !handingOff && offered && offered !== dismissed && text === '' && attached.images.length === 0 && quotes.length === 0 && !surface.sendBlocker ? offered : null
  const canSteer = !editing && !handingOff && queueable && steerable && canSend
  // An agent that takes nothing into its turn is stopped instead, and the message goes as the next.
  const interruptSendable = useCore((s) => s.rpc?.features.includes('chat-interrupt-settle') ?? false) && deliveryRefsSupported && !steerable
  const canInterruptSend = !editing && !handingOff && queueable && interruptSendable && canSend
  // Not held by this conversation's turn: the new one runs beside it.
  const reusable = useReuseConversationSupported() && canReuseConversation(conversation) && !compact && !editing && !hidden
  const canSendNew = reusable && !voice.active && !handingOff && !busy && !starting && !switchingPermission && attached.uploading === 0 && files.pasting === 0 && (text.trim() !== '' || attached.images.length > 0 || quotes.length > 0)
  const chatCommands = useCore((s) => s.chatCommands)
  const builtInCommands = isLocked(conversation) ? undefined : agentDescriptor(conversation.agent).builtInChatCommands
  // An open platform conversation is the owner's to speak in too, but what they say there stays here.
  const channelNote = conversation.channel && !isLocked(conversation) ? t('ChatComposer.channelNotPosted', { send: sendHint, platform: channelPlatform(conversation.channel.platform).label }) : null
  const commandDiscoverySupported = useCore((s) => s.rpc?.features.includes('chat-command-discovery') ?? false)
  const discoverable = commandDiscoverySupported && surface.inspector === 'conversation' && !conversation.taskId && !conversation.discussionId && !isLocked(conversation)
  const discoveredCommands = useAgentCommands(
    discoverable ? { id } : null,
    stopped && !starting && !handingOff && !inputHistory.browsing && commandQuery(text, mentionMenu.caret, value.mentions) !== null,
    JSON.stringify([conversation.agent, conversation.projectPaths, conversation.workspacePath, conversation.profile, conversation.chatOptions?.account, conversation.modelProvider])
  )
  // What the last run offered stays on offer until a read of the agent as it is now comes back.
  const commands = (stopped && discoverable ? discoveredCommands.commands : null) ?? state?.commands ?? builtInCommands
  const commandEntries = useMemo(
    () => [...antumiEntries(chatCommands, conversation.projectPaths), ...agentEntries(commands ?? [], builtInCommands)],
    [chatCommands, conversation.projectPaths, commands, builtInCommands, getLocale()]
  )
  // Look at the written offsets: a short label can spell a command once written as a path.
  const writtenMessage = writeMentionedText(value, handingOff ?? conversation.agent)
  const written = writtenMessage.text
  const leadingReference = hasLeadingChatReference(written, writtenMessage.references)
  const commandMenu = useChatCommandMenu({
    text,
    caret: mentionMenu.caret,
    mentions: value.mentions,
    entries: commandEntries,
    agentLabel: agentLabel(conversation.agent),
    input: mentionMenu.inputProps.input,
    loading: discoveredCommands.loading,
    suppressed: inputHistory.browsing,
    sendCommand: (command) => void send(false, command)
  })
  const shouldQuote = (message: string, startsWithReference: boolean, entries = commandEntries) =>
    quotes.length > 0 && (startsWithReference || !isAgentCommand(message, entries))
  // steer: into the running turn now; interrupting: the turn is stopped first and the message goes
  // as the next once it has ended; otherwise a message while the agent works waits its turn.
  // The user's own command expands into the input to be read over, rather than going.
  const send = async (steer = false, message = written, interrupting = false) => {
    const startsWithReference = message === written && leadingReference
    const expanded = startsWithReference ? null : commandMenu.expand(message)
    if (expanded !== null) {
      setText(expanded)
      return
    }
    // A plugin's slash command runs the plugin's command on this conversation and sends nothing.
    const plugged = !editing && !startsWithReference ? typedRunCommand(message, commandEntries) : null
    if (plugged) {
      void runPluginCommand({ pluginId: plugged.pluginId, command: plugged.run, title: plugged.name }, commandArgs({ kind: 'conversation', id }, plugged.args))
      if (message === written) {
        inputHistory.reset()
        setText('')
        saveComposerDraft(id, { ...EMPTY_DRAFT, quotes: readQuotes(id) })
      }
      return
    }
    if (!canTake || submitting.current || (!message.trim() && !quotes.length && !attached.images.length) || (steer && !canSteer) || (interrupting && !canInterruptSend)) return
    const images = attached.images
    // Keep the edit in memory on a failed or missing reply. The ordinary draft is independent.
    if (editing) {
      const composed = shouldQuote(message, startsWithReference) ? composeMessage(quotes, message) : message.trim()
      if (messageEditOf(id)?.submitting) return
      setMessageEditSubmitting(id, true)
      const sent = await perform((rpc) => rpc.call('conversations.rewind', {
        id, stageId: editing.stageId, itemId: editing.itemId, text: composed,
        ...(images.length ? { images: images.map((image) => image.id) } : {}),
        references: messageReferences(writtenMessage, composed),
        ...(editing.restoreFiles ? { restoreFiles: true } : {})
      }))
      if (sent) {
        endMessageEdit(id)
        focusChatInput(id)
      } else setMessageEditSubmitting(id, false)
      return
    }
    submitting.current = true
    setBusy(true)
    const draft = composerDraft(id)
    try {
      let prepareSend = surface.prepareSend
      let latestState = state
      let entries = commandEntries
      const stoppedForSend = !useCore.getState().conversations[id]?.sessionId
      const maybeCommand = quotes.length > 0 && !startsWithReference && commandOf(message) !== null
      const refreshCommands = stoppedForSend && maybeCommand
      // Resuming can change which slash commands the agent offers before it accepts a message.
      if (refreshCommands) {
        if (!await prepareSend(true)) return
        prepareSend = async () => true
      }
      if (maybeCommand) {
        latestState = useChat.getState()[id]?.items.findLast((item) => item.kind === 'state') ?? (refreshCommands ? null : state)
        entries = agentEntries(latestState?.commands ?? builtInCommands ?? [], builtInCommands)
      }
      const quoting = shouldQuote(message, startsWithReference, entries)
      const composed = quoting ? composeMessage(quotes, message) : message.trim()
      const clear = () => {
        if (refreshCommands && composerDraft(id) !== draft) return
        inputHistory.reset()
        setText('')
        attached.setImages([])
        if (quoting) setQuotes(id, [])
        saveComposerDraft(id, quoting ? EMPTY_DRAFT : { ...EMPTY_DRAFT, quotes: readQuotes(id) })
      }
      if (!deliveryRefsSupported && !interrupting) {
        const ready = await prepareSend(stoppedForSend)
        const sent = ready && await perform((rpc) => rpc.call('conversations.send', {
          id, text: composed,
          ...(steer ? { steer: true } : queueable || stopped ? { queue: true } : {}),
          ...(rpc.features.includes('chat-references') ? { references: messageReferences(writtenMessage, composed) } : {}),
          ...(images.length ? { images: images.map((image) => image.id) } : {})
        }))
        if (sent) clear()
      } else {
        const ref = crypto.randomUUID()
        onSendNow()
        keepChatDelivery(id, {
          ref, text: composed, images, references: messageReferences(writtenMessage, composed),
          stageId: latestState?.stageId ?? 'pending', at: Date.now(), ...(steer ? { steer: true } : {}),
          ...(queueable && !steer && !interrupting ? { queued: true } : {})
        })
        clear()
        // Sent however the stop went: to the turn's end, or after it, still running, in the queue.
        if (interrupting) await perform((rpc) => rpc.call('conversations.interrupt', { id, settle: true }))
        await sendChatDelivery(id, ref, prepareSend)
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  // A pinned command clicked above the composer. One that takes arguments opens the input for them,
  // ahead of whatever is typed there; one that takes none goes as it stands and leaves the input
  // alone, unless the agent cannot take it now, when it waits in the input instead.
  const runPinned = async (command: SavedChatCommand) => {
    if (command.run && command.pluginId) {
      void runPluginCommand({ pluginId: command.pluginId, command: command.run, title: command.name }, commandArgs({ kind: 'conversation', id }))
      return
    }
    const prompt = expandPrompt(command.prompt, '')
    if (!editing && !takesArguments(command) && canTake) {
      setBusy(true)
      const ready = await surface.prepareSend(stopped)
      const sent = ready && await perform((rpc) => rpc.call('conversations.send', { id, text: prompt, ...(queueable || stopped ? { queue: true } : {}) }))
      setBusy(false)
      if (sent) return
    }
    const opening = takesArguments(command) ? `/${command.name} ` : prompt
    setText((current) => !current.trim() ? opening : takesArguments(command) ? opening + current.trimStart() : `${opening}\n\n${current}`)
    // After the editor has taken the new text: the caret goes where the arguments are typed.
    requestAnimationFrame(() => {
      const view = mentionMenu.inputProps.input.current
      if (!view) return
      view.focus()
      view.dispatch({ selection: { anchor: Math.min(opening.length, view.state.doc.length) } })
    })
  }
  useComposerCommandRuns(hidden ? null : id, (command) => void runPinned(command))
  // The view moves to the new conversation as it opens, so the input is cleared in storage too.
  const sendNew = async () => {
    const expanded = leadingReference ? null : commandMenu.expand(written)
    if (expanded !== null) {
      setText(expanded)
      return
    }
    const quoting = shouldQuote(written, leadingReference)
    const composed = quoting ? composeMessage(quotes, written) : written.trim()
    if (!canSendNew || (composed === '' && attached.images.length === 0)) return
    setBusy(true)
    const went = await sendToNewConversation(conversation, composed, attached.images, messageReferences(writtenMessage, composed))
    setBusy(false)
    if (!went) return
    inputHistory.reset()
    setText('')
    attached.setImages([])
    if (quoting) setQuotes(id, [])
    saveComposerDraft(id, quoting ? EMPTY_DRAFT : { ...EMPTY_DRAFT, quotes: readQuotes(id) })
  }
  // The note and images go together in the new agent's first message.
  const handOff = async () => {
    if (busy || voice.active || starting || switchingPermission || submitting.current || handoff.blocker || attached.uploading > 0 || files.pasting > 0) return
    const quoting = quotes.length > 0
    submitting.current = true
    setBusy(true)
    const message = quoting ? composeMessage(quotes, written) : written.trim()
    try {
      if (await handoff.send(message, messageReferences(writtenMessage, message))) {
        inputHistory.reset()
        setText('')
        attached.setImages([])
        if (quoting) setQuotes(id, [])
        saveComposerDraft(id, EMPTY_DRAFT)
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  // Picking an agent to hand to, here or from elsewhere, leads to the input that sends it.
  useEffect(() => {
    if (handingOff) mentionMenu.inputProps.input.current?.focus()
    // Only when the agent picked changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handingOff])
  const cancelQueued = (ref: string) => perform((rpc) => rpc.call('conversations.cancelQueued', { id, ...(ref ? { ref } : {}) }))
  const releaseQueued = (ref: string) => void perform((rpc) => rpc.call('conversations.sendQueued', { id, ...(ref ? { ref } : {}) }))
  const sendQueuedNow = (ref: string) => void perform((rpc) => rpc.call('conversations.sendQueued', { id, ...(ref ? { ref } : {}), now: true }))
  // Stops the turn, then sends the waiting message as the next, once an agent stopped with the
  // turn has started again.
  const interruptThenSendQueued = async (ref: string) => {
    await perform((rpc) => rpc.call('conversations.interrupt', { id, settle: true }))
    if (!useCore.getState().conversations[id]?.sessionId && !await surface.prepareSend(true)) return
    sendQueuedNow(ref)
  }
  const editQueued = async (entry: ChatQueued) => {
    if (editing || !queueEditRpc) return
    if (await beginQueuedEdit(id, entry)) mentionMenu.inputProps.input.current?.focus()
  }
  const recovery = useInterruptFeedback(conversation)
  const interrupt = () => void interruptFromComposer(conversation)
  const sendRow: Record<SendWay, Omit<SendRow, 'way'>> = {
    send: { label: t('ChatComposer.send'), disabled: !canSend, run: () => void send() },
    interrupt: { label: t(opening ? 'ChatComposer.cancelStartup' : 'ChatComposer.interrupt'), disabled: Boolean(recovery), run: interrupt },
    queue: { label: t('ChatComposer.sendAfterTheTurn'), disabled: !canSend, run: () => void send() },
    steer: { label: t('ChatComposer.insertNow'), disabled: !canSteer, run: () => void send(true) },
    interruptSend: { label: t('ChatComposer.interruptAndSend'), disabled: !canInterruptSend, run: () => void send(false, written, true) },
    newConversation: { label: t('ChatComposer.sendToNewConversation'), disabled: !canSendNew, run: () => void sendNew() }
  }
  const ways: SendWay[] = editing ? ['send'] : sendWays({ working: interruptible, queueable, steerable, reusable, interruptSendable })
  const sendRows = ways.map((way) => ({ way, ...sendRow[way] }))
  const cancelEdit = () => {
    if (messageEditOf(id)?.submitting) return
    endMessageEdit(id)
    focusChatInput(id)
  }
  return (
    <>
    {editing && <EditingBanner conversationId={id} editing={editing} onCancel={cancelEdit} />}
    {!hidden && queue.length > 0 && (
      <QueuedList
        queue={queue}
        pending={pendingQueued}
        held={queue.some((entry) => entry.held)}
        now={!working ? null : steerable ? 'steer' : interruptSendable && queueable ? 'interrupt' : null}
        onEdit={queueEditRpc ? (entry) => void editQueued(entry) : undefined}
        onRelease={releaseQueued}
        onMove={queueOrderSupported ? (ref, direction) => { void perform((rpc) => rpc.call('conversations.moveQueued', { id, ref, direction })) } : undefined}
        onNow={(ref) => void (steerable ? sendQueuedNow(ref) : interruptThenSendQueued(ref))}
        onCancel={(ref) => void cancelQueued(ref)}
      />
    )}
    <div
      className="chat-input-card"
      hidden={hidden}
      inert={hidden}
      data-working={working || starting || switchingPermission || undefined}
      data-awaiting={turn === 'awaiting' || undefined}
      onDragOver={files.onDragOver}
      onDropCapture={files.onDropCapture}
    >
      {!hidden && queuedEdits.map((entry) => (
        <button key={entry.ref} type="button" className="button ghost chat-queued-recover" disabled={!queueEditRpc || Boolean(editing)} onClick={() => {
          void recoverQueuedEdit(id, entry.ref).then((restored) => { if (restored) mentionMenu.inputProps.input.current?.focus() })
        }}>{t('ChatDelivery.recoverQueuedEdit', { message: queuedText(entry) })}</button>
      ))}
      {!hidden && commandMenu.menu}
      {!hidden && mentionMenu.menu}
      {!hidden && quotes.length > 0 && <QuoteCards
        quotes={quotes} onNote={input.onQuoteNote} onRemove={input.onRemoveQuote}
        onDone={() => mentionMenu.inputProps.input.current?.focus()}
      />}
      {!hidden && imagesSupported && <ChatImageStrip images={attached.images} uploading={attached.uploading} onRemove={attached.remove} />}
      <MentionField
        value={value}
        aria-label={t('ChatComposer.messageToAgent')}
        {...commandMenu.inputProps}
        {...mentionMenu.inputProps}
        readOnly={inputReadOnly}
        autoFocus={!hidden && (compact || Boolean(editing))}
        placeholder={compact ? t('ChatComposer.askHelper') :
          handingOff ? t('ChatComposer.handOffToAddInstructionsOrPressEnter', { value1: agentLabel(handingOff), send: sendHint })
          : surface.sendBlocker ?? initialHint ?? (switchingPermission ? t('ChatComposer.switchingPermission') : null) ?? suggestion ?? (memberEditing && delegationChat ? t('ChatComposer.memberEditing') : null) ?? (idle || stopped ? channelNote ?? t('ChatComposer.messageAgentEnterToSendShiftEnterFor', { send: sendHint, value1: commandEntries.length > 0 ? t('ChatComposer.forCommands') : '', value2: mentionsSupported ? t('ChatComposer.toReferenceFiles') : '' })
            : workingPlaceholder({ awaiting: turn === 'awaiting', queueable, steerable, interruptSendable }, { send: currentShortcutLabel('send-message', shortcuts), steer: steerKey, interrupt: currentShortcutLabel('interrupt-turn', shortcuts) }))
        }
        setValue={(next) => {
          if (suggestion && next.text) setDismissed(suggestion)
          setValue(next)
        }}
        onPasteCapture={(event) => {
          commandMenu.onPaste(event.clipboardData.getData('text/plain'))
          files.onPasteCapture(event)
          if (!event.defaultPrevented && imagesSupported && !inputReadOnly) attached.handlers.onPaste(event)
        }}
        onKeyDownCapture={(event) => {
          if (recordingShortcut() || event.defaultPrevented || voice.onKeyDown(event) || commandMenu.onKeyDown(event) || mentionMenu.onKeyDown(event) || inputHistory.onKeyDown(event)) return
          if (handingOff && (steersMessage(event) || sendsMessage(event))) {
            event.preventDefault()
            void handOff()
          } else if (suggestion && takesSuggestion(event)) {
            event.preventDefault()
            setText(suggestion)
          } else if (reusable && sendsToNewConversation(event)) {
            event.preventDefault()
            void sendNew()
          } else if (steersMessage(event)) {
            event.preventDefault()
            const mode = steerShortcutMode({ working, editing: Boolean(editing), canInterruptSend })
            void (mode === 'interrupt-send' ? send(false, written, true) : mode === 'steer' ? send(true) : send())
          } else if (sendsMessage(event)) {
            event.preventDefault()
            void send()
          } else if (editing && !event.repeat && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && event.key === 'Escape') {
            event.preventDefault()
            cancelEdit()
          } else if (interruptible && !event.repeat && isShortcut('interrupt-turn', event.nativeEvent)) {
            event.preventDefault()
            interrupt()
          }
        }}
      />
      {!hidden && !editing && recovery && <div className="chat-interrupt-status">
        <span role="status">{recovery.error ?? t(recovery.phase === 'waiting' ? 'ChatComposer.interrupting' : recovery.phase === 'stopping'
            ? 'ChatComposer.forceStopping' : 'ChatComposer.interruptUnfinished')}</span>
        {recovery.phase === 'offered' && <button type="button" className="link-button"
          onClick={() => void forceInterruptedTurn(conversation)}>{t('ChatComposer.forceStop')}</button>}
      </div>}
      {!hidden && <VoicePreviewBar voice={voice} />}
      {!hidden && <VoiceErrorNotice voice={voice} />}
      {/* Under the input, inside its box: what goes with the message, how the agent runs, and send. */}
      {!hidden && <div className="chat-options">
        {(imagesSupported || files.picksFiles) && <ChatAddMenu disabled={inputReadOnly} onAdd={attached.add} onFiles={files.picksFiles ? files.addPicked : undefined} />}
        {/* Only a handoff under way holds the picker: a send's busy moment would make it blink. */}
        {!editing && !compact && handoff.targets.length > 0 && <HandoffAgentPicker conversationId={id} handoff={handoff} disabled={(busy && handingOff !== null) || starting || switchingPermission} />}
        {!compact && !handoff.target && !(optionsBar && providerSwitchable) && <RouteBadge conversation={conversation} locked={Boolean(conversation.profile || conversation.helperOf || conversation.squadRunId || conversation.discussionId)} tooltipSide="top" />}
        {handingOff ? (
          <>
            <HandoffModePicker conversationId={id} handoff={handoff} />
            <HandoffProviderPicker conversationId={id} agent={handingOff} />
            <span className="chat-dock-spacer" />
            <HandoffModelPicker conversationId={id} agent={handingOff} />
          </>
        ) : optionsBar ? <ChatOptionsBar compact={compact} conversation={conversation} state={state} repairPermission={repairPermission} /> : compact ? <HelperStartOptions conversation={conversation} /> : null}
        {suggestion && suggestionKey && (
          <span className="chat-suggestion-hint" aria-hidden="true">{tr('ChatComposer.useSuggestion', { value1: <kbd>{suggestionKey}</kbd> })}</span>
        )}
        {/* A routine's chat is out of the list and its follow-ups light nothing: a run scheduled
            here would finish unseen. Running again belongs to the routine's own schedule. */}
        {!editing && !handingOff && schedulesSupported && agentDescriptor(conversation.agent).capabilities.unattended && !hasReadOnlyFence(conversation) && !conversation.routineId && !conversation.helperOf && (
          <ScheduleSendButton
            conversationId={id}
            text={written}
            references={writtenMessage.references}
            quotes={quotes}
            images={attached.images.map((image) => image.id)}
            disabledReason={
              attached.uploading > 0 ? t('ChatComposer.imagesAreStillUploading')
                : attached.images.length > 0 && !scheduleImagesSupported ? t('ChatComposer.thisCoreCannotScheduleMessagesWithImagesYet')
                  : surface.sendBlocker ?? null
            }
            onScheduled={() => {
              inputHistory.reset()
              setText('')
              setQuotes(id, [])
              attached.setImages([])
            }}
          />
        )}
        {canSteer && (
          <button type="button" className="button ghost chat-steer-button" data-tooltip-side="top-end" data-tooltip={t('ChatComposer.sendToAgentNow', { keys: steerKey ? `（${steerKey}）` : '' })} onClick={() => void send(true)}>{t('ChatComposer.insertNow')}</button>
        )}
        {canInterruptSend && (
          <button type="button" className="button ghost chat-steer-button" data-tooltip-side="top-end" data-tooltip={t('ChatComposer.interruptAndSendTooltip', { value1: agentLabel(conversation.agent), keys: steerKey ? `（${steerKey}）` : '' })} onClick={() => void send(false, written, true)}>{t('ChatComposer.interruptAndSend')}</button>
        )}
        <VoiceInputButton voice={voice} />
        {handingOff && !opening ? (
          <button
            type="button"
            className="button primary chat-handoff-send"
            aria-label={t('ChatComposer.handOffTo', { value1: agentLabel(handingOff) })}
            data-tooltip-side="top-end"
            aria-disabled={handoff.blocker !== null}
            data-tooltip={handoff.blocker ? t('ChatComposer.cannotHandOffYet', { value1: handoff.blocker }) : t('ChatComposer.handOffToEnter', { value1: handoff.stopsRunning ? t('ChatComposer.stop', { value1: agentLabel(handoff.from) }) : '', value2: agentLabel(handingOff), keys: sendKey ? ` · ${sendKey}` : '' })}
            disabled={busy || voice.active || starting || switchingPermission || attached.uploading > 0 || files.pasting > 0}
            onClick={() => void handOff()}
          >{t('ChatComposer.handOff')}</button>
        ) : (
          <SendCard rows={sendRows} note={initialHint ?? (switchingPermission ? t('ChatComposer.switchingPermission') : preparing ? t(preparing.error === null ? 'InvestigationPreparing.waitForTheIssue' : 'InvestigationPreparing.retryFirst') : starting ? t('ChatComposer.starting', { value1: agentLabel(conversation.agent) }) : null)}>
            {interruptible && !editing ? (
              <button type="button" className="chat-input-button" data-stop disabled={Boolean(recovery)} aria-label={opening ? t('ChatComposer.cancelStartup') : interruptLabel} onClick={interrupt}>
                <StopIcon />
              </button>
            ) : (
              <button type="button" className="chat-input-button" aria-label={sendLabel} disabled={!canSend} onClick={() => void send()}>
                <EnterIcon />
              </button>
            )}
          </SendCard>
        )}
      </div>}
    </div>
    </>
  )
}
