import { describe, expect, it } from 'vitest'
import { actionCommandArgs } from './plugin-view-actions'

describe('what an action runs its command with', () => {
  it('names the view, its form values and what the panel follows', () => {
    expect(actionCommandArgs({}, 'ci', { branch: 'main', force: true }, { kind: 'task', id: 't1' })).toEqual({ view: { id: 'ci', values: { branch: 'main', force: true } }, target: { kind: 'task', id: 't1' } })
  })

  it('leaves out values and target when there are none', () => {
    expect(actionCommandArgs({}, 'summary', undefined, null)).toEqual({ view: { id: 'summary' } })
    expect(actionCommandArgs({}, 'summary', {}, undefined)).toEqual({ view: { id: 'summary' } })
  })

  it('names no view for a chat card, which has none', () => {
    expect(actionCommandArgs({}, null, undefined, { kind: 'conversation', id: 'c1' })).toEqual({ target: { kind: 'conversation', id: 'c1' } })
  })

  it('carries the action\'s own args as params, apart from the target and the view', () => {
    expect(actionCommandArgs({ args: { job: 'test', target: { kind: 'task', id: 'x' }, view: 'other' } }, 'ci', undefined, { kind: 'conversation', id: 'c1' })).toEqual({
      params: { job: 'test', target: { kind: 'task', id: 'x' }, view: 'other' }, view: { id: 'ci' }, target: { kind: 'conversation', id: 'c1' }
    })
  })

  it('sends no params for an action without args', () => {
    expect(actionCommandArgs({ args: {} }, 'ci', undefined, null)).toEqual({ view: { id: 'ci' } })
  })
})
