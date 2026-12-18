import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Check, ChevronRight, Laptop, ScanLine, Terminal } from 'lucide-react-native'
import { ago, t } from '../i18n'
import { push } from '../navigation'
import { connect, useSession, type LinkStatus } from '../session'
import { sshAvailable } from '../ssh'
import { computerLabel, type Computer } from '../storage'
import { radius, space, type, useTheme, type Theme } from '../theme'
import { Sheet } from './sheet'
import { ListGroup, RowDivider, ROW_PADDING, tap } from './ui'

// The paired computers as rows, and the sheet the header's computer button opens to switch.

// The current computer's live link, or how another one was left.
function linkOf(computer: Computer, current: string | null, status: LinkStatus): LinkStatus | undefined {
  return computer.key === current ? status : computer.paused
}

export function linkText(computer: Computer, live: LinkStatus | undefined): string {
  return live === 'online' ? t('online') : live === 'connecting' ? t('connecting') : live === 'revoked' ? t('revoked') : live === 'disconnected' ? t('disconnected')
    : computer.lastOnlineAt ? t('offlineSince', { when: ago(computer.lastOnlineAt) }) : t('offline')
}

export function linkColor(theme: Theme, live: LinkStatus | undefined): string {
  return live === 'online' ? theme.success : live === 'connecting' ? theme.running : live === 'revoked' ? theme.danger : theme.text3
}

// Switches to a computer in place; false for a revoked one, which opens pairing again instead.
export function openPairedComputer(computer: Computer): boolean {
  const { current, status } = useSession.getState()
  if (linkOf(computer, current, status) === 'revoked') {
    push({ name: 'pair' })
    return false
  }
  if (computer.key !== current || status !== 'online') void connect(computer.key)
  return true
}

function ComputerRow({ computer, checked, onPress }: { computer: Computer; checked: boolean; onPress: () => void }) {
  const theme = useTheme()
  const current = useSession((s) => s.current)
  const status = useSession((s) => s.status)
  const live = linkOf(computer, current, status)
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: checked }} onPress={() => { tap(); onPress() }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <RowDivider inset={TEXT_INSET} />
      <View style={[styles.tile, { backgroundColor: theme.raised }]}><Laptop size={20} color={theme.text} strokeWidth={1.8} /></View>
      <View style={styles.main}>
        <View style={styles.line}>
          <Text style={[type.rowTitle, styles.flex, { color: theme.text }]} numberOfLines={1}>{computerLabel(computer)}</Text>
          <Text style={[type.meta, { color: theme.text3 }]}>{computer.access === 'operate' ? t('accessOperate') : t('accessView')}</Text>
        </View>
        <View style={styles.line}>
          <View style={[styles.dot, { backgroundColor: linkColor(theme, live) }]} />
          <Text style={[type.rowSub, styles.flex, { color: live === 'revoked' ? theme.danger : theme.textMuted }]} numberOfLines={1}>{linkText(computer, live)}</Text>
        </View>
      </View>
      <View style={styles.check}>{checked ? <Check size={20} color={theme.selected} /> : null}</View>
    </Pressable>
  )
}

function PairRow({ onPress }: { onPress: () => void }) {
  const theme = useTheme()
  return (
    <Pressable accessibilityRole="button" onPress={() => { tap(); onPress() }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <RowDivider inset={TEXT_INSET} />
      <View style={[styles.tile, { backgroundColor: theme.raised }]}><ScanLine size={20} color={theme.text} strokeWidth={1.8} /></View>
      <Text style={[type.rowTitle, styles.flex, { color: theme.text }]}>{t('pairNewComputer')}</Text>
      <ChevronRight size={16} color={theme.text3} />
    </Pressable>
  )
}

function SshRow({ onPress }: { onPress: () => void }) {
  const theme = useTheme()
  return (
    <Pressable accessibilityRole="button" onPress={() => { tap(); onPress() }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <RowDivider inset={TEXT_INSET} />
      <View style={[styles.tile, { backgroundColor: theme.raised }]}><Terminal size={20} color={theme.text} strokeWidth={1.8} /></View>
      <Text style={[type.rowTitle, styles.flex, { color: theme.text }]}>{t('addViaSsh')}</Text>
      <ChevronRight size={16} color={theme.text3} />
    </Pressable>
  )
}

// Every paired computer, the current one checked, then pairing or adding one over SSH. separatePair:
// those rows in a card of their own, as the sheet has it, rather than under the computers.
export function ComputerList({ onPick, onPair, onSsh = () => push({ name: 'sshPair' }), title, separatePair = false }: {
  onPick: (computer: Computer) => void
  onPair: () => void
  onSsh?: () => void
  title?: string
  separatePair?: boolean
}) {
  const computers = useSession((s) => s.computers)
  const current = useSession((s) => s.current)
  const rows = computers.map((computer) => <ComputerRow key={computer.key} computer={computer} checked={computer.key === current} onPress={() => onPick(computer)} />)
  const add = (
    <>
      <PairRow onPress={onPair} />
      {sshAvailable ? <SshRow onPress={onSsh} /> : null}
    </>
  )
  if (!separatePair) return <ListGroup title={title}>{rows}{add}</ListGroup>
  return (
    <>
      {rows.length > 0 ? <ListGroup title={title}>{rows}</ListGroup> : null}
      <ListGroup>{add}</ListGroup>
    </>
  )
}

export function ComputerSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title={t('computers')} onClose={onClose}>
      <ComputerList separatePair
        onPick={(computer) => { onClose(); openPairedComputer(computer) }}
        onPair={() => { onClose(); push({ name: 'pair' }) }}
        onSsh={() => { onClose(); push({ name: 'sshPair' }) }} />
    </Sheet>
  )
}

const TILE = 36
const TEXT_INSET = ROW_PADDING + TILE + space.md

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: ROW_PADDING, paddingVertical: space.sm + 2, minHeight: 56 },
  tile: { width: TILE, height: TILE, borderRadius: radius.tile, alignItems: 'center', justifyContent: 'center' },
  main: { flex: 1, gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: radius.pill },
  check: { width: 20, alignItems: 'center' }
})
