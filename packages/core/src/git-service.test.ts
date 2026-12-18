import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Conversation, Task, type GitTarget } from '@antumi/protocol'
import { GitService } from './git-service'
import { committedDiff, filesBetween } from './git-repository'
import { GitFavoriteStore } from './git-favorite-store'
import { TaskStore } from './task-store'

vi.mock('node:fs/promises', async (importOriginal) => {
  const { withoutTempAncestorGit } = await import('./git-fixtures')
  return withoutTempAncestorGit(await importOriginal<typeof import('node:fs/promises')>())
})

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function withEditors(editor: string, run: () => Promise<void>): Promise<void> {
  const saved = ['GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'VISUAL', 'EDITOR'].map((key) => [key, process.env[key]] as const)
  try {
    for (const [key] of saved) process.env[key] = editor
    await run()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('Git management', () => {
  let root: string
  let repo: string
  let remote: string
  let service: GitService
  let store: TaskStore
  let favorites: GitFavoriteStore
  let target: Extract<GitTarget, { id: string }>
  let conversations: Conversation[]
  let tasks: Task[]
  let launching: boolean
  const record = vi.fn()
  const commit = (name: string, content: string, message = name) => { writeFileSync(path.join(repo, name), content); git(repo, 'add', '--', name); git(repo, 'commit', '-q', '-m', message); return git(repo, 'rev-parse', 'HEAD') }
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-git-management-')))
    repo = path.join(root, 'repo'); remote = path.join(root, 'origin.git')
    git(root, 'init', '-q', '--bare', '-b', 'main', remote)
    git(root, 'init', '-q', '-b', 'main', repo)
    git(repo, 'config', 'user.name', 'Antumi Test'); git(repo, 'config', 'user.email', 'test@example.com')
    git(repo, 'remote', 'add', 'origin', remote)
    commit('file.txt', 'base\n', 'initial')
    git(repo, 'push', '-q', '-u', 'origin', 'main')
    conversations = [Conversation.parse({ id: randomUUID(), title: 'test', titleLocked: false, agent: 'claude', workspacePath: repo, projectPaths: [repo], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0 })]
    tasks = []; launching = false; record.mockClear()
    const database = path.join(root, 'antumi.db')
    store = new TaskStore(database)
    favorites = new GitFavoriteStore(database)
    service = new GitService({ get: (id) => { const task = tasks.find((task) => task.id === id); if (!task) throw new Error('task missing'); return task }, list: () => tasks, isLaunching: () => launching }, {
      get: (id) => { const conversation = conversations.find((conversation) => conversation.id === id); if (!conversation) throw new Error('conversation missing'); return conversation }, listAll: () => conversations, recordGitChange: record, isGitPending: () => false
    }, favorites)
    target = { kind: 'conversation', id: conversations[0]!.id, project: repo }
  })
  afterEach(() => { favorites.close(); store.close(); rmSync(root, { recursive: true, force: true }) })

  it('opens a project and associates all linked worktrees with tasks and conversations', async () => {
    const worktree = path.join(root, 'task 工作区')
    git(repo, 'worktree', 'add', '-q', '-b', 'task/topic', worktree)
    git(repo, 'worktree', 'lock', '--reason', 'first\nsecond', worktree)
    tasks.push(Task.parse({ id: 'task', title: 'topic', details: '', status: 'running', repos: [{ path: repo, worktreePath: worktree, branch: 'task/topic' }], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 }))
    const project = await service.openProject(worktree)
    expect(project.project).toBe(repo)
    expect(project.directory).toBe(worktree)
    expect(project.workspaces).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: repo, branch: 'main', conversationIds: [target.id], missing: false }),
      expect.objectContaining({ path: worktree, branch: 'task/topic', taskId: 'task', locked: true })
    ]))
    const direct: GitTarget = { kind: 'project', project: worktree }
    const status = await service.status(direct)
    expect(status.taskId).toBe('task')
    expect(status.branches.find((branch) => branch.ref === 'refs/heads/task/topic')?.worktree).toBe(worktree)
    for (const action of [
      { kind: 'switch', ref: 'refs/heads/main' }, { kind: 'detach', ref: 'HEAD' },
      { kind: 'create', ref: 'HEAD', name: 'other', checkout: true }
    ] as const) await expect(service.execute(direct, action)).rejects.toMatchObject({ reason: 'task-conversation' })
    await expect(service.execute(direct, { kind: 'rebase', ref: 'refs/heads/main' })).rejects.toMatchObject({ reason: 'git-protected' })
    await service.execute(direct, { kind: 'create', ref: 'HEAD', name: 'candidate', checkout: false })
    expect(git(worktree, 'branch', '--show-current')).toBe('task/topic')
  })

  it('keeps project writes behind the agent guard and does not choose an agent for commit messages', async () => {
    const direct: GitTarget = { kind: 'project', project: repo }
    expect(() => service.writer(direct)).toThrow('项目提交需要填写提交信息')
    conversations[0]!.sessionId = 'agent'; conversations[0]!.chat = { turn: 'running' }
    expect((await service.status(direct)).blocker).toBeTruthy()
    await expect(service.execute(direct, { kind: 'fetch' })).rejects.toMatchObject({ reason: 'chat-busy' })
    await expect(service.openProject('relative')).rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(service.openProject(root)).rejects.toMatchObject({ reason: 'repo-not-git' })
    await expect(service.openProject(remote)).rejects.toMatchObject({ reason: 'repo-not-git' })
    mkdirSync(path.join(repo, 'nested'))
    expect((await service.openProject(path.join(repo, 'nested'))).directory).toBe(repo)
  })

  it('lists lightweight and annotated commit tags and reads their history and comparisons', async () => {
    const sha = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'tag', 'v1.0')
    git(repo, 'tag', '-a', 'release/2', '-m', 'annotated')
    const blob = git(repo, 'rev-parse', 'HEAD:file.txt')
    git(repo, 'tag', 'blob', blob)
    const direct: GitTarget = { kind: 'project', project: repo }
    expect((await service.status(direct)).tags).toEqual([
      { name: 'release/2', ref: 'refs/tags/release/2', sha }, { name: 'v1.0', ref: 'refs/tags/v1.0', sha }
    ])
    expect((await service.history(direct, 'refs/tags/release/2', 0, '')).commits[0]?.sha).toBe(sha)
    expect((await service.compare(direct, 'refs/tags/v1.0', false)).files).toEqual([])
    await service.execute(direct, { kind: 'create', name: 'from-tag', ref: 'refs/tags/release/2', checkout: false })
    expect(git(repo, 'rev-parse', 'from-tag')).toBe(sha)
  })

  it('reads recent checkout history while excluding the current, deleted and detached refs', async () => {
    for (let index = 0; index < 7; index++) git(repo, 'switch', '-q', '-c', `topic/${index}`)
    git(repo, 'switch', '-q', '--detach', 'HEAD')
    git(repo, 'switch', '-q', 'topic/6')
    git(repo, 'branch', '-d', 'topic/5')
    expect((await service.status({ kind: 'project', project: repo })).recentBranches).toEqual(['topic/4', 'topic/3', 'topic/2', 'topic/1', 'topic/0'].map((name) => `refs/heads/${name}`))
  })

  it('rebases a normal branch, preserving its work and notifying associated conversations', async () => {
    git(repo, 'switch', '-q', '-c', 'topic')
    const before = commit('topic.txt', 'topic\n', 'topic commit')
    git(repo, 'branch', 'keep-original', before)
    git(repo, 'config', 'rebase.updateRefs', 'true')
    git(repo, 'switch', '-q', 'main'); const base = commit('main.txt', 'main\n')
    git(repo, 'switch', '-q', 'topic')
    const direct: GitTarget = { kind: 'project', project: repo }
    await expect(service.execute(direct, { kind: 'rebase', ref: 'refs/heads/main', from: 'another' })).rejects.toMatchObject({ reason: 'git-branch-changed' })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before)
    expect(await service.execute(direct, { kind: 'rebase', ref: 'refs/heads/main' })).toEqual({ state: 'done' })
    expect(git(repo, 'rev-parse', 'HEAD^')).toBe(base)
    expect(git(repo, 'rev-parse', 'HEAD')).not.toBe(before)
    expect(git(repo, 'rev-parse', 'keep-original')).toBe(before)
    expect(git(repo, 'show', 'HEAD:topic.txt')).toBe('topic')
    expect(record).toHaveBeenCalledWith(target.id, repo, 'topic', undefined)
    writeFileSync(path.join(repo, 'topic.txt'), 'unsaved')
    await expect(service.execute(direct, { kind: 'rebase', ref: 'refs/heads/main' })).rejects.toMatchObject({ reason: 'uncommitted-changes' })
  })

  it.each(['false', 'nonexistent-editor-cmd --wait'])('recovers rebase conflicts, preserves the message and supports abort with editors set to %s', async (editor) => withEditors(editor, async () => {
    git(repo, 'config', 'core.editor', 'false'); git(repo, 'config', 'sequence.editor', 'false')
    git(repo, 'switch', '-q', '-c', 'topic')
    const before = commit('file.txt', 'topic\n', 'topic commit\n\nKeep the original body.')
    const message = git(repo, 'show', '-s', '--format=%B', before)
    git(repo, 'switch', '-q', 'main'); commit('file.txt', 'main\n')
    git(repo, 'switch', '-q', 'topic')
    const direct: GitTarget = { kind: 'project', project: repo }
    writeFileSync(path.join(repo, 'saved.txt'), 'saved before an earlier update\n')
    git(repo, 'stash', 'push', '--include-untracked', '--message', 'antumi-update:topic')
    const stash = git(repo, 'rev-parse', 'stash')
    expect(await service.execute(direct, { kind: 'rebase', ref: 'refs/heads/main' })).toEqual({ state: 'conflicts' })
    expect(await service.status(direct)).toMatchObject({ rebase: true, conflicts: ['file.txt'] })
    await expect(service.execute(direct, { kind: 'continue' })).rejects.toMatchObject({ reason: 'git-conflicts' })
    await service.execute(direct, { kind: 'abort' })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before)
    expect(git(repo, 'rev-parse', 'stash')).toBe(stash)
    await service.execute(direct, { kind: 'rebase', ref: 'refs/heads/main' })
    writeFileSync(path.join(repo, 'file.txt'), 'resolved\n')
    await service.execute(direct, { kind: 'resolve', file: 'file.txt' })
    expect(await service.execute(direct, { kind: 'continue' })).toMatchObject({ state: 'done' })
    expect(await service.status(direct)).toMatchObject({ branch: 'topic', rebase: false, conflicts: [], operation: null })
    expect(git(repo, 'show', '-s', '--format=%B', 'HEAD')).toBe(message)
    expect(git(repo, 'rev-parse', 'stash')).toBe(stash)
  }))

  it('opens empty repositories and keeps planning checkouts read-only', async () => {
    const empty = path.join(root, 'empty'); git(root, 'init', '-q', '-b', 'main', empty)
    expect((await service.openProject(empty)).workspaces[0]?.path).toBe(empty)
    expect(await service.status({ kind: 'project', project: empty })).toMatchObject({ head: null, tags: [], recentBranches: [] })
    expect(await service.history({ kind: 'project', project: empty }, 'HEAD', 0, '')).toMatchObject({ commits: [] })
    const planning = path.join(root, '.planning', 'repo')
    git(repo, 'worktree', 'add', '-q', '--detach', planning)
    const direct: GitTarget = { kind: 'project', project: planning }
    expect((await service.status(direct)).readOnly).toBe(true)
    await expect(service.execute(direct, { kind: 'tag', name: 'unsafe', ref: 'HEAD' })).rejects.toMatchObject({ reason: 'git-read-only' })
  })

  it('shares favorites across worktrees, keeping local and remote refs and independent clones separate', async () => {
    const worktree = path.join(root, 'worktree')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature/topic', worktree)
    const other = Conversation.parse({ ...conversations[0], id: randomUUID(), workspacePath: worktree, projectPaths: [worktree] })
    conversations.push(other)
    const otherTarget: GitTarget = { kind: 'conversation', id: other.id, project: worktree }
    await service.favorite(target, 'refs/heads/feature/topic', true)
    await service.favorite(target, 'refs/heads/main', false)
    await service.favorite(target, 'refs/remotes/origin/main', true)
    const branches = (await service.status(otherTarget)).branches
    expect(branches.find((branch) => branch.ref === 'refs/heads/feature/topic')?.favorite).toBe(true)
    expect(branches.find((branch) => branch.ref === 'refs/heads/main')?.favorite).toBe(false)
    expect(branches.find((branch) => branch.ref === 'refs/remotes/origin/main')?.favorite).toBe(true)
    const clone = path.join(root, 'clone')
    git(root, 'clone', '-q', repo, clone)
    conversations[0]!.projectPaths.push(clone)
    const cloned = (await service.status({ ...target, project: clone })).branches
    expect(cloned.find((branch) => branch.ref === 'refs/heads/main')?.favorite).toBe(true)
    expect(cloned.find((branch) => branch.ref === 'refs/remotes/origin/main')?.favorite).toBe(false)
    expect(record).not.toHaveBeenCalled()
  })

  it('can favorite while an agent runs without changing Git, and rejects missing or non-branch refs', async () => {
    conversations[0]!.sessionId = 'agent'; conversations[0]!.chat = { turn: 'running' }
    const before = git(repo, 'show-ref')
    await service.favorite(target, 'refs/remotes/origin/main', true)
    await service.favorite(target, 'refs/remotes/origin/main', true)
    expect((await service.status(target)).branches.find((branch) => branch.ref === 'refs/remotes/origin/main')?.favorite).toBe(true)
    expect(git(repo, 'show-ref')).toBe(before)
    await expect(service.favorite(target, 'refs/heads/missing', true)).rejects.toMatchObject({ reason: 'branch-not-found' })
    await expect(service.favorite(target, 'HEAD', true)).rejects.toMatchObject({ reason: 'branch-not-found' })
    await expect(service.favorite({ ...target, project: root }, 'refs/heads/main', true)).rejects.toMatchObject({ reason: 'repo-not-found' })
  })

  it('keeps a favorite on rename and clears it on deletion', async () => {
    git(repo, 'branch', 'feature')
    await service.favorite(target, 'refs/heads/feature', true)
    await service.execute(target, { kind: 'rename', ref: 'refs/heads/feature', name: 'renamed' })
    expect((await service.status(target)).branches.find((branch) => branch.name === 'renamed')?.favorite).toBe(true)
    await service.execute(target, { kind: 'delete', ref: 'refs/heads/renamed' })
    git(repo, 'branch', 'renamed')
    git(repo, 'branch', 'feature')
    const branches = (await service.status(target)).branches
    expect(branches.find((branch) => branch.name === 'renamed')?.favorite).toBe(false)
    expect(branches.find((branch) => branch.name === 'feature')?.favorite).toBe(false)
  })

  it('lists the local and remote branches holding a commit, leaving out a remote HEAD', async () => {
    const base = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'switch', '-q', '-c', 'feature')
    const ahead = commit('feature.txt', 'feature\n', 'feature work')
    git(repo, 'push', '-q', 'origin', 'feature')
    git(repo, 'remote', 'set-head', 'origin', 'main')
    const local = (name: string) => ({ name, remote: false })
    const remote = (name: string) => ({ name, remote: true })
    expect(await service.containing(target, base)).toEqual([local('feature'), local('main'), remote('origin/feature'), remote('origin/main')])
    expect(await service.containing(target, ahead)).toEqual([local('feature'), remote('origin/feature')])
  })

  it('holds a repository lock across preparation or cleanup, and agent starts in subdirectories wait for it', async () => {
    const child = path.join(repo, 'child'); mkdirSync(child)
    let release = () => {}
    let started = () => {}
    const pending = new Promise<void>((resolve) => { release = resolve })
    const ready = new Promise<void>((resolve) => { started = resolve })
    const operation = service.withRepositories([repo], async () => { started(); await pending; return 'done' })
    await ready
    try {
      await expect(service.execute(target, { kind: 'fetch' })).rejects.toMatchObject({ reason: 'git-busy' })
      await expect(service.withRepositories([child], async () => {})).rejects.toMatchObject({ reason: 'git-busy' })
      service.guardWaitMs = 50
      await expect(service.guardAgent([child])).rejects.toMatchObject({ reason: 'git-busy' })
      service.guardWaitMs = 10_000
      const guarded = service.guardAgent([child])
      let through = false
      void guarded.then(() => { through = true })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(through).toBe(false)
      release()
      await expect(guarded).resolves.toBeUndefined()
    } finally { release(); await operation }
    await expect(service.guardAgent([child])).resolves.toBeUndefined()
    await expect(service.execute(target, { kind: 'fetch' })).resolves.toEqual({ state: 'done' })
  })

  it('commits and pushes in one checkout while an agent works in another worktree of the repository', async () => {
    const worktree = path.join(root, 'worktree')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', worktree)
    const other = Conversation.parse({ ...conversations[0], id: randomUUID(), workspacePath: worktree, projectPaths: [worktree] })
    conversations.push(other)
    conversations[0]!.sessionId = 'agent'; conversations[0]!.chat = { turn: 'running' }
    const here: GitTarget = { kind: 'conversation', id: other.id, project: worktree }
    expect((await service.status(here)).blocker).toBeNull()
    writeFileSync(path.join(worktree, 'feature.txt'), 'feature\n')
    expect(await service.execute(here, { kind: 'commit', message: 'feature', push: true })).toMatchObject({ state: 'done' })
    expect(git(remote, 'log', '-1', '--format=%s', 'feature')).toBe('feature')
    await expect(service.withRepositories([worktree], async () => 'ok')).resolves.toBe('ok')
    // The checkout the agent works in stays held, from wherever in it git is asked.
    expect((await service.status(target)).blocker).not.toBeNull()
    await expect(service.execute(target, { kind: 'fetch' })).rejects.toMatchObject({ reason: 'chat-busy' })
    const child = path.join(repo, 'child'); mkdirSync(child)
    await expect(service.withRepositories([child], async () => {})).rejects.toMatchObject({ reason: 'chat-busy' })
  })

  it('removes a worktree while an agent works in another checkout of its repository, but not during a Git operation', async () => {
    const worktree = path.join(root, 'worktree')
    git(repo, 'worktree', 'add', '-q', '-b', 'antumi/done', worktree)
    conversations[0]!.sessionId = 'agent'; conversations[0]!.chat = { turn: 'running' }
    await service.withRepositoryLock([worktree], async () => { git(repo, 'worktree', 'remove', worktree) })
    expect(git(repo, 'worktree', 'list')).not.toContain(worktree)

    let release = () => {}
    let started = () => {}
    const pending = new Promise<void>((resolve) => { release = resolve })
    const ready = new Promise<void>((resolve) => { started = resolve })
    conversations[0]!.chat = { turn: 'idle' }
    const operation = service.withRepositories([repo], async () => { started(); await pending })
    await ready
    try {
      await expect(service.withRepositoryLock([repo], async () => {})).rejects.toMatchObject({ reason: 'git-busy' })
    } finally { release(); await operation }
  })

  it('lists upstreams and worktree holders and protects task branches even after cleanup', async () => {
    const worktree = path.join(root, 'worktree')
    git(repo, 'worktree', 'add', '-q', '-b', 'antumi/task', worktree)
    tasks.push(Task.parse({ id: 'task', title: 'task', details: '', status: 'done', repos: [{ path: repo, worktreePath: worktree, branch: 'antumi/task' }], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 }))
    expect(await service.status(target)).toMatchObject({ branch: 'main', upstream: 'origin/main', changes: 0 })
    expect((await service.status(target)).branches.find((branch) => branch.name === 'antumi/task')).toMatchObject({ protected: true, worktree })
    await expect(service.execute(target, { kind: 'delete', ref: 'refs/heads/antumi/task' })).rejects.toMatchObject({ reason: 'git-protected' })
    git(repo, 'worktree', 'remove', worktree); tasks[0]!.repos[0]!.worktreePath = null
    await expect(service.execute(target, { kind: 'rename', ref: 'refs/heads/antumi/task', name: 'new' })).rejects.toMatchObject({ reason: 'git-protected' })
  })

  it('rejects foreign directories, busy or starting agents and task checkouts', async () => {
    await expect(service.status({ ...target, project: root })).rejects.toMatchObject({ reason: 'repo-not-found' })
    for (const turn of ['running', 'awaiting'] as const) {
      conversations[0]!.sessionId = 'agent'; conversations[0]!.chat = { turn }
      await expect(service.execute(target, { kind: 'fetch' })).rejects.toMatchObject({ reason: 'chat-busy' })
    }
    conversations[0]!.sessionId = null; conversations[0]!.starting = true
    await expect(service.execute(target, { kind: 'fetch' })).rejects.toMatchObject({ reason: 'chat-busy' })
    conversations[0]!.starting = false
    tasks.push(Task.parse({ id: 'task', title: '', details: '', status: 'running', repos: [{ path: repo, worktreePath: repo, branch: 'main' }], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 }))
    const taskTarget: GitTarget = { kind: 'task', id: 'task', project: repo }
    await expect(service.execute(taskTarget, { kind: 'switch', ref: 'refs/remotes/origin/main' })).rejects.toMatchObject({ reason: 'task-conversation' })
    await expect(service.execute(taskTarget, { kind: 'detach', ref: 'HEAD' })).rejects.toMatchObject({ reason: 'task-conversation' })
    await service.execute(taskTarget, { kind: 'create', name: 'candidate', ref: 'HEAD', checkout: false })
    expect(git(repo, 'branch', '--show-current')).toBe('main')
    launching = true
    await expect(service.execute(target, { kind: 'fetch' })).rejects.toMatchObject({ reason: 'chat-busy' })
  })

  it('creates tracking branches, refuses name collisions and never overwrites work', async () => {
    await service.execute(target, { kind: 'create', name: 'feature', ref: 'refs/remotes/origin/main', checkout: true })
    expect(git(repo, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/main')
    expect(record).toHaveBeenCalledWith(target.id, repo, 'feature', git(repo, 'rev-parse', 'HEAD'))
    await expect(service.execute(target, { kind: 'create', name: 'feature', ref: 'HEAD', checkout: false })).rejects.toMatchObject({ reason: 'git-operation-failed' })
    await expect(service.execute(target, { kind: 'create', name: '-bad', ref: 'HEAD', checkout: false })).rejects.toMatchObject({ reason: 'invalid-branch-name' })
    writeFileSync(path.join(repo, 'file.txt'), 'unsaved')
    await expect(service.execute(target, { kind: 'switch', ref: 'refs/heads/main' })).rejects.toMatchObject({ reason: 'uncommitted-changes' })
    expect(git(repo, 'diff')).toContain('unsaved')
  })

  it('tells every conversation in the checkout of a switch, with where its work now begins', async () => {
    const others = [1, 2, 3].map(() => Conversation.parse({ ...conversations[0], id: randomUUID() }))
    conversations.push(...others)
    git(repo, 'switch', '-q', '-c', 'topic'); const head = commit('topic.txt', 'topic\n'); git(repo, 'switch', '-q', 'main')
    await service.execute(target, { kind: 'switch', ref: 'refs/heads/topic' })
    expect(record).toHaveBeenCalledTimes(4)
    for (const conversation of conversations) expect(record).toHaveBeenCalledWith(conversation.id, repo, 'topic', head)
  })

  it('tags a commit and checks one out detached, refusing bad names and unsaved work', async () => {
    const first = git(repo, 'rev-parse', 'HEAD')
    commit('next.txt', 'next\n')
    await service.execute(target, { kind: 'tag', name: 'v1.0', ref: first })
    expect(git(repo, 'rev-parse', 'v1.0^{commit}')).toBe(first)
    await expect(service.execute(target, { kind: 'tag', name: 'v1.0', ref: 'HEAD' })).rejects.toMatchObject({ reason: 'git-operation-failed' })
    for (const name of ['-f', 'bad name', 'a..b']) await expect(service.execute(target, { kind: 'tag', name, ref: 'HEAD' })).rejects.toMatchObject({ reason: 'invalid-tag-name' })
    await expect(service.execute(target, { kind: 'detach', ref: '--orphan' })).rejects.toMatchObject({ reason: 'branch-not-found' })
    writeFileSync(path.join(repo, 'file.txt'), 'unsaved')
    await expect(service.execute(target, { kind: 'detach', ref: first })).rejects.toMatchObject({ reason: 'uncommitted-changes' })
    git(repo, 'checkout', '--', 'file.txt')
    await service.execute(target, { kind: 'detach', ref: first })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(first)
    expect(git(repo, 'branch', '--show-current')).toBe('')
    expect(record).toHaveBeenCalledWith(target.id, repo, git(repo, 'rev-parse', '--short', 'HEAD'), first)
  })

  it('safely deletes merged branches and remote branches but refuses current and unmerged ones', async () => {
    git(repo, 'branch', 'merged')
    await service.execute(target, { kind: 'rename', ref: 'refs/heads/merged', name: 'renamed' })
    await service.execute(target, { kind: 'delete', ref: 'refs/heads/renamed' })
    await expect(service.execute(target, { kind: 'delete', ref: 'refs/heads/main' })).rejects.toMatchObject({ reason: 'branch-elsewhere' })
    git(repo, 'switch', '-q', '-c', 'unique'); commit('unique.txt', 'unique\n'); git(repo, 'switch', '-q', 'main')
    await expect(service.execute(target, { kind: 'delete', ref: 'refs/heads/unique' })).rejects.toMatchObject({ reason: 'git-operation-failed' })
    git(repo, 'push', '-q', 'origin', 'main:release'); git(repo, 'fetch', '-q')
    await service.execute(target, { kind: 'delete', ref: 'refs/remotes/origin/release' })
    expect(git(repo, 'ls-remote', '--heads', 'origin', 'release')).toBe('')
  })

  it('handles root, rename, binary and unusual filenames in committed diffs', async () => {
    const initial = git(repo, 'rev-parse', 'HEAD')
    const detail = await service.detail(target, initial)
    expect(detail.parent).toBeNull(); expect(detail.files).toMatchObject([{ kind: 'added', path: 'file.txt', additions: 1 }])
    expect((await service.diff(target, null, initial, 'file.txt')).diff).toContain('+base')
    // A checkout on Windows cannot create this name, but can still inspect a commit made on Unix.
    const renamed = 'with\tnewline\n.txt'
    const original = git(repo, 'rev-parse', `${initial}:file.txt`)
    const binary = execFileSync('git', ['-C', repo, 'hash-object', '-w', '--stdin'], { input: Buffer.from([0, 1, 2]), encoding: 'utf8' }).trim()
    const tree = execFileSync('git', ['-C', repo, 'mktree', '-z'], {
      input: `100644 blob ${original}\t${renamed}\0` + `100644 blob ${binary}\tbinary.dat\0`, encoding: 'utf8'
    }).trim()
    const head = git(repo, 'commit-tree', tree, '-p', initial, '-m', 'rename and binary')
    expect(await filesBetween(repo, initial, head)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'renamed', path: renamed, oldPath: 'file.txt' }), expect.objectContaining({ path: 'binary.dat', additions: null, deletions: null })
    ]))
    expect((await committedDiff(repo, initial, head, renamed)).diff).toContain('rename')
    await expect(service.diff(target, initial, head, '../outside')).rejects.toMatchObject({ reason: 'file-not-changed' })
    await expect(service.detail(target, '--all')).rejects.toMatchObject({ reason: 'branch-not-found' })
  })

  it('paginates on fixed tips while new commits arrive and searches across pages', async () => {
    // All 110 entries are real commits; batch their setup to avoid 110 process launches.
    const tip = git(repo, 'rev-parse', 'HEAD')
    const records = Array.from({ length: 110 }, (_, index) => {
      const subject = `commit ${index}`
      const parent = index === 0 ? tip : `:${index}`
      return `commit refs/heads/main\nmark :${index + 1}\ncommitter Antumi Test <test@example.com> ${1_700_000_000 + index} +0000\ndata ${subject.length}\n${subject}\nfrom ${parent}\n\n`
    })
    execFileSync('git', ['-C', repo, 'fast-import', '--quiet'], { input: records.join('') })
    const first = await service.history(target, 'HEAD', 0, '')
    expect(first.commits).toHaveLength(100); expect(first.next).toBe(100)
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'new tip')
    const second = await service.history(target, 'HEAD', first.next!, '', first.tips)
    expect(second.commits).toHaveLength(11); expect(second.next).toBeNull()
    expect(new Set([...first.commits, ...second.commits].map((commit) => commit.sha)).size).toBe(111)
    expect((await service.history(target, 'HEAD', 0, 'commit 0')).commits).toHaveLength(1)
    expect((await service.history(target, 'HEAD', 0, 'Antumi Test')).commits).toHaveLength(100)
  })

  it('compares divergence, fast-forwards pull and refuses a divergent pull', async () => {
    const peer = path.join(root, 'peer')
    git(root, 'clone', '-q', remote, peer); git(peer, 'config', 'user.name', 'Peer'); git(peer, 'config', 'user.email', 'peer@t')
    writeFileSync(path.join(peer, 'peer.txt'), 'peer'); git(peer, 'add', '.'); git(peer, 'commit', '-q', '-m', 'peer'); git(peer, 'push', '-q')
    await service.execute(target, { kind: 'pull' }); expect(git(repo, 'log', '-1', '--format=%s')).toBe('peer')
    commit('local.txt', 'local')
    writeFileSync(path.join(peer, 'peer.txt'), 'peer2'); git(peer, 'add', '.'); git(peer, 'commit', '-q', '-m', 'peer2'); git(peer, 'push', '-q')
    const before = git(repo, 'rev-parse', 'HEAD')
    await expect(service.execute(target, { kind: 'pull' })).rejects.toMatchObject({ reason: 'git-operation-failed' })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before)
    const comparison = await service.compare(target, 'refs/remotes/origin/main', false)
    expect(comparison).toMatchObject({ ahead: 1, behind: 1 }); expect(comparison.files.map((file) => file.path)).toEqual(['peer.txt'])
    expect((await service.compare(target, 'refs/remotes/origin/main', true)).files.map((file) => file.path)).toEqual(['local.txt', 'peer.txt'])
  })

  it('reads persisted merge conflicts and supports resolve, finish and abort', async () => withEditors('false', async () => {
    git(repo, 'switch', '-q', '-c', 'feature'); commit('file.txt', 'feature\n'); git(repo, 'switch', '-q', 'main'); commit('file.txt', 'main\n')
    expect(await service.execute(target, { kind: 'merge', ref: 'refs/heads/feature' })).toEqual({ state: 'conflicts' })
    expect(await service.status(target)).toMatchObject({ operation: 'merge', conflicts: ['file.txt'] })
    await expect(service.execute(target, { kind: 'continue' })).rejects.toMatchObject({ reason: 'git-conflicts' })
    await expect(service.execute(target, { kind: 'commit', message: 'wrong', push: false })).rejects.toMatchObject({ reason: 'git-in-progress' })
    await service.execute(target, { kind: 'abort' }); expect(await service.status(target)).toMatchObject({ operation: null, changes: 0 })
    await service.execute(target, { kind: 'merge', ref: 'refs/heads/feature' })
    writeFileSync(path.join(repo, 'file.txt'), 'resolved\n')
    await service.execute(target, { kind: 'resolve', file: 'file.txt' }); await service.execute(target, { kind: 'continue' })
    const detail = await service.detail(target, git(repo, 'rev-parse', 'HEAD'))
    expect(detail.commit.parents).toHaveLength(2)
    expect((await service.detail(target, detail.commit.sha, detail.commit.parents[1])).files).toMatchObject([{ path: 'file.txt' }])
    expect(await service.status(target)).toMatchObject({ operation: null, changes: 0 })
  }))

  it('cherry-picks and reverts a commit, and carries on or aborts one stopped on conflicts', async () => withEditors('false', async () => {
    git(repo, 'switch', '-q', '-c', 'feature')
    const added = commit('added.txt', 'added\n')
    const clash = commit('file.txt', 'feature\n')
    git(repo, 'switch', '-q', 'main')
    expect(await service.execute(target, { kind: 'cherryPick', sha: added })).toEqual({ state: 'done' })
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('added.txt')

    commit('file.txt', 'main\n')
    expect(await service.execute(target, { kind: 'cherryPick', sha: clash })).toEqual({ state: 'conflicts' })
    expect(await service.status(target)).toMatchObject({ operation: 'other', picking: 'cherry-pick', conflicts: ['file.txt'] })
    await service.execute(target, { kind: 'abort' })
    expect(await service.status(target)).toMatchObject({ operation: null, changes: 0 })
    expect(git(repo, 'show', 'HEAD:file.txt')).toBe('main')

    await service.execute(target, { kind: 'cherryPick', sha: clash })
    writeFileSync(path.join(repo, 'file.txt'), 'both\n')
    await service.execute(target, { kind: 'resolve', file: 'file.txt' }); await service.execute(target, { kind: 'continue' })
    expect(await service.status(target)).toMatchObject({ operation: null, changes: 0 })
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('file.txt')

    const head = git(repo, 'rev-parse', 'HEAD')
    expect(await service.execute(target, { kind: 'revert', sha: head })).toEqual({ state: 'done' })
    expect(git(repo, 'show', 'HEAD:file.txt')).toBe('main')
    expect(git(repo, 'log', '-1', '--format=%s')).toMatch(/^Revert/)
  }))

  it('calls off a cherry-pick that would change nothing', async () => {
    git(repo, 'switch', '-q', '-c', 'feature')
    const added = commit('added.txt', 'added\n')
    git(repo, 'switch', '-q', 'main')
    await service.execute(target, { kind: 'cherryPick', sha: added })
    await expect(service.execute(target, { kind: 'cherryPick', sha: added })).rejects.toMatchObject({ reason: 'git-operation-failed' })
    expect(await service.status(target)).toMatchObject({ operation: null, changes: 0 })
  })

  it('amends the commit checked out, with changes or with only a new message', async () => withEditors('false', async () => {
    const before = git(repo, 'rev-parse', 'HEAD~0')
    commit('more.txt', 'more\n', 'first try')
    writeFileSync(path.join(repo, 'more.txt'), 'more, fixed\n')
    await service.execute(target, { kind: 'commit', message: 'add more', push: false, amend: true })
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('add more')
    expect(git(repo, 'show', 'HEAD:more.txt')).toBe('more, fixed')
    expect(git(repo, 'rev-parse', 'HEAD~1')).toBe(before)

    await service.execute(target, { kind: 'commit', message: 'add more files', push: false, amend: true })
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('add more files')
    expect(git(repo, 'rev-parse', 'HEAD~1')).toBe(before)
    await expect(service.execute(target, { kind: 'commit', message: 'nothing', push: false })).rejects.toMatchObject({ reason: 'git-no-changes' })
    writeFileSync(path.join(repo, 'more.txt'), 'another change\n')
    expect(await service.execute(target, { kind: 'commit', message: 'another commit', push: false })).toMatchObject({ state: 'done' })
    expect(git(repo, 'log', '-1', '--format=%B')).toBe('another commit')
  }))

  it('pushes new branches explicitly and retains a local commit if push fails', async () => {
    await service.execute(target, { kind: 'create', name: 'new', ref: 'HEAD', checkout: true })
    commit('new.txt', 'new')
    expect(await service.execute(target, { kind: 'push', remote: 'origin', name: 'new-remote' })).toMatchObject({ upstream: 'origin/new-remote' })
    writeFileSync(path.join(repo, 'new.txt'), 'changed')
    git(repo, 'remote', 'set-url', 'origin', path.join(root, 'missing'))
    await expect(service.execute(target, { kind: 'commit', message: 'keep me', push: true })).rejects.toMatchObject({ reason: 'git-push-after-commit-failed' })
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('keep me'); expect(git(repo, 'status', '--porcelain')).toBe('')
  })

  describe('update', () => {
    // Someone else's clone, pushing to the shared remote.
    const pushElsewhere = (branch: string, name: string, content: string) => {
      const other = path.join(root, `other-${randomUUID()}`)
      git(root, 'clone', '-q', '-b', branch, remote, other)
      git(other, 'config', 'user.name', 'Other'); git(other, 'config', 'user.email', 'other@example.com')
      writeFileSync(path.join(other, name), content); git(other, 'add', '--', name); git(other, 'commit', '-q', '-m', `remote ${name}`)
      git(other, 'push', '-q', 'origin', branch)
    }
    const main = 'refs/heads/main'

    it('says how far each local branch is from its upstream', async () => {
      pushElsewhere('main', 'remote.txt', 'remote\n')
      commit('local.txt', 'local\n')
      git(repo, 'fetch', '-q')
      const branch = (await service.status(target)).branches.find((entry) => entry.ref === main)
      expect(branch).toMatchObject({ ahead: 1, behind: 1 })
    })

    it('fast-forwards a branch not checked out without switching to it, and refuses one that diverged', async () => {
      git(repo, 'switch', '-q', '-c', 'feature')
      pushElsewhere('main', 'remote.txt', 'remote\n')
      expect(await service.execute(target, { kind: 'update', ref: main })).toMatchObject({ state: 'done', incoming: 1 })
      expect(git(repo, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'origin/main'))
      expect(git(repo, 'branch', '--show-current')).toBe('feature')
      git(repo, 'switch', '-q', 'main'); commit('local.txt', 'local\n'); git(repo, 'switch', '-q', 'feature')
      pushElsewhere('main', 'more.txt', 'more\n')
      const before = git(repo, 'rev-parse', 'main')
      await expect(service.execute(target, { kind: 'update', ref: main })).rejects.toMatchObject({ reason: 'git-update-diverged' })
      expect(git(repo, 'rev-parse', 'main')).toBe(before)
    })

    it('fast-forwards the branch checked out, putting uncommitted changes back', async () => {
      pushElsewhere('main', 'remote.txt', 'remote\n')
      writeFileSync(path.join(repo, 'file.txt'), 'unsaved\n'); writeFileSync(path.join(repo, 'new.txt'), 'untracked\n')
      expect(await service.execute(target, { kind: 'update', ref: main })).toMatchObject({ state: 'done', incoming: 1, stash: 'restored' })
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'origin/main'))
      expect(git(repo, 'diff', '--name-only')).toBe('file.txt')
      expect(git(repo, 'ls-files', '--others', '--exclude-standard')).toBe('new.txt')
      expect(git(repo, 'stash', 'list')).toBe('')
      expect(await service.execute(target, { kind: 'update', ref: main })).toMatchObject({ state: 'done', incoming: 0 })
    })

    it('asks how to take in a diverged upstream, then merges or rebases', async () => {
      pushElsewhere('main', 'remote.txt', 'remote\n')
      commit('local.txt', 'local\n')
      await expect(service.execute(target, { kind: 'update', ref: main })).rejects.toMatchObject({ reason: 'git-update-diverged' })
      git(repo, 'branch', 'saved')
      expect(await service.execute(target, { kind: 'update', ref: main, method: 'merge' })).toMatchObject({ state: 'done', incoming: 1 })
      expect(git(repo, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2)
      expect(git(repo, 'log', '-1', '--format=%s')).toBe("Merge remote-tracking branch 'origin/main'")
      git(repo, 'reset', '-q', '--hard', 'saved')
      expect(await service.execute(target, { kind: 'update', ref: main, method: 'rebase' })).toMatchObject({ state: 'done', incoming: 1 })
      expect(git(repo, 'log', '--format=%s', '-3').split('\n')).toEqual(['local.txt', 'remote remote.txt', 'initial'])
    })

    it('stops a rebase on conflicts, carries it on once resolved, and only then puts the stash back', async () => withEditors('false', async () => {
      pushElsewhere('main', 'file.txt', 'remote\n')
      writeFileSync(path.join(repo, 'tracked.txt'), 'saved\n'); git(repo, 'add', '--', 'tracked.txt')
      commit('file.txt', 'local\n', 'local commit\n\nKeep this body through update.')
      const message = git(repo, 'show', '-s', '--format=%B', 'HEAD')
      writeFileSync(path.join(repo, 'tracked.txt'), 'unsaved tracked change\n')
      writeFileSync(path.join(repo, 'notes.txt'), 'unsaved\n')
      expect(await service.execute(target, { kind: 'update', ref: main, method: 'rebase' })).toMatchObject({ state: 'conflicts' })
      expect(git(repo, 'ls-files', '--others', '--exclude-standard')).toBe('')
      const stopped = await service.status(target)
      expect(stopped).toMatchObject({ operation: 'other', rebase: true, conflicts: ['file.txt'] })
      await expect(service.execute(target, { kind: 'fetch' })).rejects.toMatchObject({ reason: 'git-in-progress' })
      writeFileSync(path.join(repo, 'file.txt'), 'both\n')
      await service.execute(target, { kind: 'resolve', file: 'file.txt' })
      expect(await service.execute(target, { kind: 'continue' })).toMatchObject({ state: 'done', stash: 'restored' })
      expect(git(repo, 'branch', '--show-current')).toBe('main')
      expect(git(repo, 'log', '--format=%s', '-2').split('\n')).toEqual(['local commit', 'remote file.txt'])
      expect(git(repo, 'show', '-s', '--format=%B', 'HEAD')).toBe(message)
      expect(readFileSync(path.join(repo, 'tracked.txt'), 'utf8').trim()).toBe('unsaved tracked change')
      expect(git(repo, 'diff', '--name-only')).toBe('tracked.txt')
      expect(git(repo, 'ls-files', '--others', '--exclude-standard')).toBe('notes.txt')
      expect(readFileSync(path.join(repo, 'notes.txt'), 'utf8').trim()).toBe('unsaved')
      expect(git(repo, 'stash', 'list')).toBe('')
      expect(git(repo, 'status', '--porcelain')).toBe('M tracked.txt\n?? notes.txt')
    }))

    it('aborts a stopped rebase back to where the branch was, with its changes', async () => {
      pushElsewhere('main', 'file.txt', 'remote\n')
      const local = commit('file.txt', 'local\n')
      writeFileSync(path.join(repo, 'notes.txt'), 'unsaved\n')
      await service.execute(target, { kind: 'update', ref: main, method: 'rebase' })
      expect(await service.execute(target, { kind: 'abort' })).toMatchObject({ state: 'done', stash: 'restored' })
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(local)
      expect(git(repo, 'status', '--porcelain')).toBe('?? notes.txt')
    })

    it('refuses a branch with no upstream', async () => {
      git(repo, 'branch', 'loose')
      await expect(service.execute(target, { kind: 'update', ref: 'refs/heads/loose' })).rejects.toMatchObject({ reason: 'git-no-upstream' })
    })
  })

  describe('push', () => {
    const upstreamOf = (branch: string) => git(repo, 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`)

    it('lists what a first push sends, and makes the new remote branch its upstream', async () => {
      git(repo, 'switch', '-q', '-c', 'feature')
      commit('a.txt', 'a\n', 'first'); commit('b.txt', 'b\n', 'second')
      const outgoing = await service.outgoing(target, 'origin', 'feature')
      expect(outgoing).toMatchObject({ total: 2, isNew: true })
      expect(outgoing.commits.map((entry) => entry.subject)).toEqual(['second', 'first'])
      expect(await service.execute(target, { kind: 'push', remote: 'origin', name: 'feature', from: 'feature' })).toMatchObject({ state: 'done', upstream: 'origin/feature' })
      expect(upstreamOf('feature')).toBe('origin/feature')
      expect(await service.outgoing(target, 'origin', 'feature')).toMatchObject({ total: 0, isNew: false })
    })

    it('refuses a one-click push when the upstream has another name, and keeps the upstream on a push named elsewhere', async () => {
      git(repo, 'switch', '-q', '-c', 'feature', '--track', 'origin/main')
      commit('a.txt', 'a\n', 'feature work')
      await expect(service.execute(target, { kind: 'push' })).rejects.toMatchObject({ reason: 'git-push-name-mismatch' })
      writeFileSync(path.join(repo, 'b.txt'), 'b\n')
      await expect(service.execute(target, { kind: 'commit', message: 'more', push: true })).rejects.toMatchObject({ reason: 'git-push-after-commit-failed' })
      expect(git(remote, 'log', '-1', '--format=%s', 'main')).toBe('initial')
      expect((await service.outgoing(target, 'origin', 'main')).total).toBe(2)
      await service.execute(target, { kind: 'push', remote: 'origin', name: 'shared', from: 'feature' })
      expect(git(remote, 'log', '-1', '--format=%s', 'shared')).toBe('more')
      expect(upstreamOf('feature')).toBe('origin/main')
    })

    it('refuses a push from a dialog that saw another branch', async () => {
      git(repo, 'switch', '-q', '-c', 'feature')
      await expect(service.execute(target, { kind: 'push', remote: 'origin', name: 'main', from: 'main' })).rejects.toMatchObject({ reason: 'git-branch-changed' })
    })

    it('tells a push the remote rejected for commits the branch lacks from other failures', async () => {
      const other = path.join(root, 'other')
      git(root, 'clone', '-q', remote, other)
      git(other, 'config', 'user.name', 'Other'); git(other, 'config', 'user.email', 'other@example.com')
      writeFileSync(path.join(other, 'remote.txt'), 'remote\n'); git(other, 'add', '--', 'remote.txt'); git(other, 'commit', '-q', '-m', 'remote'); git(other, 'push', '-q', 'origin', 'main')
      commit('local.txt', 'local\n')
      await expect(service.execute(target, { kind: 'push', remote: 'origin', name: 'main', from: 'main' })).rejects.toMatchObject({ reason: 'git-push-rejected' })
    })

    it('force-pushes an amended commit, but not over one pushed since the last fetch', async () => {
      commit('local.txt', 'local\n', 'local'); git(repo, 'push', '-q', 'origin', 'main')
      await service.execute(target, { kind: 'commit', message: 'local, reworded', push: false, amend: true })
      await expect(service.execute(target, { kind: 'push', remote: 'origin', name: 'main', from: 'main' })).rejects.toMatchObject({ reason: 'git-push-rejected' })
      await service.execute(target, { kind: 'push', remote: 'origin', name: 'main', from: 'main', force: true })
      expect(git(remote, 'log', '-1', '--format=%s', 'main')).toBe('local, reworded')

      const other = path.join(root, 'other')
      git(root, 'clone', '-q', remote, other)
      git(other, 'config', 'user.name', 'Other'); git(other, 'config', 'user.email', 'other@example.com')
      writeFileSync(path.join(other, 'remote.txt'), 'remote\n'); git(other, 'add', '--', 'remote.txt'); git(other, 'commit', '-q', '-m', 'remote'); git(other, 'push', '-q', 'origin', 'main')
      await service.execute(target, { kind: 'commit', message: 'local, again', push: false, amend: true })
      await expect(service.execute(target, { kind: 'push', remote: 'origin', name: 'main', from: 'main', force: true })).rejects.toMatchObject({ reason: 'git-operation-failed' })
      expect(git(remote, 'log', '-1', '--format=%s', 'main')).toBe('remote')
    })

    it('sets a branch to track a remote branch, or none', async () => {
      git(repo, 'switch', '-q', '-c', 'feature')
      git(repo, 'push', '-q', 'origin', 'feature')
      await service.execute(target, { kind: 'track', ref: 'refs/heads/feature', upstream: 'refs/remotes/origin/feature' })
      expect(upstreamOf('feature')).toBe('origin/feature')
      await service.execute(target, { kind: 'track', ref: 'refs/heads/feature', upstream: null })
      expect(() => upstreamOf('feature')).toThrow()
      await expect(service.execute(target, { kind: 'track', ref: 'refs/heads/feature', upstream: 'refs/remotes/origin/missing' })).rejects.toMatchObject({ reason: 'branch-not-found' })
    })
  })
})
