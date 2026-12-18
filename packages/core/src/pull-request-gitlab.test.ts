import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Task } from '@antumi/protocol'
import { GitFavoriteStore } from './git-favorite-store'
import { GitService } from './git-service'
import { GitHubClient } from './github-client'
import { GitLabClient } from './gitlab-client'
import { PullRequestService, type PullRequestChat } from './pull-request-service'
import { PullRequestStore } from './pull-request-store'
import { TaskStore } from './task-store'

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ORIGIN = 'https://git.example.com/gitlab'
const URL_AS_CONFIGURED = `${ORIGIN}/team/sub/app.git`
const PROJECT = '/gitlab/api/v4/projects/team%2Fsub%2Fapp'
type Call = { url: string; path: string; method: string; token: string; body: unknown }

// A task on a self-hosted GitLab goes the whole way GitHub's do: checked, opened after a push,
// followed with its pipeline, approvals and threads, handed back and merged.
describe('PullRequestService on GitLab', () => {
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
  let state: 'opened' | 'merged'
  let service: PullRequestService
  let chat: { [K in keyof PullRequestChat]: ReturnType<typeof vi.fn<PullRequestChat[K]>> }

  const mr = () => ({
    iid: 3, project_id: 9, source_project_id: 9, web_url: `${ORIGIN}/team/sub/app/-/merge_requests/3`, state, draft: false, title: 'Add MRs',
    sha: head, source_branch: 'antumi/abc', target_branch: 'main', has_conflicts: false, detailed_merge_status: 'mergeable',
    merged_at: state === 'merged' ? '2026-11-08T00:00:00Z' : null, updated_at: '2026-11-07T10:00:00Z', head_pipeline: { id: 50 }
  })

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-gitlab-mr-')))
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
    state = 'opened'
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    favorites = new GitFavoriteStore(database)
    store = new PullRequestStore(database)
    task = Task.parse({ ...tasks.create('Add MRs'), status: 'review', conversationId: 'c1', repos: [{ path: repo, worktreePath: worktree, branch: 'antumi/abc', startRef: 'refs/remotes/origin/main', start: { ref: 'origin/main', commit: start, note: null, at: 0 } }], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 })
    const taskService = { get: (id: string) => { if (id !== task.id) throw new Error('task missing'); return task } }
    const gitService = new GitService({ ...taskService, list: () => [task], isLaunching: () => false }, { get: () => { throw new Error('no conversation') }, listAll: () => [], recordGitChange: () => {}, isGitPending: () => false }, favorites)
    calls = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      const call = { url: url.href, path: url.pathname + url.search, method: init?.method ?? 'GET', token: new Headers(init?.headers).get('authorization') ?? '', body: init?.body ? JSON.parse(String(init.body)) : undefined }
      calls.push(call)
      const at = (suffix: string) => call.path.startsWith(`${PROJECT}${suffix}`)
      if (call.path === PROJECT) return Response.json({ id: 9, default_branch: 'main', permissions: { project_access: { access_level: 40 } } })
      if (at('/merge_requests?')) return Response.json(calls.some((each) => each.method === 'POST') ? [mr()] : [])
      if (call.method === 'POST' && at('/merge_requests')) return Response.json(mr(), { status: 201 })
      if (call.method === 'PUT' && at('/merge_requests/3/merge')) { state = 'merged'; return Response.json(mr()) }
      if (at('/merge_requests/3/approvals')) return Response.json({ approved_by: [{ user: { id: 2, username: 'bob' } }] })
      if (at('/merge_requests/3/reviewers')) return Response.json([])
      if (at('/merge_requests/3/discussions')) return Response.json([{ id: 'd', notes: [{ id: 11, body: 'Rename', author: { username: 'bob' }, created_at: '2026-11-07T10:00:00Z', system: false, resolvable: true, resolved: false, position: { new_path: 'work.txt', new_line: 1 } }] }])
      if (at('/merge_requests/3')) return Response.json(mr())
      if (at('/pipelines/50/jobs')) return Response.json([{ id: 70, name: 'test', status: 'failed', allow_failure: false, web_url: `${ORIGIN}/team/sub/app/-/jobs/70`, finished_at: '2026-11-07T10:05:00Z' }])
      if (at('/pipelines/50/bridges')) return Response.json([])
      if (at('/jobs/70/trace')) return new Response('$ pnpm test\nFAIL work.test.ts\n')
      return Response.json({ message: '404 Not found' }, { status: 404 })
    }
    const sources = { credentialsFor: (id: string) => (id === 'gitlab' ? [{ instance: 'work', credential: { kind: 'token', payload: { token: 'gl-secret' } } }] : []), instanceSettings: () => ({ baseUrl: ORIGIN }) }
    const github = new GitHubClient({ credentialsFor: () => [] }, { ghAccounts: async () => [], fetch: async () => { throw new Error('GitHub asked') } })
    chat = { turnOver: vi.fn(() => true), resumeChat: vi.fn(async () => {}), send: vi.fn(async () => {}), putText: vi.fn(async () => '/tmp/file') }
    service = new PullRequestService(taskService, gitService, store, github, { gitlab: new GitLabClient(sources, { fetch, glab: async () => null }), chat })
  })
  afterEach(() => { store.close(); favorites.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })

  it('checks, pushes, opens, follows, hands back and merges a merge request', async () => {
    const [eligibility] = await service.check(task.id)
    expect(eligibility).toMatchObject({ repo: { host: 'gitlab', owner: 'team/sub', name: 'app', origin: ORIGIN }, headBranch: 'antumi/abc', base: 'main', needsPush: true, blocker: null })

    const link = await service.create({ taskId: task.id, repoPath: repo, base: 'main', title: 'Add MRs', body: 'Why.', draft: false, from: 'antumi/abc' })
    expect(git(remote, 'rev-parse', 'refs/heads/antumi/abc')).toBe(head)
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({ path: `${PROJECT}/merge_requests`, body: { source_branch: 'antumi/abc', target_branch: 'main', title: 'Add MRs', description: 'Why.' } })
    expect(link).toMatchObject({ number: 3, url: `${ORIGIN}/team/sub/app/-/merge_requests/3`, repo: { host: 'gitlab' } })

    const [fresh] = await service.refresh(task.id, repo, true)
    expect(fresh?.problem).toBeNull()
    expect(fresh?.status).toMatchObject({ state: 'open', headSha: head, mergeable: 'mergeable', checks: [{ id: 'job:70', state: 'failure' }], reviews: [{ id: 'approval:2', state: 'approved' }], comments: [{ id: 'note:11', path: 'work.txt', line: 1, resolved: false }] })

    await service.handoff(task.id, repo, 'checks', ['job:70'])
    const sent = chat.send.mock.calls[0]?.[1] ?? ''
    expect(sent).toContain('MR !3')
    expect(sent).toContain('FAIL work.test.ts')

    await expect(service.merge(task.id, repo, 'rebase', head)).rejects.toMatchObject({ reason: 'pull-request-merge-method' })
    const merged = await service.merge(task.id, repo, 'squash', head)
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ sha: head, squash: true, should_remove_source_branch: false })
    expect(merged.status?.state).toBe('merged')

    // Every request went to that instance with its token, and none to GitHub.
    expect(calls.every((call) => call.url.startsWith(`${ORIGIN}/api/v4/`) && call.token === 'Bearer gl-secret')).toBe(true)
  })

  it('finds a merge request opened elsewhere for the branch', async () => {
    calls.push({ url: '', path: '', method: 'POST', token: '', body: null })
    const [eligibility] = await service.check(task.id)
    expect(eligibility).toMatchObject({ blocker: 'existing-pr', existing: { number: 3, repo: { host: 'gitlab', origin: ORIGIN } } })
  })

  it('refuses a client that does not read GitLab before pushing anything', async () => {
    await expect(service.create({ taskId: task.id, repoPath: repo, base: 'main', title: 'T', body: '', draft: false, from: 'antumi/abc' }, { hosts: ['github'] })).rejects.toMatchObject({ reason: 'pull-request-not-github' })
    expect(git(remote, 'branch', '--list', 'antumi/abc')).toBe('')
  })

  it('is on no host without a GitLab client, as before', async () => {
    const bare = new PullRequestService({ get: () => task }, { status: async () => { throw new Error('unused') }, execute: async () => { throw new Error('unused') } }, store, new GitHubClient({ credentialsFor: () => [] }, { ghAccounts: async () => [], fetch: async () => { throw new Error('offline') } }))
    expect((await bare.check(task.id))[0]).toMatchObject({ blocker: 'not-github', repo: null })
  })
})
