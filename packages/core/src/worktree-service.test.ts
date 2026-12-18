import { execFileSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Task, type PullRequestLink, type PullRequestStatus, type TaskStatus } from '@antumi/protocol'
import { WorktreeService, type WorktreeTasks } from './worktree-service'
import { deleteProvenWorktreeBranch } from './worktree-branch-clean'
import { WorktreeRoots } from './worktree-roots'

describe('WorktreeService', () => {
  let dir: string
  let root: string
  let app: string
  let tasks: Task[]
  let released: string[]
  let forgotten: string[]
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
  const id = (prefix: string) => `${prefix.padEnd(8, '0')}-0000-4000-8000-000000000000`
  // A worktree where Antumi lays one out, on a branch or, for planning, at a commit with none.
  const worktree = (prefix: string, { planning = false } = {}) => {
    const at = planning ? path.join(root, id(prefix).slice(0, 8), '.planning', 'app') : path.join(root, id(prefix).slice(0, 8), 'app')
    if (planning) git(app, 'worktree', 'add', '-q', '--detach', at, 'origin/main')
    else git(app, 'worktree', 'add', '-q', '--no-track', '-b', `antumi/${prefix}`, at, 'origin/main')
    return at
  }
  const task = (prefix: string, status: TaskStatus, worktreePath: string | null) => {
    const made = Task.parse({
      id: id(prefix), title: prefix, details: '', status, dependsOn: [], agent: 'claude', sessionId: null, createdAt: 0, updatedAt: 0,
      repos: [{ path: app, worktreePath, branch: worktreePath ? `antumi/${prefix}` : null }]
    })
    tasks.push(made)
    return made
  }
  let busy: Set<string>
  const hooks: WorktreeTasks = {
    list: () => tasks,
    inUse: async () => busy,
    releaseAgent: async (taskId) => {
      released.push(taskId)
    },
    forgetWorktree: (_taskId, worktreePath) => {
      forgotten.push(worktreePath)
    }
  }
  // Each counts its own notices: a count a finished test left running must not land in the next.
  const counted = () => {
    let changes = 0
    return { worktrees: new WorktreeService(root, hooks, () => changes++), changes: () => changes }
  }
  const service = () => counted().worktrees

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-worktrees-'))
    root = path.join(dir, 'worktrees')
    const origin = path.join(dir, 'origin.git')
    git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
    const seed = path.join(dir, 'seed')
    git(dir, 'init', '-q', '-b', 'main', seed)
    git(seed, 'commit', '-q', '--allow-empty', '-m', 'init')
    git(seed, 'push', '-q', origin, 'main')
    app = path.join(dir, 'app')
    git(dir, 'clone', '-q', origin, app)
    tasks = []
    released = []
    forgotten = []
    busy = new Set()
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('finds an external squash after main advances, until the branch changes', async () => {
    const at = worktree('d')
    task('d', 'done', at)
    for (const content of ['first', 'second']) {
      writeFileSync(path.join(at, 'file'), content)
      git(at, 'add', 'file')
      git(at, 'commit', '-qm', content)
    }
    git(app, 'merge', '--squash', 'antumi/d')
    git(app, 'commit', '-qm', 'squash')
    const squash = git(app, 'rev-parse', 'HEAD')
    writeFileSync(path.join(app, 'other'), 'later')
    git(app, 'add', 'other')
    git(app, 'commit', '-qm', 'advance main')
    git(app, 'push', '-q', 'origin', 'main')
    const worktrees = service()
    expect((await worktrees.list())[0]).toMatchObject({
      pullRequest: null, unmerged: { count: 2, into: 'origin/main', matchingCommit: squash }
    })
    writeFileSync(path.join(at, 'file'), 'third')
    git(at, 'commit', '-qam', 'more work')
    expect((await worktrees.list())[0]?.unmerged).toEqual({ count: 3, into: 'origin/main' })
  })

  it('only describes a merged PR for its own repository and head', async () => {
    const at = worktree('d')
    const done = task('d', 'done', at)
    const otherRepo = path.join(dir, 'other')
    const otherAt = path.join(path.dirname(at), 'other')
    git(dir, 'clone', '-q', app, otherRepo)
    git(otherRepo, 'worktree', 'add', '-q', '-b', 'antumi/d', otherAt, 'origin/main')
    done.repos.push({ path: otherRepo, worktreePath: otherAt, branch: 'antumi/d', startRef: null, start: null })
    const headSha = git(at, 'rev-parse', 'HEAD')
    const status: PullRequestStatus = { state: 'merged', headSha, base: 'main', draft: false, title: 'work', mergeable: 'unknown',
      checks: [], reviews: [], comments: [], mergedAt: 1, updatedAt: 1 }
    const merged: PullRequestLink = {
      taskId: done.id, repoPath: app, repo: { host: 'github', owner: 'o', name: 'r' },
      headBranch: 'antumi/d', base: 'main', number: 7, url: 'https://github.com/o/r/pull/7',
      status, problem: null, fetchedAt: 1, refreshing: false
    }
    const open: PullRequestLink = {
      ...merged, repoPath: otherRepo, repo: { host: 'github', owner: 'o', name: 'other' },
      number: 8, url: 'https://github.com/o/other/pull/8',
      status: { ...status, state: 'open', mergedAt: null }
    }
    const worktrees = new WorktreeService(root, hooks, () => {}, undefined, undefined, () => [merged, open])
    const listed = await worktrees.list()
    expect(listed.find((row) => row.path === at)?.pullRequest).toMatchObject({ number: 7, state: 'merged' })
    expect(listed.find((row) => row.path === otherAt)?.pullRequest).toMatchObject({ number: 8, state: 'open' })
    git(at, 'commit', '-q', '--allow-empty', '-m', 'later')
    expect((await worktrees.list()).find((row) => row.path === at)?.pullRequest).toBeNull()
  })

  function completed(prefix: string) {
    const at = worktree(prefix)
    const done = task(prefix, 'done', at)
    const member = done.repos[0]!
    member.start = { ref: 'origin/main', commit: git(at, 'rev-parse', 'HEAD'), note: null, at: 0 }
    return { at, done, member }
  }

  const hasBranch = (prefix: string) => git(app, 'branch', '--list', `antumi/${prefix}`) !== ''

  it('only deletes local task branches when opted in and proven against their recorded base', async () => {
    const keep = completed('aa').at
    const gone = completed('bb').at
    git(app, 'update-ref', 'refs/remotes/origin/antumi/bb', 'HEAD')
    const worktrees = service()
    expect(await worktrees.clean([keep])).toEqual([{ path: keep, removed: true, reason: null }])
    expect(hasBranch('aa')).toBe(true)
    expect(await worktrees.clean([gone], true)).toMatchObject([
      { removed: true, branch: { name: 'antumi/bb', deleted: true, base: 'origin/main' } }
    ])
    expect(hasBranch('bb')).toBe(false)
    expect(git(app, 'rev-parse', 'refs/remotes/origin/antumi/bb')).toBe(git(app, 'rev-parse', 'HEAD'))
  })

  it('keeps the branch for an unmerged commit or an unknown base and keeps a dirty checkout', async () => {
    const pending = completed('aa').at
    git(pending, 'commit', '--allow-empty', '-qm', 'unmerged but same tree')
    const missing = completed('bb')
    missing.member.start = null
    const dirty = completed('cc').at
    writeFileSync(path.join(dirty, 'draft'), 'keep this')
    const results = await service().clean([pending, missing.at, dirty], true)
    expect(results).toMatchObject([
      { removed: true, branch: { deleted: false, reason: 'not-merged', base: 'origin/main' } },
      { removed: true, branch: { deleted: false, reason: 'no-base' } },
      { removed: false, reason: 'worktree-dirty' }
    ])
    expect(['aa', 'bb', 'cc'].every(hasBranch)).toBe(true)
    expect(existsSync(path.join(dirty, 'draft'))).toBe(true)
  })

  it('does not substitute an edited start choice or the default branch for a recorded base', async () => {
    const { at, member } = completed('aa')
    git(at, 'commit', '--allow-empty', '-qm', 'unmerged on release')
    git(app, 'branch', 'release', 'HEAD')
    git(app, 'merge', '--ff-only', 'antumi/aa')
    git(app, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    member.start = { ref: 'release', commit: git(app, 'rev-parse', 'release'), note: null, at: 0 }
    member.startRef = 'refs/heads/main'
    expect(await service().clean([at], true)).toMatchObject([
      { removed: true, branch: { deleted: false, reason: 'not-merged', base: 'release' } }
    ])
    expect(hasBranch('aa')).toBe(true)
  })

  it('rechecks ancestry when the base changes after proof', async () => {
    const { at } = completed('aa')
    const old = git(at, 'rev-parse', 'HEAD')
    git(at, 'commit', '--allow-empty', '-qm', 'can be merged')
    const oid = git(at, 'rev-parse', 'HEAD')
    const baseRef = 'refs/heads/release'
    git(app, 'update-ref', baseRef, oid)
    git(app, 'worktree', 'remove', at)
    git(app, 'update-ref', baseRef, old)
    const proof = { ref: 'refs/heads/antumi/aa', oid, base: 'release', baseRef }
    expect(await deleteProvenWorktreeBranch(app, 'antumi/aa', proof, () => null)).toMatchObject({ deleted: false, reason: 'not-merged' })
    expect(hasBranch('aa')).toBe(true)
  })

  it('trusts the exact merged PR head, but not a branch advanced after squash or used by an archive', async () => {
    for (const prefix of ['aa', 'bb', 'cc']) {
      const { at, done } = completed(prefix)
      git(at, 'commit', '--allow-empty', '-qm', 'unmerged by ancestry')
      const headSha = git(at, 'rev-parse', 'HEAD')
      if (prefix === 'bb') git(at, 'commit', '--allow-empty', '-qm', 'later')
      const link: PullRequestLink = {
        taskId: done.id, repoPath: app, repo: { host: 'github', owner: 'o', name: 'r' },
        headBranch: `antumi/${prefix}`, base: 'release', number: 7, url: 'https://github.com/o/r/pull/7',
        status: { state: 'merged', headSha, base: 'release', draft: false, title: 'work', mergeable: 'unknown',
          checks: [], reviews: [], comments: [], mergedAt: 1, updatedAt: 1 },
        problem: null, fetchedAt: 1, refreshing: false
      }
      const worktrees = new WorktreeService(root, hooks, () => {},
        { list: () => [], archivedWorktrees: (_repo, branch) => branch === 'antumi/cc' },
        undefined, (taskId) => taskId === done.id ? [link] : [])
      const result = (await worktrees.clean([at], true))[0]
      expect(result).toMatchObject({ removed: true, branch: prefix === 'aa' ? { deleted: true, base: 'release' }
        : { deleted: false, reason: prefix === 'bb' ? 'not-merged' : 'archived' } })
      expect(hasBranch(prefix)).toBe(prefix !== 'aa')
    }
  })

  it('deletes the branch of a task on a folder inside the repo, and reports nothing for a branch no task owns', async () => {
    const { at, member } = completed('aa')
    member.path = path.join(app, 'sub')
    mkdirSync(member.path)
    const orphan = worktree('bb')
    const [inside, other] = await service().clean([at, orphan], true)
    expect(inside).toMatchObject({ removed: true, branch: { deleted: true, base: 'origin/main' } })
    expect(other).toEqual({ path: orphan, removed: true, reason: null })
    expect(hasBranch('aa')).toBe(false)
    expect(hasBranch('bb')).toBe(true)
  })

  it('keeps a completed branch when a pending task will start from it', async () => {
    const { at, done } = completed('aa')
    const next = task('bb', 'pending', null)
    next.dependsOn = [done.id]
    expect(await service().clean([at], true)).toMatchObject([
      { removed: true, branch: { deleted: false, reason: 'task-dependency' } }
    ])
    expect(hasBranch('aa')).toBe(true)
  })

  it('rechecks other checkouts and requires the checked OID when deleting a ref', async () => {
    const at = completed('aa').at
    const oid = git(at, 'rev-parse', 'HEAD')
    const proof = { ref: 'refs/heads/antumi/aa', oid, base: 'main' }
    expect(await deleteProvenWorktreeBranch(app, 'antumi/aa', proof, () => null)).toMatchObject({ deleted: false, reason: 'checked-out' })
    git(at, 'commit', '--allow-empty', '-qm', 'concurrent')
    const newOid = git(at, 'rev-parse', 'HEAD')
    git(app, 'worktree', 'remove', at)
    expect(await deleteProvenWorktreeBranch(app, 'antumi/aa', proof, () => null)).toMatchObject({ deleted: false, reason: 'branch-changed' })
    expect(git(app, 'rev-parse', proof.ref)).toBe(newOid)
  })

  it('lists every worktree Antumi laid out, with its task and what git says of it', async () => {
    const done = worktree('d')
    git(done, 'commit', '-q', '--allow-empty', '-m', 'work')
    task('d', 'done', done)
    const review = worktree('r')
    writeFileSync(path.join(review, 'new.txt'), 'x')
    task('r', 'review', review)
    const orphan = worktree('e')
    const planning = worktree('p', { planning: true })
    task('p', 'pending', null)
    const alone = worktree('a', { planning: true })
    git(alone, 'commit', '-q', '--allow-empty', '-m', 'only here')
    const locked = worktree('l')
    git(app, 'worktree', 'lock', locked)
    task('l', 'done', locked)
    busy.add(id('l'))

    const listed = new Map((await service().list()).map((each) => [each.path, each]))
    expect([...listed.keys()].sort()).toEqual([done, review, orphan, planning, alone, locked].sort())
    expect(listed.get(done)).toMatchObject({
      repo: realpathSync(app), branch: 'antumi/d', taskId: id('d'), planning: false, changes: 0,
      unmerged: { count: 1, into: 'origin/main' }, alone: false, locked: false, size: null
    })
    expect(listed.get(review)).toMatchObject({ taskId: id('r'), changes: 1, unmerged: { count: 0, into: 'origin/main' } })
    expect(listed.get(orphan)).toMatchObject({ taskId: null, branch: 'antumi/e', changes: 0 })
    expect(listed.get(planning)).toMatchObject({ taskId: id('p'), planning: true, branch: null, alone: false })
    expect(listed.get(alone)).toMatchObject({ taskId: null, planning: true, alone: true })
    expect(listed.get(locked)).toMatchObject({ locked: true, inUse: true })
    expect(listed.get(done)?.inUse).toBe(false)
  })

  it('counts sizes in the background and says when they are in', async () => {
    const done = worktree('d')
    writeFileSync(path.join(done, 'big.bin'), Buffer.alloc(64 * 1024))
    const { worktrees, changes } = counted()
    expect((await worktrees.list())[0]?.size).toBeNull()
    await expect.poll(changes).toBe(1)
    expect((await worktrees.list())[0]?.size).toBeGreaterThanOrEqual(64 * 1024)
    // Nothing was stale, so no second count, and no second word.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(changes()).toBe(1)
  })

  it('excludes external hardlinks and symlinks from size, while counting internal hardlinks once', async () => {
    const done = worktree('d')
    const store = path.join(dir, 'pnpm-store')
    mkdirSync(store)
    const external = path.join(store, 'shared.bin')
    writeFileSync(external, Buffer.alloc(256 * 1024))
    // External hardlink (like pnpm's store): deleting the worktree frees none of it.
    mkdirSync(path.join(done, 'node_modules', 'pkg'), { recursive: true })
    linkSync(external, path.join(done, 'node_modules', 'pkg', 'shared.bin'))
    // Symlink / junction to an external folder: never followed or counted.
    symlinkSync(store, path.join(done, 'node_modules', 'linked-store'), process.platform === 'win32' ? 'junction' : 'dir')
    try {
      symlinkSync(external, path.join(done, 'linked-file.bin'), 'file')
    } catch {
      // File symlinks on Windows require Developer Mode or elevated privileges.
    }
    // Internal hardlink (both links live in this worktree): counted once, not dropped and not doubled.
    const internal = path.join(done, 'only-here.bin')
    writeFileSync(internal, Buffer.alloc(64 * 1024))
    linkSync(internal, path.join(done, 'only-here-copy.bin'))
    // Regular exclusive file and an empty directory.
    writeFileSync(path.join(done, 'own.bin'), Buffer.alloc(16 * 1024))
    mkdirSync(path.join(done, 'empty'))

    const { worktrees, changes } = counted()
    await worktrees.list()
    await expect.poll(changes).toBe(1)
    const size = (await worktrees.list())[0]?.size ?? 0
    expect(size).toBeGreaterThanOrEqual(80 * 1024)
    expect(size).toBeLessThan(128 * 1024)
  })

  it('cleans what loses nothing, keeping branches, and says why it kept the rest', async () => {
    const done = worktree('d')
    git(done, 'commit', '-q', '--allow-empty', '-m', 'work')
    task('d', 'done', done)
    const orphan = worktree('e')
    const dirty = worktree('x')
    writeFileSync(path.join(dirty, 'draft.md'), 'x')
    task('x', 'done', dirty)
    const review = worktree('r')
    task('r', 'review', review)
    const alone = worktree('a', { planning: true })
    git(alone, 'commit', '-q', '--allow-empty', '-m', 'only here')
    const locked = worktree('l')
    git(app, 'worktree', 'lock', locked)
    const outside = path.join(dir, 'app')

    const { worktrees, changes } = counted()
    const results = await worktrees.clean([done, orphan, dirty, review, alone, locked, outside])
    expect(results.map((result) => [result.path, result.removed, result.reason])).toEqual([
      [done, true, null],
      [orphan, true, null],
      [dirty, false, 'worktree-dirty'],
      [review, false, 'task-active'],
      [alone, false, 'worktree-alone'],
      [locked, false, 'worktree-locked'],
      [outside, false, 'worktree-not-found']
    ])
    expect([done, orphan].map(existsSync)).toEqual([false, false])
    expect([dirty, review, alone, locked, outside].map(existsSync)).toEqual([true, true, true, true, true])
    // The task's folder went with its only worktree; the branch and its commit stay.
    expect(existsSync(path.dirname(done))).toBe(false)
    expect(git(app, 'log', '-1', '--format=%s', 'antumi/d')).toBe('work')
    expect(released).toEqual([id('d')])
    expect(forgotten).toEqual([done])
    expect(changes()).toBe(1)
  })

  it('keeps a worktree whose task\'s agent is at work', async () => {
    const done = worktree('d')
    task('d', 'done', done)
    const refusing = new WorktreeService(root, { ...hooks, releaseAgent: async () => Promise.reject(new (await import('./rejection')).Rejection('worktree-in-use')) }, () => {})
    expect(await refusing.clean([done])).toEqual([{ path: done, removed: false, reason: 'worktree-in-use' }])
    expect(existsSync(done)).toBe(true)
  })

  it('keeps a conversation\'s worktree while the conversation is there, and says when its agent is at work', async () => {
    const held = worktree('c')
    const left = worktree('f')
    // An archived one working there too gives way, though it was active since.
    const conversations = [
      { id: id('x'), projectPaths: [realpathSync(held)], archivedAt: 9, updatedAt: 9 },
      { id: id('c'), projectPaths: [realpathSync(held)], chat: { turn: 'running' as const }, updatedAt: 1 }
    ]
    const worktrees = new WorktreeService(root, hooks, () => {}, { list: () => conversations })
    const listed = new Map((await worktrees.list()).map((each) => [each.path, each]))
    expect(listed.get(held)).toMatchObject({ taskId: null, conversationId: id('c'), inUse: true })
    expect(listed.get(left)).toMatchObject({ conversationId: null, inUse: false })
    expect(await worktrees.clean([held, left])).toEqual([
      { path: held, removed: false, reason: 'conversation-open' },
      { path: left, removed: true, reason: null }
    ])
    expect(existsSync(held)).toBe(true)
  })

  it('lists only the asked conversations\' worktrees, and cleans by the paths asked', async () => {
    const mine = worktree('c')
    const other = worktree('o')
    const left = worktree('f')
    const conversations = [
      { id: id('c'), projectPaths: [realpathSync(mine)], updatedAt: 1 },
      { id: id('o'), projectPaths: [realpathSync(other)], updatedAt: 1 }
    ]
    const worktrees = new WorktreeService(root, hooks, () => {}, { list: () => conversations })
    expect((await worktrees.list([id('c')])).map((each) => [each.path, each.conversationId])).toEqual([[mine, id('c')]])
    expect(await worktrees.list([id('x')])).toEqual([])
    expect((await worktrees.list()).map((each) => each.path).sort()).toEqual([mine, other, left].sort())
    // Asked by its real path, through the link a temporary folder goes by on macOS.
    expect(await worktrees.clean([realpathSync(other), left])).toEqual([
      { path: other, removed: false, reason: 'conversation-open' },
      { path: left, removed: true, reason: null }
    ])
    expect([existsSync(mine), existsSync(other)]).toEqual([true, true])
  })

  it('cleans an archived conversation\'s worktree, recording where it stood and what it had out', async () => {
    const archived = worktree('c')
    git(archived, 'commit', '-q', '--allow-empty', '-m', 'work')
    const head = git(archived, 'rev-parse', 'HEAD')
    const real = realpathSync(archived)
    const cleaned: unknown[] = []
    const conversations = [{ id: id('c'), projectPaths: [real], archivedAt: 5, updatedAt: 5 }]
    const worktrees = new WorktreeService(root, hooks, () => {}, { list: () => conversations, worktreeCleaned: (each) => { cleaned.push(each) } })
    expect((await worktrees.list())[0]).toMatchObject({ conversationId: id('c'), conversationArchived: true })
    writeFileSync(path.join(archived, 'draft.txt'), 'x')
    expect(await worktrees.clean([archived])).toEqual([{ path: archived, removed: false, reason: 'worktree-dirty' }])
    rmSync(path.join(archived, 'draft.txt'))
    expect(await worktrees.clean([archived])).toEqual([{ path: archived, removed: true, reason: null }])
    expect(cleaned).toEqual([{ dir: real, repo: realpathSync(app), branch: 'antumi/c', head }])
    expect(git(app, 'rev-parse', 'antumi/c')).toBe(head)
  })

  it('finds what to clean on its own: archived long enough, or left behind, holding nothing at all', async () => {
    const old = worktree('o')
    const recent = worktree('r')
    const open = worktree('a')
    const orphan = worktree('e')
    const kept = worktree('k')
    writeFileSync(path.join(app, '.gitignore'), 'node_modules/\nnotes.md\n')
    git(app, 'add', '.gitignore')
    git(app, 'commit', '-q', '-m', 'ignore')
    for (const each of [old, orphan, kept]) git(each, 'merge', '-q', '--ff-only', 'main')
    // Installed packages come back with setup; a note the user left does not.
    mkdirSync(path.join(orphan, 'node_modules', 'x'), { recursive: true })
    writeFileSync(path.join(kept, 'notes.md'), 'mine')
    const conversations = [
      { id: id('o'), projectPaths: [realpathSync(old)], archivedAt: 100, updatedAt: 100 },
      { id: id('r'), projectPaths: [realpathSync(recent)], archivedAt: 900, updatedAt: 900 },
      { id: id('a'), projectPaths: [realpathSync(open)], archivedAt: null, updatedAt: 1 }
    ]
    // A group chat member the list leaves out still works in the one left behind by its own name.
    let memberArchivedAt: number | null = null
    const all = () => [...conversations, { projectPaths: [realpathSync(kept)], archivedAt: memberArchivedAt }]
    const worktrees = new WorktreeService(root, hooks, () => {}, { list: () => conversations, all })
    expect(await worktrees.idle(500)).toEqual([old])
    expect((await worktrees.idle(Date.now() + 60_000)).sort()).toEqual([old, orphan, recent].sort())
    // Kept for the note even once that member is put away.
    memberArchivedAt = 1
    expect(await worktrees.idle(Date.now() + 60_000)).not.toContain(kept)
  })

  it('keeps a delegated member\'s worktree while its call is open, then lets it go and tells the call only once it is gone', async () => {
    const member = worktree('m')
    let open = true
    const confirmed: string[] = []
    const removed: string[] = []
    // The call records its worktree before the member's conversation exists: attribution needs no conversation.
    const source = { list: () => [], callWorktrees: () => [{ dir: realpathSync(member), id: 'call-m', parentId: id('p'), conversationId: id('m'), open }],
      confirmCallClosed: async (callId: string) => { confirmed.push(callId) }, worktreeRemoved: async (callId: string) => { removed.push(callId) } }
    const worktrees = new WorktreeService(root, hooks, () => {}, source)
    expect((await worktrees.list()).find((each) => each.path === member)).toMatchObject({ conversationId: id('m'), agentCall: { id: 'call-m', parentId: id('p'), open: true }, inUse: true })
    expect(await worktrees.clean([member])).toEqual([{ path: member, removed: false, reason: 'delegation-open' }])
    open = false
    expect((await worktrees.list()).find((each) => each.path === member)).toMatchObject({ agentCall: { open: false }, inUse: false })
    // A removal that fails leaves the call believing its worktree is still there, as it is.
    const { Rejection } = await import('./rejection')
    worktrees.setGitRemoval(async () => { throw new Rejection('git-busy') })
    expect(await worktrees.clean([member])).toEqual([{ path: member, removed: false, reason: 'git-busy' }])
    expect(confirmed).toEqual(['call-m'])
    expect(removed).toEqual([])
    expect(existsSync(member)).toBe(true)
    worktrees.setGitRemoval((_dirs, run) => run())
    expect(await worktrees.clean([member])).toEqual([{ path: member, removed: true, reason: null }])
    expect(removed).toEqual(['call-m'])
    expect(existsSync(member)).toBe(false)
    expect(git(app, 'branch', '--list', 'antumi/m')).toContain('antumi/m')
  })

  it('lists, cleans and finds idle the worktrees of every root, leaving each root and a worktree of the user\'s own', async () => {
    const before = worktree('d')
    task('d', 'done', before)
    const picked = path.join(dir, 'picked')
    const unmounted = path.join(dir, 'unmounted')
    let current = picked
    const roots = new WorktreeRoots(root, { picked: () => current })
    mkdirSync(picked)
    // Remembered once laid out under, as the setting moves on.
    await roots.forId(id('c'))
    const after = path.join(picked, id('c').slice(0, 8), 'app')
    git(app, 'worktree', 'add', '-q', '--no-track', '-b', 'antumi/c', after, 'origin/main')
    const mine = path.join(picked, 'mine', 'app')
    git(app, 'worktree', 'add', '-q', '-b', 'mine', mine, 'origin/main')
    current = unmounted

    const worktrees = new WorktreeService(roots, hooks, () => {})
    expect((await worktrees.list()).map((each) => each.path).sort()).toEqual([before, after].sort())
    expect(await worktrees.idle(Date.now() + 60_000)).toEqual([after])
    expect((await worktrees.clean([after, before, mine])).map((result) => [result.path, result.removed, result.reason])).toEqual([
      [after, true, null], [before, true, null], [mine, false, 'worktree-not-found']
    ])
    expect([path.dirname(after), path.dirname(before)].map(existsSync)).toEqual([false, false])
    expect([picked, root, mine].map(existsSync)).toEqual([true, true, true])
    expect(existsSync(unmounted)).toBe(false)
  })
})
