import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCoreEndpoint } from '@antumi/protocol/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppBackend } from './app-backend'

const dirs: string[] = []

async function backend(): Promise<AppBackend> {
  const dir = await mkdtemp(join(tmpdir(), 'antumi-backend-'))
  dirs.push(dir)
  return new AppBackend({
    locationFile: join(dir, 'backend.json'),
    serversFile: join(dir, 'backend-servers.json'),
    privateHostFile: join(dir, 'browser-host.json'),
    version: '0.0.0',
    packaged: false,
    platform: 'darwin',
    resources: dir,
    nodeCache: join(dir, 'node')
  })
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('a kept server', () => {
  it('keeps its name when saved again without one, and loses it when emptied', async () => {
    const app = await backend()
    await app.setServerSaved({ host: 'dev@box', name: '生产机', saved: true })
    expect(app.serverName('dev@box')).toBe('生产机')
    await app.setServerSaved({ host: 'dev@box', saved: true })
    expect(app.serverName('dev@box')).toBe('生产机')
    await app.setServerSaved({ host: 'dev@box', name: '', saved: true })
    expect(app.serverName('dev@box')).toBeUndefined()
  })

  it('keeps the name while the server runs with shared storage', async () => {
    const app = await backend()
    await app.setServerSaved({ host: 'dev@box', name: '生产机', saved: true })
    await app.choose({ kind: 'ssh', host: 'dev@box', allowSharedStorage: true })
    expect(app.serverName('dev@box')).toBe('生产机')
  })
})

describe('local coreEndpoint stale PID filtering', () => {
  it('returns null when local core.json holds a dead PID and returns the endpoint when PID is alive', async () => {
    const home = await mkdtemp(join(tmpdir(), 'antumi-home-'))
    dirs.push(home)
    vi.stubEnv('ANTUMI_HOME', home)

    const proc = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
    if (proc.pid === undefined) throw new Error('child did not start')
    const deadPid = proc.pid
    await once(proc, 'exit')

    await writeCoreEndpoint({ port: 59999, token: 'stale', pid: deadPid, protocolVersion: 20 }, home)
    const app = await backend()
    expect(await app.coreEndpoint()).toBeNull()

    await writeCoreEndpoint({ port: 60000, token: 'live', pid: process.pid, protocolVersion: 20 }, home)
    expect(await app.coreEndpoint()).toMatchObject({ port: 60000, token: 'live', pid: process.pid })
  })
})
