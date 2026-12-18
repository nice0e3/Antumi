import { PULL_REQUEST_GITLAB, PULL_REQUEST_CNB, PULL_REQUEST_HOSTS, type PullRequestEligibility, type PullRequestHostKind, type PullRequestLink } from '@antumi/protocol'
import { Rejection } from './rejection'

// What of the pull requests a client is sent, by the hosts it said it reads (system.hello `reads`).
// A client from before GitLab refuses a link on it, and with it the whole answer it came in
// (every task's links, on connecting), so it is sent none: to it, such a repo is on no host.
export type Reader = { reads?: ReadonlySet<string> }

export function readsHost(reader: Reader, host: PullRequestHostKind): boolean {
  return host === 'github' || reader.reads?.has(host === 'gitlab' ? PULL_REQUEST_GITLAB : PULL_REQUEST_CNB) === true
}

export function hostsRead(reader: Reader): PullRequestHostKind[] {
  return PULL_REQUEST_HOSTS.filter((host) => readsHost(reader, host))
}

export function linksFor(reader: Reader, links: readonly PullRequestLink[]): PullRequestLink[] {
  return links.filter((link) => readsHost(reader, link.repo.host))
}

// One link, or the refusal the client already knows for a repo on no host it reads.
export function linkFor(reader: Reader, link: PullRequestLink): PullRequestLink {
  if (!readsHost(reader, link.repo.host)) throw new Rejection('pull-request-not-github')
  return link
}

export function eligibilityFor(reader: Reader, list: readonly PullRequestEligibility[]): PullRequestEligibility[] {
  return list.map((entry) => (entry.repo && !readsHost(reader, entry.repo.host)) || (entry.existing && !readsHost(reader, entry.existing.repo.host))
    ? { repoPath: entry.repoPath, repo: null, headBranch: entry.headBranch, base: null, baseFallback: null, needsPush: false, blocker: 'not-github', existing: null }
    : entry)
}
