import { sourceRunStop, type AutoInvestigationRun, type SourceRunQuestion, type SourceRunStop } from '@antumi/protocol'
import type { Notice } from './attention'
import { t } from './i18n'
import { inboxKey } from './source-inboxes'
import { reworkNotice } from './source-automation'

// What a stop for the issue's change says, by its cause. One a newer core gives that this one does
// not know reads as the core's own message.
export function sourceRunStopText(stop: SourceRunStop, message: string | null): string {
  if (stop.cause === 'done') return t('SourceRunStop.done')
  if (stop.cause === 'reassigned' && stop.assignee) return t('SourceRunStop.reassigned', { assignee: stop.assignee })
  return message || t('SourceRunStop.other')
}

// A question on the issue nobody answered in time, or whose reply could not reach the agent, which
// hands the run to the user.
const HANDED = new Set(['expired', 'undelivered'])
export function expiredQuestion(run: AutoInvestigationRun): SourceRunQuestion | null {
  if (run.fix?.state === 'waiting-user' && HANDED.has(run.fix.question?.state ?? '')) return run.fix.question ?? null
  return run.status === 'completed' && HANDED.has(run.question?.state ?? '') ? run.question ?? null : null
}

// What to tell of a run that came to need the user on its own: a stop, a question left unanswered,
// or what became of its task after the handover.
export function runNotice(run: AutoInvestigationRun): { key: string; notice: Notice } | null {
  const stopped = runStopNotice(run)
  if (stopped) return stopped
  const question = expiredQuestion(run)
  if (!question) {
    const rework = reworkNotice(run)
    return rework ? { key: rework.key, notice: { title: rework.title, body: rework.body, target: noticeTarget(run) } } : null
  }
  const undelivered = question.state === 'undelivered'
  return { key: `${run.id}:question:${question.askedAt}`, notice: { title: t(undelivered ? 'SourceQuestion.undeliveredNotice' : 'SourceQuestion.notice'),
    body: `${run.key} ${run.title} · ${t(undelivered ? 'SourceQuestion.undelivered' : 'SourceQuestion.expired')}`, target: noticeTarget(run) } }
}

export const noticeTarget = (run: AutoInvestigationRun): Notice['target'] => run.fix?.taskId ? { kind: 'task' as const, id: run.fix.taskId }
  : run.conversationId ? { kind: 'conversation' as const, id: run.conversationId } : { kind: 'inbox' as const, key: inboxKey(run) }

// The notification for a run waiting on the user after such a stop, with a key that is the same
// however often core tells of the run while it waits, so it is told once.
export function runStopNotice(run: AutoInvestigationRun): { key: string; notice: Notice } | null {
  const stop = sourceRunStop(run)
  if (!stop) return null
  const message = run.fix?.state === 'waiting-user' && run.fix.stop ? run.fix.message : run.message
  return { key: `${run.id}:${stop.at}`, notice: { title: t('SourceRunStop.notice'), body: `${run.key} ${run.title} · ${sourceRunStopText(stop, message)}`, target: noticeTarget(run) } }
}
