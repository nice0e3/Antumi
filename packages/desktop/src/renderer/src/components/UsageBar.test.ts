import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import type { AgentKind, AgentUsage, ModelProvider, ProviderPlanUsage } from '@antumi/protocol'
import { useCore } from '../core-store'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { UsageBar } from './UsageBar'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const session = { kind: 'session' as const, model: null, usedPercent: 10, windowMinutes: 300, resetsAt: null }
const reading = (agent: AgentKind, status: AgentUsage['status'] = 'ok'): AgentUsage => ({ agent, status, plan: null, error: null, updatedAt: Date.now(), resetCredits: null, windows: status === 'ok' ? [session] : [] })
const walletOnly = (agent: AgentKind): AgentUsage => ({ ...reading(agent), windows: [], wallet: { balance: '12.5', hasCredits: true, unlimited: false }, subscription: { status: 'none', remainingPercent: null, endsAt: null } })
const render = () => renderToStaticMarkup(createElement(UsageBar))
const provider = (planUsage?: ProviderPlanUsage): ModelProvider => ({
  id: 'minimax-cn-1', name: 'MiniMax 套餐', preset: 'minimax-cn', anthropic: null, openai: null,
  models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }], defaultModel: 'm', smallModel: 'm', agents: [],
  hasKey: true, revision: 1, createdAt: 0, updatedAt: 0, ...(planUsage ? { planUsage } : {})
})
const plan = (changes: Partial<ProviderPlanUsage> = {}): ProviderPlanUsage => ({ status: 'ok', windows: [{ ...session, usedPercent: 35 }], plan: 'Plus', error: null, updatedAt: Date.now(), ...changes })

beforeEach(() => {
  useCore.setState({ ...useCore.getInitialState(), usage: { claude: reading('claude'), codex: reading('codex') } }, true)
  usePreferences.setState({ ...DEFAULT_PREFERENCES, quotaAdvice: false }, true)
})

describe('status bar usage visibility', () => {
  it('shows every reported Agent by default and hides only the selected one', () => {
    expect(render()).toContain('aria-label="Claude Code"')
    expect(render()).toContain('aria-label="Codex"')
    const usage = useCore.getState().usage
    usePreferences.setState({ hiddenUsageAgents: ['claude'] })
    expect(render()).not.toContain('Claude Code')
    expect(render()).toContain('aria-label="Codex"')
    expect(useCore.getState().usage).toBe(usage)
  })

  it('renders nothing when every reported Agent is hidden, without a sign-in warning', () => {
    usePreferences.setState({ hiddenUsageAgents: ['claude', 'codex'] })
    expect(render()).toBe('')
  })

  it('keeps individual choices when the main switch is turned off and back on', () => {
    usePreferences.setState({ showUsage: false, hiddenUsageAgents: ['claude'] })
    expect(render()).toBe('')
    usePreferences.setState({ showUsage: true })
    expect(render()).not.toContain('Claude Code')
    expect(render()).toContain('aria-label="Codex"')
  })

  it('only names visible Agents in a sign-in hint', () => {
    useCore.setState({ usage: { claude: reading('claude', 'signed-out'), codex: reading('codex', 'signed-out') } })
    usePreferences.setState({ hiddenUsageAgents: ['claude'] })
    expect(render()).toContain('未检测到 Codex 的登录')
    expect(render()).not.toContain('Claude Code')
  })

  it('shows a reading that is only a wallet, and hides one with nothing to show', () => {
    useCore.setState({ usage: { claude: walletOnly('claude') } })
    expect(render()).toContain('12.5')
    // An older CLI that answered nothing is no sign-in failure, and draws no segment.
    useCore.setState({ usage: { claude: { ...reading('claude'), windows: [] } } })
    expect(render()).toBe('')
  })

  it('keeps a failed read with nothing read yet, so its warning still shows', () => {
    useCore.setState({ usage: { claude: { ...reading('claude', 'error'), error: 'auth-expired' } } })
    expect(render()).toContain('usage-stale')
  })

  it('shows a provider plan beside the agents, hidden by its own choice and the main switch', () => {
    useCore.setState({ modelProviders: [provider(plan()), { ...provider(), id: 'other', name: '无读数' }] })
    expect(render()).toContain('aria-label="MiniMax 套餐"')
    expect(render()).toContain('35%')
    expect(render()).not.toContain('无读数')
    usePreferences.setState({ hiddenUsageProviders: ['minimax-cn-1'] })
    expect(render()).not.toContain('MiniMax 套餐')
    usePreferences.setState({ hiddenUsageProviders: [], showUsage: false })
    expect(render()).toBe('')
  })

  it('shows a plan alone when every agent is hidden, and its refused key as one to update', () => {
    usePreferences.setState({ hiddenUsageAgents: ['claude', 'codex'] })
    useCore.setState({ modelProviders: [provider(plan({ status: 'error', error: 'auth-expired', windows: [] }))] })
    const html = render()
    expect(html).toContain('usage-stale')
    expect(html).toContain('Key 无效或已过期')
    expect(html).not.toContain('Claude Code')
  })
})
