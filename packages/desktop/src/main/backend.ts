import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { CoreEndpoint } from '@antumi/protocol'
import {
  antumiPaths,
  backendToStart,
  daemonBuildState,
  daemonToStart,
  installBlockers as installBlockersAt,
  probeCore,
  readCoreEndpoint,
  runningCore,
  stopBackendForInstall as stopBackendForInstallAt,
  stopStaleDaemon as stopStaleDaemonAt,
  type BackendStop,
  type DaemonBuildState,
  type InstallBlocker
} from '@antumi/protocol/node'
import { loginShellPath } from './login-shell-path'

const START_WAIT_MS = 15_000
const START_POLL_MS = 50
// How long a live PID whose recorded core port keeps actively refusing connections must persist
// before restoreCore() treats it as PID reuse (never signaling the unrelated PID).
const REUSED_PID_GRACE_MS = 5_000
let launchedCore: ChildProcess | null = null
let refusedLiveEndpoint: { key: string; since: number } | null = null

const endpointKey = (endpoint: CoreEndpoint): string => `${endpoint.pid}:${endpoint.port}:${endpoint.token}`

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export type { BackendStop, DaemonBuildState, InstallBlocker }

// Local daemons are this app's own binary, and only on a packaged macOS app: Linux AppImage mounts
// a new /tmp/.mount_XXXX each launch, so last time's daemon would never match. WSL and SSH compare
// versions only: their Node is not this Mac's Antumi.app.
function localRule(): { executable?: string } {
  return app.isPackaged && process.platform === 'darwin' ? { executable: app.getPath('exe') } : {}
}

function identityCheck(): boolean {
  return app.isPackaged && process.platform === 'darwin'
}

// The rules themselves are in backend-lifecycle, which a backend inside WSL runs too.
export function stopBackendForInstall(confirmed?: readonly string[]): Promise<BackendStop> {
  return serialized(() => stopBackendForInstallAt(app.getVersion(), undefined, confirmed))
}

export function readDaemonBuild(): Promise<DaemonBuildState> {
  if (!identityCheck()) return Promise.resolve({ stale: false, version: null, pid: null, executable: null, bundle: null, busy: false, blockers: [] })
  return daemonBuildState(app.getVersion(), undefined, localRule())
}

// Stops a leftover daemon that is not this build, then starts this build's daemon and, if it is
// also leftover, this build's core.
export function replaceStaleDaemon(confirmed?: readonly string[]): Promise<BackendStop> {
  if (!identityCheck()) return Promise.resolve({ stopped: true })
  return serialized(async () => {
    const stop = await stopStaleDaemonAt(app.getVersion(), undefined, localRule(), confirmed)
    if (!stop.stopped) return stop
    const names = await backendNamesToStart()
    if (names.length) await launch(names)
    return stop
  })
}

// The sessions an install would stop, named before anything stops.
export function installBlockers(): Promise<InstallBlocker[] | null> {
  return installBlockersAt()
}

async function launch(names: ('daemon' | 'core')[]): Promise<ChildProcess | null> {
  const logs = join(antumiPaths().home, 'logs')
  mkdirSync(logs, { recursive: true, mode: 0o700 })
  const backend = join(process.resourcesPath, 'backend')
  const env = {
    // Without Windows' own Path, which a PATH beside it would leave the children to pick between.
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH')),
    PATH: await loginShellPath(),
    // The Electron binary doubles as the Node that runs them; each strips or scopes the flag
    // before anything of the user's inherits it.
    ELECTRON_RUN_AS_NODE: '1',
    ANTUMI_MCP_JS: join(backend, 'mcp.mjs')
  }
  let spawnedCore: ChildProcess | null = null
  for (const name of names) {
    const log = openSync(join(logs, `${name}.log`), 'a')
    const child = spawn(process.execPath, [join(backend, `${name}.mjs`)], {
      env,
      detached: true,
      // Detached on Windows means a console of its own, which would stay open on screen.
      windowsHide: true,
      stdio: ['ignore', log, log]
    })
    if (name === 'core') {
      launchedCore = child
      spawnedCore = child
      child.once('exit', () => { if (launchedCore === child) launchedCore = null })
      child.once('error', (error) => {
        if (launchedCore === child) launchedCore = null
        console.error('[antumi] could not launch core', error)
      })
    }
    child.unref()
  }
  return spawnedCore
}

// One at a time: a check that overlapped a start could launch a second daemon beside it.
let backendWork: Promise<void> = Promise.resolve()
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const result = backendWork.then(work)
  backendWork = result.then(() => {}, () => {})
  return result
}

// Starts daemon and core from the app's bundled copies when none serve this home yet, or when
// the ones that do are of another build: an app updated in place would otherwise keep talking to
// what it found, and lack whatever the update put there. The daemon only goes when it runs nothing. Both are detached with their own
// logs: closing the window or quitting the app never touches them, exactly as when they run from
// source. A daemon already serving the socket makes the spawned one exit by itself
// (endpoint-claim), so starting one is safe to over-ask.
export function ensureBackend(onCoreReady?: (endpoint: CoreEndpoint) => void): Promise<void> {
  if (!app.isPackaged) {
    if (!onCoreReady) return Promise.resolve()
    return runningCore().then((endpoint) => { if (endpoint) onCoreReady(endpoint) }, () => {})
  }
  return serialized(async () => {
    // A live core may still be starting, while a failed install can leave its daemon stopped.
    if (launchedCore) {
      if (await daemonToStart(app.getVersion(), undefined, localRule())) await launch(['daemon'])
      const existing = await runningCore()
      if (existing) onCoreReady?.(existing)
      return
    }
    const names = await backendToStart(app.getVersion(), undefined, localRule())
    if (names.length === 0) {
      const existing = await runningCore()
      if (existing) onCoreReady?.(existing)
      return
    }
    const previous = await readCoreEndpoint()
    const previousKey = previous ? endpointKey(previous) : null
    const startedCore = names.includes('core')
    const spawnedCore = await launch(names)
    const expectedPid = spawnedCore?.pid ?? null
    // The renderer retries on its own; polling here both surfaces a failed start and notifies
    // waiting windows immediately once core publishes its endpoint.
    const until = Date.now() + START_WAIT_MS
    while (Date.now() < until) {
      const ready = await runningCore()
      const matchesLaunchedCore = !startedCore
        || (expectedPid !== null ? ready?.pid === expectedPid : ready !== null && endpointKey(ready) !== previousKey)
      if (ready && matchesLaunchedCore) {
        refusedLiveEndpoint = null
        onCoreReady?.(ready)
        return
      }
      const coreExited = spawnedCore !== null && launchedCore !== spawnedCore
      if (coreExited) {
        // Another core launched concurrently may have won endpoint-claim; accept it only after a
        // fresh runningCore() check confirms it differs from any stale endpoint seen before launch.
        const confirmed = await runningCore()
        if (confirmed && endpointKey(confirmed) !== previousKey) {
          refusedLiveEndpoint = null
          onCoreReady?.(confirmed)
          return
        }
        break
      }
      await sleep(START_POLL_MS)
    }
    console.error(`[antumi] core did not come up; see ${join(antumiPaths().home, 'logs', 'core.log')}`)
  })
}

// A core that went away while the app runs (killed outright, it leaves core.json behind) is
// otherwise started again only at the next launch, and until then every window retries its port.
// Brought back as at launch once confirmed gone: immediately when core.json is absent or its PID
// exited (ESRCH), or after a brief grace window if a live PID's recorded port keeps actively
// refusing connections (PID reuse; ensureBackend never signals an unreachable PID).
export async function restoreCore(onCoreReady?: (endpoint: CoreEndpoint) => void): Promise<void> {
  if (!app.isPackaged || launchedCore) return
  const status = await probeCore()
  if (status.state === 'reachable' || status.state === 'unknown') {
    refusedLiveEndpoint = null
    return
  }
  if (status.state === 'refused-live-pid') {
    const currentKey = endpointKey(status.endpoint)
    const now = Date.now()
    if (refusedLiveEndpoint?.key !== currentKey) {
      refusedLiveEndpoint = { key: currentKey, since: now }
      return
    }
    if (now - refusedLiveEndpoint.since < REUSED_PID_GRACE_MS) return
    // Re-read once more before spawning to make sure no fresh core replaced core.json meanwhile.
    const latest = await readCoreEndpoint()
    if (!latest || endpointKey(latest) !== currentKey) {
      refusedLiveEndpoint = null
      return
    }
  }
  refusedLiveEndpoint = null
  console.error('[antumi] core is gone; starting it again')
  await ensureBackend(onCoreReady)
}

// A daemon left running when the app was replaced under it (a dmg dragged over it, or a local
// overlay) keeps serving the old code. Only a renamed copy (another executable path) counts as
// leftover for the same version: installing over the app in place keeps the path, so the daemon
// that was already running from it stays until a newer version is installed. Busy at launch, it
// is asked again while the app runs, and replaced once it runs nothing. A daemon that is gone
// altogether (it crashed, or was killed) is started again too. A leftover old-version core is
// replaced with it; sessions live in the daemon, so core restarting does not stop them.
export function replaceOldDaemon(): Promise<void> {
  if (!app.isPackaged) return Promise.resolve()
  return serialized(async () => {
    const names = await backendNamesToStart()
    if (names.length) await launch(names)
  })
}

// A core this app started is this build, and may not have written core.json yet: finding none
// would start a second one beside it.
async function backendNamesToStart(): Promise<('daemon' | 'core')[]> {
  if (launchedCore) return (await daemonToStart(app.getVersion(), undefined, localRule())) ? ['daemon'] : []
  return backendToStart(app.getVersion(), undefined, localRule())
}
