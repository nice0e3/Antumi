import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TodoGroup } from '@antumi/protocol'
import { TaskStore } from './task-store'
import { TodoStore } from './todo-store'

describe('TodoStore', () => {
  let root: string
  let tasks: TaskStore
  let todos: TodoStore
  let told: Array<{ conversationId: string; groups: TodoGroup[] }>
  let clock: number

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-todos-'))
    const file = path.join(root, 'antumi.db')
    tasks = new TaskStore(file)
    told = []
    clock = 100
    todos = new TodoStore(file, (conversationId, groups) => told.push({ conversationId, groups }), () => clock)
  })

  afterEach(() => {
    todos.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  const texts = (groups: TodoGroup[]) => groups.map((group) => [group.title, group.items.map((item) => item.text)])

  it('groups items under a heading, adding a later list to the open group of that title without doubling', () => {
    todos.add('c1', { title: '真机验证', note: '上线前', items: [{ text: '加载已解压', owner: 'user' }, { text: '加载已解压', owner: 'user' }] })
    const groups = todos.add('c1', { title: ' 真机验证 ', items: [{ text: '加载已解压', owner: 'user' }, { text: '重载后自动恢复', owner: 'agent' }] })
    expect(texts(groups)).toEqual([['真机验证', ['加载已解压', '重载后自动恢复']]])
    expect(groups[0]).toMatchObject({ note: '上线前', items: [{ owner: 'user', done: false }, { owner: 'agent', done: false }] })
    expect(todos.list('c2')).toEqual([])
    // Restarted, it still holds them.
    todos.close()
    todos = new TodoStore(path.join(root, 'antumi.db'))
    expect(texts(todos.list('c1'))).toEqual([['真机验证', ['加载已解压', '重载后自动恢复']]])
  })

  it('checks an item or a whole group, and a finished group takes no more under its title', () => {
    const [group] = todos.add('c1', { title: '发布顺序', items: [{ text: 'CS 插件', owner: 'user' }, { text: 'menu-service', owner: 'user' }] })
    clock = 200
    let groups = todos.check('c1', group!.id, group!.items[0]!.id, true)
    expect(groups[0]?.items.map((item) => [item.done, item.doneAt])).toEqual([[true, 200], [false, null]])
    clock = 300
    groups = todos.check('c1', group!.id, undefined, true)
    // The one done before keeps when it was done.
    expect(groups[0]?.items.map((item) => item.doneAt)).toEqual([200, 300])
    groups = todos.add('c1', { title: '发布顺序', items: [{ text: 'magi', owner: 'user' }] })
    expect(texts(groups)).toEqual([['发布顺序', ['CS 插件', 'menu-service']], ['发布顺序', ['magi']]])
    expect(todos.check('c1', group!.id, undefined, false)[0]?.items.every((item) => !item.done && item.doneAt === null)).toBe(true)
  })

  it('edits and removes, a group going with its last item, and refuses what is not there', () => {
    const [group] = todos.add('c1', { title: '配置', items: [{ text: 'GUIDE_URL', owner: 'user' }, { text: 'DEV 开关', owner: 'agent' }] })
    const [first, second] = group!.items
    expect(texts(todos.edit('c1', group!.id, first!.id, 'VITE_GUIDE_URL'))).toEqual([['配置', ['VITE_GUIDE_URL', 'DEV 开关']]])
    expect(todos.edit('c1', group!.id, undefined, '可选配置')[0]?.title).toBe('可选配置')
    expect(texts(todos.remove('c1', group!.id, first!.id))).toEqual([['可选配置', ['DEV 开关']]])
    expect(todos.remove('c1', group!.id, second!.id)).toEqual([])
    expect(() => todos.check('c1', group!.id, undefined, true)).toThrow(expect.objectContaining({ reason: 'todo-not-found' }))
    expect(() => todos.add('c1', { title: 'x', groupId: 'nope', items: [{ text: 'y', owner: 'user' }] })).toThrow(expect.objectContaining({ reason: 'todo-not-found' }))
  })

  it('tells of every change, and forgets a conversation that is gone', () => {
    todos.add('c1', { title: '对齐', items: [{ text: 'GAP-09', owner: 'user' }] })
    expect(told.map((each) => [each.conversationId, texts(each.groups)])).toEqual([['c1', [['对齐', ['GAP-09']]]]])
    todos.drop('c1')
    expect(todos.list('c1')).toEqual([])
  })

  it('gathers what the other runs of a routine left undone, only the undone items', () => {
    const routineOf = (id: string) => ({ run1: 'r', run2: 'r', run3: 'r', other: 'x' } as Record<string, string>)[id] ?? null
    const [group] = todos.add('run1', { title: '等验收', items: [{ text: '任务 A', owner: 'user' }, { text: '任务 B', owner: 'user' }] })
    todos.check('run1', group!.id, group!.items[0]!.id, true)
    const [done] = todos.add('run2', { title: '已处理', items: [{ text: '任务 C', owner: 'user' }] })
    todos.check('run2', done!.id, undefined, true)
    todos.add('run3', { title: '本次', items: [{ text: '任务 D', owner: 'user' }] })
    todos.add('other', { title: '别处', items: [{ text: '任务 E', owner: 'user' }] })
    todos.add('loose', { title: '会话', items: [{ text: '任务 F', owner: 'user' }] })
    const earlier = todos.openInRoutine('run3', 'r', routineOf)
    expect(earlier.map((entry) => [entry.conversationId, texts(entry.groups)])).toEqual([['run1', [['等验收', ['任务 B']]]]])
  })

  it('gathers the lists of conversations with something left to do, whole', () => {
    const first = todos.add('a', { title: '上线前', note: null, items: [{ text: '通知运营', owner: 'user' }, { text: '补测试', owner: 'agent' }] })
    const done = todos.add('a', { title: '已完成', note: null, items: [{ text: '改版本号', owner: 'agent' }] })
    todos.check('a', done[1]!.id, undefined, true)
    todos.check('a', first[0]!.id, first[0]!.items[0]!.id, true)
    const finished = todos.add('b', { title: '全做完了', note: null, items: [{ text: '删文件', owner: 'user' }] })
    todos.check('b', finished[0]!.id, undefined, true)
    todos.add('c', { title: '可选', note: '有空再做', items: [{ text: '整理文档', owner: 'user' }] })
    expect(todos.open().map(({ conversationId, groups }) => [conversationId, texts(groups)])).toEqual([
      ['a', [['上线前', ['通知运营', '补测试']], ['已完成', ['改版本号']]]],
      ['c', [['可选', ['整理文档']]]]
    ])
  })

  it('batch-checks 120 items in one conversation with a single SQLite write and a single broadcast', () => {
    const targets: Array<{ conversationId: string; groupId: string; itemId: string }> = []
    for (let g = 0; g < 4; g++) {
      const items = Array.from({ length: 30 }, (_, index) => ({ text: `事项 ${g}-${index}`, owner: 'user' as const }))
      const saved = todos.add('c1', { title: `分组 ${g}`, items })
      const addedGroup = saved.at(-1)!
      for (const item of addedGroup.items) {
        targets.push({ conversationId: 'c1', groupId: addedGroup.id, itemId: item.id })
      }
    }
    expect(targets).toHaveLength(120)
    told = []
    clock = 500
    const writes: string[] = []
    const originalPrepare = DatabaseSync.prototype.prepare
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.includes('INSERT INTO conversation_todos')) writes.push(sql)
      return originalPrepare.call(this, sql)
    })
    try {
      expect(todos.checkMany(targets, true)).toEqual([])
      expect(writes).toHaveLength(1)
      expect(told).toHaveLength(1)
      expect(told[0]?.conversationId).toBe('c1')
      const persisted = todos.list('c1')
      expect(persisted.flatMap((group) => group.items)).toHaveLength(120)
      expect(persisted.flatMap((group) => group.items).every((item) => item.done && item.doneAt === 500)).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('batch-checks across multiple sessions once per changed session, skipping unchanged sessions and reporting missing items', () => {
    const [g1] = todos.add('c1', { title: '甲', items: [{ text: 'a1', owner: 'user' }, { text: 'a2', owner: 'agent' }, { text: 'a3', owner: 'user' }] })
    const [g2] = todos.add('c2', { title: '乙', items: [{ text: 'b1', owner: 'user' }, { text: 'b2', owner: 'user' }] })
    const [g3] = todos.add('c3', { title: '丙', items: [{ text: 'c1-done', owner: 'user' }] })
    todos.check('c3', g3!.id, g3!.items[0]!.id, true)
    told = []
    clock = 700
    const writes: string[] = []
    const originalPrepare = DatabaseSync.prototype.prepare
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.includes('INSERT INTO conversation_todos')) writes.push(sql)
      return originalPrepare.call(this, sql)
    })
    try {
      const failed = todos.checkMany([
        { conversationId: 'c1', groupId: g1!.id, itemId: g1!.items[0]!.id },
        { conversationId: 'c1', groupId: g1!.id, itemId: g1!.items[1]!.id },
        { conversationId: 'c1', groupId: g1!.id, itemId: 'deleted-item' },
        { conversationId: 'c2', groupId: g2!.id, itemId: g2!.items[0]!.id },
        { conversationId: 'c2', groupId: g2!.id, itemId: g2!.items[1]!.id },
        { conversationId: 'c3', groupId: g3!.id, itemId: g3!.items[0]!.id },
        { conversationId: 'c4', groupId: 'missing-group', itemId: 'missing-item' }
      ], true)
      expect(failed).toEqual([
        { conversationId: 'c1', groupId: g1!.id, itemId: 'deleted-item', reason: 'todo-not-found' },
        { conversationId: 'c4', groupId: 'missing-group', itemId: 'missing-item', reason: 'todo-not-found' }
      ])
      expect(writes).toHaveLength(2)
      expect(told.map((entry) => entry.conversationId)).toEqual(['c1', 'c2'])
      expect(todos.list('c1')[0]?.items.map((item) => item.done)).toEqual([true, true, false])
      expect(todos.list('c2')[0]?.items.map((item) => item.done)).toEqual([true, true])
    } finally {
      spy.mockRestore()
    }
  })
})
