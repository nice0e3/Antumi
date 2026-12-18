import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'

// How many lines a text takes unclamped in the width it is given, laid out out of sight: a Text
// with numberOfLines reports only the lines it shows on some platforms, so it cannot say it was cut.
// Give it the clamped Text's style, inside the same width.
export function LineMeasure({ text, style, onLines }: { text: string; style: StyleProp<TextStyle>; onLines: (lines: number) => void }) {
  return (
    <View style={styles.hidden} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={style} onTextLayout={(event) => onLines(event.nativeEvent.lines.length)}>{text}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  hidden: { height: 0, overflow: 'hidden' }
})
