import { describe, expect, it } from 'vitest'
import { idlePageSubscription, stepPageSubscription, type PageSubscriptionAction, type PageSubscriptionChange } from './plugin-page-subscription'

function run(visible: boolean, changes: PageSubscriptionChange[]): PageSubscriptionAction[] {
  let state = idlePageSubscription(visible)
  return changes.map((change) => { const next = stepPageSubscription(state, change); state = next.state; return next.action })
}

describe('what a frame has core deliver', () => {
  it('holds what a visible page asks for, and nothing while it asks for nothing', () => {
    expect(run(true, [{ wanted: ['task.created', 'task.statusChanged'] }, { wanted: ['task.statusChanged', 'task.created'] }, { wanted: ['task.created'] }, { wanted: null }, { wanted: [] }]))
      .toEqual([{ kind: 'hold', events: ['task.created', 'task.statusChanged'] }, null, { kind: 'hold', events: ['task.created'] }, { kind: 'release' }, null])
  })

  it('lets go on hide and holds the same set again on show', () => {
    expect(run(true, [{ wanted: ['turn.ended'] }, { visible: false }, { visible: false }, { visible: true }]))
      .toEqual([{ kind: 'hold', events: ['turn.ended'] }, { kind: 'release' }, null, { kind: 'hold', events: ['turn.ended'] }])
  })

  it('keeps what a hidden page asks for without holding it until it is shown', () => {
    expect(run(false, [{ wanted: ['turn.ended'] }, { wanted: ['turn.ended', 'task.created'] }, { visible: true }, { wanted: null }]))
      .toEqual([null, null, { kind: 'hold', events: ['task.created', 'turn.ended'] }, { kind: 'release' }])
  })

  it('releases at the end, whether shown or hidden, and only once', () => {
    expect(run(true, [{ wanted: ['turn.ended'] }, { end: true }, { end: true }])).toEqual([{ kind: 'hold', events: ['turn.ended'] }, { kind: 'release' }, null])
    expect(run(false, [{ wanted: ['turn.ended'] }, { end: true }])).toEqual([null, null])
  })
})
