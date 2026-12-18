import { describe, expect, it } from 'vitest'
import type { PullRequestEligibility, PullRequestLink } from '@antumi/protocol'
import { eligibilityFor, hostsRead, linkFor, linksFor } from './pull-request-readers'

const link = (host: 'github' | 'gitlab' | 'cnb', repoPath = `/${host}`): PullRequestLink => ({
  taskId: 't', repoPath, repo: host === 'github' ? { host, owner: 'o', name: 'r' } : { host, owner: 'g/s', name: 'r', origin: 'https://git.example.com' },
  number: 1, url: 'https://example.com/1', headBranch: 'b', base: 'main', status: null, problem: null, fetchedAt: null, refreshing: false
})
const older = { reads: new Set<string>() }
const newer = { reads: new Set(['pull-requests-gitlab']) }

describe('what each client is sent of the pull requests', () => {
  it('keeps GitLab links from a client that does not read them, and sends them to one that does', () => {
    const links = [link('github'), link('gitlab')]
    expect(linksFor(older, links).map((each) => each.repo.host)).toEqual(['github'])
    expect(linksFor({}, links).map((each) => each.repo.host)).toEqual(['github'])
    expect(linksFor(newer, links)).toEqual(links)
    expect(hostsRead(older)).toEqual(['github'])
    expect(hostsRead(newer)).toEqual(['github', 'gitlab'])
    expect(() => linkFor(older, link('gitlab'))).toThrow(expect.objectContaining({ reason: 'pull-request-not-github' }))
    expect(linkFor(newer, link('gitlab')).repo.host).toBe('gitlab')
  })

  it('gates CNB independently from GitLab for both links and eligibility', () => {
    const cnb = { reads: new Set(['pull-requests-cnb']) }
    const links = [link('github'), link('gitlab'), link('cnb')]
    expect(linksFor(newer, links).map((each) => each.repo.host)).toEqual(['github', 'gitlab'])
    expect(linksFor(cnb, links).map((each) => each.repo.host)).toEqual(['github', 'cnb'])
    expect(hostsRead(cnb)).toEqual(['github', 'cnb'])
    expect(() => linkFor(newer, link('cnb'))).toThrow(expect.objectContaining({ reason: 'pull-request-not-github' }))
    const entry: PullRequestEligibility = { repoPath: '/cnb', repo: link('cnb').repo, headBranch: 'b', base: 'main', baseFallback: null, needsPush: true, blocker: null, existing: null }
    expect(eligibilityFor(newer, [entry])[0]).toMatchObject({ repo: null, blocker: 'not-github', needsPush: false })
    expect(eligibilityFor(cnb, [entry])).toEqual([entry])
  })

  it('tells an older client a GitLab repo is on no host it knows', () => {
    const gitlab: PullRequestEligibility = { repoPath: '/gitlab', repo: link('gitlab').repo, headBranch: 'b', base: 'main', baseFallback: null, needsPush: true, blocker: 'existing-pr', existing: link('gitlab') }
    const github: PullRequestEligibility = { ...gitlab, repoPath: '/github', repo: link('github').repo, existing: link('github') }
    expect(eligibilityFor(older, [gitlab, github])).toEqual([{ repoPath: '/gitlab', repo: null, headBranch: 'b', base: null, baseFallback: null, needsPush: false, blocker: 'not-github', existing: null }, github])
    expect(eligibilityFor(newer, [gitlab])).toEqual([gitlab])
  })
})
