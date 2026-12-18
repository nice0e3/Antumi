import { describe, expect, it } from 'vitest'
import type { AgentUsage, ModelProvider, ProviderPlanUsage, UsageWindow } from '@antumi/protocol'
import { clock } from './chat-text'
import { fill, strings } from './i18n'
import { exhaustedText, hasNewApiQuota, hasPlanUsage, planErrorText, quotaProviders, quotaRows, resetText, shownProviderPlans, shownQuotas, usedText, windowName } from './quota-text'

// In whichever language the test machine runs: the words come from strings, the logic is checked.

const NOW = new Date(2026, 10, 14, 12, 0).getTime()
const HOUR = 3_600_000

function window(patch: Partial<UsageWindow> = {}): UsageWindow {
  return { kind: 'session', model: null, usedPercent: 40, windowMinutes: 300, resetsAt: NOW + 2 * HOUR, ...patch }
}

function usage(patch: Partial<AgentUsage> = {}): AgentUsage {
  return { agent: 'claude', status: 'ok', windows: [window()], plan: null, error: null, updatedAt: NOW, resetCredits: null, ...patch }
}

function planUsage(patch: Partial<ProviderPlanUsage> = {}): ProviderPlanUsage {
  return { status: 'ok', windows: [window()], plan: 'pro', error: null, updatedAt: NOW, ...patch }
}

function provider(patch: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'zhipu-glm-coding-1',
    name: '智谱 GLM Coding Plan',
    preset: 'zhipu-glm-coding',
    anthropic: { baseUrl: 'https://open.bigmodel.cn/api/anthropic', auth: 'auth_token', env: {} },
    openai: null,
    models: [{ id: 'glm-5.3', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
    defaultModel: 'glm-5.3',
    smallModel: 'glm-5.3',
    agents: ['claude'],
    hasKey: true,
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch
  }
}

describe('wording usage limits', () => {
  it('names a window by its period, and by its model where it has one', () => {
    expect(windowName(window())).toBe(strings.quotaSession)
    expect(windowName(window({ kind: 'weekly', model: 'Opus' }))).toBe(`Opus ${strings.quotaWeekly}`)
  })

  it('says a reset within a day as how long is left, further off as when', () => {
    const inMinutes = fill(strings.quotaResetsIn, { when: fill(strings.durationMinutes, { minutes: 40 }) })
    expect(resetText(window({ resetsAt: NOW + 40 * 60_000 }), NOW)).toBe(inMinutes)
    expect(resetText(window({ resetsAt: NOW + 2.5 * HOUR }), NOW)).toBe(fill(strings.quotaResetsIn, { when: fill(strings.durationHours, { hours: 2 }) }))
    const later = NOW + 50 * HOUR
    expect(resetText(window({ resetsAt: later }), NOW)).toBe(fill(strings.quotaResetsAt, { time: clock(later, NOW) }))
    expect(resetText(window({ resetsAt: later }), NOW, true)).toBe(fill(strings.quotaResetsIn, { when: fill(strings.durationDays, { days: 2 }) }))
    expect(resetText(window({ resetsAt: NOW - 1 }), NOW)).toBe(strings.quotaResetting)
    expect(resetText(window({ resetsAt: null }), NOW)).toBe('')
  })

  it('says a window at its cap is used up', () => {
    expect(usedText(window({ usedPercent: 71.6 }))).toBe(fill(strings.quotaUsed, { percent: 72 }))
    expect(usedText(window({ usedPercent: 100 }))).toBe(strings.quotaSpent)
  })

  it('shows each agent by its tightest window, and none that is signed out or unread', () => {
    const weekly = window({ kind: 'weekly', usedPercent: 85, windowMinutes: 10_080, resetsAt: NOW + 72 * HOUR })
    const shown = shownQuotas([
      usage({ windows: [window(), weekly] }),
      usage({ agent: 'codex', status: 'signed-out' }),
      usage({ agent: 'opencode', windows: [] })
    ], NOW)
    expect(shown.map((each) => [each.usage.agent, each.verdict.window.kind])).toEqual([['claude', 'weekly']])
  })

  it('warns of an agent only once a cap is reached, and of a model’s own cap only for that model', () => {
    expect(exhaustedText(usage(), null, NOW)).toBeNull()
    const spent = usage({ windows: [window({ usedPercent: 100 })] })
    expect(exhaustedText(spent, null, NOW)).toBe(fill(strings.quotaExhaustedResets, { window: strings.quotaSession, time: clock(NOW + 2 * HOUR, NOW) }))
    const opus = usage({ windows: [window({ kind: 'weekly', model: 'Opus', usedPercent: 100, resetsAt: null })] })
    expect(exhaustedText(opus, 'claude-sonnet Sonnet 5.5', NOW)).toBeNull()
    expect(exhaustedText(opus, 'claude-opus Opus 5.5', NOW)).toBe(fill(strings.quotaExhausted, { window: `Opus ${strings.quotaWeekly}` }))
    expect(exhaustedText(undefined, null, NOW)).toBeNull()
    expect(exhaustedText(planUsage({ windows: [window({ usedPercent: 100 })] }), null, NOW))
      .toBe(fill(strings.quotaExhaustedResets, { window: strings.quotaSession, time: clock(NOW + 2 * HOUR, NOW) }))
  })

  it('prefers planUsage over New API quota, which an older core still reports on a coding plan', () => {
    const weekly = window({ kind: 'weekly', usedPercent: 75, windowMinutes: 10_080, resetsAt: NOW + 72 * HOUR })
    const glmWithBoth = provider({
      newApiThreshold: 50_000,
      newApiQuota: { status: 'failed' },
      planUsage: planUsage({ windows: [window({ usedPercent: 20 }), weekly] })
    })
    const glmWaiting = provider({ id: 'zhipu-2' })
    const customNewApi = provider({ id: 'custom-1', name: 'Relay', preset: 'custom', newApiThreshold: 50_000, newApiQuota: { status: 'ok', key: 120, balance: 500 } })

    expect(hasPlanUsage(glmWithBoth)).toBe(true)
    expect(hasNewApiQuota(glmWithBoth)).toBe(false)
    expect(hasPlanUsage(glmWaiting)).toBe(false)
    expect(hasNewApiQuota(glmWaiting)).toBe(false)
    expect(hasPlanUsage(customNewApi)).toBe(false)
    expect(hasNewApiQuota(customNewApi)).toBe(true)

    expect(quotaProviders([glmWithBoth, glmWaiting, customNewApi]).map((p) => p.id)).toEqual(['zhipu-glm-coding-1', 'custom-1'])
    expect(shownProviderPlans([glmWithBoth, glmWaiting, customNewApi], NOW).map((entry) => [entry.provider.id, entry.window?.kind])).toEqual([
      ['zhipu-glm-coding-1', 'weekly']
    ])
  })

  it('surfaces coding plan refresh errors cleanly with or without cached windows', () => {
    const authFailed = provider({ planUsage: planUsage({ status: 'error', windows: [], error: 'auth-expired' }) })
    const requestFailed = provider({ id: 'zhipu-3', planUsage: planUsage({ status: 'error', windows: [window()], error: 'request-failed' }) })

    expect(hasPlanUsage(authFailed)).toBe(true)
    expect(planErrorText(authFailed.planUsage!)).toBe(strings.quotaKeyRejected)
    expect(planErrorText(requestFailed.planUsage!)).toBe(strings.quotaRefreshFailed)
    expect(planErrorText(planUsage())).toBeNull()
    expect(shownProviderPlans([authFailed, requestFailed], NOW).map((entry) => [entry.provider.id, entry.window?.kind ?? null])).toEqual([
      ['zhipu-glm-coding-1', null],
      ['zhipu-3', 'session']
    ])
  })

  it('lists one row per agent account and provider, each by its tightest window, for the quota screen to open', () => {
    const weekly = window({ kind: 'weekly', usedPercent: 85, windowMinutes: 10_080, resetsAt: NOW + 72 * HOUR })
    const rows = quotaRows([
      usage({ windows: [window(), weekly] }),
      usage({ account: 'work', windows: [window({ usedPercent: 10 })] }),
      usage({ agent: 'codex', status: 'signed-out' })
    ], [
      provider({ planUsage: planUsage({ status: 'error', windows: [], error: 'auth-expired' }) }),
      provider({ id: 'custom-1', name: 'Relay', preset: 'custom', newApiThreshold: 50_000, newApiQuota: { status: 'ok', key: 120, balance: 500 } }),
      provider({ id: 'zhipu-2' })
    ], NOW)
    expect(rows.map((row) => [row.target, row.window?.kind ?? null])).toEqual([
      ['claude/default', 'weekly'], ['claude/work', 'session'], ['provider/zhipu-glm-coding-1', null], ['provider/custom-1', null]
    ])
    expect(rows[1]?.name).toMatch(/ · work$/)
    expect(rows[2]?.error).toBe(strings.quotaKeyRejected)
    expect(rows[3]?.lines.length).toBeGreaterThan(0)
  })
})
