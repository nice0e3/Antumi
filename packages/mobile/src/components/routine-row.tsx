import { Text } from 'react-native'
import { Clock } from 'lucide-react-native'
import type { RoutineSummary } from '@antumi/protocol'
import { ago, t } from '../i18n'
import { push } from '../navigation'
import { runStatus, runStatusLabel } from '../routines'
import { type, useTheme } from '../theme'
import { ListRow } from './ui'

// A routine in a list: how its latest run went, or how it runs where it has not yet, opening its page.
export function RoutineRow({ routine }: { routine: RoutineSummary }) {
  const theme = useTheme()
  const run = routine.lastRun
  const status = run ? runStatus(run) : null
  return (
    <ListRow icon={Clock} title={routine.title}
      subtitle={run ? runStatusLabel(run) : t(routine.conversationMode === 'reuse' ? 'routineReuseConversation' : 'routineNewConversation')}
      subtitleTone={status === 'awaiting' ? 'waiting' : status === 'running' || status === 'starting' ? 'running' : status === 'failed' ? 'danger' : status === 'completed' ? 'success' : 'muted'}
      trailing={run ? <Text style={[type.meta, { color: theme.text3 }]}>{ago(run.dueAt ?? run.createdAt)}</Text> : undefined}
      onPress={() => push({ name: 'routine', id: routine.id })} />
  )
}
