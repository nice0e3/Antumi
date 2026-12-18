import { useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import { ChevronDown } from 'lucide-react-native'
import { useHomeTabs, type HomeTab } from '../home-tabs'
import { t } from '../i18n'
import { computerOf, useSession } from '../session'
import { bars, radius, space, type, useTheme } from '../theme'
import { ComputerSheet, linkColor } from './computers'
import { LinkBanner, ScrollBody, tap } from './ui'
import { NEEDS_YOU_HEIGHT } from './waiting'
import { Ticking } from './ticking'
import { computerLabel } from '../storage'

// A tab of the home screen: the computer button and actions in the bar, the page title under it.

// Whether a tab is what the user sees: home on top of the stack, this tab picked, the app unlocked.
// Work done only while shown (watching, ticking) waits on it, as a pushed screen's waits on focus.
export function useTabShown(tab: HomeTab): boolean {
  const focused = useIsFocused()
  const picked = useHomeTabs((s) => s.tab === tab)
  const locked = useSession((s) => s.locked)
  return focused && picked && !locked
}

// A tab's timers and rings move only while it is shown.
export function TabTicking({ tab, children }: { tab: HomeTab; children: ReactNode }) {
  return <Ticking.Provider value={useTabShown(tab)}>{children}</Ticking.Provider>
}

// The current computer and how its link stands; tapped, the sheet to switch computers.
function HostButton() {
  const theme = useTheme()
  const computer = useSession(computerOf)
  const status = useSession((s) => s.status)
  const [open, setOpen] = useState(false)
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={t('switchComputer')} hitSlop={6} onPress={() => { tap(); setOpen(true) }}
        style={({ pressed }) => [styles.host, { opacity: pressed ? 0.6 : 1 }]}>
        <View style={[styles.dot, { backgroundColor: linkColor(theme, computer ? status : undefined) }]} />
        <Text style={[styles.hostName, { color: theme.text }]} numberOfLines={1}>{computer ? computerLabel(computer) : t('appName')}</Text>
        <ChevronDown size={16} color={theme.text3} />
      </Pressable>
      {open ? <ComputerSheet onClose={() => setOpen(false)} /> : null}
    </>
  )
}

// Room under a tab's last row for the needs-you bar floating over it.
const BOTTOM_ROOM = NEEDS_YOU_HEIGHT + space.sm + space.lg

export function TabScreen({ title, note, actions, children, onRefresh, onEndReached, onScroll, overlay }: {
  title: string
  // A short word at the right of the title, such as how many wait.
  note?: string
  // Up to two IconButtons at the right of the bar.
  actions?: ReactNode
  children: ReactNode
  onRefresh?: () => Promise<void>
  onEndReached?: () => void
  onScroll?: (offset: number) => void
  // What floats over the bottom of the tab, outside the scroll (a capsule, the needs-you bar).
  overlay?: ReactNode
}) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={styles.screen}>
      <View style={[styles.bar, { marginTop: insets.top }]}>
        <HostButton />
        <View style={styles.fill} />
        {actions}
      </View>
      <ScrollBody onRefresh={onRefresh} onEndReached={onEndReached} onScroll={onScroll} bottom={BOTTOM_ROOM}>
        {/* Scrolls with the rows, so they never slide under a title fixed above them. */}
        <View style={styles.title}>
          <Text style={[type.pageTitle, styles.fill, { color: theme.text }]} numberOfLines={1}>{title}</Text>
          {note ? <Text style={[type.rowSub, styles.note, { color: theme.textMuted }]}>{note}</Text> : null}
        </View>
        <LinkBanner />
        {children}
      </ScrollBody>
      {overlay}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  bar: { height: bars.nav, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.inset },
  host: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 36, flexShrink: 1 },
  dot: { width: 7, height: 7, borderRadius: radius.pill },
  hostName: { fontSize: 15, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  title: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, marginTop: -space.sm, marginBottom: -space.xs },
  note: { fontVariant: ['tabular-nums'] }
})
