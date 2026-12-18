import { describe, expect, it } from 'vitest'
import { homeFollows, isHome } from './agent-home'

const id = '00000000-0000-4000-8000-000000000001'
const home = { id, agent: 'claude', archivedAt: null } as const
const developer = { agent: 'claude', capability: 'develop', archivedAt: null, audience: 'user', homeConversationId: id } as const

describe('an agent\'s home conversation', () => {
  it('goes on as the home of the agent it was opened for, on the same agent and as open as it', () => {
    expect(homeFollows(home, developer)).toBe(true)
    expect(homeFollows({ ...home, workspaceReadOnly: true }, { ...developer, capability: 'readOnly' })).toBe(true)
    expect(homeFollows(home, { ...developer, audience: 'both' })).toBe(true)
  })

  it('stops being one when it is put away, or the agent changes what it runs on or how far it may go', () => {
    expect(homeFollows({ ...home, archivedAt: 1 }, developer)).toBe(false)
    expect(homeFollows(home, { ...developer, agent: 'codex' })).toBe(false)
    expect(homeFollows(home, { ...developer, capability: 'readOnly' })).toBe(false)
    expect(homeFollows({ ...home, workspaceReadOnly: true }, developer)).toBe(false)
    expect(homeFollows(home, { ...developer, archivedAt: 1 })).toBe(false)
    expect(homeFollows(home, { ...developer, audience: 'channels' })).toBe(false)
  })

  it('goes on whatever the agent\'s way of working, but not as a home made reading its projects from a folder of its own', () => {
    const coordinator = { ...developer, coordinator: true }
    expect(homeFollows({ ...home, projectPaths: ['/app'] }, coordinator)).toBe(true)
    expect(homeFollows({ ...home, projectPaths: ['/app'] }, developer)).toBe(true)
    expect(homeFollows({ ...home, projectPaths: [] }, coordinator)).toBe(true)
    // A coordinator's home from when its projects were mounted is opened anew, in them.
    expect(homeFollows({ ...home, projectPaths: [], referencePaths: ['/app'] }, coordinator)).toBe(false)
    expect(homeFollows({ ...home, projectPaths: ['/app'], referencePaths: ['/docs'] }, developer)).toBe(true)
  })

  it('is the one the agent names, and no other', () => {
    expect(isHome(home, developer)).toBe(true)
    expect(isHome({ ...home, id: '00000000-0000-4000-8000-000000000002' }, developer)).toBe(false)
    expect(isHome(home, { ...developer, homeConversationId: null })).toBe(false)
    expect(isHome({ ...home, archivedAt: 1 }, developer)).toBe(false)
  })
})
