import { useState } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, ChevronLeft, ChevronRight, ClipboardList, Cpu, Ellipsis, Folder, ListTodo, MessageSquare, Play, Search, ShieldCheck, X, type LucideIcon } from 'lucide-react-native'
import type { ChatPermissionMode, StartBlocker } from '@antumi/protocol'
import { conversationStatus, stateWord } from '../conversation-rows'
import { MascotFace, useSavedFace } from '../components/agent-face'
import { AgentMark } from '../components/agent-mark'
import { STATE_WORDS } from '../components/conversation-row'
import { Markdown } from '../components/markdown'
import { useModelLabel } from '../components/pickers'
import { Sheet } from '../components/sheet'
import { StatusGlyph, statusColor } from '../components/status-glyph'
import { TaskGlyph, taskStatusSoft } from '../components/task-glyph'
import { Button, DRAG_DISMISSES_KEYBOARD, EmptyState, IconButton, KeyboardLift, ListGroup, ListRow, Muted, RowDivider, Screen, SectionLabel, Tag, confirmTap, tap, useKeyboardCovers } from '../components/ui'
import { strings, t } from '../i18n'
import { folderName, globalPermissionModeName, modeName } from '../labels'
import { pop, push } from '../navigation'
import { cancelTask, finishTask, setDraftText, startTask, submitDraft, useSession } from '../session'
import { taskActions, taskAssignee, taskMenu, type TaskAction } from '../task-board'
import { startBlockerOf, startModeOf } from '../task-start'
import { bars, radius, space, type, useTheme } from '../theme'

// The words of the computer's start button for the mode it starts in.
function startAction(mode: ChatPermissionMode): { label: string; icon: LucideIcon } {
  if (mode === 'plan') return { label: t('startPlanning'), icon: ClipboardList }
  if (mode === 'readOnly') return { label: t('startAnalysis'), icon: Search }
  return { label: t('executeDirectly'), icon: Play }
}

// Why a pending task does not start here; null when it does, or when that is not news.
function blockerText(blocker: StartBlocker | null): string | null {
  if (blocker === 'missing-repo') return t('needsRepo')
  if (blocker === 'missing-agent') return t('needsAgent')
  if (blocker === 'dependencies-unfinished') return t('needsDependencies')
  if (blocker === 'planning') return t('planningWaits')
  return null
}

// A task read on one page: its title, what it is set to as chips, its chats and details, and the
// one or two actions its status offers fixed at the bottom; the rare ones behind the ellipsis.
// sendBack: opened from the board's 打回, its sentence box already open.
export function TaskScreen({ id, sendBack }: { id: string; sendBack: boolean }) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const keyboardOpen = useKeyboardCovers()
  const task = useSession((s) => s.tasks[id])
  const tasks = useSession((s) => s.tasks)
  const profiles = useSession((s) => s.agents)
  const operates = useSession((s) => s.status === 'online' && s.welcome?.access === 'operate')
  const [busy, setBusy] = useState<'start' | 'done' | 'cancel' | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // The sentence a send-back carries, while its box is open; it starts from the chat's own draft,
  // which it replaces.
  const [word, setWord] = useState<string | null>(() => sendBack ? draftOf(task?.conversationId ?? null) : null)
  const modelLabel = useModelLabel(task?.agent, task?.launch.modelProvider, task?.launch.model)
  const face = useSavedFace(task?.profileId)
  if (!task) {
    return <Screen title={t('task')} onBack={() => pop()}><EmptyState icon={ListTodo} title={t('taskGone')} /></Screen>
  }
  const actions = taskActions(task, tasks, operates)
  const menu = taskMenu(task, operates)
  const writing = word !== null && actions.some(({ action }) => action === 'sendBack')
  const blocker = task.status === 'pending' && operates ? blockerText(startBlockerOf(task, tasks)) : null
  const assignee = taskAssignee(task, profiles)
  const mode = task.launch.permissionMode
  const chats = [
    task.conversationId ? { id: task.conversationId, label: t('taskConversation') } : null,
    task.sourceInvestigationConversationId ? { id: task.sourceInvestigationConversationId, label: t('taskAnalysis') } : null
  ].filter((each) => each !== null)
  const act = async (kind: 'start' | 'done' | 'cancel', run: () => Promise<unknown>) => {
    confirmTap()
    setBusy(kind)
    await run()
    setBusy(null)
  }
  const openChat = () => {
    const chat = task.conversationId ?? task.sourceInvestigationConversationId
    if (chat) push({ name: 'chat', id: chat })
  }
  const begin = () => act('start', async () => {
    const started = await startTask(task, startModeOf(task, tasks))
    // As on the computer, a start opens the task's chat, where its plan comes for approval.
    if (started?.conversationId) push({ name: 'chat', id: started.conversationId })
  })
  // Sent as the chat's own message would be, so a finished task's chat is resumed first; the chat
  // then shows it going out, or brings it back to the draft if it fails.
  const sendWord = () => {
    const chat = task.conversationId
    if (!chat || !word?.trim()) return
    confirmTap()
    setDraftText(chat, word.trim())
    submitDraft(chat)
    setWord(null)
    push({ name: 'chat', id: chat })
  }
  const askCancel = () => {
    Alert.alert(t('cancelTask'), t('cancelTaskConfirm', { title: task.title, stops: task.status === 'running' ? t('agentWillStop') : '' }), [
      { text: t('back'), style: 'cancel' },
      { text: t('cancelTask'), style: 'destructive', onPress: () => void act('cancel', () => cancelTask(task.id)) }
    ])
  }
  const button = ({ action, primary }: { action: TaskAction; primary: boolean }) => {
    const kind = primary ? 'primary' : 'secondary'
    switch (action) {
      case 'start': {
        const start = startAction(startModeOf(task, tasks))
        return <Button key={action} label={start.label} icon={start.icon} kind={kind} busy={busy === 'start'} onPress={() => void begin()} style={styles.action} />
      }
      case 'open':
        return <Button key={action} label={t('openConversation')} icon={MessageSquare} kind={kind} onPress={openChat} style={styles.action} />
      case 'sendBack':
        return <Button key={action} label={t('sendBack')} kind={kind} disabled={busy !== null} onPress={() => setWord(draftOf(task.conversationId))} style={styles.action} />
      case 'accept':
        return <Button key={action} label={t('accept')} icon={Check} kind={kind} busy={busy === 'done'} onPress={() => void act('done', () => finishTask(task.id))} style={styles.action} />
    }
  }
  const bar = (
    <View style={styles.bar}>
      <IconButton icon={ChevronLeft} label={t('back')} onPress={() => pop()} />
      <Text style={[type.navTitle, styles.barTitle, { color: theme.text }]} numberOfLines={1}>{t('task')}</Text>
      {menu.length > 0 ? <IconButton icon={Ellipsis} label={t('moreActions')} onPress={() => setMenuOpen(true)} /> : <View style={styles.barSpace} />}
    </View>
  )
  return (
    <Screen title={t('task')} bar={bar} scroll={false}>
      <KeyboardLift>
        <ScrollView style={styles.fill} contentContainerStyle={[styles.body, { paddingBottom: actions.length > 0 ? space.xl : insets.bottom + space.xl }]} keyboardShouldPersistTaps="handled" keyboardDismissMode={DRAG_DISMISSES_KEYBOARD}>
          <Text style={[type.detailTitle, styles.title, { color: theme.text }]} selectable>{task.title}</Text>
          <View style={styles.chips}>
            <Tag leading={<TaskGlyph status={task.status} />} label={t('chipStatus')} value={strings.status[task.status]} background={taskStatusSoft(theme, task.status)} />
            {assignee ? <Tag leading={face ? <MascotFace face={face} size={14} /> : task.agent ? <AgentMark agent={task.agent} size={14} color={theme.textMuted} /> : undefined} label={t('assignee')} value={assignee} /> : null}
            {task.repos.length > 0 ? <Tag icon={Folder} label={t('project')} value={task.repos.map((repo) => folderName(repo.path)).join(' · ')} /> : null}
            {mode ? <Tag icon={ShieldCheck} label={t('chipMode')} value={task.agent ? modeName(task.agent, mode) : globalPermissionModeName(mode)} /> : null}
            {task.launch.model ? <Tag icon={Cpu} label={t('chipModel')} value={modelLabel ?? task.launch.model} head={!modelLabel} /> : null}
          </View>
          {blocker ? <Muted>{blocker}</Muted> : null}
          {chats.length > 0 ? <ListGroup>{chats.map((chat) => <ChatLink key={chat.id} id={chat.id} label={chat.label} />)}</ListGroup> : null}
          {task.details.trim() ? (
            <View style={styles.details}>
              <SectionLabel title={t('taskDetails')} />
              <View style={styles.markdown}><Markdown text={task.details} /></View>
            </View>
          ) : null}
        </ScrollView>
        {actions.length > 0 ? (
          <View style={[styles.actions, { backgroundColor: theme.surface, borderTopColor: theme.border, paddingBottom: keyboardOpen ? space.sm : Math.max(insets.bottom, space.sm) + space.xs }]}>
            {writing ? (
              <>
                <TextInput value={word ?? ''} onChangeText={setWord} multiline maxLength={4000} autoFocus
                  placeholder={t('sendBackPlaceholder')} placeholderTextColor={theme.text3} accessibilityLabel={t('sendBack')}
                  style={[type.secondary, styles.input, { color: theme.text, backgroundColor: theme.raised }]} />
                <View style={styles.row}>
                  <Button label={t('back')} onPress={() => setWord(null)} style={styles.action} />
                  <Button label={t('sendBack')} kind="brand" disabled={!word?.trim()} onPress={sendWord} style={styles.action} />
                </View>
              </>
            ) : <View style={styles.row}>{actions.map(button)}</View>}
          </View>
        ) : null}
      </KeyboardLift>
      {menuOpen ? (
        <Sheet title={task.title} onClose={() => setMenuOpen(false)}>
          <ListGroup>
            {menu.includes('markDone') ? <ListRow key="done" icon={Check} title={t('markDone')} chevron={false}
              onPress={() => { setMenuOpen(false); void act('done', () => finishTask(task.id)) }} /> : null}
            {menu.includes('cancel') ? <ListRow key="cancel" icon={X} iconTone="danger" titleTone="danger" title={t('cancelTask')} chevron={false}
              onPress={() => { setMenuOpen(false); askCancel() }} /> : null}
          </ListGroup>
        </Sheet>
      ) : null}
    </Screen>
  )
}

function draftOf(chat: string | null): string {
  return chat ? useSession.getState().drafts[chat]?.text ?? '' : ''
}

// One of the task's chats with the state it is in; a chat the phone has not loaded says none.
function ChatLink({ id, label }: { id: string; label: string }) {
  const theme = useTheme()
  const chat = useSession((s) => s.conversations[id])
  const status = chat ? conversationStatus(chat) : null
  const word = chat ? stateWord(chat) : null
  return (
    <Pressable accessibilityRole="button" onPress={() => { tap(); push({ name: 'chat', id }) }}
      style={({ pressed }) => [styles.link, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <RowDivider inset={LINK_PADDING} />
      <Text style={[type.rowTitle, { color: theme.text }]}>{label}</Text>
      <View style={styles.linkValue}>
        {status ? <StatusGlyph status={status} /> : null}
        {chat ? (
          <Text style={[type.rowSub, styles.shrink, { color: status ? statusColor(theme, status) : theme.text3 }]} numberOfLines={1}>
            {word ? t(STATE_WORDS[word]) : t('stateIdle')}
          </Text>
        ) : null}
      </View>
      <ChevronRight size={16} color={theme.text3} />
    </Pressable>
  )
}

const LINK_PADDING = 14

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: space.md, height: bars.nav, paddingHorizontal: space.inset },
  barTitle: { flex: 1, textAlign: 'center' },
  barSpace: { width: 36 },
  body: { paddingHorizontal: space.inset, paddingTop: space.sm, gap: space.lg },
  title: { paddingHorizontal: space.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: -space.xs },
  details: { gap: 6 },
  markdown: { paddingHorizontal: space.md },
  link: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 52, paddingHorizontal: LINK_PADDING },
  linkValue: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minWidth: 0 },
  actions: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.inset, paddingTop: space.sm, gap: space.sm },
  row: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
  input: { maxHeight: 120, minHeight: 44, borderRadius: radius.control, paddingHorizontal: space.md, paddingVertical: 10, textAlignVertical: 'top' }
})
