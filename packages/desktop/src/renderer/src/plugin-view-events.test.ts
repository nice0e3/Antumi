import { describe, expect, it } from 'vitest'
import { changesView, emitPluginViewChanged, onPluginViewChanged } from './plugin-view-events'

const shown = { plugin: 'a.one', view: 'ci', target: { kind: 'task' as const, id: 't1' } }

describe('which surface a view change is for', () => {
  it('names the plugin, the view and, when it has one, the target', () => {
    expect(changesView({ plugin: 'a.one', view: 'ci' }, shown)).toBe(true)
    expect(changesView({ plugin: 'a.one', view: 'ci', target: { kind: 'task', id: 't1' } }, shown)).toBe(true)
    expect(changesView({ plugin: 'a.one', view: 'ci', target: { kind: 'task', id: 't2' } }, shown)).toBe(false)
    expect(changesView({ plugin: 'a.one', view: 'ci', target: { kind: 'conversation', id: 't1' } }, shown)).toBe(false)
    expect(changesView({ plugin: 'b.two', view: 'ci' }, shown)).toBe(false)
    expect(changesView({ plugin: 'a.one', view: 'other' }, shown)).toBe(false)
  })

  it('reaches those listening, until they stop', () => {
    const heard: string[] = []
    const stop = onPluginViewChanged((change) => heard.push(change.view))
    emitPluginViewChanged({ plugin: 'a.one', view: 'x' })
    stop()
    emitPluginViewChanged({ plugin: 'a.one', view: 'y' })
    expect(heard).toEqual(['x'])
  })
})
