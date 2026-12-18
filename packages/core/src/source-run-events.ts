import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

// What befell an automatic source run, in the order it did; never changed once written. kind is a
// plain string so a later stage (questions on the issue, rework) adds its own without a migration.
export const SOURCE_RUN_EVENT = {
  // The facts the run works from, read when it was claimed or its task opened, or when the user went on.
  startFacts: 'start-facts',
  reconcileStopped: 'reconcile-stopped',
  userContinued: 'user-continued',
  // A question on the issue: posted, not posted and why, answered (by whom), unanswered in time,
  // replied to but not delivered in its tries, held as its run stopped for the issue's change, or
  // dropped as the user took over.
  questionAsked: 'question-asked',
  questionNotAsked: 'question-not-asked',
  questionAnswered: 'question-answered',
  questionExpired: 'question-expired',
  questionUndelivered: 'question-undelivered',
  questionHeld: 'question-held',
  questionCancelled: 'question-cancelled',
  // After the handover: the issue as it was handed over (again, with a reason, when Antumi wrote its
  // status, it was finished by no one else, or handed on), then what became of it.
  handoffFacts: 'handoff-facts',
  // Sent back to the user (from and to which status), and the round of rework that starts; sent
  // back to someone else, only told; moved within the same kind of status, only recorded.
  issueReturned: 'issue-returned',
  reworkStarted: 'rework-started',
  returnedElsewhere: 'returned-elsewhere',
  statusMoved: 'status-moved',
  // A pull request's failed checks or requested changes handed back to the agent (which, how often).
  pullHandedBack: 'pull-request-handed-back',
  // Pull requests merged while the issue is not finished, and changes asked for by someone the repo
  // does not trust: both only told.
  pullMerged: 'pull-request-merged',
  pullReviewNoted: 'pull-request-review-noted',
  // Accepted by core: the issue finished by someone else, or every pull request merged.
  autoAccepted: 'auto-accepted',
  // No longer followed, and why.
  observationEnded: 'observation-ended'
} as const

export type SourceRunEvent = { id: number; runId: string; at: number; kind: string; detail: Record<string, unknown> }
const Row = z.object({ id: z.number(), run_id: z.string(), at: z.number(), kind: z.string(), detail: z.string() })
const Detail = z.record(z.string(), z.unknown())

// Uses the database migrated by TaskStore.
export class SourceRunEvents {
  private readonly db: DatabaseSync
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
  }
  close(): void { this.db.close() }
  append(runId: string, kind: string, detail: Record<string, unknown> = {}, at = Date.now()): void {
    this.db.prepare('INSERT INTO source_run_events(run_id,at,kind,detail) VALUES (?,?,?,?)').run(runId, at, kind, JSON.stringify(detail))
  }
  list(runId: string): SourceRunEvent[] {
    return this.db.prepare('SELECT id,run_id,at,kind,detail FROM source_run_events WHERE run_id=? ORDER BY id').all(runId).map((raw) => {
      const row = Row.parse(raw)
      return { id: row.id, runId: row.run_id, at: row.at, kind: row.kind, detail: Detail.catch({}).parse(JSON.parse(row.detail)) }
    })
  }
}
