import { describe, expect, it } from 'vitest'
import { Conversation, TaskRepo } from '@antumi/protocol'
import { conversationListProject, listedProjects } from './conversation-projects'

const chat = (id: string, changes: Partial<Conversation> = {}) => Conversation.parse({
  id: crypto.randomUUID(), title: id, titleLocked: false, agent: 'codex', workspacePath: '/work', projectPaths: [], managedWorkspace: false,
  sessionId: null, createdAt: 1, updatedAt: 1, ...changes
})

describe('phone list projects', () => {
  it('puts a task worktree under its primary project and an imported checkout under its original', () => {
    const original = 'C:\\projects\\app'
    const worktree = 'C:\\worktrees\\first\\app'
    const tasks = { 'first-task': { repos: [TaskRepo.parse({ path: original, worktreePath: worktree, branch: null })] } }
    expect(conversationListProject(chat('task', { taskId: 'first-task', workspacePath: worktree, projectPaths: [worktree] }), tasks)).toBe(original)
    expect(conversationListProject(chat('imported', { projectPaths: ['/worktrees/feature'], projectGroupPath: '/work/app' }), {})).toBe('/work/app')
    expect(conversationListProject(chat('none'), {})).toBeUndefined()
  })

  it('lists a task chat and any other of one repository as one project, however the task reached it', () => {
    const tasks = { linked: { repos: [TaskRepo.parse({ path: '/tmp/app', worktreePath: '/worktrees/linked/app', branch: null })] } }
    const task = chat('task', { taskId: 'linked', workspacePath: '/worktrees/linked/app', projectPaths: ['/worktrees/linked/app'], projectGroupPath: '/private/tmp/app' })
    const plain = chat('plain', { projectPaths: ['/tmp/app'], projectGroupPath: '/private/tmp/app' })
    expect(conversationListProject(task, tasks)).toBe('/private/tmp/app')
    expect(listedProjects([task, plain], tasks, 'en')).toEqual(['/private/tmp/app'])
  })

  it('offers each project once, by folder name, with the same names kept apart by path', () => {
    const conversations = [
      chat('one', { projectPaths: ['/work/app', '/work/secondary'] }),
      chat('two', { projectPaths: ['/work/app'] }),
      chat('other', { projectPaths: ['/else/app'] }),
      chat('alpha', { projectPaths: ['/work/alpha'] }),
      chat('none')
    ]
    expect(listedProjects(conversations, {}, 'en')).toEqual(['/work/alpha', '/else/app', '/work/app'])
  })
})
