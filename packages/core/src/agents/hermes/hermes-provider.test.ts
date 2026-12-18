import { describe, expect, it } from 'vitest'
import type { ProviderModel, ProviderWire } from '@antumi/protocol'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV, type ProviderLaunch } from '../../provider-launch'
import { hermesProviderConfig, hermesProviderEnv, hermesProviderModels } from './hermes-provider'

const KEY = 'sk-hermes-secret-5678'
const models: ProviderModel[] = [
  { id: 'glm-5.3', label: 'GLM-5.3', contextWindow: 1_000_000, maxOutput: 128_000, efforts: ['high'] },
  { id: 'glm-5.3-flash', label: null, contextWindow: null, maxOutput: null, efforts: [] }
]

const launch = (baseUrl: string, wire: ProviderWire = 'openai-chat'): ProviderLaunch =>
  ({ providerId: 'glm-1', endpoint: { wire, baseUrl, anthropic: null }, models, defaultModel: 'glm-5.3', smallModel: 'glm-5.3-flash', headers: {}, apiKey: KEY })

describe('Hermes on a model provider', () => {
  it('names an Anthropic endpoint and its key in the environment', () => {
    const provider = launch('https://open.bigmodel.cn/api/anthropic/v1', 'anthropic')
    expect(hermesProviderEnv(provider)).toMatchObject({
      [PROVIDER_MARK_ENV]: 'glm-1', [PROVIDER_KEY_ENV]: KEY,
      ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
      HERMES_INFERENCE_PROVIDER: 'anthropic'
    })
    expect(hermesProviderModels(provider).map((model) => [model.id, model.isDefault])).toEqual([
      ['anthropic:glm-5.3', true], ['anthropic:glm-5.3-flash', false]
    ])
  })

  it('names an OpenAI-compatible endpoint', () => {
    const provider = launch('https://open.bigmodel.cn/api/coding/paas/v4/')
    expect(hermesProviderEnv(provider)).toMatchObject({
      OPENAI_API_KEY: KEY, OPENAI_BASE_URL: 'https://open.bigmodel.cn/api/coding/paas/v4',
      HERMES_INFERENCE_PROVIDER: 'openai-api'
    })
    expect(hermesProviderModels(provider).map((model) => model.id)).toEqual(['openai-api:glm-5.3', 'openai-api:glm-5.3-flash'])
    // Hermes' openai-api profile is Responses-native; its private config must name chat completions.
    expect(hermesProviderConfig(provider)).toEqual({ provider: 'openai-api', model: 'glm-5.3', apiMode: 'chat_completions' })
  })

  it('leaves OpenCode Go to its own profile, which routes each model', () => {
    const provider = launch('https://opencode.ai/zen/go/v1')
    expect(hermesProviderEnv(provider)).toMatchObject({
      OPENCODE_GO_API_KEY: KEY, OPENCODE_GO_BASE_URL: 'https://opencode.ai/zen/go/v1',
      HERMES_INFERENCE_PROVIDER: 'opencode-go'
    })
    expect(hermesProviderModels(provider).map((model) => model.id)).toEqual(['opencode-go:glm-5.3', 'opencode-go:glm-5.3-flash'])
  })

  it('completes an OpenCode address under /v1', () => {
    expect(hermesProviderEnv(launch('https://opencode.ai/zen/go', 'anthropic')).OPENCODE_GO_BASE_URL).toBe('https://opencode.ai/zen/go/v1')
  })

  it('leaves no other provider’s key in the environment Hermes reads', () => {
    // Hermes reads a provider's key from its .env ahead of the process, and an inherited name would win
    // over the one Antumi chose, so every name Hermes reads is cleared and only the chosen one is set.
    const provider = launch('https://opencode.ai/zen/go/v1')
    expect(hermesProviderEnv(provider)).toMatchObject({
      OPENCODE_GO_API_KEY: KEY,
      ANTHROPIC_API_KEY: '', ANTHROPIC_TOKEN: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '',
      OPENAI_API_KEY: '', OPENCODE_ZEN_API_KEY: ''
    })
  })

  it('clears the numbered keys Hermes would rotate through', () => {
    const env = { OPENAI_API_KEY: 'old', OPENAI_API_KEY_2: 'older', ANTHROPIC_TOKEN_3: 'oldest', UNRELATED: 'kept' }
    const cleared = hermesProviderEnv(launch('https://opencode.ai/zen/go/v1'), env)
    expect(cleared).toMatchObject({ OPENAI_API_KEY: '', OPENAI_API_KEY_2: '', ANTHROPIC_TOKEN_3: '' })
    expect(cleared).not.toHaveProperty('UNRELATED')
  })

  it('names the provider its private config must use', () => {
    expect(hermesProviderConfig(launch('https://opencode.ai/zen/go/v1'))).toEqual({ provider: 'opencode-go', model: 'glm-5.3', apiMode: null })
    expect(hermesProviderConfig(launch('https://open.bigmodel.cn/api/anthropic/v1', 'anthropic'))).toEqual({ provider: 'anthropic', model: 'glm-5.3', apiMode: null })
  })
})
