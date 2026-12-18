import { TeamCalls } from './TeamCalls'
import { TaskCalls } from './TaskCalls'
import { useEffect, useRef, useState } from 'react'
import { agentCallOpen, openQuestion, type AgentCall, type Conversation } from '@antumi/protocol'
import { openGit, perform, showError, useCore } from '../core-store'
import { callModelText, worktreeStatusText } from '../delegation-worktree'
import { callModeText } from '../agent-call-mode'
import { scopeDirs } from '../delegation-scope'
import { t } from '../i18n'
import { chatDayAndTime } from '../labels'
import { ProfileAvatar } from './AgentAvatar'
import { ChevronRightIcon } from './icons'
import { openAgentCall, useAgentCalls } from '../agent-calls'
import { AgentCallMemoryCount, AgentCallMemoryNote } from './AgentCallMemory'
import { AgentCallQuestions, useCallQuestions } from './AgentCallQuestions'
import { DelegationDelivery } from './DelegationDelivery'
import './agent-calls.css'

const PAGE_SIZE = 20

function attemptKey(call: AgentCall) {
  return `${call.id}:${call.attempt}`
}

function readHidden(key: string): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(saved)) return new Set(saved.filter((value): value is string => typeof value === 'string'))
  } catch { /* Storage may be unavailable. */ }
  return new Set()
}

export function AgentCalls({ conversation }: { conversation: Conversation }) {
  const { calls, error } = useAgentCalls(conversation.id)
  const storageKey = `antumi.hidden-agent-calls.${conversation.id}`
  const [hidden, setHidden] = useState(() => readHidden(storageKey))
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const focus = useCore((state) => state.agentCallFocus)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const list = useRef<HTMLOListElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const focused = calls?.find((call) => call.id === focus)?.id ?? null
  const opened = focused ?? expandedId
  const pendingDelivery = new Set([...conversation.delegationWaiting?.callIds ?? [], ...conversation.delegationDelivery?.callIds ?? []])
  const ordered = [...(calls ?? [])].sort((a, b) => Number(agentCallOpen(b)) - Number(agentCallOpen(a)) || b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  const ended = ordered.filter((call) => !agentCallOpen(call))
  const hideable = ended.filter((call) => !pendingDelivery.has(call.id))
  const hiddenCount = hideable.filter((call) => hidden.has(attemptKey(call))).length
  const working = ordered.length - ended.length
  const visible = ordered.filter((call) => call.id === focused || agentCallOpen(call) || pendingDelivery.has(call.id) || !hidden.has(attemptKey(call)))

  const focusIndex = visible.findIndex((call) => call.id === focused)
  const focusPageEnd = Math.ceil((focusIndex + 1) / PAGE_SIZE) * PAGE_SIZE
  const pageEnd = Math.max(limit, focusPageEnd)
  const hasMore = pageEnd < visible.length

  useEffect(() => {
    if (!focused) return
    setLimit((current) => Math.max(current, focusPageEnd))
    list.current?.querySelector(`[data-call-id="${CSS.escape(focused)}"] .agent-call-summary`)?.scrollIntoView({ block: 'nearest' })
  }, [focused, focusPageEnd])

  useEffect(() => {
    const button = more.current
    if (!hasMore || !button || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setLimit((current) => Math.max(current, pageEnd + PAGE_SIZE))
    }, { root: button.closest('.inspector-body') })
    observer.observe(button)
    return () => observer.disconnect()
  }, [hasMore, pageEnd])

  const updateHidden = (next: Set<string>) => {
    setHidden(next)
    try {
      if (next.size) localStorage.setItem(storageKey, JSON.stringify([...next]))
      else localStorage.removeItem(storageKey)
    } catch { /* Keep the in-memory selection. */ }
  }
  const hideEnded = () => {
    if (focused && hideable.some((call) => call.id === focused)) useCore.setState({ agentCallFocus: null })
    if (expandedId && hideable.some((call) => call.id === expandedId)) setExpandedId(null)
    updateHidden(new Set(hideable.map(attemptKey)))
  }
  const toggle = (id: string) => {
    setExpandedId(opened === id ? null : id)
    if (focused) useCore.setState({ agentCallFocus: null })
  }

  return <><TaskCalls conversationId={conversation.id} /><TeamCalls conversationId={conversation.id} /><section aria-label={t('AgentProfiles.calls')}>
    <header className="delegation-panel-header">
      <h3>{t('AgentProfiles.history')}</h3>
      <span className="muted">{visible.length}{working > 0 && ` · ${t('AgentProfiles.running')} ${working}`}</span>
      {(hideable.length > hiddenCount || hiddenCount > 0) && <div className="delegation-history-actions">
        {hideable.length > hiddenCount && <button type="button" className="link-button" onClick={hideEnded}>{t('AgentProfiles.hideFinishedCalls')}</button>}
        {hiddenCount > 0 && <button type="button" className="link-button" onClick={() => updateHidden(new Set())}>{t('AgentProfiles.restoreHiddenCalls', { count: hiddenCount })}</button>}
      </div>}
    </header>
    {error && <p className="inspector-empty" role="alert">{error}</p>}
    {!error && calls === null && <p className="inspector-empty muted">{t('AgentProfiles.loadingCalls')}</p>}
    {calls && visible.length === 0 && <p className="inspector-empty muted">{t(ordered.length ? 'AgentProfiles.finishedCallsHidden' : 'AgentProfiles.noCalls')}</p>}
    {visible.length > 0 && <ol ref={list} className="delegation-list agent-call-history" aria-label={t('AgentProfiles.history')}>
      {visible.slice(0, pageEnd).map((call) => <li className="delegation-item" key={call.id} data-call-id={call.id} data-focused={call.id === focused || undefined}>
        <AgentCallRecord call={call} conversation={conversation} expanded={call.id === opened} deliveryPending={pendingDelivery.has(call.id)} focused={call.id === focused} onToggle={() => toggle(call.id)} />
      </li>)}
    </ol>}
    {hasMore && <button ref={more} type="button" className="link-button agent-call-more" onClick={() => setLimit(pageEnd + PAGE_SIZE)}>
      {t('AgentProfiles.moreCalls')}
    </button>}
  </section></>
}

function AgentCallRecord({ call, conversation, expanded, deliveryPending, focused, onToggle }: {
  call: AgentCall; conversation: Conversation; expanded: boolean; deliveryPending: boolean; focused: boolean; onToggle: () => void
}) {
  const { id, profile, instruction } = call
  const pendingQuestion = useCallQuestions() && Boolean(openQuestion(call))
  const [cancelling, setCancelling] = useState(false)
  const [copied, setCopied] = useState(false)
  const cancel = async () => {
    setCancelling(true)
    await perform((rpc) => rpc.call('agentCalls.cancel', { id: conversation.id, callId: id }))
    setCancelling(false)
  }
  const gitProjects = useCore((state) => state.rpc?.features.includes('git-projects') ?? false)
  const copyBranch = async (branch: string) => {
    try { await navigator.clipboard.writeText(branch); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { showError(t('fileActions.copyFailedTryAgain')) }
  }
  const model = expanded ? callModelText(call) : ''
  const member = useCore((state) => state.conversations[call.conversationId])
  const mode = expanded ? callModeText(call, conversation, member) : null
  const worktree = expanded ? worktreeStatusText(call) : null
  const scope = expanded ? scopeDirs(call, conversation.projectPaths) : null
  const preview = instruction.split('\n').find((line) => line.trim())?.trim()
  const branch = call.worktree?.branch
  const status = t(`AgentProfiles.${call.state}`)

  return <article className="delegation-record agent-call-record">
    <button type="button" className="agent-call-summary" aria-expanded={expanded} onClick={onToggle}>
      <span className="delegation-record-head"><ChevronRightIcon /><ProfileAvatar profile={profile} /><strong title={profile.name}>{profile.name}</strong><span className="delegation-status" data-state={call.state} title={status}>{status}</span></span>
      <span className="agent-call-summary-meta"><span className="agent-call-preview" title={preview}>{preview}</span><time dateTime={new Date(call.createdAt).toISOString()}>{chatDayAndTime(call.createdAt)}</time></span>
    </button>
    {(expanded || pendingQuestion || deliveryPending) && <div className="agent-call-detail">
      {expanded && <>
        {model && <p className="agent-call-model muted">{model}</p>}
        {mode && <p className="agent-call-mode" data-narrower={mode.narrower || undefined} title={mode.narrower ? t('AgentProfiles.callModeNarrower') : undefined}>{mode.text}</p>}
        <details className="delegation-result"><summary>{t('AgentProfiles.instructions')}</summary><p>{instruction}</p></details>
        {worktree && <p className="delegation-worktree" data-warn={worktree.warn || undefined}><span className="delegation-badge">{t('AgentProfiles.worktreeBadge')}</span>{branch && <span className="mono" title={call.worktree?.dir}>{branch}</span>}{worktree.text && <span>{worktree.text}</span>}</p>}
        {scope && <p className="delegation-worktree"><span className="delegation-badge">{t('AgentProfiles.scopeBadge')}</span><span className="mono" title={call.scope?.join('\n')}>{scope.join(' · ')}</span></p>}
        {call.result && <details key={String(focused)} className="delegation-result" open={focused || undefined}><summary>{t('AgentProfiles.result')}</summary><p>{call.result}</p></details>}
      </>}
      {(expanded || pendingQuestion) && <AgentCallQuestions call={call} name={profile.name} all={expanded} />}
      {deliveryPending && <DelegationDelivery id={conversation.id} callId={id} />}
      {expanded && <>
        {call.error && <p className="modal-error" role="status">{call.error}</p>}
        <footer className="delegation-record-actions">
          {call.state !== 'queued' && call.state !== 'starting' && <button type="button" className="link-button" onClick={() => void openAgentCall(call)}>{t('AgentProfiles.openConversation')}</button>}
          {branch && <button type="button" className="link-button" onClick={() => void copyBranch(branch)}>{copied ? t('AgentProfiles.branchCopied') : t('AgentProfiles.copyBranch')}</button>}
          {call.worktree && gitProjects && <button type="button" className="link-button" onClick={() => openGit(call.worktree?.source)}>{t('GitPage.openInGit')}</button>}
          {agentCallOpen(call) && <button type="button" className="link-button" disabled={cancelling} onClick={() => void cancel()}>{t('AgentProfiles.cancelCall')}</button>}
          <AgentCallMemoryCount call={call} />
          <AgentCallMemoryNote call={call} />
        </footer>
      </>}
    </div>}
  </article>
}
