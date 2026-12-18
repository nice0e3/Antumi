import path from 'node:path'
import type { ChatModel } from '@antumi/protocol'
import { providerChatModels, PROVIDER_KEY_ENV, PROVIDER_MARK_ENV, type ProviderLaunch, type ProviderModelsLaunch } from '../../provider-launch'
import { trimmed } from '../../provider-request'
import { launchDir, privateDir, writePrivateFile } from '../../stage-launch'
import type { AgentStage } from '../agent-adapter'

// The CLI prefixes ids from models.json with this when it lists a custom model (codebuddy-acp.test.ts).
// ACP compares ids exactly, so Antumi's catalog must use the same spelling.
const CUSTOM_ID_PREFIX = 'custom-local:'
const DEFAULT_CONTEXT = 128_000
const DEFAULT_OUTPUT = 8_192
// The CLI treats an empty CODEBUDDY_API_KEY as signed out. A provider's own key goes only to its
// endpoint through ${ANTUMI_MODEL_PROVIDER_KEY}, so this is just a non-secret placeholder to start ACP.
const PROVIDER_SIGNIN_KEY = 'antumi-model-provider'

export const workbuddyProviderModels = (provider: ProviderModelsLaunch): ChatModel[] =>
  providerChatModels(provider, (model) => `${CUSTOM_ID_PREFIX}${model.id}`)

// models.json takes the full URL of a chat completions endpoint; provider addresses are often a base.
function chatUrl(baseUrl: string): string {
  const base = trimmed(baseUrl)
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
}

export function workbuddyModelsJson(provider: ProviderLaunch): string {
  const models = provider.models.map((model) => ({
    id: model.id,
    name: model.label ?? model.id,
    vendor: provider.providerId,
    url: chatUrl(provider.endpoint.baseUrl),
    // Resolved by the CLI from the process environment; the key itself never lands in this file.
    apiKey: '${' + PROVIDER_KEY_ENV + '}',
    maxInputTokens: model.contextWindow ?? DEFAULT_CONTEXT,
    maxOutputTokens: model.maxOutput ?? DEFAULT_OUTPUT,
    supportsToolCall: true,
    supportsImages: model.images === true,
    ...(model.efforts.length ? { supportsReasoning: true, supportedEfforts: [...model.efforts] } : {})
  }))
  return JSON.stringify({ models, availableModels: provider.models.map((model) => model.id) })
}

// Only models.json goes in the stage, through WORKBUDDY_CONFIG_DIR, which the CLI reads it from before
// CODEBUDDY_CONFIG_DIR; its sessions stay under CODEBUDDY_CONFIG_DIR, as they must outlive the stage for
// a restart to resume them. Built-in models are off: with no sign-in none of them could answer.
export async function prepareWorkbuddyProvider(stage: AgentStage, provider: ProviderLaunch): Promise<{ env: Record<string, string>; unsetEnv: string[] }> {
  const dir = path.join(launchDir(stage), 'workbuddy-models')
  await privateDir(dir)
  await writePrivateFile(path.join(dir, 'models.json'), workbuddyModelsJson(provider))
  return {
    env: {
      WORKBUDDY_CONFIG_DIR: dir,
      CODEBUDDY_API_KEY: PROVIDER_SIGNIN_KEY,
      CODEBUDDY_DISABLE_BUILTIN_MODELS: '1',
      [PROVIDER_MARK_ENV]: provider.providerId
    },
    unsetEnv: ['CODEBUDDY_DISABLE_CUSTOM_MODELS_FILE']
  }
}
