import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { type, useTheme } from '../theme'
import { tap } from './ui'

export type SwipeAction = { key: string; label: string; icon: LucideIcon; danger?: boolean; onPress: () => void }

const ACTION_WIDTH = 72

// A row that slides left to show its actions. Only horizontal movement is claimed, so the list
// scrolls and the row's own buttons keep their taps; while open, a tap on the row closes it.
export function ConversationSwipe({ actions, children }: { actions?: readonly SwipeAction[]; children: ReactNode }) {
  const theme = useTheme()
  const width = (actions?.length ?? 0) * ACTION_WIDTH
  const offset = useRef(new Animated.Value(0)).current
  const opened = useRef(false)
  const [open, setOpen] = useState(false)
  const responder = useMemo(() => {
    const settle = (to: number) => {
      opened.current = to !== 0
      setOpen(to !== 0)
      Animated.spring(offset, { toValue: to, useNativeDriver: true, bounciness: 0, speed: 20 }).start()
    }
    const at = (dx: number) => Math.min(0, Math.max(-width, (opened.current ? -width : 0) + dx))
    return {
      settle,
      handlers: PanResponder.create({
        onMoveShouldSetPanResponder: (_, { dx, dy }) => width > 0 && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 2 && (dx < 0 || opened.current),
        onPanResponderMove: (_, { dx }) => offset.setValue(at(dx)),
        onPanResponderRelease: (_, { dx, vx }) => settle(at(dx) < -width / 2 || vx < -0.5 ? -width : 0),
        onPanResponderTerminate: () => settle(opened.current ? -width : 0)
      }).panHandlers
    }
  }, [offset, width])
  if (!actions?.length) return <>{children}</>
  return (
    <View style={styles.clip}>
      <View style={styles.actions}>
        {actions.map((action) => {
          const Icon = action.icon
          const color = action.danger ? theme.danger : theme.text
          return (
            <Pressable key={action.key} accessibilityRole="button" accessibilityLabel={action.label} onPress={() => { tap(); responder.settle(0); action.onPress() }}
              style={({ pressed }) => [styles.action, { backgroundColor: action.danger ? theme.dangerSoft : theme.raised, opacity: pressed ? 0.7 : 1 }]}>
              <Icon size={20} color={color} strokeWidth={1.9} />
              <Text style={[type.meta, styles.label, { color }]} numberOfLines={1}>{action.label}</Text>
            </Pressable>
          )
        })}
      </View>
      <Animated.View style={{ backgroundColor: theme.surface, transform: [{ translateX: offset }] }} {...responder.handlers}>
        {children}
        {open ? <Pressable accessibilityRole="button" accessibilityLabel={actions.map((action) => action.label).join(' · ')} style={StyleSheet.absoluteFill} onPress={() => responder.settle(0)} /> : null}
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  actions: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, flexDirection: 'row', justifyContent: 'flex-end' },
  action: { width: ACTION_WIDTH, alignItems: 'center', justifyContent: 'center', gap: 4 },
  label: { fontWeight: '600' }
})
