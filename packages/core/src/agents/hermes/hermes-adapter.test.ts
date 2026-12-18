import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderModel } from '@antumi/protocol'
import type { AgentLaunch, AgentStage } from '../agent-adapter'
import type { ProviderLaunch } from '../../provider-launch'

vi.mock('./hermes-cli', () => ({
  detectHermes: vi.fn(),
  hermesCatalog: vi.fn(),
  requireHermes: async () => '/fake/hermes'
}))
// The mark a start on the new key reads before it attaches to a home: what the adapter asks of it is
// recorded here, in the order it asked, as the home's own files are not what this file is about.
const stale = vi.hoisted(() => ({ marked: [] as string[], cleared: [] as string[], order: [] as string[] }))
// The gateway of a private home, answered without one to stop: what it would have done is what is read.
const gateway = vi.hoisted(() => ({ outcome: 'stopped' as StopOutcome, homes: [] as string[] }))
beforeEach(() => {
  gateway.outcome = 'stopped'
  gateway.homes.length = 0
  stale.marked.length = 0
  stale.cleared.length = 0
  stale.order.length = 0
})
vi.mock('./hermes-gateway', () => ({
  stopPrivateGateway: async (home: string) => {
    gateway.homes.push(home)
    stale.order.push('stop')
    return gateway.outcome
  }
}))
vi.mock('./hermes-home', () => ({
  hermesPrivateHome: (stage: { sessionsRoot: string, conversationId: string }) => `/sessions/${stage.conversationId}/hermes-home`,
  prepareHermesHome: async () => ({ home: '/sessions/c1/hermes-home' }),
  markGatewayStale: async (home: string) => { stale.marked.push(home); stale.order.push('mark') },
  clearGatewayStale: async (home: string) => { stale.cleared.push(home); stale.order.push('clear') }
}))

import { hermes } from './hermes-adapter'
import type { StopOutcome } from './hermes-gateway'

const models: ProviderModel[] = [{ id: 'deepseek-v4.1-flash', label: null, contextWindow: null, maxOutput: null, efforts: [] }]
const provider: ProviderLaunch = {
  providerId: 'opencode-go', endpoint: { wire: 'openai-chat', baseUrl: 'https://opencode.ai/zen/go/v1', anthropic: null },
  models, defaultModel: 'deepseek-v4.1-flash', smallModel: 'deepseek-v4.1-flash', headers: {}, apiKey: 'sk-go'
}
const stage: AgentStage = { sessionsRoot: '/sessions', conversationId: 'c1', stageId: 's1', planOnly: false }
const launch = (onProvider: boolean): AgentLaunch => ({
  providerSessionId: null,
  resume: false,
  handoffPath: null,
  cwd: '/work',
  extraProjects: [],
  ...(onProvider ? { provider } : {})
})

describe('a Hermes conversation on an Antumi provider', () => {
  it('keeps the shared launcher out of the private home’s lazy installs', async () => {
    const prepared = await hermes.launch?.prepare(stage, undefined, launch(true))
    expect(prepared?.env).toMatchObject({ HERMES_HOME: '/sessions/c1/hermes-home', HERMES_DISABLE_LAZY_INSTALLS: '1' })
  })

  it('starts on the user’s own Hermes unchanged when no provider is chosen', async () => {
    const prepared = await hermes.launch?.prepare(stage, undefined, launch(false))
    expect(prepared?.env).toBeUndefined()
  })
})

describe('stopping a conversation’s gateway', () => {
  it('stops the gateway of the home it ran in, and no other', async () => {
    expect(await hermes.launch?.cleanup?.(stage, 'delete')).toBe(true)
    expect(gateway.homes).toEqual(['/sessions/c1/hermes-home'])
    // The mark goes in before the gateway is asked, so a gateway that comes up after the stop cannot go unmarked.
    expect(stale.marked).toContain('/sessions/c1/hermes-home')
    // A gateway that is down cannot still serve on the key, so nothing is left waiting for it.
    expect(stale.cleared).toContain('/sessions/c1/hermes-home')
    expect(stale.order).toEqual(['mark', 'stop', 'clear'])
  })

  it('drops a home whose gateway is gone before it is removed', async () => {
    gateway.outcome = 'absent'
    expect(await hermes.launch?.cleanup?.(stage, 'delete')).toBe(true)
    expect(stale.marked).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.cleared).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.order).toEqual(['mark', 'stop', 'clear'])
  })

  it('says the gateway came down when it did', async () => {
    gateway.outcome = 'stopped'
    expect(await hermes.launch?.cleanup?.(stage, 'credentials')).toBe(true)
    expect(gateway.homes).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.marked).toContain('/sessions/c1/hermes-home')
    expect(stale.cleared).toContain('/sessions/c1/hermes-home')
    // The mark goes in before the gateway is asked, so a gateway that comes up after the stop cannot go unmarked.
    expect(stale.order).toEqual(['mark', 'stop', 'clear'])
  })

  it('reports the gateway still running when a changed key could not stop it', async () => {
    // Whatever the reason, a gateway that will not come down still serves on the key it started on, so the home
    // has not gone and nothing may be read as having taken the key away.
    gateway.outcome = 'kept'
    expect(await hermes.launch?.cleanup?.(stage, 'credentials')).toBe(false)
    expect(gateway.homes).toEqual(['/sessions/c1/hermes-home'])
    // The home that stays behind says so, and the next start on the new key waits for it.
    expect(stale.marked).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.cleared).toEqual([])
    expect(stale.order).toEqual(['mark', 'stop'])
  })

  it('keeps the mark when a deleted conversation’s gateway will not come down', async () => {
    // The conversation is going, but its gateway still serves on the key it started on and the home stays: a task
    // started again under the same id is warned off it rather than attaching to it.
    gateway.outcome = 'kept'
    expect(await hermes.launch?.cleanup?.(stage, 'delete')).toBe(false)
    expect(gateway.homes).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.marked).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.cleared).toEqual([])
    expect(stale.order).toEqual(['mark', 'stop'])
  })

  it('marks the home whose gateway would not come down as holding it', async () => {
    // A rotation that could not confirm the process gone leaves the gateway running, so the home says so for the
    // next provider start to wait on, without a gateway to stop being asked twice.
    await hermes.launch?.markStale?.(stage)
    expect(stale.marked).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.cleared).toEqual([])
    expect(gateway.homes).toEqual([])
  })

  it('reports a home no gateway ever ran in as gone', async () => {
    gateway.outcome = 'absent'
    expect(await hermes.launch?.cleanup?.(stage, 'credentials')).toBe(true)
    // A rotation's stop may be answered before its gateway comes up, so the mark goes in first and only comes
    // out once the gateway is proved gone.
    expect(stale.marked).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.cleared).toEqual(['/sessions/c1/hermes-home'])
    expect(stale.order).toEqual(['mark', 'stop', 'clear'])
  })
})
