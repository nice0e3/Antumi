import { StringDecoder } from 'node:string_decoder'
import { z } from 'zod'
import { AgentKind } from '../agent'
import { HostedPort, PortRef } from '../ports'

// Newline-delimited JSON over a Unix socket / named pipe between core and the PTY daemon.
export const DAEMON_PROTOCOL_VERSION = 3

const SessionRef = z.object({ sessionId: z.string() })
const Ok = z.object({ ok: z.literal(true) })
export const ProcessSnapshotData = z.object({
  processes: z.array(z.object({ pid: z.number().int(), parentPid: z.number().int(), startedAt: z.string(), command: z.string() })),
  listeners: z.array(z.object({ pid: z.number().int(), address: z.string(), port: z.number().int() }))
})
const AwakeBackendStatus = z.object({
  active: z.boolean(),
  supported: z.boolean(),
  problem: z.string().nullable()
})
// pty: a terminal, for the terminal panel's shells · pipe: plain stdio, for agents that speak JSON lines
export const SessionIo = z.enum(['pty', 'pipe'])
export type SessionIo = z.infer<typeof SessionIo>
const SessionInfo = z.object({
  sessionId: z.string(),
  exited: z.boolean(),
  exitCode: z.number().nullable(),
  // Older daemons host PTYs only and leave it out.
  io: SessionIo.optional(),
  agent: AgentKind.optional(),
  upgradeId: z.string().uuid().optional(),
  stopReason: z.enum(['cancelled', 'timed-out']).optional(),
  // A pipe's PROCESS_OWNER_ENV as it was started; older daemons leave it out.
  owner: z.string().optional()
})
export type SessionInfo = z.infer<typeof SessionInfo>
const Launch = z.object({
  agent: AgentKind.optional(),
  command: z.string(),
  args: z.array(z.string()),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
  // Variables stripped from the inherited environment before merging env. Older daemons ignore it.
  unsetEnv: z.array(z.string()).optional()
})

// What a clean start keeps of the daemon's environment: where programs and the user's home are,
// the locale, temp folders, what Windows needs to start anything, and how to reach the network
// (a proxy, extra CAs). Nothing a tool's key or token would be in.
export const CLEAN_ENV_KEYS: readonly string[] = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TEMP', 'TMP', 'TZ',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'USERNAME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'
]

// The daemon's environment cut down to those, whatever their case (Windows' Path, a lower-case proxy).
export function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && CLEAN_ENV_KEYS.includes(key.toUpperCase())) kept[key] = value
  }
  return kept
}

export function withoutEnv(env: NodeJS.ProcessEnv, unset?: readonly string[], platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (!unset?.length) return env
  const names = new Set(unset.map((name) => platform === 'win32' ? name.toUpperCase() : name))
  return Object.fromEntries(Object.entries(env).filter(([key]) => !names.has(platform === 'win32' ? key.toUpperCase() : key)))
}

export const daemonMethods = {
  portsList: { params: z.object({}), result: z.array(HostedPort) },
  portsStop: { params: PortRef, result: Ok },
  // Whether a process is, or descends from, a live pipe session started with owner as its
  // PROCESS_OWNER_ENV: the daemon's record of the launch, never the variable a process inherits.
  processUnder: { params: z.object({ pid: z.number().int().positive(), owner: z.string().min(1) }), result: z.object({ under: z.boolean() }) },
  spawnCliUpgrade: {
    params: Launch.extend({ agent: AgentKind, upgradeId: z.string().uuid(), cols: z.number().int().min(1), rows: z.number().int().min(1) }),
    result: SessionRef
  },
  spawn: {
    params: Launch.extend({ cols: z.number().int().min(1), rows: z.number().int().min(1) }),
    result: SessionRef
  },
  // A method of its own rather than a flag on spawn: an older daemon would drop the flag and
  // start a PTY, where this one fails with unknown-method.
  spawnPipe: { params: Launch, result: SessionRef },
  // As spawnPipe, but with none of the daemon's own environment beyond what a process needs to run
  // at all (CLEAN_ENV_KEYS): for an agent answering someone who is not the user. A method of its
  // own for the same reason: an older daemon must fail rather than pass everything on.
  spawnPipeClean: { params: Launch, result: SessionRef },
  write: { params: SessionRef.extend({ data: z.string() }), result: Ok },
  resize: {
    params: SessionRef.extend({ cols: z.number().int().min(1), rows: z.number().int().min(1) }),
    result: Ok
  },
  // A separate method so an older Windows daemon cannot mistake a polite exit for a forceful kill.
  requestSessionExit: { params: SessionRef, result: Ok },
  // force skips the polite signal, for a process that ignored it.
  kill: { params: SessionRef.extend({ force: z.boolean().optional() }), result: Ok },
  attach: {
    params: SessionRef.extend({
      fromOffset: z.number().int().nonnegative().optional(),
      maxChars: z.number().int().nonnegative().optional()
    }),
    result: SessionInfo.extend({
      buffer: z.string(),
      bufferStart: z.number().int(),
      endOffset: z.number().int(),
      // A pipe session's recent stderr: what a CLI says when it fails before its first JSON line.
      stderr: z.string().optional()
    })
  },
  list: { params: z.object({}), result: z.object({ sessions: z.array(SessionInfo) }) },
  // Forgets an exited session and its buffered output, once core has kept what it needs.
  release: { params: SessionRef, result: Ok },
  // A lease makes a lost core release the assertion without relying on cleanup running.
  awakeSet: {
    params: z.object({ active: z.boolean(), leaseMs: z.number().int().min(10_000).max(300_000) }),
    result: AwakeBackendStatus
  },
  awakeStatus: { params: z.object({}), result: AwakeBackendStatus },
  // The daemon's own build, for an app updated in place to tell an old one from its own.
  // executable, bundle and inode: the file this process actually maps. Same version strings can
  // still be different builds after a local overlay; an older daemon leaves them out.
  info: { params: z.object({}), result: z.object({
    version: z.string(),
    pid: z.number().int(),
    features: z.array(z.string()).optional(),
    executable: z.string().optional(),
    bundle: z.string().optional(),
    inode: z.string().optional()
  }) },
  // Leaves, but only when nothing it hosts still runs (a browser host aside, which core starts
  // again when it needs one): an app updated in place replaces it then. live: what kept it.
  // blockers: the sessions still alive when it refuses; older daemons give only the count.
  retire: { params: z.object({}), result: z.object({ retired: z.boolean(), live: z.number().int(), blockers: z.array(z.object({ sessionId: z.string(), agent: AgentKind.optional() })).optional() }) }
} as const

export type DaemonMethod = keyof typeof daemonMethods
export type DaemonParams<M extends DaemonMethod> = z.input<(typeof daemonMethods)[M]['params']>
export type DaemonParsedParams<M extends DaemonMethod> = z.output<
  (typeof daemonMethods)[M]['params']
>
export type DaemonResult<M extends DaemonMethod> = z.output<(typeof daemonMethods)[M]['result']>

// Same generic-index narrowing as rpcSchemas.
export const daemonSchemas: {
  [M in DaemonMethod]: {
    params: z.ZodType<DaemonParsedParams<M>>
    result: z.ZodType<DaemonResult<M>>
  }
} = daemonMethods

export function isDaemonMethod(name: string): name is DaemonMethod {
  return Object.hasOwn(daemonMethods, name)
}

export const DaemonRequest = z.object({ id: z.number(), method: z.string(), params: z.unknown() })

// A pipe session's stdout arrives as data, like a PTY's output; stderr is its own event, which
// older cores ignore.
export const DaemonEvent = z.discriminatedUnion('event', [
  z.object({ event: z.literal('data'), sessionId: z.string(), data: z.string(), offset: z.number().int() }),
  z.object({ event: z.literal('stderr'), sessionId: z.string(), data: z.string() }),
  z.object({ event: z.literal('exit'), sessionId: z.string(), exitCode: z.number() })
])
export type DaemonEvent = z.infer<typeof DaemonEvent>

// Error before result, for the same missing-key reason as RpcFrame.
export const DaemonInbound = z.union([
  DaemonEvent,
  z.object({ id: z.number(), error: z.string() }),
  z.object({ id: z.number(), result: z.unknown() })
])

// A socket hands over bytes in arbitrary chunks, so a character can straddle two of them; decoding
// each chunk alone would garble it and change the text's length, which offsets are counted in.
export function createLineDecoder(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  const decoder = new StringDecoder('utf8')
  let rest = ''
  let scanFrom = 0
  return (chunk) => {
    const piece = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    if (!piece) return
    rest += piece
    let index = rest.indexOf('\n', scanFrom)
    if (index === -1) {
      scanFrom = rest.length
      return
    }
    let start = 0
    while (index !== -1) {
      const line = rest.slice(start, index)
      if (line.trim() !== '') {
        onLine(line)
      }
      start = index + 1
      index = rest.indexOf('\n', start)
    }
    rest = rest.slice(start)
    scanFrom = rest.length
  }
}
