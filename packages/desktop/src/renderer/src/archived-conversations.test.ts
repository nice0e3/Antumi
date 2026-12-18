import { expect, it } from 'vitest'
import { Conversation } from '@antumi/protocol'
import { archivedByProject } from './archived-conversations'

let next = 0
const archived = (title: string, patch: object): Conversation => Conversation.parse({
  id: `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`, title, titleLocked: false, agent: 'claude', workspacePath: '/work/antumi',
  managedWorkspace: false, sessionId: null, projectPaths: ['/work/antumi'], createdAt: 0, updatedAt: 0, archivedAt: next, ...patch
})

it('lists a worktree conversation under the repository it belongs to', () => {
  const worktree = '/home/.antumi/worktrees/e59171e1/antumi'
  const groups = archivedByProject([
    archived('in the repo', {}),
    archived('in a worktree', { workspacePath: worktree, projectPaths: [worktree], projectGroupPath: '/work/antumi' }),
    archived('elsewhere', { workspacePath: '/work/shop', projectPaths: ['/work/shop'] })
  ], (path) => path.split('/').pop() ?? path)
  expect(groups.map((group) => [group.project, group.conversations.map((each) => each.title)])).toEqual([
    ['/work/antumi', ['in a worktree', 'in the repo']],
    ['/work/shop', ['elsewhere']]
  ])
})
