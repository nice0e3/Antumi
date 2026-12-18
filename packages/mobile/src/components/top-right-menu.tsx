import type { LucideIcon } from 'lucide-react-native'
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { radius, space, type, useTheme } from '../theme'

export type TopRightMenuItem = { label: string; icon: LucideIcon; onPress: () => void }

// A menu that drops from a button in the top bar. The page stays visible; a tap anywhere outside
// closes it rather than reaching the page below.
export function TopRightMenu({ visible, top, onClose, items }: {
  visible: boolean
  top: number
  onClose: () => void
  items: readonly TopRightMenuItem[]
}) {
  const theme = useTheme()
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.fill}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View style={[styles.card, { top, backgroundColor: theme.raised, borderColor: theme.border }]}>
          <View style={[styles.caret, { backgroundColor: theme.raised, borderColor: theme.border }]} />
          {items.map(({ label, icon: Icon, onPress }, index) => (
            <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
              onPress={() => { onClose(); onPress() }}
              style={({ pressed }) => [styles.row, index > 0 && [styles.divider, { borderTopColor: theme.border }], { backgroundColor: pressed ? theme.surface : 'transparent' }]}>
              <Icon size={18} color={theme.text} strokeWidth={1.9} />
              <Text style={[type.secondary, styles.label, { color: theme.text }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Under the plus, whose right edge is the screen's inset: the caret points up at it.
  card: {
    position: 'absolute', top: 0, right: space.lg, minWidth: 196, borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth, overflow: 'visible',
    shadowColor: '#000000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.18, shadowRadius: 16, elevation: 8
  },
  caret: {
    position: 'absolute', top: -6, right: 14, width: 12, height: 12, transform: [{ rotate: '45deg' }],
    borderTopWidth: StyleSheet.hairlineWidth, borderLeftWidth: StyleSheet.hairlineWidth
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, minHeight: 46 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  label: { fontWeight: '600' }
})
