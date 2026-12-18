import { describe, expect, it } from 'vitest'
import { checkScheduleTask } from './schedule'
import { checkStart, Task } from './task'
import { checkTaskProfile } from './task-profile'

const developer = { capability: 'develop', archivedAt: null, audience: 'user' } as const
const task = (fields: Partial<Task> = {}) => Task.parse({
  id: 't', title: 'T', details: '', status: 'pending', repos: [{ path: '/app', worktreePath: null, branch: null }], dependsOn: [], agent: 'claude', createdAt: 1, updatedAt: 1, ...fields
})

describe('checkTaskProfile', () => {
  it('gives a task only to a saved agent that is there, the user\'s to call, and develops', () => {
    expect(checkTaskProfile(developer)).toBeNull()
    expect(checkTaskProfile({ ...developer, audience: 'both' })).toBeNull()
    expect(checkTaskProfile(null)).toBe('profile-not-found')
    expect(checkTaskProfile({ ...developer, archivedAt: 1 })).toBe('profile-archived')
    expect(checkTaskProfile({ ...developer, audience: 'channels' })).toBe('profile-for-channels')
    expect(checkTaskProfile({ ...developer, capability: 'readOnly' })).toBe('profile-read-only')
  })

  it('gives none to one that only coordinates, which hands tasks out', () => {
    expect(checkTaskProfile({ ...developer, coordinator: true })).toBe('profile-coordinator')
    expect(checkTaskProfile({ ...developer, coordinator: false })).toBeNull()
    expect(checkStart(task({ profileId: '00000000-0000-4000-8000-000000000001' }), [], { ...developer, coordinator: true })).toBe('profile-coordinator')
  })
})

describe('starting a task given to a saved agent', () => {
  const given = task({ profileId: '00000000-0000-4000-8000-000000000001' })

  it('waits on the agent being able to take it, where the caller knows the agent', () => {
    expect(checkStart(given, [], developer)).toBeNull()
    expect(checkStart(given, [], null)).toBe('profile-not-found')
    expect(checkStart(given, [], { ...developer, archivedAt: 1 })).toBe('profile-archived')
    expect(checkScheduleTask(given, [], { ...developer, capability: 'readOnly' })).toBe('profile-read-only')
    // A client from before does not know the agent, and core asks again as it starts the task.
    expect(checkStart(given, [])).toBeNull()
    // Planning that is open can still be read, whatever became of the agent.
    expect(checkStart({ ...given, conversationId: 'c' }, [{ status: 'running' }], null)).toBe('planning')
  })

  it('asks nothing of an agent for a task given to none', () => {
    expect(checkStart(task(), [], null)).toBeNull()
    expect(checkStart(task({ agent: null }), [], developer)).toBe('missing-agent')
  })
})
