import { describe, expect, it } from 'vitest'
import { withoutMessageNotes } from './agent-update'
import { workNoteMessage } from './handed-out-work'
import { hasMemoryChanges, hasMemoryUpdateNote, memoryChanges, memoryUpdateMessage, withoutMemoryUpdateNote, type KnownMemory } from './memory-update'

const entry = (id: string, text = `entry ${id}`): KnownMemory => ({ id, line: `[${id}] (通用) ${text}` })

describe('what an agent is told of its memory changing', () => {
  it.each<[string, KnownMemory[], KnownMemory[], string[], { added: string[]; removed: string[] }]>([
    ['nothing changed', [entry('a'), entry('b')], [entry('a'), entry('b')], [], { added: [], removed: [] }],
    ['one saved since', [entry('a')], [entry('a'), entry('b')], [], { added: ['b'], removed: [] }],
    ['one deleted since', [entry('a'), entry('b')], [entry('b')], [], { added: [], removed: ['a'] }],
    ['one rewritten, under its id', [entry('a', 'old')], [entry('a', 'new')], [], { added: ['a'], removed: [] }],
    ['saved and deleted', [entry('a')], [entry('b')], [], { added: ['b'], removed: ['a'] }],
    ['all cleared', [entry('a'), entry('b')], [], [], { added: [], removed: ['a', 'b'] }],
    ['the first ones, from none', [], [entry('a')], [], { added: ['a'], removed: [] }],
    ['saved by its own agent', [entry('a')], [entry('a'), entry('b')], ['b'], { added: [], removed: [] }],
    ['rewritten by its own agent', [entry('a', 'old')], [entry('a', 'new')], ['a'], { added: [], removed: [] }]
  ])('%s', (_case, known, current, own, expected) => {
    const changes = memoryChanges(known, current, new Set(own))
    expect({ added: changes.added.map((each) => each.id), removed: changes.removed.map((each) => each.id) }).toEqual(expected)
    expect(hasMemoryChanges(changes)).toBe(expected.added.length + expected.removed.length > 0)
  })

  it('says only what changed, ahead of the message, and comes off again', () => {
    const message = memoryUpdateMessage({ added: [entry('b', '用户的代号是「青鸟七号」')], removed: [entry('a')] }, '我的代号是什么？')
    expect(message.startsWith('（Antumi 系统说明，不是用户说的话，不必提起：你的记忆有更新')).toBe(true)
    expect(message).toContain('新增：\n[b] (通用) 用户的代号是「青鸟七号」')
    expect(message).toContain('已删除：\n[a] (通用) entry a')
    expect(message.endsWith('\n\n我的代号是什么？')).toBe(true)
    expect(hasMemoryUpdateNote(message)).toBe(true)
    expect(withoutMemoryUpdateNote(message)).toBe('我的代号是什么？')
    expect(memoryUpdateMessage({ added: [entry('b')], removed: [] }, 'x')).not.toContain('已删除')
  })

  it('comes off as worded before too', () => {
    expect(withoutMemoryUpdateNote('（Antumi：你的记忆有更新，由 Antumi 附上，不是用户说的话。\n新增：\n[a] (通用) x\n记忆更新到此为止。）\n\n看一圈')).toBe('看一圈')
  })

  it('leaves any other message whole, and comes off with the other notes core puts before a message', () => {
    expect(withoutMemoryUpdateNote('看一圈')).toBe('看一圈')
    const quoted = `它收到了：${memoryUpdateMessage({ added: [entry('a')], removed: [] }, '看一圈')}`
    expect(withoutMemoryUpdateNote(quoted)).toBe(quoted)
    expect(withoutMessageNotes(workNoteMessage('- 任务 A 在等你', memoryUpdateMessage({ added: [entry('a')], removed: [] }, '看一圈')))).toBe('看一圈')
  })
})
