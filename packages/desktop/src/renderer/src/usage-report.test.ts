import { beforeEach, describe, expect, it } from 'vitest'
import {
  DASHBOARD_HISTORY_DAYS,
  createRpcClient,
  type AgentKind,
  type DashboardStats,
  type RpcConnection,
  type UsageHistory,
  type UsageTotals
} from '@antumi/protocol'
import {
  agentGraph,
  agentShares,
  cacheHit,
  createDashboardLoader,
  mergeAccountDrill,
  mergeModelDrill,
  sameDrill,
  tokenParts
} from './usage-report'

const totals = (input: number, output: number, cacheRead: number, cacheWrite: number, costUsd: number | null = null): UsageTotals =>
  ({ requests: 1, input, output, cacheRead, cacheWrite, costUsd, reportedUsd: null, estimatedUsd: costUsd, priced: costUsd === null ? 0 : 1 })
const model = (agent: UsageHistory['models'][number]['agent'], name: string, tokens: number, costUsd: number | null): UsageHistory['models'][number] =>
  ({ ...totals(tokens, 0, 0, 0, costUsd), agent, model: name })

function dayIso(offset: number): string {
  return new Date(Date.UTC(2026, 11, 4) - offset * 86_400_000).toISOString().slice(0, 10)
}

function makeStats(tokens: number, turns = 5): DashboardStats {
  const days = Array.from({ length: DASHBOARD_HISTORY_DAYS }, (_, index) => ({
    day: dayIso(DASHBOARD_HISTORY_DAYS - 1 - index),
    runs: 0,
    accepted: 0,
    turns: index === DASHBOARD_HISTORY_DAYS - 1 ? turns : 0,
    runTokens: 0,
    turnTokens: index === DASHBOARD_HISTORY_DAYS - 1 ? tokens : 0
  }))
  return {
    days,
    current: { runs: 2, decided: 0, accepted: 0, medianRunMs: 60_000, turns, failedTurns: 0, interruptedTurns: 0, tokens },
    previous: { runs: 1, decided: 0, accepted: 0, medianRunMs: 60_000, turns: 1, failedTurns: 0, interruptedTurns: 0, tokens: 1000 },
    models: []
  }
}

function makeUsage(range: number, entries: ReadonlyArray<{ agent: AgentKind; tokens: number }>, running = false): UsageHistory {
  const sum = entries.reduce((acc, entry) => acc + entry.tokens, 0)
  return {
    totals: totals(sum, 0, Math.floor(sum / 2), 0, 1.5),
    unallocated: totals(0, 0, 0, 0),
    days: Array.from({ length: range }, (_, index) => ({ day: dayIso(range - 1 - index), ...totals(index === range - 1 ? sum : 0, 0, 0, 0, 1.5) })),
    models: entries.map((entry) => model(entry.agent, `${entry.agent}-pro`, entry.tokens, 1.5)),
    accounts: entries.map((entry) => ({ ...totals(entry.tokens, 0, 0, 0, 1.5), agent: entry.agent, account: 'default', identity: null })),
    sessions: [],
    scan: { running, updatedAt: 1_000, files: 4, errors: [] }
  }
}

function fakeServer(features: string[] = ['dashboard', 'usage-analytics']) {
  const sent: Array<{ id?: number; method: string; params: unknown }> = []
  const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
  return {
    rpc,
    calls: (method: string) => sent.filter((entry) => entry.method === method),
    reply: (entry: { id?: number } | undefined, result: unknown) => {
      if (!entry || entry.id === undefined) throw new Error('missing request id')
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: entry.id, result }))
    },
    fail: (entry: { id?: number } | undefined, message = 'failed') => {
      if (!entry || entry.id === undefined) throw new Error('missing request id')
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: entry.id, error: { code: -32000, message } }))
    },
    notify: (method: string, params: unknown = {}) => {
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method, params }))
    }
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('usage report helpers', () => {
  it('splits the tokens into cache reads, cache writes, the rest of the input and the output', () => {
    expect(tokenParts(totals(1000, 50, 900, 60))).toEqual({ cacheRead: 900, cacheWrite: 60, fresh: 40, output: 50 })
    expect(cacheHit(totals(1000, 50, 900, 60))).toBe(0.9)
    expect(cacheHit(totals(0, 0, 0, 0))).toBeNull()
  })

  it('adds each agent up, busiest first, with a cost only when one of its models was priced', () => {
    expect(agentShares([model('codex', 'a', 10, 1), model('claude', 'b', 30, null), model('codex', 'c', 5, 2), model('claude', 'd', 1, null)])).toEqual([
      { agent: 'claude', tokens: 31, costUsd: null },
      { agent: 'codex', tokens: 15, costUsd: 3 }
    ])
  })

  it('keeps an agent in one colour however the page is narrowed', () => {
    expect(agentGraph('claude')).toBe(1)
    expect(agentGraph('codex')).toBe(2)
    expect(agentGraph('antigravity')).toBe(1)
  })

  it('compares and merges model/account drill filters without losing same-agent selections or resurrecting cleared ones', () => {
    expect(sameDrill({}, {})).toBe(true)
    expect(sameDrill({ agent: 'claude', model: null }, { agent: 'claude' })).toBe(false)
    expect(sameDrill({ agent: 'claude', account: null }, { agent: 'claude' })).toBe(false)

    // Selecting model M then account A on the same agent before snapshot updates preserves both filters.
    const afterModel = mergeModelDrill({ source: 'antumi' }, { agent: 'claude', model: 'opus' })
    expect(afterModel).toEqual({ source: 'antumi', agent: 'claude', model: 'opus' })
    const afterAccount = mergeAccountDrill(afterModel, { agent: 'claude', account: 'work', identity: 'a@b.com' })
    expect(afterAccount).toEqual({ source: 'antumi', agent: 'claude', model: 'opus', account: 'work', identity: 'a@b.com' })
    expect(mergeModelDrill(afterAccount, { agent: 'claude', model: 'sonnet' })).toEqual({
      source: 'antumi',
      agent: 'claude',
      model: 'sonnet',
      account: 'work',
      identity: 'a@b.com'
    })

    // Switching toolbar to another agent (or all) drops any older agent's account/model narrowing.
    expect(mergeModelDrill({ source: 'external', agent: 'codex' }, { agent: 'claude', model: 'opus' })).toEqual({
      source: 'external',
      agent: 'claude',
      model: 'opus'
    })
    expect(mergeAccountDrill({}, { agent: 'claude', account: 'work', identity: null })).toEqual({
      source: undefined,
      agent: 'claude',
      account: 'work',
      identity: null
    })
  })
})

describe('createDashboardLoader', () => {
  let clock = 10_000
  let activeRpc: RpcConnection | null = null

  const performStub = async <T,>(action: (rpc: RpcConnection) => Promise<T>): Promise<T | null> => {
    if (!activeRpc) return null
    try {
      return await action(activeRpc)
    } catch {
      return null
    }
  }

  const makeLoader = () => createDashboardLoader({ perform: performStub, now: () => clock, timeZone: () => 'Asia/Shanghai' })

  beforeEach(() => {
    clock = 10_000
    activeRpc = null
  })

  it('commits initial open and 7→30→90→7 switches atomically, discarding late intermediate responses', async () => {
    const server = fakeServer()
    activeRpc = server.rpc
    const loader = makeLoader()

    loader.sync(server.rpc, 7, {})
    expect(loader.getState()).toMatchObject({ snapshot: null, loading: true, statsError: false })

    // dashboard.stats(7) settles first; snapshot stays null until usage.history(7) also settles.
    server.reply(server.calls('dashboard.stats')[0], makeStats(12_000))
    await settle()
    expect(loader.getState()).toMatchObject({ snapshot: null, loading: true })

    server.reply(server.calls('usage.history')[0], makeUsage(7, [{ agent: 'claude', tokens: 35_000 }, { agent: 'codex', tokens: 15_000 }]))
    await settle()
    expect(loader.getState()).toMatchObject({
      loading: false,
      statsError: false,
      snapshot: { range: 7, usedAgents: ['claude', 'codex'], at: 10_000 }
    })
    expect(loader.getState().snapshot?.usage?.totals.input).toBe(50_000)

    // Rapid 7 → 30 → 90: dashboard.stats(30) resolves early, 90 resolves completely, then late usage.history(30) arrives.
    clock = 20_000
    loader.sync(server.rpc, 30, {})
    loader.sync(server.rpc, 90, {})
    server.reply(server.calls('dashboard.stats')[1], makeStats(40_000, 20))
    await settle()
    expect(loader.getState().snapshot?.range).toBe(7)
    expect(loader.getState().loading).toBe(true)

    server.reply(server.calls('dashboard.stats')[2], makeStats(80_000, 60))
    server.reply(server.calls('usage.history')[2], makeUsage(90, [{ agent: 'claude', tokens: 120_000 }]))
    await settle()
    expect(loader.getState()).toMatchObject({ loading: false, snapshot: { range: 90, at: 20_000 } })
    expect(loader.getState().snapshot?.usage?.totals.input).toBe(120_000)

    // Late 30-day usage response is ignored.
    server.reply(server.calls('usage.history')[1], makeUsage(30, [{ agent: 'claude', tokens: 70_000 }]))
    await settle()
    expect(loader.getState().snapshot?.range).toBe(90)
  })

  it('reuses cached dashboard.stats across drill switches, updates timestamp, and clears stale scan.running on retained fallback', async () => {
    const server = fakeServer()
    activeRpc = server.rpc
    const loader = makeLoader()

    loader.sync(server.rpc, 7, {})
    server.reply(server.calls('dashboard.stats')[0], makeStats(12_000))
    server.reply(server.calls('usage.history')[0], makeUsage(7, [{ agent: 'claude', tokens: 35_000 }, { agent: 'codex', tokens: 15_000 }]))
    await settle()

    clock = 30_000
    loader.sync(server.rpc, 7, { agent: 'codex' })
    expect(server.calls('dashboard.stats')).toHaveLength(1)
    expect(server.calls('usage.history')).toHaveLength(2)
    server.reply(server.calls('usage.history')[1], makeUsage(7, [{ agent: 'codex', tokens: 15_000 }]))
    await settle()
    expect(loader.getState().snapshot).toMatchObject({
      range: 7,
      drill: { agent: 'codex' },
      usedAgents: ['claude', 'codex'],
      at: 30_000
    })

    // Scan starts (analyticsChanged brings scan.running=true), then scan-end analyticsChanged fails:
    // retained usage must reset scan.running=false so refresh is not permanently locked.
    server.notify('usage.analyticsChanged')
    server.reply(server.calls('usage.history')[2], makeUsage(7, [{ agent: 'codex', tokens: 15_000 }], true))
    await settle()
    expect(loader.getState().snapshot?.usage?.scan.running).toBe(true)

    server.notify('usage.analyticsChanged')
    server.fail(server.calls('usage.history')[3])
    await settle()
    expect(loader.getState().snapshot?.usage?.totals.input).toBe(15_000)
    expect(loader.getState().snapshot?.usage?.scan.running).toBe(false)
    expect(loader.getState().snapshot?.usageError).toBe(false)

    // Background silent analyticsChanged superseded by foreground agent switch never overwrites the newer selection.
    server.notify('usage.analyticsChanged')
    const silentCall = server.calls('usage.history')[4]
    loader.sync(server.rpc, 7, { agent: 'claude' })
    const foregroundCall = server.calls('usage.history')[5]
    server.reply(foregroundCall, makeUsage(7, [{ agent: 'claude', tokens: 35_000 }]))
    await settle()
    server.reply(silentCall, makeUsage(7, [{ agent: 'codex', tokens: 15_000 }]))
    await settle()
    expect(loader.getState().snapshot?.drill).toEqual({ agent: 'claude' })
    expect(loader.getState().snapshot?.usage?.totals.input).toBe(35_000)
  })

  it('surfaces statsError on initial or mid-switch dashboard.stats failure and recovers on retry', async () => {
    const server = fakeServer()
    activeRpc = server.rpc
    const loader = makeLoader()

    // Initial dashboard.stats failure sets statsError=true and loading=false rather than staying stuck on loading.
    loader.sync(server.rpc, 7, {})
    server.fail(server.calls('dashboard.stats')[0])
    server.reply(server.calls('usage.history')[0], makeUsage(7, [{ agent: 'claude', tokens: 35_000 }]))
    await settle()
    expect(loader.getState()).toMatchObject({ snapshot: null, loading: false, statsError: true })

    // Manual refresh retries uncached dashboard.stats(7) and clears statsError.
    const refreshPromise = loader.refresh()
    server.reply(server.calls('usage.scan')[0], { running: false, updatedAt: clock, files: 4, errors: [] })
    await settle()
    server.reply(server.calls('dashboard.stats')[1], makeStats(12_000))
    server.reply(server.calls('usage.history')[1], makeUsage(7, [{ agent: 'claude', tokens: 35_000 }]))
    await refreshPromise
    expect(loader.getState()).toMatchObject({ loading: false, scanning: false, statsError: false, snapshot: { range: 7 } })

    // Mid-switch 7 → 30 where dashboard.stats(30) fails keeps coherent 7-day snapshot while marking statsError=true.
    loader.sync(server.rpc, 30, {})
    server.fail(server.calls('dashboard.stats')[2])
    server.reply(server.calls('usage.history')[2], makeUsage(30, [{ agent: 'claude', tokens: 80_000 }]))
    await settle()
    expect(loader.getState()).toMatchObject({ loading: false, statsError: true, snapshot: { range: 7 } })
    expect(loader.getState().snapshot?.usage?.totals.input).toBe(35_000)
  })

  it('isolates state across disconnect, RPC server swap mid-scan, legacy cores, and detach on unmount', async () => {
    const serverA = fakeServer()
    const serverB = fakeServer(['dashboard'])
    activeRpc = serverA.rpc
    const loader = makeLoader()
    let notifications = 0
    const unsubscribe = loader.subscribe(() => { notifications += 1 })

    loader.sync(serverA.rpc, 7, {})
    serverA.reply(serverA.calls('dashboard.stats')[0], makeStats(12_000))
    serverA.reply(serverA.calls('usage.history')[0], makeUsage(7, [{ agent: 'claude', tokens: 35_000 }]))
    await settle()
    expect(loader.getState().snapshot?.range).toBe(7)

    // Start manual scan on serverA, then swap directly to legacy serverB before scan settles.
    const scanPromise = loader.refresh()
    expect(loader.getState().scanning).toBe(true)
    activeRpc = serverB.rpc
    loader.sync(serverB.rpc, 30, {})
    expect(loader.getState()).toMatchObject({ rpc: serverB.rpc, snapshot: null, scanning: false, loading: true })

    // Late scan completion from serverA does not touch serverB state.
    serverA.reply(serverA.calls('usage.scan')[0], { running: false, updatedAt: clock, files: 4, errors: [] })
    await scanPromise
    expect(serverA.calls('dashboard.stats')).toHaveLength(1)

    serverB.reply(serverB.calls('dashboard.stats')[0], makeStats(22_000))
    await settle()
    expect(loader.getState()).toMatchObject({
      rpc: serverB.rpc,
      loading: false,
      snapshot: { range: 30, usage: null, usageError: false }
    })

    // Detach on unmount stops notifications and ignores any in-flight responses.
    loader.sync(serverB.rpc, 90, {})
    loader.detach()
    const countAtDetach = notifications
    serverB.reply(serverB.calls('dashboard.stats')[1], makeStats(50_000))
    await settle()
    expect(notifications).toBe(countAtDetach)
    expect(loader.getState()).toMatchObject({ rpc: null, snapshot: null, loading: false, scanning: false })
    unsubscribe()
  })
})
