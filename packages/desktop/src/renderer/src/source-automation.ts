import { SOURCE_RUN_AWAITING_REPLY, type AutoInvestigationRun, type SourceFixInfo, type SourceFixSettled, type Task } from '@antumi/protocol'
import { t } from './i18n'

// The inbox's view of automatic runs by where they stand (docs/SOURCE-AUTO-INVESTIGATION.md):
// waiting on the user first, then at work, waiting on a reply on the issue, and handed over. A run
// the user took over, one that never became anything, or an analysis that only gave its conclusion
// (no task was handed over) is no longer automatic and is left out.
export const AUTOMATION_GROUPS = ['attention', 'working', 'awaiting', 'handed'] as const
export type AutomationGroup = typeof AUTOMATION_GROUPS[number]

const FIX_WORKING = new Set(['queued', 'preparing', 'working', 'checking', 'opening-pr'])
const RUN_WORKING = new Set(['queued', 'preparing', 'running', 'retry-wait'])
// A reply whose author the plugin cannot tell does not wake the agent: the user has to send it on,
// so the question no longer waits on anyone else.
const asked = (fix: SourceFixInfo) => fix.state === 'waiting-user' && !fix.stop && fix.question?.state === 'asked'
const awaitsReply = (fix: SourceFixInfo) => asked(fix) && !fix.question?.unattributed
export const replyUnattributed = (fix: SourceFixInfo) => asked(fix) && !!fix.question?.unattributed

export type TaskAlertKind = 'reply' | 'attention' | 'unattributed' | 'awaiting-reply'
// What a task's waiting agent badge says: a task stopped by reconcile, or holding a reply it cannot
// tell the author of, waits on the user; one that asked on its issue waits on someone else; any
// other waits on the user's reply.
export function taskAlertKind(task: Pick<Task, 'status' | 'awaitingInput'>, fix?: SourceFixInfo | null): TaskAlertKind | null {
  if (task.status === 'done' || task.status === 'abandoned' || !task.awaitingInput) return null
  if (fix?.state === 'waiting-user' && fix.stop) return 'attention'
  if (fix && replyUnattributed(fix)) return 'unattributed'
  return fix && awaitsReply(fix) ? 'awaiting-reply' : 'reply'
}

function fixGroup(fix: SourceFixInfo): AutomationGroup | null {
  if (fix.state === 'handed-over' || fix.state === 'skipped') return null
  if (FIX_WORKING.has(fix.state)) return 'working'
  if (awaitsReply(fix)) return 'awaiting'
  if (fix.state === 'waiting-user' || fix.state === 'failed') return 'attention'
  return fix.settled?.attention ? 'attention' : 'handed'
}

export function automationGroup(run: AutoInvestigationRun): AutomationGroup | null {
  const fix = run.fix
  // Once a task is opened, it is what the run stands at.
  if (fix && fix.state !== 'skipped') return fixGroup(fix)
  if (RUN_WORKING.has(run.status)) return 'working'
  if (run.status === 'waiting-user') return run.reason === SOURCE_RUN_AWAITING_REPLY && !run.question?.unattributed ? 'awaiting' : 'attention'
  return run.status === 'failed' ? 'attention' : null
}

// Each group's runs, the latest change first.
export function automationGroups(runs: readonly AutoInvestigationRun[]): Record<AutomationGroup, AutoInvestigationRun[]> {
  const groups: Record<AutomationGroup, AutoInvestigationRun[]> = { attention: [], working: [], awaiting: [], handed: [] }
  for (const run of [...runs].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const group = automationGroup(run)
    if (group) groups[group].push(run)
  }
  return groups
}

// Why core no longer follows a task in review, by its cause; one a newer core gives that this
// one does not know reads as the core's own message.
export function settledText(settled: SourceFixSettled, message: string | null): string {
  if (settled.cause === 'done') return settled.assignee ? t('SourceRework.acceptedDoneBy', { status: settled.status ?? '', assignee: settled.assignee }) : t('SourceRework.acceptedDone', { status: settled.status ?? '' })
  if (settled.cause === 'merged') return t('SourceRework.acceptedMerged')
  if (settled.cause === 'reassigned') return t('SourceRework.reassigned', { assignee: settled.assignee ?? '' })
  if (settled.cause === 'cycle-limit') return t('SourceRework.cycleLimit')
  if (settled.cause === 'pull-limit') return t('SourceRework.pullLimit')
  if (settled.cause === 'expired') return t('SourceRework.expired')
  return message || t('SourceRework.settled')
}

const ACCEPTED = new Set(['done', 'merged'])
const accepted = (info: SourceFixInfo) => info.state === 'ready' && !!info.settled && ACCEPTED.has(info.settled.cause)
// What a task's state reads as: one core accepted for the user is no longer awaiting acceptance,
// and one waiting on a reply on its issue does not need the user.
export function fixStateText(info: SourceFixInfo): string {
  if (accepted(info)) return t('SourceRework.accepted')
  if (awaitsReply(info)) return t('AutoInvestigation.awaitingReply')
  return t(`SourceFix.state.${info.state}`)
}

// How loud a task's state is: by the group it puts its run in, a task accepted for the user done.
export type AutomationTone = AutomationGroup | 'accepted' | 'idle'
export function fixTone(info: SourceFixInfo): AutomationTone {
  return accepted(info) ? 'accepted' : fixGroup(info) ?? 'idle'
}

// What went on after the handover, beside the state: the round the task is in, the latest time it
// was sent back, and how often a pull request's feedback went back to its agent.
export function reworkFacts(info: SourceFixInfo): string[] {
  return [
    info.cycle && info.cycle > 1 ? t('SourceRework.cycle', { cycle: info.cycle }) : null,
    info.returned ? t('SourceRework.returned', { from: info.returned.from, to: info.returned.to }) : null,
    info.handbacks ? t('SourceRework.handbacks', { count: info.handbacks }) : null
  ].filter((fact) => fact !== null)
}

// Told once, by its time: what core did on its own that the user should hear of, a task taken
// back out of review to rework or to answer its pull request's feedback included.
const TITLES: Record<string, () => string> = {
  'returned': () => t('SourceRework.reworkNotice'), 'handed-back': () => t('SourceRework.handedBackNotice'), 'review-noted': () => t('SourceRework.reviewNotedNotice'),
  'returned-elsewhere': () => t('SourceRework.returnedElsewhereNotice'), 'accepted': () => t('SourceRework.acceptedNotice')
}
export function reworkNotice(run: AutoInvestigationRun): { key: string; at: number; title: string; body: string } | null {
  const fix = run.fix
  const notice = fix?.notice
  if (!fix || !notice || (notice.kind !== 'settled' && !TITLES[notice.kind])) return null
  const text = (notice.kind === 'accepted' || notice.kind === 'settled') && fix.settled ? settledText(fix.settled, notice.message) : notice.message
  const title = TITLES[notice.kind]?.() ?? (fix.settled?.attention ? t('SourceRework.attentionNotice') : t('SourceRework.endedNotice'))
  return { key: `${run.id}:rework:${notice.at}`, at: notice.at, title, body: `${run.key} ${run.title} · ${text}` }
}

// What of core's own moves the user has been told of, kept across launches (by key, and the time
// before which nothing is told, so a first launch does not tell all that came before it).
export type ReworkTold = { since: number; keys: readonly string[] }
export const REWORK_TOLD_MAX = 500
// The notices among these runs not told yet.
export function untoldReworkNotices(runs: readonly AutoInvestigationRun[], told: ReworkTold): NonNullable<ReturnType<typeof reworkNotice>>[] {
  const keys = new Set(told.keys)
  return runs.flatMap((run) => {
    const notice = reworkNotice(run)
    return notice && notice.at >= told.since && !keys.has(notice.key) ? [notice] : []
  })
}
