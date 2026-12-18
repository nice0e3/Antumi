import { useMemo } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Bot } from 'lucide-react-native'
import type { AgentKind, AgentProfile, Conversation } from '@antumi/protocol'
import { activityText, agentActivity } from '../agent-activity'
import { profileFace } from '../components/agent-face'
import { AgentMark } from '../components/agent-mark'
import { useReadyAgents } from '../components/pickers'
import { RingedAvatar } from '../components/ringed-avatar'
import { RoutineRow } from '../components/routine-row'
import { TabScreen } from '../components/tab-screen'
import { EmptyState, ListGroup, Muted, RowDivider, SectionLabel, tap } from '../components/ui'
import { listedAgents } from '../handed-out'
import { ago, t } from '../i18n'
import { agentName } from '../labels'
import { push } from '../navigation'
import { agentsSupported, refresh, useSession } from '../session'
import { radius, space, type, useTheme } from '../theme'

// The 智能体 tab: the computer's saved agents with what each is doing, its routines, and the agents
// ready to start a one-off conversation with. Setting agents up stays on the computer.
export function AgentsScreen() {
  const agents = useSession((s) => s.agents)
  const conversations = useSession((s) => s.conversations)
  const routines = useSession((s) => s.routines)
  const online = useSession((s) => s.status === 'online')
  const operates = useSession((s) => s.status === 'online' && s.welcome?.access === 'operate')
  // A computer too old to list its agents says so once it has said hello.
  const unsupported = useSession((s) => s.welcome !== null && !agentsSupported(s))
  const listed = useMemo(() => listedAgents(agents ?? []), [agents])
  const list = useMemo(() => Object.values(conversations), [conversations])
  const ready = useReadyAgents().agents
  return (
    <TabScreen title={t('tabAgents')} note={listed.length > 0 ? t('agentsNote', { count: listed.length }) : undefined} onRefresh={online ? refresh : undefined}>
      {unsupported ? <Muted>{t('agentsUnsupported')}</Muted> : agents === null ? <Muted>{t('loadingAgents')}</Muted> : listed.length === 0 ? <EmptyState icon={Bot} title={t('noSavedAgents')} /> : (
        <ListGroup>{listed.map((profile) => <AgentRow key={profile.id} profile={profile} conversations={list} />)}</ListGroup>
      )}
      {routines && routines.length > 0 ? (
        <ListGroup title={t('routines')} count={routines.length}>{routines.map((routine) => <RoutineRow key={routine.id} routine={routine} />)}</ListGroup>
      ) : null}
      {operates && ready && ready.length > 0 ? <DirectAgents agents={ready} /> : null}
    </TabScreen>
  )
}

function AgentRow({ profile, conversations }: { profile: AgentProfile; conversations: readonly Conversation[] }) {
  const theme = useTheme()
  const activity = useMemo(() => agentActivity(profile.id, conversations), [profile.id, conversations])
  // With none of its conversations on the phone, it is told by what it is for instead.
  const line = activity ? activityText(activity) : profile.description.trim() || agentName(profile.agent)
  const color = activity?.status === 'waiting' ? theme.waiting : activity?.status === 'running' ? theme.running : activity ? theme.text3 : theme.textMuted
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${profile.name} · ${line}`} onPress={() => { tap(); push({ name: 'agent', id: profile.id }) }}
      style={({ pressed }) => [styles.agent, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <RowDivider inset={AGENT_TEXT_INSET} />
      <RingedAvatar agent={profile.agent} face={profileFace(profile)} status={activity?.status ?? null} />
      <View style={styles.main}>
        <View style={styles.line}>
          <Text style={[type.rowTitle, styles.fill, { color: theme.text }]} numberOfLines={1}>{profile.name}</Text>
          {activity ? <Text style={[type.meta, { color: theme.text3 }]}>{ago(activity.at)}</Text> : null}
        </View>
        <Text style={[type.rowSub, { color }, activity && activity.status !== 'idle' && styles.strong]} numberOfLines={1}>{line}</Text>
      </View>
    </Pressable>
  )
}

// The agents the computer has ready, each starting the new-conversation sheet with it picked. Its
// mark alone: the names run long, and the sheet it opens says which it is.
function DirectAgents({ agents }: { agents: readonly AgentKind[] }) {
  const theme = useTheme()
  return (
    <View style={styles.direct}>
      <SectionLabel title={t('directAgents')} right={<Text style={[type.meta, { color: theme.text3 }]}>{t('directAgentsNote')}</Text>} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tilesScroll} contentContainerStyle={styles.tiles}>
        {agents.map((agent) => (
          <Pressable key={agent} accessibilityRole="button" accessibilityLabel={`${t('newConversation')} · ${agentName(agent)}`}
            onPress={() => { tap(); push({ name: 'new', agent }) }}
            style={({ pressed }) => [styles.tile, { backgroundColor: pressed ? theme.raised : theme.surface }]}>
            <AgentMark agent={agent} size={24} color={theme.text} />
          </Pressable>
        ))}
      </ScrollView>
    </View>
  )
}

const AVATAR = 40
const AGENT_TEXT_INSET = 12 + AVATAR + space.md
const TILE_GAP = space.sm
const TILE = 56

const styles = StyleSheet.create({
  fill: { flex: 1 },
  strong: { fontWeight: '500' },
  agent: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 10, paddingLeft: 12, paddingRight: 14, minHeight: 64 },
  main: { flex: 1, minWidth: 0, gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  direct: { gap: 6 },
  tilesScroll: { marginHorizontal: -space.inset },
  tiles: { paddingHorizontal: space.inset, gap: TILE_GAP },
  tile: { width: TILE, height: TILE, borderRadius: radius.group, alignItems: 'center', justifyContent: 'center' }
})
