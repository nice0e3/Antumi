import { ChildProcess, spawn } from 'node:child_process'
import { backendToStart, daemonToStart, probeCore, readCoreEndpoint, runningCore, stopBackendForInstall as stopBackendForInstallAt } from '@antumi/protocol/node'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), spawn: vi.fn() }))
vi.mock('node:fs', () => ({ mkdirSync: vi.fn(), openSync: () => 1 }))
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '0.23.0', getPath: () => process.execPath } }))
vi.mock('@antumi/protocol/node', () => ({
  antumiPaths: () => ({ home: 'fixture' }),
  backendToStart: vi.fn(),
  daemonToStart: vi.fn(),
  probeCore: vi.fn(),
  readCoreEndpoint: vi.fn(async () => null),
  runningCore: vi.fn(),
  stopBackendForInstall: vi.fn()
}))
vi.mock('./login-shell-path', () => ({ loginShellPath: async () => '' }))

afterEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useRealTimers()
})

function withResourcesPath<T>(work: () => Promise<T>): Promise<T> {
  const restoreResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', { value: 'fixture', configurable: true })
  return work().finally(() => {
    if (restoreResourcesPath) Object.defineProperty(process, 'resourcesPath', restoreResourcesPath)
    else Reflect.deleteProperty(process, 'resourcesPath')
  })
}

it('restores the daemon after an install fails to stop the core', async () => {
  const { ensureBackend, stopBackendForInstall } = await import('./backend')
  vi.mocked(spawn).mockImplementation(() => new ChildProcess())
  vi.mocked(backendToStart).mockResolvedValue(['daemon', 'core'])
  vi.mocked(runningCore).mockResolvedValue({ pid: 42, port: 12345, token: 'test', protocolVersion: 1 })
  vi.mocked(stopBackendForInstallAt).mockResolvedValue({ stopped: false, blockers: null, process: 'core' })
  await withResourcesPath(async () => {
    await ensureBackend()
    expect(await stopBackendForInstall()).toEqual({ stopped: false, blockers: null, process: 'core' })
    vi.mocked(daemonToStart).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await ensureBackend()
    await ensureBackend()
    expect(vi.mocked(spawn).mock.calls.map(([, args]) => args?.[0])).toEqual([
      expect.stringMatching(/daemon\.mjs$/), expect.stringMatching(/core\.mjs$/), expect.stringMatching(/daemon\.mjs$/)
    ])
  })
})

it('notifies onCoreReady promptly once a slow-starting core publishes its endpoint, ignoring stale PIDs', async () => {
  vi.useFakeTimers()
  const { ensureBackend } = await import('./backend')
  const coreChild = new ChildProcess()
  Object.defineProperty(coreChild, 'pid', { value: 9001 })
  vi.mocked(spawn).mockImplementation((_cmd, args) => String(args?.[0]).endsWith('core.mjs') ? coreChild : new ChildProcess())
  vi.mocked(backendToStart).mockResolvedValue(['daemon', 'core'])
  const stale = { pid: 1111, port: 50001, token: 'old', protocolVersion: 20 }
  const fresh = { pid: 9001, port: 50002, token: 'new', protocolVersion: 20 }
  vi.mocked(readCoreEndpoint).mockResolvedValueOnce(stale)
  vi.mocked(runningCore)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(stale)
    .mockResolvedValueOnce(fresh)
  const onCoreReady = vi.fn()

  await withResourcesPath(async () => {
    const starting = ensureBackend(onCoreReady)
    await vi.advanceTimersByTimeAsync(150)
    await starting
    expect(onCoreReady).toHaveBeenCalledTimes(1)
    expect(onCoreReady).toHaveBeenCalledWith(fresh)
  })
})

it('does not broadcast a pre-launch stale endpoint if the spawned core has no PID or exits prematurely', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { ensureBackend } = await import('./backend')
  const coreChild = new ChildProcess()
  vi.mocked(spawn).mockImplementation((_cmd, args) => String(args?.[0]).endsWith('core.mjs') ? coreChild : new ChildProcess())
  vi.mocked(backendToStart).mockResolvedValue(['daemon', 'core'])
  const stale = { pid: 1111, port: 50001, token: 'old', protocolVersion: 20 }
  vi.mocked(readCoreEndpoint).mockResolvedValueOnce(stale)
  vi.mocked(runningCore).mockImplementation(async () => {
    coreChild.emit('exit', 1, null)
    return stale
  })
  const onCoreReady = vi.fn()

  await withResourcesPath(async () => {
    await ensureBackend(onCoreReady)
  })
  expect(onCoreReady).not.toHaveBeenCalled()
})

it('notifies onCoreReady when core is already running, recovered after dead PID, or recovered after persistent PID reuse', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { ensureBackend, restoreCore } = await import('./backend')
  const live = { pid: 42, port: 12345, token: 'live', protocolVersion: 20 }
  vi.mocked(backendToStart).mockResolvedValueOnce([])
  vi.mocked(runningCore).mockResolvedValueOnce(live)
  const onCoreReady = vi.fn()
  await ensureBackend(onCoreReady)
  expect(onCoreReady).toHaveBeenCalledWith(live)

  // Dead PID triggers immediate recovery.
  const dead = { pid: 77, port: 23455, token: 'dead', protocolVersion: 20 }
  const restarted = { pid: 99, port: 23456, token: 'restarted', protocolVersion: 20 }
  vi.mocked(probeCore).mockResolvedValueOnce({ state: 'dead-pid', endpoint: dead })
  vi.mocked(spawn).mockImplementation(() => new ChildProcess())
  vi.mocked(backendToStart).mockResolvedValueOnce(['daemon', 'core'])
  vi.mocked(runningCore).mockResolvedValueOnce(restarted)
  await withResourcesPath(async () => {
    await restoreCore(onCoreReady)
  })
  expect(onCoreReady).toHaveBeenLastCalledWith(restarted)

  // Persistent PID reuse: first refusal waits for grace period (may be a shutting-down core);
  // continued refusal after grace period recovers cleanly.
  const reused = { pid: 88, port: 23457, token: 'reused', protocolVersion: 20 }
  const recovered = { pid: 101, port: 23458, token: 'recovered', protocolVersion: 20 }
  const nextChild = new ChildProcess()
  vi.mocked(spawn).mockImplementation((_cmd, args) => {
    const child = String(args?.[0]).endsWith('core.mjs') ? nextChild : new ChildProcess()
    return child
  })
  // Release launchedCore from the previous restoreCore so the next restoreCore check runs.
  vi.resetModules()
  const freshMod = await import('./backend')
  vi.mocked(probeCore)
    .mockResolvedValueOnce({ state: 'refused-live-pid', endpoint: reused })
    .mockResolvedValueOnce({ state: 'refused-live-pid', endpoint: reused })
  vi.mocked(readCoreEndpoint).mockResolvedValue(reused)
  vi.mocked(backendToStart).mockResolvedValueOnce(['daemon', 'core'])
  vi.mocked(runningCore).mockResolvedValueOnce(recovered)

  await withResourcesPath(async () => {
    await freshMod.restoreCore(onCoreReady)
    expect(vi.mocked(backendToStart)).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000)
    await freshMod.restoreCore(onCoreReady)
    expect(onCoreReady).toHaveBeenLastCalledWith(recovered)
  })
})

it('does not start a second core beside the one it launched when checking for a leftover backend', async () => {
  const { ensureBackend, replaceOldDaemon } = await import('./backend')
  vi.mocked(spawn).mockImplementation(() => new ChildProcess())
  vi.mocked(backendToStart).mockResolvedValue(['daemon', 'core'])
  vi.mocked(daemonToStart).mockResolvedValue(false)
  vi.mocked(runningCore).mockResolvedValue({ pid: 42, port: 12345, token: 'test', protocolVersion: 1 })
  await withResourcesPath(async () => {
    await ensureBackend()
    await replaceOldDaemon()
    expect(vi.mocked(backendToStart)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(spawn).mock.calls.map(([, args]) => args?.[0])).toEqual([
      expect.stringMatching(/daemon\.mjs$/), expect.stringMatching(/core\.mjs$/)
    ])
  })
})
