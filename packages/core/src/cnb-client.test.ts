import { describe, expect, it, vi } from 'vitest'
import { PullRequestStatus, type PullRequestRepo } from '@antumi/protocol'
import { CnbClient } from './cnb-client'
import type { SourceCredential } from './source-provider'

const SELF = 'https://cnb.internal:8443/cnb'
const API = 'https://api.internal/v1'
const repo: PullRequestRepo = { host: 'cnb', owner: 'team/sub', name: 'app', origin: SELF }
const cloud: PullRequestRepo = { host: 'cnb', owner: 'team/sub', name: 'app' }
const SHA = 'a'.repeat(40)
const PATH = '/team/sub/app'
const DATE = '2026-12-08T00:00:00Z'
const pull = (extra: Record<string, unknown> = {}) => ({
  number: '3', state: 'open', title: 'Add CNB PRs', is_merged: false, is_wip: false, mergeable_state: 'mergeable',
  head: { ref: 'refs/heads/antumi/test', sha: SHA, repo: { path: 'team/sub/app' } },
  base: { ref: 'refs/heads/main', sha: 'b'.repeat(40) }, ...extra
})
type Call = { url: string; path: string; method: string; token: string; body: unknown; init: RequestInit | undefined }
type Instance = { instance: string; credential: SourceCredential; settings: Record<string, string> }
const instance = (name: string, token: string, baseUrl = SELF, apiBaseUrl = API): Instance => ({
  instance: name, credential: { kind: 'token', payload: { token, baseUrl, apiBaseUrl } }, settings: { baseUrl, apiBaseUrl }
})

function harness(reply: (call: Call) => Response | undefined = () => undefined, instances: Instance[] = [instance('work', 'work-secret'), instance('default', 'cloud-secret', 'https://cnb.cool', 'https://api.cnb.cool')]) {
  const calls: Call[] = []
  const sources = {
    credentialsFor: vi.fn((id: string) => id === 'cnb' ? instances.map(({ instance, credential }) => ({ instance, credential })) : []),
    instanceSettings: vi.fn((_id: string, name: string) => instances.find((entry) => entry.instance === name)?.settings ?? {})
  }
  let now = 1_000_000
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const call: Call = { url: url.href, path: url.pathname + url.search, method: init?.method ?? 'GET', token: new Headers(init?.headers).get('authorization') ?? '', body: init?.body ? JSON.parse(String(init.body)) : undefined, init }
    calls.push(call)
    const answer = reply(call)
    if (answer) return answer
    if (url.pathname.endsWith(`${PATH}/-/git/head`)) return Response.json({ name: 'main', protected: true })
    if (url.pathname.endsWith(PATH)) return Response.json({ access: 'Developer' })
    if (url.pathname.endsWith('/pulls/3')) return Response.json(pull())
    return Response.json([])
  }
  return { client: new CnbClient(sources, { fetch, now: () => now }), sources, calls, instances, advance: (ms: number) => { now += ms } }
}

describe('CNB host credentials and remotes', () => {
  it('recognizes public CNB without a token, and only configured private sites', async () => {
    const h = harness()
    expect(await h.client.repoFor({ host: 'cnb.cool', scheme: 'ssh', port: null, path: ['team', 'sub', 'app'] })).toEqual(cloud)
    expect(await h.client.repoFor({ host: 'cnb.internal', scheme: 'https', port: 8443, path: ['cnb', 'team', 'sub', 'app'] })).toEqual(repo)
    expect(await h.client.repoFor({ host: 'cnb.internal', scheme: 'ssh', port: 2222, path: ['team', 'sub', 'app'] })).toEqual(repo)
    expect(await h.client.repoFor({ host: 'cnb.internal', scheme: 'https', port: null, path: ['cnb', 'team', 'sub', 'app'] })).toBeNull()
    expect(await h.client.repoFor({ host: 'other.internal', scheme: 'https', port: 8443, path: ['team', 'app'] })).toBeNull()
    expect(h.calls).toEqual([])
    h.instances.splice(0)
    expect(await h.client.repoFor({ host: 'cnb.cool', scheme: 'https', port: null, path: ['team', 'sub', 'app'] })).toEqual(cloud)
    expect(await h.client.available(cloud)).toBe(false)
  })

  it('pins each token to its bound API, never follows redirects, and shares concurrent selection', async () => {
    const h = harness()
    await Promise.all([h.client.pull(repo, 3), h.client.defaultBranch(repo), h.client.pull(cloud, 3)])
    expect(h.calls.filter((call) => call.path.endsWith(PATH))).toHaveLength(2)
    expect(h.calls.every((call) => call.url.startsWith(`${API}/`) ? call.token === 'Bearer work-secret' : call.url.startsWith('https://api.cnb.cool/') && call.token === 'Bearer cloud-secret')).toBe(true)
    for (const call of h.calls) {
      expect(call.init?.redirect).toBe('error')
      expect(call.init?.signal).toBeInstanceOf(AbortSignal)
      expect(new Headers(call.init?.headers).get('accept')).toBe('application/vnd.cnb.api+json')
    }
  })

  it.each(['baseUrl', 'apiBaseUrl'])('refuses a changed %s even after caching a working choice', async (key) => {
    const h = harness()
    await h.client.pull(repo, 3)
    const before = h.calls.length
    h.instances[0]!.settings[key] = 'https://elsewhere.internal'
    expect(await h.client.available(repo)).toBe(false)
    await expect(h.client.pull(repo, 3)).rejects.toMatchObject({ code: 'auth-failed' })
    expect(h.calls).toHaveLength(before)
  })

  it('uses legacy token-only credentials only for public CNB', async () => {
    const h = harness(undefined, [{ instance: 'default', credential: { kind: 'token', payload: { token: 'legacy' } }, settings: {} }])
    expect(await h.client.available(cloud)).toBe(true)
    expect(await h.client.available(repo)).toBe(false)
    await h.client.pull(cloud, 3)
    expect(h.calls.every((call) => call.url.startsWith('https://api.cnb.cool/'))).toBe(true)
  })

  it('prefers a writable account over a readable account on the same site', async () => {
    const h = harness((call) => call.path.endsWith(PATH) ? Response.json({ access: call.token === 'Bearer writer' ? 'Developer' : 'Reporter' }) : undefined, [instance('reader', 'reader'), instance('writer', 'writer')])
    await h.client.pull(repo, 3)
    expect(h.calls.at(-1)?.token).toBe('Bearer writer')
  })

  it('drops a cached choice after sign-out and rejects invalid stored addresses', async () => {
    const h = harness()
    await h.client.pull(repo, 3)
    h.instances.splice(0)
    await expect(h.client.pull(repo, 3)).rejects.toMatchObject({ code: 'auth-failed' })
    h.instances.push(instance('bad', 'secret', 'https://user:pass@cnb.internal', API))
    expect(await h.client.available()).toBe(false)
  })
})

describe('CNB pull requests', () => {
  it('creates a normal PR and normalizes the API response without requiring an undocumented timestamp', async () => {
    const h = harness((call) => call.method === 'POST' ? Response.json(pull(), { status: 201 }) : undefined)
    const result = await h.client.createPull(repo, { title: 'Add CNB', body: 'Why.', head: 'antumi/test', base: 'main', draft: false })
    expect(h.calls.at(-1)?.body).toEqual({ title: 'Add CNB', body: 'Why.', head: 'antumi/test', base: 'main', head_repo: 'team/sub/app' })
    expect(result).toMatchObject({ number: 3, state: 'open', headRef: 'antumi/test', headSha: SHA, base: 'main', draft: false, updatedAt: 0, url: `${SELF}${PATH}/-/pulls/3` })
    expect(PullRequestStatus.safeParse({ ...result, checks: [], reviews: [], comments: [] }).success).toBe(true)
  })

  it('finds the branch across pages and rejects a fork with the same branch name', async () => {
    const h = harness((call) => {
      if (!call.path.includes('/-/pulls?')) return undefined
      if (call.path.includes('page=1&')) return Response.json(Array.from({ length: 100 }, (_, i) => pull({ number: String(i + 10), head: { ref: 'refs/heads/antumi/test', sha: SHA, repo: { path: 'fork/app' } } })))
      return Response.json([pull({ is_merged: true, state: 'closed', closed_at: DATE })])
    })
    expect(await h.client.pullsByHead(repo, 'antumi/test')).toMatchObject([{ number: 3, state: 'merged', mergedAt: Date.parse(DATE) }])
    expect(h.calls.filter((call) => call.path.includes('/-/pulls?'))).toHaveLength(2)
  })

  it('returns a recent partial lookup when the CNB pull list is longer than the lookup window', async () => {
    const h = harness((call) => {
      if (!call.path.includes('/-/pulls?')) return undefined
      return Response.json(Array.from({ length: 100 }, (_, i) => pull({ number: String(i + 10) })))
    })
    await expect(h.client.pullsByHead(repo, 'missing')).resolves.toEqual([])
    expect(h.calls.filter((call) => call.path.includes('/-/pulls?'))).toHaveLength(3)
  })

  it('reads checks from the exact head and preserves unknown states as pending', async () => {
    const h = harness((call) => call.path.includes('/commit-statuses/') ? Response.json([
      { context: 'test', state: 'failure', target_url: `${SELF}/build/1`, updated_at: DATE },
      { context: 'new status', state: 'unknown', target_url: 'javascript:alert(1)' }
    ]) : undefined)
    expect(await h.client.checks(repo, { headSha: SHA })).toMatchObject([
      { id: 'test', state: 'failure', conclusion: 'failure', completedAt: Date.parse(DATE) },
      { state: 'queued', completedAt: null, url: null }
    ])
    expect(h.calls.at(-1)?.path).toBe(`/v1${PATH}/-/git/commit-statuses/${SHA}`)
  })

  it('reads reviews and inline comments, excluding unpublished reviews and keeping withdrawn approvals neutral', async () => {
    const review = (id: string, state: string) => ({ id, author: { username: 'bob' }, state, body: 'Review', created_at: DATE })
    const h = harness((call) => {
      if (call.path.includes('/reviews?')) return Response.json([review('r1', 'changes_requested'), review('r2', 'dismissed'), review('r3', 'pending')])
      if (call.path.includes('/pulls/3/comments?')) return Response.json([{ id: 'c1', author: { username: 'bob' }, body: 'Rename', created_at: DATE }])
      if (call.path.includes('/reviews/r1/comments?')) return Response.json([{ id: 'c1', author: { username: 'bob' }, body: 'Rename', path: 'work.txt', end_line: 2, created_at: DATE }])
      return undefined
    })
    const [reviews, comments] = await Promise.all([h.client.reviews(repo, 3), h.client.comments(repo, 3)])
    expect(reviews).toMatchObject([{ id: 'review:r1', state: 'changes_requested' }, { id: 'review:r2', state: 'commented' }])
    expect(comments).toMatchObject([{ id: 'comment:c1', path: 'work.txt', line: 2, reviewId: 'review:r1', resolved: null }])
    expect(h.calls.some((call) => call.path.includes('/reviews/r3/'))).toBe(false)
    expect(h.calls.filter((call) => call.path.includes('/reviews?'))).toHaveLength(1)
  })

  it('never writes for unsupported drafts or merges', async () => {
    const h = harness()
    await expect(h.client.createPull(repo, { title: 'T', body: '', head: 'b', base: 'main', draft: true })).rejects.toMatchObject({ code: 'request-failed' })
    await expect(h.client.merge()).rejects.toMatchObject({ code: 'request-failed' })
    expect(h.calls).toEqual([])
  })

  it.each([[401, 'auth-failed'], [403, 'forbidden'], [404, 'not-found'], [429, 'rate-limited'], [500, 'request-failed']])('maps HTTP %s to %s without exposing the response body', async (status, code) => {
    const h = harness(() => new Response('work-secret', { status: Number(status) }))
    await expect(h.client.pull(repo, 3)).rejects.toMatchObject({ code, message: expect.not.stringContaining('work-secret') })
  })

  it('explains a CNB conflict in Chinese', async () => {
    const h = harness(() => new Response('', { status: 409 }))
    await expect(h.client.pull(repo, 3)).rejects.toMatchObject({ message: 'CNB 上这个分支已有 PR，或分支状态有冲突。' })
  })

  it('honors Retry-After without spending more requests during the cooldown', async () => {
    const h = harness((call) => call.path.endsWith('/pulls/3') ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : undefined)
    await expect(h.client.pull(repo, 3)).rejects.toMatchObject({ code: 'rate-limited' })
    const count = h.calls.length
    await expect(h.client.pull(repo, 3)).rejects.toMatchObject({ code: 'rate-limited' })
    expect(h.calls).toHaveLength(count)
    h.advance(120_001)
    await expect(h.client.pull(repo, 3)).rejects.toMatchObject({ code: 'rate-limited' })
    expect(h.calls).toHaveLength(count + 1)
  })

  it('refuses malformed and oversized responses', async () => {
    const malformed = harness(() => new Response('<html>login</html>'))
    await expect(malformed.client.pull(repo, 3)).rejects.toMatchObject({ code: 'request-failed' })
    const huge = harness(() => new Response(' '.repeat(5 * 1024 * 1024 + 1)))
    await expect(huge.client.pull(repo, 3)).rejects.toMatchObject({ code: 'request-failed', message: expect.stringContaining('5 MiB') })
  })
})
