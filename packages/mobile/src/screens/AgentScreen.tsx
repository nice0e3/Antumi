import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Bot, ChevronLeft, MessageCircle } from 'lucide-react-native'
import type { AgentWork, Conversation } from '@antumi/protocol'
import { activityText, agentActivity } from '../agent-activity'
import { handedOutKey, handedOutTarget, workEmpty, workHandedOutText, workRunText, workSections, type WorkActive, type WorkEntry } from '../agent-work'
import { conversationStatus, type ConversationStatus } from '../conversation-rows'
import { MoreRow, ROW_STATUS_INSET } from '../components/conversation-row'
import { useModelLabel } from '../components/pickers'
import { LineMeasure } from '../components/line-measure'
import { profileFace } from '../components/agent-face'
import { RingedAvatar } from '../components/ringed-avatar'
import { RoutineRow } from '../components/routine-row'
import { StatusGlyph } from '../components/status-glyph'
import { TaskGlyph } from '../components/task-glyph'
import { Button, EmptyState, IconButton, ListGroup, Muted, RowDivider, Screen, Tag, tap } from '../components/ui'
import { homeOf } from '../handed-out'
import { ago, strings, t } from '../i18n'
import { agentName, globalPermissionModeName } from '../labels'
import { pop, push } from '../navigation'
import { agentWork, canOperate, openAgentCall, openAgentHome, refresh, useSession } from '../session'
import { bars, space, type, useTheme } from '../theme'

// Finished tasks shown before the rest fold behind a row.
const DONE = 3

type Tone = 'waiting' | 'running' | 'muted'

// One saved agent: its face and what it is set to, a way to its home conversation, and its work as
// its page on the computer lists it, read-only, with what waits or runs pulled to the top.
export function AgentScreen({ id }: { id: string }) {
  const theme = useTheme()
  const profile = useSession((s) => s.agents?.find((each) => each.id === id))
  const conversations = useSession((s) => s.conversations)
  const tasks = useSession((s) => s.tasks)
  const allRoutines = useSession((s) => s.routines)
  // Those that run as it; a computer too old to say which they are lists none here.
  const routines = useMemo(() => allRoutines?.filter((routine) => routine.profileId === id) ?? [], [allRoutines, id])
  const online = useSession((s) => s.status === 'online')
  const members = useSession((s) => handedOutKey(s.conversations))
  const [work, setWork] = useState<AgentWork | null | undefined>(undefined)
  const [doneOpen, setDoneOpen] = useState(false)
  const load = useCallback(async () => {
    setWork(await agentWork(id))
  }, [id])
  // Read again as tasks change, as the computer's page does.
  useEffect(() => {
    if (!online) return
    const timer = setTimeout(() => void load(), 300)
    return () => clearTimeout(timer)
  }, [online, load, tasks, members])
  const list = useMemo(() => Object.values(conversations), [conversations])
  const activity = useMemo(() => agentActivity(id, list), [id, list])
  const modelLabel = useModelLabel(profile?.agent, profile?.modelProvider, profile?.model)
  const bar = <View style={styles.bar}><IconButton icon={ChevronLeft} label={t('back')} onPress={() => pop()} /></View>
  if (!profile) return <Screen title={t('agents')} bar={bar}><EmptyState icon={Bot} title={t('noSavedAgents')} /></Screen>
  const home = homeOf(profile, conversations)
  const sections = work ? workSections(work) : null
  const mode = profile.permissions?.mode ?? profile.delegationMode
  // Its home conversation is the first thing on its hands while it waits or works.
  const homeStatus = home ? conversationStatus(home) : null
  const homeActive = homeStatus === 'waiting' || homeStatus === 'running'
  const onHands = (homeActive && home ? 1 : 0) + (sections?.onHands.length ?? 0)
  const done = sections ? (doneOpen ? sections.done : sections.done.slice(0, DONE)) : []
  const rest: { key: string; title: string; entries: readonly WorkEntry[] }[] = sections ? [
    { key: 'tasks', title: t('workTasks'), entries: sections.tasks },
    { key: 'threads', title: t('workThreads'), entries: sections.threads },
    { key: 'calls', title: t('workCalls'), entries: sections.calls },
    { key: 'handedOut', title: t('workHandedOut'), entries: sections.handedOut },
    { key: 'runs', title: t('workRuns'), entries: sections.runs }
  ] : []
  return (
    <Screen title={profile.name} bar={bar} onRefresh={online ? async () => { await refresh(); await load() } : undefined}>
      <View style={styles.head}>
        <RingedAvatar agent={profile.agent} face={profileFace(profile)} size={72} status={activity?.status ?? null} />
        <Text style={[type.detailTitle, styles.centre, { color: theme.text }]} numberOfLines={2}>{profile.name}</Text>
        {profile.description.trim() ? <Description text={profile.description.trim()} /> : null}
        <View style={styles.chips}>
          <Tag small value={agentName(profile.agent)} />
          {profile.model ? <Tag small value={modelLabel ?? profile.model} head={!modelLabel} /> : null}
          {mode ? <Tag small value={globalPermissionModeName(mode)} /> : null}
        </View>
        {home ? <Button label={t('sendMessage')} icon={MessageCircle} kind="primary" wide onPress={() => push({ name: 'chat', id: home.id })} style={styles.message} />
          : canOperate() && online ? <Button label={t('sendMessage')} icon={MessageCircle} kind="primary" wide onPress={() => void openAgentHome(profile.id)} style={styles.message} />
          : <View style={styles.message}><Muted center>{t('agentHomeMissing')}</Muted></View>}
      </View>
      {onHands > 0 ? (
        <ListGroup title={t('onHands')} count={onHands}>
          {homeActive && home ? <HomeRow key="home" home={home} /> : null}
          {sections?.onHands.map((entry) => <EntryRow key={entryKey(entry)} entry={entry} />)}
        </ListGroup>
      ) : null}
      {work === null ? <Muted>{t('agentWorkUnavailable')}</Muted> : work && workEmpty(work) && !homeActive ? <Muted>{t('agentWorkEmpty')}</Muted> : null}
      {rest.filter((group) => group.entries.length > 0).map((group) => (
        <ListGroup key={group.key} title={group.title} count={group.entries.length}>
          {group.entries.map((entry) => <EntryRow key={entryKey(entry)} entry={entry} />)}
        </ListGroup>
      ))}
      {routines.length > 0 ? (
        <ListGroup title={t('routines')} count={routines.length}>{routines.map((routine) => <RoutineRow key={routine.id} routine={routine} />)}</ListGroup>
      ) : null}
      {sections && sections.done.length > 0 ? (
        <ListGroup title={t('recentDone')} count={sections.done.length}>
          {done.map((task) => (
            <WorkRow key={task.id} glyph={<TaskGlyph status={task.status} />} title={task.title} line={strings.status[task.status]} tone="muted" at={task.updatedAt}
              onPress={() => push({ name: 'task', id: task.id })} />
          ))}
          {sections.done.length > DONE ? (
            <MoreRow key="more" label={doneOpen ? t('showFewer') : t('moreTasks', { count: sections.done.length - DONE })} expanded={doneOpen} onPress={() => setDoneOpen(!doneOpen)} />
          ) : null}
        </ListGroup>
      ) : null}
    </Screen>
  )
}

// Three lines, unfolding in full on a tap and folding again on the next, where it runs longer.
const DESCRIPTION_LINES = 3

function Description({ text }: { text: string }) {
  const theme = useTheme()
  const [lines, setLines] = useState(0)
  const [open, setOpen] = useState(false)
  const long = lines > DESCRIPTION_LINES
  const style = [type.rowSub, styles.centre, { color: theme.textMuted }]
  const body = (
    <>
      <Text style={style} numberOfLines={open ? undefined : DESCRIPTION_LINES}>{text}</Text>
      <LineMeasure text={text} style={style} onLines={setLines} />
    </>
  )
  if (!long) return <View style={styles.description}>{body}</View>
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={text} onPress={() => { tap(); setOpen(!open) }} style={styles.description}>
      {body}
    </Pressable>
  )
}

function entryKey(entry: WorkEntry): string {
  return entry.kind === 'thread' ? `thread:${entry.item.conversationId}` : entry.kind === 'handedOut' ? `handedOut:${entry.item.kind}:${entry.item.id}` : `${entry.kind}:${entry.item.id}`
}

const glyphOf = (active: WorkActive, settled: ConversationStatus = 'idle') => <StatusGlyph status={active ?? settled} />
const toneOf = (active: WorkActive): Tone => active ?? 'muted'

function HomeRow({ home }: { home: Conversation }) {
  const status = conversationStatus(home)
  const waiting = status === 'waiting'
  // Its sentence is the one the agent list shows: what it asks, or what it is at.
  const line = activityText({ status: waiting ? 'waiting' : 'running', lead: home, count: 1, at: home.updatedAt })
  return (
    <WorkRow glyph={<StatusGlyph status={status} />} title={t('agentHome')} line={line} tone={waiting ? 'waiting' : 'running'}
      at={home.updatedAt} onPress={() => push({ name: 'chat', id: home.id })} />
  )
}

// One piece of its work as a row: its glyph, title, where it stands in its colour, and what it opens.
function EntryRow({ entry }: { entry: WorkEntry }) {
  const conversations = useSession((s) => s.conversations)
  const online = useSession((s) => s.status === 'online')
  const tone = toneOf(entry.active)
  switch (entry.kind) {
    case 'task': {
      const task = entry.item
      return <WorkRow glyph={<TaskGlyph status={task.status} />} title={task.title} line={task.awaitingInput ? t('workAwaiting') : strings.status[task.status]} tone={tone}
        at={task.updatedAt} onPress={() => push({ name: 'task', id: task.id })} />
    }
    case 'thread': {
      const thread = entry.item
      return <WorkRow glyph={glyphOf(entry.active)} title={thread.title} line={`${thread.asker} · ${thread.place}`} tone={tone} at={thread.updatedAt}
        onPress={conversations[thread.conversationId] ? () => push({ name: 'chat', id: thread.conversationId }) : undefined} />
    }
    case 'call': {
      const call = entry.item
      const settled = call.state === 'completed' ? 'done' : call.state === 'failed' ? 'failed' : 'idle'
      return <WorkRow glyph={glyphOf(entry.active, settled)} title={call.instruction}
        line={[delegationState(call.state), call.parentTitle ? t('workAskedBy', { title: call.parentTitle }) : null].filter(Boolean).join(' · ')} tone={tone} at={call.updatedAt}
        onPress={online ? () => void openAgentCall({ conversationId: call.conversationId }) : undefined} />
    }
    case 'handedOut': {
      const item = entry.item
      const target = handedOutTarget(item, conversations)
      return <WorkRow glyph={glyphOf(entry.active)} title={item.title} line={`${workHandedOutText(item.waits)} · ${t('workHandedOutTo', { name: item.name, title: item.parentTitle })}`}
        tone={tone} at={item.updatedAt}
        onPress={!target ? undefined : target.kind === 'task' ? () => push({ name: 'task', id: target.id })
          : target.kind === 'chat' ? () => push({ name: 'chat', id: target.id }) : online ? () => void openAgentCall({ conversationId: target.id }) : undefined} />
    }
    case 'run': {
      const run = entry.item
      const chat = run.conversationId && conversations[run.conversationId] ? run.conversationId : null
      const settled = run.outcome === 'completed' ? 'done' : run.outcome === 'failed' || run.status === 'failed' ? 'failed' : 'idle'
      return <WorkRow glyph={glyphOf(entry.active, settled)} title={run.title} line={workRunText(run)} tone={tone} at={run.at}
        onPress={chat ? () => push({ name: 'chat', id: chat }) : undefined} />
    }
  }
}

function WorkRow({ glyph, title, line, tone, at, onPress }: { glyph: ReactNode; title: string; line: string; tone: Tone; at: number; onPress?: () => void }) {
  const theme = useTheme()
  const color = tone === 'waiting' ? theme.waiting : tone === 'running' ? theme.running : theme.textMuted
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} disabled={!onPress} onPress={onPress ? () => { tap(); onPress() } : undefined}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <RowDivider inset={ROW_STATUS_INSET} />
      <View style={styles.status}>{glyph}</View>
      <View style={styles.main}>
        <View style={styles.line}>
          <Text style={[type.rowTitle, styles.fill, { color: theme.text }]} numberOfLines={1}>{title}</Text>
          <Text style={[type.meta, { color: theme.text3 }]}>{ago(at)}</Text>
        </View>
        {line ? <Text style={[type.rowSub, { color }]} numberOfLines={1}>{line}</Text> : null}
      </View>
    </Pressable>
  )
}

function delegationState(state: string): string {
  const words: Record<string, string> = strings.delegationProgress
  return words[state] ?? state
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  centre: { textAlign: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', height: bars.nav, paddingHorizontal: space.inset },
  head: { alignItems: 'center', gap: space.xs, paddingBottom: space.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 6, marginTop: space.xs },
  message: { marginTop: space.sm },
  description: { alignSelf: 'stretch' },
  row: { flexDirection: 'row', gap: 4, paddingVertical: 7, paddingLeft: 12, paddingRight: 14, minHeight: 52 },
  status: { width: 24, height: 20, alignItems: 'center', justifyContent: 'center' },
  main: { flex: 1, minWidth: 0, gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 20 }
})
