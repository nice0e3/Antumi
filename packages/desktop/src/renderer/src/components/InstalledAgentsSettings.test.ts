import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, initialAgentCliStatus, ModelProvider, type AgentCliStatus, type AgentKind, type Environment, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { clearDraftModelChoice, InstalledAgentsSettings, RunSettingsDialog } from './InstalledAgentsSettings'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const check = (tool: AgentKind): Environment => ({ checks: [{ tool, status: 'ok', signedIn: null, version: '1.0.0', path: `/bin/${tool}` }], checkedAt: 0, searchPath: [] })
const render = () => renderToStaticMarkup(createElement(InstalledAgentsSettings))
const send = vi.fn()
const connection = (features: readonly string[]): RpcConnection => ({ ...createRpcClient(send), features, close() {}, closed: Promise.resolve() })

beforeEach(() => {
  send.mockClear()
  const rpc = connection(['chat-catalog-refresh'])
  useCore.setState({ ...useCore.getInitialState(), connection: 'connected', environment: check('dsh'), rpc }, true)
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  setLocale('zh-CN')
})

describe('InstalledAgentsSettings', () => {
  it('shows the custom-folder instructions only for ZCode missing on a Windows backend', () => {
    const environment: Environment = { ...check('zcode'), checks: [{ tool: 'zcode', status: 'missing', signedIn: null, version: null, path: null }] }
    const rpc = connection([])
    useCore.setState({ environment, rpc: { ...rpc, home: { path: 'C:\\Users\\me', windows: true } } })
    expect(render()).toContain('ZCode 已装在其他目录？')
    expect(render()).toContain('mklink /J')

    useCore.setState({ rpc: { ...rpc, home: { path: '/home/me', windows: false } } })
    expect(render()).not.toContain('mklink /J')

    useCore.setState({ environment: check('zcode'), rpc: { ...rpc, home: { path: 'C:\\Users\\me', windows: true } } })
    expect(render()).not.toContain('mklink /J')
  })

  it('offers an explicit model check without labelling unverified DSH as signed out', () => {
    const html = render()
    expect(html).toContain('已安装 · 本机模型未验证')
    expect(html).toContain('验证本机模型')
    expect(html).not.toContain('尚未确认登录状态')
    expect(html).not.toContain('登录：')
    expect(send).not.toHaveBeenCalled()
  })

  it('does not offer the catalog check for a disabled agent', () => {
    usePreferences.setState({ disabledAgents: ['dsh'] })
    expect(render()).not.toContain('验证本机模型')
  })

  it('offers a model-picker fallback when the core cannot refresh catalogs', () => {
    useCore.setState({ rpc: connection([]) })
    const html = render()
    expect(html).toContain('已安装 · 本机模型未验证')
    expect(html).toContain('沿用本机配置')
    expect(html).toContain('检查 DeepSeek Harness 的模型设置')
    expect(html).not.toContain('验证本机模型')
  })

  it('keeps the native check available alongside an Antumi provider', () => {
    const provider = ModelProvider.parse({ id: 'example', name: 'Example', preset: 'custom', anthropic: null,
      openai: { responsesUrl: 'https://example.com/v1', chatUrl: null },
      models: [{ id: 'model', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'model', smallModel: 'model', agents: ['dsh'], hasKey: true, revision: 1, createdAt: 0, updatedAt: 0 })
    useCore.setState({ modelProviders: [provider] })
    const html = render()
    expect(html).toContain('验证本机模型')
    expect(html).not.toContain('已安装 · 本机模型未验证')
  })

  it('offers a release Antumi was not checked with, naming the way back', () => {
    const status = (compatibility: AgentCliStatus['compatibility']): AgentCliStatus => ({ ...initialAgentCliStatus('dsh'), currentVersion: '1.0.0', latestVersion: '1.1.0',
      path: '/bin/dsh', channel: 'npm', availability: 'available', canUpgrade: true, checkedAt: 1, compatibility })
    useCore.setState({ rpc: connection(['agent-cli-maintenance']), agentCli: { dsh: status({ checkedVersion: '1.0.0', newer: 'latest', rollbackCommand: 'npm install -g dsh@1.0.0' }) } })
    const html = render()
    expect(html).toContain('可更新 1.1.0')
    expect(html).toContain('Antumi 验证到 1.0.0，还没验证过 1.1.0。')
    expect(html).toContain('npm install -g dsh@1.0.0')
    expect(html).toContain('>升级<')
    useCore.setState({ agentCli: { dsh: status({ checkedVersion: '0.9.0', newer: 'current', rollbackCommand: null }) } })
    expect(render()).toContain('已装的 1.0.0 还没经过 Antumi 验证（验证到 0.9.0）。用不了时可以退回 0.9.0。')
    useCore.setState({ agentCli: { dsh: status(null) } })
    expect(render()).not.toContain('验证过')
  })

  it('shows the terminal command beside an update Antumi cannot run, once, with no upgrade button', () => {
    const command = 'brew unlink opencode && brew install anomalyco/tap/opencode-v2'
    useCore.setState({ environment: check('opencode'), rpc: connection(['agent-cli-maintenance']), agentCli: { opencode: { ...initialAgentCliStatus('opencode'), currentVersion: '1.19.5', latestVersion: '2.4.4',
      path: '/opt/homebrew/bin/opencode', channel: 'homebrew', availability: 'available', canUpgrade: false, checkedAt: 1, upgradeCommand: command } } })
    const html = render()
    expect(html).toContain('可更新 2.4.4')
    expect(html).toContain('当前无法在 Antumi 内升级，可在终端运行：')
    expect(html.split(command.replace(/&/g, '&amp;')).length - 1).toBe(1)
    expect(html).not.toContain('>升级<')
  })

  it('keeps the account guidance for other agents', () => {
    useCore.setState({ environment: check('codex') })
    expect(render()).toContain('尚未确认登录状态')
    expect(render()).not.toContain('验证本机模型')
  })

  it('shows a backend switch hint only when no backend was explicitly chosen and a newer backend is installed', () => {
    const antigravityEnv = (active: string, available: string[]): Environment => ({
      checks: [{ tool: 'antigravity', status: 'ok', signedIn: true, version: active === 'managed-acp' ? '1.4.1' : '1.5.15', path: '/bin/agy', runtime: { active, available } }],
      checkedAt: 0,
      searchPath: []
    })
    const withBackends = (agentBackends: Record<string, string>) => ({
      ...useCore.getState().chatSettings,
      version: 1,
      agentBackends
    }) as ReturnType<typeof useCore.getState>['chatSettings']

    useCore.setState({
      environment: antigravityEnv('managed-acp', ['agy-cli', 'managed-acp']),
      chatSettings: withBackends({})
    })
    const html = render()
    // The row points at the gear; the dialog holds the switch and says it is above.
    expect(html).toContain('检测到本机已安装 agy 原生 ACP，可在齿轮里的运行设置中切换')
    expect(html).toContain('aria-label="Antigravity 运行设置"')
    expect(html).not.toContain('运行后端')
    const dialog = renderToStaticMarkup(createElement(RunSettingsDialog, { kind: 'antigravity', model: false, backend: { active: 'managed-acp', available: ['agy-cli', 'managed-acp'] }, extra: false, fetchCatalog: false, onClose() {} }))
    expect(dialog).toContain('运行后端')
    expect(dialog).toContain('检测到本机已安装 agy 原生 ACP，可在上方切换')

    // Users who explicitly picked standalone ACP Server should not keep seeing the hint.
    useCore.setState({ chatSettings: withBackends({ antigravity: 'managed-acp' }) })
    expect(render()).not.toContain('检测到本机已安装 agy 原生 ACP')

    useCore.setState({ environment: antigravityEnv('agy-cli', ['agy-cli', 'managed-acp']), chatSettings: withBackends({}) })
    expect(render()).not.toContain('检测到本机已安装 agy 原生 ACP')

    useCore.setState({ environment: antigravityEnv('managed-acp', ['managed-acp']), chatSettings: withBackends({}) })
    expect(render()).not.toContain('检测到本机已安装 agy 原生 ACP')
  })

  it('hides the default model control on older cores and reflects follow-default vs override when supported', () => {
    const dialog = () => renderToStaticMarkup(createElement(RunSettingsDialog, { kind: 'codex', model: true, extra: false, fetchCatalog: false, onClose() {} }))
    useCore.setState({
      environment: check('codex'),
      chatSettings: { promptSuggestions: true }
    })
    expect(render()).not.toContain('默认模型')
    // Neither a default model nor fields of its own: no runtime settings to open.
    expect(render()).not.toContain('Codex 运行设置')

    useCore.setState({
      chatSettings: { promptSuggestions: true, agentDefaultModels: {} }
    })
    // The model lives behind the row's gear, not in the row.
    expect(render()).toContain('aria-label="Codex 运行设置"')
    expect(render()).not.toContain('默认模型')
    const followHtml = dialog()
    expect(followHtml).toContain('默认模型')
    expect(followHtml).toContain('未单独指定时，使用该工具自身的默认模型。')

    useCore.setState({
      chatSettings: { promptSuggestions: true, agentDefaultModels: { codex: { model: 'gpt-6.3-astra', effort: 'high' } } }
    })
    const overrideHtml = dialog()
    expect(overrideHtml).toContain('gpt-6.3-astra')
    expect(overrideHtml).toContain('高')
    expect(overrideHtml).toContain('仅在 Antumi 内对新对话、委派和任务生效，不修改该工具的本地配置。')
  })

  it('sums up updates in the installed heading and gives each row one action for its state', () => {
    const environment: Environment = { checks: [
      { tool: 'codex', status: 'ok', signedIn: true, version: '1.0.0', path: '/bin/codex' },
      { tool: 'claude', status: 'ok', signedIn: true, version: '2.0.0', path: '/bin/claude' }
    ], checkedAt: 0, searchPath: [] }
    const cli = (agent: AgentKind, path: string, extra: Partial<AgentCliStatus>): AgentCliStatus => ({ ...initialAgentCliStatus(agent), currentVersion: '1.0.0', latestVersion: '1.1.0',
      path, channel: 'npm', availability: 'available', canUpgrade: true, checkedAt: 1, ...extra })
    useCore.setState({ environment, rpc: connection(['agent-cli-maintenance']), agentCli: { codex: cli('codex', '/bin/codex', {}), claude: cli('claude', '/bin/claude', {}) } })
    const html = render()
    expect(html).toContain('2 个可更新')
    expect(html).toContain('可更新 1.1.0')
    expect(html.split('>升级<').length - 1).toBe(2)

    useCore.setState({ agentCli: { codex: cli('codex', '/bin/codex', { phase: 'running' }), claude: cli('claude', '/bin/claude', { availability: 'current' }) } })
    const running = render()
    expect(running).toContain('1 个可更新')
    expect(running).toContain('正在升级…')
    expect(running).toContain('停止升级')
    expect(running).not.toContain('>升级<')
    expect(running).toContain('>已就绪<')
  })

  it('names what an agent needs in a short status and keeps the full sentence in its folded part', () => {
    useCore.setState({ environment: { checks: [{ tool: 'codex', status: 'ok', signedIn: false, version: '1.0.0', path: '/bin/codex' }], checkedAt: 0, searchPath: [] } })
    const html = render()
    expect(html).toContain('>需登录<')
    expect(html).toContain('需要登录账号')
    expect(html).toMatch(/class="agent-item-body" hidden=""/)
    // Signing in is a terminal step: the row's button opens the instruction rather than copying it.
    expect(html).toContain('>登录</button>')
  })

  it('opens a row whose upgrade failed', () => {
    useCore.setState({ environment: check('codex'), rpc: connection(['agent-cli-maintenance']), agentCli: { codex: { ...initialAgentCliStatus('codex'), path: '/bin/codex', channel: 'npm',
      availability: 'available', canUpgrade: true, checkedAt: 1, phase: 'error', error: 'agent-cli-network' } } })
    const html = render()
    expect(html).toContain('升级或检查未完成')
    expect(html).toContain('未能查询最新版本')
    expect(html).not.toMatch(/class="agent-item-body" hidden=""/)
  })

  it('shows agents to install as cards whose code reads as code', () => {
    useCore.setState({ environment: { checks: [
      { tool: 'claude', status: 'ok', signedIn: true, version: '2.0.0', path: '/bin/claude' },
      { tool: 'codex', status: 'missing', signedIn: null, version: null, path: null }
    ], checkedAt: 0, searchPath: [] } })
    const html = render()
    expect(html).toContain('class="agent-install-card"')
    expect(html).toContain('<code>codex app-server</code>')
    expect(html).not.toContain('`codex app-server`')
    expect(html).toContain('npm install -g @openai/codex')
  })

  it('shows an install instruction in words as text on a card', () => {
    useCore.setState({ environment: { checks: [
      { tool: 'claude', status: 'ok', signedIn: true, version: '2.0.0', path: '/bin/claude' },
      { tool: 'hermes', status: 'missing', signedIn: null, version: null, path: null }
    ], checkedAt: 0, searchPath: [] } })
    expect(render()).toMatch(/class="environment-fix" data-prose="true"><span>安装：<\/span><code>安装 Hermes Agent/)
  })

  it('clears stale draftChoices model/effort while preserving remembered permission mode and other agents', () => {
    usePreferences.setState({
      ...DEFAULT_PREFERENCES,
      draftChoices: {
        codex: { mode: 'plan', model: 'gpt-6.3-astra', effort: 'high' },
        claude: { model: 'opus', effort: 'low' }
      }
    })
    clearDraftModelChoice('codex')
    expect(usePreferences.getState().draftChoices).toEqual({
      codex: { mode: 'plan' },
      claude: { model: 'opus', effort: 'low' }
    })
    clearDraftModelChoice('claude')
    expect(usePreferences.getState().draftChoices).toEqual({
      codex: { mode: 'plan' }
    })
  })
})
