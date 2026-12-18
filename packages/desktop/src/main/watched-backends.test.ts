import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openTargetArgument, pendingTargetArgument, takeWatchedBackend, writeWatchedBackend } from './watched-backends'

const dirs: string[] = []

async function file(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'antumi-watched-'))
  dirs.push(dir)
  return join(dir, 'watched-backend.json')
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('the backend left behind', () => {
  it('keeps where the app was, and takes it only once', async () => {
    const path = await file()
    await writeWatchedBackend(path, { kind: 'ssh', host: 'dev@box' })
    expect(await takeWatchedBackend(path)).toEqual({ kind: 'ssh', host: 'dev@box' })
    expect(await takeWatchedBackend(path)).toBeNull()
  })

  it('reads an unreadable file as nothing', async () => {
    const path = await file()
    expect(await takeWatchedBackend(path)).toBeNull()
    await writeFile(path, '{not json')
    expect(await takeWatchedBackend(path)).toBeNull()
  })
})

describe('a target carried across the restart', () => {
  it('round-trips a task or conversation', () => {
    expect(pendingTargetArgument(['Antumi', '--open-target', openTargetArgument({ kind: 'task', id: 't' })])).toEqual({ kind: 'task', id: 't' })
    expect(pendingTargetArgument(['Antumi'])).toBeNull()
    expect(pendingTargetArgument(['Antumi', '--open-target', 'not-base64'])).toBeNull()
  })

  it('takes only the two kinds that can be opened', () => {
    const target = Buffer.from(JSON.stringify({ kind: 'usage', agent: 'claude' })).toString('base64')
    expect(pendingTargetArgument(['Antumi', '--open-target', target])).toBeNull()
  })
})
