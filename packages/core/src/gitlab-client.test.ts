import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PullRequestRepo } from '@antumi/protocol'
import type { SourceCredential } from './source-provider'
import { GitLabClient, gitlabDetail, gitlabLogTail, glabHost, normalizeOrigin, type GlabHost } from './gitlab-client'
import { HostError } from './pull-request-host'
import { writeTestNodeCommand } from './test-node-command'

type Call = { url: string; origin: string; path: string; method: string; token: string; body: unknown; signal: AbortSignal | null | undefined; redirect: string | undefined }
type Reply = (call: Call) => Response | undefined
const SELF = 'https://git.example.com:8443/gitlab'
const self: PullRequestRepo = { host: 'gitlab', owner: 'team/sub', name: 'app', origin: SELF }
const com: PullRequestRepo = { host: 'gitlab', owner: 'flyhero', name: 'antumi' }
const SELF_PROJECT = '/gitlab/api/v4/projects/team%2Fsub%2Fapp'
const COM_PROJECT = '/api/v4/projects/flyhero%2Fantumi'
const SHA = 'a'.repeat(40)
const credential = (token: string): SourceCredential => ({ kind: 'token', payload: { token } })
const mr = (overrides: Record<string, unknown> = {}) => ({
  iid: 5, project_id: 9, source_project_id: 9, web_url: `${SELF}/team/sub/app/-/merge_requests/5`, state: 'opened', draft: false, title: 'Add MRs',
  sha: SHA, source_branch: 'antumi/abc', target_branch: 'main', has_conflicts: false, detailed_merge_status: 'mergeable', merge_status: 'can_be_merged',
  merged_at: null, updated_at: '2026-11-07T10:00:00Z', head_pipeline: { id: 77 }, ...overrides
})
// Developer (30) for these tokens, Reporter (20) for any other.
const developers = new Set(['Bearer self-secret', 'Bearer com-secret', 'Bearer glab-secret'])

type Instance = { instance: string; token: string; baseUrl?: string }
function harness(reply: Reply = (call) => (call.path.endsWith('/merge_requests/5') ? Response.json(mr()) : undefined), { instances = [{ instance: 'work', token: 'self-secret', baseUrl: `${SELF}/` }, { instance: 'default', token: 'com-secret' }] as Instance[], glab = {} as Record<string, GlabHost> } = {}) {
  const calls: Call[] = []
  const sources = {
    credentialsFor: vi.fn((id: string) => (id === 'gitlab' ? instances.map(({ instance, token }) => ({ instance, credential: credential(token) })) : [])),
    instanceSettings: vi.fn((_id: string, instance: string): Record<string, string> => {
      const baseUrl = instances.find((entry) => entry.instance === instance)?.baseUrl
      return baseUrl ? { baseUrl } : {}
    })
  }
  const readGlab = vi.fn(async (host: string): Promise<GlabHost | null> => glab[host] ?? null)
  let now = 1_000_000
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const call = { url: url.href, origin: url.origin, path: url.pathname + url.search, method: init?.method ?? 'GET', token: new Headers(init?.headers).get('authorization') ?? '', body: init?.body ? JSON.parse(String(init.body)) : undefined, signal: init?.signal, redirect: init?.redirect }
    calls.push(call)
    const answer = reply(call)
    if (answer) return answer
    if (call.path === SELF_PROJECT || call.path === COM_PROJECT) {
      return Response.json({ id: 9, default_branch: 'main', permissions: { project_access: { access_level: developers.has(call.token) ? 30 : 20 }, group_access: null } })
    }
    return Response.json([])
  }
  const client = new GitLabClient(sources, { glab: readGlab, fetch, now: () => now })
  const asked = () => calls.filter((call) => call.path !== SELF_PROJECT && call.path !== COM_PROJECT)
  return { client, sources, readGlab, calls, asked, advance: (ms: number) => { now += ms } }
}

describe('GitLabClient remotes', () => {
  it('takes gitlab.com outright, nested groups and all', async () => {
    const h = harness()
    expect(await h.client.repoFor({ host: 'gitlab.com', port: null, scheme: 'ssh', path: ['group', 'sub', 'project'] })).toEqual({ host: 'gitlab', owner: 'group/sub', name: 'project' })
    expect(h.readGlab).not.toHaveBeenCalled()
  })

  it('knows an instance a credential is for by host, and over https by port and the path it is under', async () => {
    const h = harness()
    expect(await h.client.repoFor({ host: 'git.example.com', port: 8443, scheme: 'https', path: ['gitlab', 'team', 'sub', 'app'] })).toEqual(self)
    expect(await h.client.repoFor({ host: 'git.example.com', port: null, scheme: 'ssh', path: ['team', 'sub', 'app'] })).toEqual(self)
    // Another port or path is not that instance, and an unknown host is nobody's.
    expect(await h.client.repoFor({ host: 'git.example.com', port: null, scheme: 'https', path: ['gitlab', 'team', 'app'] })).toBeNull()
    expect(await h.client.repoFor({ host: 'git.example.com', port: 8443, scheme: 'https', path: ['team', 'app'] })).toBeNull()
    expect(await h.client.repoFor({ host: 'code.other.com', port: null, scheme: 'https', path: ['o', 'r'] })).toBeNull()
    expect(h.calls).toEqual([])
  })

  it('knows a host glab is signed in to, with its API where glab says', async () => {
    const h = harness(undefined, { instances: [], glab: { 'code.corp': { token: 'glab-secret', origin: 'https://api.code.corp' } } })
    expect(await h.client.repoFor({ host: 'code.corp', port: null, scheme: 'ssh', path: ['o', 'r'] })).toEqual({ host: 'gitlab', owner: 'o', name: 'r', origin: 'https://api.code.corp' })
    const repo: PullRequestRepo = { host: 'gitlab', owner: 'o', name: 'r', origin: 'https://api.code.corp' }
    await h.client.pull(repo, 5).catch(() => {})
    expect(h.calls.map((call) => [call.origin, call.token])).toContainEqual(['https://api.code.corp', 'Bearer glab-secret'])
    expect(h.calls.every((call) => call.origin === 'https://api.code.corp')).toBe(true)
  })
})

describe('GitLabClient', () => {
  it('sends each token only to its own instance, pinned, signed and without redirects', async () => {
    const h = harness()
    const pull = await h.client.pull(self, 5)
    expect(pull).toMatchObject({ number: 5, state: 'open', draft: false, headSha: SHA, headRef: 'antumi/abc', base: 'main', mergeable: 'mergeable', pipeline: 77 })
    expect(h.calls.map((call) => [call.origin, call.path, call.token])).toEqual([
      ['https://git.example.com:8443', SELF_PROJECT, 'Bearer self-secret'],
      ['https://git.example.com:8443', `${SELF_PROJECT}/merge_requests/5`, 'Bearer self-secret']
    ])
    await h.client.pull(com, 5)
    expect(h.calls.filter((call) => call.origin === 'https://gitlab.com').every((call) => call.token === 'Bearer com-secret')).toBe(true)
    expect(h.calls.every((call) => call.signal && call.redirect === 'error')).toBe(true)
  })

  it('goes by a credential with Developer access over one that can only read', async () => {
    const h = harness(undefined, { instances: [{ instance: 'a', token: 'reader-secret' }, { instance: 'b', token: 'com-secret' }] })
    await h.client.pull(com, 5)
    expect(h.asked().map((call) => call.token)).toEqual(['Bearer com-secret'])
    const reader = harness(undefined, { instances: [{ instance: 'a', token: 'reader-secret' }] })
    await reader.client.pull(com, 5)
    expect(reader.asked()[0]?.token).toBe('Bearer reader-secret')
  })

  it('says there is no credential for an instance nobody signed in to, asking nothing', async () => {
    const h = harness(undefined, { instances: [] })
    expect(await h.client.available(self)).toBe(false)
    await expect(h.client.pull(self, 5)).rejects.toMatchObject({ code: 'auth-failed', message: expect.stringContaining('git.example.com:8443') })
    expect(h.calls).toEqual([])
    expect(await harness().client.available(self)).toBe(true)
  })

  it('reads states, drafts and whether it merges as GitLab gives them', async () => {
    const read = async (overrides: Record<string, unknown>) => harness((call) => (call.path.endsWith('/merge_requests/5') ? Response.json(mr(overrides)) : undefined)).client.pull(self, 5)
    expect(await read({ state: 'merged', merged_at: '2026-11-08T00:00:00Z' })).toMatchObject({ state: 'merged', mergedAt: Date.parse('2026-11-08T00:00:00Z') })
    expect(await read({ state: 'closed' })).toMatchObject({ state: 'closed' })
    expect(await read({ state: 'locked' })).toMatchObject({ state: 'open' })
    expect(await read({ draft: undefined, work_in_progress: true })).toMatchObject({ draft: true })
    expect(await read({ has_conflicts: true, detailed_merge_status: 'conflict' })).toMatchObject({ mergeable: 'conflicting' })
    expect(await read({ detailed_merge_status: 'checking' })).toMatchObject({ mergeable: 'unknown' })
    expect(await read({ detailed_merge_status: 'not_approved' })).toMatchObject({ mergeable: 'mergeable' })
    expect(await read({ detailed_merge_status: undefined, merge_status: 'cannot_be_merged' })).toMatchObject({ mergeable: 'conflicting' })
    expect(await read({ head_pipeline: null })).toMatchObject({ pipeline: null })
  })

  it('finds the branch\'s merge requests in the project, not a fork\'s', async () => {
    const h = harness((call) => (call.path.includes('/merge_requests?') ? Response.json([mr({ iid: 8, source_project_id: 42 }), mr({ iid: 6, state: 'merged' })]) : undefined))
    expect((await h.client.pullsByHead(self, 'antumi/abc')).map((pull) => [pull.number, pull.state])).toEqual([[6, 'merged']])
    expect(h.asked()[0]?.path).toBe(`${SELF_PROJECT}/merge_requests?source_branch=antumi%2Fabc&state=all&order_by=updated_at&sort=desc&per_page=10`)
  })

  it('opens a merge request, a draft by its title', async () => {
    const h = harness((call) => (call.method === 'POST' ? Response.json(mr({ title: call.body && typeof call.body === 'object' && 'title' in call.body ? call.body.title : '', draft: true })) : undefined))
    const pull = await h.client.createPull(self, { title: 'Add MRs', body: 'Why.', head: 'antumi/abc', base: 'main', draft: true })
    expect(h.asked()[0]).toMatchObject({ method: 'POST', path: `${SELF_PROJECT}/merge_requests`, body: { source_branch: 'antumi/abc', target_branch: 'main', title: 'Draft: Add MRs', description: 'Why.' } })
    expect(pull).toMatchObject({ draft: true, title: 'Draft: Add MRs' })
    await h.client.createPull(self, { title: 'Draft: Already', body: '', head: 'b', base: 'main', draft: true })
    expect(h.asked()[1]?.body).toMatchObject({ title: 'Draft: Already' })
  })

  it('words a second merge request for the branch as the host does, which the service looks for', async () => {
    const h = harness((call) => (call.method === 'POST' ? Response.json({ message: ['Another open merge request already exists for this source branch: !5'] }, { status: 409 }) : undefined))
    await expect(h.client.createPull(self, { title: 'T', body: '', head: 'antumi/abc', base: 'main', draft: false })).rejects.toMatchObject({ code: 'request-failed', message: expect.stringMatching(/already exists/) })
  })

  it('takes the head pipeline\'s jobs and trigger jobs as its checks', async () => {
    const h = harness((call) => {
      if (call.path.startsWith(`${SELF_PROJECT}/pipelines/77/jobs`)) {
        return Response.json([
          { id: 1, name: 'test', stage: 'test', status: 'failed', allow_failure: false, web_url: `${SELF}/team/sub/app/-/jobs/1`, finished_at: '2026-11-07T10:05:00Z' },
          { id: 2, name: 'lint', status: 'failed', allow_failure: true, web_url: `${SELF}/team/sub/app/-/jobs/2`, finished_at: '2026-11-07T10:05:00Z' },
          { id: 3, name: 'build', status: 'running', web_url: null, finished_at: null },
          { id: 4, name: 'deploy', status: 'manual', web_url: null, finished_at: null },
          { id: 5, name: 'e2e', status: 'canceled', web_url: null, finished_at: '2026-11-07T10:06:00Z' },
          { id: 6, name: 'pages', status: 'created', web_url: null, finished_at: null },
          { id: 7, name: 'ok', status: 'success', web_url: null, finished_at: '2026-11-07T10:01:00Z' },
          { id: 8, name: 'later', status: 'skipped', web_url: null, finished_at: null }
        ])
      }
      if (call.path.startsWith(`${SELF_PROJECT}/pipelines/77/bridges`)) return Response.json([{ id: 9, name: 'downstream', status: 'failed', web_url: `${SELF}/team/sub/app/-/jobs/9`, finished_at: null, downstream_pipeline: { web_url: `${SELF}/other/-/pipelines/3` } }])
      return undefined
    })
    const checks = await h.client.checks(self, { headSha: SHA, pipeline: 77 })
    expect(checks.map((check) => [check.id, check.state, check.conclusion ?? null])).toEqual([
      ['job:1', 'failure', 'failure'], ['job:2', 'neutral', 'allowed_failure'], ['job:3', 'running', null], ['job:4', 'skipped', 'manual'],
      ['job:5', 'failure', 'cancelled'], ['job:6', 'queued', null], ['job:7', 'success', 'success'], ['job:8', 'skipped', 'skipped'], ['bridge:9', 'failure', 'failure']
    ])
    expect(checks[0]).toMatchObject({ name: 'test', url: `${SELF}/team/sub/app/-/jobs/1`, completedAt: Date.parse('2026-11-07T10:05:00Z') })
    expect(checks.at(-1)?.url).toBe(`${SELF}/other/-/pipelines/3`)
    const before = h.calls.length
    expect(await h.client.checks(self, { headSha: SHA, pipeline: null })).toEqual([])
    expect(h.calls).toHaveLength(before)
  })

  it('reads approvals, and a request for changes told apart by the note it left', async () => {
    const discussions = [
      { id: 'd1', notes: [{ id: 30, body: 'requested changes', author: { username: 'ann' }, created_at: '2026-11-07T11:00:00Z', system: true }] },
      { id: 'd2', notes: [{ id: 31, body: 'Rename this', author: { username: 'ann' }, created_at: '2026-11-07T10:59:00Z', system: false, resolvable: true, resolved: false, position: { new_path: 'src/a.ts', new_line: 3, old_path: 'src/a.ts', old_line: null } }] }
    ]
    const h = harness((call) => {
      if (call.path.startsWith(`${SELF_PROJECT}/merge_requests/5/approvals`)) return Response.json({ approved: true, approved_by: [{ user: { id: 2, username: 'bob' } }] })
      if (call.path.startsWith(`${SELF_PROJECT}/merge_requests/5/reviewers`)) return Response.json([{ user: { id: 1, username: 'ann' }, state: 'requested_changes', created_at: '2026-11-07T09:00:00Z' }, { user: { id: 3, username: 'cy' }, state: 'unreviewed' }])
      if (call.path.startsWith(`${SELF_PROJECT}/merge_requests/5/discussions`)) return Response.json(discussions)
      return undefined
    })
    expect(await h.client.reviews(self, 5)).toEqual([
      { id: 'approval:2', author: 'bob', state: 'approved', body: '', submittedAt: 0, association: 'MEMBER' },
      { id: 'changes:1:30', author: 'ann', state: 'changes_requested', body: '', submittedAt: Date.parse('2026-11-07T11:00:00Z'), association: 'MEMBER' }
    ])
    // The threads, fetched once for both.
    expect(await h.client.comments(self, 5)).toEqual([{ id: 'note:31', author: 'ann', path: 'src/a.ts', line: 3, body: 'Rename this', url: `${SELF}/team/sub/app/-/merge_requests/5#note_31`, resolved: false, createdAt: Date.parse('2026-11-07T10:59:00Z') }])
    expect(h.asked().filter((call) => call.path.includes('/discussions'))).toHaveLength(1)
  })

  it('does without reviewer states where the instance has none', async () => {
    const h = harness((call) => {
      if (call.path.includes('/reviewers')) return Response.json({ message: '404 Not found' }, { status: 404 })
      if (call.path.includes('/approvals')) return Response.json({ approved_by: [] })
      return undefined
    })
    expect(await h.client.reviews(self, 5)).toEqual([])
  })

  it('reads general and diff comments, leaving system notes out', async () => {
    const h = harness((call) => (call.path.includes('/discussions') ? Response.json([
      { id: 'a', notes: [{ id: 1, body: 'added 1 commit', author: { username: 'me' }, created_at: '2026-11-07T10:00:00Z', system: true }] },
      { id: 'b', notes: [{ id: 2, body: 'Looks good', author: { username: 'bob' }, created_at: '2026-11-07T10:01:00Z', system: false, resolvable: false }] },
      { id: 'c', notes: [{ id: 3, body: 'Old line', author: { username: 'ann' }, created_at: '2026-11-07T10:02:00Z', system: false, resolvable: true, resolved: true, position: { new_path: null, old_path: 'gone.ts', new_line: null, old_line: 9 } }] }
    ]) : undefined))
    expect((await h.client.comments(self, 5)).map((comment) => [comment.id, comment.path, comment.line, comment.resolved])).toEqual([['note:2', null, null, null], ['note:3', 'gone.ts', 9, true]])
  })

  it('reads the end of a job\'s log, following an archive redirect without the token', async () => {
    const trace = ['\x1b[0Ksection_start:1700000000:step_script\r\x1b[0K\x1b[36;1mExecuting "step_script"\x1b[0;m', '$ pnpm test', 'FAIL src/a.test.ts', '\x1b[0Ksection_end:1700000001:step_script\r\x1b[0K',
      '\x1b[0Ksection_start:1700000002:cleanup_file_variables\r\x1b[0K\x1b[36;1mCleaning up project directory and file based variables\x1b[0;m', '\x1b[0Ksection_end:1700000003:cleanup_file_variables\r\x1b[0K', '\x1b[31;1mERROR: Job failed: exit code 1\x1b[0;m', ''].join('\n')
    const direct = harness((call) => (call.path.endsWith('/jobs/1/trace') ? new Response(trace) : undefined))
    expect(await direct.client.jobLogTail(self, '1')).toBe('Executing "step_script"\n$ pnpm test\nFAIL src/a.test.ts\n\nERROR: Job failed: exit code 1')
    const archived = harness((call) => {
      if (call.path.endsWith('/jobs/1/trace')) return new Response(null, { status: 302, headers: { location: 'https://storage.example.net/trace?sig=1' } })
      if (call.origin === 'https://storage.example.net') return new Response('FAIL here')
      return undefined
    })
    expect(await archived.client.jobLogTail(self, '1')).toBe('FAIL here')
    expect(archived.calls.find((call) => call.origin === 'https://storage.example.net')).toMatchObject({ token: '', redirect: 'error' })
    const plain = harness((call) => (call.path.endsWith('/jobs/1/trace') ? new Response(null, { status: 302, headers: { location: 'http://elsewhere.example/trace' } }) : undefined))
    expect(await plain.client.jobLogTail(self, '1')).toBeNull()
    expect(plain.calls.some((call) => call.origin === 'http://elsewhere.example')).toBe(false)
    expect(await direct.client.jobLogTail(self, '../1')).toBeNull()
  })

  it('merges only at the head seen, squashing or not, keeping the branch; never by rebase', async () => {
    const h = harness((call) => (call.method === 'PUT' ? Response.json(mr({ state: 'merged' })) : undefined))
    await h.client.merge(self, 5, 'squash', SHA)
    await h.client.merge(self, 5, 'merge', SHA)
    expect(h.asked().map((call) => [call.method, call.path, call.body])).toEqual([
      ['PUT', `${SELF_PROJECT}/merge_requests/5/merge`, { sha: SHA, squash: true, should_remove_source_branch: false }],
      ['PUT', `${SELF_PROJECT}/merge_requests/5/merge`, { sha: SHA, squash: false, should_remove_source_branch: false }]
    ])
    await expect(h.client.merge(self, 5, 'rebase', SHA)).rejects.toBeInstanceOf(HostError)
    expect(h.asked()).toHaveLength(2)
  })

  it('stops reading near the end of the rate limit window, and waits out a 429', async () => {
    const reset = Math.floor((1_000_000 + 60_000) / 1000)
    const h = harness((call) => (call.path.endsWith('/merge_requests/5') ? Response.json(mr(), { headers: { 'ratelimit-remaining': '3', 'ratelimit-limit': '600', 'ratelimit-reset': String(reset) } }) : undefined))
    await h.client.pull(self, 5)
    await expect(h.client.pull(self, 5)).rejects.toMatchObject({ code: 'rate-limited' })
    expect(h.asked()).toHaveLength(1)
    h.advance(61_000)
    await h.client.pull(self, 5)
    expect(h.asked()).toHaveLength(2)

    const busy = harness((call) => (call.path.endsWith('/merge_requests/5') ? new Response('', { status: 429, headers: { 'retry-after': '30' } }) : undefined))
    await expect(busy.client.pull(self, 5)).rejects.toMatchObject({ code: 'rate-limited' })
    await expect(busy.client.pull(self, 5)).rejects.toMatchObject({ code: 'rate-limited' })
    expect(busy.asked()).toHaveLength(1)
  })

  it('names what GitLab refused in the failure codes clients know', async () => {
    const status = (code: number, body: unknown = { message: `${code}` }) => harness((call) => (call.path.endsWith('/merge_requests/5') ? Response.json(body, { status: code }) : undefined)).client.pull(self, 5)
    await expect(status(401, { message: '401 Unauthorized' })).rejects.toMatchObject({ code: 'auth-failed' })
    await expect(status(403, { message: '403 Forbidden' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(status(404, { message: '404 Not found' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(status(500, { message: 'boom' })).rejects.toMatchObject({ code: 'request-failed', message: 'GitLab 返回 500：boom' })
  })
})

describe('GitLab helpers', () => {
  it('reads every shape of an error body', () => {
    expect(gitlabDetail('{"message":"Branch cannot be merged"}')).toBe('Branch cannot be merged')
    expect(gitlabDetail('{"message":{"title":["is too long"],"base":["Nope"]}}')).toBe('title is too long：Nope')
    expect(gitlabDetail('{"error":"invalid_token","error_description":"Token expired"}')).toBe('Token expired')
    expect(gitlabDetail('not json')).toBe('')
  })

  it('compares instances in one form', () => {
    expect(normalizeOrigin('https://Git.Example.com:8443/gitlab/')).toBe('https://git.example.com:8443/gitlab')
    expect(normalizeOrigin('https://gitlab.com')).toBe('https://gitlab.com')
    expect(normalizeOrigin('ftp://gitlab.com')).toBeNull()
    expect(normalizeOrigin('https://user:pw@gitlab.com')).toBeNull()
  })

  it('keeps the lines leading to the failure as a person reads them', () => {
    expect(gitlabLogTail('progress 10%\rprogress 100%\nline 2\n', 10)).toBe('progress 100%\nline 2')
    expect(gitlabLogTail(Array.from({ length: 300 }, (_, index) => `l${index}`).join('\n'), 3)).toBe('l297\nl298\nl299')
  })
})

describe('the glab credential probe', () => {
  it('closes stdin on a launcher that waits for the end of redirected input', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'antumi-glab-probe-'))
    try {
      writeTestNodeCommand(bin, 'glab', "process.stdin.on('end', () => console.log(process.argv.includes('token') ? 'glpat_probe' : '')); process.stdin.resume()")
      vi.stubEnv('PATH', bin)
      expect(await glabHost('code.corp', AbortSignal.timeout(10_000))).toEqual({ token: 'glpat_probe', origin: 'https://code.corp' })
    } finally {
      vi.unstubAllEnvs()
      rmSync(bin, { recursive: true, force: true })
    }
  }, 15_000)
})
