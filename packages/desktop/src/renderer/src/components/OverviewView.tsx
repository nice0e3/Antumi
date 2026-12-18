import { SupportActions } from './ContactAuthor'
import { getLocale, localized, t, tr } from '../i18n'
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RpcError, type ChatDecision } from '@antumi/protocol'
import { quickApproval, type ActionableItem } from '../attention'
import {
  openAttentionItem, perform, refreshAttentionSummaries, selectConversation, selectTask, setConversationInspectorOpen,
  setConversationInspectorTab, setInspectorOpen, setOverviewFilter, setOverviewScroll, setOverviewView, setRoutinesOpen,
  setSchedulesOpen, setSettingsOpen, setTaskInspectorTab, showView, useDashboardSupported, useOverview, useCore, type OverviewFilter
} from '../core-store'
import { DashboardPanel } from './DashboardPanel'
import { Segmented } from './SettingsControls'
import { addQuote } from '../chat-quotes'
import { getAllTodos, receiveTodos, useAllTodos, useTodoOverviewShown } from '../conversation-todos'
import {
  classifyBatchFailures, completeOverviewTodos, filterOverviewTodos, groupTodosByProject, overviewTodos,
  pruneTodoSelection, selectableTodoTargets, selectedConversationCount, todoKey,
  type TodoCheckOutcome, type TodoEntry, type TodoGrouping, type TodoLine, type TodoOwnerFilter, type TodoProjectGroup
} from '../overview-todos'
import { agentLabel, agoText, chatDayAndTime, timeOfDay } from '../labels'
import { laterByDay, waitBreakdown, type OverviewRow } from '../overview'
import { markRoutineAllSeen, runRoutineNow } from '../routines'
import { rescheduleRun, runScheduleNow, scheduleTime } from '../schedules'
import { primaryProjectName, projectName } from './ProjectPicker'
import { ProjectIcon } from './ProjectIcon'
import { conversationActivity, latestSquadRun, taskActivity, type WorkActivity } from '../work-activity'
import { SchedulePicker } from './SchedulePicker'
import { WorkingSummary } from './WorkingSummary'
import { AgentIcon, BoardIcon, ChatIcon, ClockIcon, FolderIcon, RefreshIcon, SquadIcon } from './icons'
import { ResumableSessionList, resumableSummary } from './ResumableSessions'
import { canResume, resumableSessions } from '../resumable-sessions'
import { useExternalSessionsWhen } from '../external-sessions'
import { usePreferences } from '../preferences'
import { useProviderProbes } from '../provider-probes'

const KIND_ICON = { task: BoardIcon, conversation: ChatIcon, squad: SquadIcon, routine: RefreshIcon, schedule: ClockIcon }
const KIND_LABEL = localized(() => ({ task: t('GitInspector.task'), conversation: t('BrowserPanel.conversation'), squad: t('NewTaskDialog.developmentSquad'), routine: t('OverviewView.routines'), schedule: t('OverviewView.schedules') }))

function openRow(row: OverviewRow): void {
  if (row.attention) return openAttentionItem(row.attention)
  const state = useCore.getState()
  const run = state.schedules.find((run) => run.id === row.scheduleId)
  const taskId = row.kind === 'task' || row.kind === 'squad' ? row.key.slice('task:'.length)
    : run?.target.kind === 'task' ? run.target.taskId : undefined
  if (taskId && state.tasks[taskId]) {
    selectTask(taskId)
    if (row.conversationId) {
      showView('chat')
      if (state.conversations[row.conversationId]?.squadRunId) useCore.setState({ taskMemberConversationId: row.conversationId })
    }
  } else if (row.conversationId && state.conversations[row.conversationId]) {
    selectConversation(row.conversationId)
  } else if (row.routineId) setRoutinesOpen(true, 'routines')
  else if (row.scheduleId) setSchedulesOpen(true)
}

function markSeen(row: OverviewRow): void {
  if (row.routineId) {
    markRoutineAllSeen(row.routineId)
    return
  }
  useCore.setState((state) => {
    const ids = new Set([row.conversationId])
    if (row.kind === 'task' || row.kind === 'squad') {
      const taskId = row.key.slice('task:'.length)
      ids.add(state.tasks[taskId]?.conversationId ?? undefined)
      for (const conversation of Object.values(state.conversations)) {
        if (conversation.taskId === taskId || (conversation.squadRunId && state.squadRuns[conversation.squadRunId]?.taskId === taskId)) ids.add(conversation.id)
      }
      for (const run of Object.values(state.squadRuns)) {
        if (run.taskId !== taskId) continue
        ids.add(run.leaderConversationId ?? undefined)
        for (const work of run.works) ids.add(work.conversationId ?? undefined)
      }
    }
    return { unseen: Object.fromEntries(Object.entries(state.unseen).filter(([id]) => !ids.has(id))) }
  })
}

function GoTo({ item, ghost = false }: { item: ActionableItem; ghost?: boolean }) {
  return <button type="button" className={ghost ? 'button ghost' : 'button'} aria-label={t('OverviewView.respond', { value1: item.title })} onClick={() => openAttentionItem(item)}>{t('DiscussionView.respond')}</button>
}

// An approval that can be answered here gets its answers, and the chat only on hover.
function ApprovalActions({ item }: { item: ActionableItem }) {
  const [busy, setBusy] = useState(false)
  const { request, conversationId } = item
  const quick = conversationId && quickApproval(request) ? request : null
  const answer = async (decision: ChatDecision) => {
    if (!quick || !conversationId || busy) return
    setBusy(true)
    await perform((rpc) => rpc.call('conversations.respond', { id: conversationId, requestId: quick.requestId, decision }))
    setBusy(false)
  }
  if (!quick) return <GoTo item={item} />
  return (
    <>
      <span className="overview-secondary"><GoTo item={item} ghost /></span>
      <button type="button" className="button" disabled={busy} aria-label={t('OverviewView.deny', { value1: quick.title })} onClick={() => void answer('deny')}>{t('approvalChoiceText.deny')}</button>
      <button type="button" className="button primary" disabled={busy} aria-label={t('OverviewView.allowOnce', { value1: quick.title })}
        data-tooltip={t('OverviewView.allowThisTimeOnlyWithoutSavingARule')} onClick={() => void answer('allow')}>{t('approvalChoiceText.allow')}</button>
    </>
  )
}

function Reschedule({ id }: { id: string }) {
  const run = useCore((s) => s.schedules.find((run) => run.id === id))
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  if (!run || run.target.kind === 'resume') return null
  return (
    <span className="menu-anchor">
      <button type="button" className="button ghost" aria-label={t('OverviewView.reschedule_1284', { value1: run.title })} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>{t('OverviewView.reschedule')}</button>
      {open && <SchedulePicker title={t('OverviewView.changeScheduledTime')} initial={run.notBefore} submitLabel={t('FileEditor.save')} align="end"
        onSchedule={async (notBefore) => (await rescheduleRun(id, notBefore)) !== null} onClose={close} />}
    </span>
  )
}

function rowTaskId(row: OverviewRow): string | null {
  return row.kind === 'task' || row.kind === 'squad' ? row.key.slice('task:'.length) : null
}

// Who is at work on a running row, said as on the board.
function useRowActivity(row: OverviewRow): WorkActivity | null {
  const taskId = rowTaskId(row)
  const task = useCore((s) => (taskId ? s.tasks[taskId] : undefined))
  const conversation = useCore((s) => (row.conversationId ? s.conversations[row.conversationId] : undefined))
  const conversations = useCore((s) => s.conversations)
  const runs = useCore((s) => s.squadRuns)
  return useMemo(() => task ? taskActivity(task, conversations, runs)
    : conversation ? conversationActivity(conversation, conversation.agent) : null, [task, conversation, conversations, runs, getLocale()])
}

// A squad shows its members' agents, one of each; anything else the agent it runs on, or what it is.
function Avatar({ row }: { row: OverviewRow }) {
  const taskId = rowTaskId(row)
  const squad = useCore((s) => {
    const squadId = taskId ? s.tasks[taskId]?.squadId : null
    return squadId ? s.squads[squadId] ?? (taskId ? latestSquadRun(taskId, s.squadRuns)?.squad : undefined) : undefined
  })
  const agents = squad ? [...new Set(squad.members.map((member) => member.agent))].slice(0, 3) : []
  const Kind = KIND_ICON[row.kind]
  const label = [KIND_LABEL[row.kind], squad?.name ?? (row.agent ? agentLabel(row.agent) : '')].filter(Boolean).join(' · ')
  return (
    <span className="overview-avatar" role="img" aria-label={label}>
      {agents.length > 1 ? <span className="overview-avatar-stack">{agents.map((agent) => <AgentIcon key={agent} agent={agent} />)}</span>
        : agents[0] ?? row.agent ? <AgentIcon agent={agents[0] ?? row.agent} /> : <Kind />}
    </span>
  )
}

function useRunNow(row: OverviewRow) {
  const [busy, setBusy] = useState(false)
  const runningNow = useRef(false)
  const runNow = async () => {
    if (runningNow.current || busy) return
    runningNow.current = true
    setBusy(true)
    try {
      if (row.kind === 'schedule' && row.scheduleId) await runScheduleNow(row.scheduleId)
      else if (row.routineId) await runRoutineNow(row.routineId)
    } finally {
      runningNow.current = false
      setBusy(false)
    }
  }
  return { busy, runNow }
}

function Meta({ row, reason = false }: { row: OverviewRow; reason?: boolean }) {
  return (
    <div className="overview-meta">
      <span>{KIND_LABEL[row.kind]}</span>
      {row.projectPaths.length > 0 && <span className="overview-project" title={row.projectPaths.join('\n')}>{primaryProjectName(row.projectPaths)}</span>}
      {reason && row.reason && <span>{row.reason}</span>}
      {row.detail && <span>{row.detail}</span>}
    </div>
  )
}

// A row in a panel: who, what and why on the left, when and what to do on the right; what is
// done less often shows on hover.
function Row({ row, section }: { row: OverviewRow; section: 'mine' | 'running' | 'unread' }) {
  const activity = useRowActivity(row)
  const failure = row.failed
  const opens = section === 'running'
  return (
    <li>
      <div className="overview-row" role={opens ? 'button' : undefined} tabIndex={opens ? 0 : undefined}
        onClick={opens ? () => openRow(row) : undefined}
        onKeyDown={opens ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openRow(row) } } : undefined}>
        <Avatar row={row} />
        <div className="overview-row-main">
          <div className="overview-row-title">
            <h4>{row.title}</h4>
            {section === 'mine' && <span className="overview-badge" data-reason={failure ? 'crashed' : row.attention?.primaryReason}>{row.reason}</span>}
          </div>
          <Meta row={row} />
          {section === 'running' && activity && <WorkingSummary activity={activity} />}
          {!!row.members?.length && <details className="overview-members">
            <summary>{tr('OverviewView.findMember', { value1: row.members.length })}</summary>
            <ul>{row.members.map((member) => <li className="overview-member" key={member.conversationId}>
              <span>{member.title}{member.request && ` · ${member.request.title}${member.request.open > 1 ? t('OverviewView.more', { value1: member.request.open - 1 }) : ''}`}</span>
              <span className="overview-actions"><ApprovalActions item={member} /></span>
            </li>)}</ul>
          </details>}
        </div>
        <time className="overview-time" dateTime={new Date(row.at).toISOString()} title={chatDayAndTime(row.at)}>{agoText(row.at)}</time>
        <div className="overview-actions">
          {section === 'mine' && (failure
            ? <button type="button" className="button" aria-label={t('OverviewView.viewFailed', { value1: KIND_LABEL[row.kind], value2: row.title })} onClick={() => row.kind === 'schedule' ? setSchedulesOpen(true) : setRoutinesOpen(true, 'routines')}>{row.kind === 'schedule' ? t('OverviewView.goToSchedules') : t('EnvironmentNotice.view')}</button>
            : row.attention && <ApprovalActions item={row.attention} />)}
          {section === 'unread' && <>
            <span className="overview-secondary"><button type="button" className="button ghost" aria-label={t('OverviewView.markAsRead_1291', { value1: row.title })} onClick={() => markSeen(row)}>{t('OverviewView.markAsRead')}</button></span>
            <button type="button" className="button" aria-label={t('OverviewView.open', { value1: row.title })} onClick={() => openRow(row)}>{t('ChatBrowserCard.open')}</button>
          </>}
        </div>
      </div>
    </li>
  )
}

// Something coming up, at its time on a line, the next of them marked.
function TimelineItem({ row, time, next }: { row: OverviewRow; time: string; next: boolean }) {
  const { busy, runNow } = useRunNow(row)
  const Icon = KIND_ICON[row.kind]
  return (
    <li className="overview-timeline-item" data-next={next ? '' : undefined}>
      <time dateTime={new Date(row.at).toISOString()}>{time}</time>
      <span className="overview-timeline-dot" aria-hidden="true" />
      <div className="overview-row-main">
        <div className="overview-row-title"><span className="overview-kind" role="img" aria-label={KIND_LABEL[row.kind]}><Icon /></span><h4>{row.title}</h4></div>
        <Meta row={row} reason={!time} />
      </div>
      <div className="overview-actions overview-secondary">
        {row.scheduleId && row.kind === 'schedule' && <Reschedule id={row.scheduleId} />}
        {(row.kind === 'schedule' ? row.scheduleId : row.routineId) && <button type="button" className="button ghost" disabled={busy} aria-label={t('OverviewView.runNow_1294', { value1: row.title })} onClick={() => void runNow()}>{t('OverviewView.runNow')}</button>}
      </div>
    </li>
  )
}

function Timeline({ rows, time, next }: { rows: OverviewRow[]; time: (row: OverviewRow) => string; next?: string }) {
  return <ol className="overview-timeline">{rows.map((row) => <TimelineItem key={row.key} row={row} time={time(row)} next={row.key === next} />)}</ol>
}

function Panel({ title, count, actions, children }: { title: string; count: number; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="overview-panel" aria-label={title}>
      <header>
        <h3>{title}</h3>
        <span className="overview-count">{count}</span>
        {actions && <div className="overview-panel-actions">{actions}</div>}
      </header>
      {children}
    </section>
  )
}

function Rows({ rows, section }: { rows: OverviewRow[]; section: 'mine' | 'running' | 'unread' }) {
  return <ul className="overview-rows">{rows.map((row) => <Row key={row.key} row={row} section={section} />)}</ul>
}

// Where a conversation's (or its task's) to-dos are: its chat, with the inspector on them.
function openTodos(entry: TodoEntry): void {
  if (entry.taskId) {
    selectTask(entry.taskId)
    showView('chat')
    setInspectorOpen(true)
    setTaskInspectorTab('todos')
  } else {
    selectConversation(entry.conversationId)
    setConversationInspectorOpen(true)
    setConversationInspectorTab('todos')
  }
}

// Items checked off on this visit to the overview, kept on show (done) until the user leaves it.
const KeepChecked = createContext<(itemId: string) => void>(() => {})

type TodoBatchControl = {
  active: boolean
  busy: boolean
  selected: ReadonlySet<string>
  toggle: (key: string) => void
  toggleMany: (keys: readonly string[], checked: boolean) => void
}

// One item: checked off here as in its conversation, and unchecked again while it is still on show;
// in batch mode, selects the item instead of submitting immediately. One its agent can take on is
// handed to it as the to-dos panel does, a quote waiting in that chat's input for the user to send.
function TodoLineView({ entry, line, batch, showSource = false }: { entry: TodoEntry; line: TodoLine; batch: TodoBatchControl; showSource?: boolean }) {
  const [busy, setBusy] = useState(false)
  const keep = useContext(KeepChecked)
  const { done } = line.item
  const itemKey = todoKey(entry.conversationId, line.groupId, line.item.id)
  const picked = batch.active && !done && batch.selected.has(itemKey)
  const check = async () => {
    if (busy) return
    setBusy(true)
    keep(itemKey)
    const groups = await perform((rpc) => rpc.call('todos.check', { id: entry.conversationId, groupId: line.groupId, itemId: line.item.id, done: !done }))
    if (groups) receiveTodos(entry.conversationId, groups)
    setBusy(false)
  }
  const checkboxLabel = batch.active
    ? showSource
      ? picked ? t('OverviewView.deselectTodoItemFromSource', { value1: line.item.text, value2: entry.title }) : t('OverviewView.selectTodoItemFromSource', { value1: line.item.text, value2: entry.title })
      : picked ? t('OverviewView.deselectTodoItem', { value1: line.item.text }) : t('OverviewView.selectTodoItem', { value1: line.item.text })
    : showSource
      ? done ? t('OverviewView.markIncompleteFromSource', { value1: line.item.text, value2: entry.title }) : t('OverviewView.completeTodoItemFromSource', { value1: line.item.text, value2: entry.title })
      : `${done ? t('OverviewView.markIncomplete') : t('ChatSubagents.done')}：${line.item.text}`
  const agentAction = !batch.active && line.item.owner === 'agent' && !done && (
    <span className="overview-actions overview-secondary">
      <button type="button" className="button ghost" aria-label={t('OverviewView.assignToAgent_1297', { value1: line.item.text })} data-tooltip={t('OverviewView.openConversationAndPutThisInTheComposer')}
        onClick={() => {
          addQuote(entry.conversationId, null, line.item.text, t('OverviewView.pleaseHandleThisToDoAndMarkIt'))
          openTodos(entry)
        }}>{t('OverviewView.assignToAgent')}</button>
    </span>
  )
  return (
    <li className={showSource ? 'overview-todo-line overview-todo-line-sourced' : 'overview-todo-line'} data-owner={line.item.owner} data-done={done || undefined} data-selected={picked || undefined}>
      <input
        type="checkbox"
        checked={batch.active ? picked : done}
        disabled={batch.active ? done || batch.busy : busy}
        aria-label={checkboxLabel}
        onChange={batch.active ? () => batch.toggle(itemKey) : () => void check()}
      />
      {showSource ? (
        <div className="overview-todo-body">
          <span className="overview-todo-text">{line.item.text}</span>
          <div className="overview-todo-source-row">
            <button
              type="button"
              className="overview-todo-source"
              aria-label={t('OverviewView.openSourceConversation', { value1: entry.title })}
              title={t('OverviewView.openSourceConversation', { value1: entry.title })}
              onClick={() => openTodos(entry)}
            >
              <span className="overview-todo-source-icon" aria-hidden="true"><AgentIcon agent={entry.agent} /></span>
              <span>{entry.title}</span>
            </button>
            <span className="overview-todo-group">{line.group}{line.note ? ` · ${line.note}` : ''}</span>
          </div>
        </div>
      ) : (
        <>
          <span className="overview-todo-text">{line.item.text}</span>
          <span className="overview-todo-group">{line.group}{line.note ? ` · ${line.note}` : ''}</span>
        </>
      )}
      {agentAction}
    </li>
  )
}

const SHOWN_TODOS = 3
const SHOWN_PROJECT_TODOS = 8
const SHOWN_TODO_CONVERSATIONS = 6
const SHOWN_TODO_PROJECTS = 6

function TodoGroupCheckbox({ label, openKeys, batch }: { label: string; openKeys: readonly string[]; batch: TodoBatchControl }) {
  const picked = openKeys.filter((key) => batch.selected.has(key)).length
  const all = openKeys.length > 0 && picked === openKeys.length
  const partial = picked > 0 && !all
  return (
    <input
      type="checkbox"
      className="overview-todo-group-check"
      checked={all}
      disabled={openKeys.length === 0 || batch.busy}
      aria-label={all ? t('OverviewView.deselectGroupTodos', { value1: label }) : t('OverviewView.selectGroupTodos', { value1: label })}
      ref={(box) => { if (box) box.indeterminate = partial }}
      onChange={() => batch.toggleMany(openKeys, !all)}
    />
  )
}

function TodoEntryView({ entry, now, batch, expanded, onToggleExpand }: { entry: TodoEntry; now: number; batch: TodoBatchControl; expanded: boolean; onToggleExpand: () => void }) {
  const openKeys = entry.lines.filter((line) => !line.item.done).map((line) => todoKey(entry.conversationId, line.groupId, line.item.id))
  const shown = batch.active && expanded ? entry.lines : entry.lines.slice(0, SHOWN_TODOS)
  const more = entry.lines.length - SHOWN_TODOS
  return (
    <li className="overview-todo">
      <div className="overview-todo-head-row">
        {batch.active && <TodoGroupCheckbox label={entry.title} openKeys={openKeys} batch={batch} />}
        <button type="button" className="overview-todo-head" onClick={() => openTodos(entry)}>
          <span className="overview-avatar" aria-hidden="true"><AgentIcon agent={entry.agent} /></span>
          <span className="overview-todo-title">{entry.title}</span>
          <span className="overview-count">{entry.mine + entry.agents > 0 ? t('OverviewView.items', { value1: entry.mine + entry.agents }) : t('OverviewView.allDone')}</span>
          {entry.stale && <span className="overview-badge" title={chatDayAndTime(entry.updatedAt)}>{tr('OverviewView.inactiveForDays', { value1: Math.floor((now - entry.updatedAt) / 86_400_000) })}</span>}
        </button>
      </div>
      <ul className="overview-todo-lines">
        {shown.map((line) => <TodoLineView key={todoKey(entry.conversationId, line.groupId, line.item.id)} entry={entry} line={line} batch={batch} />)}
      </ul>
      {more > 0 && (batch.active
        ? <button type="button" className="link-button overview-todo-more" onClick={onToggleExpand}>{expanded ? t('OverviewView.collapseItems') : t('OverviewView.expandRemainingItems', { value1: more })}</button>
        : <button type="button" className="link-button overview-todo-more" onClick={() => openTodos(entry)}>{tr('OverviewView.more_1303', { more: more })}</button>)}
    </li>
  )
}

function TodoProjectGroupView({ group, now, batch, expanded, onToggleExpand }: { group: TodoProjectGroup; now: number; batch: TodoBatchControl; expanded: boolean; onToggleExpand: () => void }) {
  const label = group.projectPath ? projectName(group.projectPath) : t('ProjectPicker.noProject')
  const openCount = group.mine + group.agents
  const openKeys = group.items.filter((item) => !item.line.item.done).map((item) => item.key)
  const shown = expanded ? group.items : group.items.slice(0, SHOWN_PROJECT_TODOS)
  const more = group.items.length - SHOWN_PROJECT_TODOS
  return (
    <li className="overview-todo overview-todo-project">
      <div className="overview-todo-head-row">
        {batch.active && <TodoGroupCheckbox label={label} openKeys={openKeys} batch={batch} />}
        <div className="overview-todo-project-head">
          <span className="overview-todo-project-mark" aria-hidden="true">
            {group.projectPath ? <ProjectIcon path={group.projectPath} /> : <FolderIcon />}
          </span>
          <span className="overview-todo-title" title={group.projectPath ?? undefined}>{label}</span>
          <span className="overview-count">
            {t('OverviewView.fromConversations', { value1: group.conversationCount })} · {openCount > 0 ? t('OverviewView.items', { value1: openCount }) : t('OverviewView.allDone')}
          </span>
          {group.stale && <span className="overview-badge" title={chatDayAndTime(group.updatedAt)}>{tr('OverviewView.inactiveForDays', { value1: Math.floor((now - group.updatedAt) / 86_400_000) })}</span>}
        </div>
      </div>
      <ul className="overview-todo-lines">
        {shown.map(({ key, entry, line }) => <TodoLineView key={key} entry={entry} line={line} batch={batch} showSource />)}
      </ul>
      {more > 0 && (
        <button type="button" className="link-button overview-todo-more" onClick={onToggleExpand}>
          {expanded ? t('OverviewView.collapseItems') : t('OverviewView.expandRemainingItems', { value1: more })}
        </button>
      )}
    </li>
  )
}

// Before there is any work here, the work already under way in a terminal, to go on with. Not while
// the setup guide offers the same.
function ResumablePanel() {
  const blank = useCore((s) => Object.keys(s.tasks).length === 0 && Object.keys(s.conversations).length === 0)
  const environment = useCore((s) => s.environment)
  const providers = useCore((s) => s.modelProviders)
  const disabled = usePreferences((s) => s.disabledAgents)
  const guiding = usePreferences((s) => s.setup.status === 'active' && s.setup.sessionChoice === 'pending')
  const probes = useProviderProbes((s) => s.probes)
  const sessions = useExternalSessionsWhen(blank)
  if (!blank || guiding || !sessions) return null
  const { count, agents, shown } = resumableSessions(sessions, (agent) => canResume(agent, environment, disabled, providers, probes))
  if (!shown.length) return null
  return (
    <Panel title={t('ResumableSessions.title')} count={count}>
      <p className="resumable-note">{resumableSummary(count, agents)}</p>
      <ResumableSessionList sessions={shown} />
      {count > shown.length && <div className="resumable-more">
        <button type="button" className="link-button" onClick={() => setSettingsOpen(true, 'session-import')}>{t('ResumableSessions.viewAll')}</button>
      </div>}
    </Panel>
  )
}

const WEEKDAY = localized(() => [t('ActivityHeatmap.sun'), t('ActivityHeatmap.mon'), t('routines.tue'), t('ActivityHeatmap.wed'), t('routines.thu'), t('ActivityHeatmap.fri'), t('routines.sat')])
const PANES = localized(() => ([{ value: 'now', label: t('OverviewView.now') }, { value: 'stats', label: t('OverviewView.statistics') }] as const))
const TODO_GROUPINGS = localized(() => ([
  { value: 'conversation' as const, label: t('OverviewView.groupByConversation') },
  { value: 'project' as const, label: t('OverviewView.groupByProject') }
] as const))
const TODO_OWNERS = localized(() => ([
  { value: 'all' as const, label: t('OverviewView.ownerAll') },
  { value: 'user' as const, label: t('OverviewView.ownerUser') },
  { value: 'agent' as const, label: t('OverviewView.ownerAgent') }
] as const))

export function OverviewView() {
  const data = useOverview()
  const [laterOpen, setLaterOpen] = useState(false)
  const filter = useCore((s) => s.overviewFilter)
  // The stats are the overview's other side, where core keeps them.
  const statsSupported = useDashboardSupported()
  const chosenPane = useCore((s) => s.overviewView)
  const pane = statsSupported ? chosenPane : 'now'
  const connected = useCore((s) => s.connection === 'connected')
  const loading = useCore((s) => s.attentionSummaryLoading)
  const mode = useCore((s) => s.attentionSummaryMode)
  const error = useCore((s) => s.attentionSummaryError)
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const runs = useCore((s) => s.squadRuns)
  const todosShown = useTodoOverviewShown()
  const allTodos = useAllTodos()
  const [withArchived, setWithArchived] = useState(false)
  const [moreConversations, setMoreConversations] = useState(false)
  const [moreProjects, setMoreProjects] = useState(false)
  const [todoGrouping, setTodoGrouping] = useState<TodoGrouping>('conversation')
  const [todoOwner, setTodoOwner] = useState<TodoOwnerFilter>('all')
  const [batchMode, setBatchMode] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchNotice, setBatchNotice] = useState<string | null>(null)
  const [selectedTodos, setSelectedTodos] = useState<ReadonlySet<string>>(new Set())
  const [expandedTodoGroups, setExpandedTodoGroups] = useState<ReadonlySet<string>>(new Set())
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const keep = useCallback((itemId: string) => setKept((current) => current.has(itemId) ? current : new Set(current).add(itemId)), [])
  const toggleExpandedTodoGroup = useCallback((groupKey: string) => {
    setExpandedTodoGroups((current) => {
      const next = new Set(current)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])
  const page = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (page.current) page.current.scrollTop = useCore.getState().overviewScroll
  }, [])
  const now = Date.now()
  // Everyone at work across the running rows, for the head.
  const working = useMemo(() => data.running.flatMap((row) => {
    const taskId = rowTaskId(row)
    const task = taskId ? tasks[taskId] : undefined
    const conversation = row.conversationId ? conversations[row.conversationId] : undefined
    const activity = task ? taskActivity(task, conversations, runs) : conversation ? conversationActivity(conversation, conversation.agent) : null
    return activity?.workers ?? []
  }), [data.running, tasks, conversations, runs, getLocale()])
  // What is left to do across conversations: not waiting on anyone, so apart from 等我.
  const todos = overviewTodos(allTodos, conversations, tasks, now, withArchived, kept)
  const filteredTodoEntries = filterOverviewTodos(todos.entries, todoOwner)
  const filteredTodoCount = filteredTodoEntries.reduce((sum, entry) => sum + entry.mine + entry.agents, 0)
  const projectGroups = todoGrouping === 'project' ? groupTodosByProject(filteredTodoEntries) : []
  const selectableTargets = selectableTodoTargets(filteredTodoEntries)
  const activeSelected = batchMode ? pruneTodoSelection(selectedTodos, selectableTargets) : new Set<string>()
  const selectedTargets = selectableTargets.filter((target) => activeSelected.has(target.key))
  const selectedCount = selectedTargets.length
  const selectedConversations = selectedConversationCount(activeSelected, selectableTargets)
  const allTargetsSelected = selectableTargets.length > 0 && selectedCount === selectableTargets.length
  const foldedConversations = Math.max(0, filteredTodoEntries.length - SHOWN_TODO_CONVERSATIONS)
  const visibleTodos = moreConversations ? filteredTodoEntries : filteredTodoEntries.slice(0, SHOWN_TODO_CONVERSATIONS)
  const foldedProjects = Math.max(0, projectGroups.length - SHOWN_TODO_PROJECTS)
  const visibleProjects = moreProjects ? projectGroups : projectGroups.slice(0, SHOWN_TODO_PROJECTS)
  const todoBatch: TodoBatchControl = {
    active: batchMode,
    busy: batchBusy,
    selected: activeSelected,
    toggle: (key) => {
      setBatchNotice(null)
      setSelectedTodos((current) => {
        const next = new Set(current)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
    },
    toggleMany: (keys, checked) => {
      setBatchNotice(null)
      setSelectedTodos((current) => {
        const next = new Set(current)
        for (const key of keys) {
          if (checked) next.add(key)
          else next.delete(key)
        }
        return next
      })
    }
  }
  const exitBatchMode = () => {
    setBatchMode(false)
    setSelectedTodos(new Set())
    setBatchNotice(null)
  }
  const runBatchComplete = async () => {
    if (batchBusy || selectedTargets.length === 0) return
    setBatchBusy(true)
    setBatchNotice(null)
    const targets = [...selectedTargets]
    // Keep completed items on show in place before core broadcasts todos.changed.
    setKept((current) => {
      const next = new Set(current)
      for (const target of targets) next.add(target.key)
      return next
    })
    try {
      const supportsBatch = useCore.getState().rpc?.features.includes('todo-batch-check') ?? false
      const checkOne = async (target: typeof targets[number]): Promise<TodoCheckOutcome> => {
        let missingReason: string | undefined
        const groups = await perform(async (rpc) => {
          try {
            return await rpc.call('todos.check', { id: target.conversationId, groupId: target.groupId, itemId: target.itemId, done: true })
          } catch (error) {
            if (error instanceof RpcError && (error.reason === 'todo-not-found' || error.reason === 'conversation-not-found')) {
              missingReason = error.reason
              return null
            }
            throw error
          }
        })
        return groups ? { ok: true, groups } : { ok: false, reason: missingReason }
      }
      const checkMany = supportsBatch
        ? (chunk: readonly typeof targets[number][]) => perform((rpc) => rpc.call('todos.checkMany', {
            items: chunk.map(({ conversationId, groupId, itemId }) => ({ conversationId, groupId, itemId })),
            done: true
          }))
        : undefined
      const { succeeded, failed } = await completeOverviewTodos(
        targets,
        checkOne,
        (conversationId, groups) => receiveTodos(conversationId, groups),
        checkMany
      )
      if (failed.length > 0) {
        const { retryable, unavailable, alreadyDone } = classifyBatchFailures(failed, getAllTodos(), useCore.getState().conversations)
        const unkept = new Set([...retryable, ...unavailable].map((target) => target.key))
        if (unkept.size > 0) {
          setKept((current) => {
            const next = new Set(current)
            for (const key of unkept) next.delete(key)
            return next
          })
        }
        const completedCount = succeeded.length + alreadyDone.length
        if (retryable.length > 0) {
          setSelectedTodos(new Set(retryable.map((target) => target.key)))
          setBatchNotice(unavailable.length > 0
            ? t('OverviewView.batchCompletePartialFailureAndUnavailable', { value1: completedCount, value2: retryable.length, value3: unavailable.length })
            : t('OverviewView.batchCompletePartialFailure', { value1: completedCount, value2: retryable.length }))
        } else {
          setSelectedTodos(new Set())
          setBatchMode(false)
          if (unavailable.length > 0) {
            setBatchNotice(completedCount > 0
              ? t('OverviewView.batchCompleteSomeUnavailable', { value1: completedCount, value2: unavailable.length })
              : t('OverviewView.batchCompleteUnavailable', { value1: unavailable.length }))
          }
        }
      } else {
        setSelectedTodos(new Set())
        setBatchMode(false)
      }
    } finally {
      setBatchBusy(false)
    }
  }
  const counts = { ...data.counts, todos: todos.mine + todos.agents }
  const ranges = [
    { value: 'mine', label: t('OverviewView.waitingOnMe') },
    ...(todosShown ? [{ value: 'todos', label: t('chatTools.toDos') } as const] : []),
    { value: 'running', label: t('OverviewView.running') }, { value: 'next', label: t('OverviewView.upNext') }, { value: 'unread', label: t('OverviewView.unread') }
  ] as const
  const emptyConfirmed = connected && !loading && !error && mode !== null
  const empty = Object.values(counts).every((count) => count === 0)
  const shows = (range: Exclude<OverviewFilter, null>) => (!filter || filter === range) && counts[range] > 0
  const nextUp = data.next.byTime[0] ?? data.next.later[0]
  const latestUnread = data.unread.at(-1)
  const foot: Record<Exclude<OverviewFilter, null>, ReactNode> = {
    mine: data.counts.mine > 0 ? waitBreakdown(data.mine) : t('OverviewView.nothingWaitingOnYou'),
    todos: counts.todos > 0 ? [todos.mine > 0 && t('OverviewView.itemsForYou', { value1: todos.mine }), todos.agents > 0 && t('OverviewView.itemsAgentCanContinue', { value1: todos.agents })].filter(Boolean).join(' · ') : t('OverviewView.noToDos'),
    running: working.length > 0
      ? <WorkingSummary activity={{ state: 'running', workers: working, detail: null }} detail={false} />
      : data.counts.running > 0 ? t('OverviewView.starting') : t('OverviewView.nothingRunning'),
    next: nextUp ? t('OverviewView.next', { value1: scheduleTime(nextUp.at, now) }) : data.next.byCondition.length > 0 ? t('OverviewView.waitingForConditions', { value1: data.next.byCondition.length }) : t('OverviewView.nothingScheduled'),
    unread: latestUnread ? t('OverviewView.latest', { value1: agoText(latestUnread.at, now) }) : t('OverviewView.allRead')
  }
  const mine = shows('mine') && <Panel title={t('OverviewView.needsMe')} count={data.counts.mine}><Rows rows={data.mine} section="mine" /></Panel>
  const todoPanelActions = todos.entries.length > 0 ? (
    <>
      <Segmented labelId="overview-todo-grouping" value={todoGrouping} options={TODO_GROUPINGS} onChange={(next) => {
        setTodoGrouping(next)
        setBatchNotice(null)
      }} />
      <span id="overview-todo-grouping" hidden>{t('OverviewView.todoViewMode')}</span>
      <button
        type="button"
        className={batchMode ? 'button' : 'button ghost'}
        aria-pressed={batchMode}
        disabled={batchBusy || (!batchMode && counts.todos === 0)}
        onClick={() => {
          if (batchMode) exitBatchMode()
          else {
            setBatchMode(true)
            setBatchNotice(null)
          }
        }}
      >
        {t('OverviewView.batchComplete')}
      </button>
    </>
  ) : undefined
  const todoPanel = todosShown && (!filter || filter === 'todos') && (todos.entries.length > 0 || todos.archived > 0 || batchNotice !== null) && (
    <Panel title={t('chatTools.toDos')} count={filteredTodoCount} actions={todoPanelActions}>
      {todos.entries.length > 0 ? <KeepChecked.Provider value={keep}>
        <div className="overview-todo-toolbar">
          <Segmented labelId="overview-todo-owner" value={todoOwner} options={TODO_OWNERS} disabled={batchBusy} onChange={(next) => {
            if (batchBusy) return
            setTodoOwner(next)
            setSelectedTodos((current) => pruneTodoSelection(current, selectableTodoTargets(filterOverviewTodos(todos.entries, next))))
            setBatchNotice(null)
          }} />
          <span id="overview-todo-owner" hidden>{t('OverviewView.todoOwnerFilter')}</span>
        </div>
        {batchMode && (
          <div className="overview-todo-batch" role="region" aria-label={t('OverviewView.batchComplete')}>
            <button
              type="button"
              className="link-button overview-todo-select-all"
              disabled={batchBusy || selectableTargets.length === 0}
              onClick={() => todoBatch.toggleMany(selectableTargets.map((target) => target.key), !allTargetsSelected)}
            >
              {allTargetsSelected ? t('OverviewView.clearSelection') : t('OverviewView.selectAllCurrent')}
            </button>
            <span className="overview-todo-batch-count" aria-live="polite">
              {selectedConversations > 1
                ? t('OverviewView.selectedAcrossConversations', { value1: selectedCount, value2: selectedConversations })
                : t('OverviewView.selectedCount', { value1: selectedCount })}
            </span>
            <div className="overview-actions">
              <button type="button" className="button ghost" disabled={batchBusy} onClick={exitBatchMode}>{t('ChatCommandSettings.cancel')}</button>
              <button type="button" className="button primary" disabled={batchBusy || selectedCount === 0} onClick={() => void runBatchComplete()}>
                {batchBusy ? t('OverviewView.markingSelectedDone') : t('OverviewView.markSelectedDone', { value1: selectedCount })}
              </button>
            </div>
          </div>
        )}
        {batchNotice && <p className="overview-todo-notice" role="alert">{batchNotice}</p>}
        {filteredTodoEntries.length === 0 ? (
          <p className="overview-todo-empty muted">{t('OverviewView.noMatchingToDos')}</p>
        ) : todoGrouping === 'project' ? (
          <>
            <ul className="overview-todos">
              {visibleProjects.map((group) => (
                <TodoProjectGroupView
                  key={group.key || '__none__'}
                  group={group}
                  now={now}
                  batch={todoBatch}
                  expanded={expandedTodoGroups.has(`project:${group.key}`)}
                  onToggleExpand={() => toggleExpandedTodoGroup(`project:${group.key}`)}
                />
              ))}
            </ul>
            {foldedProjects > 0 && <button type="button" className="overview-day overview-disclosure" aria-expanded={moreProjects}
              onClick={() => setMoreProjects(!moreProjects)}>{t('OverviewView.remainingProjects', { value1: foldedProjects })}</button>}
          </>
        ) : (
          <>
            <ul className="overview-todos">
              {visibleTodos.map((entry) => (
                <TodoEntryView
                  key={entry.conversationId}
                  entry={entry}
                  now={now}
                  batch={todoBatch}
                  expanded={expandedTodoGroups.has(`conversation:${entry.conversationId}`)}
                  onToggleExpand={() => toggleExpandedTodoGroup(`conversation:${entry.conversationId}`)}
                />
              ))}
            </ul>
            {foldedConversations > 0 && <button type="button" className="overview-day overview-disclosure" aria-expanded={moreConversations}
              onClick={() => setMoreConversations(!moreConversations)}>{t('OverviewView.remainingConversations', { value1: foldedConversations })}</button>}
          </>
        )}
      </KeepChecked.Provider> : batchNotice && <p className="overview-todo-notice" role="alert">{batchNotice}</p>}
      {todos.archived > 0 && <button type="button" className="overview-day overview-disclosure" aria-expanded={withArchived}
        disabled={batchBusy}
        onClick={() => {
          if (batchBusy) return
          const next = !withArchived
          setWithArchived(next)
          setBatchNotice(null)
          if (!next) {
            const visible = overviewTodos(allTodos, conversations, tasks, now, false, kept)
            setSelectedTodos((current) => pruneTodoSelection(current, selectableTodoTargets(filterOverviewTodos(visible.entries, todoOwner))))
          }
        }}>{tr('OverviewView.itemsInArchivedConversations', { value1: withArchived ? t('OverviewView.hide') : t('OverviewView.include'), value2: todos.archived })}</button>}
    </Panel>
  )
  const unread = shows('unread') && <Panel title={t('OverviewView.unread')} count={data.counts.unread}><Rows rows={data.unread} section="unread" /></Panel>
  const running = shows('running') && <Panel title={t('ChatTodos.inProgress')} count={data.counts.running}><Rows rows={data.running} section="running" /></Panel>
  const next = shows('next') && <Panel title={t('OverviewView.upNext')} count={data.counts.next}>
    {data.next.byTime.length > 0 && <><h4 className="overview-day">{t('OverviewView.today')}</h4><Timeline rows={data.next.byTime} time={(row) => timeOfDay(row.at)} next={nextUp?.key} /></>}
    {data.next.later.length > 0 && <>
      <button type="button" className="overview-day overview-disclosure" aria-expanded={laterOpen} onClick={() => setLaterOpen(!laterOpen)}>{tr('OverviewView.itemsTomorrowOrLater', { value1: data.next.later.length })}</button>
      {laterOpen && laterByDay(data.next.later, now).map(({ day, rows }) => <div key={day}>
        <h4 className="overview-day">{day}</h4>
        <Timeline rows={rows} time={(row) => timeOfDay(row.at)} next={nextUp?.key} />
      </div>)}
    </>}
    {data.next.byCondition.length > 0 && <><h4 className="overview-day">{t('OverviewView.waitingForConditions_1328')}</h4><Timeline rows={data.next.byCondition} time={() => ''} /></>}
  </Panel>
  const today = new Date(now)
  return (
    <section ref={page} className="worktrees-page overview-page" aria-label={t('OverviewEntry.overview_1276')} onScroll={(event) => setOverviewScroll(event.currentTarget.scrollTop)}>
      <header className="worktrees-header">
        <div className="worktrees-heading">
          <h2>{t('OverviewEntry.overview_1276')}</h2>
          <p className="muted">{tr('OverviewView.todayDate', { value1: today.getMonth() + 1, value2: today.getDate(), value3: WEEKDAY[today.getDay()] })}</p>
        </div>
        {statsSupported && <>
          <Segmented labelId="overview-pane" value={pane} options={PANES} onChange={(next) => {
            setOverviewView(next)
            if (page.current) page.current.scrollTop = 0
          }} />
          <span id="overview-pane" hidden>{t('OverviewView.overviewContent')}</span>
        </>}
      </header>
      {pane === 'stats' ? <DashboardPanel /> : <>
      {!connected && <p className="attention-notice muted" role="status">{tr('OverviewView.notConnectedToCoreItemsAreNotUp', { value1: !empty ? t('OverviewView.showingTheLatestReceivedInformation') : t('OverviewView.workOverviewAppearsAfterConnecting') })}</p>}
      {connected && loading && <p className="attention-notice muted" role="status">{t('OverviewView.loadingPendingItems')}</p>}
      {mode === 'limited' && <p className="attention-notice muted">{t('OverviewView.currentCoreProvidesIncompleteTaskChatDetails')}</p>}
      {error && <div className="attention-notice attention-error" role="alert">
        <div>{tr('OverviewView.chatSummariesFailedToLoadItemsMayBe', { value1: <span className="muted">{error}</span> })}</div>
        <button type="button" className="button ghost" disabled={!connected || loading} onClick={() => void refreshAttentionSummaries()}>{t('ChatContextMenu.retry')}</button><SupportActions error={error} />
      </div>}
      <div className="overview-kpis" role="group" aria-label={t('OverviewView.workScope')} data-count={ranges.length}>
        {ranges.map(({ value, label }) => <button type="button" key={value} className="overview-kpi" aria-pressed={filter === value}
          aria-label={`${label} ${counts[value]}`} data-waiting={value === 'mine' && data.counts.mine > 0 ? '' : undefined}
          onClick={() => {
            setOverviewFilter(filter === value ? null : value)
            if (page.current) page.current.scrollTop = 0
          }}>
          <span className="overview-kpi-label">{label}</span>
          <span className="overview-kpi-value">{counts[value]}</span>
          <span className="overview-kpi-foot">{foot[value]}</span>
        </button>)}
      </div>
      {/* What the user acts on to the left, what they only follow to the right; one column when
          only one side has anything, or when the pane is narrow. */}
      <div className="overview-grid" data-columns={(mine || todoPanel || unread) && (running || next) ? 2 : 1}>
        {(mine || todoPanel || unread) && <div className="overview-column">{mine}{todoPanel}{unread}</div>}
        {(running || next) && <div className="overview-column">{running}{next}</div>}
      </div>
      {empty && emptyConfirmed && <>
        <ResumablePanel />
        <p className="attention-empty muted">{t('OverviewView.noWorkInProgress')}</p>
      </>}
      </>}
    </section>
  )
}
