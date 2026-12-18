import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AgentProfile, AutoInvestigationConfig, agentDescriptor, type SourceTaskProposal } from '@antumi/protocol'
import { hubAgent, proposalExecutor, sourceExecutorStart, sourceHubLaunch, type HubProfiles } from './source-hub'

const bare = AutoInvestigationConfig.parse({ enabled: true, agent: 'codex', model: 'gpt', effort: 'high', modelProvider: 'kimi', note: 'look' })
const saved = (fields: Partial<AgentProfile> = {}): AgentProfile => AgentProfile.parse({
  id: randomUUID(), name: 'Triage', agent: 'claude', model: 'opus', effort: 'max', modelProvider: null, capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1, ...fields
})
// The mode an agent holds to, as Claude has it, and the next down where an agent lacks it.
const profilesOf = (...agents: AgentProfile[]): HubProfiles => ({
  saved: (id) => agents.find((each) => each.id === id) ?? null,
  heldMode: async (profile) => profile.permissions?.mode === 'bypass' && profile.agent === 'hermes' ? 'auto' : profile.permissions?.mode ?? null
})

describe('sourceHubLaunch', () => {
  it('starts a bare hub as its settings say, as before', async () => {
    expect(await sourceHubLaunch(bare, profilesOf())).toEqual({ agent: 'codex', permissionMode: 'readOnly', allowBypass: false, readOnly: false, model: 'gpt', effort: 'high', modelProvider: 'kimi' })
    expect(await sourceHubLaunch({ ...bare, permissionMode: 'bypass' }, null)).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
  })

  it.each([
    ['only reads for an agent held to no mode', {}, undefined, { permissionMode: agentDescriptor('claude').discussionMode, allowBypass: false, readOnly: false }],
    ['works in the mode the agent is held to', { permissions: { mode: 'acceptEdits' } }, undefined, { permissionMode: 'acceptEdits', allowBypass: false, readOnly: false }],
    ['brings allowing everything for an agent allowed it', { permissions: { mode: 'bypass' } }, undefined, { permissionMode: 'bypass', allowBypass: true, readOnly: false }],
    ['brings it on an agent with no such mode too', { agent: 'hermes', permissions: { mode: 'bypass' } }, undefined, { agent: 'hermes', permissionMode: 'auto', allowBypass: true }],
    ['goes by the mode picked for the source', { permissions: { mode: 'bypass' } }, 'ask', { permissionMode: 'ask', allowBypass: false }],
    ['only reads for an agent that only reads', { capability: 'readOnly', permissions: { mode: 'bypass' } }, 'bypass', { permissionMode: agentDescriptor('claude').readOnlyMode, allowBypass: false, readOnly: true }]
  ] as const)('%s', async (_, fields, permissionMode, expected) => {
    const hub = saved(fields)
    const launch = await sourceHubLaunch({ ...bare, profileId: hub.id, ...(permissionMode ? { permissionMode } : {}) }, profilesOf(hub))
    expect(launch).toMatchObject({ agent: hub.agent, model: 'opus', effort: 'max', profile: hub, ...expected })
    expect(launch.modelProvider).toBeUndefined()
  })

  it('refuses an agent gone or unfit, saying why, rather than starting the bare agent', async () => {
    const archived = saved({ archivedAt: 1 })
    await expect(sourceHubLaunch({ ...bare, profileId: archived.id }, profilesOf(archived))).rejects.toMatchObject({ reason: 'profile-archived', message: expect.stringContaining('已归档') })
    await expect(sourceHubLaunch({ ...bare, profileId: randomUUID() }, profilesOf())).rejects.toMatchObject({ reason: 'profile-not-found' })
    await expect(sourceHubLaunch({ ...bare, profileId: randomUUID() }, null)).rejects.toMatchObject({ reason: 'profile-not-found' })
    const channels = saved({ audience: 'channels' })
    await expect(sourceHubLaunch({ ...bare, profileId: channels.id }, profilesOf(channels))).rejects.toMatchObject({ reason: 'profile-for-channels' })
  })
})

describe('hubAgent', () => {
  it('is the saved agent\'s agent as it is now, or the bare one', () => {
    const hub = saved({ agent: 'gemini' })
    expect(hubAgent({ agent: 'claude', profileId: hub.id }, profilesOf(hub))).toBe('gemini')
    expect(hubAgent({ agent: 'claude', profileId: randomUUID() }, profilesOf(hub))).toBeNull()
    expect(hubAgent({ agent: 'claude' }, null)).toBe('claude')
  })
})

describe('proposalExecutor', () => {
  const proposal: SourceTaskProposal = { title: 'Fix', details: 'Fix it', agent: 'codex', model: 'gpt', repos: [{ path: '/repo' }] }
  it('leaves a proposal that names no agent as it is', () => {
    expect(proposalExecutor(proposal, null, null)).toEqual(proposal)
    expect(proposalExecutor({ ...proposal, profileId: null }, null, null)).toEqual(proposal)
  })

  it('gives the task to the hub itself or one it may call, on that agent\'s own agent and model', () => {
    const callable = saved({ agent: 'gemini' })
    const hub = saved({ callableProfiles: [callable.id] })
    const profiles = profilesOf(hub, callable)
    expect(proposalExecutor({ ...proposal, profileId: callable.id }, hub.id, profiles)).toEqual({ title: 'Fix', details: 'Fix it', agent: 'gemini', profileId: callable.id, repos: [{ path: '/repo' }] })
    expect(proposalExecutor({ ...proposal, profileId: hub.id }, hub.id, profiles)).toMatchObject({ agent: 'claude', profileId: hub.id })
  })

  it('refuses one the hub is not offered, or that cannot take the task, saying why', () => {
    const stranger = saved()
    const reader = saved({ capability: 'readOnly' })
    const hub = saved({ callableProfiles: [reader.id] })
    const profiles = profilesOf(hub, stranger, reader)
    expect(() => proposalExecutor({ ...proposal, profileId: stranger.id }, hub.id, profiles)).toThrow(expect.objectContaining({ reason: 'profile-not-offered', message: expect.stringContaining('启动指令里列出') }))
    expect(() => proposalExecutor({ ...proposal, profileId: reader.id }, hub.id, profiles)).toThrow(expect.objectContaining({ reason: 'profile-read-only' }))
    // A bare hub is offered none.
    expect(() => proposalExecutor({ ...proposal, profileId: stranger.id }, null, profiles)).toThrow(expect.objectContaining({ reason: 'profile-not-offered' }))
  })
})

describe('sourceExecutorStart', () => {
  const proposal: SourceTaskProposal = { title: 'Fix', details: 'Fix it', agent: 'codex', model: 'gpt', effort: 'high', modelProvider: 'kimi', repos: [{ path: '/repo' }] }
  const starts: unknown[][] = []
  const startMode = async (...args: unknown[]) => { starts.push(args); return 'bypass' as const }

  it('starts a bare agent as the proposal says, in the mode unattended runs go in', async () => {
    starts.length = 0
    expect(await sourceExecutorStart(proposal, 'bypass', null, startMode)).toEqual({ agent: 'codex', model: 'gpt', effort: 'high', modelProvider: 'kimi', permissionMode: 'bypass' })
    expect(starts).toEqual([['codex', 'bypass', 'gpt', 'kimi']])
  })

  it('starts a saved agent as it is now: allowed everything where held to no mode that asks, else in its mode', async () => {
    starts.length = 0
    const free = saved({ agent: 'gemini' })
    const asks = saved({ permissions: { mode: 'ask' } })
    const profiles = profilesOf(free, asks)
    expect(await sourceExecutorStart({ ...proposal, profileId: free.id }, 'bypass', profiles, startMode)).toMatchObject({ agent: 'gemini', model: 'opus', effort: 'max', permissionMode: 'bypass', profile: free })
    expect(starts).toEqual([['gemini', 'bypass', 'opus', undefined]])
    expect(await sourceExecutorStart({ ...proposal, profileId: asks.id }, 'bypass', profiles, startMode)).toMatchObject({ agent: 'claude', permissionMode: 'ask' })
  })

  it('refuses an agent gone or no longer fit, rather than starting the bare agent', async () => {
    const archived = saved({ archivedAt: 1 })
    await expect(sourceExecutorStart({ ...proposal, profileId: archived.id }, 'bypass', profilesOf(archived), startMode)).rejects.toMatchObject({ reason: 'profile-archived', message: expect.stringContaining('已归档') })
    await expect(sourceExecutorStart({ ...proposal, profileId: archived.id }, 'bypass', null, startMode)).rejects.toMatchObject({ reason: 'profile-not-found' })
  })
})
