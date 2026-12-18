import { memo } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated from 'react-native-reanimated'
import Svg, { Circle, Path } from 'react-native-svg'
import type { AgentKind } from '@antumi/protocol'
import { radius, useTheme } from '../theme'
import { MascotFace, type Face } from './agent-face'
import { AgentMark } from './agent-mark'
import { useTurn } from './status-glyph'

// An agent with a ring saying what it does: turning while it works, a still ring in the waiting
// colour while it waits on the user, none when idle. A saved agent shows its face, frameless as on the
// desktop; an agent called as it is, its mark on a disc.

type RingStatus = 'waiting' | 'running' | 'idle' | null

export const RingedAvatar = memo(function RingedAvatar({ agent, face = null, size = 40, status = null }: { agent: AgentKind; face?: Face | null; size?: number; status?: RingStatus }) {
  const theme = useTheme()
  const inset = Math.round(size * 0.11)
  return (
    <View style={{ width: size, height: size }}>
      {face ? (
        <View style={[styles.disc, { top: inset, left: inset, right: inset, bottom: inset }]}>
          <MascotFace face={face} size={size - inset * 2} />
        </View>
      ) : (
        <View style={[styles.disc, { top: inset, left: inset, right: inset, bottom: inset, backgroundColor: theme.raised }]}>
          <AgentMark agent={agent} size={Math.round(size * 0.4)} color={theme.text} />
        </View>
      )}
      {status === 'waiting' ? (
        <Svg style={StyleSheet.absoluteFill} viewBox="0 0 40 40">
          <Circle cx={20} cy={20} r={18.6} fill="none" stroke={theme.waiting} strokeWidth={2.2} />
        </Svg>
      ) : status === 'running' ? <TurningRing /> : null}
    </View>
  )
})

function TurningRing() {
  const theme = useTheme()
  const spin = useTurn()
  return (
    <Animated.View style={[StyleSheet.absoluteFill, spin]}>
      <Svg width="100%" height="100%" viewBox="0 0 40 40">
        <Circle cx={20} cy={20} r={18.6} fill="none" stroke={theme.borderStrong} strokeWidth={2} />
        <Path d="M20 1.4a18.6 18.6 0 0 1 18.6 18.6" fill="none" stroke={theme.running} strokeWidth={2.4} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  disc: { position: 'absolute', borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' }
})
