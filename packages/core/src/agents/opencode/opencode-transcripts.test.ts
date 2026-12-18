import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { opencodeTranscripts } from './opencode-transcripts'

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-opencode-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('imports OpenCode 2.x parts kept in session_part', async () => {
  const file = path.join(root, 'opencode.db')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE session_v2(id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    CREATE TABLE session_part(message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, data TEXT);`)
  db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, 100, 200)').run('ses_split', root, 'Split')
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run('u', 'ses_split', 'user', 0, 100, JSON.stringify({ text: 'Fix OpenCode' }))
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run('a', 'ses_split', 'assistant', 1, 200, JSON.stringify({ content: [] }))
  db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)').run('a', 'ses_split', 0, 'reasoning', null, JSON.stringify({ type: 'reasoning', text: 'Inspect' }))
  db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)').run('a', 'ses_split', 1, 'tool', 'call_1', JSON.stringify({ type: 'tool', name: 'shell', state: { status: 'completed', input: { command: 'test' }, content: [{ type: 'text', text: 'passed' }] } }))
  db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)').run('a', 'ses_split', 2, 'text', null, JSON.stringify({ type: 'text', text: 'Done' }))
  db.close()

  const source = opencodeTranscripts(() => file)
  const [summary] = await source.scan()
  expect(summary).toMatchObject({ sessionId: 'ses_split', title: 'Split' })
  const transcript = await source.read(summary!.file)
  expect(transcript.messages.map((message) => message.text)).toEqual(['Fix OpenCode', 'Done'])
  expect(transcript.entries.find((entry) => entry.item.kind === 'tool')?.item).toMatchObject({ name: 'shell', output: 'passed', status: 'done' })
})
