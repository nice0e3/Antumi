import { describe, expect, it } from 'vitest'
import type { PluginBadge, PluginInfo } from '@antumi/protocol'
import { applyBadgesChange, badgeKey, badgesOf, indexBadges, visibleBadges } from './plugin-badges'

const task = (id: string) => ({ kind: 'task' as const, id })
const badge = (plugin: string, id: string, text: string, at: number, tone: PluginBadge['tone'] = 'neutral'): PluginBadge => ({ plugin, target: task(id), text, tone, at })
const on = (...ids: string[]) => ids.map((id) => ({ id, enabled: true, problem: null }) as PluginInfo)

describe('plugin badges', () => {
  it('groups badges by what they sit on', () => {
    const index = indexBadges([badge('a.one', 't1', 'x', 1), badge('b.two', 't1', 'y', 2), badge('a.one', 't2', 'z', 3)])
    expect(badgesOf(index, task('t1')).map((each) => each.text)).toEqual(['x', 'y'])
    expect(badgesOf(index, { kind: 'conversation', id: 't1' })).toEqual([])
    expect(Object.keys(index).sort()).toEqual([badgeKey(task('t1')), badgeKey(task('t2'))])
  })

  it('replaces a plugin\'s badge on a target and removes it when cleared, keeping another plugin\'s', () => {
    const start = indexBadges([badge('a.one', 't1', 'old', 1), badge('b.two', 't1', 'other', 2)])
    const replaced = applyBadgesChange(start, { set: [badge('a.one', 't1', 'new', 3)], cleared: [] })
    expect(badgesOf(replaced, task('t1')).map((each) => each.text).sort()).toEqual(['new', 'other'])
    const cleared = applyBadgesChange(replaced, { set: [], cleared: [{ plugin: 'a.one', target: task('t1') }, { plugin: 'b.two', target: task('t1') }] })
    expect(cleared).toEqual({})
  })

  it('returns the same index for a change that changes nothing, and does not touch the one it was given', () => {
    const start = indexBadges([badge('a.one', 't1', 'x', 1)])
    expect(applyBadgesChange(start, { set: [], cleared: [] })).toBe(start)
    applyBadgesChange(start, { set: [badge('a.one', 't1', 'y', 2)], cleared: [] })
    expect(badgesOf(start, task('t1'))[0]?.text).toBe('x')
  })

  it('shows two at most, the newest first, counting the rest, and none of a plugin that is off', () => {
    const list = [badge('a.one', 't', 'a', 1), badge('b.two', 't', 'b', 3), badge('c.three', 't', 'c', 2), badge('d.four', 't', 'd', 9)]
    expect(visibleBadges(list, on('a.one', 'b.two', 'c.three'))).toMatchObject({ shown: [{ text: 'b' }, { text: 'c' }], more: 1 })
    expect(visibleBadges(list, on('a.one'))).toMatchObject({ shown: [{ text: 'a' }], more: 0 })
    expect(visibleBadges(list, null)).toEqual({ shown: [], more: 0 })
    expect(visibleBadges(list, [{ ...on('a.one')[0], enabled: false } as PluginInfo])).toEqual({ shown: [], more: 0 })
  })
})
