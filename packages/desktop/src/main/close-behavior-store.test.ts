import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readCloseBehavior, writeCloseBehavior } from './close-behavior-store'

describe('close behavior preferences', () => {
  const directories: string[] = []
  function file(): string {
    const directory = mkdtempSync(join(tmpdir(), 'antumi-close-'))
    directories.push(directory)
    return join(directory, 'window-close.json')
  }
  afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

  it('defaults to ask when absent without creating the file', async () => {
    const path = file()
    expect(await readCloseBehavior(path)).toBe('ask')
    expect(existsSync(path)).toBe(false)
  })
  it.each(['tray', 'quit', 'ask'] as const)('persists %s and creates parent directories', async (behavior) => {
    const path = join(file(), 'nested', 'window-close.json')
    await writeCloseBehavior(path, behavior)
    expect(await readCloseBehavior(path)).toBe(behavior)
    const updated = behavior === 'ask' ? 'tray' : 'ask'
    await writeCloseBehavior(path, updated)
    expect(await readCloseBehavior(path)).toBe(updated)
  })
  it.each(['{broken', '{"behavior":"invalid"}', '{}', '{"behavior":null}'])('defaults to ask for invalid file %s', async (contents) => {
    const path = file()
    writeFileSync(path, contents)
    expect(await readCloseBehavior(path)).toBe('ask')
  })
})
