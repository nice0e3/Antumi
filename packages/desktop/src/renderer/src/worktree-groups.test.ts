import { describe, expect, it } from 'vitest'
import { Task, type ManagedWorktree } from '@antumi/protocol'
import { formatBytes, groupWorktrees, worktreeRows, worktreeState, worktreeSummary } from './worktree-groups'

const worktree = (name: string, overrides: Partial<ManagedWorktree> = {}): ManagedWorktree => ({
  path: `/antumi/worktrees/${name}/app`, repo: '/code/app', branch: `antumi/${name}`, taskId: null, planning: false,
  changes: 0, unmerged: null, alone: false, inUse: false, locked: false, touchedAt: 0, size: null, ...overrides
})
const task = (id: string, status: Task['status']) =>
  Task.parse({ id, title: id, details: '', status, repos: [], dependsOn: [], agent: null, sessionId: null, createdAt: 0, updatedAt: 0 })

describe('worktree groups', () => {
  const tasks = { done: task('done', 'done'), gone: task('gone', 'abandoned'), review: task('review', 'review'), dirty: task('dirty', 'done') }
  const rows = worktreeRows([
    worktree('done', { taskId: 'done', touchedAt: 5, size: 2048 }),
    worktree('gone', { taskId: 'gone', touchedAt: 1, size: 1024 }),
    worktree('orphan'),
    worktree('review', { taskId: 'review' }),
    worktree('dirty', { taskId: 'dirty', changes: 2 }),
    worktree('open', { taskId: 'done', inUse: true, touchedAt: 9 })
  ], tasks)

  it('sorts worktrees by what can be done about them, the oldest first', () => {
    expect(groupWorktrees(rows).map((group) => [group.id, group.rows.map((row) => row.worktree.branch)])).toEqual([
      ['cleanable', ['antumi/gone', 'antumi/done']],
      ['orphaned', ['antumi/orphan']],
      ['attention', ['antumi/dirty', 'antumi/open']],
      ['active', ['antumi/review']]
    ])
  })

  it('sums what is known, counting a deleted task\'s clean worktree as one to clean', () => {
    expect(worktreeSummary(rows)).toEqual({ count: 6, bytes: 3072, counting: true, cleanable: 3 })
    expect([900, 5 * 1024 ** 2, 3.24 * 1024 ** 3].map(formatBytes)).toEqual(['1 KB', '5 MB', '3.2 GB'])
  })

  it('puts the actual cleanup blocker before other warnings', () => {
    const blocked = worktreeRows([worktree('review', { taskId: 'review', changes: 3 })], tasks)
    expect(blocked.map(worktreeState)).toEqual([{ text: '任务还没完成或取消 · 3 个文件没提交', warn: true }])
    const dirty = worktreeRows([worktree('dirty', { taskId: 'dirty', changes: 3 })], tasks)
    expect(dirty.map(worktreeState)).toEqual([{ text: '3 个文件没提交', warn: true }])
  })

  it('says why a worktree is kept, or how its commits stand', () => {
    const state = (worktree: ManagedWorktree) => worktreeState({ worktree, blocker: null })
    const unmerged = { count: 2, into: 'origin/main', matchingCommit: '123456789abcdef' }
    expect(state(worktree('x', { unmerged }))).toEqual({ text: '内容与 origin/main 的 12345678 一致', warn: false })
    expect(state(worktree('x', { unmerged, changes: 1 })).warn).toBe(true)
    expect(state(worktree('x', { changes: 3 }))).toEqual({ text: '3 个文件没提交', warn: true })
    expect(state(worktree('x', { alone: true })).text).toBe('有只在这里的提交')
    expect(state(worktree('x', { inUse: true }))).toEqual({ text: 'Agent 还开着', warn: true })
    expect(state(worktree('x', { changes: null, repo: null })).text).toBe('找不到它所属的仓库')
    expect(state(worktree('x', { unmerged: { count: 2, into: 'origin/main' } }))).toEqual({ text: '2 个提交不在 origin/main 的历史中', warn: false })
    expect(state(worktree('x', { unmerged: { count: 0, into: 'origin/main' } })).text).toBe('已合进 origin/main')
    expect(state(worktree('x', { planning: true, branch: null })).text).toBe('规划用的只读副本')
  })

  it('keeps a conversation\'s worktree among the active ones while the conversation is there', () => {
    const held = worktreeRows([worktree('chat', { conversationId: 'c', changes: 2 })], {})
    expect(held[0]).toMatchObject({ task: null, conversation: null, blocker: 'conversation-open' })
    expect(groupWorktrees(held).map((group) => group.id)).toEqual(['active'])
    expect(worktreeSummary(held).cleanable).toBe(0)
  })

  it('counts an archived conversation\'s clean worktree as one to clean, not as left behind', () => {
    const archived = worktreeRows([
      worktree('done', { conversationId: 'a', conversationArchived: true }),
      worktree('dirty', { conversationId: 'b', conversationArchived: true, changes: 1 })
    ], {})
    expect(groupWorktrees(archived).map((group) => [group.id, group.rows.map((row) => row.worktree.branch)])).toEqual([
      ['cleanable', ['antumi/done']],
      ['attention', ['antumi/dirty']]
    ])
  })
})
