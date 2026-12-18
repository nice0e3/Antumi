import { realpath, stat } from 'node:fs/promises'
import net from 'node:net'
import { resolve } from 'node:path'
import { z } from 'zod'
import type { AgentKind } from '../agent'
import type { CoreEndpoint } from '../rpc'
import { readCoreEndpoint } from './core-endpoint'
import { createLineDecoder, daemonSchemas, type DaemonParams, type DaemonResult } from './daemon-protocol'
import { antumiPaths } from './paths'
import { processImage } from './process-image'
import { compareVersions } from '../version-order'

// How an app treats a backend of another build. One app per home (this machine, a WSL distro)
// replaces any. A server several computers reach keeps one newer than the asking app: replacing
// it would have two apps of different versions take turns at it (docs/REMOTE.md 版本).
// executable: the binary this app starts its daemon with. A leftover process from a renamed or
// overlaid copy can keep the same version string; the vnode path and inode are what macOS uses.
export type ReplaceRule = { keepNewer?: boolean; executable?: string }

// Whether the app of `version` replaces what runs at `running`.
function replaces(running: string | undefined, version: string, rule: ReplaceRule): boolean {
  if (running === version) return false
  return !rule.keepNewer || running === undefined || compareVersions(running, version) < 0
}

async function sameExecutable(reported: string, expected: string): Promise<boolean> {
  const left = await realpath(reported).catch(() => resolve(reported))
  const right = await realpath(expected).catch(() => resolve(expected))
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

// A daemon of this version still has to be this build: same executable and inode, or no identity check.
async function staleDaemon(info: Record<string, unknown>, version: string, rule: ReplaceRule): Promise<boolean> {
  const running = typeof info.version === 'string' ? info.version : undefined
  if (rule.keepNewer && running !== undefined && compareVersions(running, version) > 0) return false
  if (replaces(running, version, rule)) return true
  if (!rule.executable) return false
  const reported = typeof info.executable === 'string' ? info.executable : ''
  // An older daemon cannot name its binary. After a same-version overlay that leftover is exactly
  // the process macOS still attributes privacy prompts to.
  if (!reported) return true
  if (!(await sameExecutable(reported, rule.executable))) return true
  const reportedInode = typeof info.inode === 'string' ? info.inode : ''
  // Same path is not the same file after an in-place overlay: the leftover process keeps the old
  // inode. A daemon that names its binary but not the inode cannot be told apart that way, so the
  // matching path is enough.
  if (!reportedInode) return false
  const expectedInode = await stat(rule.executable).then((entry) => String(entry.ino), () => '')
  return expectedInode !== '' && reportedInode !== expectedInode
}

// Core does not report its binary. The PID in core.json is what the app inspects, the same way
// it tells a leftover daemon from this build.
async function leftoverCore(pid: number, version: string, rule: ReplaceRule): Promise<boolean> {
  if (!rule.executable || pid <= 0) return false
  const image = await processImage(pid)
  if (!image.executable) return false
  return staleDaemon({
    version,
    executable: image.executable,
    ...(image.inode ? { inode: image.inode } : {})
  }, version, rule)
}

// The rules for replacing a running daemon and core with an app's own, on plain Node: the desktop
// app runs them on this machine, and backend-control inside a WSL distro.

function reachable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const settle = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(800, () => settle(false))
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

// The core serving this home, if one answers on its port.
// Skip the TCP probe when core.json's PID is definitively dead (ESRCH) so cold start does not
// stall on a stale port timeout on Windows; a live PID alone is never trusted (PID reuse), so
// TCP reachability is still required whenever the PID exists.
export async function runningCore(home?: string): Promise<CoreEndpoint | null> {
  const endpoint = await readCoreEndpoint(home)
  if (endpoint === null) return null
  if (endpoint.pid > 0 && !isProcessAlive(endpoint.pid)) return null
  return (await reachable(endpoint.port)) ? endpoint : null
}

function refuses(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const settle = (refused: boolean) => {
      socket.destroy()
      resolve(refused)
    }
    socket.setTimeout(2000, () => settle(false))
    socket.once('connect', () => settle(false))
    socket.once('error', (error) => settle('code' in error && error.code === 'ECONNREFUSED'))
  })
}

export type CoreProbeStatus =
  | { state: 'missing' }
  | { state: 'dead-pid'; endpoint: CoreEndpoint }
  | { state: 'reachable'; endpoint: CoreEndpoint }
  | { state: 'refused-live-pid'; endpoint: CoreEndpoint }
  | { state: 'unknown'; endpoint: CoreEndpoint }

// Probes the recorded core endpoint, distinguishing missing/dead-PID/reachable/actively-refused
// from timeouts or unknown errors. A dead PID (ESRCH) skips the TCP probe so Windows cold start
// never stalls on a stale port; a live PID is always checked over TCP to handle PID reuse.
export async function probeCore(home?: string): Promise<CoreProbeStatus> {
  const endpoint = await readCoreEndpoint(home)
  if (endpoint === null) return { state: 'missing' }
  if (endpoint.pid > 0 && !isProcessAlive(endpoint.pid)) {
    const latest = await readCoreEndpoint(home)
    if (latest === null) return { state: 'missing' }
    if (latest.pid !== endpoint.pid || latest.port !== endpoint.port || latest.token !== endpoint.token) {
      if (latest.pid > 0 && !isProcessAlive(latest.pid)) return { state: 'dead-pid', endpoint: latest }
      return (await reachable(latest.port)) ? { state: 'reachable', endpoint: latest } : { state: 'unknown', endpoint: latest }
    }
    return { state: 'dead-pid', endpoint }
  }
  const outcome = await probePort(endpoint.port)
  if (outcome === 'connected') return { state: 'reachable', endpoint }
  if (outcome === 'refused') return { state: 'refused-live-pid', endpoint }
  return { state: 'unknown', endpoint }
}

function probePort(port: number): Promise<'connected' | 'refused' | 'unknown'> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const settle = (outcome: 'connected' | 'refused' | 'unknown') => {
      socket.destroy()
      resolve(outcome)
    }
    socket.setTimeout(2000, () => settle('unknown'))
    socket.once('connect', () => settle('connected'))
    socket.once('error', (error) => settle('code' in error && error.code === 'ECONNREFUSED' ? 'refused' : 'unknown'))
  })
}

// Whether this home's core is shown to be gone while an app runs: no core.json, its recorded
// process has exited (ESRCH) without a newer core replacing the file, or (when no PID was kept)
// its port actively refuses connections. A live PID or a timeout proves nothing on a single check.
export async function coreGone(home?: string): Promise<boolean> {
  const endpoint = await readCoreEndpoint(home)
  if (endpoint === null) return true
  if (endpoint.pid > 0) {
    if (isProcessAlive(endpoint.pid)) return false
    // Guard against the race where a newly started core replaced core.json just as the old PID exited.
    const latest = await readCoreEndpoint(home)
    if (latest === null) return true
    if (latest.pid !== endpoint.pid || latest.port !== endpoint.port || latest.token !== endpoint.token) {
      return latest.pid > 0 ? !isProcessAlive(latest.pid) : await refuses(latest.port)
    }
    return true
  }
  return await refuses(endpoint.port)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const DaemonReply = z.object({ id: z.unknown(), result: z.record(z.string(), z.unknown()).optional() })

function parsedLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

// One request to the daemon over its socket, as core speaks to it: a JSON line out, the line
// with the same id back. Null when no daemon answers, or this one does not know the method.
function daemonCall<M extends 'info' | 'list' | 'retire' | 'requestSessionExit' | 'kill'>(method: M, home: string | undefined, params: DaemonParams<M>): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const socket = net.connect(antumiPaths(home).daemonSocket)
    const settle = (value: Record<string, unknown> | null) => {
      socket.destroy()
      resolve(value)
    }
    // A busy session can keep broadcasting data without answering this request.
    const timeout = setTimeout(() => settle(null), 2000)
    socket.once('error', () => settle(null))
    socket.once('close', () => { clearTimeout(timeout); resolve(null) })
    socket.once('connect', () => socket.write(`${JSON.stringify({ id: 1, method, params })}\n`))
    socket.on('data', createLineDecoder((line) => {
      // Daemon events share the socket; only the reply to this request settles it.
      const reply = DaemonReply.safeParse(parsedLine(line))
      if (reply.success && reply.data.id === 1) settle(reply.data.result ?? null)
    }))
  })
}

function daemonReachable(home?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(antumiPaths(home).daemonSocket)
    socket.setTimeout(800, () => { socket.destroy(); resolve(false) })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

// A daemon from another build is replaced only when it runs nothing (an agent, a terminal shell):
// it decides that itself, so nothing starts between asking and leaving. One that still runs
// something stays, and is asked again later (replaceOldDaemon); one from before info and retire
// stays until it ends (a restart of the computer). True when it left.
let reportedBusy: unknown = null
export async function retireOldDaemon(version: string, home?: string, rule: ReplaceRule = {}): Promise<boolean> {
  const info = await daemonCall('info', home, {})
  if (!info || !(await staleDaemon(info, version, rule))) return false
  const answer = await daemonCall('retire', home, {})
  if (answer?.retired !== true) {
    // Asked every few minutes: say so once per daemon, not each time.
    if (reportedBusy !== info.pid) console.log(`[antumi] daemon ${String(info.version)} still runs ${String(answer?.live ?? '?')} sessions; keeping it until they end`)
    reportedBusy = info.pid
    return false
  }
  console.log(`[antumi] daemon ${String(info.version)} is not this build (${version}); replacing it`)
  const until = Date.now() + 10_000
  while (Date.now() < until && (await daemonReachable(home))) await sleep(200)
  return true
}

export type DaemonBuildState = {
  stale: boolean
  version: string | null
  pid: number | null
  executable: string | null
  bundle: string | null
  busy: boolean
  blockers: InstallBlocker[]
}

// What the window shows of a leftover daemon: still this version string, running from another bundle.
export async function daemonBuildState(version: string, home?: string, rule: ReplaceRule = {}): Promise<DaemonBuildState> {
  const empty: DaemonBuildState = { stale: false, version: null, pid: null, executable: null, bundle: null, busy: false, blockers: [] }
  if ((await daemonPresence(home)) !== 'there') return empty
  const info = await daemonCall('info', home, {})
  if (!info) return empty
  const stale = await staleDaemon(info, version, rule)
  const listed = stale ? daemonSchemas.list.result.safeParse(await daemonCall('list', home, {})).data : undefined
  const live = listed?.sessions.filter((session) => !session.exited) ?? []
  return {
    stale,
    version: typeof info.version === 'string' ? info.version : null,
    pid: typeof info.pid === 'number' ? info.pid : null,
    executable: typeof info.executable === 'string' ? info.executable : null,
    bundle: typeof info.bundle === 'string' ? info.bundle : null,
    busy: live.length > 0,
    blockers: live.map((session) => ({ sessionId: session.sessionId, ...(session.agent ? { agent: session.agent } : {}) }))
  }
}

// Stops a leftover daemon of this version that is not this build, without touching core: sessions
// live in the daemon, and a same-version core can take the new one up again. An automatic check
// only asks an idle daemon to leave; a confirmed list is the same stop as an update.
export async function stopStaleDaemon(version: string, home?: string, rule: ReplaceRule = {}, confirmed?: readonly string[]): Promise<BackendStop> {
  const presence = await daemonPresence(home)
  if (presence === 'unknown') return { stopped: false, blockers: null, process: 'daemon' }
  if (presence === 'gone') return { stopped: true }
  const info = await daemonCall('info', home, {})
  if (!info || !(await staleDaemon(info, version, rule))) return { stopped: true }
  let answer = await retireForInstall(home)
  if (answer && !answer.retired && confirmed?.length) answer = await stopConfirmedSessions(home, confirmed, answer)
  if (!answer) return { stopped: false, blockers: null, process: 'daemon' }
  if (!answer.retired) return { stopped: false, blockers: answer.blockers ?? [] }
  const pid = typeof info.pid === 'number' ? info.pid : null
  const gone = pid === null ? await daemonGone(home) : await exited(pid)
  if (!gone) return { stopped: false, blockers: null, process: 'daemon' }
  return { stopped: true }
}

// Asks an older core to leave, and waits for it to: it closes its server and removes its endpoint
// file on SIGTERM. Sessions live in the daemon, so the agents it served run on; the new core takes
// them up again. True once its process is gone.
async function retireCore(endpoint: CoreEndpoint, version: string): Promise<boolean> {
  console.log(`[antumi] core ${endpoint.version ?? '(unversioned)'} is older than this app (${version}); replacing it`)
  try {
    process.kill(endpoint.pid, 'SIGTERM')
  } catch {
    return !isProcessAlive(endpoint.pid)
  }
  return exited(endpoint.pid)
}

// Whether a process still exists: only ESRCH says it does not (EPERM is one of someone else's).
// Non-positive PIDs are never considered alive (on POSIX pid 0 targets the process group).
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

async function exited(pid: number, ms = 10_000): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until && isProcessAlive(pid)) await sleep(200)
  return !isProcessAlive(pid)
}

// Whether an app of this version starts a daemon: an older one left, or none runs at all (it
// crashed, or was killed). Core waits for one and reconnects by itself, but only an app starts it.
export async function daemonToStart(version: string, home?: string, rule: ReplaceRule = {}): Promise<boolean> {
  return (await retireOldDaemon(version, home, rule)) || (await daemonPresence(home)) === 'gone'
}

// Which of daemon and core to start for an app of this version, after asking any older one to leave.
export async function backendToStart(version: string, home?: string, rule: ReplaceRule = {}): Promise<('daemon' | 'core')[]> {
  const daemon = await daemonToStart(version, home, rule)
  const running = await runningCore(home)
  // A core of this build stays, and a newer one where the rule keeps it: it reconnects to a new
  // daemon by itself. Same version is not enough after an overlay: leftover core still asks for
  // folder access under the old bundle, and restarting it is cheap because sessions live in the
  // daemon.
  const leftover = running !== null && !replaces(running.version, version, rule) && await leftoverCore(running.pid, version, rule)
  if (running !== null && !replaces(running.version, version, rule) && !leftover) return daemon ? ['daemon'] : []
  if (running) await retireCore(running, version)
  return ['daemon', 'core']
}

// Whether a daemon serves the socket. Only a refused connection or no socket at all proves none
// does; a timeout or any other error proves nothing.
export function daemonPresence(home?: string): Promise<'there' | 'gone' | 'unknown'> {
  return new Promise((resolve) => {
    const socket = net.connect(antumiPaths(home).daemonSocket)
    const settle = (presence: 'there' | 'gone' | 'unknown') => {
      socket.destroy()
      resolve(presence)
    }
    socket.setTimeout(2000, () => settle('unknown'))
    socket.once('connect', () => settle('there'))
    socket.once('error', (error) => settle('code' in error && (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') ? 'gone' : 'unknown'))
  })
}

export type InstallBlocker = { sessionId: string; agent?: AgentKind }
// stopped false: blockers are the sessions the daemon still runs, or null when daemon or core
// could not be shown to have stopped (no answer, or still there after the wait).
export type BackendStop = { stopped: true } | { stopped: false; blockers: InstallBlocker[] } | { stopped: false; blockers: null; process: 'daemon' | 'core' }

async function retireForInstall(home?: string): Promise<DaemonResult<'retire'> | undefined> {
  return daemonSchemas.retire.result.safeParse(await daemonCall('retire', home, {})).data
}

// The sessions an install would stop, asked without retiring anything, so an app can name them
// before it starts. Null when the daemon does not answer: the install itself then decides.
export async function installBlockers(home?: string): Promise<InstallBlocker[] | null> {
  const presence = await daemonPresence(home)
  if (presence === 'gone') return []
  if (presence === 'unknown') return null
  const listed = daemonSchemas.list.result.safeParse(await daemonCall('list', home, {}))
  if (!listed.success) return null
  return listed.data.sessions.filter((session) => session.exitCode === null)
    .map(({ sessionId, agent }) => (agent ? { sessionId, agent } : { sessionId }))
}

// Each poll asks for an atomic retire: when the last session goes, the daemon refuses new spawns.
// A newly arrived session belongs to the next confirmation, even if it has the same display name.
async function stopConfirmedSessions(home: string | undefined, confirmed: readonly string[], answer: DaemonResult<'retire'>) {
  for (const force of [false, true]) {
    const blockers = answer.blockers
    if (!blockers?.length || blockers.length !== answer.live || blockers.some((b) => !confirmed.includes(b.sessionId))) return answer
    await Promise.all(blockers.map(({ sessionId }) => force
      ? daemonCall('kill', home, { sessionId, force: true })
      : daemonCall('requestSessionExit', home, { sessionId })))
    const deadline = Date.now() + (force ? 2_000 : 5_000)
    do {
      const current = await retireForInstall(home)
      if (!current || current.retired || !current.blockers?.length || current.blockers.some((b) => !confirmed.includes(b.sessionId))) return current
      answer = current
      if (Date.now() >= deadline) break
      await sleep(200)
    } while (true)
  }
  return answer
}

// Before replacing the installed binaries, wait for the local daemon and core to exit.
// An automatic install has no confirmed sessions and only asks an idle daemon to leave.
export async function stopBackendForInstall(version: string, home?: string, confirmed?: readonly string[]): Promise<BackendStop> {
  const presence = await daemonPresence(home)
  if (presence === 'unknown') return { stopped: false, blockers: null, process: 'daemon' }
  if (presence === 'there') {
    const info = await daemonCall('info', home, {})
    let answer = await retireForInstall(home)
    if (answer && !answer.retired && confirmed?.length) answer = await stopConfirmedSessions(home, confirmed, answer)
    if (!answer) return { stopped: false, blockers: null, process: 'daemon' }
    if (!answer.retired) return { stopped: false, blockers: answer.blockers ?? [] }
    const pid = typeof info?.pid === 'number' ? info.pid : null
    const gone = pid === null ? await daemonGone(home) : await exited(pid)
    if (!gone) return { stopped: false, blockers: null, process: 'daemon' }
  }
  const core = await readCoreEndpoint(home)
  if (core && isProcessAlive(core.pid) && (!(await reachable(core.port)) || !(await retireCore(core, version)))) {
    return { stopped: false, blockers: null, process: 'core' }
  }
  return { stopped: true }
}

async function daemonGone(home?: string): Promise<boolean> {
  const until = Date.now() + 10_000
  while (Date.now() < until) {
    if ((await daemonPresence(home)) === 'gone') return true
    await sleep(200)
  }
  return false
}
