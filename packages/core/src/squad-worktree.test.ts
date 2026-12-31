import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Task } from '@antumi/protocol'
import { integrateSquadWork, prepareSquadWorktree, resolveSquadScope, scopeInWorktree, type SquadWorktree } from './squad-worktree'

const git = (dir: string, ...args: string[]) => execFileSync('git', ['--no-optional-locks', '-C', dir, ...args], { encoding: 'utf8' }).trim()
const commit = (dir: string, message: string) => {
  git(dir, 'add', '-A')
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message)
}

describe('squad scope resolution', () => {
  let root: string | null = null
  afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = null })
  function fixture() {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-scope-')))
    const harbor = path.join(root, 'harbor')
    const ui = path.join(root, 'harbor-ui')
    const docs = path.join(root, 'docs')
    for (const dir of [harbor, ui, docs, path.join(harbor, 'src'), path.join(ui, 'src')]) mkdirSync(dir, { recursive: true })
    const task = {
      id: '00000000-0000-4000-8000-000000000001',
      repos: [
        { path: harbor, worktreePath: harbor, branch: 'antumi/task', reference: false },
        { path: ui, worktreePath: ui, branch: 'antumi/task', reference: false },
        { path: docs, worktreePath: null, branch: null, reference: true }
      ]
    } as unknown as Task
    return { root, harbor, ui, docs, task }
  }

  it('reads repo-prefixed paths for a multi-repo task, and a plain relative path from the first repo', async () => {
    const { harbor, ui, task } = fixture()
    expect(await resolveSquadScope(['harbor/src/a.ts', 'harbor-ui/src/b.ts'], task)).toEqual([path.join(harbor, 'src/a.ts'), path.join(ui, 'src/b.ts')])
    expect(await resolveSquadScope(['src/a.ts'], task)).toEqual([path.join(harbor, 'src/a.ts')])
    expect(await resolveSquadScope(['harbor'], task)).toEqual([harbor])
  })

  it('refuses escaping, reference and empty scopes', async () => {
    const { root, docs, task } = fixture()
    await expect(resolveSquadScope([], task)).rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(resolveSquadScope(['harbor/../outside'], task)).rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(resolveSquadScope([root], task)).rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(resolveSquadScope([path.join(docs, 'readme.md')], task)).rejects.toMatchObject({ reason: 'invalid-params' })
  })

  it('translates a task-worktree scope into the member worktree paths that its prompt and check use', () => {
    const { harbor, ui } = fixture()
    const worktree: SquadWorktree = {
      branch: 'antumi/work',
      repos: [
        { path: harbor, source: harbor, dir: path.join(harbor, 'private'), base: 'a'.repeat(40) },
        { path: ui, source: ui, dir: path.join(ui, 'private'), base: 'b'.repeat(40) }
      ]
    }
    expect(scopeInWorktree([path.join(harbor, 'src/a.ts'), path.join(ui, 'src')], worktree))
      .toEqual([path.join(harbor, 'private/src/a.ts'), path.join(ui, 'private/src')])
  })

  it('discovers nested Git repositories below a non-Git workspace root and integrates their scoped work', async () => {
    const { root } = fixture()
    const workspace = path.join(root, 'workspace')
    const harbor = path.join(workspace, 'harbor')
    const ui = path.join(workspace, 'harbor-ui')
    for (const repo of [harbor, ui]) {
      mkdirSync(path.join(repo, 'src'), { recursive: true })
      writeFileSync(path.join(repo, 'src', 'base.txt'), 'base\n')
      git(repo, 'init', '-q', '-b', 'main')
      commit(repo, 'base')
    }
    writeFileSync(path.join(workspace, 'notes.txt'), 'not a repository\n')
    const task = { id: '00000000-0000-4000-8000-000000000006', repos: [{ path: workspace, worktreePath: null, branch: null, reference: false }] } as unknown as Task
    const scope = await resolveSquadScope(['harbor/src/a.txt', 'harbor-ui/src/b.txt'], task)
    const worktree = await prepareSquadWorktree(task, '00000000-0000-4000-8000-000000000007', path.join(root, 'worktrees', 'umbrella'))
    expect(worktree.repos.map((repo) => repo.path)).toEqual([harbor, ui])
    expect(worktree.repos.map((repo) => repo.source)).toEqual([harbor, ui])
    expect(new Set(worktree.repos.map((repo) => repo.dir)).size).toBe(2)
    expect(scopeInWorktree(scope, worktree)).toEqual([
      path.join(worktree.repos[0]!.dir, 'src', 'a.txt'), path.join(worktree.repos[1]!.dir, 'src', 'b.txt')
    ])
    expect(scopeInWorktree([workspace], worktree)).toEqual(worktree.repos.map((repo) => repo.dir))
    writeFileSync(path.join(worktree.repos[0]!.dir, 'src', 'a.txt'), 'from A\n')
    commit(worktree.repos[0]!.dir, 'from A')
    writeFileSync(path.join(worktree.repos[1]!.dir, 'src', 'b.txt'), 'from B\n')
    commit(worktree.repos[1]!.dir, 'from B')
    expect(await integrateSquadWork({ scope, worktree })).toMatchObject({ ok: true })
    expect(readFileSync(path.join(harbor, 'src', 'a.txt'), 'utf8')).toBe('from A\n')
    expect(readFileSync(path.join(ui, 'src', 'b.txt'), 'utf8')).toBe('from B\n')
  })

  it('stops an integration rebase conflict without touching the task branch and keeps the worker branch', async () => {
    const { root } = fixture()
    const repo = path.join(root, 'conflict')
    mkdirSync(repo)
    writeFileSync(path.join(repo, 'a.txt'), 'base\n')
    git(repo, 'init', '-q', '-b', 'main')
    commit(repo, 'base')
    const task = { id: '00000000-0000-4000-8000-000000000002', repos: [{ path: repo, worktreePath: repo, branch: 'main', reference: false }] } as unknown as Task
    const worktree = await prepareSquadWorktree(task, '00000000-0000-4000-8000-000000000003', path.join(root, 'worktrees'))
    const dir = worktree.repos[0]!.dir
    writeFileSync(path.join(dir, 'a.txt'), 'worker\n')
    commit(dir, 'worker change')
    writeFileSync(path.join(repo, 'a.txt'), 'main\n')
    commit(repo, 'main moved')
    const taskHead = git(repo, 'rev-parse', 'HEAD')
    const workerHead = git(dir, 'rev-parse', 'HEAD')
    const result = await integrateSquadWork({ scope: [path.join(repo, 'a.txt')], worktree })
    expect(result).toMatchObject({ ok: false })
    expect(result.ok ? '' : result.detail).toContain('合并冲突')
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(taskHead)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(workerHead)
    expect(readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('worker\n')
  })

  it('re-runs the pending post-merge check after a restart and rolls back using the saved heads', async () => {
    const { root } = fixture()
    const repo = path.join(root, 'resume')
    mkdirSync(repo)
    writeFileSync(path.join(repo, 'a.txt'), 'base\n')
    git(repo, 'init', '-q', '-b', 'main')
    commit(repo, 'base')
    const task = { id: '00000000-0000-4000-8000-000000000004', repos: [{ path: repo, worktreePath: repo, branch: 'main', reference: false }] } as unknown as Task
    const worktree = await prepareSquadWorktree(task, '00000000-0000-4000-8000-000000000005', path.join(root, 'worktrees'))
    const dir = worktree.repos[0]!.dir
    writeFileSync(path.join(dir, 'a.txt'), 'worker\n')
    commit(dir, 'worker change')
    const scope = [path.join(repo, 'a.txt')]
    let saved: Record<string, string> = {}
    expect(await integrateSquadWork({ scope, worktree }, async () => [], (before) => { saved = before })).toMatchObject({ ok: true })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(dir, 'rev-parse', 'HEAD'))
    const restarted = await integrateSquadWork({ scope, worktree, merge: { state: 'pending', before: saved } }, async () => ['check failed after restart'])
    expect(restarted).toMatchObject({ ok: false })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(saved[repo])
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('base\n')
    expect(git(dir, 'rev-parse', 'HEAD')).not.toBe(saved[repo])
  })
})
