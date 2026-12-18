import { describe, expect, it } from 'vitest'
import type { AgentUsage, ResetCreditOutcome, UsageWindow } from '@antumi/protocol'
import { readableUsage, UsageService } from './usage-service'
import { UsageFetchError, type UsageIdentity, type UsageReading } from './usage-source'

const window: UsageWindow = { kind: 'session', model: null, usedPercent: 40, windowMinutes: 300, resetsAt: null }

function setup(claude: () => Promise<UsageReading>) {
  let now = 1_000_000
  const events: AgentUsage[] = []
  const service = new UsageService(
    { claude, codex: async () => ({ signedIn: false }) },
    (usage) => events.push(usage),
    () => now
  )
  return { service, events, advance: (ms: number) => (now += ms) }
}

describe('UsageService', () => {
  it('reads every agent and emits each result', async () => {
    const { service, events } = setup(async () => ({ signedIn: true, windows: [window], plan: 'max' }))
    await service.refresh()
    expect(events.map((e) => [e.agent, e.status])).toEqual([
      ['claude', 'ok'],
      ['codex', 'signed-out']
    ])
    expect(service.list().find((u) => u.agent === 'claude')).toMatchObject({ windows: [window], plan: 'max' })
  })

  it('keeps the last numbers, marked stale, when a refresh fails', async () => {
    let fail = false
    const { service, advance } = setup(async () => {
      if (fail) {
        throw new UsageFetchError('auth-expired', '401')
      }
      return { signedIn: true, windows: [window], plan: null, resetCredits: { available: 1, credits: [{ expiresAt: 5, label: null, clears: [] }], blockedBy: null } }
    })
    await service.refresh()
    fail = true
    advance(60_000)
    const [claude] = await service.refresh()
    expect(claude).toMatchObject({
      status: 'error',
      error: 'auth-expired',
      windows: [window],
      updatedAt: 1_000_000,
      resetCredits: { available: 1, credits: [{ expiresAt: 5, label: null, clears: [] }], blockedBy: null }
    })
  })

  it('carries a wallet and a subscription beside the windows, through a failed refresh too', async () => {
    let fail = false
    const wallet = { balance: '5', hasCredits: true, unlimited: false }
    const subscription = { status: 'active' as const, remainingPercent: 50, endsAt: 2_000_000_000_000 }
    const { service, advance } = setup(async () => {
      if (fail) {
        throw new UsageFetchError('request-failed', 'down')
      }
      return { signedIn: true, windows: [window], plan: null, wallet, subscription }
    })
    await service.refresh()
    expect(service.list().find((entry) => entry.agent === 'claude')).toMatchObject({ wallet, subscription })
    fail = true
    advance(60_000)
    const [claude] = await service.refresh()
    expect(claude).toMatchObject({ status: 'error', wallet, subscription })
  })

  it('answers bursts with the numbers it holds instead of refetching', async () => {
    let calls = 0
    const { service, advance } = setup(async () => {
      calls++
      return { signedIn: true, windows: [], plan: null }
    })
    await Promise.all([service.refresh(), service.refresh()])
    await service.refresh()
    expect(calls).toBe(1)
    advance(30_000)
    await service.refresh()
    expect(calls).toBe(2)
  })

  it('reports unexpected failures as request-failed', async () => {
    const { service } = setup(async () => {
      throw new SyntaxError('bad json')
    })
    const [claude] = await service.refresh()
    expect(claude).toMatchObject({ status: 'error', error: 'request-failed', windows: [] })
  })
})

describe('UsageService.useResetCredit', () => {
  const credits = { available: 1, credits: [{ expiresAt: 5, label: null, clears: [] }], blockedBy: null }

  function withResets(use: (requestId: string) => Promise<ResetCreditOutcome>) {
    let reads = 0
    const used: (string | undefined)[][] = []
    const service = new UsageService(
      {
        claude: async () => ({ signedIn: true, windows: [window], plan: null, resetCredits: credits }),
        codex: async () => {
          reads++
          return { signedIn: true, windows: [window], plan: null, resetCredits: credits }
        }
      },
      () => {},
      () => 1_000_000,
      {
        codex: (requestId, creditId) => {
          used.push([requestId, creditId])
          return use(requestId)
        }
      }
    )
    return { service, used, reads: () => reads }
  }

  it('marks the credits core can spend itself', async () => {
    const { service } = withResets(async () => 'reset')
    await service.refresh()
    expect(service.list().map((u) => [u.agent, u.resetCredits?.usable])).toEqual([
      ['claude', false],
      ['codex', true]
    ])
  })

  it('spends one and reads the usage again at once, throttle or not', async () => {
    const { service, used, reads } = withResets(async () => 'reset')
    await service.refresh()
    expect(await service.useResetCredit('codex', 'request-1', 'credit-1')).toBe('reset')
    expect(used).toEqual([['request-1', 'credit-1']])
    expect(reads()).toBe(2)
  })

  it('reads again after a failed attempt too, and says what to do about it', async () => {
    const { service, reads } = withResets(async () => {
      throw new UsageFetchError('auth-expired', '401')
    })
    await expect(service.useResetCredit('codex', 'request-1')).rejects.toThrow('运行一次 codex')
    expect(reads()).toBe(1)
  })

  it('refuses an agent whose resets only its own app can spend', async () => {
    const { service } = withResets(async () => 'reset')
    await expect(service.useResetCredit('claude', 'request-1')).rejects.toThrow('只能在它自己的应用里使用')
  })
})

describe('UsageService.setGlobalResets', () => {
  const resets = { latest: { kind: 'reset' as const, at: 5, text: 'Done', sourceUrl: null, scheduledFor: null }, upcoming: null, chance48h: 0.2, checkedAt: 6 }

  it("shows the tracker's word with the reading, and keeps it on the readings after", async () => {
    const { service, events, advance } = setup(async () => ({ signedIn: true, windows: [window], plan: null }))
    await service.refresh()
    events.length = 0
    service.setGlobalResets('claude', resets)
    expect(events).toEqual([expect.objectContaining({ agent: 'claude', windows: [window], globalResets: resets })])
    advance(60_000)
    const [claude] = await service.refresh()
    expect(claude?.globalResets).toEqual(resets)
    service.setGlobalResets('claude', null)
    expect(service.list().find((u) => u.agent === 'claude')?.globalResets).toBeNull()
  })
})

describe('UsageService.report', () => {
  it('ignores a report older than the reading it holds, refresh and all', async () => {
    let reads = 0
    const { service, events, advance } = setup(async () => {
      reads++
      return { signedIn: true, windows: [window], plan: 'max' }
    })
    await service.refresh()
    events.length = 0
    advance(60_000)
    // As a stage replayed from its log would report the limit it hit an hour ago.
    service.report('claude', 'default', { at: 1_000_000 - 3_600_000, windows: [{ ...window, usedPercent: 100 }], refresh: true })
    expect(events).toEqual([])
    expect(service.list().find((u) => u.agent === 'claude')?.windows).toEqual([window])
    expect(reads).toBe(1)
  })

  const weekly: UsageWindow = { kind: 'weekly', model: null, usedPercent: 10, windowMinutes: 10_080, resetsAt: null }
  const opus: UsageWindow = { kind: 'weekly', model: 'Opus', usedPercent: 20, windowMinutes: 10_080, resetsAt: null }

  it('replaces only the windows the agent named, and stamps the reading fresh', async () => {
    const { service, events, advance } = setup(async () => ({ signedIn: true, windows: [window, weekly, opus], plan: 'max' }))
    await service.refresh()
    events.length = 0
    advance(5_000)
    const session = { ...window, usedPercent: 55 }
    service.report('claude', 'default', { at: 1_004_000, windows: [session] })
    // Stamped with when the agent said so, not when core passed it on.
    expect(events).toEqual([expect.objectContaining({ agent: 'claude', status: 'ok', plan: 'max', updatedAt: 1_004_000 })])
    // In the place the poll gave it, so the rows a client shows keep their order.
    expect(service.list().find((u) => u.agent === 'claude')?.windows).toEqual([session, weekly, opus])
  })

  it('adds a window the reading did not have after the ones it did', async () => {
    const { service, advance } = setup(async () => ({ signedIn: true, windows: [window, weekly], plan: 'max' }))
    await service.refresh()
    advance(5_000)
    service.report('claude', 'default', { at: 1_004_000, windows: [{ ...opus, usedPercent: 30 }, { ...window, usedPercent: 60 }] })
    expect(service.list().find((u) => u.agent === 'claude')?.windows).toEqual([{ ...window, usedPercent: 60 }, weekly, { ...opus, usedPercent: 30 }])
  })

  it('shows a report from an agent no poll has read yet', () => {
    const { service, events } = setup(async () => ({ signedIn: false }))
    service.report('codex', 'default', { at: 1_000_000, windows: [weekly], plan: 'plus' })
    expect(events).toEqual([expect.objectContaining({ agent: 'codex', status: 'ok', windows: [weekly], plan: 'plus', resetCredits: null })])
  })

  it('asks for a full reading when the report says so, within the usual throttle', async () => {
    let reads = 0
    const { service, events } = setup(async () => {
      reads++
      return { signedIn: true, windows: [window], plan: null }
    })
    service.report('claude', 'default', { at: 1_000_000, windows: [], refresh: true })
    // Joins the refresh the report started rather than reading again.
    await service.refresh()
    expect(reads).toBe(1)
    expect(events.filter((e) => e.agent === 'claude')).toHaveLength(1)
  })
})

describe('UsageService accounts', () => {
  it('reads each account in its own folder, tells them apart, and reports to the one a stage ran on', async () => {
    const homes: Array<string | undefined> = []
    const service = new UsageService(
      { claude: async (home) => { homes.push(home); return { signedIn: true, windows: [{ ...window, usedPercent: home ? 90 : 10 }], plan: null } } },
      () => {},
      () => 1_000_000,
      {},
      () => [{ agent: 'claude', id: 'default', home: undefined }, { agent: 'claude', id: 'work', home: '/accounts/claude/work' }]
    )
    await service.refresh()
    expect(homes).toEqual([undefined, '/accounts/claude/work'])
    expect(service.list().map((usage) => [usage.account, usage.windows[0]?.usedPercent])).toEqual([['default', 10], ['work', 90]])
    service.report('claude', 'work', { at: 1_000_000, windows: [{ ...window, usedPercent: 100 }] })
    expect(service.list().map((usage) => [usage.account, usage.windows[0]?.usedPercent])).toEqual([['default', 10], ['work', 100]])
    service.forget('claude', 'work')
    expect(service.list().map((usage) => usage.account)).toEqual(['default'])
  })
})

describe('UsageService readings that finish late or for another identity', () => {
  const wallet = { balance: '5', hasCredits: true, unlimited: false }
  const subscription = { status: 'active' as const, remainingPercent: 50, endsAt: 2_000_000_000_000 }
  type TestAccount = { agent: 'claude'; id: string; home: string | undefined; identify?: () => Promise<UsageIdentity> }
  const account = (id = 'default', extra: Partial<TestAccount> = {}): TestAccount => ({ agent: 'claude', id, home: undefined, ...extra })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('keeps the newer read when an older one for the same account finishes after it', async () => {
    const pending: Array<(reading: UsageReading) => void> = []
    const events: AgentUsage[] = []
    const service = new UsageService(
      { claude: () => new Promise<UsageReading>((resolve) => pending.push(resolve)) },
      (usage) => events.push(usage),
      () => 1_000_000,
      {},
      () => [account()]
    )
    const older = service.readAccount('claude', 'default')
    await settle()
    const newer = service.readAccount('claude', 'default')
    await settle()
    expect(pending).toHaveLength(2)
    pending[1]!({ signedIn: true, windows: [{ ...window, usedPercent: 80 }], plan: null })
    await newer
    expect(service.list().map((usage) => usage.windows[0]?.usedPercent)).toEqual([80])
    pending[0]!({ signedIn: true, windows: [{ ...window, usedPercent: 10 }], plan: null })
    await older
    expect(service.list().map((usage) => usage.windows[0]?.usedPercent)).toEqual([80])
    expect(events.map((usage) => usage.windows[0]?.usedPercent)).toEqual([80])
  })

  it('drops a slot’s old wallet and subscription when it signs in as someone else, even if the new read fails', async () => {
    let identity = 'a@mail.com'
    let fail = false
    let now = 1_000_000
    const events: AgentUsage[] = []
    const service = new UsageService(
      { claude: async () => {
        if (fail) throw new UsageFetchError('request-failed', 'down')
        return { signedIn: true, windows: [window], plan: null, wallet, subscription }
      } },
      (usage) => events.push(usage),
      () => now,
      {},
      () => [account('default', { identify: async () => ({ exists: true, identity, signedIn: true }) })]
    )
    await service.refresh()
    expect(service.list()[0]).toMatchObject({ wallet, subscription })
    identity = 'b@mail.com'
    fail = true
    now += 60_000
    await service.refresh()
    expect(service.list()[0]).toMatchObject({ status: 'error', error: 'request-failed' })
    expect(service.list()[0]?.wallet).toBeUndefined()
    expect(service.list()[0]?.subscription).toBeUndefined()
    expect(events.at(-1)).toMatchObject({ status: 'error' })
    expect(events.at(-1)?.wallet).toBeUndefined()
  })

  it('drops the old numbers when the account is signed out, and keeps a temporary failure stale', async () => {
    let signedIn: boolean | null = true
    let fail = false
    let now = 1_000_000
    const service = new UsageService(
      { claude: async (): Promise<UsageReading> => {
        if (fail) throw new UsageFetchError('request-failed', 'down')
        return { signedIn: true, windows: [window], plan: null, wallet, subscription }
      } },
      () => {},
      () => now,
      {},
      () => [account('default', { identify: async () => ({ exists: true, identity: 'me@mail.com', signedIn }) })]
    )
    await service.refresh()
    // A failure while the same sign-in holds keeps what was really read, marked stale.
    fail = true
    now += 60_000
    await service.refresh()
    expect(service.list()[0]).toMatchObject({ status: 'error', wallet, subscription })
    // A sign-out is not a temporary failure: the previous identity's wallet goes.
    signedIn = false
    now += 60_000
    await service.refresh()
    expect(service.list()[0]?.wallet).toBeUndefined()
    expect(service.list()[0]?.subscription).toBeUndefined()
  })

  it('drops a reading for an account that was removed while it waited, and never reads the default slot in its place', async () => {
    const calls: Array<string | undefined> = []
    let exists = true
    const events: AgentUsage[] = []
    const service = new UsageService(
      { claude: async (home) => {
        calls.push(home)
        return { signedIn: true, windows: [window], plan: null }
      } },
      (usage) => events.push(usage),
      () => 1_000_000,
      {},
      () => [
        { agent: 'claude', id: 'default', home: undefined },
        account('work', { home: '/accounts/claude/work', identify: async () => ({ exists, identity: 'work@mail.com', signedIn: true }) })
      ]
    )
    await service.refresh()
    expect(calls).toEqual([undefined, '/accounts/claude/work'])
    exists = false
    events.length = 0
    const late = service.readAccount('claude', 'work')
    await late
    expect(calls).toEqual([undefined, '/accounts/claude/work'])
    expect(service.list().map((usage) => usage.account)).toEqual(['default'])
    expect(events).toEqual([])
  })

  it('writes and emits nothing from a read that was deleted while it waited', async () => {
    let release!: (reading: UsageReading) => void
    const events: AgentUsage[] = []
    const service = new UsageService(
      { claude: () => new Promise<UsageReading>((resolve) => { release = resolve }) },
      (usage) => events.push(usage),
      () => 1_000_000,
      {},
      () => [account()]
    )
    const read = service.readAccount('claude', 'default')
    await settle()
    service.forget('claude', 'default')
    release({ signedIn: true, windows: [window], plan: null })
    await read
    expect(service.list()).toEqual([])
    expect(events).toEqual([])
  })
})

describe('UsageService slot lifecycle', () => {
  type TestAccount = { agent: 'trae'; id: string; home: string | undefined; identify?: () => Promise<UsageIdentity> }
  const who = (identity: string | null, signedIn = true, exists = true): UsageIdentity => ({ exists, identity, signedIn })
  const reading = (balance: string): UsageReading => ({ signedIn: true, windows: [], plan: null, wallet: { balance, hasCredits: true, unlimited: false } })
  const slot = (identify?: () => Promise<UsageIdentity>): TestAccount => ({ agent: 'trae', id: 'a', home: 'fixture-a', ...(identify ? { identify } : {}) })
  const own: TestAccount = { agent: 'trae', id: 'default', home: undefined }
  const row = (service: UsageService) => service.list().find((entry) => entry.account === 'a')
  const defer = <T,>() => {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('drops a slot forgotten while its identify waits, never asking its source', async () => {
    const snapshot = defer<UsageIdentity>()
    const called: Array<string | undefined> = []
    const emitted: AgentUsage[] = []
    let accounts: TestAccount[] = [slot(() => snapshot.promise), own]
    const service = new UsageService({ trae: async (home) => { called.push(home); return reading('1') } }, (entry) => emitted.push(entry), Date.now, {}, () => accounts)
    const work = service.readAccount('trae', 'a')
    await settle()
    accounts = [own]
    service.forget('trae', 'a')
    snapshot.resolve(who('old'))
    await work
    expect({ called, rows: service.list().length, emitted: emitted.length }).toEqual({ called: [], rows: 0, emitted: 0 })
  })

  it('keeps the newer reading when an older identify comes back after it, or finds the slot gone', async () => {
    const old = defer<UsageIdentity>()
    let identify = () => old.promise
    let calls = 0
    const service = new UsageService({ trae: async () => reading(++calls === 1 ? '2' : '1') }, () => {}, Date.now, {}, () => [slot(identify)])
    const first = service.readAccount('trae', 'a')
    identify = async () => who('new')
    await service.readAccount('trae', 'a')
    old.resolve(who('old'))
    await first
    expect(row(service)?.wallet?.balance).toBe('2')

    const absent = defer<UsageIdentity>()
    let second = () => absent.promise
    let next = 0
    const again = new UsageService({ trae: async () => reading(String(++next)) }, () => {}, Date.now, {}, () => [slot(second)])
    const older = again.readAccount('trae', 'a')
    second = async () => who('new')
    await again.readAccount('trae', 'a')
    absent.resolve(who(null, true, false))
    await older
    expect(row(again)?.wallet?.balance).toBe('1')
  })

  it('suppresses an answer whose slot was removed while the source ran', async () => {
    const started = defer<void>()
    const result = defer<UsageReading>()
    const called: Array<string | undefined> = []
    let accounts: TestAccount[] = [slot(async () => who('old')), own]
    const emitted: AgentUsage[] = []
    const service = new UsageService({ trae: async (home) => { called.push(home); started.resolve(); return result.promise } }, (entry) => emitted.push(entry), Date.now, {}, () => accounts)
    const read = service.readAccount('trae', 'a')
    await started.promise
    accounts = [own]
    result.resolve(reading('1'))
    await read
    expect(called).toEqual(['fixture-a'])
    expect(row(service)).toBeUndefined()
    expect(emitted).toEqual([])
  })

  it('keeps the last known identity when a check cannot tell again', async () => {
    const identities = [who(null), who('same')]
    let step = 0
    let fail = false
    const service = new UsageService({ trae: async () => { if (fail) throw new UsageFetchError('request-failed', 'down'); return reading('1') } }, () => {}, Date.now, {}, () => [slot(async () => identities[step++] ?? who('same'))])
    await service.readAccount('trae', 'a')
    fail = true
    await service.readAccount('trae', 'a')
    // A name that was unknown and now resolves to one is not proof the slot changed hands.
    expect(row(service)?.wallet?.balance).toBe('1')
    expect(row(service)?.status).toBe('error')
  })

  it('drops an older reading that finishes after a newer request has begun identifying', async () => {
    const firstStarted = defer<void>()
    const firstResult = defer<UsageReading>()
    const logout = defer<UsageIdentity>()
    const seen: string[] = []
    let step = 0
    const service = new UsageService({
      trae: async (_home, context) => {
        if (context?.signedIn === false) return { signedIn: false }
        firstStarted.resolve()
        return firstResult.promise
      }
    }, (entry) => seen.push(entry.status), Date.now, {}, () => [slot(() => (step++ === 0 ? Promise.resolve(who('old')) : logout.promise))])
    const first = service.readAccount('trae', 'a')
    await firstStarted.promise
    const second = service.readAccount('trae', 'a')
    firstResult.resolve(reading('1'))
    await first
    const during = [...seen]
    logout.resolve(who(null, false))
    await second
    expect({ during, after: seen }).toEqual({ during: [], after: ['signed-out'] })
  })

  it('suppresses a forgotten reading even if the account list still has the slot', async () => {
    const started = defer<void>()
    const result = defer<UsageReading>()
    const emitted: AgentUsage[] = []
    const service = new UsageService({
      trae: async () => { started.resolve(); return result.promise }
    }, (entry) => emitted.push(entry), Date.now, {}, () => [slot()])
    const read = service.readAccount('trae', 'a')
    await started.promise
    service.forget('trae', 'a')
    result.resolve(reading('1'))
    await read
    expect(service.list()).toEqual([])
    expect(emitted).toEqual([])
  })

  it('calls a reset handler the account list has, without a usage source', async () => {
    let calls = 0
    const service = new UsageService({}, () => {}, Date.now, { codex: async () => { calls++; return 'reset' } })
    expect(await service.useResetCredit('codex', 'fixture')).toBe('reset')
    expect(calls).toBe(1)
  })

  it('waits for a single account read already started when it stops', async () => {
    const started = defer<void>()
    const result = defer<UsageReading>()
    const service = new UsageService({ trae: async () => { started.resolve(); return result.promise } }, () => {}, Date.now, {}, () => [slot(async () => who('old'))])
    const read = service.readAccount('trae', 'a')
    await started.promise
    let stopped = false
    const stopping = service.stop().then(() => { stopped = true })
    await settle()
    const releasedWhilePending = stopped
    result.resolve(reading('1'))
    await Promise.all([read, stopping])
    expect(releasedWhilePending).toBe(false)
  })
})

describe('readableUsage', () => {
  const monthly: UsageWindow = { kind: 'monthly', model: null, usedPercent: 9, windowMinutes: 43_200, resetsAt: null }
  const entry = (agent: AgentUsage['agent'], windows: UsageWindow[]): AgentUsage => ({ agent, status: 'ok', windows, plan: null, error: null, updatedAt: 0, resetCredits: null })
  const list = [entry('claude', [window]), entry('cursor', [monthly])]

  it("keeps a reading in a kind the client never named from it, and remembers what it named", () => {
    const older = new Set(['session', 'weekly'])
    expect(readableUsage(older, undefined, list).map((e) => e.agent)).toEqual(['claude'])
    const newer = new Set(['session', 'weekly'])
    expect(readableUsage(newer, ['session', 'weekly', 'monthly'], list).map((e) => e.agent)).toEqual(['claude', 'cursor'])
    // A later call that names nothing (usage.refresh from the same client) keeps what it named.
    expect(readableUsage(newer, undefined, list).map((e) => e.agent)).toEqual(['claude', 'cursor'])
  })
})
