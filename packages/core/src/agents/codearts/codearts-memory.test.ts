import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { launchDir } from '../../stage-launch'
import { codeartsMemoryEnv } from './codearts-memory'

describe('codeartsMemoryEnv', () => {
  const stage = () => ({ sessionsRoot: mkdtempSync(path.join(os.tmpdir(), 'codearts-memory-')), conversationId: 'c1', stageId: 's1', planOnly: false })

  it('leaves a conversation of the user its memory', async () => {
    expect(await codeartsMemoryEnv(stage(), {})).toEqual({})
  })

  it('points a run as an agent at a folder of the stage whose status says off', async () => {
    const at = stage()
    const env = await codeartsMemoryEnv(at, { nativeMemory: 'off' })
    expect(env.OPENCODE_MEMORY_DIR).toBe(path.join(launchDir(at), 'codearts-memory'))
    expect(path.isAbsolute(env.OPENCODE_MEMORY_DIR!)).toBe(true)
    expect(JSON.parse(readFileSync(path.join(env.OPENCODE_MEMORY_DIR!, 'status.json'), 'utf8'))).toEqual({ status: false, enable_dream: false })
  })
})
