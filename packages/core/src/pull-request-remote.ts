import type { PullRequestRepo } from '@antumi/protocol'
import { gitOrNull } from './git-changes'
import { parseRemote, sshHostname } from './github-remote'

// Where a remote URL points, in any form git takes for a hosted repository: ssh with a colon or a
// scheme, http(s) with or without a login, a port, and a path of any depth (GitLab nests groups:
// group/sub/project). `host` is as written, which for ssh may be an alias from ~/.ssh/config.
export type RemoteLocation = { host: string; port: number | null; scheme: 'ssh' | 'http' | 'https'; path: string[] }

const FORMS: { pattern: RegExp; scheme?: 'ssh' }[] = [
  { pattern: /^[^@/\s]+@(?<host>[^:/\s]+):(?!\/)(?<path>[^\s]+)$/, scheme: 'ssh' },
  { pattern: /^ssh:\/\/(?:[^@/\s]+@)?(?<host>[^:/\s]+)(?::(?<port>\d{1,5}))?\/(?<path>[^\s]+)$/i, scheme: 'ssh' },
  { pattern: /^(?<scheme>https?):\/\/(?:[^@/\s]+@)?(?<host>[^:/\s]+)(?::(?<port>\d{1,5}))?\/(?<path>[^\s]+)$/i }
]
// A path segment as GitLab allows one; never `.` or `..`.
const SEGMENT = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,254}$/
const MAX_DEPTH = 20
// Hosts known for what they are, which ssh is never asked about.
const KNOWN_HOSTS = new Set(['github.com', 'gitlab.com', 'cnb.cool'])

export function parseRemoteLocation(url: string): RemoteLocation | null {
  const text = url.trim()
  for (const { pattern, scheme } of FORMS) {
    const groups = pattern.exec(text)?.groups
    if (!groups?.host || !groups.path) continue
    const path = groups.path.replace(/\/+$/, '').replace(/\.git$/, '').split('/')
    if (path.length < 2 || path.length > MAX_DEPTH || path.some((segment) => !SEGMENT.test(segment) || segment === '.' || segment === '..')) return null
    const port = groups.port ? Number(groups.port) : null
    if (port !== null && (port < 1 || port > 65_535)) return null
    return { host: groups.host.toLowerCase(), port, scheme: scheme ?? (groups.scheme?.toLowerCase() === 'http' ? 'http' : 'https'), path }
  }
  return null
}

// Recognizes hosts and configured instances locally; an unknown host is never asked.
export type PullRequestRemotes = { repoFor(location: RemoteLocation): Promise<PullRequestRepo | null> }

// The repository `remote` of the repo at `dir` names on a host pull requests can be opened on:
// the URL as configured, before any `url.<base>.insteadOf` rewrites it for fetching. An ssh host
// alias counts as the host ssh resolves it to, as people signed in to two accounts set up.
export async function pullRequestRemote(dir: string, hosts: PullRequestRemotes | null, remote = 'origin', resolveSsh: (alias: string) => Promise<string | null> = sshHostname): Promise<PullRequestRepo | null> {
  const url = await gitOrNull(dir, ['config', '--get', `remote.${remote}.url`])
  const location = url ? parseRemoteLocation(url) : null
  if (!url || !location) return null
  const host = location.scheme !== 'ssh' || KNOWN_HOSTS.has(location.host) ? location.host : await resolveSsh(location.host)
  if (!host) return null
  if (host === 'github.com') {
    // GitHub's own rules for what an owner and a name may be, as before.
    const parsed = parseRemote(url)
    return parsed ? { host: 'github', owner: parsed.owner, name: parsed.name } : null
  }
  return hosts ? hosts.repoFor({ ...location, host }) : null
}
