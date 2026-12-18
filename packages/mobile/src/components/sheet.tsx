import type { ReactNode } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, X } from 'lucide-react-native'
import { NoticeToast, tap } from './ui'
import { t } from '../i18n'
import { bars, radius, space, type, useTheme } from '../theme'

// A panel rising from the bottom over the page, closed by its X, the backdrop or back. Its own
// background is the page's, so the cards in it stand out as they do on a screen.
// extra: something small at the right of the title, before the close button.
export function Sheet({ title, onClose, children, animationType = 'slide', extra }: { title: string; onClose: () => void; children: ReactNode; animationType?: 'slide' | 'none'; extra?: ReactNode }) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal transparent animationType={animationType} onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable style={[styles.backdrop, { backgroundColor: theme.overlay }]} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: theme.bg, paddingBottom: insets.bottom + space.lg }]}>
        <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
        <View style={styles.head}>
          <Text style={[type.navTitle, styles.flex, { color: theme.text }]} numberOfLines={1}>{title}</Text>
          {extra}
          <Pressable accessibilityRole="button" accessibilityLabel={t('close')} hitSlop={8} onPress={() => { tap(); onClose() }}
            style={({ pressed }) => [styles.close, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
            <X size={16} color={theme.textMuted} strokeWidth={2} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body}>{children}</ScrollView>
        {/* The page's toast sits under this modal, so a notice raised here shows in the sheet. */}
        <NoticeToast bottom={insets.bottom + space.lg} />
      </View>
    </Modal>
  )
}

export type Choice = { value: string; label: string; detail?: string | null }

// One question of a sheet: its answers in a card, the current one (or several) checked.
export function ChoiceList({ title, choices, current, onPick, detailLines = 1, disabled = false }: { title?: string; choices: readonly Choice[]; current: string | readonly string[] | null; onPick: (value: string) => void; detailLines?: number; disabled?: boolean }) {
  const theme = useTheme()
  if (choices.length === 0) return null
  const checked = (value: string) => (typeof current === 'string' ? value === current : current?.includes(value) ?? false)
  return (
    <View style={styles.group}>
      {title ? <Text style={[type.sectionLabel, styles.groupTitle, { color: theme.text3 }]}>{title}</Text> : null}
      <View style={[styles.card, { backgroundColor: theme.surface }]}>
        {choices.map(({ value, label, detail }, index) => (
          <Pressable key={value} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled, selected: checked(value) }}
            onPress={() => { tap(); onPick(value) }}
            style={[styles.row, index > 0 && { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth }, disabled && styles.rowDisabled]}>
            <View style={styles.flex}>
              <Text style={[type.rowTitle, { color: theme.text, fontWeight: checked(value) ? '600' : '400' }]}>{label}</Text>
              {detail ? <Text style={[type.rowSub, { color: theme.textMuted }]} numberOfLines={detailLines}>{detail}</Text> : null}
            </View>
            {checked(value) ? <Check size={18} color={theme.selected} /> : null}
          </Pressable>
        ))}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1 },
  sheet: { borderTopLeftRadius: radius.floating, borderTopRightRadius: radius.floating, maxHeight: '82%', paddingTop: 6 },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: radius.pill },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, height: bars.nav, paddingHorizontal: space.inset },
  close: { width: 30, height: 30, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: space.inset, gap: space.md, paddingBottom: space.lg },
  group: { gap: 6 },
  groupTitle: { paddingHorizontal: space.md },
  card: { borderRadius: radius.group, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: 14, paddingVertical: 12, minHeight: 48 },
  rowDisabled: { opacity: 0.4 }
})
