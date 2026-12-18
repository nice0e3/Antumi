import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV, type ProviderLaunch } from '../../provider-launch'
import { prepareWorkbuddyProvider, workbuddyModelsJson, workbuddyProviderModels } from './workbuddy-provider'

const provider: ProviderLaunch = {
  providerId: 'my-provider',
  headers: {},
  endpoint: { wire: 'openai-chat', baseUrl: 'https://api.example.com/v1/', anthropic: null },
  models: [
    { id: 'm-1', label: 'Model One', contextWindow: 200_000, maxOutput: 8_192, efforts: ['high'], images: true },
    { id: 'm-2', label: null, contextWindow: null, maxOutput: null, efforts: [] }
  ],
  defaultModel: 'm-1',
  smallModel: 'm-2',
  apiKey: 'sk-secret-provider-key'
}

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-workbuddy-provider-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('WorkBuddy on a model provider', () => {
  it('offers the provider models under the ids the CLI lists them as', () => {
    expect(workbuddyProviderModels(provider)).toEqual([
      { id: 'custom-local:m-1', label: 'Model One', description: null, efforts: ['high'], isDefault: true },
      { id: 'custom-local:m-2', label: 'm-2', description: null, efforts: [], isDefault: false }
    ])
  })

  it('writes a models.json with the chat endpoint and an env reference for the key', () => {
    const parsed = JSON.parse(workbuddyModelsJson(provider))
    expect(parsed.availableModels).toEqual(['m-1', 'm-2'])
    expect(parsed.models).toEqual([
      {
        id: 'm-1', name: 'Model One', vendor: 'my-provider',
        url: 'https://api.example.com/v1/chat/completions',
        apiKey: '${ANTUMI_MODEL_PROVIDER_KEY}',
        maxInputTokens: 200_000, maxOutputTokens: 8_192,
        supportsToolCall: true, supportsImages: true, supportsReasoning: true, supportedEfforts: ['high']
      },
      {
        id: 'm-2', name: 'm-2', vendor: 'my-provider',
        url: 'https://api.example.com/v1/chat/completions',
        apiKey: '${ANTUMI_MODEL_PROVIDER_KEY}',
        maxInputTokens: 128_000, maxOutputTokens: 8_192,
        supportsToolCall: true, supportsImages: false
      }
    ])
    expect(workbuddyModelsJson(provider)).not.toContain(provider.apiKey)
  })

  it('does not add the chat path twice when it is already there', () => {
    const full = { ...provider, endpoint: { ...provider.endpoint, baseUrl: 'https://api.example.com/v1/chat/completions' } }
    expect(JSON.parse(workbuddyModelsJson(full)).models[0].url).toBe('https://api.example.com/v1/chat/completions')
  })

  // Its sessions must outlive the stage, whose folder goes when the process ends: only models.json goes there.
  it.skipIf(process.platform === 'win32')('puts only the models in the stage and leaves the sessions where they were', async () => {
    const stage = { sessionsRoot: root, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { env, unsetEnv } = await prepareWorkbuddyProvider(stage, provider)
    const dir = path.join(root, 'c1', 'launch', 's1', 'workbuddy-models')
    const file = path.join(dir, 'models.json')

    expect(env).toEqual({
      WORKBUDDY_CONFIG_DIR: dir,
      CODEBUDDY_API_KEY: 'antumi-model-provider',
      CODEBUDDY_DISABLE_BUILTIN_MODELS: '1',
      [PROVIDER_MARK_ENV]: 'my-provider'
    })
    expect(env.CODEBUDDY_CONFIG_DIR).toBeUndefined()
    expect(unsetEnv).toEqual(['CODEBUDDY_DISABLE_CUSTOM_MODELS_FILE'])
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(file, 'utf8')).not.toContain(provider.apiKey)
    expect(Object.values(env).join(' ')).not.toContain(provider.apiKey)
    expect(env[PROVIDER_KEY_ENV]).toBeUndefined()
  })
})
