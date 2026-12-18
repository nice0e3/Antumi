import type { ChatModel } from '@antumi/protocol'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV, providerChatModels, type ProviderLaunch, type ProviderModelsLaunch } from '../../provider-launch'
import { anthropicBaseUrl } from '../../provider-request'

// Hermes takes a model as `provider:model`, and reads that provider's key and address from its
// environment (hermes_cli/auth.py). Its own config still names a provider, which outranks the
// environment, so the conversation's private config (hermes-home.ts) names the same one.
type HermesProvider = { id: string; keyEnv: string; baseUrlEnv: string; baseUrl(url: string): string }

const trimmed = (url: string) => url.replace(/\/+$/, '')

// OpenCode's gateways pick an API surface for each model, which only their own profile does; a
// generic OpenAI provider would send every model to chat completions.
function opencode(baseUrl: string): HermesProvider | null {
  let url: URL
  try {
    url = new URL(trimmed(baseUrl))
  } catch {
    return null
  }
  if (url.hostname !== 'opencode.ai' && !url.hostname.endsWith('.opencode.ai')) return null
  const go = url.pathname === '/zen/go' || url.pathname.startsWith('/zen/go/')
  const zen = url.pathname === '/zen' || url.pathname.startsWith('/zen/')
  if (!go && !zen) return null
  return {
    id: go ? 'opencode-go' : 'opencode-zen',
    keyEnv: go ? 'OPENCODE_GO_API_KEY' : 'OPENCODE_ZEN_API_KEY',
    baseUrlEnv: go ? 'OPENCODE_GO_BASE_URL' : 'OPENCODE_ZEN_BASE_URL',
    // Hermes keeps it under /v1 and chooses chat or messages by model.
    baseUrl: (value) => /\/v1$/.test(trimmed(value)) ? trimmed(value) : `${trimmed(value)}/v1`
  }
}

export function hermesProvider(provider: Pick<ProviderModelsLaunch, 'endpoint'>): HermesProvider {
  const openCode = opencode(provider.endpoint.baseUrl)
  if (openCode) return openCode
  if (provider.endpoint.wire === 'anthropic') {
    return { id: 'anthropic', keyEnv: 'ANTHROPIC_API_KEY', baseUrlEnv: 'ANTHROPIC_BASE_URL', baseUrl: anthropicBaseUrl }
  }
  return { id: 'openai-api', keyEnv: 'OPENAI_API_KEY', baseUrlEnv: 'OPENAI_BASE_URL', baseUrl: trimmed }
}

// Hermes' `openai-api` profile is Responses-native; an Antumi OpenAI Chat endpoint is not. A config
// naming it (which wins over its environment) must name the wire too.
export function hermesProviderConfig(provider: ProviderLaunch): { provider: string; model: string; apiMode: 'chat_completions' | null } {
  const target = hermesProvider(provider)
  return {
    provider: target.id,
    model: provider.defaultModel,
    apiMode: target.id === 'openai-api' && provider.endpoint.wire === 'openai-chat' ? 'chat_completions' : null
  }
}

export function hermesProviderModels(provider: ProviderModelsLaunch): ChatModel[] {
  const { id } = hermesProvider(provider)
  return providerChatModels(provider, (model) => `${id}:${model.id}`)
}

// Hermes reads a provider's credentials from its own .env ahead of the process environment, and an
// inherited name would win over the key Antumi chose. Empty reads as unset to Hermes, so every name
// Hermes reads is set empty here and only the provider Antumi names is given one.
export const HERMES_CREDENTIAL_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY', 'OPENCODE_GO_API_KEY', 'OPENCODE_ZEN_API_KEY'
] as const

// Hermes seeds one rotation entry per numbered sibling (KEY_2, KEY_3, …), so an inherited pool must
// be cleared under those names too.
const NUMBERED_CREDENTIAL = new RegExp(`^(?:${HERMES_CREDENTIAL_ENV.join('|')})_\\d+$`)
export const isHermesCredentialName = (name: string): boolean =>
  (HERMES_CREDENTIAL_ENV as readonly string[]).includes(name) || NUMBERED_CREDENTIAL.test(name)

export function hermesProviderEnv(provider: ProviderLaunch, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const target = hermesProvider(provider)
  return {
    // Empty reads as unset to Hermes; the provider Antumi chose is given its key after these.
    ...Object.fromEntries([...HERMES_CREDENTIAL_ENV, ...Object.keys(env).filter(isHermesCredentialName)].map((name) => [name, ''])),
    [PROVIDER_MARK_ENV]: provider.providerId,
    [PROVIDER_KEY_ENV]: provider.apiKey,
    [target.keyEnv]: provider.apiKey,
    [target.baseUrlEnv]: target.baseUrl(provider.endpoint.baseUrl),
    // The provider a new session starts on where Hermes' own config names none.
    HERMES_INFERENCE_PROVIDER: target.id
  }
}
