import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ALLOW_EVERYTHING } from './agent-permissions'
import { AgentProfile } from './agent-profile'
import { AutoInvestigationConfig } from './source'
import { SourceTaskProposal } from './source-writeback'
import { checkExecutorProfile, checkHubProfile, checkProposalProfile, executorProposal, savedHubProfile, sourceExecutors, sourceHubConfig, sourceHubRun, sourceStartMode } from './source-profile'

const developer = { agent: 'claude', capability: 'develop', archivedAt: null, audience: 'user' } as const
const profile = (fields: Partial<AgentProfile> = {}): AgentProfile => AgentProfile.parse({
  id: randomUUID(), name: `Agent ${randomUUID().slice(0, 6)}`, agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1, ...fields
})

describe('checkHubProfile', () => {
  it('runs the hub as an agent that is there, the user\'s to call, on an agent that works unattended', () => {
    expect(checkHubProfile(developer)).toBeNull()
    expect(checkHubProfile({ ...developer, capability: 'readOnly' })).toBeNull()
    expect(checkHubProfile({ ...developer, audience: 'both' })).toBeNull()
    expect(checkHubProfile(null)).toBe('profile-not-found')
    expect(checkHubProfile({ ...developer, archivedAt: 1 })).toBe('profile-archived')
    expect(checkHubProfile({ ...developer, audience: 'channels' })).toBe('profile-for-channels')
    expect(checkHubProfile({ ...developer, agent: 'cursor' })).toBe('agent-unattended-unsupported')
  })

  it('refuses one that only reads on an agent that cannot be held to reading', () => {
    expect(checkHubProfile({ ...developer, agent: 'hermes' })).toBeNull()
    expect(checkHubProfile({ ...developer, agent: 'hermes', capability: 'readOnly' })).toBe('agent-read-only-unsupported')
  })
})

describe('checkExecutorProfile', () => {
  it('gives a task only to an agent that develops and can start with nobody watching', () => {
    expect(checkExecutorProfile(developer)).toBeNull()
    expect(checkExecutorProfile(null)).toBe('profile-not-found')
    expect(checkExecutorProfile({ ...developer, archivedAt: 1 })).toBe('profile-archived')
    expect(checkExecutorProfile({ ...developer, audience: 'channels' })).toBe('profile-for-channels')
    expect(checkExecutorProfile({ ...developer, capability: 'readOnly' })).toBe('profile-read-only')
    expect(checkExecutorProfile({ ...developer, agent: 'cursor' })).toBe('agent-unattended-unsupported')
  })
})

describe('sourceHubRun', () => {
  it.each([
    ['a bare hub with no mode only reads, as an analysis always did', null, undefined, { kind: 'discusses' }],
    ['a bare hub runs in the mode picked', null, 'bypass', { kind: 'picked', mode: 'bypass' }],
    ['an agent held to no mode only reads too', { capability: 'develop' }, undefined, { kind: 'discusses' }],
    ['an agent runs in the mode it is held to', { capability: 'develop', permissions: { mode: 'ask' } }, undefined, { kind: 'held', mode: 'ask' }],
    ['an agent allowed everything is allowed everything', { capability: 'develop', permissions: ALLOW_EVERYTHING }, undefined, { kind: 'held', mode: 'bypass' }],
    ['the mode picked for the source wins over the agent\'s', { capability: 'develop', permissions: { mode: 'bypass' } }, 'ask', { kind: 'picked', mode: 'ask' }],
    ['the mode held to before there were permissions counts', { capability: 'develop', delegationMode: 'acceptEdits' }, undefined, { kind: 'held', mode: 'acceptEdits' }],
    ['an agent that only reads only reads, whatever is picked', { capability: 'readOnly', permissions: ALLOW_EVERYTHING }, 'bypass', { kind: 'reads' }]
  ] as const)('%s', (_, hub, picked, expected) => {
    expect(sourceHubRun(hub, picked)).toEqual(expected)
  })
})

describe('savedHubProfile', () => {
  const previous = { agent: 'claude', profileId: randomUUID() } as const
  it('takes what a client that knows the field sends, null too', () => {
    const other = randomUUID()
    expect(savedHubProfile(previous, { agent: 'codex', profileId: other })).toBe(other)
    expect(savedHubProfile(previous, { agent: 'claude', profileId: null })).toBeNull()
  })

  it('keeps the agent for a client from before, unless it picked another agent', () => {
    expect(savedHubProfile(previous, { agent: 'claude' })).toBe(previous.profileId)
    expect(savedHubProfile(previous, { agent: 'codex' })).toBeNull()
    expect(savedHubProfile(null, { agent: 'claude' })).toBeNull()
    expect(savedHubProfile({ agent: 'claude' }, { agent: 'claude' })).toBeNull()
  })
})

describe('sourceHubConfig', () => {
  const config = AutoInvestigationConfig.parse({ enabled: true, agent: 'codex', model: 'gpt', effort: 'high', modelProvider: 'kimi', permissionMode: 'bypass', note: 'look' })
  it('runs on the agent\'s own agent, model and provider', () => {
    const hub = profile({ agent: 'claude' })
    expect(sourceHubConfig(config, hub)).toEqual({ ...AutoInvestigationConfig.parse({ enabled: true, agent: 'claude', note: 'look', permissionMode: 'bypass' }), profileId: hub.id })
  })

  it('keeps no mode for an agent that only reads', () => {
    expect(sourceHubConfig(config, profile({ capability: 'readOnly' })).permissionMode).toBeUndefined()
  })
})

describe('sourceExecutors', () => {
  it('offers the hub itself where it develops, and the agents it may call that can take a task', () => {
    const fit = profile()
    const reader = profile({ capability: 'readOnly' })
    const archived = profile({ archivedAt: 1 })
    const hub = profile({ callableProfiles: [fit.id, reader.id, archived.id, randomUUID()] })
    const saved = new Map([hub, fit, reader, archived].map((each) => [each.id, each]))
    const find = (id: string) => saved.get(id) ?? null
    expect(sourceExecutors(hub, find).map((each) => each.id)).toEqual([hub.id, fit.id])
    expect(sourceExecutors({ ...hub, capability: 'readOnly' }, find).map((each) => each.id)).toEqual([fit.id])
    expect(sourceExecutors(null, find)).toEqual([])
  })

  it('offers a hub that only coordinates the others alone, and no agent that coordinates', () => {
    const fit = profile()
    const lead = profile({ coordinator: true })
    const hub = profile({ coordinator: true, callableProfiles: [fit.id, lead.id] })
    const saved = new Map([hub, fit, lead].map((each) => [each.id, each]))
    expect(sourceExecutors(hub, (id) => saved.get(id) ?? null).map((each) => each.id)).toEqual([fit.id])
    expect(checkExecutorProfile(lead)).toBe('profile-coordinator')
    expect(checkHubProfile(lead)).toBeNull()
  })
})

describe('checkProposalProfile', () => {
  it('lets a proposal name only an agent its hub is offered, that can take the task now', () => {
    const fit = profile()
    expect(checkProposalProfile(fit, [fit])).toBeNull()
    expect(checkProposalProfile(fit, [])).toBe('profile-not-offered')
    expect(checkProposalProfile({ ...fit, archivedAt: 1 }, [fit])).toBe('profile-archived')
    expect(checkProposalProfile(null, [fit])).toBe('profile-not-found')
  })
})

describe('executorProposal', () => {
  it('runs on the agent\'s own agent, model and provider', () => {
    const proposal = SourceTaskProposal.parse({ title: 'Fix', details: 'Fix it', agent: 'codex', model: 'gpt', effort: 'high', modelProvider: 'kimi', repos: [{ path: '/repo' }] })
    const executor = profile({ agent: 'claude' })
    expect(executorProposal(proposal, executor)).toEqual({ title: 'Fix', details: 'Fix it', agent: 'claude', profileId: executor.id, repos: [{ path: '/repo' }] })
  })
})

describe('sourceStartMode', () => {
  const claude = ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'] as const
  const develops = (mode?: 'ask' | 'acceptEdits' | 'auto' | 'bypass') => profile({ permissions: mode ? { mode } : null })

  it.each([
    ['the agent asks', develops('ask'), 'bypass', [...claude], 'auto', 'ask', 'agent'],
    ['the agent allows everything', develops('bypass'), 'ask', [...claude], 'auto', 'bypass', 'agent'],
    ['the agent has no mode, the hub asks', develops(), 'ask', [...claude], 'auto', 'ask', 'hub'],
    ['the agent has no mode, the hub allows everything', develops(), 'bypass', [...claude], 'auto', 'bypass', 'hub'],
    ['neither has one', develops(), null, [...claude], 'auto', 'auto', 'default'],
    ['the hub only reads', develops(), 'plan', [...claude], 'auto', 'auto', 'default'],
    ['the hub is read-only', develops(), 'readOnly', [...claude], 'auto', 'auto', 'default'],
    ['the agent is gone and the hub has a mode', null, 'acceptEdits', [...claude], 'auto', 'acceptEdits', 'hub'],
    ['the agent lacks its mode, so the next one down', develops('auto'), null, ['plan', 'ask', 'bypass'], 'bypass', 'ask', 'agent'],
    ['the hub holds a mode its agent lacks, so the next one down', develops(), 'auto', ['plan', 'ask', 'bypass'], 'bypass', 'ask', 'hub'],
    ['the agent offers nothing that far down', develops('ask'), null, ['plan', 'bypass'], 'bypass', 'bypass', 'default'],
    ['dependencies leave only a plan', develops('ask'), 'ask', ['plan'], 'plan', 'plan', 'default']
  ] as const)('%s', (_name, saved, hub, offered, fallback, mode, from) => {
    expect(sourceStartMode(saved, hub, offered, fallback)).toEqual({ mode, from })
  })

  it('has no mode where nothing is offered', () => {
    expect(sourceStartMode(develops('ask'), 'ask', [], null)).toBeNull()
  })
})
