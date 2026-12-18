import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentUsage, ProviderPlanUsage } from '@antumi/protocol'
import { SettingsQuotaReadout } from './SettingsQuotaReadout'

const preference = vi.hoisted(() => ({ remaining: false }))
vi.mock('../preferences', () => ({ usePreferences: (select: (state: { usageDisplay: 'used' | 'remaining' }) => unknown) => select({ usageDisplay: preference.remaining ? 'remaining' : 'used' }) }))
const now = 1_800_000_000_000
const usage: AgentUsage = { agent: 'codex', status: 'ok', plan: 'team', error: null, updatedAt: now, resetCredits: null,
  windows: [{ kind: 'session', model: null, usedPercent: 90, windowMinutes: 300, resetsAt: now + 3_600_000 }] }
const render = (value?: AgentUsage) => renderToStaticMarkup(createElement(SettingsQuotaReadout, { usage: value }))
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); preference.remaining = false })
afterEach(() => vi.useRealTimers())

describe('settings quota readings', () => {
  it('never presents missing or signed-out readings as zero usage', () => {
    expect(render()).toContain('还没有额度数据')
    expect(render()).not.toContain('<meter')
    // A signed-in answer with nothing in it (an older CLI) is as empty as no answer at all.
    expect(render({ ...usage, windows: [] })).toContain('还没有额度数据')
    expect(render({ ...usage, status: 'signed-out' })).toContain('未登录')
    expect(render({ ...usage, status: 'signed-out' })).not.toContain('<meter')
  })
  it('keeps urgency based on spent quota when the display changes to remaining', () => {
    preference.remaining = true
    const html = render(usage)
    expect(html).toContain('data-level="critical"')
    expect(html).toContain('value="10"')
    expect(html).toContain('剩 10%')
  })
  it('marks retained readings as outdated after a refresh or authentication failure', () => {
    expect(render({ ...usage, status: 'error', error: 'auth-expired' })).toContain('登录已过期')
    expect(render({ ...usage, status: 'error', error: 'network' })).toContain('刷新失败')
    expect(render({ ...usage, status: 'error', error: 'network' })).toContain('<meter')
  })
  it('reads a provider plan, whose refused key is fixed under the provider', () => {
    const plan: ProviderPlanUsage = { status: 'error', error: 'auth-expired', plan: 'Plus', updatedAt: now, windows: usage.windows }
    const html = renderToStaticMarkup(createElement(SettingsQuotaReadout, { usage: plan, authExpired: 'Key 无效' }))
    expect(html).toContain('Key 无效')
    expect(html).not.toContain('登录已过期')
    expect(html).toContain('<meter')
  })
  it('shows a wallet and a subscription even when the service reports no windows', () => {
    const html = render({ ...usage, windows: [], wallet: { balance: '12.5', hasCredits: true, unlimited: false }, subscription: { status: 'none', remainingPercent: null, endsAt: null } })
    expect(html).toContain('额度余额')
    expect(html).toContain('12.5')
    expect(html).toContain('订阅')
    expect(html).toContain('无有效订阅')
    expect(html).not.toContain('<meter')
    expect(html).not.toContain('还没有额度数据')
  })
  it('keeps a balance of zero apart from one the service left out', () => {
    expect(render({ ...usage, windows: [], wallet: { balance: '0', hasCredits: true, unlimited: false } })).toContain('>0<')
    expect(render({ ...usage, windows: [], wallet: { balance: null, hasCredits: true, unlimited: false } })).toContain('服务未提供余额')
    expect(render({ ...usage, windows: [], wallet: { balance: null, hasCredits: false, unlimited: true } })).toContain('无限')
  })
  it('does not show a spent meter once the window is past its reset time', () => {
    const html = render({ ...usage, windows: [{ kind: 'session', model: null, usedPercent: 90, windowMinutes: 300, resetsAt: now - 1 }] })
    expect(html).toContain('即将重置')
    expect(html).not.toContain('<meter')
  })
})
