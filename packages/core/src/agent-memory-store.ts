import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AgentMemory, AgentMemorySource, type KnownMemory, type MemoryOrigin, type MemoryStatus } from '@antumi/protocol'
import { Rejection } from './rejection'

const COLUMNS = 'id, profile_id AS profileId, project, text, origin, status, source, replaces, quote, created_at AS createdAt, updated_at AS updatedAt'
const Row = AgentMemory.omit({ source: true, replaces: true, quote: true }).extend({ source: z.string().nullable(), replaces: z.string().nullable(), quote: z.string().nullable() })
const Settings = z.object({ enabled: z.number(), epoch: z.number(), review: z.number() })
// What the user deleted of the review's proposals, as many as are kept for one agent.
const MAX_DISMISSED = 50

// replaces: the entry in use this one waits to take the place of; null or absent, none. quote: the
// user's words a review entry was drawn from.
export type MemoryFields = { profileId: string; project: string | null; text: string; origin: MemoryOrigin; status: MemoryStatus; source: AgentMemorySource | null; replaces?: string | null; quote?: string | null }
// enabled: whether the agent's conversations run with its memory. epoch: how many times the user
// cleared it, so a run that read it before then can be told from one that read it since. review:
// whether the review proposes entries for it.
export type MemorySettings = { enabled: boolean; epoch: number; review: boolean }
// The memory a conversation's agent was last given, as it was written into its instructions: kept
// so the same provider session is given the same text again. epoch: the one it was read at.
// known: the entries that session knows, from its first note and what it was told since
// (memoryChanges); null on a note kept before they were, whose own entries say.
const Known = z.array(z.object({ id: z.string(), line: z.string() }))
export const AgentMemoryNote = z.object({
  conversationId: z.string(), providerSessionId: z.string().nullable(), epoch: z.number(), builtAt: z.number(), note: z.string(),
  known: Known.nullable().optional()
})
export type AgentMemoryNote = z.infer<typeof AgentMemoryNote>
const knownOf = (raw: unknown): KnownMemory[] | null => {
  if (typeof raw !== 'string') return null
  try { return Known.parse(JSON.parse(raw)) } catch { return null }
}

function parse(row: unknown): AgentMemory {
  const { source, replaces, quote, ...rest } = Row.parse(row)
  return { ...rest, source: source === null ? null : AgentMemorySource.parse(JSON.parse(source)), ...(replaces === null ? {} : { replaces }), ...(quote === null ? {} : { quote }) }
}

// Every saved agent's memory, in the tables TaskStore's migrations create. It holds no rule: what
// may be written, and by whom, is AgentMemoryService's.
export class AgentMemoryStore {
  private readonly db: DatabaseSync
  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  close(): void {
    this.db.close()
  }

  // Oldest first, as they were written.
  list(profileId: string): AgentMemory[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM agent_memories WHERE profile_id = ? ORDER BY created_at, rowid`).all(profileId).map(parse)
  }

  find(id: string): AgentMemory | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM agent_memories WHERE id = ?`).get(id)
    return row ? parse(row) : null
  }

  get(id: string): AgentMemory {
    const memory = this.find(id)
    if (!memory) throw new Rejection('memory-not-found', '这条记忆已经不在了')
    return memory
  }

  add(fields: MemoryFields): AgentMemory {
    const at = this.now()
    // Eight hex digits an agent can quote back; one already taken is drawn again.
    let id = randomBytes(4).toString('hex')
    while (this.find(id)) id = randomBytes(4).toString('hex')
    this.db.prepare('INSERT INTO agent_memories (id, profile_id, project, text, origin, status, source, replaces, quote, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, fields.profileId, fields.project, fields.text, fields.origin, fields.status, fields.source ? JSON.stringify(fields.source) : null, fields.replaces ?? null, fields.quote ?? null, at, at)
    return this.get(id)
  }

  // replaced: an entry this one takes the place of with the change, gone in the same step, so
  // that the two never both stand and never both go.
  update(id: string, patch: Partial<Omit<MemoryFields, 'profileId'>>, replaced?: string): AgentMemory {
    const current = this.get(id)
    const next = { ...current, ...patch }
    // Every change moves updatedAt on, even within the millisecond it was read in: a review keeps
    // a rewrite only where updatedAt still matches what it read.
    const at = Math.max(this.now(), current.updatedAt + 1)
    this.db.exec('BEGIN')
    try {
      if (replaced !== undefined) this.db.prepare('DELETE FROM agent_memories WHERE id = ?').run(replaced)
      this.db.prepare('UPDATE agent_memories SET project = ?, text = ?, origin = ?, status = ?, source = ?, replaces = ?, quote = ?, updated_at = ? WHERE id = ?')
        .run(next.project, next.text, next.origin, next.status, next.source ? JSON.stringify(next.source) : null, next.replaces ?? null, next.quote ?? null, at, id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.get(id)
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM agent_memories WHERE id = ?').run(id)
  }

  settings(profileId: string): MemorySettings {
    const row = this.db.prepare('SELECT enabled, epoch, review FROM agent_memory_settings WHERE profile_id = ?').get(profileId)
    if (!row) return { enabled: true, epoch: 0, review: true }
    const { enabled, epoch, review } = Settings.parse(row)
    return { enabled: enabled !== 0, epoch, review: review !== 0 }
  }

  setEnabled(profileId: string, enabled: boolean): void {
    this.db.prepare('INSERT INTO agent_memory_settings (profile_id, enabled) VALUES (?, ?) ON CONFLICT(profile_id) DO UPDATE SET enabled = excluded.enabled')
      .run(profileId, enabled ? 1 : 0)
  }

  setReview(profileId: string, review: boolean): void {
    this.db.prepare('INSERT INTO agent_memory_settings (profile_id, review) VALUES (?, ?) ON CONFLICT(profile_id) DO UPDATE SET review = excluded.review')
      .run(profileId, review ? 1 : 0)
  }

  // The user deleted a review's proposal; the newest are kept, and told to the next review.
  dismiss(profileId: string, text: string): void {
    this.db.prepare('INSERT INTO agent_memory_dismissed (profile_id, text, at) VALUES (?, ?, ?) ON CONFLICT(profile_id, text) DO UPDATE SET at = excluded.at')
      .run(profileId, text, this.now())
    this.db.prepare('DELETE FROM agent_memory_dismissed WHERE profile_id = ? AND rowid NOT IN (SELECT rowid FROM agent_memory_dismissed WHERE profile_id = ? ORDER BY at DESC, rowid DESC LIMIT ?)')
      .run(profileId, profileId, MAX_DISMISSED)
  }

  // Newest first.
  dismissed(profileId: string): string[] {
    return this.db.prepare('SELECT text FROM agent_memory_dismissed WHERE profile_id = ? ORDER BY at DESC, rowid DESC').all(profileId).map((row) => z.object({ text: z.string() }).parse(row).text)
  }

  // Every entry goes and the epoch moves on, together: a run that read the memory before cannot
  // pass for one that read it after.
  clear(profileId: string): MemorySettings {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM agent_memories WHERE profile_id = ?').run(profileId)
      this.db.prepare('INSERT INTO agent_memory_settings (profile_id, epoch) VALUES (?, 1) ON CONFLICT(profile_id) DO UPDATE SET epoch = epoch + 1').run(profileId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.settings(profileId)
  }

  note(conversationId: string): AgentMemoryNote | null {
    const row = this.db.prepare('SELECT conversation_id AS conversationId, provider_session_id AS providerSessionId, epoch, built_at AS builtAt, note, known FROM agent_memory_notes WHERE conversation_id = ?').get(conversationId)
    return row ? AgentMemoryNote.parse({ ...row, known: knownOf(row.known) }) : null
  }

  saveNote(note: AgentMemoryNote): void {
    this.db.prepare(`INSERT INTO agent_memory_notes (conversation_id, provider_session_id, epoch, built_at, note, known) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET provider_session_id = excluded.provider_session_id, epoch = excluded.epoch, built_at = excluded.built_at, note = excluded.note, known = excluded.known`)
      .run(note.conversationId, note.providerSessionId, note.epoch, note.builtAt, note.note, note.known ? JSON.stringify(note.known) : null)
  }

  // The conversation is gone; nothing reads its note again.
  dropNote(conversationId: string): void {
    this.db.prepare('DELETE FROM agent_memory_notes WHERE conversation_id = ?').run(conversationId)
  }

  // Outside content reached the conversation; said once, it stays said (AgentMemoryService.readOutside).
  markOutside(conversationId: string): void {
    this.db.prepare('INSERT INTO conversation_outside_content (conversation_id, at) VALUES (?, ?) ON CONFLICT(conversation_id) DO NOTHING').run(conversationId, this.now())
  }

  outside(conversationId: string): boolean {
    return this.db.prepare('SELECT 1 FROM conversation_outside_content WHERE conversation_id = ?').get(conversationId) !== undefined
  }

  dropOutside(conversationId: string): void {
    this.db.prepare('DELETE FROM conversation_outside_content WHERE conversation_id = ?').run(conversationId)
  }
}
