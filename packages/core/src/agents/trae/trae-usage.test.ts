import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UsageFetchError, type UsageAccountContext } from '../../usage-source'
import { parseTraeRateLimits, readTraeAccount, readTraeUsage, type AppServerIo, type SpawnAppServer } from './trae-usage'

vi.mock('node:child_process', async (original) => {
  const childProcess = await original<typeof import('node:child_process')>()
  return {
    ...childProcess,
    execFile: vi.fn(childProcess.execFile).mockImplementation((file, ...args) => {
      // A regression must fail without starting a host process sweep.
      if (/^(?:taskkill|powershell)(?:\.exe)?$/i.test(path.basename(file))) {
        throw new Error('Unexpected process tree cleanup')
      }
      return childProcess.execFile(file, ...args)
    })
  }
})

// TRAE's app server answers in the shape its generated GetAccountRateLimitsResponse describes. The
// figures below are made up: the real account used to verify this has no credits to print.
const snapshot = (overrides: Record<string, unknown> = {}) => ({
  limitId: 'trae_personal',
  limitName: null,
  planType: 'free',
  primary: null,
  secondary: null,
  rateLimitReachedType: null,
  spendControl: null,
  credits: { hasCredits: true, unlimited: false, balance: '1234.5' },
  ...overrides
})
const response = (overrides: Record<string, unknown> = {}) => {
  const rateLimits = overrides.rateLimits ?? snapshot()
  return {
    personalPlan: { type: 'noActiveSubscription' },
    rateLimits,
    // The historical single-bucket view is mirrored as the same bucket, unless a test says otherwise.
    rateLimitsByLimitId: { trae_personal: rateLimits },
    ...overrides
  }
}

describe('parseTraeRateLimits', () => {
  it('reads the wallet and the subscription beside the windows, counting the mirrored bucket once', () => {
    expect(parseTraeRateLimits(response())).toEqual({
      windows: [],
      plan: 'free',
      wallet: { balance: '1234.5', hasCredits: true, unlimited: false },
      subscription: { status: 'none', remainingPercent: null, endsAt: null }
    })
  })

  it('does not turn the rateLimitsByLimitId mirror into a second set of rows', () => {
    const windows = {
      primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 },
      secondary: { usedPercent: 7, windowDurationMins: 10_080, resetsAt: 1_800_600_000 }
    }
    const reading = parseTraeRateLimits(response({
      rateLimits: snapshot(windows),
      rateLimitsByLimitId: { trae_personal: snapshot(windows) }
    }))
    expect(reading.windows).toEqual([
      { kind: 'session', model: null, usedPercent: 42, windowMinutes: 300, resetsAt: 1_800_000_000_000 },
      { kind: 'weekly', model: null, usedPercent: 7, windowMinutes: 10_080, resetsAt: 1_800_600_000_000 }
    ])
  })

  it('keeps a balance of zero apart from a balance the service left out', () => {
    const wallet = (credits: unknown) => parseTraeRateLimits(response({ rateLimits: snapshot({ credits }) })).wallet
    expect(wallet({ hasCredits: true, unlimited: false, balance: '0' })).toEqual({ balance: '0', hasCredits: true, unlimited: false })
    expect(wallet({ hasCredits: true, unlimited: false, balance: '' })).toEqual({ balance: null, hasCredits: true, unlimited: false })
    expect(wallet({ hasCredits: true, unlimited: false })).toEqual({ balance: null, hasCredits: true, unlimited: false })
    expect(wallet({ hasCredits: false, unlimited: false })).toEqual({ balance: null, hasCredits: false, unlimited: false })
    expect(wallet({ hasCredits: true, unlimited: true, balance: null })).toEqual({ balance: null, hasCredits: true, unlimited: true })
    expect(parseTraeRateLimits(response({ rateLimits: snapshot({ credits: null }) })).wallet).toBeUndefined()
  })

  it('shows a balance the service printed as it printed it, and no percentage or exponent in its place', () => {
    const wallet = (balance: string) => parseTraeRateLimits(response({ rateLimits: snapshot({ credits: { hasCredits: true, unlimited: false, balance } }) })).wallet
    // The precision is the service's: the digits are never parsed, so trailing zeros survive.
    expect(wallet('0012.3400')).toEqual({ balance: '0012.3400', hasCredits: true, unlimited: false })
    expect(wallet(' 0 ')).toEqual({ balance: '0', hasCredits: true, unlimited: false })
    // A percentage is a reading of something else, not this balance.
    expect(wallet('12%')).toEqual({ balance: null, hasCredits: true, unlimited: false })
    expect(wallet('1e3')).toEqual({ balance: null, hasCredits: true, unlimited: false })
    expect(wallet('$3')).toEqual({ balance: null, hasCredits: true, unlimited: false })
  })

  it('reports an active plan’s remaining percentage and end, and the plans that have neither', () => {
    const plan = (personalPlan: unknown) => parseTraeRateLimits(response({ personalPlan })).subscription
    expect(plan({ type: 'active', remainingPercent: 37, endsAt: 1_800_000_000 })).toEqual({ status: 'active', remainingPercent: 37, endsAt: 1_800_000_000_000 })
    expect(plan({ type: 'active', remainingPercent: null, endsAt: null })).toEqual({ status: 'active', remainingPercent: null, endsAt: null })
    expect(plan({ type: 'unlimited', endsAt: 1_800_000_000 })).toEqual({ status: 'unlimited', remainingPercent: null, endsAt: 1_800_000_000_000 })
    expect(plan({ type: 'noActiveSubscription' })).toEqual({ status: 'none', remainingPercent: null, endsAt: null })
    expect(plan({ type: 'somethingNew' })).toBeUndefined()
    expect(plan(null)).toBeUndefined()
  })

  it('reads a window only by its own duration, dropping a percentage outside the range', () => {
    const windows = (primary: unknown) => parseTraeRateLimits(response({ rateLimits: snapshot({ primary }) })).windows
    // Out of range is a bad field, not a full or empty one: the window is not shown.
    expect(windows({ usedPercent: 140, windowDurationMins: 1_440, resetsAt: 1_800_000_000 })).toEqual([])
    expect(windows({ usedPercent: -5, windowDurationMins: 43_200, resetsAt: null })).toEqual([])
    expect(windows({ usedPercent: 10, windowDurationMins: 300, resetsAt: 1_800_000_000 })).toEqual([
      { kind: 'session', model: null, usedPercent: 10, windowMinutes: 300, resetsAt: 1_800_000_000_000 }
    ])
    // A release a minute off its nominal length still names the same period.
    expect(windows({ usedPercent: 10, windowDurationMins: 301, resetsAt: null })[0]?.kind).toBe('session')
    // No duration is no window: what period it would be is not something the response says.
    expect(windows({ usedPercent: 10, windowDurationMins: null, resetsAt: null })).toEqual([])
    expect(windows({ usedPercent: 10, windowDurationMins: 120, resetsAt: null })).toEqual([])
    expect(windows({ usedPercent: '10', windowDurationMins: 300 })).toEqual([])
  })

  it('drops a date outside the Date range but keeps the same window and answer', () => {
    const windows = (primary: unknown) => parseTraeRateLimits(response({ rateLimits: snapshot({ primary }) })).windows
    expect(windows({ usedPercent: 10, windowDurationMins: 300, resetsAt: -1 })).toEqual([
      { kind: 'session', model: null, usedPercent: 10, windowMinutes: 300, resetsAt: null }
    ])
    expect(windows({ usedPercent: 10, windowDurationMins: 300, resetsAt: 1e20 })).toEqual([
      { kind: 'session', model: null, usedPercent: 10, windowMinutes: 300, resetsAt: null }
    ])
    const reading = parseTraeRateLimits(response({
      personalPlan: { type: 'active', remainingPercent: 140, endsAt: -5 },
      rateLimits: snapshot({ primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 1_800_000_000 } })
    }))
    // The bad subscription fields go; the subscription and the window that were readable stay.
    expect(reading.subscription).toEqual({ status: 'active', remainingPercent: null, endsAt: null })
    expect(reading.windows).toEqual([{ kind: 'session', model: null, usedPercent: 30, windowMinutes: 300, resetsAt: 1_800_000_000_000 }])
    expect(reading.plan).toBe('free')
    expect(reading.wallet).toEqual({ balance: '1234.5', hasCredits: true, unlimited: false })
  })

  it('drops a field of the wrong type but keeps the same answer’s windows and plan', () => {
    const reading = parseTraeRateLimits(response({
      personalPlan: { type: 'active', remainingPercent: '42', endsAt: 1_800_000_000 },
      rateLimits: snapshot({
        primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        credits: { hasCredits: true, unlimited: false, balance: 1234.5 }
      }),
      // No valid mirror to stand in for the malformed wallet.
      rateLimitsByLimitId: {}
    }))
    expect(reading.subscription).toBeUndefined()
    expect(reading.wallet).toBeUndefined()
    expect(reading.windows).toEqual([{ kind: 'session', model: null, usedPercent: 30, windowMinutes: 300, resetsAt: 1_800_000_000_000 }])
    expect(reading.plan).toBe('free')
    // A bucket the service shaped wrongly is skipped; the other buckets still read.
    expect(parseTraeRateLimits({
      personalPlan: null,
      rateLimits: snapshot(),
      rateLimitsByLimitId: { broken: 'not a bucket' }
    }).plan).toBe('free')
  })

  it('reads the desensitized 0.219.0 answer with a subscription and both windows', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/trae-rate-limits.json', import.meta.url), 'utf8'))
    expect(parseTraeRateLimits(fixture)).toEqual({
      windows: [
        { kind: 'session', model: null, usedPercent: 12, windowMinutes: 300, resetsAt: 1_800_000_000_000 },
        { kind: 'weekly', model: null, usedPercent: 7, windowMinutes: 10_080, resetsAt: 1_800_600_000_000 }
      ],
      plan: 'pro',
      wallet: { balance: '1234.567890', hasCredits: true, unlimited: false },
      subscription: { status: 'active', remainingPercent: 42.5, endsAt: 1_800_000_000_000 }
    })
  })

  it('names another metered bucket so its rows are told apart', () => {
    const reading = parseTraeRateLimits(response({
      rateLimits: snapshot({ primary: null, secondary: null }),
      rateLimitsByLimitId: {
        trae_personal: snapshot(),
        workspace: snapshot({ limitId: 'workspace', limitName: 'Workspace', credits: null, primary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: null } })
      }
    }))
    expect(reading.windows).toEqual([{ kind: 'weekly', model: 'Workspace', usedPercent: 20, windowMinutes: 10_080, resetsAt: null }])
  })

  it('refuses an answer it cannot recognise', () => {
    expect(() => parseTraeRateLimits({})).toThrow(UsageFetchError)
    expect(() => parseTraeRateLimits('nope')).toThrow(UsageFetchError)
  })
})

// A stand-in for the child process: writes are recorded and answered from the test's handler, stdout
// is the chunks it pushes (text or bytes), and closing ends it. close is idempotent, as the real one.
class FakeServer {
  readonly writes: string[] = []
  stderrText = ''
  closeCount = 0
  onWrite: (line: string) => void = () => {}
  readonly io: AppServerIo
  private readonly chunks: Array<string | Uint8Array> = []
  private readonly waiting: Array<(result: IteratorResult<string | Uint8Array>) => void> = []
  private ended = false
  private closed: Promise<void> | null = null
  private readonly exit: () => void
  readonly exited: Promise<void>

  constructor() {
    let resolveExit!: () => void
    this.exited = new Promise<void>((resolve) => { resolveExit = resolve })
    this.exit = resolveExit
    this.io = {
      send: (line) => {
        this.writes.push(line)
        this.onWrite(line)
      },
      stdout: { [Symbol.asyncIterator]: () => ({ next: () => this.next() }) },
      stderr: () => this.stderrText,
      exited: this.exited,
      close: () => this.closed ??= (async () => {
        this.closeCount++
        this.end()
      })()
    }
  }

  push(chunk: string | Buffer): void {
    const waiter = this.waiting.shift()
    if (waiter) waiter({ value: chunk, done: false })
    else this.chunks.push(chunk)
  }

  frame(frame: unknown): void {
    this.push(`${JSON.stringify(frame)}\n`)
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    this.exit()
    for (const waiter of this.waiting.splice(0)) waiter({ value: undefined, done: true })
  }

  private next(): Promise<IteratorResult<string | Uint8Array>> {
    const chunk = this.chunks.shift()
    if (chunk !== undefined) return Promise.resolve({ value: chunk, done: false })
    if (this.ended) return Promise.resolve({ value: undefined, done: true })
    return new Promise((resolve) => this.waiting.push(resolve))
  }
}

const body = response()
const account: UsageAccountContext = { id: 'work', site: null, signedIn: true }

// A server that completes the handshake, answering `result` to the rate-limit read.
function answering(result: unknown = body): FakeServer {
  const server = new FakeServer()
  server.onWrite = (line) => {
    const frame = JSON.parse(line) as { id?: number; method?: string }
    if (frame.method === 'initialize') server.frame({ id: frame.id, result: { userAgent: 'traecli/0.219.0' } })
    else if (frame.method === 'account/rateLimits/read') server.frame({ id: frame.id, result })
  }
  return server
}

// Whether an environment has a variable, whatever case the platform stored it in.
const hasKey = (env: NodeJS.ProcessEnv, name: string) => Object.keys(env).some((key) => key.toUpperCase() === name)

describe('readTraeUsage over the app server', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-trae-usage-'))
    delete process.env.TRAECLI_LOGIN_URL
    delete process.env.TRAECLI_ACCOUNT_API_HOST
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('initializes, reads the account’s rate limits, and stops the process', async () => {
    const server = answering()
    // A server request and a notification in between are its own traffic, not answers to Antumi.
    server.push('{"id":99,"method":"account/updated","params":{}}\n')
    server.push('{"method":"configWarning","params":{}}\n')
    const reading = await readTraeUsage(undefined, account, { command: process.execPath, spawn: () => server.io })
    expect(reading).toEqual({
      signedIn: true,
      windows: [],
      plan: 'free',
      wallet: { balance: '1234.5', hasCredits: true, unlimited: false },
      subscription: { status: 'none', remainingPercent: null, endsAt: null }
    })
    const [initialize, initialized, read] = server.writes.map((line) => JSON.parse(line))
    expect(initialize).toMatchObject({ id: 0, method: 'initialize', params: { capabilities: { experimentalApi: true } } })
    expect(initialized).toEqual({ method: 'initialized' })
    expect(read).toMatchObject({ id: 1, method: 'account/rateLimits/read' })
    // One cleanup on the normal path.
    expect(server.closeCount).toBe(1)
  })

  it('is signed out when the CLI asks for a sign-in', async () => {
    const server = new FakeServer()
    server.onWrite = (line) => {
      const frame = JSON.parse(line) as { id?: number; method?: string }
      if (frame.method === 'initialize') server.frame({ id: frame.id, result: {} })
      else if (frame.method === 'account/rateLimits/read') server.frame({ id: frame.id, error: { code: -32600, message: 'TRAE CLI account authentication required to read rate limits' } })
    }
    expect(await readTraeUsage(undefined, account, { command: process.execPath, spawn: () => server.io })).toEqual({ signedIn: false })
    expect(server.closeCount).toBe(1)
  })

  it('takes an old CLI that has no such method as signed in with nothing to show', async () => {
    const unsupported = new FakeServer()
    unsupported.onWrite = (line) => {
      const frame = JSON.parse(line) as { id?: number; method?: string }
      if (frame.method === 'initialize') unsupported.frame({ id: frame.id, error: { code: -32601, message: 'method not found' } })
    }
    expect(await readTraeUsage(undefined, account, { command: process.execPath, spawn: () => unsupported.io })).toEqual({ signedIn: true, windows: [], plan: null })
    expect(unsupported.closeCount).toBe(1)

    const unrecognized = new FakeServer()
    unrecognized.onWrite = (line) => {
      const frame = JSON.parse(line) as { method?: string }
      if (frame.method === 'initialize') {
        unrecognized.stderrText = "error: unrecognized subcommand 'app-server'"
        unrecognized.end()
      }
    }
    expect(await readTraeUsage(undefined, account, { command: process.execPath, spawn: () => unrecognized.io })).toEqual({ signedIn: true, windows: [], plan: null })
    expect(unrecognized.closeCount).toBe(1)
  })

  it('reports a process that stops before answering, and a malformed answer, as failures', async () => {
    const stopped = new FakeServer()
    stopped.onWrite = (line) => {
      if ((JSON.parse(line) as { method?: string }).method === 'initialize') stopped.end()
    }
    // What it said on stderr is not passed on: it can hold a token or a balance.
    stopped.stderrText = 'token=SECRET balance=999'
    const failure = await readTraeUsage(undefined, account, { command: process.execPath, spawn: () => stopped.io }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'request-failed' })
    expect((failure as Error).message).not.toMatch(/SECRET|999/)
    expect(stopped.closeCount).toBe(1)

    const malformed = answering({ personalPlan: null })
    await expect(readTraeUsage(undefined, account, { command: process.execPath, spawn: () => malformed.io })).rejects.toMatchObject({ code: 'request-failed' })
    expect(malformed.closeCount).toBe(1)
  })

  it('gives up at its timeout, closing the process once', async () => {
    const server = new FakeServer()
    const started = Date.now()
    await expect(readTraeUsage(undefined, account, { command: process.execPath, spawn: () => server.io, timeoutMs: 30 }))
      .rejects.toMatchObject({ code: 'request-failed' })
    expect(server.closeCount).toBe(1)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('fails a frame larger than it will hold rather than growing without bound', async () => {
    const server = answering()
    // One unterminated line past the cap, then the end: nothing is accumulated past the limit.
    server.push(`${'x'.repeat(1_100_000)}\n`)
    const failure = await readTraeUsage(undefined, account, { command: process.execPath, spawn: () => server.io }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'request-failed' })
    expect((failure as Error).message).toContain('过大')
    expect(server.closeCount).toBe(1)
  })

  it('reads a last answer that comes without a newline, and a character split across chunks', async () => {
    const server = new FakeServer()
    const answer = Buffer.from(`${JSON.stringify({ id: 1, result: response({ rateLimits: snapshot({ planType: '免费' }) }) })}`)
    const split = answer.indexOf(Buffer.from('免')) + 1
    server.onWrite = (line) => {
      const frame = JSON.parse(line) as { id?: number; method?: string }
      if (frame.method === 'initialize') server.frame({ id: frame.id, result: {} })
      else if (frame.method === 'account/rateLimits/read') {
        // A multi-byte character divided between two chunks, and no trailing newline before the end.
        server.push(answer.subarray(0, split))
        server.push(answer.subarray(split))
        server.end()
      }
    }
    expect(await readTraeUsage(undefined, account, { command: process.execPath, spawn: () => server.io })).toMatchObject({ signedIn: true, plan: '免费' })
    expect(server.closeCount).toBe(1)
  })

  it('skips the process for an account the store says is signed out and its own folder agrees', async () => {
    const spawn: SpawnAppServer = vi.fn(() => { throw new Error('must not start the CLI') })
    expect(await readTraeUsage(root, { id: 'default', site: null, signedIn: false }, { command: process.execPath, spawn })).toEqual({ signedIn: false })
    expect(spawn).not.toHaveBeenCalled()
  })

  it.skipIf(process.arch !== 'x64')('distinguishes a logout from a Windows build unable to open the store', async () => {
    const read = (version: string) => {
      const server = new FakeServer()
      server.frame({ id: 0, result: { userAgent: `antumi/${version} (Windows 10; x86_64)` } })
      server.frame({ id: 1, result: { account: null } })
      return readTraeAccount(root, { command: process.execPath, spawn: () => server.io })
    }
    await expect(read('0.219.0')).resolves.toBeNull()
    await expect(read('0.221.0')).rejects.toThrow()
  })

  it('asks for quota directly when an encrypted login appeared since the last account check', async () => {
    mkdirSync(path.join(root, 'cli', 'secrets'), { recursive: true })
    writeFileSync(path.join(root, 'cli', 'secrets', 'traecli_auth.age'), 'fixture')
    const server = answering()
    const spawn = vi.fn<SpawnAppServer>(() => server.io)
    expect(await readTraeUsage(root, { ...account, signedIn: false }, { command: process.execPath, spawn })).toMatchObject({ signedIn: true })
    expect(spawn).toHaveBeenCalledOnce()
    expect(spawn.mock.calls[0]?.[1]).toEqual(['-c', 'features.secret_auth_storage=true', 'app-server', '--stdio'])
  })

  it('starts the process when a sign-in the store has not checked is already in the folder', async () => {
    mkdirSync(path.join(root, 'cli'), { recursive: true })
    writeFileSync(path.join(root, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'fixture-token' } }))
    const server = answering()
    const spawn = vi.fn<SpawnAppServer>(() => server.io)
    expect(await readTraeUsage(root, { id: 'work', site: null, signedIn: false }, { command: process.execPath, spawn })).toMatchObject({ signedIn: true })
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('gives each account its own folder and site variables, so a saved site never inherits the parent’s', async () => {
    // The process Antumi was started from names the international site: a China slot must clear it,
    // an international slot sets its own, and the user's own folder keeps what it was given.
    process.env.TRAECLI_LOGIN_URL = 'https://www.trae.ai'
    process.env.TRAECLI_ACCOUNT_API_HOST = 'https://api-sg-central.trae.ai'
    const seen: Array<{ env: NodeJS.ProcessEnv; cwd: string }> = []
    const spawn: SpawnAppServer = (_file, _args, options) => {
      seen.push({ env: options.env, cwd: options.cwd })
      return answering().io
    }
    await readTraeUsage('/accounts/trae/a', { id: 'a', site: 'intl', signedIn: true }, { command: process.execPath, spawn })
    await readTraeUsage('/accounts/trae/b', { id: 'b', site: 'cn', signedIn: true }, { command: process.execPath, spawn })
    await readTraeUsage(undefined, { id: 'default', site: null, signedIn: true }, { command: process.execPath, spawn })
    expect(seen[0]?.env.TRAE_HOME).toBe('/accounts/trae/a')
    expect(seen[0]?.env.TRAECLI_LOGIN_URL).toBe('https://www.trae.ai')
    expect(seen[0]?.env.TRAECLI_ACCOUNT_API_HOST).toBe('https://api-sg-central.trae.ai')
    expect(seen[1]?.env.TRAE_HOME).toBe('/accounts/trae/b')
    // The China slot falls back to the CLI's own default, not the parent's international values.
    expect(hasKey(seen[1]?.env ?? {}, 'TRAECLI_LOGIN_URL')).toBe(false)
    expect(hasKey(seen[1]?.env ?? {}, 'TRAECLI_ACCOUNT_API_HOST')).toBe(false)
    expect(seen[2]?.env.TRAE_HOME).toBeUndefined()
    expect(seen[2]?.env.TRAECLI_LOGIN_URL).toBe('https://www.trae.ai')
    expect(seen[2]?.env.TRAECLI_ACCOUNT_API_HOST).toBe('https://api-sg-central.trae.ai')
    expect(seen[0]?.env.TRAE_HOME).not.toBe(seen[1]?.env.TRAE_HOME)
    expect(seen[0]?.cwd).toBe(seen[1]?.cwd)
  })

  it.skipIf(process.platform !== 'win32')('clears a parent site variable whatever case the platform stored it in', async () => {
    vi.stubEnv('TraeCli_Login_Url', 'https://www.trae.ai')
    const seen: NodeJS.ProcessEnv[] = []
    const spawn: SpawnAppServer = (_file, _args, options) => {
      seen.push(options.env)
      return answering().io
    }
    await readTraeUsage('/accounts/trae/b', { id: 'b', site: 'cn', signedIn: true }, { command: process.execPath, spawn })
    expect(hasKey(seen[0] ?? {}, 'TRAECLI_LOGIN_URL')).toBe(false)
  })

  it('speaks JSONL to a real separate process, taking its last line without a newline', async () => {
    vi.mocked(execFile).mockClear()
    const script = path.join(root, 'server.js')
    writeFileSync(script, `
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    if (frame.method === 'initialize') process.stdout.write(JSON.stringify({ id: frame.id, result: {} }) + '\\n')
    else if (frame.method === 'account/rateLimits/read') {
      // No trailing newline: the close event still delivers the answer.
      process.stdout.write(JSON.stringify({ id: frame.id, result: ${JSON.stringify(body)} }), () => process.exit(0))
    }
  }
})
`)
    expect(await readTraeUsage(undefined, account, { command: process.execPath, args: [script] })).toMatchObject({
      signedIn: true,
      plan: 'free',
      wallet: { balance: '1234.5', hasCredits: true, unlimited: false }
    })
    expect(vi.mocked(execFile).mock.calls.map(([file]) => path.basename(file))).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(?:taskkill|powershell)(?:\.exe)?$/i)]))
  })

  it('stops a real process within the cleanup deadline when the answer never comes', async () => {
    const script = path.join(root, 'server.js')
    const pidFile = path.join(root, 'server.pid')
    writeFileSync(script, `
const { writeFileSync } = require('node:fs')
writeFileSync(process.argv[2], String(process.pid))
process.stdin.resume()
setTimeout(() => {}, 10_000)
`)
    const started = Date.now()
    await expect(readTraeUsage(undefined, account, { command: process.execPath, args: [script, pidFile], timeoutMs: 400 }))
      .rejects.toMatchObject({ code: 'request-failed' })
    expect(Date.now() - started).toBeLessThan(5_000)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
  })

  it.each([false, true])('handles descendants with an early-exiting root (intermediate parent: %s)', async (intermediate) => {
    const script = path.join(root, 'server.js')
    const branch = path.join(root, 'branch.js')
    writeFileSync(branch, `
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const leaf = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6_000)'], { detached: process.platform === 'win32', stdio: 'ignore' })
leaf.unref()
writeFileSync(process.argv[2], String(leaf.pid))
`)
    writeFileSync(script, `
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const mode = process.argv[2]
const pidFile = process.argv[3]
const branch = process.argv[4]
const start = () => {
process.stdin.setEncoding('utf8')
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    if (frame.method === 'initialize') process.stdout.write(JSON.stringify({ id: frame.id, result: {} }) + '\\n')
    if (frame.method !== 'account/rateLimits/read') continue
    if (mode === 'timeout') {
      continue
    } else if (mode === 'success') {
      process.stdout.write(JSON.stringify({ id: frame.id, result: ${JSON.stringify(body)} }) + '\\n')
    } else if (mode === 'answer') {
      process.stdout.write(JSON.stringify({ id: frame.id, result: ${JSON.stringify(body)} }) + '\\n', () => process.exit(0))
    } else {
      process.exit(0)
    }
  }
})
}
if (branch) {
  spawn(process.execPath, [branch, pidFile], { stdio: 'ignore' }).once('exit', start)
} else {
  const leaf = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6_000)'], { detached: process.platform === 'win32', stdio: 'ignore' })
  leaf.unref()
  writeFileSync(pidFile, String(leaf.pid))
  start()
}
`)
    const alive = (pid: number) => {
      try { process.kill(pid, 0); return true } catch { return false }
    }
    const gone = async (pid: number) => {
      for (let attempt = 0; attempt < 100 && alive(pid); attempt++) await new Promise((resolve) => setTimeout(resolve, 50))
      return !alive(pid)
    }
    for (const [mode, outcome] of [['early', 'error'], ['answer', 'answer'], ['success', 'answer'], ['timeout', 'error']] as const) {
      const leafFile = path.join(root, `${mode}.pid`)
      const args = [script, mode, leafFile, ...(intermediate ? [branch] : [])]
      const call = readTraeUsage(undefined, account, { command: process.execPath, args, timeoutMs: 1_000 })
        .then(() => 'answer' as const, () => 'error' as const)
      expect(await call).toBe(outcome)
      const leaf = Number(readFileSync(leafFile, 'utf8'))
      if (process.platform === 'win32') {
        // The bounded fixture exits on its own. The query has no handle for this process.
        expect(alive(leaf)).toBe(true)
      } else {
        expect(await gone(leaf)).toBe(true)
      }
    }
  })
})
