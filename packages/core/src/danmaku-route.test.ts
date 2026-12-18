import { describe, expect, it } from 'vitest'
import type { AgentKind, EnvironmentCheck, ModelProvider } from '@antumi/protocol'
import { DanmakuRoutes, type DanmakuRouteDeps } from './danmaku-route'
import type { QuickProvider } from './quick-request'
import { Rejection } from './rejection'

const signedIn = (tool: AgentKind, yes = true): EnvironmentCheck => ({ tool, status: 'ok', version: '1', path: `/bin/${tool}`, signedIn: yes })

const provider = (id: string, fields: Partial<ModelProvider> = {}): ModelProvider => ({
  id, name: `Provider ${id}`, preset: 'custom', anthropic: { baseUrl: `https://${id}.test`, auth: 'api_key', env: {} }, openai: null,
  models: [{ id: 'big', label: 'Big One', contextWindow: null, maxOutput: null, efforts: [] }, { id: 'small', label: 'Small One', contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'big', smallModel: 'small', agents: ['claude'], hasKey: true, revision: 1, createdAt: 0, updatedAt: 0, ...fields
})

const request = (id: string, agent: AgentKind): QuickProvider => ({ endpoint: { wire: 'anthropic', baseUrl: `https://${id}.test`, anthropic: null }, apiKey: 'key', model: 'small', routeKey: `${id}|${agent}` })

function routes(overrides: Partial<DanmakuRouteDeps> & { checks?: EnvironmentCheck[] } = {}): DanmakuRoutes {
  const { checks = [], ...deps } = overrides
  return new DanmakuRoutes({
    environment: () => ({ checks }),
    disabledAgents: () => [],
    providers: () => [],
    providerFor: (id, agent) => request(id, agent),
    conversation: () => { throw new Rejection('conversation-not-found') },
    conversationProvider: () => undefined,
    smallJobModel: (agent) => (agent === 'claude' ? 'haiku' : undefined),
    ...deps
  })
}

describe('danmaku routes', () => {
  it('goes to the provider asked for, through the agent asked for when it serves it, on its small model unless one is picked', () => {
    const both = provider('both', { agents: ['claude', 'opencode'] })
    const deps = { providers: () => [both] }
    expect(routes(deps).resolve({ providerId: 'both' })).toEqual({
      agent: 'claude', source: 'provider', provider: { request: request('both', 'claude'), id: 'both', name: 'Provider both', label: 'Small One' }
    })
    expect(routes(deps).resolve({ providerId: 'both', agent: 'opencode', model: 'big' })).toMatchObject({
      agent: 'opencode', provider: { request: { model: 'big', routeKey: 'both|opencode' }, label: 'Big One' }
    })
    // Codex speaks no Anthropic: the provider's own agent stands in.
    expect(routes(deps).resolve({ providerId: 'both', agent: 'codex' })).toMatchObject({ agent: 'claude' })
  })

  it('refuses a provider without a key, one that takes no small jobs, or one keeping them on the agent\'s account', () => {
    const keyless = provider('keyless', { hasKey: false })
    expect(() => routes({ providers: () => [keyless] }).resolve({ providerId: 'keyless' })).toThrow(Rejection)
    const off = routes({ providers: () => [provider('off')], providerFor: () => { throw new Rejection('model-provider-small-jobs-off') } })
    expect(() => off.resolve({ providerId: 'off' })).toThrow('model-provider-small-jobs-off')
    const account = routes({ providers: () => [provider('account')], providerFor: () => undefined })
    expect(() => account.resolve({ providerId: 'account' })).toThrow(expect.objectContaining({ reason: 'model-provider-small-jobs-off' }))
  })

  it('takes an agent asked for only when it has a one-off command or a driver request it can clean up', () => {
    expect(routes().resolve({ agent: 'claude' })).toEqual({ agent: 'claude', source: 'agent', model: 'haiku' })
    expect(routes().resolve({ agent: 'claude', model: 'sonnet' })).toMatchObject({ model: 'sonnet' })
    expect(routes().resolve({ agent: 'antigravity', model: 'gemini-3.8-flash' })).toEqual({ agent: 'antigravity', source: 'agent', model: 'gemini-3.8-flash' })
    expect(() => routes().resolve({ agent: 'gemini' })).toThrow(expect.objectContaining({ reason: 'quick-unsupported' }))
  })

  it('writes as the conversation\'s small jobs go, else falls through to auto', () => {
    const onProvider = provider('chat')
    const conversation = (agent: AgentKind, modelProvider: string | null = null) => () => ({ agent, modelProvider })
    const viaProvider = routes({ providers: () => [onProvider], conversation: conversation('claude', 'chat'), conversationProvider: () => request('chat', 'claude') })
    expect(viaProvider.resolve({ conversationId: crypto.randomUUID() })).toMatchObject({ agent: 'claude', source: 'conversation', provider: { id: 'chat', label: 'Small One' } })

    const own = routes({ checks: [signedIn('codex')], conversation: conversation('codex') })
    expect(own.resolve({ conversationId: crypto.randomUUID() })).toEqual({ agent: 'codex', source: 'conversation' })

    // Signed out, or an agent with no one-off command: auto decides.
    const signedOut = routes({ checks: [signedIn('codex', false), signedIn('claude')], conversation: conversation('codex') })
    expect(signedOut.resolve({ conversationId: crypto.randomUUID() })).toMatchObject({ agent: 'claude', source: 'auto' })
    const driverOnly = routes({ checks: [signedIn('antigravity'), signedIn('claude')], conversation: conversation('antigravity') })
    expect(driverOnly.resolve({ conversationId: crypto.randomUUID() })).toMatchObject({ agent: 'claude', source: 'auto' })
    const gone = routes({ checks: [signedIn('claude')] })
    expect(gone.resolve({ conversationId: crypto.randomUUID() })).toMatchObject({ agent: 'claude', source: 'auto' })
    const offProvider = routes({ checks: [signedIn('claude')], providers: () => [onProvider], conversation: conversation('claude', 'chat'), conversationProvider: () => { throw new Rejection('model-provider-small-jobs-off') } })
    expect(offProvider.resolve({ conversationId: crypto.randomUUID() })).toMatchObject({ source: 'auto' })
  })

  it('picks automatically a signed-in agent with a one-off command, one shown first, then a provider, never a driver agent', () => {
    const checks = [signedIn('claude'), signedIn('codex'), signedIn('antigravity')]
    expect(routes({ checks }).resolve({})).toEqual({ agent: 'claude', source: 'auto', model: 'haiku' })
    expect(routes({ checks }).resolve({ snapshots: [{ agent: 'antigravity' }, { agent: 'codex' }] })).toMatchObject({ agent: 'codex' })
    // A model picked goes with the agent or provider it was picked for, not with whoever auto finds.
    expect(routes({ checks }).resolve({ model: 'gpt-9' })).toMatchObject({ agent: 'claude', model: 'haiku' })

    const disabled = routes({ checks, disabledAgents: () => ['claude', 'codex'], providers: () => [provider('fallback')] })
    expect(disabled.resolve({})).toMatchObject({ agent: 'claude', source: 'auto', provider: { id: 'fallback' } })
    expect(() => routes({ checks: [signedIn('antigravity')] }).resolve({})).toThrow(expect.objectContaining({ reason: 'quick-unsupported' }))
  })

  it('lists the agents the user may pick: not disabled, with a one-off command or a driver request', () => {
    const agents = routes({ disabledAgents: () => ['codex'] }).agents()
    expect(agents).toEqual(expect.arrayContaining(['claude', 'antigravity', 'cursor', 'trae']))
    expect(agents).not.toContain('codex')
    expect(agents).not.toContain('gemini')
  })
})
