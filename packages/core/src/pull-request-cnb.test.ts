import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Task } from '@antumi/protocol'
import { GitFavoriteStore } from './git-favorite-store'
import { GitService } from './git-service'
import { GitHubClient } from './github-client'
import { CnbClient } from './cnb-client'
import { PullRequestService, type PullRequestChat } from './pull-request-service'
import { PullRequestStore } from './pull-request-store'
import { TaskStore } from './task-store'

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ORIGIN = 'https://cnb.internal/cnb'
const URL_AS_CONFIGURED = `${ORIGIN}/team/sub/app.git`
const PROJECT = '/api/team/sub/app'
type Call = { url: string; path: string; method: string; token: string; body: unknown }

// Real Git worktrees and pushes, with only the CNB HTTP API mocked.
describe('PullRequestService on CNB', () => {
  let root: string
  let repo: string
  let worktree: string
  let remote: string
  let tasks: TaskStore
  let favorites: GitFavoriteStore
  let store: PullRequestStore
  let task: Task
  let calls: Call[]
  let head: string
  let state: 'open' | 'merged'
  let service: PullRequestService
  let chat: { [K in keyof PullRequestChat]: ReturnType<typeof vi.fn<PullRequestChat[K]>> }

  const pr = () => ({
    number: '3', state: state === 'merged' ? 'closed' : 'open', is_merged: state === 'merged', is_wip: false, title: 'Add CNB PRs',
    head: { ref: 'refs/heads/antumi/abc', sha: head, repo: { path: 'team/sub/app' } },
    base: { ref: 'refs/heads/main', sha: 'b'.repeat(40) }, mergeable_state: 'mergeable',
    closed_at: state === 'merged' ? '2026-12-08T00:00:00Z' : undefined
  })

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-cnb-pr-')))
    repo = path.join(root, 'repo'); remote = path.join(root, 'origin.git'); worktree = path.join(root, 'wt')
    git(root, 'init', '-q', '--bare', '-b', 'main', remote)
    git(root, 'init', '-q', '-b', 'main', repo)
    git(repo, 'config', 'user.name', 'T'); git(repo, 'config', 'user.email', 't@example.com')
    git(repo, 'remote', 'add', 'origin', URL_AS_CONFIGURED)
    git(repo, 'config', `url.${remote}.insteadOf`, URL_AS_CONFIGURED)
    writeFileSync(path.join(repo, 'base.txt'), 'base\n'); git(repo, 'add', '--', 'base.txt'); git(repo, 'commit', '-q', '-m', 'initial')
    const start = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'push', '-q', '-u', 'origin', 'main')
    git(repo, 'worktree', 'add', '-q', '-b', 'antumi/abc', worktree)
    git(worktree, 'config', 'user.name', 'T'); git(worktree, 'config', 'user.email', 't@example.com')
    writeFileSync(path.join(worktree, 'work.txt'), 'work\n'); git(worktree, 'add', '--', 'work.txt'); git(worktree, 'commit', '-q', '-m', 'do the work')
    head = git(worktree, 'rev-parse', 'HEAD')
    state = 'open'
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    favorites = new GitFavoriteStore(database)
    store = new PullRequestStore(database)
    task = Task.parse({ ...tasks.create('Add CNB PRs'), status: 'review', conversationId: 'c1', repos: [{ path: repo, worktreePath: worktree, branch: 'antumi/abc', startRef: 'refs/remotes/origin/main', start: { ref: 'origin/main', commit: start, note: null, at: 0 } }], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 })
    const taskService = { get: (id: string) => { if (id !== task.id) throw new Error('task missing'); return task } }
    const gitService = new GitService({ ...taskService, list: () => [task], isLaunching: () => false }, { get: () => { throw new Error('no conversation') }, listAll: () => [], recordGitChange: () => {}, isGitPending: () => false }, favorites)
    calls = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      const call = { url: url.href, path: url.pathname + url.search, method: init?.method ?? 'GET', token: new Headers(init?.headers).get('authorization') ?? '', body: init?.body ? JSON.parse(String(init.body)) : undefined }
      calls.push(call)
      const at = (suffix: string) => call.path.startsWith(`${PROJECT}${suffix}`)
      if (call.path === PROJECT) return Response.json({ access: 'Developer' })
      if (at('/-/git/head')) return Response.json({ name: 'main' })
      if (at('/-/pulls?')) return Response.json(calls.some((each) => each.method === 'POST') ? [pr()] : [])
      if (call.method === 'POST' && at('/-/pulls')) return Response.json(pr(), { status: 201 })
      if (at('/-/pulls/3/reviews?')) return Response.json([{ id: 'r1', author: { username: 'bob' }, state: 'changes_requested', body: 'Rename', created_at: '2026-12-08T00:00:00Z' }])
      if (at('/-/pulls/3/reviews/r1/comments?')) return Response.json([{ id: 'n1', author: { username: 'bob' }, body: 'Rename this file', path: 'work.txt', end_line: 1, created_at: '2026-12-08T00:00:00Z' }])
      if (at('/-/pulls/3/comments?')) return Response.json([])
      if (at('/-/pulls/3')) return Response.json(pr())
      if (at('/-/git/commit-statuses/')) return Response.json([{ context: 'test', state: 'failure', target_url: `${ORIGIN}/team/sub/app/-/build/1`, updated_at: '2026-12-08T00:05:00Z' }])
      return Response.json({ message: '404 Not found' }, { status: 404 })
    }
    const sources = { credentialsFor: (id: string) => (id === 'cnb' ? [{ instance: 'work', credential: { kind: 'token', payload: { token: 'cnb-secret', baseUrl: ORIGIN, apiBaseUrl: 'https://api.cnb.internal/api' } } }] : []), instanceSettings: () => ({ baseUrl: ORIGIN, apiBaseUrl: 'https://api.cnb.internal/api' }) }
    const github = new GitHubClient({ credentialsFor: () => [] }, { ghAccounts: async () => [], fetch: async () => { throw new Error('GitHub asked') } })
    chat = { turnOver: vi.fn(() => true), resumeChat: vi.fn(async () => {}), send: vi.fn(async () => {}), putText: vi.fn(async () => '/tmp/file') }
    service = new PullRequestService(taskService, gitService, store, github, { cnb: new CnbClient(sources, { fetch }), chat })
  })
  afterEach(() => { store.close(); favorites.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })

  it('checks, pushes, opens, follows reviews and checks, hands feedback back, and tracks a merge on CNB', async () => {
    expect((await service.check(task.id))[0]).toMatchObject({ repo: { host: 'cnb', owner: 'team/sub', name: 'app', origin: ORIGIN }, headBranch: 'antumi/abc', base: 'main', needsPush: true, blocker: null })
    const link = await service.create({ taskId: task.id, repoPath: repo, base: 'main', title: 'Add CNB PRs', body: 'Why.', draft: false, from: 'antumi/abc' })
    expect(git(remote, 'rev-parse', 'refs/heads/antumi/abc')).toBe(head)
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({ path: `${PROJECT}/-/pulls`, body: { head: 'antumi/abc', base: 'main', title: 'Add CNB PRs', body: 'Why.', head_repo: 'team/sub/app' } })
    expect(link).toMatchObject({ number: 3, url: `${ORIGIN}/team/sub/app/-/pulls/3`, repo: { host: 'cnb' } })
    const [fresh] = await service.refresh(task.id, repo, true)
    expect(fresh?.problem).toBeNull()
    expect(fresh?.status).toMatchObject({ state: 'open', headSha: head, checks: [{ id: 'test', state: 'failure' }], reviews: [{ id: 'review:r1', state: 'changes_requested' }], comments: [{ id: 'comment:n1', path: 'work.txt', line: 1 }] })
    await service.handoff(task.id, repo, 'checks', ['test'])
    expect(chat.send.mock.calls[0]?.[1]).toContain('PR #3')
    expect(chat.send.mock.calls[0]?.[1]).toContain(`${ORIGIN}/team/sub/app/-/build/1`)
    await service.handoff(task.id, repo, 'reviews', ['review:r1'])
    expect(chat.send.mock.calls[1]?.[1]).toContain('在 CNB 上回复')
    expect(chat.send.mock.calls[1]?.[1]).not.toContain('GitHub')
    await expect(service.merge(task.id, repo, 'squash', head)).rejects.toMatchObject({ reason: 'pull-request-merge-method' })
    state = 'merged'
    const [merged] = await service.refresh(task.id, repo, true)
    expect(merged?.status?.state).toBe('merged')
    expect(calls.every((call) => call.url.startsWith('https://api.cnb.internal/api/') && call.token === 'Bearer cnb-secret')).toBe(true)
  })

  it('rejects a draft before pushing or creating anything', async () => {
    await expect(service.create({ taskId: task.id, repoPath: repo, base: 'main', title: 'T', body: '', draft: true, from: 'antumi/abc' })).rejects.toMatchObject({ reason: 'pull-request-draft-unsupported' })
    expect(git(remote, 'branch', '--list', 'antumi/abc')).toBe('')
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('finds a PR opened elsewhere for the branch', async () => {
    calls.push({ url: '', path: '', method: 'POST', token: '', body: null })
    const [eligibility] = await service.check(task.id)
    expect(eligibility).toMatchObject({ blocker: 'existing-pr', existing: { number: 3, repo: { host: 'cnb', origin: ORIGIN } } })
  })

  it('refuses a client that does not read CNB before pushing anything', async () => {
    await expect(service.create({ taskId: task.id, repoPath: repo, base: 'main', title: 'T', body: '', draft: false, from: 'antumi/abc' }, { hosts: ['github'] })).rejects.toMatchObject({ reason: 'pull-request-not-github' })
    expect(git(remote, 'branch', '--list', 'antumi/abc')).toBe('')
  })

  it('is on no host without a CNB client, as before', async () => {
    const bare = new PullRequestService({ get: () => task }, { status: async () => { throw new Error('unused') }, execute: async () => { throw new Error('unused') } }, store, new GitHubClient({ credentialsFor: () => [] }, { ghAccounts: async () => [], fetch: async () => { throw new Error('offline') } }))
    expect((await bare.check(task.id))[0]).toMatchObject({ blocker: 'not-github', repo: null })
  })
})
