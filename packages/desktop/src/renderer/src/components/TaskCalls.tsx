import { useEffect, useId, useRef, useState } from 'react'
import { taskCallOpen, type Conversation, type TaskCall } from '@antumi/protocol'
import { perform, selectTask, useCore } from '../core-store'
import { useTaskCalls, tasksToReview, reviewFocus } from '../task-calls'
import { t } from '../i18n'
import { AgentCallQuestions } from './AgentCallQuestions'
import { ProfileAvatar } from './AgentAvatar'
import { AgentIcon, BoardIcon, ChevronDownIcon } from './icons'
import { Spinner } from './Spinner'
import { DelegationDelivery } from './DelegationDelivery'
import './agent-calls.css'
import './chat-delegation.css'
import './task-calls.css'

const STATE = {
  queued: 'HandedOutTasks.queued', starting: 'HandedOutTasks.starting', running: 'HandedOutTasks.running', awaiting: 'HandedOutTasks.awaiting',
  review: 'HandedOutTasks.review', done: 'HandedOutTasks.done', failed: 'HandedOutTasks.failed', cancelled: 'HandedOutTasks.cancelled'
} as const

function TaskCallAvatar({ call }: { call: Pick<TaskCall, 'profileId' | 'agent'> }) {
  return call.profileId ? <ProfileAvatar profile={{ id: call.profileId, agent: call.agent }} /> : <AgentIcon agent={call.agent} />
}

// A board task the conversation handed out: beside its dispatch in the chat, and on its record in
// the inspector (detail), where its brief and result read in full.
export function TaskCallCard({ call, detail = false }: { call: TaskCall; detail?: boolean }) {
  const [cancelling, setCancelling] = useState(false)
  const focused = useCore((state) => state.agentCallFocus === call.id)
  const record = useRef<HTMLElement>(null)
  useEffect(() => { if (detail && focused) record.current?.scrollIntoView({ block: 'nearest' }) }, [detail, focused])
  const taskExists = useCore((state) => Boolean(state.tasks[call.taskId]))
  const cancel = async () => {
    setCancelling(true)
    await perform((rpc) => rpc.call('taskCalls.cancel', { id: call.parentId, callId: call.id }))
    setCancelling(false)
  }
  const working = call.state === 'running' || call.state === 'starting'
  const actions = <>
    <button type="button" className="link-button" disabled={!taskExists} onClick={() => selectTask(call.taskId)}>{t('HandedOutTasks.openTask')}</button>
    {taskCallOpen(call) && <button type="button" className="link-button" disabled={cancelling} onClick={() => void cancel()}>{t('HandedOutTasks.cancel')}</button>}
  </>
  if (!detail) return <article className="chat-delegation" data-task-call-id={call.id} data-state={call.state === 'review' ? 'completed' : call.state} data-active={working || undefined}>
    <header className="chat-delegation-header">
      <span className="chat-delegation-heading"><BoardIcon />{t('HandedOutTasks.title')}</span>
      <span className="chat-delegation-state" role="status">{working && <Spinner label={t(STATE[call.state])} />}{t(STATE[call.state])}</span>
    </header>
    <div className="chat-delegation-recipient"><span className="chat-delegation-avatar"><TaskCallAvatar call={call} /></span><strong>{call.name}</strong>{call.plan && <span className="chat-delegation-badge">{t('HandedOutTasks.planFirst')}</span>}</div>
    <p className="chat-delegation-goal" title={call.brief}>{call.title}</p>
    <AgentCallQuestions call={call} name={call.name} />
    {call.error && <p className="chat-delegation-error">{call.error}</p>}
    {call.result && <div className="chat-delegation-preview"><BoardIcon /><p>{call.result}</p></div>}
    <DelegationDelivery id={call.parentId} callId={call.id} />
    <footer className="chat-delegation-footer"><div className="chat-delegation-actions">{actions}</div></footer>
  </article>
  return <article ref={record} className="delegation-record" data-focused={focused || undefined} data-task-call-id={call.id}>
    <div className="delegation-record-head"><TaskCallAvatar call={call} /><strong title={call.name}>{call.name}</strong><span className="delegation-status" data-state={call.state}>{t(STATE[call.state])}</span></div>
    <details className="delegation-instruction"><summary title={call.brief}>{call.title}</summary><p>{call.brief}</p></details>
    {call.result && <details className="delegation-result" open={focused || undefined}><summary>{t('AgentProfiles.result')}</summary><p>{call.result}</p></details>}
    <AgentCallQuestions call={call} name={call.name} all />
    {call.error && <p className="modal-error" role="status">{call.error}</p>}
    <DelegationDelivery id={call.parentId} callId={call.id} />
    <footer className="delegation-record-actions">{actions}</footer>
  </article>
}

// The inspector's list of them, newest first.
export function TaskCalls({ conversationId }: { conversationId: string }) {
  const { calls, error } = useTaskCalls(conversationId)
  if (!calls?.length && !error) return null
  return <section className="delegation-team"><header className="delegation-panel-header"><h3>{t('HandedOutTasks.title')}</h3></header>
    {error && <p className="modal-error">{error}</p>}
    <ol className="delegation-list">{[...(calls ?? [])].sort((a, b) => b.createdAt - a.createdAt).map((call) => <li className="delegation-item" key={call.id}><TaskCallCard call={call} detail /></li>)}</ol>
  </section>
}

// The tasks it handed out that came back, above its composer: the user accepts one, or sends it
// back with a word that goes to the task's conversation. Its agent cannot accept for them.
export function TaskReviews({ conversation }: { conversation: Conversation }) {
  const { calls } = useTaskCalls(conversation.id)
  const tasks = useCore((state) => state.tasks)
  const [picked, setPicked] = useState<string | null>(null)
  const [listing, setListing] = useState(false)
  const { shown, others } = reviewFocus(tasksToReview(calls ?? [], tasks), picked)
  if (!shown) return null
  // One card in full however many are back: the rest wait in a list, a click away.
  return <section className="task-reviews" aria-label={t('HandedOutTasks.reviewsLabel')}>
    <TaskReview key={shown.call.id} call={shown.call} acceptable={shown.acceptable} />
    {others.length > 0 && <div className="task-reviews-more">
      <button type="button" className="link-button task-reviews-toggle" aria-expanded={listing} onClick={() => setListing(!listing)}>
        {t('HandedOutTasks.moreToReview', { count: others.length })}<ChevronDownIcon />
      </button>
      {listing && <ul className="task-reviews-list">
        {others.map(({ call }) => <li key={call.id}>
          <button type="button" className="task-reviews-pick" onClick={() => { setPicked(call.id); setListing(others.length > 1) }}>
            <TaskCallAvatar call={call} /><span>{call.title}</span>
          </button>
        </li>)}
      </ul>}
    </div>}
  </section>
}

function TaskReview({ call, acceptable }: { call: TaskCall; acceptable: boolean }) {
  const [sending, setSending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [word, setWord] = useState('')
  const field = useId()
  const accept = async () => {
    setBusy(true)
    await perform((rpc) => rpc.call('tasks.move', { id: call.taskId, status: 'done' }))
    setBusy(false)
  }
  const sendBack = async () => {
    if (!word.trim()) return
    setBusy(true)
    const done = await perform((rpc) => rpc.call('taskCalls.message', { id: call.parentId, callId: call.id, text: word.trim(), by: 'user' }))
    setBusy(false)
    if (done) { setWord(''); setSending(false) }
  }
  const summary = call.result?.split('\n').find((line) => line.trim()) ?? ''
  return <article className="task-review" data-task-call-id={call.id}>
    <header className="task-review-head">
      <span className="task-review-who"><TaskCallAvatar call={call} />{t('HandedOutTasks.backForReview', { name: call.name })}</span>
      <button type="button" className="link-button" onClick={() => selectTask(call.taskId)}>{t('HandedOutTasks.openTask')}</button>
    </header>
    <p className="task-review-title">{call.title}</p>
    {summary && <p className="task-review-summary" title={call.result ?? undefined}>{summary}</p>}
    {sending
      ? <form className="task-review-reply" onSubmit={(event) => { event.preventDefault(); void sendBack() }}>
        <label className="visually-hidden" htmlFor={field}>{t('HandedOutTasks.sendBackLabel')}</label>
        <textarea id={field} className="input" rows={2} maxLength={4000} autoFocus placeholder={t('HandedOutTasks.sendBackPlaceholder')} value={word} disabled={busy}
          onChange={(event) => setWord(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void sendBack() } }} />
        <div className="task-review-actions">
          <button type="button" className="button ghost" disabled={busy} onClick={() => { setSending(false); setWord('') }}>{t('ChatCommandSettings.cancel')}</button>
          <button type="submit" className="button" disabled={busy || !word.trim()}>{t('HandedOutTasks.sendBack')}</button>
        </div>
      </form>
      : <div className="task-review-actions">
        <button type="button" className="button ghost" disabled={busy} onClick={() => setSending(true)}>{t('HandedOutTasks.sendBack')}</button>
        <button type="button" className="button" disabled={busy || !acceptable} onClick={() => void accept()}>{t('HandedOutTasks.accept')}</button>
      </div>}
  </article>
}
