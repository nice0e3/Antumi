import { SourceUpdatesPanel, SourceCommentBadge } from './SourceUpdatesPanel'
import { getLocale, localized, t, tr } from '../i18n'
import { useCallback, useEffect, useMemo, useState, type DragEvent, type MouseEvent } from 'react'
import { create } from 'zustand'
import { AGENT_KINDS, type AgentKind, manualMoves, type Task, type TaskStatus } from '@antumi/protocol'
import { timeAgo } from '../conversation-state'
import { selectTask, setNewTaskOpen, useCore } from '../core-store'
import { agentLabel, STATUS_LABEL } from '../labels'
import { setPreference, TASK_SORTS, usePreferences } from '../preferences'
import { isShortcut, recordingShortcut, useShortcutLabel } from '../keyboard-shortcuts'
import { boardLanes, boardProjects, boardTasks, canDropOn, type BoardColumn, type BoardFilter, type BoardView, type TaskSort } from '../task-board'
import { waitingOn } from '../task-waiting'
import { saveTaskText } from '../unsaved-edits'
import { ChatPicker } from './ChatPicker'
import { menuPoint, type MenuPoint } from './ContextMenu'
import { AgentAvatar } from './AgentAvatar'
import { AgentIcon, SquadIcon } from './icons'
import { executorValue, pickedExecutor, useTaskProfile } from './TaskExecutorPicker'
import { projectName, projectNames } from './ProjectPicker'
import { ProjectIcon } from './ProjectIcon'
import { Segmented } from './SettingsControls'
import { StatusIcon } from './StatusIcon'
import { cardAction, moveTask, TaskContextMenu, useChatTurn } from './TaskActions'
import { TaskAlerts } from './TaskAlerts'
import { openQuickAdd, TaskQuickAdd } from './TaskQuickAdd'
import { TitleEditor } from './TitleEditor'
import { TaskActivity } from './TaskActivity'
import { TaskDependencies } from './TaskDependencies'
import { useTaskActivity } from '../work-activity'
import { PullRequestChip } from './PullRequestChip'
import { livePullRequests, usePullRequests } from '../pull-requests'
import { PluginBadges, useHasBadges } from './PluginBadges'

// The way back from a task to the board, at the start of its header; Esc goes there too.
export function BoardCrumb() {
  return (
    <span className="board-crumb">
      <button type="button" className="board-crumb-link" data-tooltip={t('TaskBoard.backToTaskBoardEsc')} onClick={() => selectTask(null)}>{t('GitInspector.task')}</button>
      <span className="board-crumb-sep" aria-hidden="true">/</span>
    </span>
  )
}

const SORT_LABEL: Record<TaskSort, string> = localized(() => ({ recent: t('TaskBoard.byRecentActivity'), created: t('TaskBoard.byCreationTime'), title: t('TaskBoard.byTitle') }))

// Kept while a task is open, so going back finds the board as it was left.
const useBoardFilter = create<BoardFilter & { allDone: boolean }>(() => ({ query: '', project: null, agent: null, profile: null, allDone: false }))

export function TaskBoard() {
  const newTaskKey = useShortcutLabel('new-task')
  const tasks = useCore((s) => s.tasks)
  const filter = useBoardFilter()
  const view = usePreferences((p) => p.taskBoardView)
  const sort = usePreferences((p) => p.taskSort)
  const abandoned = usePreferences((p) => p.showAbandonedTasks)
  const list = useMemo(() => Object.values(tasks), [tasks, getLocale()])
  const { columns, rows, hidden } = useMemo(
    () => boardTasks(list, filter, sort, { abandoned, allDone: filter.allDone }),
    [list, filter, sort, abandoned, getLocale()]
  )
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const menuTask = menu ? tasks[menu.id] : undefined
  const narrowed = filter.query.trim() !== '' || filter.project !== null || filter.agent !== null || filter.profile != null
  const now = Date.now()
  // The task just written down, lit for a moment where it lands.
  const [freshId, setFreshId] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<TaskStatus | null>(null)

  const endDrag = useCallback(() => {
    setDragId(null)
    setDropTarget(null)
  }, [])
  // Not text/plain: a text field the card passes over would take the task id as typed text.
  const beginDrag = useCallback((id: string, event: DragEvent<HTMLElement>) => {
    setDragId(id)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-antumi-task', id)
  }, [])

  function dropZone(status: TaskStatus, project?: string | null) {
    const allowed = dragId !== null && canDropOn(tasks, dragId, status, project)
    return {
      'data-drop-allowed': allowed || undefined,
      'data-drop-target': (allowed && dropTarget === status) || undefined,
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!allowed) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setDropTarget(status)
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null)
      },
      onDrop(event: DragEvent<HTMLElement>) {
        event.preventDefault()
        if (allowed) void moveTask(dragId, status)
        endDrag()
      }
    }
  }

  // N writes a task down, unless it is being typed somewhere or a dialog or menu is up.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || recordingShortcut() || !isShortcut('quick-add-task', event)) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="menu"], dialog')) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      openQuickAdd()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const renderTask = (task: Task) => (
    <TaskCard
      key={task.id}
      view={view}
      task={task}
      tasks={tasks}
      now={now}
      fresh={freshId === task.id}
      renaming={renamingId === task.id}
      menuOpen={menu?.id === task.id}
      draggable={(view === 'board' || view === 'swimlanes') && renamingId !== task.id && manualMoves(task.status).length > 0}
      dragging={dragId === task.id}
      onDragBegin={beginDrag}
      onDragEnd={endDrag}
      onRenamed={() => setRenamingId(null)}
      onMenu={(at) => setMenu({ id: task.id, at })}
    />
  )
  const quickAdd = <TaskQuickAdd onCreated={setFreshId} />
  const empty = <p className="task-board-column-empty">{narrowed ? t('DependencyPicker.noMatchingTasks') : t('TaskBoard.empty')}</p>
  const more = hidden > 0 && (
    <button type="button" className="task-board-more" onClick={() => useBoardFilter.setState({ allDone: true })}>{tr('TaskBoard.showEarlier', { hidden })}</button>
  )

  function renderRows() {
    if (!rows.length) return empty
    if (view === 'list') {
      return <ul className="task-board-list">{rows.map((task) => <li key={task.id}>{renderTask(task)}</li>)}</ul>
    }
    if (view === 'table') {
      return (
        <table className="task-board-table">
          <thead><tr>
            <th scope="col">{t('ConversationList.title')}</th>
            <th scope="col">{t('TaskActions.status')}</th>
            <th scope="col">{t('ConversationPeek.projects')}</th>
            <th scope="col">{t('NewTaskDialog.assignee')}</th>
            <th scope="col">{t('ConversationList.recentActivity')}</th>
            <th scope="col">{t('TaskBoard.action')}</th>
          </tr></thead>
          <tbody>{rows.map(renderTask)}</tbody>
        </table>
      )
    }
    return (
      <table className="task-board-lanes" style={{ minWidth: 144 + 240 * columns.length, maxWidth: 144 + 400 * columns.length }}>
        <thead><tr>
          <th scope="col">{t('TaskBoard.primaryProject')}</th>
          {columns.map((column) => (
            <th scope="col" key={column.status} data-status={column.status}>
              <span className="task-board-column-title"><ColumnTitle column={column} /></span>
            </th>
          ))}
        </tr></thead>
        <tbody>
          {boardLanes(rows).map(([project, lane]) => (
            <tr key={project ?? ''}>
              <th scope="row" title={project ?? undefined}>
                {project ? <><ProjectIcon path={project} />{projectName(project)}</> : t('ProjectPicker.noProject')}
              </th>
              {columns.map(({ status }) => (
                <td key={status} data-status={status} {...dropZone(status, project)}>{lane[status]?.map(renderTask)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )
  }

  return (
    <section className="task-board" aria-label={t('GitInspector.task')}>
      <header className="task-board-header">
        <h2>{t('GitInspector.task')}</h2>
        <span id="task-board-view" hidden>{t('TaskBoard.view')}</span>
        <Segmented<BoardView>
          labelId="task-board-view"
          value={view}
          options={[
            { value: 'board', label: t('TaskBoard.board') },
            { value: 'list', label: t('TaskBoard.list') },
            { value: 'table', label: t('TaskBoard.table') },
            { value: 'swimlanes', label: t('TaskBoard.swimlanes') }
          ]}
          onChange={(next) => setPreference('taskBoardView', next)}
        />
        <input
          className="input task-board-search"
          type="search"
          aria-label={t('DependencyPicker.searchTasks')}
          placeholder={t('TaskBoard.titleSourceKeyOrTaskId')}
          value={filter.query}
          onChange={(event) => useBoardFilter.setState({ query: event.target.value })}
        />
        <ProjectFilter tasks={list} value={filter.project} />
        <AgentFilter tasks={list} agent={filter.agent} profile={filter.profile ?? null} />
        <span className="task-board-spacer" />
        <button
          type="button"
          className="task-board-chip"
          aria-pressed={abandoned}
          onClick={() => setPreference('showAbandonedTasks', !abandoned)}
        >{t('ChatRequestCards.cancelled')}</button>
        <SortButton value={sort} />
        <button type="button" className="button primary task-board-new" onClick={() => setNewTaskOpen(true)}>{tr('TaskBoard.newTask', { value1: <span className="task-board-key">{newTaskKey}</span> })}</button>
      </header>
      {view === 'board' ? (
        <TaskDependencies columns={columns}>
          <div className="task-board-columns">
            {columns.map((column) => (
              <section key={column.status} className="task-board-column" aria-label={STATUS_LABEL[column.status]} data-status={column.status} {...dropZone(column.status)}>
                <h3 className="task-board-column-title"><ColumnTitle column={column} /></h3>
                {column.status === 'pending' ? quickAdd : column.total === 0 && empty}
                {column.tasks.map(renderTask)}
                {column.status === 'done' && more}
              </section>
            ))}
          </div>
        </TaskDependencies>
      ) : (
        <div className="task-board-rows">
          {quickAdd}
          {renderRows()}
          {more}
        </div>
      )}
      {menu && menuTask && (
        <TaskContextMenu task={menuTask} at={menu.at} onClose={closeMenu} onRename={() => setRenamingId(menuTask.id)} />
      )}
    </section>
  )
}

function ColumnTitle({ column }: { column: BoardColumn }) {
  return (
    <>
      <StatusIcon status={column.status} decorative />
      <span>{STATUS_LABEL[column.status]}</span>
      <span className="count">{column.total}</span>
    </>
  )
}

function TaskCard({ view, task, tasks, now, fresh, renaming, menuOpen, draggable, dragging, onDragBegin, onDragEnd, onRenamed, onMenu }: {
  view: BoardView
  task: Task
  tasks: Readonly<Record<string, Task>>
  now: number
  fresh: boolean
  renaming: boolean
  menuOpen: boolean
  draggable: boolean
  dragging: boolean
  onDragBegin: (id: string, event: DragEvent<HTMLElement>) => void
  onDragEnd: () => void
  onRenamed: () => void
  onMenu: (at: MenuPoint) => void
}) {
  const turn = useChatTurn(task)
  const activity = useTaskActivity(task)
  const pullRequests = livePullRequests(usePullRequests(task.id))
  const dependencies = task.dependsOn.map((id) => tasks[id]).filter((dependency) => dependency !== undefined)
  const profile = useTaskProfile(task)
  const squadName = useCore((s) => task.squadId ? s.squads[task.squadId]?.name : undefined)
  const action = cardAction(task, dependencies, turn, pullRequests, profile)
  // A chat task that has not started its work: planning, or holding the plan it saved.
  const planning = task.status === 'pending' && task.conversationId !== null
  const hasBadges = useHasBadges('task', task.id)
  const assignee = task.squadId ? squadName ?? t('NewTaskDialog.developmentSquad')
    : profile?.name ?? (task.agent ? agentLabel(task.agent) : t('TaskExecutorPicker.chooseLater'))
  const projects = projectNames(task.repos.map((repo) => repo.path))
  const attributes = {
    className: 'task-card',
    'data-task-id': task.id,
    'data-menu-open': menuOpen || undefined,
    'data-fresh': fresh || undefined,
    'data-abandoned': task.status === 'abandoned' || undefined,
    onClick(event: MouseEvent<HTMLElement>) {
      if (!renaming && !(event.target instanceof Element && event.target.closest('.task-card-action'))) selectTask(task.id)
    },
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault()
      onMenu(menuPoint(event))
    }
  }
  const summary = (
    <>
      {renaming ? (
        <TitleEditor title={task.title} label={t('NewTaskDialog.taskTitle')} onSave={(title) => saveTaskText(task.id, 'title', title)} onDone={onRenamed} />
      ) : (
        <button type="button" className="task-card-title" title={task.title}>
          {task.title}
          {dependencies.length > 0 && <span className="visually-hidden">{t('TaskBoard.dependencies', { titles: dependencies.map((dependency) => dependency.title).join(getLocale() === 'en' ? ', ' : '、') })}</span>}
        </button>
      )}
      {(planning || task.source || pullRequests.length > 0 || waitingOn(task, tasks) > 0 || hasBadges) && (
        <span className="task-card-tags">
          {task.source && <><span className="task-tag mono">{task.source.key}</span><SourceCommentBadge target={{ kind: 'task', id: task.id }} /></>}
          {task.sourceInvestigationOnly && task.status === 'pending' && <span className="task-tag">{t('TaskBoard.sourceInvestigation')}</span>}
          {pullRequests.map((link) => <PullRequestChip key={link.repoPath} link={link} />)}
          {planning && <span className="task-tag task-tag-refining">{task.plan && !task.plan.approved ? t('TaskBoard.planSaved') : t('TaskBoard.planning')}</span>}
          {waitingOn(task, tasks) > 0 && <span className="task-tag">{t('TaskBoard.waitingForDependencies')}</span>}
          <PluginBadges kind="task" id={task.id} />
        </span>
      )}
      <TaskAlerts task={task} />
      {activity && <TaskActivity activity={activity} />}
    </>
  )
  const assigneeIcon = <span className="task-card-agent" title={assignee}>{task.squadId ? <SquadIcon /> : profile ? <AgentAvatar id={profile.id} /> : <AgentIcon agent={task.agent} />}</span>
  const time = <span className="task-card-time">{timeAgo(task.updatedAt, now)}</span>
  const button = action && (
    <span className="task-card-action">
      <button
        type="button"
        className="button"
        aria-disabled={action.reason !== null}
        data-tooltip={action.reason ? t('TaskBoard.cannotYet', { value1: action.label, value2: action.reason }) : action.hint}
        onClick={() => {
          if (!action.reason) action.run()
        }}
      >
        {action.label}
      </button>
    </span>
  )
  if (view === 'table') {
    return (
      <tr {...attributes}>
        <td><div className="task-card-summary">{summary}</div></td>
        <td><span className="status-pill" data-status={task.status}><StatusIcon status={task.status} decorative />{STATUS_LABEL[task.status]}</span></td>
        <td title={projects}>{projects}</td>
        <td>
          {task.squadId || profile || task.agent
            ? <span className="task-card-meta" title={assignee}>{assigneeIcon}<span className="task-card-assignee">{assignee}</span></span>
            : assignee}
        </td>
        <td>{time}</td>
        <td>{button}</td>
      </tr>
    )
  }
  return (
    <article
      {...attributes}
      data-dragging={dragging || undefined}
      draggable={draggable}
      onDragStart={(event) => onDragBegin(task.id, event)}
      onDragEnd={onDragEnd}
    >
      {view === 'list' ? (
        <>
          <StatusIcon status={task.status} />
          <div className="task-card-summary">{summary}</div>
        </>
      ) : summary}
      <span className="task-card-meta">
        {assigneeIcon}
        <span className="task-card-project" title={projects}>{projects}</span>
        {time}
      </span>
      {button}
    </article>
  )
}

// The board's filters and sort are the app's pickers, as wide as what they say and opening below.
function ProjectFilter({ tasks, value }: { tasks: readonly Task[]; value: string | null }) {
  const projects = useMemo(() => boardProjects(tasks), [tasks, getLocale()])
  if (projects.length < 2 && value === null) return null
  return (
    <ChatPicker
      label={t('TaskBoard.filterByProject')}
      value={value ?? ''}
      placeholder={t('TaskBoard.allProjects')}
      options={[{ value: '', label: t('TaskBoard.allProjects') }, ...projects.map((project) => ({ value: project, label: projectName(project), description: project }))]}
      size="large"
      placement="below"
      onChange={(project) => useBoardFilter.setState({ project: project || null })}
    />
  )
}

// By the agent a task runs on, or by the saved agent it is given to.
function AgentFilter({ tasks, agent, profile }: { tasks: readonly Task[]; agent: AgentKind | null; profile: string | null }) {
  const profiles = useCore((s) => s.agentProfiles)
  const used = AGENT_KINDS.filter((each) => tasks.some((task) => task.agent === each))
  const given = [...new Set(tasks.flatMap((task) => task.profileId ? [task.profileId] : []))].flatMap((id) => profiles[id] ? [profiles[id]] : [])
  if (used.length + given.length < 2 && agent === null && profile === null) return null
  return (
    <ChatPicker
      label={t('TaskBoard.filterByAgent')}
      value={executorValue({ agent, profileId: profile })}
      placeholder={t('TaskBoard.allAgents')}
      options={[
        { value: '', label: t('TaskBoard.allAgents') },
        ...given.map((each) => ({ value: executorValue({ agent: null, profileId: each.id }), label: each.name, icon: <AgentAvatar id={each.id} /> })),
        ...used.map((each) => ({ value: each, label: agentLabel(each), icon: <AgentIcon agent={each} /> }))
      ]}
      size="large"
      placement="below"
      onChange={(value) => {
        const picked = pickedExecutor(value)
        if (picked.kind === 'profile') useBoardFilter.setState({ agent: null, profile: picked.id })
        else useBoardFilter.setState({ agent: picked.kind === 'agent' ? AGENT_KINDS.find((each) => each === picked.agent) ?? null : null, profile: null })
      }}
    />
  )
}

function SortButton({ value }: { value: TaskSort }) {
  return (
    <ChatPicker
      label={t('ConversationList.sortBy')}
      value={value}
      placeholder={SORT_LABEL[value]}
      options={TASK_SORTS.map((sort) => ({ value: sort, label: SORT_LABEL[sort] }))}
      size="large"
      placement="below"
      align="end"
      onChange={(picked) => {
        const sort = TASK_SORTS.find((each) => each === picked)
        if (sort) setPreference('taskSort', sort)
      }}
    />
  )
}
