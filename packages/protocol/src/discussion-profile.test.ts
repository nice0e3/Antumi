import { describe, expect, it } from 'vitest'
import { AgentProfile } from './agent-profile'
import { checkDiscussionProfile, discussionMemberOf, repeatedDiscussionProfile } from './discussion-profile'

const ID = '11111111-1111-4111-8111-111111111111'
const profile = (fields: Record<string, unknown> = {}) => AgentProfile.parse({ id: ID, name: 'Reviewer', agent: 'codex', archivedAt: null, createdAt: 0, updatedAt: 0, ...fields })

describe('a saved agent in a group chat', () => {
  it('fits unless gone, archived or for chat platforms alone, whatever it may do', () => {
    expect(checkDiscussionProfile(null)).toBe('profile-not-found')
    expect(checkDiscussionProfile(profile({ archivedAt: 1 }))).toBe('profile-archived')
    expect(checkDiscussionProfile(profile({ audience: 'channels' }))).toBe('profile-for-channels')
    expect(checkDiscussionProfile(profile({ audience: 'both' }))).toBeNull()
    expect(checkDiscussionProfile(profile({ capability: 'develop', coordinator: true }))).toBeNull()
  })

  it('takes the agent\'s name and where it runs, and keeps the member\'s stance and mode', () => {
    const member = discussionMemberOf({ agent: 'claude', name: 'Ann', model: 'sonnet', effort: 'high', modelProvider: 'gw', role: 'push back', permissionMode: 'plan' }, profile({ model: 'gpt-5' }))
    expect(member).toEqual({ profileId: ID, agent: 'codex', name: 'Reviewer', model: 'gpt-5', role: 'push back', permissionMode: 'plan' })
  })

  it('finds an agent picked twice', () => {
    expect(repeatedDiscussionProfile([{ profileId: ID }, {}, { profileId: null }])).toBeNull()
    expect(repeatedDiscussionProfile([{ profileId: ID }, {}, { profileId: ID }])).toBe(ID)
  })
})
