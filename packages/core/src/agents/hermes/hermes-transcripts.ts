import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AttachmentStore } from '../../attachment-store'
import { titleOf, type TranscriptSource, type TranscriptSummary } from '../../agent-transcripts'
import { TranscriptBuilder, transcriptImages } from '../../transcript-builder'
import { array, contentText, json, number, object, string } from '../../transcript-values'
import { openTranscriptDb, transcriptDbExists, transcriptLocator, transcriptTables } from '../../sqlite-transcripts'

// Hermes keeps every session it ran (CLI, its own gateway, ACP editors) in one SQLite state
// database. A session id is what its ACP `session/load` takes, so an imported conversation goes on
// natively while it runs on the user's own Hermes.
export const hermesStateDb = (env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string =>
  path.join(env.HERMES_HOME || path.join(home, '.hermes'), 'state.db')

// Hermes stores seconds since the epoch; Antumi's transcripts are milliseconds.
const atMs = (value: unknown, fallback = 0): number => (number(value) ?? fallback / 1000) * 1000

// A message the user took back — a withdrawal, an edit, a regenerate — stays on disk marked
// active = 0 and compacted = 0; a message compression archived is marked active = 0 and compacted = 1.
// Hermes shows neither in the live view, so an import reads the rows the user actually saw. A
// database written before those columns existed kept only what the user saw, so every row counts.
const messageColumns = (db: DatabaseSync): Set<string> =>
  new Set(db.prepare('PRAGMA table_info(messages)').all().map((row) => string(object(row).name)))
const visible = (columns: Set<string>, alias = ''): string =>
  columns.has('active') && columns.has('compacted') ? `(${alias}active = 1 OR ${alias}compacted = 1)` : '1'

const SOURCE: Record<string, 'cli' | 'desktop'> = {
  desktop: 'desktop', local: 'desktop', acp: 'desktop',
  cli: 'cli', oneshot: 'cli', gateway: 'cli', cron: 'cli', kanban: 'cli'
}

function summaries(db: DatabaseSync, file: string): TranscriptSummary[] {
  const columns = messageColumns(db)
  const rows = db.prepare(`
    SELECT s.id, s.cwd, s.title, s.title_source, s.source, s.started_at, s.last_activity_at,
      (SELECT m.content FROM messages m
        WHERE m.session_id = s.id AND m.role = 'user' AND ${visible(columns, 'm.')}
          AND (m.display_kind IS NULL OR m.display_kind <> 'hidden')
        ORDER BY m.timestamp, m.id LIMIT 1) AS first_prompt
    FROM sessions s
    WHERE s.message_count > 0 AND s.hidden = 0 AND s.archived = 0 AND s.parent_session_id IS NULL
    ORDER BY COALESCE(s.last_activity_at, s.started_at) DESC
  `).all()
  const found: TranscriptSummary[] = []
  for (const row of rows) {
    const prompt = contentText(json(row.first_prompt)) || string(row.first_prompt)
    if (!prompt.trim()) continue
    const id = string(row.id)
    const startedAt = atMs(row.started_at)
    const source = SOURCE[string(row.source)]
    found.push({
      sessionId: id,
      // Older CLI sessions did not record one; the home is the only folder that still exists.
      cwd: string(row.cwd) || os.homedir(),
      title: string(row.title) || titleOf(prompt),
      named: string(row.title_source) === 'user',
      firstPrompt: titleOf(prompt, 200),
      startedAt,
      modifiedAt: atMs(row.last_activity_at, startedAt / 1000) || startedAt,
      file: `${file}#${id}`,
      ...(source ? { source } : {})
    })
  }
  return found
}

async function readSession(db: DatabaseSync, id: string, attachments?: AttachmentStore) {
  const session = db.prepare('SELECT cwd, started_at FROM sessions WHERE id = ?').get(id)
  if (!session) throw new Error('Hermes 会话已不存在')
  const cwd = string(session.cwd) || os.homedir()
  const fallback = atMs(session.started_at)
  const builder = new TranscriptBuilder()
  const callIds = new Set<string>()
  const columns = messageColumns(db)
  const messages = db.prepare(`
    SELECT id, role, content, api_content, tool_call_id, tool_calls, tool_name, timestamp,
      reasoning, reasoning_content, display_kind, message_uid
    FROM messages WHERE ${visible(columns)} AND session_id = ? ORDER BY timestamp, id
  `).all(id)
  for (const row of messages) {
    if (string(row.display_kind) === 'hidden') continue
    const at = atMs(row.timestamp, fallback / 1000) || fallback
    const ref = string(row.message_uid) || String(row.id)
    const role = string(row.role)
    const content = string(row.content)
    if (role === 'user') {
      const parts = json(content)
      builder.user(ref, contentText(parts) || content || string(row.api_content), at,
        Array.isArray(parts) ? await transcriptImages(parts, cwd, attachments, builder, at) : [])
    } else if (role === 'assistant') {
      const text = contentText(json(content)) || content || string(row.api_content)
      if (text) builder.assistant(ref, text, at)
      const reasoning = string(row.reasoning) || string(row.reasoning_content)
      if (reasoning) builder.assistant(`${ref}:reasoning`, reasoning, at, true)
      for (const [index, raw] of array(json(row.tool_calls)).entries()) {
        const call = object(raw)
        const fn = object(call.function)
        const callId = string(call.id) || string(call.call_id) || `${ref}:call:${index}`
        callIds.add(callId)
        builder.tool(callId, string(fn.name) || string(row.tool_name) || 'tool', json(fn.arguments) ?? fn.arguments, null, at, 'pending')
      }
    } else if (role === 'tool') {
      const callId = string(row.tool_call_id)
      if (!callId) continue
      const parsed = object(json(content))
      const output = parsed.output ?? parsed.error ?? content
      const failed = Boolean(parsed.error) || (number(parsed.exit_code) ?? 0) !== 0
      if (callIds.has(callId)) builder.result(callId, output, at, failed)
      // A compacted call may no longer be in the record; its output is still worth showing.
      else builder.tool(callId, string(row.tool_name) || 'tool', {}, output, at, failed ? 'failed' : 'completed')
    }
  }
  return builder.build()
}

export function hermesTranscripts(file: () => string = () => hermesStateDb()): TranscriptSource {
  return {
    async scan() {
      const database = file()
      if (!await transcriptDbExists(database)) return []
      const db = openTranscriptDb(database)
      try {
        const tables = transcriptTables(db)
        return tables.has('sessions') && tables.has('messages') ? summaries(db, database) : []
      } finally { db.close() }
    },
    async read(locator, attachments) {
      const { database, id } = transcriptLocator(locator)
      const db = openTranscriptDb(database)
      try {
        if (!transcriptTables(db).has('messages')) throw new Error('Hermes 会话数据库格式不受支持')
        return await readSession(db, id, attachments)
      } finally { db.close() }
    }
  }
}
