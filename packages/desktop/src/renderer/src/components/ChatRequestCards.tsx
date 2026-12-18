import { localized, t, tr } from '../i18n'
import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ALLOW_SITE_ALWAYS, isHostApproval, isTerminalRunTool, terminalToolKind, type ChatDecision, type ChatItem, type ChatPermissionMode, type ChatQuestion, type Conversation } from '@antumi/protocol'
import { useMemberModeHint } from '../agent-call-mode'
import { antumiToolPresentation, antumiToolTitle, type SavedAgents } from '../antumi-tool-presentation'
import { choiceAction, choiceText, chosenText, isPlainDeny } from '../approval-choice-text'
import { extractApprovalDocument, type ApprovalDocument } from '../approval-document'
import { questionAnswers } from '../chat-state'
import { perform, useCore } from '../core-store'
import { commandKeyword, isCommandTool, toolLabel } from '../chat-tools'
import { ChatPaths } from './ChatToolCard'
import { DiffLines } from './DiffLines'
import { CheckIcon } from './icons'
import { ChatToolInput } from './ChatToolInput'

type ApprovalItem = Extract<ChatItem, { kind: 'approval' }>
type QuestionItem = Extract<ChatItem, { kind: 'question' }>
type ToolItem = Extract<ChatItem, { kind: 'tool' }>
export type RequestItem = ApprovalItem | QuestionItem

const DECISION_LABEL: Record<ChatDecision, string> = localized(() => ({ allow: t('approvalChoiceText.allow'), allowForSession: t('ChatRequestCards.allowForThisConversation'), deny: t('approvalChoiceText.deny') }))
// A site is allowed for one visit or for the whole conversation; the words say so.
const HOST_DECISION_LABEL: Record<ChatDecision, string> = localized(() => ({ allow: t('ChatRequestCards.allowOnce'), allowForSession: t('ChatRequestCards.allowInThisConversation'), deny: t('approvalChoiceText.deny') }))
// Its choices, by id, where core offers to allow the site in every conversation too.
const HOST_CHOICE_LABEL: Record<string, string> = localized(() => ({ ...HOST_DECISION_LABEL, [ALLOW_SITE_ALWAYS]: t('ChatRequestCards.allowSiteAlways') }))
// Antumi's own question before an agent's command runs in a terminal of its own.
const TERMINAL_DECISION_LABEL: Record<ChatDecision, string> = localized(() => ({ allow: t('ChatRequestCards.runOnce'), allowForSession: t('ChatRequestCards.allowTerminalCommandsForThisConversation'), deny: t('approvalChoiceText.deny') }))

// A request to run a command in a terminal of the agent's own: Antumi's (the command is its title)
// or the agent's own permission prompt for the tool (the command is in the call's input).
function terminalCommand(item: Extract<ChatItem, { kind: 'approval' }>, input: string | null | undefined): string | null {
  if (isTerminalRunTool(item.tool)) return item.title
  if (terminalToolKind(item.tool) !== 'run') return null
  try {
    const parsed: unknown = JSON.parse(input ?? '')
    if (parsed && typeof parsed === 'object' && 'command' in parsed && typeof parsed.command === 'string') return parsed.command
  } catch {
    // Not the call's JSON: the title has the command's first line.
  }
  return item.title
}
// Antumi's own tools go by what the timeline names their calls by (a delegation by its reference),
// not by the title the agent gave its request (Cursor's "antumi-antumi_agent_dispatch: …"). A
// request may name only the kind of call, as Codex's `mcpToolCall` for any MCP tool: then the call
// it is about says which tool it is.
function antumiCall(item: ApprovalItem, tool: ToolItem | undefined, agents: SavedAgents): { name: string; title: string | null } | null {
  if (!tool) return null
  const name = antumiToolPresentation(item.tool) ? item.tool : antumiToolPresentation(tool.name) ? tool.name : null
  return name ? { name, title: antumiToolTitle(tool, agents) } : null
}
function decisionLabel(item: ApprovalItem, decision: ChatDecision): string {
  return (isHostApproval(item) ? HOST_DECISION_LABEL : isTerminalRunTool(item.tool) ? TERMINAL_DECISION_LABEL : DECISION_LABEL)[decision]
}
const RESOLUTION_TEXT: Record<NonNullable<ApprovalItem['resolution']>, string> = localized(() => ({
  allowed: t('approvalChoiceText.allowed'),
  allowedForSession: t('ChatRequestCards.allowedDoNotAskAgainInThisConversation'),
  denied: t('approvalChoiceText.denied'),
  cancelled: t('ChatRequestCards.cancelled')
}))

export function useResponder(conversationId: string, requestId: string) {
  const [busy, setBusy] = useState(false)
  // Whether the answer went through.
  const respond = async (decision: ChatDecision, extra: { choice?: string; mode?: ChatPermissionMode; message?: string; answers?: Record<string, string[]> } = {}): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    const done = await perform((rpc) => rpc.call('conversations.respond', { id: conversationId, requestId, decision, ...extra }))
    setBusy(false)
    return done !== null
  }
  return { busy, respond }
}

// Where a request sits in the conversation: one line, pointing down to its card while it waits,
// and saying how it went once answered. An answered question leaves what was asked and answered.
export function ChatRequestLine({ item, tool }: { item: RequestItem; tool?: ToolItem }) {
  const shorten = useContext(ChatPaths)
  const agents = useCore((state) => state.agentProfiles)
  if (item.kind === 'question') {
    if (item.resolution !== null) return <ChatQuestionReceipt item={item} />
    return <div className="chat-request-line" data-waiting>{tr('ChatRequestCards.agentAsksAnswerBelow', { value1: item.questions[0]?.question ?? '' })}</div>
  }
  // A command is named by the program it runs; the card below has it in full. Antumi's own
  // question about a site names the site.
  const antumi = antumiCall(item, tool, Object.values(agents))
  const subject = antumi?.title ?? (isCommandTool(item.tool) ? commandKeyword(item.title) : isHostApproval(item) ? item.title : shorten(item.title))
  const what = <>{toolLabel(antumi?.name ?? item.tool)}{subject && <> <span className="mono">{subject}</span></>}</>
  return item.resolution === null
    ? <div className="chat-request-line" data-waiting>{tr('ChatRequestCards.approvalNeededRespondBelow', { what: what })}</div>
    : <div className="chat-request-line">{what} · {isHostApproval(item) ? (item.chosen === ALLOW_SITE_ALWAYS ? t('ChatRequestCards.allowedSiteAlways') : RESOLUTION_TEXT[item.resolution]) : chosenText(item) ?? RESOLUTION_TEXT[item.resolution]}</div>
}

// A command in full, in a block of its own: three lines of it until opened, since one that chains
// several steps runs long, and the headline above already says what it is for.
const COMMAND_LINES = 3

function CommandBlock({ command }: { command: string }) {
  const [open, setOpen] = useState(false)
  const lines = command.split('\n')
  const long = lines.length > COMMAND_LINES || command.length > 200
  return (
    <div className="chat-approve-command" data-clipped={(long && !open) || undefined}>
      <pre>{command}</pre>
      {long && (
        <button type="button" className="link-button chat-approve-command-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('ChatPlan.collapse') : t('ChatPlan.expandAll')}
        </button>
      )}
    </div>
  )
}

// A write or edit body waiting for approval: long documents start collapsed behind a one-line
// summary so the approval options stay in view, and scroll within a capped box once opened. An
// edit that says what it replaces shows as a diff, so the text going is seen as well.
function DocumentBlock({ doc, path }: { doc: ApprovalDocument; path: string | null }) {
  const [open, setOpen] = useState(!doc.isLong)
  const hasBody = doc.content.length > 0
  return (
    <div className="chat-approve-document" data-open={(open && hasBody) || undefined}>
      <div className="chat-approve-document-head">
        {path && <span className="chat-approve-document-path mono" title={path}>{path}</span>}
        <span className="chat-approve-document-meta">{t(doc.truncated ? 'ChatRequestCards.documentSummaryTruncated' : 'ChatRequestCards.documentSummary', { lines: doc.lineCount, chars: doc.charCount })}</span>
        {doc.isLong && hasBody && (
          <button type="button" className="link-button chat-approve-document-more" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t('ChatPlan.collapse') : t('ChatRequestCards.viewContent')}
          </button>
        )}
      </div>
      {open && hasBody && (doc.patch
        ? <div className="chat-approve-document-body" data-diff><DiffLines patch={doc.patch} path={doc.path ?? ''} /></div>
        : <pre className="chat-approve-document-body">{doc.content}</pre>)}
    </div>
  )
}

// A waiting approval, docked above the composer: what the agent wants to do and the answers it
// takes. The headline is the agent's own words for the call where it gave them, else the tool
// and what it acts on; a command is named by its program there and shown in full below, since
// the call's own line in the list has only its first line. The answers come as numbered rows,
// allowing first and refusing last, the reason for refusing typed on its own row; a number key
// picks a row, Enter sends the one picked.
const DECISION_ORDER: readonly ChatDecision[] = ['allow', 'allowForSession', 'deny']

// One row of an approval: answered by a choice where the agent described its answers, else by
// the decision. denies: the plain no, whose row takes the reason.
type ApprovalOption = { key: string; decision: ChatDecision; choice: string | null; label: string; note: string | null; action: string; denies: boolean }

function approvalOptions(item: ApprovalItem): ApprovalOption[] {
  if (item.choices?.length) {
    // The plain no goes last, where its row takes the reason; the rest keep the agent's order.
    const ordered = [...item.choices.filter((choice) => !isPlainDeny(choice)), ...item.choices.filter(isPlainDeny)]
    const host = isHostApproval(item)
    return ordered.map((choice) => {
      const label = host ? HOST_CHOICE_LABEL[choice.id] : undefined
      return { key: choice.id, decision: choice.decision, choice: choice.id, ...(label ? { label, note: null, action: label } : { ...choiceText(choice), action: choiceAction(choice) }), denies: isPlainDeny(choice) }
    })
  }
  return DECISION_ORDER.filter((decision) => item.decisions.includes(decision)).map((decision) => ({
    key: decision, decision, choice: null, label: decisionLabel(item, decision), note: null, action: decisionLabel(item, decision), denies: decision === 'deny'
  }))
}

// conversation: the one it waits in, which says whether it is a delegated member's.
export function ChatApprovalCard({ conversationId, item, tool, singleApproval = false, autoFocus = true, conversation }: { conversationId: string; item: ApprovalItem; tool: ToolItem | undefined; singleApproval?: boolean; autoFocus?: boolean; conversation?: Conversation }) {
  const { busy, respond } = useResponder(conversationId, item.requestId)
  const [reason, setReason] = useState('')
  const options = approvalOptions(item).filter((option) => !singleApproval || (option.decision !== 'allowForSession' && !item.choices?.find((choice) => choice.id === option.choice)?.grants.some((grant) => grant.behavior === 'allow')))
  const [picked, setPicked] = useState(options[0]?.key ?? '')
  const current = options.find((option) => option.key === picked) ?? options[0]
  // Nothing here remembers anything, so the same kind of call will ask again.
  const remembersNothing = item.choices !== undefined && !item.choices.some((choice) => choice.grants.length > 0)
  const memberHint = useMemberModeHint(conversation)
  const reasonInput = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    const active = document.activeElement
    const editor = active instanceof HTMLElement && active.isContentEditable
    const writing = active instanceof HTMLTextAreaElement ? active.value !== '' : editor && !active.querySelector('.cm-placeholder') && active.textContent !== ''
    const within = active === document.body || (active !== null && card.current?.closest('[data-pending-hotkey-scope]')?.contains(active))
    // Take keys from an idle composer or the request tabs, without interrupting typing elsewhere.
    if (!writing && (within || active instanceof HTMLTextAreaElement || editor)) card.current?.focus()
  }, [autoFocus])
  const shorten = useContext(ChatPaths)
  const agents = useCore((state) => state.agentProfiles)
  const command = isCommandTool(item.tool)
  const host = isHostApproval(item)
  const terminal = terminalCommand(item, tool?.input)
  const antumi = antumiCall(item, tool, Object.values(agents))
  const documentCall = !host && terminal === null && !command
  // Clipped arguments take a few parses to read, so not again on every key the card handles.
  const toolDoc = useMemo(() => (documentCall ? extractApprovalDocument(tool?.input) : null), [documentCall, tool?.input])
  const detailDoc = useMemo(() => (documentCall ? extractApprovalDocument(item.detail) : null), [documentCall, item.detail])
  const approvalDoc = toolDoc ?? detailDoc
  const documentPath = approvalDoc?.path ? shorten(approvalDoc.path) : null
  const title = antumi?.title ?? (command ? commandKeyword(item.title) : host ? item.title : shorten(item.title))
  // Claude describes a file call by the file's name, which the title already has. A site's card
  // says the site in the headline and the whole address below. When detail is the serialized
  // write payload itself, DocumentBlock represents it so it cannot flood the title row.
  const detail = host || detailDoc !== null ? null : item.detail && !title.includes(shorten(item.detail)) ? shorten(item.detail) : null
  const what = host
    ? <>{tr('ChatRequestCards.agentWantsToOpen', { value1: <span className="mono">{title}</span> })}</>
    : terminal !== null
      ? <>{tr('ChatRequestCards.agentWantsToRunInTheTerminal', { value1: <span className="mono">{commandKeyword(terminal)}</span> })}</>
      : <>{toolLabel(antumi?.name ?? item.tool)}{title && <> <span className="mono">{title}</span></>}</>
  const submit = () => {
    if (!current) return
    void respond(current.decision, {
      ...(current.choice ? { choice: current.choice } : {}),
      ...(current.denies && reason.trim() ? { message: reason.trim() } : {})
    })
  }
  const pick = (option: ApprovalOption) => {
    setPicked(option.key)
    if (option.denies) reasonInput.current?.focus()
    else card.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!busy) submit()
    } else if (/^[1-9]$/.test(event.key) && !(event.target instanceof HTMLInputElement)) {
      const option = options[Number(event.key) - 1]
      if (option) {
        event.preventDefault()
        pick(option)
      }
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length > 1) {
      event.preventDefault()
      const at = options.findIndex((option) => option.key === current?.key)
      const next = options[(at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]
      if (next) pick(next)
    }
  }
  return (
    <div ref={card} className="chat-request" data-waiting data-document={approvalDoc ? true : undefined} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="chat-request-title">{tr('ChatRequestCards.approvalNeeded', { value1: terminal !== null ? what : detail ?? what })}</div>
      {detail && terminal === null && <p className="chat-request-detail muted">{what}</p>}
      {host && item.detail && <p className="chat-request-detail mono muted">{item.detail}</p>}
      {item.reason && <p className="chat-request-detail muted">{tr('ChatRequestCards.whyAgentIsAsking', { value1: item.reason })}</p>}
      {terminal !== null ? (
        <>
          <CommandBlock command={terminal} />
          <p className="chat-request-detail muted">{tr('ChatRequestCards.runInATabInAntumiSTerminal', { value1: isTerminalRunTool(item.tool) && item.detail ? t('ChatRequestCards.directory', { value1: item.detail }) : '' })}</p>
        </>
      ) : command && !tool
        // A subagent's command has no call in this chat: its title is the command.
        ? <CommandBlock command={item.title} />
        : command && tool?.input
        ? <CommandBlock command={tool.input} />
        : approvalDoc
        ? <DocumentBlock key={item.requestId} doc={approvalDoc} path={documentPath} />
        : tool?.input && <ChatToolInput name={tool.name} input={tool.input} />}
      <div className="chat-approve-options" role="radiogroup" aria-label={t('ChatPlan.howToRespond')}>
        {options.map((option, index) => (
          <div
            key={option.key}
            role="radio"
            tabIndex={option.denies ? -1 : 0}
            aria-checked={current?.key === option.key}
            className="chat-approve-option"
            onClick={() => pick(option)}
          >
            <span className="chat-approve-number">{index + 1}.</span>
            {option.denies ? (
              <input
                ref={reasonInput}
                className="chat-approve-reason"
                aria-label={t('ChatRequestCards.denyWithAReason')}
                placeholder={t('ChatRequestCards.denyAndTellAgentWhyOptional')}
                value={reason}
                disabled={busy}
                onFocus={() => setPicked(option.key)}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => setReason(event.target.value)}
              />
            ) : (
              <span className="chat-approve-label">
                <span>{option.label}</span>
                {option.note && <span className="chat-approve-note">{option.note}</span>}
              </span>
            )}
          </div>
        ))}
      </div>
      {!singleApproval && remembersNothing && <p className="chat-request-detail muted">{memberHint ?? t('ChatRequestCards.noRuleCanBeSavedForThisRequest')}</p>}
      <div className="chat-approve-footer">
        <span className="chat-approve-hint">{t('ChatRequestCards.numberKeysToSelectEnterToSubmit')}</span>
        <button type="button" className="button primary" disabled={busy || !current} onClick={submit}>
          {current?.action ?? t('approvalChoiceText.deny')}<kbd>↵</kbd>
        </button>
      </div>
    </div>
  )
}

// Interactive while it waits (docked above the composer), a record of the answer afterwards.
// What a question is answered with: the options picked, then what was typed, if anything.
function answerOf(picked: readonly string[], typed: string | undefined): string[] {
  const text = typed?.trim()
  return text ? [...picked, text] : [...picked]
}

// Claude marks the option it would pick in the label itself; the answer keeps the label as it is.
const RECOMMENDED = /\s*\(recommended\)\s*$/i

function OptionLabel({ label }: { label: string }) {
  const recommended = RECOMMENDED.test(label)
  return (
    <span className="chat-ask-label">
      {recommended ? label.replace(RECOMMENDED, '') : label}
      {recommended && <span className="chat-ask-recommended">{t('AgentPicker.recommended')}</span>}
    </span>
  )
}


// A question waiting in the dock, one at a time behind a tab per question: each option a row with
// its number, which becomes a check when picked, and a last row to type an answer of one's own.
// Picking one of a single choice moves on; the number keys pick, Enter goes on from what is typed.
export function ChatQuestionCard({ conversationId, item, escapeToSkip = true, autoFocus = true }: { conversationId: string; item: QuestionItem; escapeToSkip?: boolean; autoFocus?: boolean }) {
  const { busy, respond } = useResponder(conversationId, item.requestId)
  const { questions } = item
  const [index, setIndex] = useState(0)
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [typing, setTyping] = useState<Record<string, boolean>>({})
  // Two more ways to answer, each behind a tab of its own: a note that goes with every pick, or
  // one reply in place of all the picks.
  const [mode, setMode] = useState<'question' | 'note' | 'reply'>('question')
  const [note, setNote] = useState('')
  const [reply, setReply] = useState('')
  const card = useRef<HTMLDivElement>(null)

  // The card takes the keys when it comes up, unless the user is writing something; and it keeps
  // them from one question to the next.
  useEffect(() => {
    if (!autoFocus) return
    const active = document.activeElement
    const editor = active instanceof HTMLElement && active.isContentEditable
    const writing = active instanceof HTMLTextAreaElement ? active.value !== '' : editor && !active.querySelector('.cm-placeholder') && active.textContent !== ''
    const within = active === document.body || (active !== null && card.current?.contains(active))
    if (!writing && (within || active instanceof HTMLTextAreaElement || editor)) {
      card.current?.querySelector<HTMLElement>('[data-option], .chat-ask-input')?.focus()
    }
  }, [index, autoFocus])

  const question = questions[index]
  if (!question) return null
  const allowNotesAndReply = questions.every((each) => each.freeTextField === undefined)
  const replying = reply.trim() !== ''
  const textOnly = (each: ChatQuestion) => Boolean(each.freeTextField) && each.options.length === 0
  const isTyping = (each: ChatQuestion) => each.freeTextField !== false && (textOnly(each) || typing[each.id])
  const typedAnswer = (each: ChatQuestion) => isTyping(each) ? typed[each.id]?.trim() : undefined
  const answer = (each: ChatQuestion) => {
    if (replying) return [reply.trim()]
    const own = answerOf(picked[each.id] ?? [], typedAnswer(each))
    return own.length > 0 && note.trim() ? [...own, note.trim()] : own
  }
  const answered = (each: ChatQuestion) => answer(each).length > 0
  const last = index === questions.length - 1
  const unanswered = questions.filter((each) => !answered(each)).length
  const submit = () => {
    const answers = Object.fromEntries(questions.flatMap((each): Array<[string, string[]]> => {
      const text = typedAnswer(each)
      if (each.freeTextField && text) {
        const selected = picked[each.id] ?? []
        return selected.length ? [[each.id, selected], [each.freeTextField, [text]]] : [[each.freeTextField, [text]]]
      }
      return [[each.id, answer(each)]]
    }))
    void respond('allow', { answers })
  }
  const chosen = picked[question.id] ?? []
  const free = mode !== 'question'

  const choose = (label: string) => {
    if (question.multiSelect) {
      setPicked({ ...picked, [question.id]: chosen.includes(label) ? chosen.filter((each) => each !== label) : [...chosen, label] })
      return
    }
    const choosing = !chosen.includes(label)
    setPicked({ ...picked, [question.id]: choosing ? [label] : [] })
    setTyping({ ...typing, [question.id]: false })
    if (choosing && !last) setIndex(index + 1)
  }
  const toggleTyping = () => {
    if (question.freeTextField === false || textOnly(question)) return
    const open = !typing[question.id]
    setTyping({ ...typing, [question.id]: open })
    // One answer to a single choice: typing one's own replaces the option picked.
    if (open && !question.multiSelect) setPicked({ ...picked, [question.id]: [] })
  }
  const goOn = () => {
    if (!answered(question)) return
    if (!last) setIndex(index + 1)
    else if (unanswered === 0) submit()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (escapeToSkip && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (!busy) void respond('deny')
      return
    }
    if (event.target instanceof HTMLTextAreaElement) {
      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && unanswered === 0) {
        event.preventDefault()
        submit()
      }
      return
    }
    if (event.target instanceof HTMLInputElement) {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        goOn()
      }
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const rows = [...(card.current?.querySelectorAll<HTMLElement>('[data-option]') ?? [])]
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const at = rows.findIndex((row) => row === document.activeElement)
      rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus()
    } else if (/^[1-9]$/.test(event.key) && !free) {
      const option = question.options[Number(event.key) - 1]
      if (option) {
        event.preventDefault()
        choose(option.id ?? option.label)
      }
    } else if (event.key === '0' && !free) {
      event.preventDefault()
      toggleTyping()
    }
  }

  return (
    <div className="chat-request chat-ask" data-waiting ref={card} onKeyDown={onKeyDown}>
      <div className="chat-ask-head">
        <div className="chat-ask-tabs" role="tablist" aria-label={t('ChatRequestCards.question')}>
          {questions.map((each, at) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              aria-selected={!free && at === index}
              className="chat-ask-tab"
              onClick={() => { setMode('question'); setIndex(at) }}
            >
              {answered(each) && !replying && <CheckIcon />}
              {questions.length > 1 ? (each.header || `Q${at + 1}`) : (each.header || t('ChatRequestCards.question'))}
            </button>
          ))}
          {allowNotesAndReply && <>
            <button type="button" role="tab" aria-selected={mode === 'note'} className="chat-ask-tab chat-ask-tab-alt" onClick={() => setMode('note')}>{tr('ChatRequestCards.additionalNotes', { value1: note.trim() && <CheckIcon /> })}</button>
            <button type="button" role="tab" aria-selected={mode === 'reply'} className="chat-ask-tab" onClick={() => setMode('reply')}>{tr('ChatRequestCards.replyDirectly', { value1: replying && <CheckIcon /> })}</button>
          </>}
        </div>
        <span className="chat-dock-spacer" />
        {item.async && <span className="chat-ask-async muted">{t('ChatRequestCards.agentHasNotPausedYourAnswerWillBe')}</span>}
        {questions.length > 1 && !free && <span className="chat-ask-count muted">{index + 1}/{questions.length}</span>}
      </div>
      {mode === 'note' && (
        <textarea
          className="chat-ask-free"
          rows={3}
          autoFocus
          value={note}
          placeholder={t('ChatRequestCards.additionalNotesForAgentAppendedToEachAnswer')}
          aria-label={t('ChatRequestCards.additionalNotes_480')}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
      )}
      {mode === 'reply' && (
        <textarea
          className="chat-ask-free"
          rows={3}
          autoFocus
          value={reply}
          placeholder={t('ChatRequestCards.answerAllQuestionsInYourOwnWordsEnter')}
          aria-label={t('ChatRequestCards.replyDirectly_482')}
          disabled={busy}
          onChange={(event) => setReply(event.target.value)}
        />
      )}
      {!free && <div className="chat-ask-question" id={`${item.requestId}-question`}>
        {question.question}
        {question.multiSelect && <span className="chat-ask-hint muted">{t('ChatRequestCards.selectMultiple')}</span>}
      </div>}
      {!free && <div
        className="chat-ask-options"
        role={question.multiSelect ? 'group' : 'radiogroup'}
        aria-labelledby={`${item.requestId}-question`}
      >
        {question.options.map((option, at) => {
          const on = chosen.includes(option.id ?? option.label)
          return (
            <button
              key={option.id ?? option.label}
              type="button"
              data-option
              role={question.multiSelect ? 'checkbox' : 'radio'}
              aria-checked={on}
              className="chat-ask-option"
              disabled={busy}
              onClick={() => choose(option.id ?? option.label)}
            >
              <span className="chat-ask-key" data-multi={question.multiSelect || undefined}>{at < 9 ? at + 1 : ''}</span>
              <span className="chat-ask-text">
                <OptionLabel label={option.label} />
                {option.description && <span className="chat-ask-description">{option.description}</span>}
              </span>
              {on && <span className="chat-ask-check" aria-hidden="true"><CheckIcon /></span>}
            </button>
          )
        })}
        {question.freeTextField !== false && <div className="chat-ask-other" data-open={isTyping(question) || undefined}>
          {!textOnly(question) && <button
            type="button"
            data-option
            className="chat-ask-option"
            aria-expanded={Boolean(isTyping(question))}
            disabled={busy}
            onClick={toggleTyping}
          >
            <span className="chat-ask-key" data-multi={question.multiSelect || undefined}>{question.options.length < 9 ? question.options.length + 1 : '…'}</span>
            <span className="chat-ask-text"><span className="chat-ask-label">{t('ChatRequestCards.otherWriteYourOwn')}</span></span>
          </button>}
          {isTyping(question) && (
            <input
              className="input chat-ask-input"
              autoFocus={!textOnly(question)}
              value={typed[question.id] ?? ''}
              placeholder={t('ChatRequestCards.writeYourAnswerEnterToContinue')}
              aria-label={t('ChatRequestCards.otherAnswerFor', { value1: question.question })}
              disabled={busy}
              onChange={(event) => setTyped({ ...typed, [question.id]: event.target.value })}
            />
          )}
        </div>}
      </div>}
      <div className="chat-request-actions">
        <button type="button" className="button ghost" disabled={busy} onClick={() => void respond('deny')}>{tr('ChatRequestCards.skip', { value1: escapeToSkip ? <kbd>Esc</kbd> : null })}</button>
        <span className="chat-dock-spacer" />
        {!free && index > 0 && <button type="button" className="button ghost" disabled={busy} onClick={() => setIndex(index - 1)}>{t('ChatRequestCards.previous')}</button>}
        {free || last ? (
          <button
            type="button"
            className="button primary"
            disabled={busy || unanswered > 0}
            title={unanswered > 0 ? t('ChatRequestCards.questionsUnanswered', { unanswered: unanswered }) : undefined}
            onClick={submit}
          >{tr('ChatRequestCards.submit', { value1: <kbd>↵</kbd> })}</button>
        ) : (
          <button type="button" className="button primary" disabled={busy || !answered(question)} onClick={goOn}>{t('ChatRequestCards.next')}</button>
        )}
      </div>
    </div>
  )
}

// What was asked and what the user said, left in the conversation once the question is settled.
function ChatQuestionReceipt({ item }: { item: QuestionItem }) {
  const settled = item.resolution === 'answered'
  const count = item.questions.length
  return (
    <div className="chat-ask-receipt">
      <div className="chat-ask-receipt-title muted">
        {settled ? (count > 1 ? t('ChatRequestCards.answeredQuestions', { count: count }) : t('ChatRequestCards.answeredQuestion')) : item.async ? t('ChatRequestCards.answeredWithoutSelectingOptions') : (count > 1 ? t('ChatRequestCards.skippedQuestions', { count: count }) : t('ChatRequestCards.skippedQuestion'))}
      </div>
      {item.questions.map((question) => {
        const other = question.freeTextField
        const answers = settled && other !== question.id ? questionAnswers(question, item.answers?.[question.id] ?? []) : []
        if (settled && other) {
          for (const text of item.answers?.[other] ?? []) answers.push({ text, typed: true })
        }
        return (
          <div key={question.id} className="chat-ask-receipt-row">
            <div className="chat-ask-receipt-question">
              {question.header && <span className="chat-ask-chip">{question.header}</span>}
              {question.question}
            </div>
            {answers.length > 0 && (
              <div className="chat-ask-receipt-answers">
                {answers.map((answer) => (
                  <span key={`${answer.typed}:${answer.text}`} className="chat-ask-answer" data-typed={answer.typed || undefined}>
                    {answer.typed ? answer.text : answer.text.replace(RECOMMENDED, '')}
                    {answer.typed && <span className="chat-ask-typed">{t('ChatRequestCards.customAnswer')}</span>}
                  </span>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
