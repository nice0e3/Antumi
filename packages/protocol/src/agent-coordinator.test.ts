import { describe, expect, it } from 'vitest'
import { coordinates, coordinating, ownEntry, savedCoordinator, takesWork } from './agent-coordinator'
import { AgentProfile } from './agent-profile'
import { CORE_FEATURES } from './rpc'

const developer = { capability: 'develop', audience: 'user' } as const
const profile = AgentProfile.parse({ id: '00000000-0000-4000-8000-000000000001', name: 'Lead', agent: 'claude', capability: 'develop', coordinator: true, archivedAt: null, createdAt: 1, updatedAt: 1 })

describe('an agent that only coordinates', () => {
  it('is a developing one set to, answering more than chat platforms', () => {
    expect(coordinates({ ...developer, coordinator: true })).toBe(true)
    expect(coordinates({ ...developer, audience: 'both', coordinator: true })).toBe(true)
    expect(coordinates(developer)).toBe(false)
    expect(coordinates({ ...developer, coordinator: false })).toBe(false)
    expect(coordinates({ ...developer, capability: 'readOnly', coordinator: true })).toBe(false)
    expect(coordinates({ ...developer, audience: 'channels', coordinator: true })).toBe(false)
    expect(coordinates(null)).toBe(false)
  })

  it('keeps the setting through a writer that does not know it, and drops it where it no longer applies', () => {
    expect(savedCoordinator(null, { ...developer, coordinator: true })).toBe(true)
    expect(savedCoordinator({ coordinator: true }, developer)).toBe(true)
    expect(savedCoordinator({ coordinator: true }, { ...developer, coordinator: false })).toBe(false)
    expect(savedCoordinator(null, developer)).toBeUndefined()
    expect(savedCoordinator({ coordinator: true }, { ...developer, capability: 'readOnly' })).toBe(false)
    expect(savedCoordinator(null, { ...developer, audience: 'channels', coordinator: true })).toBe(false)
    expect(savedCoordinator(null, { ...developer, capability: 'readOnly' })).toBeUndefined()
  })

  it('takes no work from others', () => {
    expect(takesWork({ ...developer, coordinator: true })).toBe(false)
    expect(takesWork(developer)).toBe(true)
    expect(takesWork({ ...developer, capability: 'readOnly', coordinator: true })).toBe(true)
  })
})

describe('where a conversation coordinates', () => {
  const own = { profile }
  it('runs as the agent\'s own: home, direct, a routine\'s run, an open thread', () => {
    expect(coordinating(own)).toBe(true)
    const channel = { channelId: '00000000-0000-4000-8000-000000000003', platform: 'slack', asker: 'a', place: 'p' } as const
    expect(coordinating({ ...own, channel: { ...channel, open: true } })).toBe(true)
    expect(coordinating({ ...own, channel })).toBe(false)
    expect(coordinating({ profile: { ...profile, coordinator: false } })).toBe(false)
    expect(coordinating({ profile: null })).toBe(false)
  })

  it('does not as part of something else', () => {
    const id = '00000000-0000-4000-8000-000000000002'
    for (const part of [{ parentConversationId: id }, { agentCallId: id }, { squadRunId: id }, { taskId: 't' }, { discussionId: id }, { helperOf: id }, { autoInvestigationId: id }]) {
      expect(ownEntry(part)).toBe(false)
      expect(coordinating({ ...own, ...part })).toBe(false)
    }
    expect(ownEntry({})).toBe(true)
  })
})

describe('the feature', () => {
  it('is one core names, for clients to offer the setting', () => {
    expect(CORE_FEATURES).toContain('agent-coordinator')
  })
})
