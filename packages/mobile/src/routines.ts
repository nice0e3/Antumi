import { conversationAsking, conversationWaiting, type Conversation, type ScheduledRun } from '@antumi/protocol'
import { locale, strings, t } from './i18n'

export function groupedUnderRoutine(conversation: Conversation, routineIds: ReadonlySet<string>): boolean {
  return Boolean(conversation.routineId && routineIds.has(conversation.routineId)
    && !conversationWaiting(conversation) && !conversationAsking(conversation))
}

export function runStatus(run: ScheduledRun) {
  if (run.status === 'cancelled' && run.error === 'previous-running') return 'skipped'
  return run.status === 'started' ? run.outcome ?? 'running' : run.status
}

export function runStatusLabel(run: ScheduledRun): string {
  return strings.routineRunStatuses[runStatus(run)]
}

const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })

export function runTime(run: ScheduledRun): string {
  return time.format(run.dueAt ?? run.createdAt)
}

export function runError(run: Pick<ScheduledRun, 'error'>): string | null {
  if (run.error === 'conversation-archived') return t('routineConversationArchived')
  if (run.error === 'provider-route-busy') return t('providerRouteBusy')
  if (run.error === 'chat-busy') return t('chatBusy')
  return run.error === 'previous-running' ? null : run.error
}
