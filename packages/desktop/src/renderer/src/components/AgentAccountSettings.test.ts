import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import type { AgentAccount, AgentKind, AgentUsage, Environment, EnvironmentCheck } from '@antumi/protocol'
import { useCore } from '../core-store'
import { accountPickerOptions } from './AccountPicker'
import { AgentAccountSettings } from './AgentAccountSettings'

vi.mock('zustand', async (original) => {
  const actual = await original<typeof import('zustand')>()
  return { ...actual, create: <T>() => (initializer: StateCreator<T>) => {
    const store = actual.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const account = (agent: AgentKind, overrides: Partial<AgentAccount> = {}): AgentAccount => ({ id: 'default', agent, label: null, email: null, plan: null, signedIn: false, createdAt: 0, ...overrides })
const check = (tool: AgentKind, status: EnvironmentCheck['status']): EnvironmentCheck => ({ tool, status, path: status === 'missing' ? null : `/bin/${tool}`, version: null, signedIn: null })
const environment: Environment = { checks: [check('claude', 'ok'), check('codex', 'ok'), check('codebuddy', 'missing')], searchPath: [], checkedAt: 0 }
const render = () => renderToStaticMarkup(createElement(AgentAccountSettings))

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  useCore.setState({ connection: 'connected', environment, accounts: { accounts: [account('claude'), account('codex'), account('codebuddy')], active: {}, autoSwitch: true } })
})

describe('account settings availability', () => {
  it('shows account controls only for installed agents', () => {
    const html = render()
    expect(html).toContain('添加 Claude Code 账号')
    expect(html).toContain('添加 Codex 账号')
    expect(html).not.toContain('CodeBuddy')
    expect(html.match(/class="account-agent-group"/g)).toHaveLength(2)
  })

  it('does not treat a desktop application without its CLI as installed', () => {
    useCore.setState({ environment: { ...environment, detectedAgents: [{ id: 'codebuddy', name: 'CodeBuddy', locations: [{ source: 'application', path: '/Applications/CodeBuddy.app' }] }] } })
    expect(render()).not.toContain('CodeBuddy')
  })

  it('does not offer an agent the connected core has no accounts for', () => {
    useCore.setState({ environment: { ...environment, checks: [check('claude', 'ok'), check('codebuddy', 'ok')] }, accounts: { accounts: [account('claude')], active: {}, autoSwitch: true } })
    expect(render()).not.toContain('CodeBuddy')
    expect(render()).toContain('添加 Claude Code 账号')
  })

  it('keeps a detected CLI available when its version probe is inconclusive', () => {
    useCore.setState({ environment: { ...environment, checks: [check('codebuddy', 'unknown')] } })
    expect(render()).toContain('aria-label="CodeBuddy"')
  })

  it('offers sign-in for a detected Cursor CLI even with no managed accounts', () => {
    const cursor = { ...check('cursor', 'ok'), nativeAccountLogin: true as const }
    useCore.setState({ environment: { ...environment, checks: [{ ...cursor, signedIn: false }] } })
    const html = render()
    expect(html).toContain('aria-label="Cursor"')
    expect(html).toContain('>登录</button>')
    expect(html).not.toContain('添加 Cursor 账号')
    useCore.setState({ environment: { ...environment, checks: [{ ...cursor, signedIn: true }] } })
    expect(render()).toContain('已登录')
    expect(render()).not.toContain('>登录</button>')
  })

  it('waits for installation checks before offering sign-in', () => {
    useCore.setState({ environment: null })
    expect(render()).toContain('正在读取账号')
    expect(render()).not.toContain('account-agent-group')
  })

  it('offers installation when no account-capable CLI is installed', () => {
    useCore.setState({ environment: { ...environment, checks: [check('claude', 'missing'), check('codex', 'missing'), check('codebuddy', 'missing')] } })
    const html = render()
    expect(html).toContain('查看外部智能体')
    expect(html).not.toContain('account-agent-group')
    expect(html).not.toContain('添加 CodeBuddy 账号')
  })

  it('shows a zero balance without a usage meter and reads check-in for a China account with a token', () => {
    const usage: AgentUsage = { agent: 'workbuddy', account: 'cn', status: 'ok', plan: null, error: null, updatedAt: Date.now(), resetCredits: null,
      windows: [], wallet: { balance: '0', hasCredits: false, unlimited: false } }
    useCore.setState({
      rpc: { features: ['account-credits', 'account-checkin-status'] } as never,
      environment: { ...environment, checks: [check('workbuddy', 'ok')] },
      accounts: { accounts: [account('workbuddy', { id: 'cn', edition: 'china', signedIn: true, credits: true, checkin: true })], active: {}, autoSwitch: true },
      accountUsage: [usage]
    })
    const html = render()
    expect(html).toContain('今日签到')
    expect(html).toContain('正在查询签到状态…')
    expect(html).toContain('class="settings-quota-value">0</span>')
    expect(html).not.toContain('<meter')
  })

  it.each([true, false])('keeps one token hint for a China account (signedIn=%s) and no check-in hint for an international account', (signedIn) => {
    useCore.setState({
      rpc: { features: ['account-credits', 'account-checkin-status'] } as never,
      environment: { ...environment, checks: [check('workbuddy', 'ok')] },
      accounts: { accounts: [
        account('workbuddy', { id: 'cn', edition: 'china', signedIn }),
        account('workbuddy', { id: 'intl', edition: 'international', signedIn: true, credits: true })
      ], active: {}, autoSwitch: true }
    })
    const html = render()
    expect(html.match(/没有填令牌/g)).toHaveLength(1)
    expect(html).toContain('没有填令牌，读不到余额和签到状态')
    expect(html).not.toContain('今日签到')
    expect(html).not.toContain('这个版本没有每日签到')
  })

  it('reads check-in for a signed-in TRAE account of the China site with its own sign-in, with its own hint and no token to give', () => {
    useCore.setState({
      rpc: { features: ['account-checkin-status', 'account-own-checkin'] } as never,
      environment: { ...environment, checks: [check('trae', 'ok')] },
      accounts: { accounts: [
        account('trae', { signedIn: true, checkin: false }),
        account('trae', { id: 'abroad', site: 'intl', signedIn: true }),
        account('trae', { id: 'out', site: 'cn', signedIn: false, checkin: false })
      ], active: {}, autoSwitch: true, checkinAgents: ['trae'] }
    })
    const html = render()
    expect(html).toContain('启用 TRAE 签到')
    expect(html.match(/今日签到/g)).toHaveLength(1)
    expect(html.match(/每天自动签到/g)).toHaveLength(1)
    expect(html).toContain('一台电脑一天只能给一个账号签到')
    expect(html).not.toContain('WorkBuddy 的活动条款')
    expect(html).not.toContain('令牌')
  })

  it('says which site each TRAE account is at, and offers the user’s own check-in only once it reads as the China site', () => {
    useCore.setState({
      rpc: { features: ['account-checkin-status', 'account-own-checkin'] } as never,
      environment: { ...environment, checks: [check('trae', 'ok')] },
      accounts: { accounts: [
        account('trae', { signedIn: true, site: 'intl', checkin: false }),
        account('trae', { id: 'work', label: '工作', email: 'me@work.com', site: 'cn', signedIn: true, checkin: false })
      ], active: {}, autoSwitch: true, checkinAgents: ['trae'] }
    })
    const html = render()
    expect(html).toContain('国际版（trae.ai）')
    expect(html).toContain('me@work.com · 国内版（trae.cn）')
    expect(html.match(/今日签到/g)).toHaveLength(1)
    expect(html).not.toContain('这个版本没有每日签到')
  })

  it('offers TRAE check-in behind its own switch, off by default, and reads nothing for it until that is on', () => {
    useCore.setState({
      rpc: { features: ['account-checkin-status', 'account-own-checkin'] } as never,
      environment: { ...environment, checks: [check('trae', 'ok')] },
      accounts: { accounts: [account('trae', { signedIn: true, site: 'cn', checkin: false })], active: {}, autoSwitch: true }
    })
    const html = render()
    expect(html).toContain('启用 TRAE 签到')
    // Beside auto-switch, which is on, the only switch is this one, and it is off.
    expect(html.match(/role="switch"/g)).toHaveLength(2)
    expect(html.match(/role="switch"[^>]*checked=""/g)).toHaveLength(1)
    expect(html).not.toContain('今日签到')
    expect(html).not.toContain('每天自动签到')
  })

  it('shows no TRAE check-in to a core that cannot read it with the account’s sign-in', () => {
    useCore.setState({
      rpc: { features: ['account-checkin-status'] } as never,
      environment: { ...environment, checks: [check('trae', 'ok')] },
      accounts: { accounts: [account('trae', { signedIn: true })], active: {}, autoSwitch: true }
    })
    expect(render()).not.toContain('今日签到')
    expect(render()).not.toContain('每天自动签到')
    expect(render()).not.toContain('启用 TRAE 签到')
  })

  it('shows checking and failed states cleanly without flashing not-signed-in, disables unconfirmed options in AccountPicker, and preserves follow-active recovery', () => {
    const accountsState = {
      accounts: [
        account('claude', { id: 'default', signedIn: true, authState: 'signed-in', email: 'ok@test' }),
        account('claude', { id: 'work', label: '工作', signedIn: false, authState: 'checking' }),
        account('qoder', { id: 'default', signedIn: false, authState: 'failed' })
      ],
      active: { claude: 'default', qoder: 'default' },
      autoSwitch: true
    }
    useCore.setState({
      environment: { ...environment, checks: [check('claude', 'ok'), check('qoder', 'ok')] },
      accounts: accountsState
    })
    const settingsHtml = render()
    expect(settingsHtml).toContain('确认中')
    expect(settingsHtml).toContain('校验失败')
    expect(settingsHtml).not.toContain('未登录')

    const checkingPicker = accountPickerOptions(accountsState, 'claude', null)
    expect(checkingPicker).not.toBeNull()
    expect(checkingPicker!.options.map((opt) => ({ value: opt.value, disabled: Boolean(opt.disabled), description: opt.description }))).toEqual([
      { value: '', disabled: false, description: '跟随状态栏的当前账号（ok@test）' },
      { value: 'default', disabled: false, description: null },
      { value: 'work', disabled: true, description: '确认中' }
    ])

    // A previously picked account whose verification failed stays visible with its status while follow-active stays enabled.
    const failedPicker = accountPickerOptions(accountsState, 'qoder', 'default')
    expect(failedPicker).not.toBeNull()
    expect(failedPicker!.options.map((opt) => ({ value: opt.value, disabled: Boolean(opt.disabled), description: opt.description }))).toEqual([
      { value: '', disabled: false, description: '跟随状态栏的当前账号（本机账号）' },
      { value: 'default', disabled: true, description: '校验失败' }
    ])
  })
})
