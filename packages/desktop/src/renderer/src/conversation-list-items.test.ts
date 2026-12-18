import { describe, expect, it } from 'vitest'
import { Conversation, Discussion, Task } from '@antumi/protocol'
import { arrangeItems, conversationItem, discussionItem, GROUP_LIMIT, groupActivity, groupOf, itemArchived, itemConversation, itemMatches, itemOrigin, itemRunning, itemShown, shownFamilies, shownRows, taskItem, type ListItem } from './conversation-list-items'
import { familySummary, foldedChildren, listCandidate, originSource, relationLabel, visibleItems } from './conversation-list-lineage'
import type { LineageNode } from '@antumi/protocol'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const chat = (n: number, patch: Partial<Conversation> = {}) => conversationItem(Conversation.parse({
  id: id(n), title: `会话 ${n}`, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: false,
  sessionId: null, createdAt: n, updatedAt: n, ...patch
}))
const member = (n: number, status: 'idle' | 'working' | 'awaiting' = 'idle') => ({ id: id(100 + n), conversationId: id(200 + n), agent: 'codex' as const, model: null, effort: null, name: `成员 ${n}`, role: '', status })
const group = (n: number, patch: Partial<Discussion> = {}) => discussionItem(Discussion.parse({
  id: id(n), title: `群聊 ${n}`, topic: '题目', projectPaths: [], members: [member(1), member(2)], chairId: id(101), maxRounds: 3, anonymous: false,
  state: 'done', step: 'summary', round: 2, lastRound: 2, pinnedAt: null, archivedAt: null, createdAt: n, updatedAt: n, ...patch
}))

// A started task's row: the task with the chat it runs in, which is numbered 500 above the task.
const repo = (path: string) => ({ path, worktreePath: null, branch: null, startRef: null, start: null })
const task = (n: number, patch: Partial<Task> = {}, chatPatch: Partial<Conversation> = {}) => {
  const own = chat(500 + n, { agent: 'codex', ...chatPatch })
  if (own.kind !== 'conversation') throw new Error('chat')
  return taskItem(Task.parse({
    id: id(n), title: `任务 ${n}`, details: '', status: 'running', repos: [], dependsOn: [], agent: 'codex', conversationId: own.id, createdAt: n, updatedAt: n, ...patch
  }), own.conversation)
}

describe('conversation list items', () => {
  it('summarizes all rows in a folded group, keeping unread replies through a new turn until read', () => {
    const items = [
      chat(1, { sessionId: 's', chat: { turn: 'awaiting' } }),
      chat(2, { sessionId: 's', chat: { turn: 'running' } }),
      chat(3, { lastExit: { code: 1, at: 1 } }),
      chat(4, { sessionId: 's', chat: { turn: 'idle' } }),
      chat(5, { starting: true }),
      ...Array.from({ length: GROUP_LIMIT }, (_, index) => chat(10 + index))
    ]
    const unread = { [id(2)]: true, [id(15)]: true } as const
    expect(groupActivity(items, unread)).toEqual({ awaiting: 1, failed: 1, unseen: 2, running: 2 })
    expect(groupActivity(items, {})).toEqual({ awaiting: 1, failed: 1, unseen: 0, running: 2 })
    expect(groupActivity([chat(2)], unread)).toEqual({ awaiting: 0, failed: 0, unseen: 1, running: 0 })
    expect(groupActivity([], unread)).toEqual({ awaiting: 0, failed: 0, unseen: 0, running: 0 })
  })

  it('includes async questions and delegated approvals, ignoring archived activity and stale requests', () => {
    const request = { requestId: 'async:c1', kind: 'question', tool: null, title: '?', decisions: [], open: 1, async: true } as const
    expect(groupActivity([
      chat(1, { sessionId: 's', chat: { turn: 'idle', request: { ...request, decisions: [] } } }),
      chat(2, { delegation: { open: 1, awaiting: 1, writing: false }, chat: { turn: 'idle' } }),
      chat(3, { archivedAt: 1, lastExit: { code: 1, at: 1 } }),
      chat(4, { chat: { turn: 'awaiting' } }),
      chat(5, { delegation: { open: 1, awaiting: 0, writing: false }, chat: { turn: 'idle' } })
    ], { [id(3)]: true })).toEqual({ awaiting: 2, failed: 0, unseen: 0, running: 1 })
  })

  it('counts each group chat once, prioritizing members needing input over the running round', () => {
    expect(groupActivity([
      group(1, { state: 'running', members: [member(1, 'awaiting'), member(2, 'awaiting')] }),
      group(2, { state: 'running' }),
      group(3, { state: 'paused', members: [member(1, 'working')] }),
      group(4),
      group(5, { state: 'running', archivedAt: 1 })
    ], {})).toEqual({ awaiting: 1, failed: 0, unseen: 0, running: 2 })
  })

  it('puts a conversation or group chat under its primary project, whatever else it reaches, and one without last', () => {
    expect(groupOf(chat(1, { projectPaths: ['/code/antumi', '/code/lobehub'] }), 'project')).toEqual({ label: 'antumi', rank: 0 })
    expect(groupOf(group(2, { projectPaths: ['/code/antumi'] }), 'project')).toEqual({ label: 'antumi', rank: 0 })
    expect(groupOf(chat(3), 'project')).toEqual({ label: '无项目', rank: 1 })
  })

  it('groups imported checkouts with the original project and keeps a second project of the same name separate', () => {
    const source = '/code/app'
    const imported = chat(2, { projectPaths: ['/worktrees/ww-one'], projectGroupPath: source })
    const items = [chat(1, { projectPaths: [source] }), imported, chat(3, { projectPaths: ['/worktrees/ww-two'], projectGroupPath: source }), chat(4, { projectPaths: ['/elsewhere/app'] })]
    const groups = arrangeItems(items, 'project', 'created')
    expect(groups.map(({ label, project }) => [label, project])).toEqual([['app', '/elsewhere/app'], ['app', source]])
    expect(groups.find((group) => group.project === source)?.items.map(({ id }) => id)).toEqual([id(3), id(2), id(1)])
    expect(itemMatches(imported, 'app')).toBe(true)
    expect(itemMatches(imported, 'ww-one')).toBe(true)
  })

  it('shows a project group only while a conversation stands under it', () => {
    expect(arrangeItems([chat(1, { projectPaths: ['/code/antumi'] }), chat(2, { projectPaths: ['/code/orca'] })], 'project', 'created').map((group) => group.project))
      .toEqual(['/code/antumi', '/code/orca'])
    // Moving /code/antumi's only conversation to /code/orca empties /code/antumi, and its group goes with it.
    const groups = arrangeItems([chat(1, { projectPaths: ['/code/orca'] }), chat(2, { projectPaths: ['/code/orca'] })], 'project', 'created')
    expect(groups.map((group) => [group.project, group.items.map((item) => item.id)])).toEqual([['/code/orca', [id(2), id(1)]]])
  })

  it('gives group chats a group of their own after the agents', () => {
    const groups = arrangeItems([chat(1), group(2), chat(3, { agent: 'codex' })], 'agent', 'recent')
    expect(groups.map((each) => [each.label, each.items.map((item) => item.id)])).toEqual([['Claude Code', [id(1)]], ['Codex', [id(3)]], ['群聊', [id(2)]]])
    expect(groups.at(-1)?.discussions).toBe(true)
  })

  it('sorts both kinds together, pinned ones first in the chosen order', () => {
    const groups = arrangeItems([chat(1), group(2), chat(3, { pinnedAt: 1 }), group(4, { pinnedAt: 9 }), chat(5, { pinnedAt: 5 })], 'none', 'recent')
    expect(groups.map((each) => each.items.map((item) => item.id))).toEqual([[id(5), id(4), id(3)], [id(2), id(1)]])
  })

  it('counts a group chat as running while it discusses or a member is at work', () => {
    expect(itemRunning(group(1))).toBe(false)
    expect(itemRunning(group(1, { state: 'paused', members: [member(1, 'awaiting'), member(2)] }))).toBe(true)
    expect(itemRunning(group(1, { state: 'running' }))).toBe(true)
    expect(itemRunning(chat(2, { sessionId: 's' }))).toBe(true)
  })

  it('keeps to one kind when asked', () => {
    expect(itemShown(group(1), 'all')).toBe(true)
    expect(itemShown(group(1), 'conversations')).toBe(false)
    expect(itemShown(chat(1), 'discussions')).toBe(false)
    expect(itemShown(chat(1), 'conversations')).toBe(true)
  })

  it('finds a group chat by title or project', () => {
    expect(itemMatches(group(1, { projectPaths: ['/code/antumi'] }), 'ANTU')).toBe(true)
    expect(itemMatches(group(1), '群聊')).toBe(true)
    expect(itemMatches(group(1), '会话')).toBe(false)
  })

  it('lists a started task by its own title and projects, with its chat for the activity', () => {
    const item = task(1, { repos: [repo('/code/antumi'), repo('/code/lobehub')] }, { sessionId: 's', chat: { turn: 'awaiting' } })
    expect(groupOf(item, 'project')).toEqual({ label: 'antumi', rank: 0 })
    expect(groupOf(item, 'agent')).toEqual({ label: 'Codex', rank: 1 })
    expect(itemRunning(item)).toBe(true)
    expect(itemMatches(item, '任务 1')).toBe(true)
    expect(itemMatches(item, '会话')).toBe(false)
    expect(itemMatches(item, 'lobe')).toBe(true)
    expect(itemConversation(item)?.id).toBe(id(501))
    expect(groupActivity([item], { [id(501)]: true })).toEqual({ awaiting: 1, failed: 0, unseen: 1, running: 0 })
  })

  it('puts an accepted or cancelled task with the archived, by its status rather than its chat', () => {
    expect(itemArchived(task(1))).toBe(false)
    expect(itemArchived(task(2, { status: 'review' }))).toBe(false)
    expect(itemArchived(task(3, { status: 'done' }))).toBe(true)
    expect(itemArchived(task(4, { status: 'abandoned' }))).toBe(true)
    expect(itemArchived(task(5, {}, { archivedAt: 1 }))).toBe(false)
  })

  it('sorts a task by whichever moved last, the task or its chat, and pins it through its chat', () => {
    const groups = arrangeItems([chat(10), task(2, { updatedAt: 20 }), task(3, { updatedAt: 1 }, { updatedAt: 30, pinnedAt: 1 }), task(4, { updatedAt: 5 }, { updatedAt: 1 })], 'none', 'recent')
    expect(groups.map((each) => each.items.map((item) => item.id))).toEqual([[id(3)], [id(2), id(10), id(4)]])
    expect(arrangeItems([task(1), group(2), chat(3)], 'agent', 'recent').map((each) => [each.label, each.agent ?? each.discussions])).toEqual([['Claude Code', 'claude'], ['Codex', 'codex'], ['群聊', true]])
  })

  it('keeps to tasks alone when asked', () => {
    expect(itemShown(task(1), 'all')).toBe(true)
    expect(itemShown(task(1), 'tasks')).toBe(true)
    expect(itemShown(task(1), 'conversations')).toBe(false)
    expect(itemShown(chat(1), 'tasks')).toBe(false)
    expect(itemShown(group(1), 'tasks')).toBe(false)
  })

  it("shows a group's first rows, and the open one wherever it falls", () => {
    const items = Array.from({ length: 9 }, (_, index) => ({ id: `c${index}` }))
    expect(shownRows(items, null).map((each) => each.id)).toEqual(items.slice(0, GROUP_LIMIT).map((each) => each.id))
    expect(shownRows(items, 'c8').map((each) => each.id)).toEqual([...items.slice(0, GROUP_LIMIT).map((each) => each.id), 'c8'])
    expect(shownRows(items, null, GROUP_LIMIT + 2)).toHaveLength(GROUP_LIMIT + 2)
  })
})

// Rows by id, and families as [root, ...children] ids.
const ids = (items: readonly ListItem[]) => items.map((item) => item.id)
const shape = (families: readonly LineageNode<ListItem>[]) => families.map((family) => [family.item.id, ...family.children.map((child) => child.item.id)])
const conversationOf = (item: ListItem) => {
  if (item.kind !== 'conversation') throw new Error('conversation')
  return item.conversation
}
const taskOf = (item: ListItem) => {
  if (item.kind !== 'task') throw new Error('task')
  return item.task
}

describe('lineage in the conversation list', () => {
  const caller = chat(1, { projectPaths: ['/code/app'] })
  const member = chat(2, { projectPaths: ['/code/app'], parentConversationId: id(1) })

  it('lists a delegated member under its caller in the same project, and not elsewhere', () => {
    const items = [caller, member]
    expect(ids(visibleItems(items, { by: 'project', selected: null, match: null }))).toEqual([id(1), id(2)])
    expect(ids(visibleItems(items, { by: 'none', selected: null, match: null }))).toEqual([id(1)])
    expect(ids(visibleItems(items, { by: 'agent', selected: null, match: null }))).toEqual([id(1)])
    expect(ids(visibleItems([chat(1, { projectPaths: ['/code/app'], pinnedAt: 1 }), member], { by: 'project', selected: null, match: null }))).toEqual([id(1)])
    expect(ids(visibleItems([chat(1, { projectPaths: ['/code/other'] }), member], { by: 'project', selected: null, match: null }))).toEqual([id(1)])
    expect(ids(visibleItems([member], { by: 'project', selected: null, match: null }))).toEqual([])
  })

  it("nests a member of a member once its caller does, and one delegated by a task's chat", () => {
    const grandchild = chat(3, { projectPaths: ['/code/app'], parentConversationId: id(2) })
    expect(ids(visibleItems([grandchild, member, caller], { by: 'project', selected: null, match: null }))).toEqual([id(3), id(2), id(1)])
    const fromTask = chat(4, { parentConversationId: id(507) })
    expect(ids(visibleItems([task(7), fromTask], { by: 'project', selected: null, match: null }))).toEqual([id(7), id(4)])
  })

  it('lists a member waiting on the user, or open, anywhere; a search lists what it finds', () => {
    const waiting = chat(5, { parentConversationId: id(99), sessionId: 's', chat: { turn: 'awaiting' } })
    const asking = chat(6, { parentConversationId: id(99), sessionId: 's', chat: { turn: 'idle', request: { requestId: 'async:1', kind: 'question', tool: null, title: '?', decisions: [], open: 1, async: true } } })
    expect(ids(visibleItems([waiting, asking, member], { by: 'agent', selected: null, match: null }))).toEqual([id(5), id(6)])
    expect(ids(visibleItems([member], { by: 'none', selected: id(2), match: null }))).toEqual([id(2)])
    const match = (item: ListItem) => itemMatches(item, '会话 2')
    expect(ids(visibleItems([caller, member], { by: 'none', selected: null, match }))).toEqual([id(2)])
  })

  it('takes members as candidates, but not archived ones or those of a group chat, team or chat platform', () => {
    expect(listCandidate(conversationOf(member))).toBe(true)
    expect(listCandidate(conversationOf(caller))).toBe(true)
    expect(listCandidate(conversationOf(chat(2, { parentConversationId: id(1), archivedAt: 1 })))).toBe(false)
    expect(listCandidate(conversationOf(chat(2, { parentConversationId: id(1), discussionId: id(9) })))).toBe(false)
    expect(listCandidate(conversationOf(chat(2, { parentConversationId: id(1), squadRunId: id(9) })))).toBe(false)
    expect(listCandidate(conversationOf(chat(2, { parentConversationId: id(1), helperOf: id(1) })))).toBe(false)
  })

  it("nests members, forks and investigated tasks under their source in a project's group, the heading counting top rows", () => {
    const fork = chat(3, { projectPaths: ['/code/app'], forkedFromId: id(1) })
    const drafted = task(4, { repos: [repo('/code/app')], sourceInvestigationConversationId: id(1) })
    const other = chat(5, { projectPaths: ['/code/app'] })
    const [group] = arrangeItems([caller, member, fork, drafted, other], 'project', 'created')
    if (!group) throw new Error('group')
    expect(shape(group.families)).toEqual([[id(5)], [id(1), id(4), id(3), id(2)]])
    expect(group.families[1]?.children.map((child) => [child.item.id, child.origin?.kind])).toEqual([[id(4), 'investigated'], [id(3), 'forked'], [id(2), 'delegated']])
    expect(group.items).toHaveLength(5)
    expect(group.families).toHaveLength(2)
    expect(familySummary(group.families[1] ?? { item: caller, origin: null, children: [] })).toBe('1 委派 · 1 分叉 · 1 任务')
  })

  it("nests what a task's chat delegated under the task's row, and leaves a task on its own investigation's chat a root", () => {
    const fromTask = chat(4, { parentConversationId: id(507) })
    expect(shape(arrangeItems([task(7), fromTask], 'project', 'created')[0]?.families ?? [])).toEqual([[id(7), id(4)]])
    const reused = task(8, { sourceInvestigationConversationId: id(508) })
    expect(itemOrigin(reused)).toBeNull()
    expect(itemOrigin(task(9, { sourceInvestigationConversationId: id(1) }))).toEqual({ kind: 'investigated', sourceId: id(1) })
  })

  it('keeps pinned rows, other groupings and search results flat, each with its origin', () => {
    const pinnedFork = chat(3, { projectPaths: ['/code/app'], forkedFromId: id(1), pinnedAt: 1 })
    const groups = arrangeItems([caller, pinnedFork, member], 'project', 'created')
    expect(groups.map((group) => [group.key, shape(group.families)])).toEqual([['pinned', [[id(3)]]], ['project:/code/app', [[id(1), id(2)]]]])
    expect(groups[0]?.families[0]?.origin).toEqual({ kind: 'forked', sourceId: id(1) })
    for (const by of ['none', 'agent', 'status'] as const) {
      expect(arrangeItems([caller, member], by, 'created').flatMap((group) => shape(group.families))).toEqual([[id(2)], [id(1)]])
    }
    expect(shape(arrangeItems([caller, member], 'project', 'created', { flat: true })[0]?.families ?? [])).toEqual([[id(2)], [id(1)]])
  })

  it('places a family at its liveliest row, or by its root when sorted by title', () => {
    const a = chat(1, { title: 'a', updatedAt: 1 })
    const b = chat(2, { title: 'b', updatedAt: 2 })
    const child = chat(3, { title: 'c', updatedAt: 3, forkedFromId: id(1) })
    expect(shape(arrangeItems([a, b, child], 'project', 'recent')[0]?.families ?? [])).toEqual([[id(1), id(3)], [id(2)]])
    expect(shape(arrangeItems([a, b, chat(3, { title: 'c', updatedAt: 3, forkedFromId: id(2) })], 'project', 'title')[0]?.families ?? [])).toEqual([[id(1)], [id(2), id(3)]])
    const lateRoot = chat(4, { title: 'z', updatedAt: 0 })
    const lively = chat(5, { title: 'y', updatedAt: 9, forkedFromId: id(4) })
    expect(shape(arrangeItems([a, lateRoot, lively], 'project', 'recent')[0]?.families ?? [])).toEqual([[id(4), id(5)], [id(1)]])
    expect(shape(arrangeItems([a, lateRoot, lively], 'project', 'title')[0]?.families ?? [])).toEqual([[id(1)], [id(4), id(5)]])
  })

  it('shows a folded family the children waiting on the user and the open one, and pages by family', () => {
    const waiting = chat(3, { projectPaths: ['/code/app'], parentConversationId: id(1), sessionId: 's', chat: { turn: 'awaiting' } })
    const idle = chat(4, { projectPaths: ['/code/app'], forkedFromId: id(1) })
    const family = arrangeItems([caller, member, waiting, idle], 'project', 'created')[0]?.families[0]
    if (!family) throw new Error('family')
    expect(ids(foldedChildren(family, null).map((child) => child.item))).toEqual([id(3)])
    expect(ids(foldedChildren(family, id(4)).map((child) => child.item))).toEqual([id(4), id(3)])
    const families = Array.from({ length: GROUP_LIMIT + 2 }, (_, index) => ({ item: chat(20 + index), origin: null, children: index === GROUP_LIMIT + 1 ? [family] : [] }))
    expect(shownFamilies(families, null)).toHaveLength(GROUP_LIMIT)
    expect(shownFamilies(families, id(1)).map((each) => each.item.id)).toEqual([...families.slice(0, GROUP_LIMIT).map((each) => each.item.id), id(20 + GROUP_LIMIT + 1)])
  })

  it("names a row's source by its title, a task's chat by the task, and a fork whose source is gone", () => {
    const conversations = { [id(1)]: conversationOf(caller), [id(507)]: conversationOf(chat(507, { taskId: id(7) })) }
    const tasks = { [id(7)]: taskOf(task(7)) }
    expect(originSource({ kind: 'delegated', sourceId: id(1) }, conversations, tasks)).toEqual({ label: '由「会话 1」委派', target: { kind: 'conversation', id: id(1) } })
    expect(originSource({ kind: 'forked', sourceId: id(1) }, conversations, tasks)?.label).toBe('分叉自「会话 1」')
    expect(originSource({ kind: 'investigated', sourceId: id(1) }, conversations, tasks)?.label).toBe('来自调查「会话 1」')
    expect(originSource({ kind: 'forked', sourceId: id(507) }, conversations, tasks)).toEqual({ label: '分叉自「任务 7」', target: { kind: 'task', id: id(7) } })
    expect(originSource({ kind: 'forked', sourceId: id(99) }, conversations, tasks)).toEqual({ label: '分叉自已删除的会话', target: null })
    expect(originSource({ kind: 'delegated', sourceId: id(99) }, conversations, tasks)).toBeNull()
    expect(originSource(null, conversations, tasks)).toBeNull()
    expect(relationLabel('delegated')).toBe('由此委派')
  })
})
