import { execFileAsync } from '../../hidden-exec'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

// Hermes 0.23's `acp` is a client: it starts a gateway detached on its private home, and that gateway idles
// out on its own after ten minutes. Antumi removes the home when a conversation goes, so the gateway is
// stopped first -- one left running keeps serving on the key it started on.
//
// Only a gateway whose identity proves out is signalled. The record in the home names a PID, the moment it
// was born, the home it ran on and the argv it was started with; the live process has to agree on all of
// them. Hermes' own owner probe refuses on the same doubt, and so does this: a signal sent on a guess lands
// on an unknown process, on the user's own home at worst.
const TERM_GRACE_MS = 3_000
const FORCE_GRACE_MS = 2_000
const POLL_MS = 100
// The budget one probe may take. The slowest a cold host answers is PowerShell, which has to start before it
// can read the process table, and a probe that runs out of time reads as no answer at all -- a gateway that
// then keeps serving on the key it was started on.
const PROBE_TIMEOUT_MS = 10_000
const KIND = 'hermes-gateway'
// How far a live clock may sit from a recorded one and still be that record's. /proc counts ticks and a process
// table counts centiseconds, and 200 of either is two seconds: a PID comes back to another process essentially
// never that close to the original's birth, and a clock read off a table renders whole ones. Hermes' own drift
// tolerance is the same 200.
const START_TIME_TOLERANCE = 200

// What a stop may do to a process, and what it may read of one. Injected so the identity chain is walked
// without a gateway to walk it on.
export type GatewayProcessOps = {
  alive(pid: number): boolean
  startTime(pid: number): Promise<number | null>
  commandLine(pid: number): Promise<string | null>
  terminate(pid: number, force: boolean): Promise<void>
  sleep(ms: number): Promise<void>
}

// `absent`: this home runs no gateway Antumi can prove, so its files are the conversation's own.
// `stopped`: the gateway is gone. `kept`: it is still running, so the home must stay.
export type StopOutcome = 'absent' | 'stopped' | 'kept'

// What a record in the home claims about the process it names.
type GatewayRecord = { pid: number; started: number; home: string; kind: unknown; argv: readonly string[] }

// What a signal bought: it went, the process was already gone, or it was refused and the process is another's.
type Sent = 'sent' | 'gone' | 'refused'

const warn = (action: string, error: unknown): void => {
  console.error(`[antumi-core] hermes gateway ${action} failed: ${error instanceof Error ? error.message : String(error)}`)
}

const code = (error: unknown): string => (error instanceof Error && 'code' in error ? String(error.code) : '')

// The home a record names, resolved the way the live one is: a symlinked or abbreviated path is the same
// home, and a path this cannot resolve names no home at all.
const canonical = async (home: string): Promise<string> => {
  const real = await realpath(home).catch(() => null)
  const resolved = real ?? path.resolve(home)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

// What a Windows process table answers, in the one way it answers: CIM through PowerShell. A process this cannot
// see -- another user's, or one across the elevation boundary -- reads as an empty field rather than an error,
// and an empty field is no answer at all.
const windowsTable = async (pid: number, expression: string): Promise<string> =>
  execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { ${expression} }`], { timeout: PROBE_TIMEOUT_MS })
    .then(({ stdout }) => stdout.trim(), () => '')

// `ps` writes a date the way its locale asks, and a month another language spells is one no clock reads back: on a
// host set to Chinese it writes `三 12月/ 9`, which parses as nothing at all, and a reading that comes back as
// nothing is a gateway this cannot tell apart -- one left running on the key it was started with. So every
// reading is asked for in the one spelling the parse below reads.
const PS_ENV = { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' }

// The moment a `ps` rendering names, or nothing. ps writes a whole second, so a clock read off it cannot tell two
// processes born in the same one apart, and the reading is put on the scale a record's `start_time` is written in:
// a hundredth of the epoch, which is the unit Hermes' own process table answers in.
export function startFromTable(rendered: string): number | null {
  const born = Date.parse(rendered.trim().replace(/\s+/g, ' '))
  return Number.isFinite(born) ? Math.round(born / 10) : null
}

// A field off the process table of one PID, in the one locale the table is asked to answer in. A table that will
// not answer -- a command it does not know, a process it cannot see -- reads as an empty field, and an empty
// field is no answer at all rather than an empty one.
const table = async (pid: number, field: string): Promise<string> =>
  execFileAsync('ps', ['-p', String(pid), '-o', `${field}=`], { timeout: PROBE_TIMEOUT_MS, env: PS_ENV })
    .then(({ stdout }) => stdout.trim(), () => '')

// The moment a process was born on, in the units its platform reads it in: /proc's tick count where there is one,
// and the platform's process table where there is not -- a rendered second on the mac, a millisecond on Windows.
// Hermes reads the same sources and never mixes two on one host.
async function clock(ops: GatewayProcessOps, pid: number): Promise<number | null> {
  if (process.platform === 'linux') {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')
    // The command name is parenthesised and may itself hold spaces, so the fields after it are counted from
    // the last ')' rather than from the front of the line.
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/)[19])
    return Number.isInteger(ticks) ? ticks : null
  }
  if (process.platform === 'win32') {
    const field = await windowsTable(pid, '[DateTimeOffset]::new($p.CreationDate).ToUnixTimeMilliseconds()')
    const born = field === '' ? Number.NaN : Number(field)
    return Number.isInteger(born) ? Math.round(born / 10) : null
  }
  return startFromTable(await table(pid, 'lstart'))
}

// A gateway's own command line, and nothing that merely carries the word: `hermes acp` and
// `hermes gateway status` are clients of a gateway, and a loose substring match would name them its owner.
// Windows paths and quoted argv arrive with either separator, so both are read back as one token.
export function looksLikeHermesGateway(command: string): boolean {
  const tokens = command
    .split(/\s+/)
    .filter((token) => token !== '')
    .map((token) => token.replace(/^["']+|["']+$/g, '').replace(/\\/g, '/').toLowerCase())
  const names = tokens.map((token) => token.slice(token.lastIndexOf('/') + 1))
  // A gateway-dedicated entrypoint carries no subcommand to inspect, and is the gateway however it is
  // spelled: the script, its module name, or one of the packaged runners that share the CLI's home.
  if (tokens.some((token) => token === 'gateway/run.py' || token.endsWith('/gateway/run.py'))) return true
  if (tokens.some((token, index) => token === '-m' && tokens[index + 1] === 'gateway.run')) return true
  if (names.some((name) => name === 'desktop-gateway.py' || name === 'hermes-gateway' || name === 'hermes-gateway.exe')) return true
  // Anything else has to be the CLI itself before its subcommand counts, and the CLI is the same program however
  // it is spelled: an executable named hermes, its module, or the script an install runs. A record's own argv is
  // read this way, and there it arrives as a path to the script rather than as a name.
  const cli = names.includes('hermes') || names.includes('hermes.exe')
    || tokens.some((token) => token === 'hermes_cli.main' || token.endsWith('hermes_cli/main.py'))
  if (!cli) return false
  // A flag's operand may itself read as the subcommand (`hermes -p run`), so it is dropped with its flag
  // before the subcommand is read.
  const rest = tokens.filter((token, index) => token !== '--profile' && token !== '-p'
    && !token.startsWith('--profile=') && !token.startsWith('-p=')
    && !(index > 0 && (tokens[index - 1] === '--profile' || tokens[index - 1] === '-p')))
  const at = rest.indexOf('gateway')
  if (at === -1) return false
  const action = rest.slice(at + 1)
  if (action.some((token) => token === '-h' || token === '--help')) return false
  // A bare `gateway` runs it, and so do `run` and `restart` -- the last being the same runtime a manual restart
  // runs in-process, which Hermes' own runtime matcher counts. What is neither, such as `status`, is a client.
  const subcommand = action.find((token) => !token.startsWith('-'))
  return subcommand === undefined || subcommand === 'run' || subcommand === 'restart'
}

// Whether the moment a record names and the moment a live process shows are one instant. Where /proc counts the
// ticks both readings come off, only an exact match is a match. Where the clock comes off a process table the
// seconds it renders are whole ones and the host's clock has moved since the record was written, so a reading
// within a couple of seconds of the record's is that record's.
export function startTimesAgree(recorded: number, live: number, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux' ? recorded === live : Math.abs(recorded - live) <= START_TIME_TOLERANCE
}

// What the process at this PID is, on the clock alone: the one the record describes, a stranger that came back
// wearing its number, out of the way, or one this cannot tell apart. A PID that comes back is a different process
// wearing the same number, and the moment it was born is what tells them apart.
type Liveness = 'same' | 'reused' | 'gone' | 'unknown'

// Where a table that will not answer -- ps failing, an elevation boundary -- reads as no reading at all, and a
// process with no reading is neither proved gone nor proved there.
const liveness = async (record: GatewayRecord, ops: GatewayProcessOps): Promise<Liveness> => {
  if (!ops.alive(record.pid)) return 'gone'
  const live = await ops.startTime(record.pid)
  if (live === null) return 'unknown'
  return startTimesAgree(record.started, live) ? 'same' : 'reused'
}

// Whether the record and the live process are one and the same gateway, and what to make of a count no reading
// can answer.
type Ownership = 'same' | 'other' | 'unknown'

// Whether the record and the live process agree on being this home's gateway, on every count Hermes' own owner
// probe insists on. A count that proves they are not the same is a reason to leave the process alone; a count that
// will not answer names neither one gateway nor the other, and that is no verdict rather than a verdict against.
const ownership = async (record: GatewayRecord, home: string, ops: GatewayProcessOps): Promise<Ownership> => {
  // A record naming another home describes a gateway this stop has no business touching, whatever the PID is.
  if ((await canonical(record.home)) !== (await canonical(home))) return 'other'
  const state = await liveness(record, ops)
  // A clock that has stopped answering rules out nothing: the process it would have told apart may still be
  // standing in this home, and a home is removed only once that process is proved gone or another's.
  if (state === 'unknown') return 'unknown'
  if (state !== 'same') return 'other'
  const command = await ops.commandLine(record.pid)
  if (command !== null) return looksLikeHermesGateway(command) ? 'same' : 'other'
  // Where the process table will not answer -- a Windows service across the elevation boundary -- the record's
  // own word is all there is, so its kind and its argv have to name a gateway on their own.
  return record.kind === KIND && record.argv.length > 0 && looksLikeHermesGateway(record.argv.join(' ')) ? 'same' : 'other'
}

// Whether the process this stop came for is out of the way, or what holds its PID is no longer that process. An
// unreadable clock waits it out rather than reading as an exit: the process may still be standing in the home,
// and the home goes only on the proof that it is not.
const gone = async (record: GatewayRecord, graceMs: number, pollMs: number, ops: GatewayProcessOps): Promise<boolean> => {
  const deadline = Date.now() + graceMs
  for (;;) {
    const state = await liveness(record, ops)
    if (state === 'gone' || state === 'reused') return true
    if (Date.now() >= deadline) return false
    await ops.sleep(pollMs)
  }
}

const send = async (record: GatewayRecord, force: boolean, ops: GatewayProcessOps): Promise<Sent> => {
  try {
    await ops.terminate(record.pid, force)
    return 'sent'
  } catch (error) {
    // A process that is already gone is gone. One this cannot signal is another's, and stays that way.
    if (code(error) === 'ESRCH') return 'gone'
    if (code(error) === 'EPERM') return 'refused'
    // Anything else is no verdict: the process may well still be standing.
    warn(force ? 'force' : 'term', error)
    return 'sent'
  }
}

// Whether what a file holds is a record with fields to read: a JSON object, and not a bare PID's number or a list.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// A record set aside is said out loud, by the file it came from. A record that names no PID, no moment, or no home
// describes nothing this may act on, and silence would read as a home that runs no gateway at all.
const setAside = (name: string, what: string): null => {
  console.error(`[antumi-core] leaving ${name} aside: ${what}`)
  return null
}

// A record this stop has an answer for, and whether the process behind it can be told apart at all.
type Claim = { record: GatewayRecord; uncertain: boolean }

// The record and whether its process can be told apart at all. A record proved to name another process or
// another home describes no gateway this may touch, and the next record is read instead.
async function owner(name: string, home: string, ops: GatewayProcessOps): Promise<Claim | null> {
  const text = await readFile(path.join(home, name), 'utf8').catch(() => null)
  if (text === null) return null
  // Hermes reads a bare integer where it expects its record, as the PID alone.
  let found: unknown
  try {
    found = JSON.parse(text)
  } catch {
    const bare = Number(text.trim())
    found = text.trim() !== '' && Number.isInteger(bare) ? bare : null
  }
  if (typeof found === 'number') found = { pid: found }
  if (!isRecord(found)) return setAside(name, 'it is not a record')
  const pid = typeof found.pid === 'number' ? found.pid : Number(found.pid)
  const started = found.start_time
  const listed = found.hermes_home
  const argv = Array.isArray(found.argv) ? found.argv.filter((part): part is string => typeof part === 'string') : []
  // A record that names no PID, no moment, or no home describes nothing this may act on, and one set aside is said
  // out loud rather than read as a home that runs no gateway.
  if (!Number.isInteger(pid) || pid <= 0) return setAside(name, 'it names no PID')
  if (typeof started !== 'number' || !Number.isInteger(started)) return setAside(name, 'it names no start time')
  if (typeof listed !== 'string' || listed === '') return setAside(name, 'it names no home')
  const record: GatewayRecord = { pid, started, home: listed, kind: found.kind, argv }
  const state = await ownership(record, home, ops)
  // A clock that will not answer proves neither that this is the gateway nor that it is another process, so the
  // home stays and the PID is not signalled as it may still be serving on the key it started with.
  if (state === 'unknown') return { record, uncertain: true }
  if (state === 'same') return { record, uncertain: false }
  // The record is there and the process it names is not its own, so the home stays the conversation's: saying
  // so by the file it came from keeps a stale record from reading as a gateway that was never there.
  console.error(`[antumi-core] leaving Hermes gateway PID ${pid} alone: ${name} does not match the live process`)
  return null
}

// A stop that gave up on a process: it is still standing, and its home is still under it, so the home stays and
// the log names the PID that is holding it.
const kept = (record: GatewayRecord): StopOutcome => {
  console.error(`[antumi-core] Hermes gateway PID ${record.pid} did not stop; keeping its private home`)
  return 'kept'
}

// A stop that had nothing to go on: the clock a PID needs to be told apart stopped answering, so the process behind
// it may still be serving on the key it started with. Guessing either way is out, so the home stays.
const unreadable = (record: GatewayRecord): StopOutcome => {
  console.error(`[antumi-core] Hermes gateway PID ${record.pid} is still there but cannot be told apart; keeping its private home`)
  return 'kept'
}

// Term, then force, each with its own grace. A gateway that survives its second signal is left alone rather
// than fought: the caller keeps the home, so nothing is pulled out from under a process still running in it.
async function settle(record: GatewayRecord, grace: { term: number; force: number; poll: number }, ops: GatewayProcessOps): Promise<StopOutcome> {
  const term = await send(record, false, ops)
  // A signal this cannot send is a process this cannot stop: it is another's, and its home stays.
  if (term === 'refused') return kept(record)
  // A process that was already gone before the signal landed was never one to stop.
  if (term === 'gone') return 'absent'
  if (await gone(record, grace.term, grace.poll, ops)) return 'stopped'
  // What holds the number after the first signal is the record's process, a stranger that came back wearing it,
  // or one the clock will not name. Only the first two are reasons to signal again: the last would land on a
  // process no reading has proved, and the home goes only once that process is proved gone.
  const state = await liveness(record, ops)
  if (state === 'gone' || state === 'reused') return 'stopped'
  if (state === 'unknown') return unreadable(record)
  if ((await send(record, true, ops)) === 'refused') return kept(record)
  return (await gone(record, grace.force, grace.poll, ops)) ? 'stopped' : kept(record)
}

export async function stopPrivateGateway(home: string, options: { ops?: GatewayProcessOps; termGraceMs?: number; killGraceMs?: number; pollMs?: number } = {}): Promise<StopOutcome> {
  const ops = options.ops ?? system
  const grace = { term: options.termGraceMs ?? TERM_GRACE_MS, force: options.killGraceMs ?? FORCE_GRACE_MS, poll: options.pollMs ?? POLL_MS }
  for (const name of ['gateway.pid', 'gateway.lock']) {
    const claim = await owner(name, home, ops)
    if (claim === null) continue
    // A record whose process cannot be told apart is no record of a gateway that is gone, so the next record is
    // not read and the home stays: nothing here is a proof the process is out of the way.
    if (claim.uncertain) return unreadable(claim.record)
    return await settle(claim.record, grace, ops)
  }
  return 'absent'
}

// What the real process table answers, read the way each platform answers it.
const system: GatewayProcessOps = {
  alive: (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      // ESRCH is the only proof the process is gone. EPERM means it is alive and another's.
      return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
    }
  },
  startTime: (pid) => clock(system, pid),
  commandLine: async (pid) => {
    // /proc answers this in-process where it exists, and costs a fork+exec where it does not. An empty read is no
    // answer at all rather than an empty one -- a zombie, or a process across the elevation boundary -- and then
    // the argv a record wrote is what is left to go on.
    if (process.platform === 'linux') {
      const raw = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
      return raw.replace(/\0/g, ' ').trim() || null
    }
    if (process.platform === 'win32') {
      const line = await windowsTable(pid, '$p.CommandLine')
      return line === '' ? null : line
    }
    const line = await table(pid, 'command')
    return line === '' ? null : line
  },
  // The kernel takes a signal itself everywhere but Windows, where the only way to ask a process to leave is a
  // request taskkill makes and a line of text answers in an exit code rather than an errno: a signal it could
  // not send reaches send as any other failure, and the wait decides what came of it.
  terminate: async (pid, force) => {
    if (process.platform !== 'win32') {
      process.kill(pid, force ? 'SIGKILL' : 'SIGTERM')
      return
    }
    await execFileAsync('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { timeout: PROBE_TIMEOUT_MS })
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}
