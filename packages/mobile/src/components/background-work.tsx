import { Bot, Terminal } from 'lucide-react-native'
import { isSubagent, type ChatItem } from '@antumi/protocol'
import { backgroundLabel, bareCommand, canStop } from '../background-work'
import { workedFor } from '../chat-text'
import { t } from '../i18n'
import { useNow } from './quota'
import { Sheet } from './sheet'
import { Button, ListGroup, ListRow, Muted } from './ui'

type Tool = Extract<ChatItem, { kind: 'tool' }>

// What the agent has running in the background, each with what it is and how long it has run, and
// a stop of its own where the computer lets this phone stop it. A stop says so until the work
// reports stopped, which takes its row away; one that did not go through can be asked again.
export function BackgroundSheet({ work, stoppable, stopping, onStop, onClose }: {
  work: readonly Tool[]
  stoppable: boolean
  stopping: ReadonlySet<string>
  onStop: (tool: Tool) => void
  onClose: () => void
}) {
  const now = useNow(1_000, work.length > 0)
  return (
    <Sheet title={t('backgroundListTitle')} onClose={onClose}>
      {work.length === 0 ? <Muted center>{t('backgroundNone')}</Muted> : (
        <ListGroup>
          {work.map((tool) => {
            const subagent = isSubagent(tool.name)
            const what = subagent ? t('backgroundSubagent') : bareCommand(tool.input ?? tool.title) || t('backgroundCommand')
            const waiting = stopping.has(tool.id)
            return (
              <ListRow key={tool.id} icon={subagent ? Bot : Terminal} title={backgroundLabel(tool)} subtitleLines={2}
                subtitle={`${what} · ${t('backgroundRanFor', { time: workedFor(Math.max(0, now - tool.at)) })}`}
                trailing={stoppable && canStop(tool) ? (
                  <Button label={t(waiting ? 'backgroundStopping' : 'backgroundStop')} disabled={waiting} onPress={() => onStop(tool)} />
                ) : undefined} />
            )
          })}
        </ListGroup>
      )}
    </Sheet>
  )
}
