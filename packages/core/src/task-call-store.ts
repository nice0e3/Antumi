import { DatabaseSync } from 'node:sqlite'
import { TaskCall } from '@antumi/protocol'
import { Rejection } from './rejection'
import type { TaskCreationLink } from './task-store'

// The tasks conversations handed out, each with the task it made (SquadCallStore keeps teams').
export class TaskCallStore {
  private readonly db: DatabaseSync
  constructor(file: string) { this.db = new DatabaseSync(file); this.db.exec('PRAGMA journal_mode = WAL') }
  close(): void { this.db.close() }
  list(parentId?: string): TaskCall[] {
    const rows = parentId
      ? this.db.prepare('SELECT data FROM task_calls WHERE parent_id = ? ORDER BY rowid DESC').all(parentId)
      : this.db.prepare('SELECT data FROM task_calls ORDER BY rowid DESC').all()
    return rows.map((row) => TaskCall.parse(JSON.parse(String(row.data))))
  }
  // The calls that may still have something to do or tell; a settled one is only listed by its caller.
  unsettled(): TaskCall[] {
    return this.db.prepare('SELECT data FROM task_calls WHERE settled = 0 ORDER BY rowid DESC').all().map((row) => TaskCall.parse(JSON.parse(String(row.data))))
  }
  // Over and told: done, cancelled, or failed with its task deleted, its caller told and asked nothing.
  // Any later write takes it back into the passes (patch).
  settle(id: string): void {
    this.db.prepare('UPDATE task_calls SET settled = 1 WHERE id = ?').run(id)
  }
  find(id: string): TaskCall | null {
    const row = this.db.prepare('SELECT data FROM task_calls WHERE id = ?').get(id)
    return row ? TaskCall.parse(JSON.parse(String(row.data))) : null
  }
  get(id: string): TaskCall {
    const call = this.find(id)
    if (!call) throw new Rejection('task-call-not-found', '派出的任务不存在')
    return call
  }
  forTask(taskId: string): TaskCall | null {
    const row = this.db.prepare('SELECT data FROM task_calls WHERE task_id = ?').get(taskId)
    return row ? TaskCall.parse(JSON.parse(String(row.data))) : null
  }
  // Written with the task, in its transaction: there is never one without the other.
  link(call: TaskCall): TaskCreationLink {
    return { id: call.taskId, write: (db) => { db.prepare('INSERT INTO task_calls(id, parent_id, ref, task_id, data) VALUES (?, ?, ?, ?, ?)').run(call.id, call.parentId, call.ref, call.taskId, JSON.stringify(call)) } }
  }
  patch(id: string, fields: Partial<TaskCall>): TaskCall {
    const call = TaskCall.parse({ ...this.get(id), ...fields, updatedAt: Date.now() })
    this.db.prepare('UPDATE task_calls SET data = ?, settled = 0 WHERE id = ?').run(JSON.stringify(call), id)
    return call
  }
}
