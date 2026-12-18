import { describe, expect, it } from 'vitest'
import { AgentProfile } from '@antumi/protocol'
import { taskProfile, taskRunsOn } from './task-profile'

const id = '00000000-0000-4000-8000-000000000001'
const profile = AgentProfile.parse({ id, name: '实现者', agent: 'claude', model: 'haiku', effort: 'low', modelProvider: 'relay', archivedAt: null, createdAt: 1, updatedAt: 1 })

describe('taskProfile', () => {
  it('tells a task given to none from one whose agent is gone', () => {
    expect(taskProfile({}, { [id]: profile })).toBeUndefined()
    expect(taskProfile({ profileId: null }, {})).toBeUndefined()
    expect(taskProfile({ profileId: id }, { [id]: profile })).toBe(profile)
    expect(taskProfile({ profileId: id }, {})).toBeNull()
  })
})

describe('taskRunsOn', () => {
  it('leaves a task given to none on its own launch', () => {
    expect(taskRunsOn({ model: 'sonnet', modelProvider: 'other' }, undefined)).toEqual({ model: 'sonnet', effort: undefined, modelProvider: 'other' })
  })

  it('takes the agent\'s provider always, and its model and effort where none was picked', () => {
    expect(taskRunsOn({}, profile)).toEqual({ model: 'haiku', effort: 'low', modelProvider: 'relay' })
    expect(taskRunsOn({ model: null, effort: null, modelProvider: null }, profile)).toEqual({ model: 'haiku', effort: 'low', modelProvider: 'relay' })
    // A picked model does not take the agent's effort along.
    expect(taskRunsOn({ model: 'sonnet', modelProvider: 'other' }, profile)).toEqual({ model: 'sonnet', effort: undefined, modelProvider: 'relay' })
    expect(taskRunsOn({ model: 'sonnet', effort: 'high' }, profile)).toMatchObject({ model: 'sonnet', effort: 'high' })
  })
})
