import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { AGENT_KINDS, type AgentKind, type DashboardStats, type RpcConnection, type UsageFilter, type UsageHistory, type UsageTotals } from '@antumi/protocol'
import { perform, useCore } from './core-store'
import type { DashboardRange } from './dashboard-model'

export type UsageDrill = Pick<UsageFilter, 'agent' | 'account' | 'identity' | 'model' | 'source'>

export function sameDrill(a: UsageDrill, b: UsageDrill): boolean {
  return a.agent === b.agent && a.account === b.account && a.identity === b.identity && a.model === b.model && a.source === b.source
}

// Merges a table click onto the latest toolbar selection rather than the older rendered snapshot,
// keeping a concurrent account/model narrowing only when both belong to the same agent.
export function mergeModelDrill(current: UsageDrill, picked: Pick<UsageDrill, 'agent' | 'model'>): UsageDrill {
  return {
    ...(current.agent !== undefined && current.agent === picked.agent ? current : { source: current.source }),
    agent: picked.agent,
    model: picked.model
  }
}

export function mergeAccountDrill(current: UsageDrill, picked: Pick<UsageDrill, 'agent' | 'account' | 'identity'>): UsageDrill {
  return {
    ...(current.agent !== undefined && current.agent === picked.agent ? current : { source: current.source }),
    agent: picked.agent,
    account: picked.account,
    identity: picked.identity
  }
}

export const usageTokens = (row: Pick<UsageTotals, 'input' | 'output'>) => row.input + row.output

// Input counts the cached tokens too, so what was neither read from nor written to the cache is the rest.
export function tokenParts(totals: UsageTotals) {
  return { cacheRead: totals.cacheRead, cacheWrite: totals.cacheWrite, fresh: Math.max(0, totals.input - totals.cacheRead - totals.cacheWrite), output: totals.output }
}

export const cacheHit = (totals: UsageTotals) => totals.input > 0 ? totals.cacheRead / totals.input : null

const GRAPHS = 6

// An agent's colour, the same whatever the page is narrowed to: one of the six chart colours, by its place in the list.
export const agentGraph = (agent: AgentKind) => (AGENT_KINDS.indexOf(agent) % GRAPHS) + 1

export type AgentUsageShare = { agent: AgentKind; tokens: number; costUsd: number | null }

// Each agent's models added up, busiest first.
export function agentShares(models: UsageHistory['models']): AgentUsageShare[] {
  const byAgent = new Map<AgentKind, AgentUsageShare>()
  for (const row of models) {
    const entry = byAgent.get(row.agent) ?? { agent: row.agent, tokens: 0, costUsd: null }
    entry.tokens += usageTokens(row)
    if (row.costUsd !== null) entry.costUsd = (entry.costUsd ?? 0) + row.costUsd
    byAgent.set(row.agent, entry)
  }
  return [...byAgent.values()].sort((a, b) => b.tokens - a.tokens)
}

export type DashboardSnapshot = {
  range: DashboardRange
  drill: UsageDrill
  stats: DashboardStats
  usage: UsageHistory | null
  usageError: boolean
  usedAgents: readonly AgentKind[]
  at: number
}

export type DashboardLoaderState = {
  rpc: RpcConnection | null
  snapshot: DashboardSnapshot | null
  statsError: boolean
  loading: boolean
  scanning: boolean
}

export type DashboardLoaderDeps = {
  perform?: typeof perform
  now?: () => number
  timeZone?: () => string
}

type CachedStats = { rpc: RpcConnection; range: DashboardRange; promise: Promise<{ stats: DashboardStats; at: number } | null> }

const EMPTY_STATE: DashboardLoaderState = { rpc: null, snapshot: null, statsError: false, loading: false, scanning: false }

// Coordinates dashboard.stats and usage.history under one revision counter so range and agent switches
// commit together without flashing fallback totals or unmounting charts in between.
export function createDashboardLoader(deps: DashboardLoaderDeps = {}) {
  const runPerform = deps.perform ?? perform
  const now = deps.now ?? Date.now
  const getTimeZone = deps.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const listeners = new Set<() => void>()

  let state: DashboardLoaderState = EMPTY_STATE
  let currentRpc: RpcConnection | null = null
  let currentRange: DashboardRange = 7
  let currentDrill: UsageDrill = {}
  let sequence = 0
  let scanSequence = 0
  let cachedStats: CachedStats | null = null
  let stopAnalytics: (() => void) | undefined

  const update = (patch: Partial<DashboardLoaderState>) => {
    const next: DashboardLoaderState = { ...state, ...patch }
    if (
      next.rpc === state.rpc &&
      next.snapshot === state.snapshot &&
      next.statsError === state.statsError &&
      next.loading === state.loading &&
      next.scanning === state.scanning
    ) return
    state = next
    for (const listener of listeners) listener()
  }

  const load = (client: RpcConnection, targetRange: DashboardRange, targetDrill: UsageDrill, options?: { forceStats?: boolean; silent?: boolean }) => {
    const revision = ++sequence
    if (!options?.silent) update({ rpc: client, loading: true })
    const timeZone = getTimeZone()
    const cachedHit = !options?.forceStats && cachedStats !== null && cachedStats.rpc === client && cachedStats.range === targetRange
    const statsPromise = cachedHit && cachedStats
      ? cachedStats.promise
      : (() => {
          const promise = runPerform((active) => active !== client ? Promise.resolve(null) : active.call('dashboard.stats', {
            range: targetRange,
            timeZone,
            ...(active.features.includes('small-model-stats') ? { includeSmallModels: true, includeTitleCosts: true } : {}),
            ...(active.features.includes('agent-memory-review') ? { includeMemoryCosts: true } : {}),
            ...(active.features.includes('danmaku') ? { includeDanmakuCosts: true } : {})
          })).then((stats) => {
            if (!stats) {
              if (cachedStats?.promise === promise) cachedStats = null
              return null
            }
            return { stats, at: now() }
          })
          cachedStats = { rpc: client, range: targetRange, promise }
          return promise
        })()
    const supportsUsage = client.features.includes('usage-analytics')
    const usagePromise: Promise<{ usage: UsageHistory | null; usageError: boolean }> = supportsUsage
      ? client.call('usage.history', { range: targetRange, timeZone, ...targetDrill }).then(
          (usage) => ({ usage, usageError: false }),
          () => ({ usage: null, usageError: true })
        )
      : Promise.resolve({ usage: null, usageError: false })
    return Promise.all([statsPromise, usagePromise]).then(([dashboard, usageResult]) => {
      if (currentRpc !== client || revision !== sequence) return
      if (!dashboard) {
        update({ loading: false, statsError: true })
        return
      }
      const previous = state.rpc === client ? state.snapshot : null
      const sameQuery = previous !== null && previous.range === targetRange && sameDrill(previous.drill, targetDrill)
      // Drop a stale scan.running flag when falling back to the previous report so a failed post-scan read cannot lock refresh.
      const retainedUsage = usageResult.usageError && sameQuery && previous?.usage
        ? (previous.usage.scan.running ? { ...previous.usage, scan: { ...previous.usage.scan, running: false } } : previous.usage)
        : null
      const usage = usageResult.usage ?? retainedUsage
      const usedAgents = targetDrill.agent === undefined && usage
        ? agentShares(usage.models).map((row) => row.agent)
        : previous?.usedAgents ?? []
      const at = !cachedHit || usageResult.usage !== null ? now() : previous?.at ?? dashboard.at
      update({
        rpc: client,
        loading: false,
        statsError: false,
        snapshot: {
          range: targetRange,
          drill: targetDrill,
          stats: dashboard.stats,
          usage,
          usageError: usageResult.usageError && usage === null,
          usedAgents,
          at
        }
      })
    })
  }

  const detach = () => {
    stopAnalytics?.()
    stopAnalytics = undefined
    currentRpc = null
    cachedStats = null
    ++sequence
    ++scanSequence
    update(EMPTY_STATE)
  }

  const sync = (rpc: RpcConnection | null, range: DashboardRange, drill: UsageDrill) => {
    if (!rpc) {
      if (currentRpc !== null || state !== EMPTY_STATE) detach()
      return
    }
    if (rpc !== currentRpc) {
      stopAnalytics?.()
      stopAnalytics = undefined
      currentRpc = rpc
      currentRange = range
      currentDrill = drill
      cachedStats = null
      ++scanSequence
      update({ rpc, snapshot: null, statsError: false, scanning: false })
      if (rpc.features.includes('usage-analytics')) {
        stopAnalytics = rpc.on('usage.analyticsChanged', () => {
          if (currentRpc === rpc) void load(rpc, currentRange, currentDrill, { silent: true })
        })
      }
      void load(rpc, range, drill)
      return
    }
    if (range !== currentRange || !sameDrill(drill, currentDrill)) {
      currentRange = range
      currentDrill = drill
      void load(rpc, range, drill)
    }
  }

  const refresh = async () => {
    const client = currentRpc
    if (!client) return
    if (!client.features.includes('usage-analytics')) {
      await load(client, currentRange, currentDrill, { forceStats: true })
      return
    }
    const scanId = ++scanSequence
    update({ scanning: true })
    try {
      await runPerform((active) => active !== client ? Promise.resolve(null) : active.call('usage.scan', {}))
      if (currentRpc !== client || scanSequence !== scanId) return
      await load(client, currentRange, currentDrill, { forceStats: true })
    } finally {
      if (currentRpc === client && scanSequence === scanId) update({ scanning: false })
    }
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    sync,
    refresh,
    detach
  }
}

export function useDashboardReport(range: DashboardRange, drill: UsageDrill) {
  const rpc = useCore((state) => (state.connection === 'connected' ? state.rpc : null))
  const usageSupported = rpc?.features.includes('usage-analytics') === true
  const loaderRef = useRef<ReturnType<typeof createDashboardLoader> | null>(null)
  if (!loaderRef.current) loaderRef.current = createDashboardLoader()
  const loader = loaderRef.current
  const state = useSyncExternalStore(loader.subscribe, loader.getState, loader.getState)

  useEffect(() => () => loader.detach(), [loader])
  useEffect(() => {
    loader.sync(rpc, range, drill)
  }, [loader, rpc, range, drill.agent, drill.account, drill.identity, drill.model, drill.source])

  const refresh = useCallback(() => loader.refresh(), [loader])
  const sameServer = state.rpc !== null && state.rpc === rpc
  return {
    usageSupported,
    snapshot: sameServer ? state.snapshot : null,
    statsError: sameServer ? state.statsError : false,
    loading: sameServer ? state.loading : false,
    scanning: sameServer ? state.scanning : false,
    refresh
  }
}
