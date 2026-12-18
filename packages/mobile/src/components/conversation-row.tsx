import { memo, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { ChevronDown, ChevronRight, Pin } from 'lucide-react-native'
import { conversationCrashed, type Conversation } from '@antumi/protocol'
import { conversationStatus, elapsed, stateWord, turnStart, type StateWord } from '../conversation-rows'
import { ago, t } from '../i18n'
import { where } from '../labels'
import { push } from '../navigation'
import { useSession } from '../session'
import { mono, radius, space, type, useTheme } from '../theme'
import { plainSnippet } from '../search-snippet'
import { requestIsCommand, requestText, waitingContext } from '../waiting-items'
import { useTicking } from './ticking'
import { useNow } from './quota'
import { StatusGlyph, statusColor } from './status-glyph'
import { useSavedFace } from './agent-face'
import { AgentTile, RowDivider, tap } from './ui'
import { useQuickAnswer } from './waiting'

// One conversation in a list, read in three lines: the title and its time, the state word and a
// preview, then the agent and project; a waiting approval adds its answer under them.

// Where a row's text starts: its padding and the status column.
export const ROW_STATUS_INSET = 12 + 24 + 4

export const STATE_WORDS = { approval: 'needsApproval', question: 'asksYou', working: 'stateWorking', done: 'stateDone', failed: 'stateFailed' } as const satisfies Record<NonNullable<StateWord>, string>

function preview(conversation: Conversation, snippet: string | undefined): string {
  const status = conversationStatus(conversation)
  if (status === 'waiting') return requestText(conversation)
  if (snippet) return plainSnippet(snippet)
  if (status === 'running') return conversation.chat?.doing?.title ?? ''
  if (status === 'failed' && conversationCrashed(conversation) && conversation.lastExit?.code != null) return t('exitedWith', { code: conversation.lastExit.code })
  return ''
}

// onActions: long-pressing opens the conversation's actions, where the screen offers them.
// operate: what the computer lets this phone do, passed in so a row re-renders when it changes.
export const ConversationRow = memo(function ConversationRow({ conversation, snippet, onPress, onActions, answers = true, operate = true }: {
  conversation: Conversation
  // A search hit in the chat's text, shown in place of the preview.
  snippet?: string
  onPress?: () => void
  onActions?: (conversation: Conversation) => void
  // Whether a waiting row offers its answer in place.
  answers?: boolean
  operate?: boolean
}) {
  const theme = useTheme()
  const status = conversationStatus(conversation)
  const word = stateWord(conversation)
  const color = statusColor(theme, status)
  const caller = useSession((s) => conversation.parentConversationId ? s.conversations[conversation.parentConversationId] : undefined)
  const started = turnStart(conversation)
  const face = useSavedFace(conversation.profile?.id)
  const text = preview(conversation, snippet)
  const title = conversation.title || t('untitled')
  const question = conversation.chat?.request?.kind === 'question'
  const open = onPress ?? (() => push({ name: 'chat', id: conversation.id }))
  const room = useCommandRoom()
  const { opens } = useQuickAnswer(conversation, room, operate)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, conversation.pinnedAt != null ? t('pinned') : null, word ? t(STATE_WORDS[word]) : null, text].filter(Boolean).join(' · ')}
      onLongPress={onActions ? () => onActions(conversation) : undefined} onPress={() => { tap(); open() }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.press : theme.surface }]}>
      <RowDivider inset={ROW_STATUS_INSET} />
      <View style={styles.status}><StatusGlyph status={status} /></View>
      <View style={styles.main}>
        <View style={styles.line1}>
          <Text style={[type.rowTitle, styles.title, { color: theme.text }, status === 'waiting' && styles.strong]} numberOfLines={1}>{title}</Text>
          {conversation.pinnedAt != null ? <Pin size={12} color={theme.text3} /> : null}
          {started !== null ? <Elapsed since={started} /> : <Text style={[type.meta, { color: theme.text3 }]}>{ago(conversation.updatedAt)}</Text>}
        </View>
        {word || text ? (
          <Text style={[type.rowSub, { color: theme.textMuted }]} numberOfLines={snippet && status !== 'waiting' ? 2 : 1}>
            {word ? <Text style={[styles.strong, { color }]}>{t(STATE_WORDS[word])}</Text> : null}
            {word && text ? ' · ' : null}
            {text}
          </Text>
        ) : null}
        <View style={styles.line3}>
          <AgentTile agent={conversation.agent} face={face} />
          <Text style={[type.meta, styles.shrink, { color: theme.text3 }]} numberOfLines={1}>{caller ? waitingContext(conversation, caller) : where(conversation)}</Text>
          {answers && status === 'waiting' && ((question && operate) || opens) ? (
            <Pressable accessibilityRole="button" hitSlop={12} onPress={() => { tap(); open() }} style={styles.answer}>
              <Text style={[type.rowSub, styles.strong, { color: theme.accent }]}>{t(question ? 'answer' : 'viewRequest')}</Text>
            </Pressable>
          ) : null}
        </View>
        {answers && status === 'waiting' ? <QuickAnswer conversation={conversation} room={room} /> : null}
      </View>
    </Pressable>
  )
})

function Elapsed({ since }: { since: number }) {
  const theme = useTheme()
  const now = useNow(1_000, useTicking())
  return <Text style={[type.meta, { color: theme.running }]}>{elapsed(now - since)}</Text>
}

// How many monospaced characters of a command the line under a row shows beside its two buttons:
// what is left of the window after the list's margins, the row's insets and the buttons, at 12pt.
function useCommandRoom(): number {
  const { width, fontScale } = useWindowDimensions()
  return Math.floor((width - 2 * space.inset - ROW_STATUS_INSET - 14 - 2 * (56 + 6) - 20) / (7.3 * fontScale))
}

// A plain approval answered under its row: what it runs, then deny and allow.
function QuickAnswer({ conversation, room }: { conversation: Conversation; room: number }) {
  const theme = useTheme()
  const { quick, busy, answer } = useQuickAnswer(conversation, room)
  if (!quick) return null
  return (
    <View style={styles.act}>
      <View style={[styles.request, { backgroundColor: theme.raised }]}>
        <Text style={[type.rowSub, { color: theme.text }, requestIsCommand(conversation) && styles.mono]} numberOfLines={1}>{requestText(conversation)}</Text>
      </View>
      <SmallButton label={t('deny')} busy={busy === 'deny'} disabled={busy !== null} onPress={() => void answer('deny')} />
      <SmallButton label={t('allow')} primary busy={busy === 'allow'} disabled={busy !== null} onPress={() => void answer('allow')} />
    </View>
  )
}

// A 32pt button for a row's own answer, its touch area grown to the usual size.
export function SmallButton({ label, onPress, primary = false, busy = false, disabled = false }: { label: string; onPress: () => void; primary?: boolean; busy?: boolean; disabled?: boolean }) {
  const theme = useTheme()
  const color = primary ? theme.primaryText : theme.text
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} hitSlop={6} onPress={onPress}
      style={({ pressed }) => [styles.small, { backgroundColor: primary ? theme.primary : theme.raised, opacity: disabled && !busy ? 0.45 : pressed ? 0.75 : 1 }]}>
      {busy ? <ActivityIndicator size="small" color={color} /> : <Text style={[type.rowSub, styles.strong, { color }]}>{label}</Text>}
    </Pressable>
  )
}

// A quiet last row of a group: "还有 N 条" that opens the rest, or anything else that leads on.
export function MoreRow({ label, onPress, expanded, leading }: { label: string; onPress: () => void; expanded?: boolean; leading?: ReactNode }) {
  const theme = useTheme()
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <Pressable accessibilityRole="button" accessibilityState={expanded === undefined ? undefined : { expanded }} onPress={() => { tap(); onPress() }}
      style={({ pressed }) => [styles.more, { backgroundColor: pressed ? theme.press : theme.surface }]}>
      <RowDivider inset={ROW_STATUS_INSET} />
      <View style={styles.status}>{leading}</View>
      <Text style={[type.rowSub, styles.shrink, { color: theme.textMuted }]} numberOfLines={1}>{label}</Text>
      <View style={styles.fill} />
      <Chevron size={16} color={theme.text3} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  strong: { fontWeight: '600' },
  mono: { fontFamily: mono, fontSize: 12 },
  row: { flexDirection: 'row', gap: 4, paddingVertical: 7, paddingLeft: 12, paddingRight: 14, minHeight: 52 },
  status: { width: 24, height: 20, alignItems: 'center', justifyContent: 'center' },
  main: { flex: 1, minWidth: 0, gap: 2 },
  line1: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 20 },
  title: { flex: 1 },
  line3: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 16 },
  answer: { marginLeft: 'auto', paddingLeft: space.sm },
  act: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, marginBottom: 1 },
  request: { flex: 1, minWidth: 0, height: 32, justifyContent: 'center', borderRadius: radius.tile, paddingHorizontal: 10 },
  small: { height: 32, minWidth: 56, paddingHorizontal: space.md, borderRadius: radius.tile, alignItems: 'center', justifyContent: 'center' },
  more: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingLeft: 12, paddingRight: 14 }
})
