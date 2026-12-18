import { z } from 'zod'
import type { PullRequestCheck, PullRequestComment, PullRequestRepo, PullRequestReview } from '@antumi/protocol'
import { HostError, isoTime as at, type CreatePullFields, type HostPull, type PullRequestHost } from './pull-request-host'
import type { PullRequestRemotes, RemoteLocation } from './pull-request-remote'
import type { SourceService } from './source-service'

const CLOUD = 'https://cnb.cool'
const API = 'https://api.cnb.cool'
const PAGE = 100
const MAX_PAGES = 10
const PULL_LOOKUP_PAGES = 3
const MAX_BYTES = 5 * 1024 * 1024
const CACHE_MS = 5 * 60_000
type Sources = Pick<SourceService, 'credentialsFor' | 'instanceSettings'>
type Credential = { baseUrl: string; apiBaseUrl: string; token: string }
type Choice = { credential: Credential; branch: string; at: number }
type Dependencies = { fetch?: typeof fetch; now?: () => number }

const Token = z.object({ kind: z.literal('token'), payload: z.object({
  token: z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/),
  baseUrl: z.string().optional(), apiBaseUrl: z.string().optional()
}) })
const Ref = z.object({ ref: z.string(), sha: z.string(), repo: z.object({ path: z.string() }).nullable().optional() })
const Pull = z.object({
  number: z.union([z.string().regex(/^\d+$/), z.number()]).transform(Number).pipe(z.number().int().positive()),
  state: z.enum(['open', 'closed', 'merged']), title: z.string(), head: Ref, base: Ref,
  is_merged: z.boolean().optional(), is_wip: z.boolean().optional(),
  mergeable_state: z.string().optional(), blocked_on: z.string().optional(),
  closed_at: z.string().nullable().optional(), updated_at: z.string().nullable().optional()
})
const User = z.object({ username: z.string() })
const Review = z.object({ id: z.string().min(1).max(192), author: User, state: z.string(), body: z.string().optional(), created_at: z.string(), updated_at: z.string().optional() })
const Comment = z.object({ id: z.string().min(1).max(192), author: User, body: z.string(), created_at: z.string() })
const InlineComment = Comment.extend({ path: z.string().optional(), start_line: z.number().int().optional(), end_line: z.number().int().optional(), review_state: z.string().optional() })
const CommitStatus = z.object({ context: z.string().min(1).max(200), state: z.string(), target_url: z.string().optional(), updated_at: z.string().optional() })

// Match the source plugin's site normalization and defaults, including legacy cloud tokens.
function address(value: string): string | null {
  try {
    if (/[\\\s?#]/.test(value) || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(value)) return null
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href.replace(/\/+$/, '') : null
  } catch { return null }
}

function site(values: Readonly<Record<string, string | undefined>>): Omit<Credential, 'token'> | null {
  const baseUrl = address(values.baseUrl?.trim() || CLOUD)
  const apiBaseUrl = address(values.apiBaseUrl?.trim() || (baseUrl === CLOUD ? API : baseUrl ?? ''))
  return baseUrl && apiBaseUrl ? { baseUrl, apiBaseUrl } : null
}

function repoPath(repo: PullRequestRepo): string {
  const parts = `${repo.owner}/${repo.name}`.split('/')
  if (parts.length < 2 || parts.some((part) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part))) throw new HostError('request-failed', 'CNB 仓库路径无效。')
  return `/${parts.map(encodeURIComponent).join('/')}`
}

const keyOf = (repo: PullRequestRepo) => `${repo.origin ?? CLOUD}\0${repo.owner}/${repo.name}`
const same = (a: Credential, b: Credential) => a.baseUrl === b.baseUrl && a.apiBaseUrl === b.apiBaseUrl && a.token === b.token
const refName = (ref: string) => ref.replace(/^refs\/heads\//, '')
const pageUrl = (repo: PullRequestRepo, number: number) => `${repo.origin ?? CLOUD}${repoPath(repo)}/-/pulls/${number}`

function checkUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? '')
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2000 ? url.href : null
  } catch { return null }
}

function pullOf(repo: PullRequestRepo, data: z.infer<typeof Pull>): HostPull {
  const merged = data.is_merged === true || data.state === 'merged'
  return {
    number: data.number, url: pageUrl(repo, data.number), state: merged ? 'merged' : data.state === 'closed' ? 'closed' : 'open',
    draft: data.is_wip ?? false, title: data.title.slice(0, 500), headSha: data.head.sha,
    headRef: refName(data.head.ref), headOwner: data.head.repo?.path?.split('/').slice(0, -1).join('/') ?? null,
    base: refName(data.base.ref),
    mergeable: data.mergeable_state === 'conflict' || data.blocked_on === 'code_conflict' ? 'conflicting' : data.mergeable_state === 'mergeable' ? 'mergeable' : 'unknown',
    mergedAt: merged ? at(data.closed_at) : null, updatedAt: at(data.updated_at) ?? at(data.closed_at) ?? 0
  }
}

// CNB's OpenAPI, using only credentials bound to the plugin's current web AND API addresses.
// Re-read that binding even for cached choices: changing a setting must never forward an old token.
export class CnbClient implements PullRequestHost, PullRequestRemotes {
  private readonly fetch: typeof fetch
  private readonly now: () => number
  private readonly chosen = new Map<string, Choice>()
  private readonly choosing = new Map<string, Promise<Choice>>()
  private readonly limitedUntil = new Map<string, number>()
  private readonly readingReviews = new Map<string, Promise<z.infer<typeof Review>[]>>()

  constructor(private readonly sources: Sources, dependencies: Dependencies = {}) {
    this.fetch = dependencies.fetch ?? fetch
    this.now = dependencies.now ?? Date.now
  }

  private credentials(): Credential[] {
    return this.sources.credentialsFor('cnb').flatMap(({ instance, credential }) => {
      const parsed = Token.safeParse(credential)
      if (!parsed.success) return []
      const saved = site({ baseUrl: parsed.data.payload.baseUrl ?? CLOUD, apiBaseUrl: parsed.data.payload.apiBaseUrl ?? API })
      const configured = site(this.sources.instanceSettings('cnb', instance) ?? {})
      return saved && configured && saved.baseUrl === configured.baseUrl && saved.apiBaseUrl === configured.apiBaseUrl
        ? [{ ...saved, token: parsed.data.payload.token }] : []
    })
  }

  async repoFor(location: RemoteLocation): Promise<PullRequestRepo | null> {
    // Public CNB is recognizable before the plugin is installed, so the UI can explain login.
    const origins = [...new Set([CLOUD, ...this.credentials().map((entry) => entry.baseUrl)])]
    for (const origin of origins.sort((a, b) => b.length - a.length)) {
      const url = new URL(origin)
      if (url.hostname !== location.host) continue
      const prefix = url.pathname.split('/').filter(Boolean)
      let path = location.path
      if (location.scheme !== 'ssh') {
        if (`${location.scheme}:` !== url.protocol || (location.port ?? (location.scheme === 'http' ? 80 : 443)) !== Number(url.port || (url.protocol === 'http:' ? 80 : 443))) continue
        if (!prefix.every((part, i) => part === path[i])) continue
        path = path.slice(prefix.length)
      }
      if (path.length < 2) continue
      return { host: 'cnb', owner: path.slice(0, -1).join('/'), name: path.at(-1) ?? '', ...(origin === CLOUD ? {} : { origin }) }
    }
    return null
  }

  async available(repo?: PullRequestRepo): Promise<boolean> {
    return this.credentials().some((entry) => !repo || entry.baseUrl === (repo.origin ?? CLOUD))
  }

  accountFor(_repo: PullRequestRepo): string | null { return null }

  async defaultBranch(repo: PullRequestRepo): Promise<string> { return (await this.choose(repo)).branch }

  async pull(repo: PullRequestRepo, number: number): Promise<HostPull> {
    return pullOf(repo, Pull.parse(await this.call(repo, 'GET', `${repoPath(repo)}/-/pulls/${number}`)))
  }

  async pullsByHead(repo: PullRequestRepo, branch: string): Promise<HostPull[]> {
    // CNB cannot filter this list by source branch. It is sorted by recent activity,
    // so a short best-effort lookup keeps normal creation checks cheap; createPull
    // still handles a stale result with CNB's conflict response.
    const rows = await this.pages(repo, `${repoPath(repo)}/-/pulls?state=all&order_by=-updated_at`, Pull, PULL_LOOKUP_PAGES, true)
    return rows.filter((row) => refName(row.head.ref) === branch && row.head.repo?.path === `${repo.owner}/${repo.name}`).map((row) => pullOf(repo, row))
  }

  async createPull(repo: PullRequestRepo, fields: CreatePullFields): Promise<HostPull> {
    if (fields.draft) throw new HostError('request-failed', 'CNB 暂不支持通过 Antumi 创建草稿 PR。')
    return pullOf(repo, Pull.parse(await this.call(repo, 'POST', `${repoPath(repo)}/-/pulls`, {
      title: fields.title, body: fields.body, head: fields.head, base: fields.base, head_repo: `${repo.owner}/${repo.name}`
    })))
  }

  async checks(repo: PullRequestRepo, pull: Pick<HostPull, 'headSha' | 'pipeline'>): Promise<PullRequestCheck[]> {
    if (!pull.headSha) return []
    // Read the exact head commit, so a concurrent push cannot attach another commit's checks.
    const statuses = z.array(CommitStatus).parse(await this.call(repo, 'GET', `${repoPath(repo)}/-/git/commit-statuses/${encodeURIComponent(pull.headSha)}`))
    return statuses.map((status) => {
      const state = status.state === 'success' ? 'success' : ['failure', 'error'].includes(status.state) ? 'failure' : status.state === 'skipped' ? 'skipped' : 'queued'
      return { id: status.context, name: status.context, state, url: checkUrl(status.target_url), completedAt: state === 'queued' ? null : at(status.updated_at), ...(state === 'queued' ? {} : { conclusion: status.state.slice(0, 50) }) }
    })
  }

  async reviews(repo: PullRequestRepo, number: number): Promise<PullRequestReview[]> {
    const reviews = await this.reviewRows(repo, number)
    return reviews.flatMap((review): PullRequestReview[] => {
      if (!['approved', 'changes_requested', 'commented', 'dismissed'].includes(review.state)) return []
      const state = review.state === 'approved' ? 'approved' : review.state === 'changes_requested' ? 'changes_requested' : 'commented'
      return [{ id: `review:${review.id}`, author: review.author.username.slice(0, 100), state, body: (review.body ?? '').slice(0, 20_000), submittedAt: at(review.updated_at) ?? at(review.created_at) ?? 0 }]
    })
  }

  async comments(repo: PullRequestRepo, number: number): Promise<PullRequestComment[]> {
    const path = `${repoPath(repo)}/-/pulls/${number}`
    const [comments, reviews] = await Promise.all([this.pages(repo, `${path}/comments`, Comment), this.reviewRows(repo, number)])
    const inline: PullRequestComment[] = []
    // Sequential review reads keep a large discussion from starting hundreds of requests at once.
    for (const review of reviews.filter((entry) => entry.state !== 'pending')) {
      const rows = await this.pages(repo, `${path}/reviews/${encodeURIComponent(review.id)}/comments`, InlineComment)
      inline.push(...rows.filter((row) => row.review_state !== 'pending').map((row) => ({
        ...this.comment(repo, number, row), id: `comment:${row.id}`, path: row.path?.slice(0, 2000) || null, line: row.end_line || row.start_line || null, reviewId: `review:${review.id}`
      })))
    }
    return [...new Map([...comments.map((row) => this.comment(repo, number, row)), ...inline].map((row) => [row.id, row])).values()]
  }

  private comment(repo: PullRequestRepo, number: number, row: z.infer<typeof Comment>): PullRequestComment {
    return { id: `comment:${row.id}`, author: row.author.username.slice(0, 100), body: row.body.slice(0, 20_000), createdAt: at(row.created_at) ?? 0, path: null, line: null, resolved: null, url: pageUrl(repo, number) }
  }

  // A status context is not a build job ID; its link remains available in the handoff.
  async jobLogTail(): Promise<null> { return null }

  // OpenAPI's merge form has no expected-head SHA. Do not weaken the shared merge contract.
  async merge(): Promise<never> { throw new HostError('request-failed', '请在 CNB 页面合并 PR。') }

  // A refresh asks for reviews and comments together; both need the same review IDs.
  private async reviewRows(repo: PullRequestRepo, number: number): Promise<z.infer<typeof Review>[]> {
    const { credential } = await this.choose(repo)
    const key = `${keyOf(repo)}\0${number}\0${JSON.stringify(credential)}`
    const pending = this.readingReviews.get(key)
    if (pending) return pending
    const work = this.pages(repo, `${repoPath(repo)}/-/pulls/${number}/reviews`, Review)
    this.readingReviews.set(key, work)
    try { return await work } finally { this.readingReviews.delete(key) }
  }

  private async pages<T>(repo: PullRequestRepo, path: string, schema: z.ZodType<T>, maxPages = MAX_PAGES, allowPartial = false): Promise<T[]> {
    const rows: T[] = []
    for (let page = 1; page <= maxPages; page++) {
      const found = z.array(schema).parse(await this.call(repo, 'GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&page_size=${PAGE}`))
      rows.push(...found)
      if (found.length < PAGE) return rows
    }
    if (allowPartial) return rows
    throw new HostError('request-failed', 'CNB 返回的条目过多，暂时无法完整读取。')
  }

  private async choose(repo: PullRequestRepo): Promise<Choice> {
    repoPath(repo)
    const credentials = this.credentials().filter((entry) => entry.baseUrl === (repo.origin ?? CLOUD))
    const key = keyOf(repo)
    const cached = this.chosen.get(key)
    if (cached && this.now() - cached.at < CACHE_MS && credentials.some((entry) => same(entry, cached.credential))) return cached
    if (!credentials.length) throw new HostError('auth-failed', '请安装 CNB 插件，并在设置中登录这个 CNB 站点。')
    const pendingKey = `${key}\0${JSON.stringify(credentials)}`
    const pending = this.choosing.get(pendingKey)
    if (pending) return pending
    const work = this.pick(repo, credentials)
    this.choosing.set(pendingKey, work)
    try {
      const choice = await work
      this.chosen.set(key, choice)
      return choice
    } finally { this.choosing.delete(pendingKey) }
  }

  private async pick(repo: PullRequestRepo, credentials: Credential[]): Promise<Choice> {
    let readable: Credential | null = null
    let failure: unknown = new HostError('auth-failed', '没有可访问这个 CNB 仓库的凭据。')
    for (const credential of credentials) {
      try {
        const project = z.object({ access: z.string().optional() }).parse(await this.request(credential, 'GET', repoPath(repo)))
        readable ??= credential
        if (['Developer', 'Master', 'Owner'].includes(project.access ?? '')) { readable = credential; break }
      } catch (error) {
        if (!(error instanceof HostError) || !['auth-failed', 'forbidden', 'not-found'].includes(error.code)) throw error
        failure = error
      }
    }
    if (!readable) throw failure
    const head = z.object({ name: z.string().min(1) }).parse(await this.request(readable, 'GET', `${repoPath(repo)}/-/git/head`))
    return { credential: readable, branch: refName(head.name), at: this.now() }
  }

  private async call(repo: PullRequestRepo, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const { credential } = await this.choose(repo)
    try { return await this.request(credential, method, path, body) } catch (error) {
      if (error instanceof HostError && error.code === 'auth-failed') this.chosen.delete(keyOf(repo))
      throw error
    }
  }

  private async request(credential: Credential, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    if ((this.limitedUntil.get(credential.token) ?? 0) > this.now()) throw new HostError('rate-limited', 'CNB 请求过于频繁，请稍后重试。')
    try {
      const response = await this.fetch(`${credential.apiBaseUrl}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${credential.token}`, accept: 'application/vnd.cnb.api+json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401) throw new HostError('auth-failed', 'CNB 令牌无效或已过期，请重新登录。')
        if (response.status === 403) throw new HostError('forbidden', 'CNB 令牌或仓库角色缺少权限；仓库需要 repo-basic-info:r，PR 需要 repo-pr:r、repo-pr:rw，代码检查需要 repo-code:r，评审和评论需要 repo-notes:r。')
        if (response.status === 404) throw new HostError('not-found', 'CNB 仓库或 PR 不存在，或凭据无权查看。')
        if (response.status === 429) {
          const retry = response.headers.get('retry-after')
          const seconds = Number(retry)
          const until = retry && Number.isFinite(seconds) ? this.now() + Math.max(1, seconds) * 1000 : at(retry) ?? this.now() + 60_000
          this.limitedUntil.set(credential.token, until)
          throw new HostError('rate-limited', 'CNB 请求过于频繁，请稍后重试。')
        }
        if (response.status === 409) throw new HostError('request-failed', 'CNB 上这个分支已有 PR，或分支状态有冲突。')
        throw new HostError('request-failed', `CNB 返回 HTTP ${response.status}。`)
      }
      const reader = response.body?.getReader()
      if (!reader) throw new HostError('request-failed', 'CNB 返回了空响应。')
      const chunks: Uint8Array[] = []
      let bytes = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > MAX_BYTES) throw new HostError('request-failed', 'CNB 响应超过 5 MiB。')
          chunks.push(value)
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch (error) {
      if (error instanceof HostError) throw error
      // Fetch errors and malformed bodies may contain credentials or server-controlled text.
      throw new HostError('request-failed', '无法读取 CNB 的响应，请检查网络和站点地址后重试。')
    }
  }
}
