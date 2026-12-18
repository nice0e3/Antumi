import { describe, expect, it } from 'vitest'
import type { TodoGroup } from '@antumi/protocol'
import { addCheck, doneTodoCount, handOverDraft, openOwnedCount, openSections, openTodoCount, todoChipValue, todoGroupDone, todoSide, todosShown, todosTickable, withChecks } from './conversation-todos'
import { fill, strings } from './i18n'
import { messageBlocks } from './message-quotes'

const item = (id: string, done: boolean, owner: 'user' | 'agent' = 'user') => ({ id, text: id, owner, done, createdAt: 1, doneAt: done ? 2 : null })
const group = (id: string, items: ReturnType<typeof item>[]): TodoGroup => ({ id, title: id, note: null, items, createdAt: 1, updatedAt: 1 })

const groups = [
  group('g1', [item('a', false), item('b', true, 'agent'), item('c', false, 'agent')]),
  group('g2', [item('d', true), item('e', true)])
]

describe('a conversation\'s to-dos on the phone', () => {
  it('counts what is open and what is done', () => {
    expect(openTodoCount(groups)).toBe(2)
    expect(doneTodoCount(groups)).toBe(3)
    expect(todoGroupDone(groups[1]!)).toBe(true)
  })

  it('splits open and done, keeping each group with its items on that side', () => {
    expect(todoSide(groups, 'open').map(({ group, items }) => [group.id, items.map((each) => each.id)])).toEqual([['g1', ['a', 'c']]])
    expect(todoSide(groups, 'done').map(({ group, items }) => [group.id, items.map((each) => each.id)])).toEqual([['g1', ['b']], ['g2', ['d', 'e']]])
  })

  it('counts on the chip only what falls to the person, and says so when only an agent\'s are left', () => {
    expect(openOwnedCount(groups, 'user')).toBe(1)
    expect(openOwnedCount(groups, 'agent')).toBe(1)
    expect(todoChipValue(groups)).toBe('1')
    const agentsOnly = [group('g1', [item('a', true), item('c', false, 'agent'), item('f', false, 'agent')])]
    expect(todoChipValue(agentsOnly)).toBe(fill(strings.todosAgentOnly, { count: 2 }))
    expect(todoChipValue([groups[1]!])).toBe(strings.todosAllFinished)
  })

  it('splits the open side into the person\'s and the agent\'s, each by group, a mixed group in both', () => {
    const mixed = [
      group('mine', [item('m1', false), item('m2', false)]),
      group('agents', [item('a1', false, 'agent')]),
      group('both', [item('b1', false), item('b2', false, 'agent'), item('b3', true, 'agent')]),
      group('done', [item('d1', true)])
    ]
    const shape = openSections(mixed).map((section) => [section.owner, section.count, section.views.map(({ group, items }) => [group.id, items.map((each) => each.id)])])
    expect(shape).toEqual([
      ['user', 3, [['mine', ['m1', 'm2']], ['both', ['b1']]]],
      ['agent', 2, [['agents', ['a1']], ['both', ['b2']]]]
    ])
    expect(openSections([mixed[0]!]).map((section) => section.owner)).toEqual(['user'])
    expect(openSections([mixed[3]!])).toEqual([])
  })

  it('hands an item over as a quote and the ask, after any draft', () => {
    const ask = strings.todoHandOverAsk
    expect(handOverDraft('', '  跑一遍发布\n\n核对版本号 ')).toBe(`> 跑一遍发布\n>\n> 核对版本号\n\n${ask}`)
    expect(handOverDraft('先看这个  \n', '跑测试')).toBe(`先看这个\n\n> 跑测试\n\n${ask}`)
    expect(handOverDraft('  \n', '跑测试')).toBe(`> 跑测试\n\n${ask}`)
  })

  it('hands over what the sent message draws as the item quoted, then the desktop’s ask', () => {
    expect(messageBlocks(handOverDraft('先看这个', '跑一遍发布\n核对版本号'))).toEqual([
      { kind: 'text', text: '先看这个' },
      { kind: 'quote', text: '跑一遍发布\n核对版本号' },
      { kind: 'text', text: strings.todoHandOverAsk }
    ])
  })

  it('lets only an operating phone tick, and only where the computer offers them', () => {
    expect(todosShown(['mobile-todos'])).toBe(true)
    expect(todosShown([])).toBe(false)
    expect(todosTickable(['mobile-todos'], true)).toBe(true)
    expect(todosTickable(['mobile-todos'], false)).toBe(false)
    expect(todosTickable([], true)).toBe(false)
  })

  it('lays ticks on their way over the list, an item or a whole group', () => {
    const one = withChecks(groups, [{ groupId: 'g1', itemId: 'a', done: true }])
    expect(one[0]!.items.map((each) => each.done)).toEqual([true, true, false])
    expect(one[1]).toBe(groups[1])
    const whole = withChecks(groups, [{ groupId: 'g2', itemId: null, done: false }])
    expect(whole[1]!.items.every((each) => !each.done)).toBe(true)
    expect(withChecks(groups, [])).toEqual(groups)
  })

  it('keeps one tick per thing, a group\'s replacing its items\'', () => {
    let checks = addCheck([], { groupId: 'g1', itemId: 'a', done: true })
    checks = addCheck(checks, { groupId: 'g1', itemId: 'a', done: false })
    expect(checks).toEqual([{ groupId: 'g1', itemId: 'a', done: false }])
    checks = addCheck(checks, { groupId: 'g1', itemId: null, done: true })
    expect(checks).toEqual([{ groupId: 'g1', itemId: null, done: true }])
  })
})
