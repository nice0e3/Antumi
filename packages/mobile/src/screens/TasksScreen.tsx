import { memo, useMemo, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ListTodo, Plus } from 'lucide-react-native'
import type { Conversation, Task } from '@antumi/protocol'
import { conversationStatus } from '../conversation-rows'
import { MoreRow, ROW_STATUS_INSET, SmallButton, STATE_WORDS } from '../components/conversation-row'
import { ProjectFilter } from '../components/project-filter'
import { useSavedFace } from '../components/agent-face'
import { RingedAvatar } from '../components/ringed-avatar'
import { TabScreen } from '../components/tab-screen'
import { TaskGlyph } from '../components/task-glyph'
import { AgentTile, EmptyState, IconButton, ListGroup, RowDivider, confirmTap, tap } from '../components/ui'
import { locale, strings, t } from '../i18n'
import { folderName } from '../labels'
import { push } from '../navigation'
import { useProjectFilter } from '../project-filter'
import { finishTask, refresh, useSession } from '../session'
import { taskActions, taskByline, taskProject, taskProjects, taskSections } from '../task-board'
import { space, type, useTheme } from '../theme'
import { requestText, tasksToReview } from '../waiting-items'

// Pending tasks shown before the rest fold behind a row, and finished ones per tap on theirs.
const PENDING = 5
const FINISHED = 30

const open = (task: Task) => push({ name: 'task', id: task.id })

// The task board: what is back for review first, accepted or sent back in place, then what runs,
// then what is still to start; finished tasks fold into one row, in a group of its own.
export function TasksScreen() {
  const tasks = useSession((s) => s.tasks)
  const online = useSession((s) => s.status === 'online')
  const operates = useSession((s) => s.status === 'online' && s.welcome?.access === 'operate')
  const [pendingOpen, setPendingOpen] = useState(false)
  const [finishedShown, setFinishedShown] = useState(0)
  const list = useMemo(() => Object.values(tasks), [tasks])
  const projects = useMemo(() => taskProjects(list, locale), [list])
  const { project, setProject } = useProjectFilter('tasks', projects)
  const sections = useMemo(() => taskSections(list, project), [list, project])
  const review = tasksToReview(tasks)
  const pending = pendingOpen ? sections.pending : sections.pending.slice(0, PENDING)
  const closedOnly = sections.finished.every((task) => task.status === 'done')
  const fold = sections.finished.length > 0 ? [
    <MoreRow key="finished" leading={<TaskGlyph status="done" />} expanded={finishedShown > 0}
      label={t(closedOnly ? 'tasksFinished' : 'tasksClosed', { count: sections.finished.length })}
      onPress={() => setFinishedShown(finishedShown > 0 ? 0 : FINISHED)} />,
    ...sections.finished.slice(0, finishedShown).map((task) => <TaskRow key={task.id} task={task} />),
    ...(finishedShown > 0 && sections.finished.length > finishedShown
      ? [<MoreRow key="more-finished" label={t('moreTasks', { count: sections.finished.length - finishedShown })} onPress={() => setFinishedShown(finishedShown + FINISHED)} />]
      : [])
  ] : []
  const empty = sections.review.length + sections.running.length + sections.pending.length + sections.finished.length === 0
  return (
    <TabScreen title={t('tabTasks')} note={review > 0 ? t('reviewNote', { count: review }) : undefined} onRefresh={online ? refresh : undefined}
      actions={operates ? <IconButton icon={Plus} label={t('newTask')} onPress={() => push({ name: 'newTask' })} /> : undefined}>
      <ProjectFilter projects={projects} project={project} onChange={setProject} />
      {empty ? <EmptyState icon={ListTodo} title={t(project ? 'noProjectTasks' : 'noTasks')} /> : null}
      {sections.review.length > 0 ? (
        <ListGroup title={strings.status.review} count={sections.review.length} leading={<TaskGlyph status="review" />}>
          {sections.review.map((task) => <ReviewCard key={task.id} task={task} />)}
        </ListGroup>
      ) : null}
      {sections.running.length > 0 ? (
        <ListGroup title={strings.status.running} count={sections.running.length} leading={<TaskGlyph status="running" />}>
          {sections.running.map((task) => <TaskRow key={task.id} task={task} />)}
        </ListGroup>
      ) : null}
      {sections.pending.length > 0 ? (
        <ListGroup title={strings.status.pending} count={sections.pending.length} leading={<TaskGlyph status="pending" />}>
          {pending.map((task) => <TaskRow key={task.id} task={task} />)}
          {sections.pending.length > PENDING ? (
            <MoreRow key="more-pending" label={pendingOpen ? t('showFewer') : t('moreTasks', { count: sections.pending.length - PENDING })}
              expanded={pendingOpen} onPress={() => setPendingOpen(!pendingOpen)} />
          ) : null}
        </ListGroup>
      ) : null}
      {fold.length > 0 ? <ListGroup>{fold}</ListGroup> : null}
    </TabScreen>
  )
}

// A task back for review: who did it where, and accepting or sending it back right on the card.
function ReviewCard({ task }: { task: Task }) {
  const theme = useTheme()
  const tasks = useSession((s) => s.tasks)
  const profiles = useSession((s) => s.agents)
  const face = useSavedFace(task.profileId)
  const operates = useSession((s) => s.status === 'online' && s.welcome?.access === 'operate')
  const [busy, setBusy] = useState(false)
  const actions = taskActions(task, tasks, operates).map(({ action }) => action)
  const accept = async () => {
    confirmTap()
    setBusy(true)
    await finishTask(task.id)
    setBusy(false)
  }
  return (
    <Pressable accessibilityRole="button" onPress={() => { tap(); open(task) }}
      style={({ pressed }) => [styles.card, { backgroundColor: pressed ? theme.press : theme.surface }]}>
      <RowDivider inset={CARD_PADDING} />
      <Text style={[type.rowTitle, styles.strong, { color: theme.text }]} numberOfLines={1}>{task.title}</Text>
      <View style={styles.byline}>
        {task.agent ? <AgentTile agent={task.agent} face={face} /> : null}
        <Text style={[type.rowSub, styles.fill, { color: theme.textMuted }]} numberOfLines={1}>{taskByline(task, profiles)}</Text>
      </View>
      {actions.length > 0 ? (
        <View style={styles.cardActions}>
          {/* Sending back takes a sentence, written on the task's page. */}
          {actions.includes('sendBack') ? <SmallButton label={t('sendBack')} disabled={busy} onPress={() => { tap(); push({ name: 'task', id: task.id, sendBack: true }) }} /> : null}
          {actions.includes('accept') ? <SmallButton label={t('accept')} primary busy={busy} disabled={busy} onPress={() => void accept()} /> : null}
        </View>
      ) : null}
    </Pressable>
  )
}

// What a running task's chat is at: waiting on the user or its current step, else who and where.
function runningLine(chat: Conversation | undefined, byline: string): { text: string; tone: 'waiting' | 'running' | 'muted' } {
  if (chat && conversationStatus(chat) === 'waiting') {
    return { text: `${t(STATE_WORDS[chat.chat?.request?.kind === 'question' ? 'question' : 'approval'])} · ${requestText(chat)}`, tone: 'waiting' }
  }
  const doing = chat && conversationStatus(chat) === 'running' ? chat.chat?.doing?.title : undefined
  return doing ? { text: doing, tone: 'running' } : { text: byline, tone: 'muted' }
}

const TaskRow = memo(function TaskRow({ task }: { task: Task }) {
  const theme = useTheme()
  const chat = useSession((s) => task.conversationId ? s.conversations[task.conversationId] : undefined)
  const profiles = useSession((s) => s.agents)
  const face = useSavedFace(task.profileId)
  const running = task.status === 'running'
  const line = running ? runningLine(chat, taskByline(task, profiles)) : null
  const status = chat ? conversationStatus(chat) : null
  const project = taskProject(task)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[task.title, strings.status[task.status], line?.text].filter(Boolean).join(' · ')}
      onPress={() => { tap(); open(task) }}
      style={({ pressed }) => [styles.row, !line && styles.rowOne, { backgroundColor: pressed ? theme.press : theme.surface }]}>
      <RowDivider inset={ROW_STATUS_INSET} />
      <View style={[styles.status, line && styles.statusTop]}><TaskGlyph status={task.status} /></View>
      <View style={styles.main}>
        <Text style={[type.rowTitle, { color: task.status === 'abandoned' ? theme.textMuted : theme.text }]} numberOfLines={1}>{task.title}</Text>
        {line ? (
          <Text style={[type.rowSub, { color: line.tone === 'waiting' ? theme.waiting : line.tone === 'running' ? theme.running : theme.textMuted }]} numberOfLines={1}>{line.text}</Text>
        ) : null}
      </View>
      {running && task.agent ? (
        <RingedAvatar agent={task.agent} face={face} size={24} status={status === 'waiting' ? 'waiting' : status === 'running' ? 'running' : null} />
      ) : !running && project ? (
        <Text style={[type.meta, styles.project, { color: theme.text3 }]} numberOfLines={1}>{folderName(project)}</Text>
      ) : null}
    </Pressable>
  )
})

const CARD_PADDING = 14

const styles = StyleSheet.create({
  fill: { flex: 1 },
  strong: { fontWeight: '600' },
  card: { paddingHorizontal: CARD_PADDING, paddingVertical: 10, gap: 4 },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm, marginTop: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 8, paddingLeft: 12, paddingRight: 14, minHeight: 52 },
  rowOne: { minHeight: 44 },
  status: { width: 24, height: 20, alignItems: 'center', justifyContent: 'center' },
  statusTop: { alignSelf: 'flex-start' },
  main: { flex: 1, minWidth: 0, gap: 2 },
  // Capped so the title keeps most of the row however long the folder's name.
  project: { flexShrink: 0, maxWidth: '28%', marginLeft: space.sm }
})
