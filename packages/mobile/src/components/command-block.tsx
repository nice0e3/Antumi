import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { t } from '../i18n'
import { mono, radius, space, type, useTheme } from '../theme'
import { LineMeasure } from './line-measure'
import { tap } from './ui'

// Unfolded, it takes this share of the screen at most: the card around it stops at two fifths, and
// its title and the control that folds it again must fit in the rest without scrolling the card.
const OPEN_HEIGHT = 0.2

// A command waiting for approval, folded to its first lines; one cut short says so and unfolds in
// place, scrolling inside a capped height so the answers under it stay on screen. Nobody allows a
// command they could not read in full.
export function CommandBlock({ command, lines }: { command: string; lines: number }) {
  const theme = useTheme()
  const { height } = useWindowDimensions()
  const [total, setTotal] = useState(0)
  const [open, setOpen] = useState(false)
  const cut = total > lines
  const text = [styles.code, { color: theme.text }]
  return (
    <View style={styles.wrap}>
      {open ? (
        <ScrollView style={[styles.box, { backgroundColor: theme.raised, maxHeight: Math.round(height * OPEN_HEIGHT) }]} contentContainerStyle={styles.pad} nestedScrollEnabled>
          <Text selectable style={text}>{command}</Text>
        </ScrollView>
      ) : (
        <View style={[styles.box, styles.pad, { backgroundColor: theme.raised }]}>
          <Text style={text} numberOfLines={lines}>{command}</Text>
          <LineMeasure text={command} style={text} onLines={setTotal} />
        </View>
      )}
      {cut ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={8} onPress={() => { tap(); setOpen(!open) }} style={styles.toggle}>
          {open ? null : <Text style={[type.meta, styles.note, { color: theme.textMuted }]} numberOfLines={1}>{t('commandCut', { count: total })}</Text>}
          <Text style={[type.rowSub, styles.strong, { color: theme.accent }]}>{open ? t('showFewer') : t('showAll')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  strong: { fontWeight: '600' },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 18 },
  box: { borderRadius: radius.tile, flexGrow: 0 },
  pad: { paddingHorizontal: space.md, paddingVertical: 9 },
  toggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space.sm, minHeight: 24 },
  note: { flexShrink: 1 }
})
