import { describe, expect, it } from 'vitest'
import { MODEL_PROVIDER_PRESETS } from './model-provider-presets'
import { CORE_FEATURES, rpcSchemas } from './rpc'
import { AnthropicEndpoint, GeminiEndpoint, MODEL_PROVIDER_PRESET_IDS, ModelProvider, OpenAiEndpoint, ProviderModel, ProviderUrl, providerEndpoint, providerRouteKey, providerUrlProblem, providerWireFor } from './model-provider'

const provider = (changes: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'p1', name: 'P', preset: 'custom',
  anthropic: { baseUrl: 'https://a.example.com/anthropic', auth: 'auth_token', env: {} },
  openai: { chatUrl: 'https://a.example.com/v1', responsesUrl: null },
  models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'm', smallModel: 'm', agents: ['claude', 'codex', 'opencode', 'cursor'],
  hasKey: true, revision: 1, createdAt: 0, updatedAt: 0, ...changes
})

describe('model provider presets', () => {
  it.each(MODEL_PROVIDER_PRESET_IDS)('%s is a provider every agent it names can reach', (id) => {
    const preset = MODEL_PROVIDER_PRESETS[id]
    if (preset.anthropic) expect(AnthropicEndpoint.safeParse(preset.anthropic).success).toBe(true)
    if (preset.openai) expect(OpenAiEndpoint.safeParse(preset.openai).success).toBe(true)
    for (const model of preset.models) expect(ProviderModel.safeParse(model).success).toBe(true)
    const ids = preset.models.map((model) => model.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain(preset.defaultModel)
    expect(ids).toContain(preset.smallModel)
    for (const agent of preset.agents) expect(providerWireFor(preset, agent), agent).not.toBeNull()
    for (const url of [preset.keyUrl, preset.consoleUrl, preset.docsUrl]) expect(new URL(url).protocol).toBe('https:')
  })

  it('names Cursor in none, which runs only on its own account', () => {
    for (const preset of Object.values(MODEL_PROVIDER_PRESETS)) expect(preset.agents).not.toContain('cursor')
  })

  it('lists GLM-5.4 on both GLM Coding Plan presets', () => {
    for (const id of ['zhipu-glm-coding', 'zai-glm-coding'] as const) {
      const preset = MODEL_PROVIDER_PRESETS[id]
      expect(preset.models.find((model) => model.id === 'glm-5.4')).toMatchObject({ contextWindow: 1_000_000, reasoningSummaries: true })
      expect(preset.defaultModel).toBe('glm-5.3')
      expect(preset.smallModel).toBe('glm-5.3-flash')
    }
  })

  it('reads a provider of a preset it does not know as a custom one, keeping its endpoints', () => {
    const read = ModelProvider.parse({ ...provider(), preset: 'some-later-plan' })
    expect(read).toMatchObject({ preset: 'custom', anthropic: provider().anthropic, openai: provider().openai })
    expect(ModelProvider.parse(provider({ preset: 'deepseek' })).preset).toBe('deepseek')
  })

  it('drops a plan reading it cannot parse rather than the provider', () => {
    const planUsage = { status: 'ok', plan: 'Plus', error: null, updatedAt: 1, windows: [{ kind: 'session', model: null, usedPercent: 40, windowMinutes: 300, resetsAt: null }] }
    expect(ModelProvider.parse({ ...provider(), planUsage }).planUsage).toEqual(planUsage)
    const later = { ...planUsage, windows: [{ ...planUsage.windows[0], kind: 'hourly' }] }
    const read = ModelProvider.parse({ ...provider(), planUsage: later })
    expect(read.planUsage).toBeUndefined()
    expect(read.id).toBe('p1')
  })
})

describe('providerUrlProblem', () => {
  it.each([
    'https://ark.cn-beijing.volces.com/api/plan',
    'http://127.0.0.1:3425/v1', 'http://localhost:8080', 'http://[::1]:8317',
    'http://192.168.29.21:8317', 'http://10.0.0.2:8317/v1', 'http://172.16.0.2:8317/v1',
    'http://[fd00::1]:8317/v1', 'http://gateway.internal:8317/v1', 'http://example.com/v1'
  ])('accepts HTTP and HTTPS endpoints: %s', (url) => {
    expect(providerUrlProblem(url)).toBeNull()
    expect(ProviderUrl.safeParse(url).success).toBe(true)
  })

  it.each(['ftp://example.com', 'file:///tmp/provider', 'javascript:alert(1)', 'not a url'])('refuses invalid protocols and addresses: %s', (url) => {
    expect(providerUrlProblem(url)).toBe('invalid')
    expect(ProviderUrl.safeParse(url).success).toBe(false)
  })

  it.each(['http', 'https'])('refuses secrets in %s addresses', (scheme) => {
    expect(providerUrlProblem(`${scheme}://user:pass@example.com/v1`)).toBe('credentials')
    expect(providerUrlProblem(`${scheme}://example.com/v1?key=abc`)).toBe('query')
    expect(providerUrlProblem(`${scheme}://example.com/v1#frag`)).toBe('query')
  })
})

describe('providerEndpoint', () => {
  it('gives each agent the first wire it prefers that the provider serves', () => {
    const both = provider({ openai: { chatUrl: 'https://a.example.com/chat', responsesUrl: 'https://a.example.com/responses' } })
    expect(providerEndpoint(both, 'claude')).toMatchObject({ wire: 'anthropic', baseUrl: 'https://a.example.com/anthropic' })
    expect(providerEndpoint(both, 'codex')).toMatchObject({ wire: 'openai-responses', baseUrl: 'https://a.example.com/responses' })
    expect(providerEndpoint(both, 'opencode')).toMatchObject({ wire: 'openai-chat' })
    expect(providerEndpoint(provider({ openai: { chatUrl: null, responsesUrl: 'https://a.example.com/v1' } }), 'opencode')).toMatchObject({ wire: 'openai-responses' })
  })

  it('serves no agent the provider leaves out, none that lacks the wire, and never Cursor', () => {
    expect(providerEndpoint(provider({ agents: ['claude'] }), 'opencode')).toBeNull()
    expect(providerEndpoint(provider(), 'codex')).toBeNull()
    expect(providerEndpoint(provider({ anthropic: null }), 'claude')).toBeNull()
    expect(providerWireFor(provider(), 'cursor')).toBeNull()
  })

  it('keys a route by provider, wire and address alone', () => {
    const endpoint = providerEndpoint(provider(), 'claude')
    if (!endpoint) throw new Error('expected an endpoint')
    expect(providerRouteKey('p1', endpoint)).toBe('p1|anthropic|https://a.example.com/anthropic')
  })
})

it('routes a Gemini endpoint to Antigravity without enabling other agent wires', () => {
  const gemini = { baseUrl: 'https://generativelanguage.googleapis.com', auth: 'auth_token' as const, proxy: 'direct' as const }
  const configured = provider({ anthropic: null, openai: null, gemini, agents: ['antigravity'] })
  expect(providerEndpoint(configured, 'antigravity')).toEqual({ wire: 'gemini', baseUrl: gemini.baseUrl, anthropic: null, gemini })
  expect(providerEndpoint(configured, 'claude')).toBeNull()
  expect(ModelProvider.parse(provider()).gemini).toBeUndefined()
  expect(GeminiEndpoint.parse({ baseUrl: gemini.baseUrl })).toEqual({ baseUrl: gemini.baseUrl })
  expect(GeminiEndpoint.parse(gemini)).toEqual(gemini)
})

it.each(['file:///tmp/provider', 'https://user:pass@example.com', 'https://example.com?key=secret', 'https://example.com#fragment'])('applies the same address rules to Gemini: %s', (baseUrl) => {
  expect(GeminiEndpoint.safeParse({ baseUrl }).success).toBe(false)
})

it('declares new-api-quota-refresh feature and validates modelProviders.refreshQuota schema', () => {
  expect(CORE_FEATURES).toContain('new-api-quota-refresh')
  expect(rpcSchemas['modelProviders.refreshQuota'].params.parse({ id: 'custom-1' })).toEqual({ id: 'custom-1' })
  expect(rpcSchemas['modelProviders.refreshQuota'].params.safeParse({ id: '../bad' }).success).toBe(false)
  const parsed = rpcSchemas['modelProviders.refreshQuota'].result.parse({
    ...provider({ newApiThreshold: 1000, newApiQuota: { status: 'ok', key: 5000, balance: 10000 } })
  })
  expect(parsed.newApiQuota).toEqual({ status: 'ok', key: 5000, balance: 10000 })
})
