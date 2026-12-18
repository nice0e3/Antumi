import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { SourceUpdateTarget, SourceUser, TaskSource } from '@antumi/protocol'

// The states a question goes through. A plain string on disk: one a later core adds reads as
// neither open nor settled here, so it is left alone.
// undelivered: a reply woke it, but it could not be handed to the agent in its tries. held: a reply
// woke it as the run stopped for the issue's change, kept for the user going on.
export const QUESTION_STATE = { asked: 'asked', answered: 'answered', expired: 'expired', cancelled: 'cancelled', undelivered: 'undelivered', held: 'held' } as const

export const SourceQuestion = z.object({
  id: z.string().uuid(),
  // The run it belongs to, and in which stage (analysis or execution) it was asked.
  runId: z.string(),
  stage: z.string().max(32),
  target: SourceUpdateTarget,
  source: TaskSource,
  // A run's first pass is cycle 1; being sent back for rework starts another (docs/SOURCE-AUTOMATION-PLAN.md).
  cycle: z.number().int().positive().default(1),
  // The report that asked it, by when it was saved: one report asks once.
  reportAt: z.number(),
  text: z.string(),
  // Made with the question, before anything goes out, so a restart posts and delivers under the same ones.
  writeId: z.string().uuid(),
  requestId: z.string().uuid(),
  state: z.string().max(64),
  reason: z.string().nullable().default(null),
  // Whether the comment went, or may have; only such questions count against a cycle's.
  posted: z.boolean().default(false),
  commentId: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
  askedAt: z.number(),
  deadline: z.number(),
  // When the tracker dates the question's comment, once it came back in sync.
  postedAt: z.number().optional(),
  reporter: SourceUser.nullable().default(null),
  mentions: z.array(SourceUser).max(20).default([]),
  // The account core wrote as, to know the question among the issue's comments.
  viewerId: z.string().optional(),
  // A post with no answer that was not found among the issue's comments goes once more, no more:
  // after misses syncs begun well after it (two) did not show it.
  resent: z.boolean().optional(),
  misses: z.number().int().nonnegative().optional(),
  // The reply that takes the agent on, held until it is delivered.
  wake: z.object({ commentId: z.string(), sequence: z.number(), authorId: z.string(), author: z.string(), createdAt: z.number() }).optional(),
  unattributed: z.boolean().optional(),
  // Failed tries at delivering the waking reply, when the next is due and why the last failed.
  deliveries: z.number().int().nonnegative().optional(),
  retryAt: z.number().optional(),
  failure: z.string().optional(),
  answeredAt: z.number().optional(),
  updatedAt: z.number()
})
export type SourceQuestion = z.infer<typeof SourceQuestion>
const Row = z.object({ data: z.string() })

// Uses the database migrated by TaskStore.
export class SourceQuestionStore {
  private readonly db: DatabaseSync
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
  }
  close(): void { this.db.close() }
  // A row this core cannot read (written by a later one, or damaged) is left alone, never fatal.
  private decode(rows: Record<string, unknown>[]): SourceQuestion[] {
    return rows.flatMap((row) => {
      const data = Row.safeParse(row).data?.data
      let parsed: unknown
      try { parsed = data === undefined ? undefined : JSON.parse(data) }
      catch { parsed = undefined }
      const question = SourceQuestion.safeParse(parsed)
      if (question.success) return [question.data]
      console.error('[antumi-core] skipping a source question this version cannot read')
      return []
    })
  }
  save(question: SourceQuestion): SourceQuestion {
    const value = SourceQuestion.parse(question)
    this.db.prepare('INSERT INTO source_questions(id,run_id,stage,report_at,state,data) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data')
      .run(value.id, value.runId, value.stage, value.reportAt, value.state, JSON.stringify(value))
    return value
  }
  get(id: string): SourceQuestion | null {
    return this.decode(this.db.prepare('SELECT data FROM source_questions WHERE id=?').all(id))[0] ?? null
  }
  forReport(runId: string, stage: string, reportAt: number): SourceQuestion | null {
    return this.decode(this.db.prepare('SELECT data FROM source_questions WHERE run_id=? AND stage=? AND report_at=?').all(runId, stage, reportAt))[0] ?? null
  }
  // A run's questions, the latest first.
  forRun(runId: string): SourceQuestion[] {
    return this.decode(this.db.prepare('SELECT data FROM source_questions WHERE run_id=?').all(runId)).sort((a, b) => b.askedAt - a.askedAt)
  }
  open(): SourceQuestion[] {
    return this.decode(this.db.prepare('SELECT data FROM source_questions WHERE state=?').all(QUESTION_STATE.asked))
  }
  // How many went out on the issue in a run's cycle, whatever became of them since.
  posted(runId: string, cycle: number): number {
    return this.forRun(runId).filter((question) => question.cycle === cycle && question.posted).length
  }
}
