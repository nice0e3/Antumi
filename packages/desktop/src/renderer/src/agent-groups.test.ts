import { describe, expect, it } from 'vitest'
import type { AgentGroup } from '@antumi/protocol'
import { ALL_GROUPS, UNGROUPED, currentGroupFilter, groupCounts, groupOf, groupSections, inGroupFilter, withGroupSections } from './agent-groups'

const group = (id: string, name: string): AgentGroup => ({ id, name, createdAt: 1, updatedAt: 1 })
const front = group('g-front', '前端')
const back = group('g-back', 'Backend')
const groups = [back, front]
const profiles = [
  { id: 'a', name: 'A', groupId: front.id },
  { id: 'b', name: 'B', groupId: null },
  { id: 'c', name: 'C', groupId: back.id },
  { id: 'd', name: 'D' },
  { id: 'e', name: 'E', groupId: 'gone' },
  { id: 'f', name: 'F', groupId: front.id }
]

describe('agent groups on the Agents page', () => {
  it('reads a profile in a group that is gone as ungrouped', () => {
    expect(groupOf(profiles[0]!, groups)).toBe(front.id)
    expect(groupOf(profiles[3]!, groups)).toBeNull()
    expect(groupOf(profiles[4]!, groups)).toBeNull()
  })

  it('filters to all, one group, or the ungrouped', () => {
    const ids = (filter: string) => profiles.filter((item) => inGroupFilter(item, filter, groups)).map((item) => item.id)
    expect(ids(ALL_GROUPS)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(ids(front.id)).toEqual(['a', 'f'])
    expect(ids(UNGROUPED)).toEqual(['b', 'd', 'e'])
  })

  it('falls back to all when the group shown is deleted, or there are none left', () => {
    expect(currentGroupFilter(front.id, groups)).toBe(front.id)
    expect(currentGroupFilter('gone', groups)).toBe(ALL_GROUPS)
    expect(currentGroupFilter(UNGROUPED, groups)).toBe(UNGROUPED)
    expect(currentGroupFilter(UNGROUPED, [])).toBe(ALL_GROUPS)
  })

  it('counts each group and the ungrouped', () => {
    expect(groupCounts(profiles, groups)).toEqual({ byGroup: { [back.id]: 1, [front.id]: 2 }, ungrouped: 3 })
    expect(groupCounts([], groups)).toEqual({ byGroup: { [back.id]: 0, [front.id]: 0 }, ungrouped: 0 })
  })
})

describe('agent groups in pickers', () => {
  it('lists options under their groups by name, the ungrouped last, keeping their order', () => {
    const sections = groupSections(profiles, (item) => item.groupId, groups, '未分组')
    expect(sections.map((section) => [section.label, section.items.map((item) => item.id)])).toEqual([
      ['前端', ['a', 'f']], ['Backend', ['c']], ['未分组', ['b', 'd', 'e']]
    ])
  })

  it('leaves out empty groups, and headings altogether when there are no groups', () => {
    expect(groupSections([profiles[0]!], (item) => item.groupId, groups, '未分组').map((section) => section.label)).toEqual(['前端'])
    expect(groupSections(profiles, (item) => item.groupId, [], '未分组')).toEqual([{ id: UNGROUPED, label: null, items: profiles }])
    expect(groupSections([], (item: { groupId: string }) => item.groupId, [], '未分组')).toEqual([])
  })

  it('flattens them for a picker, each option naming its heading', () => {
    expect(withGroupSections(profiles, (item) => item.groupId, groups, 'None').map((item) => `${item.section}:${item.id}`))
      .toEqual(['前端:a', '前端:f', 'Backend:c', 'None:b', 'None:d', 'None:e'])
    expect(withGroupSections(profiles, (item) => item.groupId, [], 'None').every((item) => item.section === undefined)).toBe(true)
  })
})
