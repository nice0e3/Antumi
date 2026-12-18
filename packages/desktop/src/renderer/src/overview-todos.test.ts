import { describe, expect, it, vi } from 'vitest'
import { Conversation, Task, type TodoGroup } from '@antumi/protocol'
import {
  chunkTodoTargetsByConversation, classifyBatchFailures, completeOverviewTodos, filterOverviewTodos,
  groupTodosByProject, overviewTodos, pruneTodoSelection, selectableTodoTargets, selectedConversationCount,
  STALE_TODO_MS, todoKey
} from './overview-todos'

const now = new Date(2026, 9, 15, 12).getTime()
const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const chat = (n: number, patch: object = {}) => Conversation.parse({
  id: id(n), title: `会话 ${n}`, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: false,
  sessionId: null, createdAt: now, updatedAt: now, ...patch
})
const group = (title: string, items: Array<[string, 'user' | 'agent', boolean?]>, updatedAt = now, note: string | null = null): TodoGroup => ({
  id: title, title, note, createdAt: updatedAt, updatedAt,
  items: items.map(([text, owner, done = false]) => ({ id: text, text, owner, done, createdAt: updatedAt, doneAt: done ? updatedAt : null }))
})

describe('overview to-dos', () => {
  it('gathers open items per conversation, the user\'s first, and lists conversations with some for the user first', () => {
    const conversations = { [id(1)]: chat(1), [id(2)]: chat(2) }
    const result = overviewTodos({
      [id(1)]: [group('可选', [['整理文档', 'agent']], now - 1000)],
      [id(2)]: [group('上线前', [['补测试', 'agent'], ['通知运营', 'user'], ['改版本号', 'user', true]], now - 5000, '周五前'), group('完成了', [['删文件', 'user', true]])]
    }, conversations, {}, now)
    expect(result.entries.map((entry) => [entry.title, entry.lines.map((line) => line.item.text)])).toEqual([
      ['会话 2', ['通知运营', '补测试']],
      ['会话 1', ['整理文档']]
    ])
    expect(result.entries[0]).toMatchObject({ mine: 1, agents: 1, updatedAt: now - 5000, stale: false })
    expect(result.entries[0]?.lines[0]).toMatchObject({ group: '上线前', note: '周五前' })
    expect(result).toMatchObject({ mine: 1, agents: 2, archived: 0 })
  })

  it('names a task chat after its task, and leaves out parts of other conversations and finished lists', () => {
    const task = Task.parse({ id: 'task', title: '支付改版', details: '', status: 'running', repos: [], dependsOn: [], agent: 'codex', createdAt: now, updatedAt: now })
    const conversations = {
      [id(1)]: chat(1, { taskId: 'task' }), [id(2)]: chat(2, { helperOf: id(1) }), [id(3)]: chat(3, { discussionId: id(9) }),
      [id(4)]: chat(4, { squadRunId: id(8) }), [id(5)]: chat(5, { routineId: id(7) }), [id(6)]: chat(6)
    }
    const open = [group('事项', [['一件事', 'user']])]
    const result = overviewTodos({ [id(1)]: open, [id(2)]: open, [id(3)]: open, [id(4)]: open, [id(5)]: open, [id(6)]: [group('完', [['x', 'user', true]])], [id(10)]: open }, conversations, { task }, now)
    expect(result.entries.map((entry) => [entry.title, entry.taskId])).toEqual([['支付改版', 'task']])
  })

  it('hides an archived conversation\'s to-dos unless asked, counting them apart, and marks a list left alone for a week', () => {
    const conversations = { [id(1)]: chat(1, { archivedAt: now }), [id(2)]: chat(2) }
    const todos = { [id(1)]: [group('旧', [['a', 'user'], ['b', 'agent']])], [id(2)]: [group('久', [['c', 'user']], now - STALE_TODO_MS - 1)] }
    const hidden = overviewTodos(todos, conversations, {}, now)
    expect(hidden.entries.map((entry) => [entry.conversationId, entry.stale])).toEqual([[id(2), true]])
    expect(hidden).toMatchObject({ mine: 1, agents: 0, archived: 2 })
    expect(overviewTodos(todos, conversations, {}, now, true).entries.map((entry) => entry.conversationId)).toEqual([id(1), id(2)])
  })

  it('orders by the newest to-do added, so checking one off moves nothing, and keeps lines checked here in place', () => {
    const conversations = { [id(1)]: chat(1), [id(2)]: chat(2) }
    const before = {
      [id(1)]: [group('早', [['a', 'user'], ['b', 'user']], now - 5000)],
      [id(2)]: [group('晚', [['c', 'user']], now - 1000)]
    }
    expect(overviewTodos(before, conversations, {}, now).entries.map((entry) => entry.conversationId)).toEqual([id(2), id(1)])
    // Checking 'a' and then 'b' off bumps the list's updatedAt, as core does.
    const checked = (done: string[]) => ({ ...before, [id(1)]: [{ ...group('早', [['a', 'user', done.includes('a')], ['b', 'user', done.includes('b')]], now - 5000), updatedAt: now }] })
    const one = overviewTodos(checked(['a']), conversations, {}, now, false, new Set([todoKey(id(1), '早', 'a')]))
    expect(one.entries.map((entry) => entry.conversationId)).toEqual([id(2), id(1)])
    expect(one.entries[1]?.lines.map((line) => [line.item.text, line.item.done])).toEqual([['a', true], ['b', false]])
    expect(one).toMatchObject({ mine: 2 })
    const all = overviewTodos(checked(['a', 'b']), conversations, {}, now, false, new Set([todoKey(id(1), '早', 'a'), todoKey(id(1), '早', 'b')]))
    expect(all.entries.map((entry) => [entry.conversationId, entry.mine])).toEqual([[id(2), 1], [id(1), 0]])
    expect(overviewTodos(checked(['a', 'b']), conversations, {}, now).entries.map((entry) => entry.conversationId)).toEqual([id(2)])
  })

  it('keeps scoped todoKey entries isolated when distinct conversations reuse an item id', () => {
    const conversations = { [id(1)]: chat(1), [id(2)]: chat(2) }
    const todos = {
      [id(1)]: [group('g', [['a', 'user', true]])],
      [id(2)]: [group('g', [['a', 'user', true], ['b', 'user', false]])]
    }
    const result = overviewTodos(todos, conversations, {}, now, false, new Set([todoKey(id(1), 'g', 'a')]))
    expect(result.entries.map((entry) => [entry.conversationId, entry.lines.map((line) => line.item.text)])).toEqual([
      [id(1), ['a']],
      [id(2), ['b']]
    ])
  })

  it('groups multi-session to-dos by normalized project, preserving source entries and duplicate texts', () => {
    const task = Task.parse({
      id: 'task', title: '验收发布', details: '', status: 'running',
      repos: [{ path: '/w/antumi', worktreePath: null, branch: null }],
      dependsOn: [], agent: 'codex', createdAt: now, updatedAt: now
    })
    const conversations = {
      [id(1)]: chat(1, { title: '方案设计', projectPaths: ['/w/antumi'] }),
      [id(2)]: chat(2, { title: '开发实现', projectPaths: ['/worktrees/wt-1'], projectGroupPath: '/w/antumi/' }),
      [id(3)]: chat(3, { title: '任务聊天', taskId: 'task' }),
      [id(4)]: chat(4, { title: '独立工具', projectPaths: ['/w/cli'] }),
      [id(5)]: chat(5, { title: '随手问', projectPaths: [] })
    }
    const overview = overviewTodos({
      [id(1)]: [group('方案', [['补测试', 'agent'], ['确认文案', 'user']], now - 3000)],
      [id(2)]: [group('开发', [['补测试', 'agent']], now - 2000)],
      [id(3)]: [group('验收', [['核对回滚', 'user']], now - STALE_TODO_MS - 10)],
      [id(4)]: [group('清理', [['整理脚本', 'agent']], now - 500)],
      [id(5)]: [group('杂项', [['发周报', 'user']], now - 100)]
    }, conversations, { task }, now)

    const groups = groupTodosByProject(overview.entries)
    expect(groups.map((each) => [each.projectPath, each.conversationCount, each.mine, each.agents, each.stale])).toEqual([
      ['/w/antumi', 3, 2, 2, false],
      [null, 1, 1, 0, false],
      ['/w/cli', 1, 0, 1, false]
    ])
    // User items come before agent items, and two identical texts from separate sessions stay distinct.
    expect(groups[0]?.items.map((item) => [item.entry.title, item.line.item.text])).toEqual([
      ['方案设计', '确认文案'],
      ['验收发布', '核对回滚'],
      ['方案设计', '补测试'],
      ['开发实现', '补测试']
    ])
    expect(new Set(groups[0]?.items.map((item) => item.key)).size).toBe(4)

    const onlyStale = groupTodosByProject(overview.entries.filter((entry) => entry.conversationId === id(3)))
    expect(onlyStale[0]?.stale).toBe(true)
  })

  it('filters by owner and prunes selection to currently open matching targets', () => {
    const conversations = { [id(1)]: chat(1), [id(2)]: chat(2) }
    const overview = overviewTodos({
      [id(1)]: [group('上线前', [['通知运营', 'user'], ['补测试', 'agent'], ['已勾掉', 'user', true]])],
      [id(2)]: [group('可选', [['整理文档', 'agent']])]
    }, conversations, {}, now, false, new Set([todoKey(id(1), '上线前', '已勾掉')]))

    const mineOnly = filterOverviewTodos(overview.entries, 'user')
    expect(mineOnly.map((entry) => [entry.conversationId, entry.mine, entry.agents, entry.lines.map((line) => line.item.text)])).toEqual([
      [id(1), 1, 0, ['通知运营', '已勾掉']]
    ])
    const agentOnly = filterOverviewTodos(overview.entries, 'agent')
    expect(agentOnly.map((entry) => [entry.conversationId, entry.mine, entry.agents, entry.lines.map((line) => line.item.text)])).toEqual([
      [id(1), 0, 1, ['补测试']],
      [id(2), 0, 1, ['整理文档']]
    ])

    const allTargets = selectableTodoTargets(overview.entries)
    expect(allTargets.map((target) => target.itemId)).toEqual(['通知运营', '补测试', '整理文档'])
    const selected = new Set(allTargets.map((target) => target.key))
    expect(selectedConversationCount(selected, allTargets)).toBe(2)

    const agentTargets = selectableTodoTargets(agentOnly)
    const pruned = pruneTodoSelection(selected, agentTargets)
    expect([...pruned]).toEqual(agentTargets.map((target) => target.key))
    expect(selectedConversationCount(pruned, agentTargets)).toBe(2)
  })

  it('batch completes sequentially per conversation, concurrently across conversations, and isolates failures', async () => {
    const targets = [
      { key: todoKey(id(1), 'g', 'a'), conversationId: id(1), groupId: 'g', itemId: 'a' },
      { key: todoKey(id(1), 'g', 'b'), conversationId: id(1), groupId: 'g', itemId: 'b' },
      { key: todoKey(id(2), 'g', 'c'), conversationId: id(2), groupId: 'g', itemId: 'c' }
    ]
    const started: string[] = []
    const resolvers = new Map<string, (value: readonly TodoGroup[] | null) => void>()
    const updated = vi.fn()

    const pending = completeOverviewTodos(targets, (target) => {
      started.push(target.itemId)
      return new Promise((resolve) => { resolvers.set(target.itemId, resolve) })
    }, updated)

    // First item of conv 1 and conv 2 start right away; conv 1's second item waits for its first.
    expect(started).toEqual(['a', 'c'])
    const groupsA = [group('g', [['a', 'user', true], ['b', 'user', false]])]
    const groupsC = [group('g', [['c', 'user', true]])]
    resolvers.get('a')?.(groupsA)
    resolvers.get('c')?.(groupsC)
    await vi.waitFor(() => expect(started).toEqual(['a', 'c', 'b']))
    // Simulate a failure on item 'b' while 'a' and 'c' succeeded.
    resolvers.get('b')?.(null)

    const result = await pending
    expect(result.succeeded.map((target) => target.itemId)).toEqual(['a', 'c'])
    expect(result.failed.map((target) => target.itemId)).toEqual(['b'])
    expect(updated).toHaveBeenCalledTimes(2)
    expect(updated).toHaveBeenCalledWith(id(1), groupsA)
    expect(updated).toHaveBeenCalledWith(id(2), groupsC)
  })

  it('uses batch RPC when supported, packs chunks without splitting conversations, and classifies failures against live state', async () => {
    const targets = [
      { key: todoKey(id(1), 'g1', 'a'), conversationId: id(1), groupId: 'g1', itemId: 'a' },
      { key: todoKey(id(1), 'g1', 'b'), conversationId: id(1), groupId: 'g1', itemId: 'b' },
      { key: todoKey(id(2), 'g2', 'c'), conversationId: id(2), groupId: 'g2', itemId: 'c' }
    ]
    const chunks = chunkTodoTargetsByConversation(targets, 2)
    expect(chunks.map((chunk) => chunk.map((target) => target.itemId))).toEqual([['a', 'b'], ['c']])

    const updated = vi.fn()
    const singleCheck = vi.fn()
    const groups1 = [group('g1', [['a', 'user', true], ['b', 'user', true]])]
    const batchCheck = vi.fn().mockResolvedValue({
      failed: [{ conversationId: id(2), groupId: 'g2', itemId: 'c', reason: 'todo-not-found' }]
    })

    const result = await completeOverviewTodos(targets, singleCheck, updated, batchCheck)
    expect(singleCheck).not.toHaveBeenCalled()
    expect(batchCheck).toHaveBeenCalledTimes(1)
    // The lists arrive by todos.changed, not in the answer.
    expect(updated).not.toHaveBeenCalled()
    expect(result.succeeded.map((target) => target.itemId)).toEqual(['a', 'b'])
    expect(result.failed).toEqual([expect.objectContaining({ itemId: 'c', reason: 'todo-not-found' })])

    const conversations = { [id(1)]: chat(1), [id(2)]: chat(2) }
    const classified = classifyBatchFailures([
      { key: todoKey(id(1), 'g1', 'open'), conversationId: id(1), groupId: 'g1', itemId: 'open' },
      { key: todoKey(id(1), 'g1', 'done'), conversationId: id(1), groupId: 'g1', itemId: 'done' },
      { key: todoKey(id(1), 'g1', 'gone'), conversationId: id(1), groupId: 'g1', itemId: 'gone' },
      { key: todoKey(id(2), 'g2', 'reported-gone'), conversationId: id(2), groupId: 'g2', itemId: 'reported-gone', reason: 'todo-not-found' }
    ], {
      [id(1)]: [group('g1', [['open', 'user', false], ['done', 'user', true]])],
      [id(2)]: [group('g2', [['reported-gone', 'user', false]])]
    }, conversations)
    expect(classified.retryable.map((target) => target.itemId)).toEqual(['open'])
    expect(classified.alreadyDone.map((target) => target.itemId)).toEqual(['done'])
    expect(classified.unavailable.map((target) => target.itemId)).toEqual(['gone', 'reported-gone'])
  })
})
