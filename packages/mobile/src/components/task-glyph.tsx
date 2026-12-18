import { memo } from 'react'
import Svg, { Circle, Path } from 'react-native-svg'
import type { TaskStatus } from '@antumi/protocol'
import { useTheme, type Theme } from '../theme'

// A task's status as a small pie filling up: an empty ring to start, half while it runs, three
// quarters once back for review, a check when done, a cross when given up.

function taskStatusColor(theme: Theme, status: TaskStatus): string {
  return status === 'running' ? theme.running : status === 'review' ? theme.waiting : status === 'done' ? theme.success : theme.text3
}

export function taskStatusSoft(theme: Theme, status: TaskStatus): string {
  return status === 'running' ? theme.runningSoft : status === 'review' ? theme.waitingSoft : status === 'done' ? theme.successSoft : theme.raised
}

export const TaskGlyph = memo(function TaskGlyph({ status, size = 14 }: { status: TaskStatus; size?: number }) {
  const theme = useTheme()
  const color = taskStatusColor(theme, status)
  return (
    <Svg width={size} height={size} viewBox="0 0 14 14">
      {status === 'done' ? (
        <>
          <Circle cx={7} cy={7} r={7} fill={color} />
          <Path d="M4.2 7.2 6.1 9.1 9.9 5.1" fill="none" stroke={theme.onStatus} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <Circle cx={7} cy={7} r={6} fill="none" stroke={color} strokeWidth={1.5} />
          {status === 'running' ? <Path d="M7 7V3.5A3.5 3.5 0 0 1 7 10.5Z" fill={color} /> : null}
          {status === 'review' ? <Path d="M7 7V3.5A3.5 3.5 0 1 1 3.5 7Z" fill={color} /> : null}
          {status === 'abandoned' ? <Path d="M5 5l4 4M9 5l-4 4" fill="none" stroke={color} strokeWidth={1.4} strokeLinecap="round" /> : null}
        </>
      )}
    </Svg>
  )
})
