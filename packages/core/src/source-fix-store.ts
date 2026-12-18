import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Rejection } from './rejection'
import { SourceFixInfo, SourceFixNotice, SourceFixReturn, SourceFixSettled, SourceTaskProposal, type TaskSource } from '@antumi/protocol'
import type { TaskCreationLink } from './task-store'
import { SourceRunFacts } from './source-run-reconcile'
import { HandoffFacts } from './source-rework'

// A step core owes the task's agent after the handover, made durable before it is tried, so a
// restart neither loses nor repeats it: the rework's go-ahead, or a pull request's feedback.
// tries: failed tries so far; retryAt: when the next is due after one failed.
const Reopen = z.discriminatedUnion('kind', [
  // at: when the issue was seen sent back; the comments are synced past it before the go-ahead goes.
  z.object({ kind: z.literal('rework'), ref: z.string(), requestId: z.string().uuid(), from: z.string(), to: z.string(), at: z.number().optional(), tries: z.number().int().nonnegative(), retryAt: z.number().optional() }),
  // more: how many failed checks or reviews there were past the ids named.
  z.object({ kind: z.literal('pull'), ref: z.string(), repoPath: z.string(), number: z.number().int().positive(), handoff: z.enum(['checks', 'reviews']), ids: z.array(z.string()).max(100), more: z.number().int().nonnegative().optional(), tries: z.number().int().nonnegative(), retryAt: z.number().optional() })
])
export type Reopen = z.infer<typeof Reopen>
// What of pull requests went back to the agent (PullHandbacks), kept so the same failure goes once.
const Handbacks = z.object({ counts: z.record(z.string(), z.number().int().nonnegative()), checks: z.array(z.string()).max(500), reviews: z.array(z.string()).max(500),
  merged: z.array(z.string()).max(100).optional().catch(undefined), noted: z.array(z.string()).max(500).optional().catch(undefined) })

const Record = SourceFixInfo.extend({ id: z.string().uuid(), attempts: z.number().int().nonnegative(), revision: z.string().nullable(), transferred: z.boolean().optional(), reportAt: z.number().optional(), awaitsAnswer: z.boolean().optional(), awaitsReply: z.boolean().optional(), proposal: SourceTaskProposal.optional(), startFacts: SourceRunFacts.optional().catch(undefined), startPending: z.boolean().optional(), interrupted: z.boolean().optional(), continueRef: z.string().optional(),
  // After the handover (docs/SOURCE-AUTO-INVESTIGATION.md, 交接之后): the round the task is in (1 when
  // absent), the issue as it was handed over, and as last seen. Unreadable, they read as not there.
  cycle: z.number().int().positive().optional().catch(undefined), handoff: HandoffFacts.optional().catch(undefined), observed: HandoffFacts.optional().catch(undefined),
  reopen: Reopen.optional().catch(undefined), handbacks: Handbacks.optional().catch(undefined), returned: SourceFixReturn.optional().catch(undefined), settled: SourceFixSettled.optional().catch(undefined), notice: SourceFixNotice.optional().catch(undefined),
  // When it was last handed over, and an acceptance begun but not yet recorded as done.
  readyAt: z.number().optional().catch(undefined), accepting: z.object({ settled: SourceFixSettled, message: z.string().max(2000) }).optional().catch(undefined) })
export type FixRecord = z.infer<typeof Record>
const Row = z.object({ data: z.string() })

export class SourceFixStore {
  private readonly db: DatabaseSync
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
  }
  close(): void { this.db.close() }
  list(): FixRecord[] {
    return this.db.prepare('SELECT data FROM source_fixes').all().map((row) => Record.parse(JSON.parse(Row.parse(row).data)))
  }
  get(id: string): FixRecord | null {
    const row = this.db.prepare('SELECT data FROM source_fixes WHERE id=?').get(id)
    return row ? Record.parse(JSON.parse(Row.parse(row).data)) : null
  }
  forTask(taskId: string): FixRecord | null {
    const row = this.db.prepare('SELECT data FROM source_fixes WHERE task_id=?').get(taskId)
    return row ? Record.parse(JSON.parse(Row.parse(row).data)) : null
  }
  save(record: FixRecord): FixRecord {
    const value = Record.parse(record)
    this.db.prepare('INSERT INTO source_fixes(id,task_id,data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET task_id=excluded.task_id,data=excluded.data')
      .run(value.id, value.taskId, JSON.stringify(value))
    return value
  }
  // The task, its source snapshot and this link commit together, so a crash cannot orphan a task.
  taskLink(record: FixRecord, source: TaskSource, aliases: readonly string[] = [], allowed: () => boolean = () => true, taskId?: string): TaskCreationLink {
    const id = taskId ?? randomUUID()
    return { id, investigationId: record.id, write: (db) => {
      const current = db.prepare('SELECT data FROM source_fixes WHERE id=?').get(record.id)
      if (!current || Record.parse(JSON.parse(Row.parse(current).data)).state === 'handed-over' || !allowed()) throw new Rejection('source-fix-taken-over', '用户已接手或配置发生变化')
      const imported = db.prepare("SELECT id FROM tasks WHERE id<>? AND json_extract(source,'$.provider')=? AND json_extract(source,'$.instance')=? AND json_extract(source,'$.key')=?")
      if ([source.key, ...aliases].some((key) => imported.get(id, source.provider, source.instance, key))) {
        throw new Rejection('source-already-imported', '事项已有任务，不重复创建')
      }
      const linked = Record.parse({ ...record, taskId: id, state: 'preparing' })
      db.prepare('UPDATE source_fixes SET task_id=?,data=? WHERE id=?').run(id, JSON.stringify(linked), record.id)
    } }
  }
}
