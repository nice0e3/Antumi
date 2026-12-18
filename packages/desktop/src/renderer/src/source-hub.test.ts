import { describe, expect, it } from 'vitest'
import { AgentProfile, AutoInvestigationConfig } from '@antumi/protocol'
import { bareHubRunMode, hubChoices, hubRunMode, withCoordinator } from './source-hub'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const profile = (n: number, name: string, fields: Partial<AgentProfile> = {}) => AgentProfile.parse({ id: id(n), name, agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1, ...fields })

describe('hubChoices', () => {
  it('lists the agents that can be the hub by name, and the one picked whatever became of it', () => {
    const archived = profile(1, 'Archived', { archivedAt: 1 })
    const channels = profile(2, 'Channels', { audience: 'channels' })
    const reader = profile(3, 'Reader', { capability: 'readOnly' })
    const triage = profile(4, 'Triage')
    expect(hubChoices([triage, archived, channels, reader], null).map((each) => each.name)).toEqual(['Reader', 'Triage'])
    expect(hubChoices([triage, archived, channels, reader], archived.id).map((each) => each.name)).toEqual(['Archived', 'Reader', 'Triage'])
  })
})

describe('withCoordinator', () => {
  it('takes every field of the choice, so a bare agent\'s model and mode do not linger under a saved agent', () => {
    const settings = AutoInvestigationConfig.parse({ enabled: true, agent: 'codex', model: 'gpt', effort: 'high', permissionMode: 'bypass', note: 'look' })
    const next = withCoordinator(settings, { agent: 'claude', profileId: id(4) })
    expect(next).toMatchObject({ enabled: true, agent: 'claude', profileId: id(4), note: 'look' })
    expect(next.model).toBeUndefined()
    expect(next.permissionMode).toBeUndefined()
    expect(withCoordinator(next, { agent: 'codex', profileId: null })).toMatchObject({ agent: 'codex', profileId: null })
  })
})

it('switches a team to and from a profile or the same bare agent without keeping overrides', () => {
  const first = AutoInvestigationConfig.parse({ agent: 'claude', profileId: id(1), modelProvider: 'old', permissionMode: 'bypass', note: 'Review' })
  const team = withCoordinator(first, { agent: 'claude', squadId: id(2), profileId: null })
  expect(team).toMatchObject({ agent: 'claude', squadId: id(2), profileId: null, note: 'Review' })
  expect(team.modelProvider).toBeUndefined()
  expect(team.permissionMode).toBeUndefined()
  expect(withCoordinator(team, { agent: 'claude', squadId: null, profileId: null }).squadId).toBeNull()
})

describe('hubRunMode', () => {
  it('names the mode the hub runs in: the one picked, else the agent\'s own, else none because it only reads', () => {
    const bare = profile(1, 'Bare')
    expect(hubRunMode(bare, undefined)).toBeNull()
    expect(hubRunMode(bare, 'acceptEdits')).toBe('acceptEdits')
    expect(hubRunMode(profile(2, 'Held', { permissions: { mode: 'ask' } }), undefined)).toBe('ask')
    expect(hubRunMode(profile(3, 'Held', { permissions: { mode: 'ask' } }), 'bypass')).toBe('bypass')
    expect(hubRunMode(profile(4, 'Reader', { capability: 'readOnly', permissions: { mode: 'ask' } }), 'bypass')).toBeNull()
  })
})

describe('bareHubRunMode', () => {
  it('names no mode for a bare hub with none picked, which only reads, but takes the one picked literally', () => {
    expect(bareHubRunMode(undefined, 'plan', true)).toBeNull()
    expect(bareHubRunMode('plan', 'plan', true)).toBe('plan')
    expect(bareHubRunMode('bypass', 'plan', true)).toBe('bypass')
    expect(bareHubRunMode(undefined, 'plan', false)).toBe('plan')
  })
})
