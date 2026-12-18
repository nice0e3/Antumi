import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native'
import { ChevronDown, ChevronRight, ClipboardCheck, Users } from 'lucide-react-native'
import type { AgentCall, ChatItem, TaskCall } from '@antumi/protocol'
import { dockMaxHeight } from '../dock-height'
import { askedIn, nextReviewId, openCallerQuestions, waitersOf, type AskedQuestion, type Waiter } from '../handed-out'
import { t } from '../i18n'
import { push } from '../navigation'
import { openRequest } from '../open-request'
import { canOperate, finishTask, replyToCaller, sendTaskBack, unwatch, useSession, viewsOnly, watch, watchAgentCalls, watchTaskCalls } from '../session'
import { radius, space, type, useTheme } from '../theme'
import { ApprovalDock, NoticeLine, ProjectRoots, QuestionDock, approvalTool } from './chat'
import { Button, DRAG_DISMISSES_KEYBOARD, Muted, confirmTap, tap, useKeyboardHeight } from './ui'

// What a conversation handed out, as its chat answers for it in place (docs/MOBILE.md): the
// members and tasks waiting on the user, the questions they asked it, the tasks back for review.

export type HandedOut = { calls: readonly AgentCall[]; tasks: readonly TaskCall[] }
const NONE: HandedOut = { calls: [], tasks: [] }
export const HandedOutContext = createContext<HandedOut>(NONE)

// Its members and handed-out tasks, followed while its chat is open; none where the computer
// does not show them to phones, or for a chat that hands nothing out.
export function useHandedOut(id: string, follows: boolean): HandedOut {
  const status = useSession((s) => s.status)
  const welcome = useSession((s) => s.welcome)
  const [calls, setCalls] = useState<AgentCall[]>([])
  const [tasks, setTasks] = useState<TaskCall[]>([])
  const online = status === 'online'
  const supported = welcome?.features.includes('mobile-agent-calls') ?? false
  useEffect(() => {
    // Keep the empty list it already has, so a chat that hands nothing out mounts without a render.
    setCalls((prev) => (prev.length ? [] : prev))
    if (!follows || !online || !supported) return
    return watchAgentCalls(id, setCalls, () => {})
  }, [id, follows, online, supported])
  useEffect(() => {
    setTasks((prev) => (prev.length ? [] : prev))
    if (!follows || !online) return
    return watchTaskCalls(id, setTasks)
  }, [id, follows, online])
  return useMemo(() => (calls.length || tasks.length ? { calls, tasks } : NONE), [calls, tasks])
}

// Members and tasks waiting on the user, above the composer: the first answered right here with its
// own conversation's request, the others a tap away from taking its place.
function WaitersDock({ id, handedOut }: { id: string; handedOut: HandedOut }) {
  const conversations = useSession((s) => s.conversations)
  const waiters = useMemo(() => waitersOf(id, conversations, handedOut.calls, handedOut.tasks), [id, conversations, handedOut])
  const [picked, setPicked] = useState<string | null>(null)
  const shown = waiters.find((waiter) => waiter.conversation.id === picked) ?? waiters[0]
  if (!shown) return null
  return (
    <View style={styles.waiters}>
      {waiters.filter((waiter) => waiter !== shown).map((waiter) => (
        <Pressable key={waiter.conversation.id} accessibilityRole="button" onPress={() => { tap(); setPicked(waiter.conversation.id) }} style={styles.waiterLine}>
          <NoticeLine tone="warning" more text={waiterText(waiter)} />
        </Pressable>
      ))}
      <WaiterRequest key={shown.conversation.id} waiter={shown} />
    </View>
  )
}

function waiterText(waiter: Waiter): string {
  return t(waiter.conversation.chat?.request?.kind === 'question' ? 'waiterQuestion' : 'waiterApproval', { name: waiter.name })
}

// One waiter's request, read from its own chat while it is shown here.
function WaiterRequest({ waiter }: { waiter: Waiter }) {
  const theme = useTheme()
  const id = waiter.conversation.id
  const status = useSession((s) => s.status)
  const conversation = useSession((s) => s.conversations[id]) ?? waiter.conversation
  const items = useSession((s) => s.chats[id]?.items)
  useEffect(() => {
    if (status === 'online') void watch(id)
    return () => unwatch(id)
  }, [id, status])
  const request = useMemo(() => (items ? openRequest(items) : null), [items])
  return (
    <ProjectRoots.Provider value={conversation.projectPaths}>
      <View style={styles.waiterHead}>
        <View style={styles.flex}><NoticeLine tone="warning" text={waiterText(waiter)} /></View>
        <Pressable accessibilityRole="button" hitSlop={space.sm} onPress={() => { tap(); push({ name: 'chat', id }) }}>
          <Text style={[type.caption, styles.link, { color: theme.accent }]}>{t('openConversation')}</Text>
        </Pressable>
      </View>
      {request?.kind === 'approval' ? <ApprovalDock key={request.requestId} item={request} tool={items ? approvalTool(items, request) : undefined} conversation={conversation} />
        : request?.kind === 'question' ? <QuestionDock key={request.requestId} item={request} conversation={conversation} />
        : <View style={styles.waiterLoading}><Muted>…</Muted></View>}
    </ProjectRoots.Provider>
  )
}

export function HandedOutDocks({ id, handedOut, hasReviews }: { id: string; handedOut: HandedOut; hasReviews: boolean }) {
  const questions = useMemo(() => openCallerQuestions(handedOut.calls, handedOut.tasks), [handedOut])
  const { height } = useWindowDimensions()
  const keyboard = useKeyboardHeight()
  const showQuestions = questions.length > 0 && canOperate()
  const maxHeight = dockMaxHeight(height, keyboard, hasReviews && showQuestions)
  return (
    <>
      <WaitersDock id={id} handedOut={handedOut} />
      {showQuestions ? <CallerQuestionsDock questions={questions} maxHeight={maxHeight} /> : null}
    </>
  )
}

// What its members and tasks ask it, above the composer, answered there in its place: the same
// question is in the stream as a row, but a list that moves under a finger can miss a tap.
function CallerQuestionsDock({ questions, maxHeight }: { questions: readonly AskedQuestion[]; maxHeight: number }) {
  const theme = useTheme()
  return (
    <ScrollView style={[styles.questions, { backgroundColor: theme.surface, borderColor: theme.border, maxHeight }]} contentContainerStyle={styles.questionsContent} keyboardShouldPersistTaps="handled" keyboardDismissMode={DRAG_DISMISSES_KEYBOARD}>
      {questions.map((asked) => (
        <View key={`${asked.callId}:${asked.open?.questionId}`} style={styles.asked}>
          <NoticeLine tone="warning" text={t('waiterQuestion', { name: asked.name })} />
          <Text selectable style={[type.secondary, { color: theme.text }]}>{asked.text}</Text>
          {asked.open ? <AnswerInPlace asked={asked} questionId={asked.open.questionId} /> : null}
        </View>
      ))}
    </ScrollView>
  )
}

// The newest end of the chat list shows one card. Keep the other reviews mounted so switching
// cards preserves drafts and pending actions.
export function TaskReviews({ reviews }: { reviews: readonly { call: TaskCall; acceptable: boolean }[] }) {
  const [picked, setPicked] = useState<string | null>(null)
  const shown = reviews.find(({ call }) => call.id === picked) ?? reviews[0]
  if (!shown) return null
  const rest = reviews.length - 1
  return (
    <View>
      {rest > 0 ? (
        <Pressable accessibilityRole="button" onPress={() => { tap(); setPicked(nextReviewId(reviews.map(({ call }) => call.id), shown.call.id)) }} style={styles.reviewMore}>
          <NoticeLine tone="warning" more text={t('moreTaskReviews', { count: rest })} />
        </Pressable>
      ) : null}
      {reviews.map(({ call, acceptable }) => (
        <TaskReview key={call.id} call={call} acceptable={acceptable} visible={call.id === shown.call.id} />
      ))}
    </View>
  )
}

function TaskReview({ call, acceptable, visible }: { call: TaskCall; acceptable: boolean; visible: boolean }) {
  const theme = useTheme()
  const [sending, setSending] = useState(false)
  const [word, setWord] = useState('')
  const [busy, setBusy] = useState<'accept' | 'send' | null>(null)
  if (!visible) return null
  const summary = call.result?.split('\n').find((line) => line.trim()) ?? ''
  const accept = async () => {
    confirmTap()
    setBusy('accept')
    await finishTask(call.taskId)
    setBusy(null)
  }
  const sendBack = async () => {
    if (!word.trim()) return
    confirmTap()
    setBusy('send')
    const sent = await sendTaskBack(call.parentId, call.id, word.trim())
    setBusy(null)
    if (sent) { setWord(''); setSending(false) }
  }
  return (
    <View style={[styles.dock, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <View style={styles.dockHead}>
        <ClipboardCheck size={14} color={theme.waiting} strokeWidth={2.2} />
        <Text style={[type.sectionLabel, styles.flex, { color: theme.waiting }]} numberOfLines={2}>{t('reviewBack', { name: call.name })}</Text>
        <Pressable accessibilityRole="button" hitSlop={space.sm} onPress={() => { tap(); push({ name: 'task', id: call.taskId }) }}>
          <Text style={[type.caption, styles.link, { color: theme.accent }]}>{t('openTask')}</Text>
        </Pressable>
      </View>
      <Text style={[type.rowTitle, { color: theme.text }]} numberOfLines={2}>{call.title}</Text>
      {summary ? <Text style={[type.rowSub, { color: theme.textMuted }]} numberOfLines={2}>{summary}</Text> : null}
      {!canOperate() ? viewsOnly() ? <Text style={[type.caption, { color: theme.textMuted }]}>{t('viewOnly')}</Text> : null
        : sending ? (
          <>
            <TextInput value={word} onChangeText={setWord} editable={busy === null} multiline maxLength={4000} autoFocus
              placeholder={t('sendBackPlaceholder')} placeholderTextColor={theme.textMuted} accessibilityLabel={t('sendBack')}
              style={[type.secondary, styles.input, { color: theme.text, backgroundColor: theme.raised }]} />
            <View style={styles.actions}>
              <Button label={t('back')} disabled={busy !== null} onPress={() => { setSending(false); setWord('') }} style={styles.action} />
              <Button label={t('sendBack')} kind="brand" busy={busy === 'send'} disabled={!word.trim()} onPress={() => void sendBack()} style={styles.action} />
            </View>
          </>
        ) : (
          <View style={styles.actions}>
            <Button label={t('sendBack')} disabled={busy !== null} onPress={() => setSending(true)} style={styles.action} />
            <Button label={t('accept')} kind="primary" busy={busy === 'accept'} disabled={!acceptable} onPress={() => void accept()} style={styles.action} />
          </View>
        )}
    </View>
  )
}

// The message that handed the conversation its members' or tasks' questions, as one row like the
// results': who asks what, and for the one still open, an answer the user gives in its place.
export function DelegationQuestions({ item }: { item: Extract<ChatItem, { kind: 'user' }> }) {
  const theme = useTheme()
  const { calls, tasks } = useContext(HandedOutContext)
  const asked = askedIn(item, calls, tasks)
  const waiting = asked.some((each) => each.open)
  const [open, setOpen] = useState<boolean | null>(null)
  const expanded = open ?? waiting
  return (
    <View style={[styles.steps, { borderColor: waiting ? theme.waiting : theme.border }]}>
      <Pressable onPress={() => setOpen(!expanded)} style={styles.stepRow}>
        <Users size={15} color={waiting ? theme.waiting : theme.textMuted} strokeWidth={2} />
        <Text style={[type.secondary, styles.stepName, { color: theme.text }]} numberOfLines={1}>
          {asked.length > 1 ? t('questionsReceivedMany', { count: asked.length }) : t('questionsReceived')}
        </Text>
        <Text style={[type.caption, styles.flex, { color: theme.textMuted }]} numberOfLines={1}>{asked.map((each) => each.name).join(' · ')}</Text>
        {expanded ? <ChevronDown size={15} color={theme.textMuted} /> : <ChevronRight size={15} color={theme.textMuted} />}
      </Pressable>
      {expanded ? (
        <View style={styles.stepBody}>
          {asked.map((each) => (
            <View key={each.callId} style={styles.asked}>
              <Text style={[type.caption, styles.stepName, { color: theme.textMuted }]}>{each.open ? each.name : `${each.name} · ${t('questionAnswered')}`}</Text>
              <Text selectable style={[type.secondary, { color: theme.text }]}>{each.text}</Text>
              {each.open && canOperate() ? <Text style={[type.caption, { color: theme.waiting }]}>{t('answerBelow')}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )
}

function AnswerInPlace({ asked, questionId }: { asked: AskedQuestion; questionId: string }) {
  const theme = useTheme()
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async (text: string) => {
    if (busy || !text.trim()) return
    confirmTap()
    setBusy(true)
    const sent = await replyToCaller(asked.parentId, asked.callId, questionId, text.trim())
    setBusy(false)
    if (sent) setAnswer('')
  }
  return (
    <View style={styles.answer}>
      {asked.options.length > 0 ? (
        <View style={styles.chips}>
          {asked.options.map((option) => (
            <Pressable key={option} disabled={busy} onPress={() => void send(option)} style={[styles.chip, { backgroundColor: theme.raised }]}>
              <Text style={[type.caption, { color: theme.text, fontWeight: '600' }]}>{option}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <TextInput value={answer} onChangeText={setAnswer} editable={!busy} multiline maxLength={4000}
        placeholder={t('answerInPlace')} placeholderTextColor={theme.textMuted} accessibilityLabel={`${asked.text} · ${t('answer')}`}
        style={[type.secondary, styles.input, { color: theme.text, backgroundColor: theme.raised }]} />
      <Button label={t('answer')} kind="brand" busy={busy} disabled={!answer.trim()} onPress={() => void send(answer)} />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  link: { fontWeight: '600' },
  waiters: { gap: space.xs },
  waiterLine: { paddingHorizontal: space.lg + space.xs },
  waiterHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg + space.xs },
  waiterLoading: { paddingHorizontal: space.lg, paddingBottom: space.sm },
  // A slim card over the composer, quieter than a request's dock.
  dock: { marginHorizontal: space.md, marginBottom: space.sm, borderRadius: radius.group, borderWidth: StyleSheet.hairlineWidth, padding: space.md, gap: space.sm },
  reviewMore: { marginHorizontal: space.md, marginBottom: space.xs },
  dockHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
  input: { maxHeight: 120, borderRadius: radius.control, padding: space.md },
  steps: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.group, paddingHorizontal: space.md, paddingVertical: 2 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 36 },
  stepName: { fontWeight: '600', flexShrink: 0 },
  stepBody: { gap: space.md, paddingBottom: space.sm },
  asked: { gap: space.xs },
  questions: { flexGrow: 0, flexShrink: 1, marginHorizontal: space.md, marginBottom: space.sm, borderRadius: radius.group, borderWidth: StyleSheet.hairlineWidth },
  questionsContent: { padding: space.md, gap: space.md },
  answer: { gap: space.sm, paddingTop: space.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 7 }
})
