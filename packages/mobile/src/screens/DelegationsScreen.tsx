import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronRight, MessageSquare, RefreshCw, Users } from 'lucide-react-native'
import { useReducedMotion } from 'react-native-reanimated'
import type { AgentCall } from '@antumi/protocol'
import { Sheet } from '../components/sheet'
import { Markdown } from '../components/markdown'
import { useSavedFace } from '../components/agent-face'
import { AgentAvatar, Button, EmptyState, IconButton, Muted, Screen, tap } from '../components/ui'
import { strings, t } from '../i18n'
import { pop } from '../navigation'
import { openAgentCall, useSession, watchAgentCalls } from '../session'
import { space, type, useTheme } from '../theme'

function DelegationStatus({ call, reducedMotion }: { call: AgentCall; reducedMotion: boolean }) {
  const theme = useTheme()
  const running = call.state === 'running' || call.state === 'starting'
  const color = call.state === 'awaiting' ? theme.waiting : call.state === 'failed' ? theme.danger
    : running ? theme.running : call.state === 'completed' ? theme.success : theme.textMuted
  return <View style={styles.status}>
    {running && !reducedMotion ? <ActivityIndicator size="small" color={color} /> : null}
    <Text style={[type.caption, { color }]}>{strings.delegationProgress[call.state]}</Text>
  </View>
}

function DelegationRow({ call, online, reducedMotion }: { call: AgentCall; online: boolean; reducedMotion: boolean }) {
  const theme = useTheme()
  const [details, setDetails] = useState(false)
  const [opening, setOpening] = useState(false)
  const starting = call.state === 'queued' || call.state === 'starting'
  const waiting = call.state === 'queued' && call.waiting ? strings.delegationQueue[call.waiting] : null
  // A direct call runs as a stand-in profile, which keeps its agent's mark.
  const face = useSavedFace(call.profile.id)
  const open = async () => {
    setOpening(true)
    try { await openAgentCall(call) } finally { setOpening(false) }
  }
  return <View style={[styles.row, { borderBottomColor: theme.border }]}>
    <Pressable accessibilityRole="button"
      accessibilityLabel={t(starting ? 'delegationDetailsFor' : 'delegationProgressFor', { name: call.profile.name })}
      disabled={opening || (!online && !starting)}
      onPress={() => { tap(); if (starting) setDetails(true); else void open() }}
      style={({ pressed }) => [styles.member, { backgroundColor: pressed ? theme.raised : 'transparent' }]}>
      <AgentAvatar agent={call.profile.agent} face={face} size={32} />
      <View style={styles.content}>
        <View style={styles.head}>
          <Text style={[type.secondary, styles.name, { color: theme.text }]} numberOfLines={2}>{call.profile.name}</Text>
          <DelegationStatus call={call} reducedMotion={reducedMotion} />
        </View>
        <Text numberOfLines={2} style={[type.secondary, { color: call.error ? theme.danger : theme.textMuted }]}>{call.error ?? call.result ?? call.instruction}</Text>
      </View>
      {opening && !reducedMotion ? <ActivityIndicator size="small" color={theme.textMuted} /> : <ChevronRight size={16} color={theme.text3} />}
    </Pressable>
    <View style={styles.actions}>
      {starting ? <View style={styles.waiting}><Muted>{waiting ?? t('delegationStarting')}</Muted></View> : null}
      {!starting ? <Pressable accessibilityRole="button" accessibilityLabel={t('delegationDetailsFor', { name: call.profile.name })}
        onPress={() => { tap(); setDetails(true) }} hitSlop={space.sm}>
        <Text style={[type.caption, { color: theme.accent }]}>{t('delegationDetails')}</Text>
      </Pressable> : null}
    </View>
    {details ? <Sheet title={call.profile.name} onClose={() => setDetails(false)} animationType={reducedMotion ? 'none' : 'slide'}>
      <DelegationStatus call={call} reducedMotion={reducedMotion} />
      <View style={styles.section}>
        <Muted>{t('delegationTask')}</Muted>
        <Text selectable style={[type.secondary, { color: theme.text }]}>{call.instruction}</Text>
      </View>
      {call.error ? <Text selectable style={[type.secondary, { color: theme.danger }]}>{call.error}</Text> : null}
      {call.result ? <View style={styles.section}>
        <Muted>{t('delegationResult')}</Muted>
        <Markdown text={call.result} />
      </View> : null}
      {starting ? <Muted>{waiting ?? t('delegationStarting')}</Muted>
        : <Button label={t('openConversation')} icon={MessageSquare} disabled={!online} busy={opening} onPress={() => void open()} />}
    </Sheet> : null}
  </View>
}

type Snapshot = { calls: AgentCall[] | null; error: string | null }

export function DelegationsScreen({ id }: { id: string }) {
  const theme = useTheme()
  const reducedMotion = useReducedMotion()
  const status = useSession((s) => s.status)
  const welcome = useSession((s) => s.welcome)
  const computer = useSession((s) => s.current)
  const [retry, setRetry] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot>({ calls: null, error: null })
  const online = status === 'online'
  useEffect(() => {
    setSnapshot({ calls: null, error: null })
    if (!online) return
    return watchAgentCalls(id, (calls) => setSnapshot({ calls, error: null }), (error) => setSnapshot((before) => ({ ...before, error })))
  }, [id, online, welcome, computer, retry])
  const calls = [...(snapshot.calls ?? [])].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  return <Screen title={t('delegations')} onBack={() => pop()}
    actions={online && snapshot.error ? <IconButton icon={RefreshCw} label={t('retry')} onPress={() => setRetry((value) => value + 1)} /> : null}>
    {snapshot.error ? <Text accessibilityRole="alert" style={[type.secondary, { color: theme.danger }]}>{snapshot.error}</Text>
      : online && snapshot.calls === null ? <Muted>{t('loadingDelegations')}</Muted>
      : snapshot.calls?.length === 0 ? <EmptyState icon={Users} title={t('noDelegations')} /> : null}
    <View>{calls.map((call) => <DelegationRow key={call.id} call={call} online={online} reducedMotion={reducedMotion} />)}</View>
  </Screen>
}

const styles = StyleSheet.create({
  row: { paddingVertical: space.md, gap: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  member: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  content: { flex: 1, gap: space.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  name: { flex: 1, fontWeight: '600' },
  status: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, paddingLeft: 32 + space.sm },
  waiting: { flex: 1 },
  section: { gap: space.sm }
})
