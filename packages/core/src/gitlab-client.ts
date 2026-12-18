import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { PullRequestCheck, PullRequestComment, PullRequestMergeMethod, PullRequestRepo, PullRequestReview } from '@antumi/protocol'
import { planLaunch } from '@antumi/protocol/node'
import { HostError, isoTime as at, readTail, type CreatePullFields, type HostPull, type PullRequestHost } from './pull-request-host'
import type { PullRequestRemotes, RemoteLocation } from './pull-request-remote'
import type { SourceService } from './source-service'

const execFileAsync = promisify(execFile)
export const GITLAB_COM = 'https://gitlab.com'
const TIMEOUT_MS = 15_000
const CREDENTIAL_MS = 5 * 60_000
const CHOICE_MS = 60 * 60_000
// Below this many calls left in the window (or a tenth of it, for a small one), reads stop until
// it resets: GitLab's windows are a minute on gitlab.com, an instance's admin sets theirs.
const RATE_LIMIT_FLOOR = 50
const PAGE = 100
const MAX_PAGES = 5
const LOG_LINES = 150
const MAX_LOG_BYTES = 256 * 1024
// Developer: may push branches and open merge requests.
const DEVELOPER = 30
// What the GitLab source plugin calls itself and the setting naming its instance.
const PLUGIN = 'gitlab'
const BASE_URL = 'baseUrl'

// glab reads a token from these before its own config, for whatever host it is asked about; they
// are kept from it, so a token is only ever the one configured for that host.
const GLAB_TOKEN_ENV = ['GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN', 'GLAB_TOKEN', 'GITLAB_HOST', 'GL_HOST', 'GITLAB_URI', 'GITLAB_API_HOST']
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::\d{1,5})?$/

type Credential = { source: 'gitlab-plugin' | 'glab'; origin: string; login: string | null; token: string }
// What glab is signed in to for a host: its token, and where its API is.
export type GlabHost = { token: string; origin: string }
type Dependencies = { glab?: (host: string, signal: AbortSignal) => Promise<GlabHost | null>; fetch?: typeof fetch; now?: () => number }
type Method = 'GET' | 'POST' | 'PUT'
type Sources = Pick<SourceService, 'credentialsFor' | 'instanceSettings'>

const TokenCredential = z.object({ kind: z.literal('token'), payload: z.object({ token: z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/) }) })
const Token = TokenCredential.shape.payload.shape.token
const Access = z.object({ access_level: z.number() }).nullable().optional().catch(null)
const Project = z.object({
  id: z.number(),
  default_branch: z.string().min(1),
  permissions: z.object({ project_access: Access, group_access: Access }).partial().nullable().optional().catch(null)
})
const User = z.object({ id: z.number(), username: z.string() })
const MergeRequest = z.object({
  iid: z.number().int().positive(),
  web_url: z.string(),
  state: z.string(),
  draft: z.boolean().optional(),
  work_in_progress: z.boolean().optional(),
  title: z.string(),
  sha: z.string().nullable().optional(),
  source_branch: z.string(),
  target_branch: z.string(),
  source_project_id: z.number().nullable().optional(),
  project_id: z.number().nullable().optional(),
  has_conflicts: z.boolean().nullable().optional(),
  detailed_merge_status: z.string().nullable().optional(),
  merge_status: z.string().nullable().optional(),
  merged_at: z.string().nullable().optional(),
  updated_at: z.string(),
  head_pipeline: z.object({ id: z.number() }).nullable().optional().catch(null)
})
const Job = z.object({
  id: z.number(),
  name: z.string(),
  stage: z.string().optional(),
  status: z.string(),
  allow_failure: z.boolean().optional().catch(false),
  web_url: z.string().nullable().optional(),
  finished_at: z.string().nullable().optional()
})
const Bridge = Job.extend({ downstream_pipeline: z.object({ web_url: z.string().nullable().optional() }).nullable().optional().catch(null) })
const Approvals = z.object({ approved_by: z.array(z.object({ user: User, approved_at: z.string().nullable().optional() }).catch({ user: { id: 0, username: '' } })).catch([]) })
const Reviewer = z.object({ user: User, state: z.string().optional(), created_at: z.string().nullable().optional() })
const Note = z.object({
  id: z.number(),
  body: z.string().nullable().optional(),
  author: z.object({ username: z.string() }).nullable().optional(),
  created_at: z.string(),
  system: z.boolean().optional().catch(false),
  resolvable: z.boolean().optional().catch(false),
  resolved: z.boolean().nullable().optional(),
  position: z.object({ new_path: z.string().nullable().optional(), old_path: z.string().nullable().optional(), new_line: z.number().nullable().optional(), old_line: z.number().nullable().optional() }).nullable().optional().catch(null)
})
const Discussion = z.object({ id: z.string(), notes: z.array(Note.nullable().catch(null)).catch([]) })
type DiscussionNote = z.infer<typeof Note>

// GitLab's error body: `message` as a sentence, a list, or fields with their lists; or `error`.
export function gitlabDetail(text: string): string {
  try {
    const body: unknown = JSON.parse(text)
    const parts: string[] = []
    const walk = (value: unknown, key?: string) => {
      if (typeof value === 'string') parts.push(key && !/^\d+$/.test(key) && key !== 'message' && key !== 'error' && key !== 'base' ? `${key} ${value}` : value)
      else if (Array.isArray(value)) value.forEach((entry) => walk(entry, key))
      else if (value && typeof value === 'object') Object.entries(value).forEach(([name, entry]) => walk(entry, name))
    }
    const parsed = z.object({ message: z.unknown().optional(), error: z.unknown().optional(), error_description: z.unknown().optional() }).safeParse(body)
    if (parsed.success) [parsed.data.message, parsed.data.error_description ?? parsed.data.error].forEach((value) => walk(value))
    return parts.filter((part) => part.trim()).join('：').slice(0, 500)
  } catch {
    return ''
  }
}

// `scheme://host[:port][/path]`, no trailing slash: the form an instance is compared in.
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) return null
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

const originOf = (repo: PullRequestRepo) => normalizeOrigin(repo.origin ?? GITLAB_COM) ?? GITLAB_COM
const projectId = (repo: PullRequestRepo) => encodeURIComponent(`${repo.owner}/${repo.name}`)
const repoKey = (repo: PullRequestRepo) => `${originOf(repo)}\0${repo.owner}/${repo.name}`.toLowerCase()
const defaultPort = (scheme: string) => (scheme === 'http' || scheme === 'http:' ? 80 : 443)

function pullOf(data: z.infer<typeof MergeRequest>): HostPull {
  const state = data.state === 'merged' ? 'merged' : data.state === 'closed' ? 'closed' : 'open'
  return {
    number: data.iid,
    url: data.web_url,
    state,
    draft: data.draft ?? data.work_in_progress ?? false,
    title: data.title,
    headSha: data.sha ?? '',
    headRef: data.source_branch,
    headOwner: null,
    base: data.target_branch,
    mergeable: mergeableOf(data),
    mergedAt: at(data.merged_at),
    updatedAt: at(data.updated_at) ?? 0,
    pipeline: data.head_pipeline?.id ?? null
  }
}

// Conflicts as GitHub's `mergeable` means them: whether the branches merge, not whether approvals
// or a pipeline still stand in the way. Still being worked out, or needing a rebase the project's
// fast-forward rule asks for, is neither.
function mergeableOf(data: z.infer<typeof MergeRequest>): HostPull['mergeable'] {
  const detailed = data.detailed_merge_status
  if (data.has_conflicts === true || detailed === 'conflict' || data.merge_status === 'cannot_be_merged') return 'conflicting'
  if (detailed) return ['unchecked', 'checking', 'preparing', 'approvals_syncing', 'need_rebase', 'not_open'].includes(detailed) ? 'unknown' : 'mergeable'
  return data.merge_status === 'can_be_merged' ? 'mergeable' : 'unknown'
}

function jobCheck(job: z.infer<typeof Bridge>, prefix: 'job' | 'bridge'): PullRequestCheck {
  const finished = (state: PullRequestCheck['state'], conclusion: string): Pick<PullRequestCheck, 'state' | 'completedAt' | 'conclusion'> => ({ state, completedAt: at(job.finished_at), conclusion })
  const ended = (() => {
    switch (job.status) {
      case 'success': return finished('success', 'success')
      case 'failed': return job.allow_failure ? finished('neutral', 'allowed_failure') : finished('failure', 'failure')
      case 'canceled': return finished('failure', 'cancelled')
      case 'skipped': return finished('skipped', 'skipped')
      case 'manual': return finished('skipped', 'manual')
      case 'running': case 'canceling': return { state: 'running' as const, completedAt: null }
      default: return { state: 'queued' as const, completedAt: null }
    }
  })()
  // A trigger job's own page has no log; its downstream pipeline is what to look at.
  const url = (prefix === 'bridge' ? job.downstream_pipeline?.web_url : null) ?? job.web_url ?? null
  return { id: `${prefix}:${job.id}`, name: job.name.slice(0, 200), url, ...ended }
}

async function glabRun(args: string[], signal: AbortSignal): Promise<string | null> {
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, NO_PROMPT: '1', GLAB_NO_PROMPT: '1', GLAB_CHECK_UPDATE: 'false', GLAB_SEND_TELEMETRY: 'false', GIT_TERMINAL_PROMPT: '0' }
    for (const name of GLAB_TOKEN_ENV) delete env[name]
    const launch = planLaunch('glab', args, process.cwd(), env)
    const pending = execFileAsync(launch.file, launch.args, {
      env: launch.env, encoding: 'utf8', windowsHide: true, timeout: 5_000, maxBuffer: 64 * 1024, signal
    })
    // Read-only probes have no input. Some Windows launchers wait for EOF before exiting.
    pending.child.stdin?.end()
    const { stdout } = await pending
    return stdout.trim() || null
  } catch {
    return null
  }
}

// What the GitLab CLI holds for a host in its own config: the token, and its API's protocol and
// host where they differ from the host's own (`glab config get … --host`).
export async function glabHost(host: string, signal: AbortSignal): Promise<GlabHost | null> {
  if (!HOST.test(host)) return null
  const token = Token.safeParse(await glabRun(['config', 'get', 'token', '--host', host], signal))
  if (!token.success) return null
  const [protocol, apiHost] = await Promise.all([glabRun(['config', 'get', 'api_protocol', '--host', host], signal), glabRun(['config', 'get', 'api_host', '--host', host], signal)])
  const origin = normalizeOrigin(`${protocol === 'http' ? 'http' : 'https'}://${apiHost && HOST.test(apiHost) ? apiHost : host}`)
  return origin ? { token: token.data, origin } : null
}

// The lines as a person reads them: what a carriage return overwrote gone, no colours, no section
// markers. The runner's cleanup after the failure is left out, keeping its closing verdict.
export function gitlabLogTail(text: string, lines: number): string {
  const kept: string[] = []
  let cleanup = false
  for (const raw of text.split('\n')) {
    if (/section_start:\d+:cleanup_file_variables/.test(raw)) cleanup = true
    const line = (raw.split('\r').filter((part) => part.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim() !== '').pop() ?? '')
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
      .replace(/section_(?:start|end):\d+:[A-Za-z0-9_.-]+(?:\[[^\]]*\])?/g, '')
    if (/section_end:\d+:cleanup_file_variables/.test(raw)) { cleanup = false; continue }
    if (!cleanup || /^ERROR: Job failed/.test(line)) kept.push(line)
  }
  while (kept.length > 0 && kept[kept.length - 1]?.trim() === '') kept.pop()
  return kept.slice(-lines).join('\n')
}

// GitLab's REST API (v4) for merge requests, on gitlab.com and on instances the user signed in to:
// tokens the GitLab source plugin stores (each for the instance in its baseUrl setting), then the
// GitLab CLI's for the repo's host. Each project goes by the first that may push to it (Developer
// or above), else the first that can read it. A token goes only to the instance it was configured
// for; every request follows no redirect and gives up after TIMEOUT_MS; tokens never leave this class.
export class GitLabClient implements PullRequestHost, PullRequestRemotes {
  private readonly readGlab: NonNullable<Dependencies['glab']>
  private readonly fetch: typeof fetch
  private readonly now: () => number
  private plugin: { list: Credential[]; at: number } | null = null
  private readonly glab = new Map<string, { found: GlabHost | null; at: number }>()
  private readonly chosen = new Map<string, { credential: Credential; defaultBranch: string; at: number }>()
  private readonly choosing = new Map<string, Promise<{ credential: Credential; defaultBranch: string }>>()
  private readonly limitedUntil = new Map<string, number>()
  private readonly discussionsCache = new Map<string, { at: number; work: Promise<z.infer<typeof Discussion>[]> }>()

  constructor(private readonly sources: Sources, dependencies: Dependencies = {}) {
    this.readGlab = dependencies.glab ?? glabHost
    this.fetch = dependencies.fetch ?? fetch
    this.now = dependencies.now ?? Date.now
  }

  // The project a remote names, when it is on gitlab.com or on an instance a credential is for:
  // same host, and over http(s) the same port and the path the instance is installed under. ssh
  // reaches an instance at its host alone. Nothing is asked of the network.
  async repoFor(location: RemoteLocation): Promise<PullRequestRepo | null> {
    const project = (origin: string, path: readonly string[]): PullRequestRepo | null => {
      const name = path.at(-1)
      if (path.length < 2 || !name) return null
      return { host: 'gitlab', owner: path.slice(0, -1).join('/'), name, ...(origin === GITLAB_COM ? {} : { origin }) }
    }
    const under = (origin: string): readonly string[] | null => {
      const url = new URL(origin)
      if (url.hostname !== location.host) return null
      if (location.scheme === 'ssh') return location.path
      if ((url.port ? Number(url.port) : defaultPort(url.protocol)) !== (location.port ?? defaultPort(location.scheme))) return null
      const prefix = url.pathname.split('/').filter(Boolean)
      return prefix.every((segment, index) => location.path[index]?.toLowerCase() === segment.toLowerCase()) ? location.path.slice(prefix.length) : null
    }
    if (location.host === 'gitlab.com') return project(GITLAB_COM, location.path)
    for (const origin of new Set(this.pluginCredentials().map((credential) => credential.origin))) {
      const path = under(origin)
      if (path) return project(origin, path)
    }
    // glab names a host as it was signed in to, with its port when it has one.
    const withPort = location.port && location.scheme !== 'ssh' ? await this.glabFor(`${location.host}:${location.port}`) : null
    const glab = withPort ?? await this.glabFor(location.host)
    if (!glab) return null
    const path = location.scheme === 'ssh' ? location.path : under(glab.origin) ?? location.path
    return project(glab.origin, path)
  }

  async available(repo?: PullRequestRepo): Promise<boolean> {
    return (await this.credentialsFor(repo ? originOf(repo) : GITLAB_COM)).length > 0
  }

  accountFor(repo: PullRequestRepo): string | null {
    return this.chosen.get(repoKey(repo))?.credential.login ?? null
  }

  async defaultBranch(repo: PullRequestRepo): Promise<string> {
    return (await this.choose(repo)).defaultBranch
  }

  async pull(repo: PullRequestRepo, number: number): Promise<HostPull> {
    return pullOf(MergeRequest.parse(await this.call(repo, 'GET', `/projects/${projectId(repo)}/merge_requests/${number}`)))
  }

  // A fork's merge request into this project has the same source branch name; only this project's own count.
  async pullsByHead(repo: PullRequestRepo, branch: string): Promise<HostPull[]> {
    const query = new URLSearchParams({ source_branch: branch, state: 'all', order_by: 'updated_at', sort: 'desc', per_page: '10' })
    const found = z.array(MergeRequest).parse(await this.call(repo, 'GET', `/projects/${projectId(repo)}/merge_requests?${query}`))
    return found.filter((entry) => entry.source_branch === branch && (entry.source_project_id ?? null) === (entry.project_id ?? null)).map(pullOf)
  }

  // A draft is one whose title says so.
  async createPull(repo: PullRequestRepo, fields: CreatePullFields): Promise<HostPull> {
    const title = fields.draft && !/^\s*(?:\[?draft\]?:?|\(draft\))\s/i.test(fields.title) ? `Draft: ${fields.title}` : fields.title
    return pullOf(MergeRequest.parse(await this.call(repo, 'POST', `/projects/${projectId(repo)}/merge_requests`, { source_branch: fields.head, target_branch: fields.base, title, description: fields.body })))
  }

  // The head pipeline's jobs and trigger jobs, latest attempt of each. The pipeline, not the head
  // commit: a merged-results pipeline runs on a commit of its own.
  async checks(repo: PullRequestRepo, pull: Pick<HostPull, 'headSha' | 'pipeline'>): Promise<PullRequestCheck[]> {
    if (!pull.pipeline) return []
    const base = `/projects/${projectId(repo)}/pipelines/${pull.pipeline}`
    const [jobs, bridges] = await Promise.all([
      this.pages(repo, `${base}/jobs`, Job),
      this.pages(repo, `${base}/bridges`, Bridge).catch((error: unknown) => { if (error instanceof HostError && error.code === 'not-found') return []; throw error })
    ])
    return [...jobs.map((job) => jobCheck(job, 'job')), ...bridges.map((bridge) => jobCheck(bridge, 'bridge'))]
  }

  // Approvals, and reviewers asking for changes where the instance says (GitLab 16.x on). A
  // request for changes is told apart from a later one by the system note it left, when there is one.
  async reviews(repo: PullRequestRepo, number: number): Promise<PullRequestReview[]> {
    const base = `/projects/${projectId(repo)}/merge_requests/${number}`
    const optional = <T>(work: Promise<T>, none: T) => work.catch((error: unknown) => { if (error instanceof HostError && (error.code === 'not-found' || error.code === 'forbidden')) return none; throw error })
    const [approvals, reviewers, discussions] = await Promise.all([
      optional(this.call(repo, 'GET', `${base}/approvals`).then((data) => Approvals.parse(data).approved_by), []),
      optional(this.call(repo, 'GET', `${base}/reviewers`).then((data) => z.array(Reviewer.nullable().catch(null)).parse(data)), []),
      this.discussions(repo, number)
    ])
    const notes = discussions.flatMap((discussion) => discussion.notes).filter((note) => note !== null)
    const approved: PullRequestReview[] = approvals.filter((entry) => entry.user.id > 0).map((entry) => ({
      id: `approval:${entry.user.id}`, author: entry.user.username, state: 'approved', body: '', submittedAt: at(entry.approved_at) ?? 0, association: 'MEMBER'
    }))
    const asking: PullRequestReview[] = reviewers.flatMap((entry) => {
      if (entry?.state !== 'requested_changes') return []
      const said = notes.filter((note) => note.system && note.author?.username === entry.user.username && /requested changes/i.test(note.body ?? '')).sort((a, b) => b.id - a.id)[0]
      return [{ id: `changes:${entry.user.id}:${said?.id ?? 0}`, author: entry.user.username, state: 'changes_requested', body: '', submittedAt: at(said?.created_at) ?? at(entry.created_at) ?? 0, association: 'MEMBER' }]
    })
    return [...approved, ...asking]
  }

  // Every note people wrote, on the diff (with its path and line) or on the merge request; GitLab's
  // own system notes are left out. Resolved is the thread's.
  async comments(repo: PullRequestRepo, number: number): Promise<PullRequestComment[]> {
    const page = `${originOf(repo)}/${repo.owner}/${repo.name}/-/merge_requests/${number}`
    return (await this.discussions(repo, number)).flatMap((discussion) => discussion.notes.flatMap((note) => (note && !note.system ? [commentOf(note, page)] : [])))
  }

  // The end of a CI job's log. GitLab may answer with a redirect to where it archived the log: that
  // one is followed by hand, over https or to the instance itself, and without the token.
  async jobLogTail(repo: PullRequestRepo, jobId: string, lines = LOG_LINES): Promise<string | null> {
    if (!/^\d{1,20}$/.test(jobId)) return null
    const { credential } = await this.choose(repo)
    if (this.now() < (this.limitedUntil.get(credential.token) ?? 0)) return null
    try {
      const response = await this.fetch(`${credential.origin}/api/v4/projects/${projectId(repo)}/jobs/${jobId}/trace`, {
        method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { authorization: `Bearer ${credential.token}`, 'user-agent': 'Antumi' }
      })
      this.noteRateLimit(credential, response)
      let log: Response = response
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        const location = archivedLog(response, credential.origin)
        if (!location) return null
        log = await this.fetch(location, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'Antumi' } })
      }
      if (!log.ok || !log.body) { await log.body?.cancel(); return null }
      return gitlabLogTail(await readTail(log.body, MAX_LOG_BYTES), lines) || null
    } catch {
      return null
    }
  }

  // Merges only while the head is still `sha` (GitLab refuses with 409 when it moved), squashing or
  // not; the source branch stays, as the worktree holds it.
  async merge(repo: PullRequestRepo, number: number, method: PullRequestMergeMethod, sha: string): Promise<void> {
    if (method === 'rebase') throw new HostError('request-failed', 'GitLab 的合并请求不能单独选择变基合并，请用 Squash 或合并提交。')
    await this.call(repo, 'PUT', `/projects/${projectId(repo)}/merge_requests/${number}/merge`, { sha, squash: method === 'squash', should_remove_source_branch: false })
  }

  // Both reviews and comments read the threads; one fetch serves a refresh.
  private discussions(repo: PullRequestRepo, number: number): Promise<z.infer<typeof Discussion>[]> {
    const key = `${repoKey(repo)}#${number}`
    const cached = this.discussionsCache.get(key)
    if (cached && this.now() - cached.at < 5_000) return cached.work
    const work = this.pages(repo, `/projects/${projectId(repo)}/merge_requests/${number}/discussions`, Discussion)
    this.discussionsCache.set(key, { at: this.now(), work })
    work.catch(() => this.discussionsCache.delete(key))
    return work
  }

  private async pages<T extends z.ZodType>(repo: PullRequestRepo, path: string, item: T): Promise<z.infer<T>[]> {
    const all: z.infer<T>[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = z.array(item).parse(await this.call(repo, 'GET', `${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`))
      all.push(...batch)
      if (batch.length < PAGE) break
    }
    return all
  }

  private pluginCredentials(): Credential[] {
    if (this.plugin && this.now() - this.plugin.at < CREDENTIAL_MS) return this.plugin.list
    const list = this.sources.credentialsFor(PLUGIN).flatMap(({ instance, credential }): Credential[] => {
      const parsed = TokenCredential.safeParse(credential)
      const origin = normalizeOrigin(this.sources.instanceSettings(PLUGIN, instance)?.[BASE_URL] || GITLAB_COM)
      return parsed.success && origin ? [{ source: 'gitlab-plugin', origin, login: null, token: parsed.data.payload.token }] : []
    })
    this.plugin = { list, at: this.now() }
    return list
  }

  private async glabFor(host: string): Promise<GlabHost | null> {
    const key = host.toLowerCase()
    const cached = this.glab.get(key)
    if (cached && this.now() - cached.at < CREDENTIAL_MS) return cached.found
    const found = await this.readGlab(key, AbortSignal.timeout(TIMEOUT_MS)).catch(() => null)
    this.glab.set(key, { found, at: this.now() })
    return found
  }

  // Every credential for an instance: the plugin's for it, then glab's for its host, when glab
  // says its API is that same instance.
  private async credentialsFor(origin: string): Promise<Credential[]> {
    const url = new URL(origin)
    await this.glabFor(url.host)
    // Any host glab knows whose API is this instance counts, as one repoFor found by its ssh host.
    const glab = [...this.glab.values()].flatMap(({ found }): Credential[] => (found?.origin === origin ? [{ source: 'glab', origin, login: null, token: found.token }] : []))
    return [...this.pluginCredentials().filter((credential) => credential.origin === origin), ...glab]
      .filter((credential, index, all) => all.findIndex((other) => other.token === credential.token) === index)
  }

  private async choose(repo: PullRequestRepo): Promise<{ credential: Credential; defaultBranch: string }> {
    const key = repoKey(repo)
    const cached = this.chosen.get(key)
    if (cached && this.now() - cached.at < CHOICE_MS) return cached
    const running = this.choosing.get(key)
    if (running) return running
    const work = this.chooseInner(repo).finally(() => this.choosing.delete(key))
    this.choosing.set(key, work)
    return work
  }

  private async chooseInner(repo: PullRequestRepo): Promise<{ credential: Credential; defaultBranch: string }> {
    const origin = originOf(repo)
    const list = await this.credentialsFor(origin)
    if (list.length === 0) throw new HostError('auth-failed', `这台电脑上没有 ${new URL(origin).host} 的 GitLab 凭据：登录 glab，或在 设置 → 集成 → GitLab 登录。`)
    let readable: { credential: Credential; defaultBranch: string } | null = null
    let failure: unknown = null
    for (const credential of list) {
      try {
        const data = Project.parse(await this.json(credential, 'GET', `/projects/${projectId(repo)}`))
        const found = { credential, defaultBranch: data.default_branch }
        const level = Math.max(data.permissions?.project_access?.access_level ?? 0, data.permissions?.group_access?.access_level ?? 0)
        if (level >= DEVELOPER) return this.keepChoice(repo, found)
        readable ??= found
      } catch (error) {
        if (error instanceof HostError && error.code === 'rate-limited') throw error
        failure ??= error
      }
    }
    if (readable) return this.keepChoice(repo, readable)
    throw failure ?? new HostError('not-found', 'GitLab 上没有这个项目，或凭据看不到它。')
  }

  private keepChoice(repo: PullRequestRepo, found: { credential: Credential; defaultBranch: string }): { credential: Credential; defaultBranch: string } {
    this.chosen.set(repoKey(repo), { ...found, at: this.now() })
    return found
  }

  private async call(repo: PullRequestRepo, method: Method, path: string, body?: unknown): Promise<unknown> {
    const { credential } = await this.choose(repo)
    try {
      return await this.json(credential, method, path, body)
    } catch (error) {
      if (error instanceof HostError && error.code === 'auth-failed') this.chosen.delete(repoKey(repo))
      throw error
    }
  }

  // Always to the credential's own instance: the path is GitLab's, the origin the token's.
  private async json(credential: Credential, method: Method, path: string, body?: unknown): Promise<unknown> {
    const limited = this.limitedUntil.get(credential.token) ?? 0
    if (this.now() < limited) throw new HostError('rate-limited', `GitLab 的请求额度用完了，${new Date(limited).toLocaleTimeString()} 后恢复。`)
    let response: Response
    try {
      response = await this.fetch(`${credential.origin}/api/v4${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/json', authorization: `Bearer ${credential.token}`, 'user-agent': 'Antumi', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    } catch (error) {
      throw new HostError('request-failed', error instanceof Error ? error.message : String(error))
    }
    this.noteRateLimit(credential, response)
    if (response.ok) return response.status === 204 ? null : await response.json()
    const detail = gitlabDetail(await response.text().catch(() => ''))
    throw this.failure(credential, response, detail)
  }

  private limit(credential: Credential, until: number): void {
    this.limitedUntil.set(credential.token, Math.max(this.limitedUntil.get(credential.token) ?? 0, until))
  }

  private noteRateLimit(credential: Credential, response: Response): void {
    if (!response.headers.has('ratelimit-remaining')) return
    const remaining = Number(response.headers.get('ratelimit-remaining'))
    const reset = Number(response.headers.get('ratelimit-reset'))
    const size = Number(response.headers.get('ratelimit-limit'))
    const floor = Number.isFinite(size) && size > 0 ? Math.min(RATE_LIMIT_FLOOR, Math.ceil(size / 10)) : RATE_LIMIT_FLOOR
    if (Number.isFinite(remaining) && remaining < floor && reset > 0) this.limit(credential, reset * 1000)
  }

  private failure(credential: Credential, response: Response, detail: string): HostError {
    const { status } = response
    if (status === 401) {
      this.plugin = null
      this.glab.clear()
      return new HostError('auth-failed', detail && !/^401/.test(detail) ? `GitLab 不认这个凭据：${detail}` : 'GitLab 不认这个凭据，请重新登录。')
    }
    if (status === 429) {
      const retry = Number(response.headers.get('retry-after'))
      const reset = Number(response.headers.get('ratelimit-reset'))
      if (retry > 0) this.limit(credential, this.now() + retry * 1000)
      else if (reset > 0) this.limit(credential, reset * 1000)
      return new HostError('rate-limited', 'GitLab 的请求额度用完了，稍后再试。')
    }
    if (status === 403) return new HostError('forbidden', detail && !/^403/.test(detail) ? `GitLab 拒绝了：${detail}` : 'GitLab 拒绝了：这个凭据没有这个项目合并请求的权限。')
    if (status === 404) return new HostError('not-found', 'GitLab 上没有这个项目或合并请求，或凭据看不到它。')
    return new HostError('request-failed', detail ? `GitLab 返回 ${status}：${detail}` : `GitLab 返回 ${status}。`)
  }
}

function commentOf(note: DiscussionNote, page: string): PullRequestComment {
  const position = note.position
  const path = position ? position.new_path ?? position.old_path ?? null : null
  return {
    id: `note:${note.id}`,
    author: note.author?.username ?? '',
    path,
    line: path ? position?.new_line ?? position?.old_line ?? null : null,
    body: (note.body ?? '').slice(0, 20_000),
    url: `${page}#note_${note.id}`,
    resolved: note.resolvable ? note.resolved ?? false : null,
    createdAt: at(note.created_at) ?? 0
  }
}

// Where GitLab archived a job's log, if the redirect goes over https, or to the instance itself.
function archivedLog(response: Response, origin: string): string | null {
  try {
    const url = new URL(response.headers.get('location') ?? '', origin)
    return url.protocol === 'https:' || url.origin === new URL(origin).origin ? url.href : null
  } catch {
    return null
  }
}
