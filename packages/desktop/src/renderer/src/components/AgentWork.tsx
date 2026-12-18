import { useId, useState, type ReactNode } from 'react'
import { channelPlatform, type AgentWork as Work } from '@antumi/protocol'
import { workCallText, workHandedOutText, workRunText } from '../agent-work'
import { timeAgo } from '../conversation-state'
import { selectConversation, selectTask, setRoutinesOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { STATUS_LABEL } from '../labels'
import { useNow } from '../usage-format'
import { StatusIcon } from './StatusIcon'
import { ChannelPlatformIcon } from './icons'
import './agent-work.css'

// What a saved agent has on its hands, in its own page: the tasks given to it and those its chat
// platform connections collected, the delegations to it still under way, and what its
// conversations handed out and has not ended. Its routines' runs are in its routines' section, its
// threads on chat platforms in its platforms' one. Each row opens what it names; nothing is
// changed from here.

// Finished tasks pile up; the latest few say enough until more are asked for.
const DONE_SHOWN = 5

export function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const headingId = useId()
  return <section className="agent-work-group" aria-labelledby={headingId}>
    <header><h4 id={headingId}>{title}</h4><span className="agent-work-group-meta">{count}</span></header>
    <ul>{children}</ul>
  </section>
}

function TaskRow({ task, now }: { task: Work['tasks'][number]; now: number }) {
  return <li><button type="button" className="agent-work-row" onClick={() => selectTask(task.id)}>
    <StatusIcon status={task.status} decorative />
    <span className="agent-work-title">{task.title}</span>
    {task.via === 'channel' && <span className="agent-work-tag">{t('AgentWork.fromChannel')}</span>}
    <span className="agent-work-state" data-waiting={task.awaitingInput || undefined}>{task.awaitingInput ? t('AgentWork.awaiting') : STATUS_LABEL[task.status]}</span>
    <span className="agent-work-time">{timeAgo(task.updatedAt, now)}</span>
  </button></li>
}

function CallRow({ call, now }: { call: Work['calls'][number]; now: number }) {
  // Its own conversation once it has one; until then, the one that asked.
  const opens = useCore((s) => (call.conversationId && s.conversations[call.conversationId] ? call.conversationId : s.conversations[call.parentId] ? call.parentId : null))
  return <li><button type="button" className="agent-work-row" disabled={opens === null} onClick={() => selectConversation(opens)}>
    <span className="agent-work-body">
      <span className="agent-work-title">{call.instruction}</span>
      {call.parentTitle && <span className="agent-work-detail">{t('AgentWork.askedBy', { title: call.parentTitle })}</span>}
    </span>
    <span className="agent-work-state" data-waiting={call.state === 'awaiting' || undefined}>{workCallText(call.state)}</span>
    <span className="agent-work-time">{timeAgo(call.updatedAt, now)}</span>
  </button></li>
}

export function RunRow({ run, now }: { run: Work['runs'][number]; now: number }) {
  const conversation = useCore((s) => (run.conversationId && s.conversations[run.conversationId] ? run.conversationId : null))
  // A run that left no conversation is read on the routines page.
  return <li><button type="button" className="agent-work-row" onClick={() => (conversation ? selectConversation(conversation) : setRoutinesOpen(true, 'routines'))}>
    <span className="agent-work-title">{run.title}</span>
    <span className="agent-work-state" data-waiting={(run.status === 'started' && run.outcome === 'awaiting') || undefined}>{workRunText(run)}</span>
    <span className="agent-work-time">{timeAgo(run.at, now)}</span>
  </button></li>
}

// A thread an asker holds with it on a chat platform, opened for the agent there (channels: open).
export function ThreadRow({ thread, now }: { thread: NonNullable<Work['threads']>[number]; now: number }) {
  const listed = useCore((s) => Boolean(s.conversations[thread.conversationId]))
  const platform = channelPlatform(thread.platform).label
  return <li><button type="button" className="agent-work-row" disabled={!listed} onClick={() => selectConversation(thread.conversationId)}>
    <span className="agent-work-platform" role="img" aria-label={platform} title={platform}><ChannelPlatformIcon platform={thread.platform} /></span>
    <span className="agent-work-body">
      <span className="agent-work-title">{thread.title}</span>
      <span className="agent-work-detail">{t('ChannelConversation.origin', { platform, asker: thread.asker, place: thread.place })}</span>
    </span>
    {(thread.awaiting || thread.working) && <span className="agent-work-state" data-waiting={thread.awaiting || undefined}>{t(thread.awaiting ? 'AgentWork.awaiting' : 'AgentWork.running')}</span>}
    <span className="agent-work-time">{timeAgo(thread.updatedAt, now)}</span>
  </button></li>
}

// A task, team or delegation one of its conversations handed out: its board task, else the
// member's conversation, else the conversation that handed it out.
function HandedOutRow({ item, now }: { item: NonNullable<Work['handedOut']>[number]; now: number }) {
  const opens = useCore((s) => (item.conversationId && s.conversations[item.conversationId] ? item.conversationId : s.conversations[item.parentId] ? item.parentId : null))
  return <li><button type="button" className="agent-work-row" disabled={!item.taskId && opens === null} onClick={() => (item.taskId ? selectTask(item.taskId) : selectConversation(opens))}>
    <span className="agent-work-body">
      <span className="agent-work-title">{item.title}</span>
      <span className="agent-work-detail">{t('AgentWork.handedOutTo', { name: item.name, title: item.parentTitle })}</span>
    </span>
    <span className="agent-work-state" data-waiting={item.waits === 'owner' || item.waits === 'review' || undefined}>{workHandedOutText(item.waits)}</span>
    <span className="agent-work-time">{timeAgo(item.updatedAt, now)}</span>
  </button></li>
}

export function AgentWork({ work }: { work: Work | null }) {
  const headingId = useId()
  const now = useNow(60_000)
  const [allDone, setAllDone] = useState(false)
  const open = work?.tasks.filter((task) => task.status !== 'done') ?? []
  const done = work?.tasks.filter((task) => task.status === 'done') ?? []
  const handedOut = work?.handedOut ?? []
  return <section className="agent-work" aria-labelledby={headingId}>
    <div className="profile-editor-section-heading">
      <h3 id={headingId}>{t('ProfileEditor.work')}</h3>
    </div>
    {!work ? <p className="agent-work-empty muted">{t('DashboardPanel.loading')}</p>
      : work.tasks.length + work.calls.length + handedOut.length === 0 ? <p className="agent-work-empty">{t('AgentWork.empty')}</p> : <>
        {open.length > 0 && <Group title={t('AgentWork.tasks')} count={open.length}>{open.map((task) => <TaskRow key={task.id} task={task} now={now} />)}</Group>}
        {work.calls.length > 0 && <Group title={t('AgentWork.calls')} count={work.calls.length}>{work.calls.map((call) => <CallRow key={call.id} call={call} now={now} />)}</Group>}
        {handedOut.length > 0 && <Group title={t('AgentWork.handedOut')} count={handedOut.length}>{handedOut.map((item) => <HandedOutRow key={`${item.kind}:${item.id}`} item={item} now={now} />)}</Group>}
        {done.length > 0 && <Group title={t('AgentWork.done')} count={done.length}>
          {(allDone ? done : done.slice(0, DONE_SHOWN)).map((task) => <TaskRow key={task.id} task={task} now={now} />)}
          {!allDone && done.length > DONE_SHOWN && <li className="agent-work-more"><button type="button" className="link-button" onClick={() => setAllDone(true)}>{t('AgentWork.showAll', { count: done.length })}</button></li>}
        </Group>}
      </>}
  </section>
}
