import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, MODEL_PROVIDER_PRESETS, type ModelProvider, type ModelProviderProbe, type RpcConnection } from '@antumi/protocol'
import { refreshModelProviderQuota, useCore } from '../core-store'
import { useProviderProbes } from '../provider-probes'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { canRefreshProviderQuota, draftOf, draftOfPreset, inputOf, ModelProviderSettings, ProviderForm, providerStatus } from './ModelProviderSettings'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (original) => {
  const actual = await original<typeof import('zustand')>()
  return { ...actual, create: <T>() => (initializer: StateCreator<T>) => {
    const store = actual.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

function connect(features: string[]): void {
  const rpc: RpcConnection = { ...createRpcClient(() => {}), features, close() {}, closed: new Promise(() => {}) }
  useCore.setState({ ...useCore.getInitialState(), connection: 'connected', rpc }, true)
}

function makeRpc(features: readonly string[], onCall?: (frame: { id: number; method: string; params: unknown }, client: ReturnType<typeof createRpcClient>) => void): RpcConnection {
  let client!: ReturnType<typeof createRpcClient>
  client = createRpcClient((raw) => {
    const frame: unknown = JSON.parse(raw)
    if (onCall && typeof frame === 'object' && frame !== null && 'id' in frame && 'method' in frame && 'params' in frame && typeof frame.id === 'number' && typeof frame.method === 'string') {
      onCall({ id: frame.id, method: frame.method, params: frame.params }, client)
    }
  })
  return { ...client, features, close() {}, closed: Promise.resolve() }
}

const geminiProvider = (): ModelProvider => ({
  id: 'gemini-custom',
  name: 'Gemini',
  preset: 'custom',
  anthropic: null,
  openai: null,
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com' },
  models: [{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'gemini-2.5-pro',
  smallModel: 'gemini-2.5-pro',
  agents: ['antigravity'],
  headers: {},
  smallJobs: 'provider',
  hasKey: true,
  revision: 1,
  createdAt: 1,
  updatedAt: 1
})

const customProvider = (changes: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'custom-1',
  name: 'My New API',
  preset: 'custom',
  anthropic: { baseUrl: 'https://relay.example.com/anthropic', auth: 'auth_token', env: {} },
  openai: null,
  models: [{ id: 'claude-sonnet-4-5', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'claude-sonnet-4-5',
  smallModel: 'claude-sonnet-4-5',
  agents: ['claude'],
  hasKey: true,
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  newApiThreshold: 50_000,
  newApiQuota: { status: 'ok', key: 12_000, balance: 80_000 },
  ...changes
})

const presetProvider = (changes: Partial<ModelProvider> = {}): ModelProvider => ({
  ...customProvider(),
  id: 'zhipu-1',
  name: '智谱 GLM',
  preset: 'zhipu-glm-coding',
  newApiThreshold: undefined,
  newApiQuota: undefined,
  ...changes
})

const renderSettings = () => renderToStaticMarkup(createElement(ModelProviderSettings))

beforeEach(() => {
  setLocale('zh-CN')
  usePreferences.setState(DEFAULT_PREFERENCES, true)
})

describe('ModelProviderSettings Gemini support', () => {
  it('enables fetching models and saving for a Gemini-only custom provider when core supports it', () => {
    connect(['model-providers', 'model-provider-models', 'model-provider-gemini'])
    const html = renderToStaticMarkup(createElement(ProviderForm, { initial: draftOf(geminiProvider()), onDone() {} }))
    expect(html).toContain('Gemini API 地址')
    expect(html).toContain('placeholder="https://generativelanguage.googleapis.com"')
    expect(html).toContain('x-goog-api-key')
    expect(html).toContain('Authorization: Bearer')
    expect(html).toContain('跟随全局代理')
    expect(html).toContain('直连（绕过代理）')
    expect(html).toContain('可能无法切换：gemini-2.5-pro')
    expect(html).toContain('<button type="button" class="link-button">从接口获取模型</button>')
    expect(html).toContain('<input type="checkbox" checked=""/>Antigravity')
    expect(html).toContain('<button type="submit" class="button primary">保存并测试</button>')
  })

  it('omits the non-builtin Antigravity model hint when all models are built-in agy IDs', () => {
    connect(['model-providers', 'model-provider-models', 'model-provider-gemini'])
    const html = renderToStaticMarkup(createElement(ProviderForm, {
      initial: draftOf({
        ...geminiProvider(),
        models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', contextWindow: null, maxOutput: null, efforts: [] }],
        defaultModel: 'gemini-4-neon',
        smallModel: 'gemini-4-neon'
      }),
      onDone() {}
    }))
    expect(html).not.toContain('可能无法切换')
  })

  it('hides the Gemini endpoint input when connected to an older core without model-provider-gemini', () => {
    connect(['model-providers', 'model-provider-models'])
    const html = renderToStaticMarkup(createElement(ProviderForm, { initial: draftOfPreset('custom'), onDone() {} }))
    expect(html).not.toContain('Gemini API 地址')
    expect(html).toContain('Cursor、Antigravity、Kimi Code')
    expect(html).toContain('用不了这个服务商的接口')
  })
})

describe('ProviderForm layout', () => {
  beforeEach(() => connect(['model-providers', 'model-provider-models', 'model-provider-headers', 'provider-model-images', 'model-provider-gemini', 'new-api-quota']))
  const form = (initial: ReturnType<typeof draftOfPreset>, choosing = false) => renderToStaticMarkup(createElement(ProviderForm, { initial, choosing, onDone() {} }))
  const count = (html: string, text: string) => html.split(text).length - 1

  it('lets a Responses provider opt individual models into Codex Fast on a supporting core', () => {
    const draft = draftOfPreset('custom')
    draft.responsesUrl = 'https://example.org/v1/responses'
    draft.rows[0]!.id = 'gpt-6.3-astra'
    expect(form(draft)).not.toContain('gpt-6.3-astra Fast')
    connect(['model-providers', 'provider-model-images', 'provider-codex-fast'])
    expect(form(draft)).toContain('gpt-6.3-astra Fast')
    draft.rows[0]!.fast = true
    expect(inputOf(draft, true, true, true, true).models[0]?.fast).toBe(true)
    draft.rows[0]!.fast = false
    expect(inputOf(draft, true, true, true, true).models[0]?.fast).toBeUndefined()
  })

  it('opens the plan picker only while the plan is still to be chosen', () => {
    const choosing = form(draftOfPreset('volcengine-agent-plan'), true)
    expect(choosing).toMatch(/aria-expanded="true"[^>]*>收起</)
    expect(choosing).toMatch(/class="provider-plan-picker">/)
    // From a plan card, or once one is picked, the plan is one line with 更换.
    const chosen = form(draftOfPreset('volcengine-agent-plan'))
    expect(chosen).toMatch(/aria-expanded="false"[^>]*>更换</)
    expect(chosen).toContain('class="provider-plan-picker" hidden=""')
    expect(chosen).toContain('<span class="provider-plan-name">火山方舟 Agent Plan</span>')
    // A saved provider keeps its plan: shown, never offered to change.
    const editing = form(draftOf(presetProvider()), true)
    expect(editing).toContain('<span class="provider-plan-name">智谱 GLM Coding Plan</span>')
    expect(editing).not.toContain('provider-plan-picker')
    expect(editing).not.toContain('更换')
  })

  it('puts name and key before the sections, the plan notes said once', () => {
    const html = form(draftOfPreset('volcengine-agent-plan'))
    expect(count(html, '要用 Agent Plan 专属的 API Key')).toBe(1)
    expect(count(html, 'ark-code-latest 实际用哪个模型')).toBe(1)
    expect(html).not.toContain('默认模型：')
    const order = ['provider-plan-chosen', '>名称<', '>API Key<', '去控制台获取', '要用 Agent Plan 专属', '>模型<', '>适用 Agent<', '>高级<', 'provider-form-actions']
    const at = order.map((text) => html.indexOf(text))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('lists only the agents that can use it and counts the rest', () => {
    const html = form(draftOfPreset('volcengine-agent-plan'))
    expect(html).toContain('<input type="checkbox" checked=""/>Claude Code')
    expect(html).not.toMatch(/<input type="checkbox"[^>]*\/>Cursor</)
    expect(html).toMatch(/其余 \d+ 个 Agent 只能用自己的账号/)
    expect(html).toContain('Cursor、')
  })

  it('keeps an agent still ticked in view after it can no longer use the provider', () => {
    // Cursor takes no provider at all: ticked from an older save, it shows rather than vanish unseen.
    const html = form({ ...draftOf(presetProvider()), agents: ['claude', 'cursor'] })
    expect(html).toMatch(/<input type="checkbox" disabled=""\/>Cursor</)
  })

  it('folds advanced for a plan, and shows a custom provider its addresses', () => {
    const preset = form(draftOfPreset('volcengine-agent-plan'))
    expect(preset).toContain('<details class="settings-disclosure provider-advanced">')
    expect(preset.indexOf('ark.cn-beijing.volces.com/api/plan/v3')).toBeGreaterThan(preset.indexOf('provider-advanced'))
    const custom = form(draftOfPreset('custom'))
    expect(custom).toContain('>连接地址</h4>')
    expect(custom.indexOf('Anthropic 协议地址')).toBeLessThan(custom.indexOf('>模型<'))
    expect(custom).toContain('<details class="settings-disclosure provider-advanced">')
    // What was set there shows open.
    expect(form({ ...draftOf(customProvider()), headers: 'X-Team: a' })).toContain('<details open="" class="settings-disclosure provider-advanced">')
  })

  it('folds a long model list, never a row to fix', () => {
    const draft = draftOfPreset('volcengine-agent-plan')
    expect(draft.rows.length).toBeGreaterThan(10)
    const folded = form(draft)
    expect(count(folded, 'aria-label="模型 ID"')).toBe(8)
    expect(folded).toContain(`展开其余 ${draft.rows.length - 8} 个`)
    const last = draft.rows.at(-1)
    if (!last) throw new Error('no rows')
    const broken = form({ ...draft, rows: draft.rows.map((row) => (row.key === last.key ? { ...row, context: 'lots' } : row)) })
    expect(count(broken, 'aria-label="模型 ID"')).toBe(9)
    expect(broken).toContain(`value="${last.id}"`)
    expect(broken).toContain('标红的格子要改')
  })

  it('keeps the save bar at the foot of the form', () => {
    const html = form(draftOfPreset('volcengine-agent-plan'))
    expect(html).toContain('<div class="chat-command-actions provider-form-actions"><button type="button" class="button ghost">取消</button><button type="submit" class="button primary" disabled="">保存并测试</button></div></form>')
  })

  it('saves what it saved before', () => {
    const draft = { ...draftOfPreset('volcengine-agent-plan'), apiKey: ' sk-1 ', agents: ['claude', 'cursor'] as const }
    expect(inputOf({ ...draft, agents: [...draft.agents] }, true, true, true, true)).toEqual({
      headers: {}, smallJobs: 'provider', id: null, name: '火山方舟 Agent Plan', preset: 'volcengine-agent-plan',
      models: [...MODEL_PROVIDER_PRESETS['volcengine-agent-plan'].models],
      defaultModel: 'ark-code-latest', smallModel: MODEL_PROVIDER_PRESETS['volcengine-agent-plan'].smallModel, agents: ['claude'], apiKey: 'sk-1'
    })
  })
})

describe('ModelProviderSettings quota refresh', () => {
  beforeEach(() => {
    useCore.setState({ ...useCore.getInitialState(), connection: 'connected', rpc: makeRpc(['new-api-quota', 'new-api-quota-refresh']) }, true)
  })

  it('allows manual refresh only for monitored custom providers when core supports it', () => {
    expect(canRefreshProviderQuota({ preset: 'custom', newApiThreshold: 50_000 }, true)).toBe(true)
    expect(canRefreshProviderQuota({ preset: 'custom', newApiThreshold: 0 }, true)).toBe(true)
    expect(canRefreshProviderQuota({ preset: 'custom', newApiThreshold: null }, true)).toBe(false)
    expect(canRefreshProviderQuota({ preset: 'custom', newApiThreshold: undefined }, true)).toBe(false)
    expect(canRefreshProviderQuota({ preset: 'zhipu-glm-coding', newApiThreshold: 50_000 }, true)).toBe(false)
    expect(canRefreshProviderQuota({ preset: 'custom', newApiThreshold: 50_000 }, false)).toBe(false)
  })

  it('shows the refresh button only on monitored custom providers and hides it on older cores', () => {
    const monitored = customProvider()
    const unmonitored = customProvider({ id: 'custom-2', name: 'Plain Relay', newApiThreshold: null, newApiQuota: undefined })
    const presetWithThreshold = presetProvider({ newApiThreshold: 50_000 })
    useCore.setState({ modelProviders: [monitored, unmonitored, presetWithThreshold] })

    const zh = renderSettings()
    expect(zh.match(/provider-quota-refresh/g)).toHaveLength(1)
    expect(zh).toContain('刷新额度')
    expect(zh).toContain('aria-label="刷新 My New API 的 New API 额度"')
    expect(zh).toContain('title="立即刷新 New API 额度"')
    expect(zh).not.toContain('data-loading=')
    expect(zh).not.toContain('aria-busy=')

    setLocale('en')
    const en = renderSettings()
    expect(en).toContain('Refresh quota')
    expect(en).toContain('aria-label="Refresh New API quota for My New API"')
    expect(en).toContain('title="Refresh New API quota now"')

    // Older core without new-api-quota-refresh hides the button completely.
    useCore.setState({ rpc: makeRpc(['new-api-quota']) })
    expect(renderSettings()).not.toContain('provider-quota-refresh')
  })

  it('disables the refresh button when a monitored custom provider has no API key', () => {
    useCore.setState({ modelProviders: [customProvider({ hasKey: false, newApiQuota: { status: 'no-key' } })] })
    const html = renderSettings()
    expect(html).toContain('class="button provider-quota-refresh"')
    expect(html).toMatch(/<button[^>]*provider-quota-refresh[^>]*disabled=""/)
  })

  it('deduplicates concurrent clicks and shows the loading state until core answers', async () => {
    const provider = customProvider({ newApiQuota: { status: 'ok', key: 5_000, balance: 10_000 } })
    const calls: number[] = []
    let finish!: () => void
    const rpc = makeRpc(['new-api-quota', 'new-api-quota-refresh'], (frame, client) => {
      if (frame.method !== 'modelProviders.refreshQuota') return
      calls.push(frame.id)
      finish = () => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: provider }))
    })
    useCore.setState({ rpc, modelProviders: [provider] })

    const first = refreshModelProviderQuota(provider.id)
    await refreshModelProviderQuota(provider.id)
    expect(calls).toHaveLength(1)
    expect(useCore.getState().refreshingProviderQuotas).toEqual([provider.id])

    const loadingZh = renderSettings()
    expect(loadingZh).toContain('data-loading="true"')
    expect(loadingZh).toContain('aria-busy="true"')
    expect(loadingZh).toContain('aria-label="正在刷新 My New API 的 New API 额度"')
    expect(loadingZh).toContain('刷新中…')
    expect(loadingZh).toMatch(/<button[^>]*provider-quota-refresh[^>]*disabled=""/)

    setLocale('en')
    const loadingEn = renderSettings()
    expect(loadingEn).toContain('aria-label="Refreshing New API quota for My New API"')
    expect(loadingEn).toContain('Refreshing…')

    finish()
    await first
    expect(useCore.getState().refreshingProviderQuotas).toEqual([])
    const settled = renderSettings()
    expect(settled).not.toContain('data-loading=')
    expect(settled).not.toContain('aria-busy=')
  })

  it('surfaces a rejection and clears the loading state so a retry is possible', async () => {
    const provider = customProvider()
    useCore.setState({
      rpc: makeRpc(['new-api-quota-refresh'], (frame, client) => {
        client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: '没有这个服务商', data: { reason: 'model-provider-unknown' } } }))
      }),
      modelProviders: [provider],
      error: null
    })
    await refreshModelProviderQuota(provider.id)
    expect(useCore.getState().error).toBe('没有这个服务商')
    expect(useCore.getState().refreshingProviderQuotas).toEqual([])
  })
})

describe('ModelProviderSettings rows', () => {
  beforeEach(() => {
    useCore.setState({ ...useCore.getInitialState(), connection: 'connected', rpc: makeRpc(['model-providers', 'cc-switch-import']) }, true)
    useProviderProbes.setState({ probes: {} }, true)
  })

  // A row's always-visible part, and the part its chevron folds.
  const parts = (html: string) => ({
    main: html.slice(html.indexOf('agent-item-main'), html.indexOf('agent-item-body')),
    body: html.slice(html.indexOf('agent-item-body'))
  })
  type Check = ModelProviderProbe['checks'][number]
  const check = (changes: Partial<Check> = {}): Check => ({ wire: 'anthropic', model: 'glm-5', ok: true, status: 200, message: null, latencyMs: 320, ...changes })

  it('says each test state on the row', () => {
    const provider = presetProvider()
    expect(providerStatus(provider, undefined)).toEqual({ text: '未测试', level: 'muted' })
    expect(providerStatus(provider, 'running')).toEqual({ text: '测试中…', level: 'progress' })
    expect(providerStatus(provider, { ok: true, checks: [check(), check({ wire: 'openai-chat', latencyMs: 540 })], at: 1 })).toEqual({ text: '已连通 · 540 ms', level: 'ok' })
    expect(providerStatus(provider, { ok: false, checks: [check({ ok: false, status: 401, message: 'invalid key', latencyMs: null })], at: 1 })).toEqual({ text: '连接失败', level: 'danger' })
    expect(providerStatus(provider, { ok: false, checks: [check(), check({ wire: 'openai-chat', ok: false, status: 404, latencyMs: null })], at: 1 })).toEqual({ text: '1/2 项失败', level: 'danger' })
    expect(providerStatus({ hasKey: false }, 'running')).toEqual({ text: '还没有 API Key', level: 'warning' })

    useCore.setState({ modelProviders: [provider] })
    const { main } = parts(renderSettings())
    expect(main).toContain('data-level="muted"')
    expect(main).toContain('未测试')
    expect(main).toContain('claude-sonnet-4-5')
  })

  it('offers one action on the row, and keeps delete in the folded part', () => {
    useCore.setState({ modelProviders: [presetProvider()] })
    const { main, body } = parts(renderSettings())
    expect(main.match(/class="button"/g)).toHaveLength(1)
    expect(main).toContain('测试连接')
    expect(main).toContain('aria-label="编辑 智谱 GLM"')
    expect(main).toMatch(/aria-expanded="false" aria-controls="[^"]+"/)
    expect(main).not.toContain('删除')
    expect(body.startsWith('agent-item-body" hidden=""')).toBe(true)
    expect(body).toContain('删除服务商')
  })

  it('opens a failed row on what the provider answered and names the retry', () => {
    const provider = presetProvider()
    useCore.setState({ modelProviders: [provider] })
    useProviderProbes.setState({ probes: { [provider.id]: { revision: provider.revision, result: { ok: false, checks: [check({ ok: false, status: 401, message: 'invalid key', latencyMs: null })], at: 1 } } } })
    const { main, body } = parts(renderSettings())
    expect(main).toContain('重新测试')
    expect(main).toContain('data-level="danger"')
    expect(main).toContain('aria-expanded="true"')
    expect(body).not.toContain('hidden=""')
    expect(body).toContain('invalid key')
  })

  it('asks for a key where there is none instead of a test', () => {
    useCore.setState({ modelProviders: [presetProvider({ hasKey: false })] })
    const { main } = parts(renderSettings())
    expect(main).toContain('填写 Key')
    expect(main).not.toContain('测试连接')
    expect(main).toContain('data-level="warning"')
  })

  it('names few agents and counts many, every one kept in the title and folded part', () => {
    useCore.setState({ modelProviders: [presetProvider({ agents: ['claude', 'codex', 'opencode'] })] })
    const { main, body } = parts(renderSettings())
    expect(main).toContain('3 个 Agent')
    expect(main).toContain('title="Claude Code、Codex、OpenCode"')
    expect(body).toContain('给 Claude Code、Codex、OpenCode 用')
  })

  it('keeps the preset note and console link in the folded part', () => {
    useCore.setState({ modelProviders: [presetProvider()] })
    const { body } = parts(renderSettings())
    expect(body).toContain('控制台看用量 ↗')
    expect(body).toContain('class="provider-link"')
  })

  it('puts adding and importing in the list heading', () => {
    useCore.setState({ modelProviders: [presetProvider(), customProvider()] })
    const html = renderSettings()
    const head = html.slice(html.indexOf('agent-list-head'), html.indexOf('agent-item'))
    expect(head).toContain('已添加')
    expect(head).toContain('<span class="agent-list-count">2</span>')
    expect(head).toContain('class="button primary"')
    expect(head).toContain('添加服务商')
    expect(head).toContain('从 CC Switch 导入')
    expect(head).toContain('本机配置')
    expect(html.match(/class="button primary"/g)).toHaveLength(1)
  })

  it('starts from plan cards when there is none', () => {
    useCore.setState({ modelProviders: [] })
    const html = renderSettings()
    expect(html).toContain('选择要配置的套餐')
    expect(html).toContain('agent-install-card provider-start-card')
    expect(html).toContain('从 CC Switch 导入')
    expect(html).not.toContain('agent-item')
  })
})
