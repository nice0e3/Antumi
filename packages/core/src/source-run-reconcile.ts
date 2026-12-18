import { z } from 'zod'
import { ISSUE_STATUS_CATEGORIES, SourceOwnership, sourceOwnership, type SourceDelivery, type SourceTransitions } from '@antumi/protocol'
import type { ConversationService } from './conversation-service'
import { Rejection } from './rejection'

// Whether a run still works on the issue it took up (docs/SOURCE-AUTO-INVESTIGATION.md, 运行中对账):
// the facts it started from, the decision against the facts now, and how often they are read.

export const SourceRunFacts = z.object({
  statusCategory: z.enum(ISSUE_STATUS_CATEGORIES),
  ownership: SourceOwnership,
  assigneeIds: z.array(z.string().max(500)).max(50),
  at: z.number()
})
export type SourceRunFacts = z.infer<typeof SourceRunFacts>

export const runFacts = (facts: SourceTransitions, at: number): SourceRunFacts => ({
  statusCategory: facts.statusCategory,
  ownership: sourceOwnership(facts),
  assigneeIds: (facts.assignees ?? []).map((assignee) => assignee.id),
  at
})

export type RunVerdict =
  | { stop: false }
  | { stop: true; cause: 'done' | 'reassigned'; assignee?: string; message: string }

// now is null when the facts could not be read: that is never a reason to stop. Whose the issue is
// stops a run only when it was the user's to begin with; whether to take up someone else's is the
// user's prompt's to say.
export function reconcile(start: SourceRunFacts, now: SourceTransitions | null): RunVerdict {
  if (!now) return { stop: false }
  if (now.statusCategory === 'done' && start.statusCategory !== 'done') return { stop: true, cause: 'done', message: '事项已被完成或关闭' }
  if ((start.ownership === 'sole' || start.ownership === 'shared') && sourceOwnership(now) === 'other') {
    const assignee = assigneeNames((now.assignees ?? []).map((each) => each.name.trim() || each.id))
    return { stop: true, cause: 'reassigned', assignee, message: `事项已改派给 ${assignee}` }
  }
  return { stop: false }
}

// Names come from the tracker's plugin, as many and as long as it likes: a few, each cut short, and
// how many there are in all, well inside what a stop holds.
const NAMES_SHOWN = 3
const NAME_LENGTH = 40
export function assigneeNames(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).map((name) => name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH - 1)}…` : name).join('、')
  return names.length > NAMES_SHOWN ? `${shown} 等 ${names.length} 人` : shown
}

// What the agent is told once the user saw the change and went on; sent under continueRefFor(), once.
export const CONTINUE_INSTRUCTION = '事项的变化用户已经看过，决定继续。请从刚才中断的地方接着做。'
export const continueRefFor = (runId: string, stoppedAt: number) => `source-continue:${runId}:${stoppedAt}`

// Whether a message core sent under its ref is in or on its way: one a cut-short turn held in the
// queue, dropped from it, or that failed is not, and goes again.
export const sourceRunSent = (state: SourceDelivery['state'] | undefined): boolean =>
  state === 'submitted' || state === 'uncertain' || state === 'queued'

// Sends core's own message to a source run's agent under its ref, letting one held in the queue go
// rather than writing it twice (a resend under a ref still queued is a no-op).
export async function sendSourceRunMessage(chats: Pick<ConversationService, 'sourceDeliveryReceipt' | 'sendQueued' | 'send'>, id: string, text: string, ref: string): Promise<void> {
  if (chats.sourceDeliveryReceipt(id, ref, 'uncertain')?.state === 'held') {
    try { await chats.sendQueued(id, ref); return }
    catch (error) { if (!(error instanceof Rejection && error.reason === 'chat-nothing-queued')) throw error }
  }
  await chats.send(id, text, [], true, false, ref)
}

export const RECONCILE_INTERVAL_MS = 5 * 60_000
const READS_PER_INSTANCE = 2

export type RunIssue = { provider: string; instance: string; key: string; url: string }

// Reads an issue's facts for the runs on it, at most once every five minutes a run and two at a
// time an instance, shared by both stages. Kept in memory: a restart only reads a little sooner.
export class SourceRunChecks {
  private readonly last = new Map<string, number>()
  private readonly reading = new Map<string, number>()
  constructor(private readonly read: (issue: RunIssue) => Promise<SourceTransitions | null>, private readonly now: () => number = Date.now) {}

  // undefined: not due, or the instance has its reads out. null: the source cannot say, or failed.
  // interval: how long a run goes between reads, five minutes unless a stage reads less often.
  async due(key: string, issue: RunIssue, interval = RECONCILE_INTERVAL_MS): Promise<SourceTransitions | null | undefined> {
    const last = this.last.get(key)
    if (last !== undefined && this.now() - last < interval) return undefined
    const instance = `${issue.provider}/${issue.instance}`
    const reading = this.reading.get(instance) ?? 0
    if (reading >= READS_PER_INSTANCE) return undefined
    this.last.set(key, this.now())
    this.reading.set(instance, reading + 1)
    try { return await this.facts(issue) }
    finally {
      const left = (this.reading.get(instance) ?? 1) - 1
      if (left) this.reading.set(instance, left)
      else this.reading.delete(instance)
    }
  }

  // Read now, as when the user goes on: the read counts as the run's latest.
  async facts(issue: RunIssue, key?: string): Promise<SourceTransitions | null> {
    if (key) this.last.set(key, this.now())
    try { return await this.read(issue) }
    catch (error) {
      console.error('[antumi-core] reading an issue for a running source run failed:', error instanceof Error ? error.message : error)
      return null
    }
  }

  forget(key: string): void { this.last.delete(key) }
}
