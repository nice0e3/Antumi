import { spawn } from 'node:child_process'
import os from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import { z } from 'zod'
import type { UsageSubscription, UsageWallet, UsageWindow } from '@antumi/protocol'
import { planLaunch } from '@antumi/protocol/node'
import { buildActiveAgentChildEnv, refreshActiveAgentProxy } from '../../agent-proxy'
import { UsageFetchError, type UsageAccountContext, type UsageReading } from '../../usage-source'
import { legacyIdentity, TRAE_SECRET_STORAGE, traeSiteEnv, traeStorageArgs } from './trae-account'

// TRAE CLI's app server speaks JSONL over stdio (no jsonrpc field), as its own schema describes:
// `app-server generate-json-schema --experimental` prints it. `account/rateLimits/read` answers the
// account's wallet, its personal subscription and its metered windows. Verified against 0.219.0
// public; whether an older release answers this method is probed, not assumed, and one that does not
// leaves the account with no reading rather than an error.

const INIT_ID = 0
const READ_ID = 1
const TIMEOUT_MS = 15_000
// The tail of stderr is all a failure is told by; the whole of it can run to a log.
const MAX_STDERR = 8_000
// One answer is small; a frame larger than this is not one Antumi will hold in memory.
const MAX_FRAME = 1_048_576
const KILL_WAIT_MS = 1_500
// A server's timestamps are Unix seconds, or already milliseconds. Neither can be earlier than 1970
// or later than the Date range; anything else is a field to drop, not a date to show.
const MAX_DATE_MS = 8.64e15
// A balance is the decimal the service printed. A percentage is a reading of something else.
const BALANCE = /^[+-]?\d+(?:\.\d+)?$/

const SESSION_MINUTES = 300
const DAY_MINUTES = 1_440
const WEEK_MINUTES = 10_080
const MONTH_MINUTES = 43_200
// Releases have reported a window a minute off its nominal length.
const WINDOW_TOLERANCE_MINUTES = 1

const Window = z.looseObject({ usedPercent: z.number().finite(), windowDurationMins: z.number().finite().nullish(), resetsAt: z.number().finite().nullish() })
const Credits = z.looseObject({ balance: z.string().nullish(), hasCredits: z.boolean().optional(), unlimited: z.boolean().optional() })
const Snapshot = z.looseObject({
  limitId: z.string().nullish(),
  limitName: z.string().nullish(),
  planType: z.string().nullish(),
  primary: z.unknown().optional(),
  secondary: z.unknown().optional(),
  // Parsed on its own, so one malformed wallet does not discard the windows beside it.
  credits: z.unknown().optional()
})
const PersonalPlan = z.looseObject({ type: z.string().nullish(), remainingPercent: z.number().finite().nullish(), endsAt: z.number().finite().nullish() })
// Each field is read on its own: a value of the wrong type drops that field, not the whole answer.
const Response = z.looseObject({
  personalPlan: z.unknown().optional(),
  rateLimits: z.unknown(),
  rateLimitsByLimitId: z.record(z.string(), z.unknown()).nullish()
})
type Snapshot = z.infer<typeof Snapshot>

// Frames the server sends: a response to one of Antumi's request ids, or a notification with a
// method and no id (config warnings, status changes).
const Frame = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number().optional(), message: z.string().optional() }).optional()
})
type Frame = z.infer<typeof Frame>

// A failure with an answer of its own for the caller, not a transport error.
class TraeSignedOut extends Error {}
class TraeUnsupported extends Error {}
class TraeExited extends Error {
  constructor() { super('TRAE CLI 在回答额度查询前退出了') }
}
class TraeTimeout extends Error {
  constructor() { super('TRAE CLI 的额度查询超时') }
}
class TraeFrameTooLarge extends Error {
  constructor() { super('TRAE CLI 的额度回答过大') }
}

const AUTH_REQUIRED = /authentication required|not (?:logged|signed) in|unauthori[sz]ed|please (?:log|sign) in|login required/i
const UNSUPPORTED = /unrecognized subcommand|unknown subcommand|unexpected argument|invalid subcommand|method not found|unknown method/i
const METHOD_NOT_FOUND = -32601

function classifyWindow(minutes: number | null): UsageWindow['kind'] | null {
  if (minutes === null) return null
  if (Math.abs(minutes - SESSION_MINUTES) <= WINDOW_TOLERANCE_MINUTES) return 'session'
  if (Math.abs(minutes - DAY_MINUTES) <= WINDOW_TOLERANCE_MINUTES) return 'daily'
  if (Math.abs(minutes - WEEK_MINUTES) <= WINDOW_TOLERANCE_MINUTES) return 'weekly'
  if (Math.abs(minutes - MONTH_MINUTES) <= WINDOW_TOLERANCE_MINUTES) return 'monthly'
  return null
}

// The schema's timestamps are Unix seconds (as active.endsAt is); a value already in milliseconds is
// taken as such rather than pushed tens of thousands of years out.
function unixMs(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  const ms = value > 1e12 ? value : value * 1000
  // A reset before the epoch or past the Date range is not a time to show; the field is dropped and
  // the rest of the answer kept.
  return ms > 0 && ms <= MAX_DATE_MS ? ms : null
}

// A percentage the service gave outside 0..100 is a bad field, not a full or empty one.
function percent(value: number): number | null {
  return value >= 0 && value <= 100 ? value : null
}

// A window only where the service named its own length: without one, calling primary a 5-hour window
// would be Antumi's guess rather than TRAE's reading, so nothing is shown for it.
function windowOf(raw: unknown): UsageWindow | null {
  const parsed = Window.safeParse(raw)
  if (!parsed.success) return null
  const minutes = typeof parsed.data.windowDurationMins === 'number' && parsed.data.windowDurationMins > 0 ? Math.round(parsed.data.windowDurationMins) : null
  const kind = classifyWindow(minutes)
  const used = percent(parsed.data.usedPercent)
  if (kind === null || minutes === null || used === null) return null
  return {
    kind,
    model: null,
    usedPercent: used,
    windowMinutes: minutes,
    resetsAt: unixMs(parsed.data.resetsAt)
  }
}

// A wallet the service shaped as its schema says; a malformed one is no wallet, and the rest stands.
function creditsOf(raw: unknown): z.infer<typeof Credits> | null {
  return Credits.safeParse(raw).data ?? null
}

// What makes two snapshots the same reading: the mirror in rateLimitsByLimitId repeats the one in
// rateLimits, and both must not become two rows.
function fingerprint(snapshot: Snapshot): string {
  const window = (raw: unknown) => {
    const parsed = Window.safeParse(raw)
    return parsed.success ? [parsed.data.usedPercent, parsed.data.windowDurationMins ?? null, parsed.data.resetsAt ?? null] : null
  }
  const credits = creditsOf(snapshot.credits)
  return JSON.stringify([snapshot.limitId ?? null, snapshot.limitName ?? null, snapshot.planType ?? null, window(snapshot.primary), window(snapshot.secondary), credits ? [credits.balance ?? null, credits.hasCredits ?? null, credits.unlimited ?? null] : null])
}

function snapshotsOf(data: z.infer<typeof Response>): Snapshot[] {
  const seen = new Set<string>()
  return [data.rateLimits, ...Object.values(data.rateLimitsByLimitId ?? {})].flatMap((raw) => {
    const parsed = Snapshot.safeParse(raw)
    if (!parsed.success) return []
    const key = fingerprint(parsed.data)
    if (seen.has(key)) return []
    seen.add(key)
    return [parsed.data]
  })
}

function subscriptionOf(plan: z.infer<typeof PersonalPlan> | null | undefined): UsageSubscription | null {
  switch (plan?.type) {
    case 'active': {
      // A percentage outside 0..100 is dropped, leaving the subscription active without inventing one.
      const remaining = typeof plan.remainingPercent === 'number' ? percent(plan.remainingPercent) : null
      return { status: 'active', remainingPercent: remaining, endsAt: unixMs(plan.endsAt) }
    }
    case 'unlimited':
      return { status: 'unlimited', remainingPercent: null, endsAt: unixMs(plan.endsAt) }
    case 'noActiveSubscription':
      return { status: 'none', remainingPercent: null, endsAt: null }
    default:
      return null
  }
}

// A response as the reading Antumi shows: the metered windows, the plan's own name, and beside them
// the wallet and the subscription, each only where the service reported it.
export function parseTraeRateLimits(body: unknown): {
  windows: UsageWindow[]
  plan: string | null
  wallet?: UsageWallet
  subscription?: UsageSubscription
} {
  const parsed = Response.safeParse(body)
  if (!parsed.success) throw new UsageFetchError('request-failed', 'TRAE 的额度回答无法识别')
  const snapshots = snapshotsOf(parsed.data)
  if (snapshots.length === 0) throw new UsageFetchError('request-failed', 'TRAE 的额度回答无法识别')
  const windows: UsageWindow[] = []
  const seen = new Set<string>()
  snapshots.forEach((snapshot, index) => {
    // The first bucket is the account's own; another metered bucket is named so its rows can be told apart.
    const label = index === 0 ? null : snapshot.limitName?.trim() || snapshot.limitId?.trim() || null
    for (const found of [windowOf(snapshot.primary), windowOf(snapshot.secondary)]) {
      if (!found) continue
      const window = label ? { ...found, model: label } : found
      const key = `${window.kind}/${window.model ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      windows.push(window)
    }
  })
  const planType = snapshots.map((snapshot) => snapshot.planType?.trim()).find((each) => each && each !== 'unknown')
  const credits = snapshots.map((snapshot) => creditsOf(snapshot.credits)).find((each) => each !== null)
  const printed = credits?.balance?.trim() ?? ''
  // A missing balance is the service not saying; "0" is a balance of zero, and stays as it was sent.
  // Anything that is not a decimal (a percentage, say) is not a balance, so it is not shown as one,
  // and the digits are never parsed: the precision the service printed is what the user reads.
  const balance = BALANCE.test(printed) ? printed : null
  const wallet = credits && (credits.balance !== undefined || credits.hasCredits !== undefined || credits.unlimited !== undefined)
    ? { balance, hasCredits: credits.hasCredits ?? false, unlimited: credits.unlimited ?? false }
    : undefined
  const subscription = subscriptionOf(PersonalPlan.safeParse(parsed.data.personalPlan).data)
  return {
    windows,
    plan: planType ?? null,
    ...(wallet ? { wallet } : {}),
    ...(subscription ? { subscription } : {})
  }
}

// The app server as a transport: what Antumi writes into it, its stdout lines, and what it said on
// stderr if it stopped before answering.
export type AppServerIo = {
  send(line: string): void
  stdout: AsyncIterable<string | Uint8Array>
  stderr(): string
  // Resolves once the process has exited and its stdio has closed, so the last line is in.
  exited: Promise<void>
  // Stops the process and closes its pipes. Safe to call more than once.
  close(): Promise<void>
}

export type SpawnAppServer = (file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; cwd: string; windowsHide: boolean }) => AppServerIo

const delay = (ms: number): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms)
  timer.unref()
})

// The real process: an executable already resolved (a Windows shim read by launchFile), started
// without a shell, its stdin and stdout the protocol's two directions.
const spawnAppServer: SpawnAppServer = (file, args, options) => {
  const group = process.platform !== 'win32'
  const child = spawn(file, [...args], {
    env: options.env,
    cwd: options.cwd,
    windowsHide: options.windowsHide,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: group
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length >= MAX_STDERR) return
    stderr += chunk.slice(0, MAX_STDERR - stderr.length)
  })
  // A stream that fails (the command vanished between the lookup and the start) ends the read below.
  child.stdin.on('error', () => {})
  child.stdout.on('error', () => {})
  child.stderr.on('error', () => {})
  let settled = false
  let resolveExited!: () => void
  const exited = new Promise<void>((resolve) => { resolveExited = resolve })
  // `close`, not `exit`: it fires after the last stdout chunk, which is where the answer may be.
  const settle = () => {
    if (settled) return
    settled = true
    resolveExited()
  }
  child.once('close', settle)
  child.once('error', settle)
  let closing: Promise<void> | null = null
  // One cleanup on every path: a normal answer, a failure, or the timeout.
  const close = (): Promise<void> => closing ??= (async () => {
    try { child.stdin.end() } catch {}
    // The POSIX group can outlive its leader. On Windows only the spawned handle proves ownership.
    if (group && child.pid !== undefined) {
      try { process.kill(-child.pid, 'SIGKILL') } catch {}
    }
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL') } catch {}
    }
    // The close event is the end of the output; a descendant that kept a pipe open does not hold us.
    await Promise.race([exited, delay(KILL_WAIT_MS)])
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      try { stream.destroy() } catch {}
    }
  })()
  return {
    send: (line) => {
      if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(line + '\n')
    },
    stdout: child.stdout,
    stderr: () => stderr,
    exited,
    close
  }
}

function errorOf(frame: Frame): { code: number | null; message: string } | null {
  return frame.error ? { code: frame.error.code ?? null, message: frame.error.message ?? '' } : null
}

// Holds the handshake (initialize, initialized, account/rateLimits/read), answering only the request
// id Antumi asked with; notifications in between are the server's own. It reads stdout as UTF-8
// incrementally, so a character split across chunks survives, and caps one frame so a malformed
// answer cannot grow without bound. A run that never answers ends at the timeout, and readTraeUsage
// closes the process either way.
async function readFromAppServer(io: AppServerIo, method: 'account/read' | 'account/rateLimits/read', timeoutMs = TIMEOUT_MS): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TraeTimeout()), timeoutMs)
  })
  const read = (async (): Promise<unknown> => {
    io.send(JSON.stringify({ id: INIT_ID, method: 'initialize', params: { clientInfo: { name: 'antumi', version: '0.1.0' }, capabilities: { experimentalApi: true } } }))
    let initialized = false
    let unreadableStore = false
    let buffer = ''
    const decoder = new StringDecoder('utf8')
    // null: not Antumi's answer; an object carrying the result otherwise.
    const consume = (line: string): { value: unknown } | null => {
      let frame: Frame
      try { frame = Frame.parse(JSON.parse(line)) } catch { return null }
      // A request of the server's own (an id and a method) is none of Antumi's answers.
      if (frame.method !== undefined) return null
      if (!initialized) {
        if (frame.id !== INIT_ID) return null
        const failure = errorOf(frame)
        if (failure) {
          if (failure.code === METHOD_NOT_FOUND || UNSUPPORTED.test(failure.message)) throw new TraeUnsupported()
          if (AUTH_REQUIRED.test(failure.message)) throw new TraeSignedOut()
          throw new Error(`initialize failed${failure.code !== null ? ` (${failure.code})` : ''}`)
        }
        // This build reports account:null even with a valid encrypted sign-in.
        if (method === 'account/read') {
          const server = z.object({ userAgent: z.string() }).safeParse(frame.result)
          unreadableStore = server.data?.userAgent.startsWith('antumi/0.221.0 (Windows ') === true && process.arch === 'x64'
        }
        initialized = true
        io.send(JSON.stringify({ method: 'initialized' }))
        io.send(JSON.stringify({ id: READ_ID, method, params: method === 'account/read' ? { refreshToken: false } : null }))
        return null
      }
      if (frame.id !== READ_ID) return null
      const failure = errorOf(frame)
      if (failure) {
        if (failure.code === METHOD_NOT_FOUND || UNSUPPORTED.test(failure.message)) throw new TraeUnsupported()
        if (AUTH_REQUIRED.test(failure.message)) throw new TraeSignedOut()
        throw new Error(`${method} failed${failure.code !== null ? ` (${failure.code})` : ''}`)
      }
      if (unreadableStore && TraeAccountResult.safeParse(frame.result).data?.account === null) throw new TraeUnsupported()
      return { value: frame.result }
    }
    try {
      for await (const chunk of io.stdout) {
        buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
        let end: number
        while ((end = buffer.indexOf('\n')) >= 0) {
          if (end > MAX_FRAME) throw new TraeFrameTooLarge()
          const line = buffer.slice(0, end).trim()
          buffer = buffer.slice(end + 1)
          if (!line) continue
          const answer = consume(line)
          if (answer) return answer.value
        }
        // Lines were taken out above; what is left is one unfinished frame.
        if (buffer.length > MAX_FRAME) throw new TraeFrameTooLarge()
      }
      buffer += decoder.end()
      // A server can close right after its answer without a last newline.
      const last = buffer.trim()
      if (last) {
        const answer = consume(last)
        if (answer) return answer.value
      }
    } catch (error) {
      if (error instanceof TraeUnsupported || error instanceof TraeSignedOut || error instanceof TraeFrameTooLarge) throw error
      throw new TraeExited()
    }
    await io.exited
    const stderr = io.stderr()
    if (UNSUPPORTED.test(stderr)) throw new TraeUnsupported()
    throw new TraeExited()
  })()
  try {
    return await Promise.race([read, timeout])
  } finally {
    if (timer) clearTimeout(timer)
    // The losing side of the race must not surface as an unhandled rejection.
    read.catch(() => {})
  }
}

export type TraeUsageDeps = {
  // Resolved in the tests; otherwise the CLI on PATH.
  command?: string
  // What the command is started with; the app server's own arguments unless a test runs a stand-in.
  args?: readonly string[]
  spawn?: SpawnAppServer
  timeoutMs?: number
}

// The CLI's own account: the folder it was signed in to (TRAE_HOME), and the site's two variables
// where it has a saved site. A saved site clears the other site's inherited values first; the
// user's own folder keeps the environment it was started with. Never its credentials.
function queryEnv(home: string | undefined, site: string | null): NodeJS.ProcessEnv {
  const siteEnv = traeSiteEnv(site)
  return buildActiveAgentChildEnv('trae', { ...(home ? { TRAE_HOME: home } : {}), ...siteEnv.env }, siteEnv.unsetEnv)
}

const TraeAccountResult = z.object({
  account: z.object({ type: z.literal('trae'), userId: z.string().min(1), email: z.string().nullish() }).nullable()
})

export async function readTraeAccount(home?: string, deps: TraeUsageDeps = {}) {
  await refreshActiveAgentProxy()
  const launch = planLaunch(deps.command ?? 'traecli', [...TRAE_SECRET_STORAGE, 'app-server', '--stdio'], os.tmpdir(), queryEnv(home, null))
  const io = (deps.spawn ?? spawnAppServer)(launch.file, launch.args, { env: launch.env, cwd: os.tmpdir(), windowsHide: true })
  try {
    return TraeAccountResult.parse(await readFromAppServer(io, 'account/read', deps.timeoutMs)).account
  } finally {
    await io.close()
  }
}

export async function readTraeUsage(home?: string, account?: UsageAccountContext, deps: TraeUsageDeps = {}): Promise<UsageReading> {
  // A signed-out account needs no process. The store's answer can lag a sign-in it has not checked
  // yet, so its own folder's sign-in file gets the last word.
  const storage = await traeStorageArgs(home)
  if (account?.signedIn === false && !storage.length && !(await legacyIdentity(home)).signedIn) return { signedIn: false }
  await refreshActiveAgentProxy()
  let launch: ReturnType<typeof planLaunch>
  try {
    launch = planLaunch(deps.command ?? 'traecli', deps.args ?? [...storage, 'app-server', '--stdio'], os.tmpdir(), queryEnv(home, account?.site ?? null))
  } catch {
    throw new UsageFetchError('request-failed', '未找到 TRAE CLI，无法读取额度')
  }
  const io = (deps.spawn ?? spawnAppServer)(launch.file, launch.args, { env: launch.env, cwd: os.tmpdir(), windowsHide: true })
  try {
    const result = await readFromAppServer(io, 'account/rateLimits/read', deps.timeoutMs)
    return { signedIn: true, ...parseTraeRateLimits(result) }
  } catch (error) {
    if (error instanceof TraeSignedOut) return { signedIn: false }
    // An older CLI (or one without the method) says nothing about quota, which is no error to show.
    if (error instanceof TraeUnsupported) return { signedIn: true, windows: [], plan: null }
    if (error instanceof TraeTimeout) throw new UsageFetchError('request-failed', `TRAE CLI 没有在 ${Math.max(1, Math.round((deps.timeoutMs ?? TIMEOUT_MS) / 1000))} 秒内回答额度查询`)
    if (error instanceof UsageFetchError) throw error
    throw new UsageFetchError('request-failed', error instanceof Error ? error.message : String(error))
  } finally {
    await io.close()
  }
}
