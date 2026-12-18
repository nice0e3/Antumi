import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CoreEndpoint } from '@antumi/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostBackend, type RemoteSession } from './app-backend'
import type { RemoteBackend, SshBackendProblem } from '../../../desktop/src/shared/backend-location'

// The real session talks ssh for minutes; these stand in for one, saying just what the supervisor
// asks of it. What a server's core answers is faked one port at a time.
class FakeSession implements RemoteSession {
  problem: SshBackendProblem | null = null
  answer: CoreEndpoint | null
  version: string | null = null
  stopped = false
  readonly where: RemoteBackend
  constructor(readonly destination: string, readonly allowSharedStorage: boolean, port: number | null) {
    this.where = { kind: 'ssh', host: destination }
    this.answer = port === null ? null : endpoint(port)
  }
  async start(): Promise<SshBackendProblem | null> {
    return this.problem
  }
  async endpoint(): Promise<CoreEndpoint | null> {
    return this.answer
  }
  coreVersion(): string | null {
    return this.version
  }
  files(): null {
    return null
  }
  stop(): void {
    this.stopped = true
  }
}

const endpoint = (port: number): CoreEndpoint => ({ port, token: `t${port}`, pid: 1, protocolVersion: 1 })
const localEndpoint = endpoint(4001)

let homes: string[] = []

function tempHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), 'antumi-host-backend-'))
  homes.push(home)
  return home
}

afterEach(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true })
  homes = []
  vi.useRealTimers()
})

// A backend over a temp home, every session made by the test's own factory.
function harness(home: string, make: (destination: string, allowSharedStorage: boolean) => FakeSession = (destination, allowSharedStorage) => new FakeSession(destination, allowSharedStorage, null)) {
  const startLocal = vi.fn(async (): Promise<CoreEndpoint> => localEndpoint)
  const backend = new HostBackend({
    version: '1.2.3',
    home,
    backendDir: path.join(home, 'backend'),
    startLocal,
    sshClient: () => '/usr/bin/ssh',
    makeSession: make
  })
  return { backend, startLocal }
}

function chooseServer(home: string, host: string, allowSharedStorage?: boolean): void {
  writeFileSync(
    path.join(home, 'backend.json'),
    JSON.stringify({ kind: 'ssh', host, ...(allowSharedStorage === true ? { allowSharedStorage: true } : {}) })
  )
}

describe('host backend', () => {
  it('runs this machine\'s backend without a choice', async () => {
    const { backend, startLocal } = harness(tempHome())

    expect(await backend.endpoint()).toEqual(localEndpoint)
    expect(startLocal).toHaveBeenCalledTimes(1)

    expect(backend.remote()).toBeNull()
    expect(await backend.access()).toEqual({ where: null, filesHere: true })
    expect(await backend.state()).toEqual({
      wsl: false,
      ssh: false,
      chosen: { kind: 'local' },
      running: 'local',
      distros: null,
      problem: null,
      servers: [],
      newerBackend: null
    })
  })

  it('runs the chosen server\'s backend', async () => {
    const home = tempHome()
    chooseServer(home, 'server.example', true)
    const session = new FakeSession('server.example', true, 4100)
    const { backend, startLocal } = harness(home, () => session)

    expect(await backend.endpoint()).toEqual(endpoint(4100))
    expect(startLocal).not.toHaveBeenCalled()
    expect(session.allowSharedStorage).toBe(true)

    expect(backend.remote()).toEqual({ kind: 'ssh', host: 'server.example' })
    expect(await backend.access()).toEqual({ where: { kind: 'ssh', host: 'server.example' }, filesHere: false })
    expect((await backend.state()).running).toBe('ssh')
  })

  it('falls back to this machine\'s when the chosen server does not start', async () => {
    const home = tempHome()
    chooseServer(home, 'server.example')
    const session = new FakeSession('server.example', false, null)
    session.problem = { kind: 'ssh-auth', detail: 'no key' }
    const { backend, startLocal } = harness(home, () => session)

    expect(await backend.endpoint()).toEqual(localEndpoint)
    expect(startLocal).toHaveBeenCalledTimes(1)
    expect(session.stopped).toBe(true)

    expect(backend.remote()).toBeNull()
    const state = await backend.state()
    expect(state.running).toBe('local')
    expect(state.problem).toEqual({ kind: 'ssh-auth', detail: 'no key' })
    expect(state.chosen).toEqual({ kind: 'ssh', host: 'server.example' })
  })

  it('falls back when the chosen server starts but core does not answer', async () => {
    const home = tempHome()
    chooseServer(home, 'server.example')
    const session = new FakeSession('server.example', false, null)
    const { backend } = harness(home, () => session)

    expect(await backend.endpoint()).toEqual(localEndpoint)
    expect(session.stopped).toBe(true)
    expect((await backend.state()).problem).toEqual({ kind: 'start', detail: 'core did not answer' })
  })

  it('switches to a server live, keeping the choice for the next start', async () => {
    const home = tempHome()
    const session = new FakeSession('server.example', false, 4100)
    const { backend, startLocal } = harness(home, () => session)

    expect(await backend.endpoint()).toEqual(localEndpoint)
    await backend.choose({ kind: 'ssh', host: 'server.example' })

    expect(await backend.endpoint()).toEqual(endpoint(4100))
    expect(startLocal).toHaveBeenCalledTimes(1)
    expect((await backend.state()).running).toBe('ssh')
    expect(JSON.parse(readFileSync(path.join(home, 'backend.json'), 'utf8'))).toEqual({ kind: 'ssh', host: 'server.example' })
  })

  it('switches back to this machine\'s from a server\'s', async () => {
    const home = tempHome()
    chooseServer(home, 'server.example')
    const session = new FakeSession('server.example', false, 4100)
    const { backend, startLocal } = harness(home, () => session)

    expect(await backend.endpoint()).toEqual(endpoint(4100))
    await backend.choose({ kind: 'local' })

    expect(session.stopped).toBe(true)
    expect(await backend.endpoint()).toEqual(localEndpoint)
    expect(startLocal).toHaveBeenCalledTimes(1)
    expect((await backend.state()).running).toBe('local')
    expect(JSON.parse(readFileSync(path.join(home, 'backend.json'), 'utf8'))).toEqual({ kind: 'local' })
  })

  it('keeps the running server when the new one does not start', async () => {
    const home = tempHome()
    chooseServer(home, 'a.example')
    const a = new FakeSession('a.example', false, 4100)
    const b = new FakeSession('b.example', false, null)
    b.problem = { kind: 'ssh-unreachable', detail: 'no route' }
    const { backend } = harness(home, (destination) => (destination === 'a.example' ? a : b))

    expect(await backend.endpoint()).toEqual(endpoint(4100))
    await backend.choose({ kind: 'ssh', host: 'b.example' })

    expect(a.stopped).toBe(false)
    expect(b.stopped).toBe(true)
    expect(await backend.endpoint()).toEqual(endpoint(4100))
    const state = await backend.state()
    expect(state.running).toBe('ssh')
    expect(state.chosen).toEqual({ kind: 'ssh', host: 'b.example' })
    expect(state.problem).toEqual({ kind: 'ssh-unreachable', detail: 'no route' })
  })

  it('switches from one server to another', async () => {
    const home = tempHome()
    chooseServer(home, 'a.example')
    const a = new FakeSession('a.example', false, 4100)
    const b = new FakeSession('b.example', false, 4200)
    const { backend } = harness(home, (destination) => (destination === 'a.example' ? a : b))

    expect(await backend.endpoint()).toEqual(endpoint(4100))
    await backend.choose({ kind: 'ssh', host: 'b.example' })

    expect(a.stopped).toBe(true)
    expect(b.stopped).toBe(false)
    expect(await backend.endpoint()).toEqual(endpoint(4200))
    expect(backend.remote()).toEqual({ kind: 'ssh', host: 'b.example' })
    expect((await backend.state()).problem).toBeNull()
  })

  it('publishes the last endpoint while the tunnel is down, not this machine\'s', async () => {
    const home = tempHome()
    chooseServer(home, 'server.example')
    const session = new FakeSession('server.example', false, 4100)
    const { backend, startLocal } = harness(home, () => session)

    expect(await backend.endpoint()).toEqual(endpoint(4100))
    session.answer = null
    expect(await backend.endpoint()).toEqual(endpoint(4100))
    expect(startLocal).not.toHaveBeenCalled()

    session.answer = endpoint(4300)
    expect(await backend.endpoint()).toEqual(endpoint(4300))
  })

  it('reports an endpoint move through watch, and stops when told', async () => {
    vi.useFakeTimers()
    const home = tempHome()
    chooseServer(home, 'server.example')
    const session = new FakeSession('server.example', false, 4100)
    const { backend } = harness(home, () => session)

    expect(await backend.endpoint()).toEqual(endpoint(4100))
    const moves: CoreEndpoint[] = []
    const unwatch = backend.watch((moved) => moves.push(moved))

    await vi.advanceTimersByTimeAsync(2000)
    expect(moves).toEqual([])

    session.answer = endpoint(4300)
    await vi.advanceTimersByTimeAsync(2000)
    expect(moves).toEqual([endpoint(4300)])

    unwatch()
    session.answer = endpoint(4400)
    await vi.advanceTimersByTimeAsync(4000)
    expect(moves).toEqual([endpoint(4300)])
    backend.stop()
  })

  it('does not poll this machine\'s backend for moves', async () => {
    vi.useFakeTimers()
    const { backend, startLocal } = harness(tempHome())
    const moves: CoreEndpoint[] = []
    const unwatch = backend.watch((moved) => moves.push(moved))

    await vi.advanceTimersByTimeAsync(6000)
    expect(moves).toEqual([])
    // The local backend is started by asking for the endpoint, not by the poll.
    expect(startLocal).not.toHaveBeenCalled()
    unwatch()
  })

  it('saves, names and forgets servers, keeping their consent', async () => {
    const home = tempHome()
    const { backend } = harness(home)

    expect(await backend.setServerSaved({ host: 'a.example', name: '  Box  ', saved: true })).toEqual([
      { host: 'a.example', name: 'Box' }
    ])
    // A request that names no consent keeps the one it had.
    expect(await backend.setServerSaved({ host: 'a.example', allowSharedStorage: true, saved: true })).toEqual([
      { host: 'a.example', name: 'Box', allowSharedStorage: true }
    ])
    expect(await backend.setServerSaved({ host: 'b.example', saved: true })).toEqual([
      { host: 'b.example' },
      { host: 'a.example', name: 'Box', allowSharedStorage: true }
    ])
    expect(await backend.setServerSaved({ host: 'a.example', saved: false })).toEqual([{ host: 'b.example' }])
    // A name asked again after the server was forgotten is not remembered.
    expect(await backend.setServerSaved({ host: 'a.example', saved: true })).toEqual([
      { host: 'a.example' },
      { host: 'b.example' }
    ])

    expect((await backend.state()).servers).toEqual([{ host: 'a.example' }, { host: 'b.example' }])
    expect(JSON.parse(readFileSync(path.join(home, 'servers.json'), 'utf8'))).toEqual([
      { host: 'a.example' },
      { host: 'b.example' }
    ])
  })

  it('keeps at most twenty servers, newest first', async () => {
    const { backend } = harness(tempHome())

    for (let index = 0; index < 22; index++) await backend.setServerSaved({ host: `s${index}.example`, saved: true })
    const servers = await backend.setServerSaved({ host: 's21.example', saved: true })

    expect(servers).toHaveLength(20)
    expect(servers[0]).toEqual({ host: 's21.example' })
    expect(servers[19]).toEqual({ host: 's2.example' })
  })

  it('remembers the consent a chosen server was last given', async () => {
    const home = tempHome()
    const session = new FakeSession('a.example', true, 4100)
    const { backend } = harness(home, () => session)

    await backend.setServerSaved({ host: 'a.example', allowSharedStorage: true, saved: true })
    await backend.choose({ kind: 'ssh', host: 'a.example', allowSharedStorage: true })
    expect(JSON.parse(readFileSync(path.join(home, 'servers.json'), 'utf8'))).toEqual([
      { host: 'a.example', allowSharedStorage: true }
    ])

    // A server the user never kept is not kept by being chosen either.
    await backend.choose({ kind: 'ssh', host: 'b.example' })
    expect((await backend.state()).servers).toEqual([{ host: 'a.example', allowSharedStorage: true }])
  })

  it('names a newer backend on the server', async () => {
    const home = tempHome()
    chooseServer(home, 'server.example')
    const session = new FakeSession('server.example', false, 4100)
    session.version = '2.0.0'
    const { backend } = harness(home, () => session)
    expect((await backend.state()).newerBackend).toBe('2.0.0')

    const sameHome = tempHome()
    chooseServer(sameHome, 'server.example')
    const same = new FakeSession('server.example', false, 4100)
    same.version = '1.2.3'
    const older = harness(sameHome, () => same)
    expect((await older.backend.state()).newerBackend).toBeNull()
  })

  it('stops the session with the backend', async () => {
    const home = tempHome()
    chooseServer(home, 'server.example')
    const session = new FakeSession('server.example', false, 4100)
    const { backend } = harness(home, () => session)

    await backend.endpoint()
    backend.stop()
    expect(session.stopped).toBe(true)
    expect(backend.remote()).toBeNull()
  })
})
