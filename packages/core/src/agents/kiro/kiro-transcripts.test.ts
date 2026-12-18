import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { kiroTranscripts } from './kiro-transcripts'

describe('Kiro CLI V3 transcripts', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-kiro-transcripts-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const writeSession = (workspaceHash: string, sessionId: string, meta: Record<string, unknown>, lines: unknown[]) => {
    const dir = path.join(root, 'sessions', workspaceHash, sessionId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'session.json'), JSON.stringify(meta))
    writeFileSync(path.join(dir, 'messages.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
    return path.join(dir, 'messages.jsonl')
  }

  it('scans and reads Kiro V3 sessions, preserving nativeSessionId, reasoning, and tool calls', async () => {
    const file = writeSession(
      'hash1',
      'sess_00000000-0000-7000-8000-000000000001',
      {
        id: 'sess_00000000-0000-7000-8000-000000000001',
        title: 'Inspect build config',
        agentMode: 'vibe',
        workspacePaths: ['/work/project'],
        createdAt: '2026-12-04T10:00:00.000Z',
        lastModifiedAt: '2026-12-04T10:01:00.000Z'
      },
      [
        { id: 'e1', timestamp: '2026-12-04T10:00:01.000Z', payload: { type: 'turn_start' } },
        { id: 'u1', timestamp: '2026-12-04T10:00:02.000Z', payload: { type: 'user', content: 'Check package.json scripts' } },
        {
          id: 'a1',
          timestamp: '2026-12-04T10:00:03.000Z',
          payload: {
            type: 'assistant',
            content: [
              { type: 'thinking', thinking: 'I should read package.json first.' },
              { type: 'tool_use', id: 'call_1', name: 'fs_read', input: { path: '/work/project/package.json' } }
            ]
          }
        },
        { id: 'tr1', timestamp: '2026-12-04T10:00:04.000Z', payload: { type: 'tool_result', toolUseId: 'call_1', content: '{"scripts":{"test":"vitest"}}', isError: false } },
        { id: 'a2', timestamp: '2026-12-04T10:00:05.000Z', payload: { type: 'assistant', content: 'The test script runs vitest.' } },
        { id: 'te1', timestamp: '2026-12-04T10:00:06.000Z', payload: { type: 'turn_end', stopReason: 'end_turn' } }
      ]
    )

    const source = kiroTranscripts(() => root)
    const summaries = await source.scan()
    expect(summaries).toHaveLength(1)
    expect(summaries[0]).toMatchObject({
      sessionId: 'sess_00000000-0000-7000-8000-000000000001',
      nativeSessionId: 'sess_00000000-0000-7000-8000-000000000001',
      cwd: '/work/project',
      title: 'Inspect build config',
      named: true,
      firstPrompt: 'Check package.json scripts',
      file
    })

    const transcript = await source.read(file)
    expect(transcript.messages).toMatchObject([
      { role: 'user', text: 'Check package.json scripts' },
      { role: 'assistant', text: 'The test script runs vitest.' }
    ])
    expect(transcript.entries.map((entry) => entry.item.kind)).toEqual(['user', 'reasoning', 'tool', 'assistant', 'turn'])
    expect(transcript.entries[2]?.item).toMatchObject({
      kind: 'tool',
      name: 'fs_read',
      title: '/work/project/package.json',
      status: 'done',
      output: '{"scripts":{"test":"vitest"}}'
    })
    expect(transcript.entries[4]?.item).toMatchObject({ kind: 'turn', state: 'completed' })
  })

  it('derives title from the first prompt when title is "New Session", skips empty and subagent sessions', async () => {
    writeSession(
      'hash1',
      'sess_empty',
      { id: 'sess_empty', title: 'New Session', agentMode: 'vibe', workspacePaths: ['/work/a'] },
      [{ id: 'e1', timestamp: '2026-12-04T10:00:01.000Z', payload: { type: 'agent_note', content: 'init' } }]
    )
    writeSession(
      'hash1',
      'sess_sub',
      { id: 'sess_sub', title: 'Subagent', agentMode: 'subagent', workspacePaths: ['/work/a'] },
      [{ id: 'u1', timestamp: '2026-12-04T10:00:01.000Z', payload: { type: 'user', content: 'subtask' } }]
    )
    writeSession(
      'hash2',
      'sess_unnamed',
      { id: 'sess_unnamed', title: 'New Session', agentMode: 'vibe', workspacePaths: ['/work/b'] },
      [
        { id: 'u1', timestamp: '2026-12-04T10:00:02.000Z', payload: { type: 'user', content: 'Explain the ACP handshake\nwith details' } },
        { id: 'te1', timestamp: '2026-12-04T10:00:03.000Z', payload: { type: 'turn_end', stopReason: 'cancelled' } }
      ]
    )

    const source = kiroTranscripts(() => root)
    const summaries = await source.scan()
    expect(summaries).toHaveLength(1)
    expect(summaries[0]).toMatchObject({
      sessionId: 'sess_unnamed',
      cwd: '/work/b',
      title: 'Explain the ACP handshake',
      named: false
    })
    const transcript = await source.read(summaries[0]!.file)
    expect(transcript.entries.at(-1)?.item).toMatchObject({ kind: 'turn', state: 'interrupted' })
  })
})
