import { describe, expect, it } from 'vitest'
import type { PluginViewShownNode } from '@antumi/protocol'
import { groupNodes } from './plugin-view-nodes'
import { viewIcon, viewTone } from './plugin-view-style'

const stat = (label: string): PluginViewShownNode => ({ type: 'stat', label, value: '1' })

describe('laying out a view', () => {
  it('gathers stats that follow one another and leaves the rest in order', () => {
    const groups = groupNodes([stat('a'), stat('b'), { type: 'detail', markdown: 'x' }, stat('c'), { type: 'unsupported' }])
    expect(groups.map((group) => group.kind === 'stats' ? group.stats.map((each) => each.label) : group.node.type)).toEqual([['a', 'b'], 'detail', ['c'], 'unsupported'])
  })

  it('reads a tone or an icon it does not know as the plain one', () => {
    expect([viewTone('danger'), viewTone('purple'), viewTone(undefined)]).toEqual(['danger', 'neutral', 'neutral'])
    expect([viewIcon('branch'), viewIcon('rocket'), viewIcon(undefined)]).toEqual(['branch', null, null])
  })
})
