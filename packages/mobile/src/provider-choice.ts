import { providerEndpoint, type AgentKind, type ModelProvider } from '@antumi/protocol'

// The providers an agent can start on, as the desktop offers them: ones with a key that serve it.
export function servingProviders(providers: readonly ModelProvider[], agent: AgentKind): ModelProvider[] {
  return providers.filter((provider) => provider.hasKey && providerEndpoint(provider, agent) !== null)
}

// Whether there is a provider to pick at all, as the desktop's picker decides with hideWhenLocalOnly:
// on its own configuration with none serving the agent there is nothing to choose. One still on a
// provider, even one gone since, keeps the choice so the user can switch back.
export function providerChoiceShown(value: string | null, serving: readonly ModelProvider[]): boolean {
  return Boolean(value) || serving.length > 0
}
