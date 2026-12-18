import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Bot, ListChecks, MessageCircle, User, type LucideIcon } from 'lucide-react-native'
import { HOME_TABS, selectTab, useHomeTabs, type HomeTab } from '../home-tabs'
import { t } from '../i18n'
import { useSession } from '../session'
import { bars, radius, space, type, useTheme } from '../theme'
import { tasksToReview } from '../waiting-items'
import { tap } from './ui'
import { useWaitingConversations } from './waiting'

// The home screen's bottom bar: the four tabs, with how many wait on the user on two of them.

const TABS = {
  conversations: { icon: MessageCircle, label: 'tabConversations' },
  tasks: { icon: ListChecks, label: 'tabTasks' },
  agents: { icon: Bot, label: 'tabAgents' },
  me: { icon: User, label: 'tabMe' }
} as const satisfies Record<HomeTab, { icon: LucideIcon; label: string }>

export function TabBar() {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const active = useHomeTabs((s) => s.tab)
  const waiting = useWaitingConversations().length
  const review = useSession((s) => tasksToReview(s.tasks))
  const counts: Partial<Record<HomeTab, number>> = { conversations: waiting, tasks: review }
  // Switches on touch-down, as a native tab bar does; onPress still comes for screen readers.
  const choose = (tab: HomeTab) => {
    if (useHomeTabs.getState().tab === tab) return
    selectTab(tab)
    tap()
  }
  return (
    <View accessibilityRole="tablist" style={[styles.bar, { height: bars.tab + insets.bottom, paddingBottom: insets.bottom, backgroundColor: theme.surface, borderTopColor: theme.border }]}>
      {HOME_TABS.map((tab) => {
        const { icon: Icon, label } = TABS[tab]
        const selected = tab === active
        const color = selected ? theme.selected : theme.text3
        const count = counts[tab] ?? 0
        return (
          <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={count > 0 ? `${t(label)} · ${count}` : t(label)}
            onPressIn={() => choose(tab)} onPress={() => choose(tab)}
            style={({ pressed }) => [styles.tab, pressed && styles.pressed]}>
            <Icon size={24} color={color} strokeWidth={selected ? 2.25 : 1.75} />
            <Text style={[type.tabLabel, { color }]}>{t(label)}</Text>
            {count > 0 ? (
              <View style={[styles.badge, { backgroundColor: theme.waiting, borderColor: theme.surface }]}>
                <Text style={[type.badge, { color: theme.onStatus }]}>{count > 99 ? '99+' : count}</Text>
              </View>
            ) : null}
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  pressed: { opacity: 0.55 },
  badge: {
    position: 'absolute', top: space.xs, left: '50%', marginLeft: 5, minWidth: 20, height: 20, paddingHorizontal: 5,
    borderRadius: radius.pill, borderWidth: 2, alignItems: 'center', justifyContent: 'center'
  }
})
