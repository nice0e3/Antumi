import { MAX_LISTED_AGENT_MARKDOWN, type AgentProfileMarkdownListing } from '@antumi/protocol'
import { Rejection } from './rejection'

const TIMEOUT_MS = 15_000
// Most refs are one segment; a few are `release/1.0`. Stop there rather than probe a long path.
const MAX_REF_TRIES = 3
const EXCLUDED_NAMES = new Set(['readme', 'changelog', 'contributing', 'license', 'code_of_conduct', 'security'])

type Target = { owner: string; repo: string; rest: string[] | null }

function parseFolderUrl(input: string): Target {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Rejection('markdown-folder-invalid')
  }
  if (url.protocol !== 'https:' || (url.hostname !== 'github.com' && url.hostname !== 'www.github.com')) throw new Rejection('markdown-folder-invalid')
  const parts = url.pathname.split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part) } catch { return part }
  })
  const [owner, rawRepo, kind, ...rest] = parts
  const repo = rawRepo?.replace(/\.git$/, '')
  if (!owner || !repo) throw new Rejection('markdown-folder-invalid')
  if (kind === undefined) return { owner, repo, rest: null }
  if (kind !== 'tree' || rest.length === 0) throw new Rejection('markdown-folder-invalid')
  return { owner, repo, rest }
}

async function github(path: string, fetchImpl: typeof fetch): Promise<Response> {
  try {
    return await fetchImpl(`https://api.github.com${path}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'Antumi' },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    throw new Rejection('markdown-url-failed', error instanceof Error ? error.message : String(error))
  }
}

function check(response: Response): void {
  if ((response.status === 403 || response.status === 429) && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after'))) {
    throw new Rejection('markdown-folder-rate-limited')
  }
  if (!response.ok && response.status !== 404) throw new Rejection('markdown-url-failed', `HTTP ${response.status}`)
}

type Tree = { tree?: { path?: string; type?: string }[]; truncated?: boolean }

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    throw new Rejection('markdown-url-failed', error instanceof Error ? error.message : String(error))
  }
}

function isTree(value: unknown): value is Tree {
  return typeof value === 'object' && value !== null
}

function wanted(path: string): boolean {
  const segments = path.split('/')
  const name = segments[segments.length - 1] ?? ''
  if (!/\.(md|markdown)$/i.test(name)) return false
  if (segments.slice(0, -1).some((segment) => segment.toLowerCase() === '.github')) return false
  return !EXCLUDED_NAMES.has(name.replace(/\.[^.]+$/, '').toLowerCase())
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

export async function listAgentMarkdown(input: string, fetchImpl: typeof fetch = fetch): Promise<AgentProfileMarkdownListing> {
  const { owner, repo, rest } = parseFolderUrl(input)
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  let ref: string
  let folder: string[]
  let tree: Tree | null = null

  if (rest === null) {
    const response = await github(base, fetchImpl)
    check(response)
    if (response.status === 404) throw new Rejection('markdown-folder-not-found')
    const info = await readJson(response)
    const branch = typeof info === 'object' && info !== null && 'default_branch' in info ? info.default_branch : null
    if (typeof branch !== 'string' || !branch) throw new Rejection('markdown-url-failed', 'no default branch')
    ref = branch
    folder = []
    const treeResponse = await github(`${base}/git/trees/${encodeURIComponent(ref)}?recursive=1`, fetchImpl)
    check(treeResponse)
    if (treeResponse.status === 404) throw new Rejection('markdown-folder-not-found')
    const body = await readJson(treeResponse)
    if (isTree(body)) tree = body
  } else {
    ref = ''
    folder = []
    for (let n = 1; n <= Math.min(MAX_REF_TRIES, rest.length); n++) {
      const candidate = rest.slice(0, n).join('/')
      const response = await github(`${base}/git/trees/${encodeURIComponent(candidate)}?recursive=1`, fetchImpl)
      check(response)
      if (response.status === 404) continue
      const body = await readJson(response)
      if (isTree(body)) tree = body
      ref = candidate
      folder = rest.slice(n)
      break
    }
    if (!tree) throw new Rejection('markdown-folder-not-found')
  }

  const prefix = folder.length ? `${folder.join('/')}/` : ''
  const paths = (tree?.tree ?? [])
    .filter((entry) => entry.type === 'blob' && typeof entry.path === 'string' && entry.path.startsWith(prefix) && wanted(entry.path))
    .map((entry) => entry.path ?? '')
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const truncated = paths.length > MAX_LISTED_AGENT_MARKDOWN || tree?.truncated === true
  const files = paths.slice(0, MAX_LISTED_AGENT_MARKDOWN).map((path) => ({
    path,
    name: path.split('/').pop() ?? path,
    url: `https://raw.githubusercontent.com/${owner}/${repo}/${encodePath(ref)}/${encodePath(path)}`,
  }))
  return { files, truncated }
}
