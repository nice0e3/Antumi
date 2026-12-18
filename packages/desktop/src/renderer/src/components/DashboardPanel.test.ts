import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { DASHBOARD_HISTORY_DAYS, type AgentKind, type DashboardStats, type UsageHistory, type UsageTotals } from '@antumi/protocol'
import { useCore } from '../core-store'
import { useDashboardReport, type DashboardSnapshot } from '../usage-report'
import { DashboardPanel } from './DashboardPanel'

vi.mock('../usage-report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../usage-report')>()),
  useDashboardReport: vi.fn()
}))

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return {
    ...zustand,
    create: <T,>() => (initializer: StateCreator<T>) => {
      const store = zustand.create(initializer)
      return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
    }
  }
})

const now = new Date(2026, 11, 4, 15, 30).getTime()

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

function makeTotals(tokens: number, costUsd: number | null = 1.25): UsageTotals {
  return {
    requests: 4,
    input: tokens,
    output: 0,
    cacheRead: Math.floor(tokens / 2),
    cacheWrite: 0,
    costUsd,
    reportedUsd: null,
    estimatedUsd: costUsd,
    priced: costUsd === null ? 0 : 4
  }
}

function makeUsage(range: number, entries: ReadonlyArray<{ agent: AgentKind; tokens: number }>): UsageHistory {
  const totalTokens = entries.reduce((sum, entry) => sum + entry.tokens, 0)
  return {
    totals: makeTotals(totalTokens),
    unallocated: { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null, reportedUsd: null, estimatedUsd: null, priced: 0 },
    days: Array.from({ length: range }, (_, index) => ({
      day: dayIso(range - 1 - index),
      ...makeTotals(index === range - 1 ? totalTokens : 0, index === range - 1 ? 1.25 : null)
    })),
    models: entries.map((entry) => ({ agent: entry.agent, model: `${entry.agent}-pro`, ...makeTotals(entry.tokens) })),
    accounts: entries.map((entry) => ({ agent: entry.agent, account: 'default', identity: null, ...makeTotals(entry.tokens) })),
    sessions: entries.map((entry) => ({ agent: entry.agent, session: `s-${entry.agent}`, cwd: '/repo', at: now, ...makeTotals(entry.tokens) })),
    scan: { running: false, updatedAt: now, files: 6, errors: [] }
  }
}

function makeSnapshot(patch: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    range: 7,
    drill: {},
    stats: makeStats(12_000, 5),
    usage: makeUsage(7, [{ agent: 'claude', tokens: 35_000 }, { agent: 'codex', tokens: 15_000 }]),
    usageError: false,
    usedAgents: ['claude', 'codex'],
    at: now,
    ...patch
  }
}

function render(): string {
  return renderToStaticMarkup(createElement(DashboardPanel))
}

function totalTokensValue(markup: string): string | null {
  const match = markup.match(/<span class="dashboard-kpi-label">token 合计<\/span><span class="dashboard-kpi-value">([^<]+)<\/span>/)
  return match?.[1] ?? null
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  vi.mocked(useDashboardReport).mockReturnValue({
    usageSupported: true,
    snapshot: null,
    statsError: false,
    loading: true,
    scanning: false,
    refresh: async () => {}
  })
})

describe('dashboard stats panel rendering', () => {
  it('distinguishes initial loading from a failed initial statistics read', () => {
    const loadingMarkup = render()
    expect(loadingMarkup).toContain('正在读取…')
    expect(loadingMarkup).toContain('data-loading="true"')

    vi.mocked(useDashboardReport).mockReturnValue({
      usageSupported: true,
      snapshot: null,
      statsError: true,
      loading: false,
      scanning: false,
      refresh: async () => {}
    })
    const failedMarkup = render()
    expect(failedMarkup).toContain('读取统计失败，可刷新重试')
    expect(failedMarkup).not.toContain('data-loading="true"')
  })

  it('keeps coherent snapshot range, charts, and agent switch mounted while a new query loads or errors', () => {
    vi.mocked(useDashboardReport).mockReturnValue({
      usageSupported: true,
      snapshot: makeSnapshot(),
      statsError: false,
      loading: true,
      scanning: false,
      refresh: async () => {}
    })
    const inFlight = render()
    expect(totalTokensValue(inFlight)).toBe('5万')
    expect(inFlight).toContain('近 7 天用量')
    expect(inFlight).toContain('token 构成')
    expect(inFlight).toContain('aria-label="Claude Code"')
    expect(inFlight).toContain('aria-label="Codex"')
    expect(inFlight).toContain('aria-busy="true"')
    expect(inFlight).toContain('data-loading="true"')

    // If a subsequent dashboard.stats query fails, surfaces the error banner above the retained coherent snapshot.
    vi.mocked(useDashboardReport).mockReturnValue({
      usageSupported: true,
      snapshot: makeSnapshot(),
      statsError: true,
      loading: false,
      scanning: false,
      refresh: async () => {}
    })
    const statsFailed = render()
    expect(statsFailed).toContain('读取统计失败，可刷新重试')
    expect(totalTokensValue(statsFailed)).toBe('5万')
    expect(statsFailed).not.toContain('data-loading="true"')
  })

  it('shows — placeholders instead of internal token fallback when usage fails, and preserves legacy fallback when unsupported', () => {
    vi.mocked(useDashboardReport).mockReturnValue({
      usageSupported: true,
      snapshot: makeSnapshot({ usage: null, usageError: true }),
      statsError: false,
      loading: false,
      scanning: false,
      refresh: async () => {}
    })
    const usageFailed = render()
    expect(usageFailed).toContain('读取用量失败，可刷新重试')
    expect(totalTokensValue(usageFailed)).toBe('—')
    expect(usageFailed).toContain('title="金额（已计价的请求）"')

    vi.mocked(useDashboardReport).mockReturnValue({
      usageSupported: false,
      snapshot: makeSnapshot({ usage: null, usageError: false, usedAgents: [] }),
      statsError: false,
      loading: false,
      scanning: false,
      refresh: async () => {}
    })
    const legacy = render()
    expect(totalTokensValue(legacy)).toBe('1.2万')
    expect(legacy).not.toContain('读取用量失败，可刷新重试')
  })
})
