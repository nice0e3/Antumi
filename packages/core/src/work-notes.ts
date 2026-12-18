import { DatabaseSync } from 'node:sqlite'
import { workNote, type HandedOutItem } from '@antumi/protocol'

// What a caller's next message carries of the work it handed out (workNote), and what it was last
// told, kept so a restart does not tell it again what it already knows.
export class WorkNotes {
  private readonly db: DatabaseSync
  constructor(file: string, private readonly items: (conversationId: string) => readonly HandedOutItem[]) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }
  close(): void { this.db.close() }
  // The note for its next message, or null when nothing changed since it was last told.
  note(conversationId: string): { text: string; signature: string } | null {
    const row = this.db.prepare('SELECT signature FROM caller_work_notes WHERE conversation_id = ?').get(conversationId)
    return workNote(this.items(conversationId), row ? String(row.signature) : null)
  }
  // The message carrying it went to the agent.
  told(conversationId: string, signature: string): void {
    this.db.prepare('INSERT INTO caller_work_notes(conversation_id, signature) VALUES (?, ?) ON CONFLICT(conversation_id) DO UPDATE SET signature = excluded.signature').run(conversationId, signature)
  }
  forget(conversationId: string): void {
    this.db.prepare('DELETE FROM caller_work_notes WHERE conversation_id = ?').run(conversationId)
  }
}
