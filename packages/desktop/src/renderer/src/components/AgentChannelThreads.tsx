import type { AgentWork as Work } from '@antumi/protocol'
import { useNow } from '../usage-format'
import { t } from '../i18n'
import { Group, ThreadRow } from './AgentWork'
import './agent-work.css'

// The threads askers hold with the agent on chat platforms, in its platforms section under the
// connections they came in on. Nothing while there are none.
export function AgentChannelThreads({ work }: { work: Work | null }) {
  const now = useNow(60_000)
  const threads = work?.threads ?? []
  if (threads.length === 0) return null
  return <div className="agent-work">
    <Group title={t('AgentWork.threads')} count={threads.length}>{threads.map((thread) => <ThreadRow key={thread.conversationId} thread={thread} now={now} />)}</Group>
  </div>
}
