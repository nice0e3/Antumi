import { describe, expect, it } from 'vitest'
import { PullRequestLink, checkAcceptOnMerge, mergeMethodsFor, pullRequestNoun, supportsDraftPullRequest } from './pull-request'
import type { Task, TaskStatus } from './task'

const repo = (path: string, reference = false): Task['repos'][number] => ({ path, worktreePath: null, branch: null, startRef: null, start: null, ...(reference ? { reference } : {}) })

function task(status: TaskStatus, repos: Task['repos'] = [repo('/a')]): Pick<Task, 'status' | 'repos'> {
  return { status, repos }
}

function link(repoPath: string, state: 'open' | 'merged' | 'closed' | null): Pick<PullRequestLink, 'repoPath' | 'status'> {
  return { repoPath, status: state === null ? null : { state, draft: false, title: '', headSha: 'a'.repeat(40), base: 'main', mergeable: 'unknown', checks: [], reviews: [], comments: [], mergedAt: null, updatedAt: 0 } }
}

describe('checkAcceptOnMerge', () => {
  it('lets a task under review or running be accepted once every repo is merged', () => {
    expect(checkAcceptOnMerge(task('review'), [link('/a', 'merged')])).toBeNull()
    expect(checkAcceptOnMerge(task('running'), [link('/a', 'merged')])).toBeNull()
  })

  it('needs every repo the task writes to, but no reference project', () => {
    expect(checkAcceptOnMerge(task('review', [repo('/a'), repo('/b')]), [link('/a', 'merged')])).toBe('not-merged')
    expect(checkAcceptOnMerge(task('review', [repo('/a'), repo('/b')]), [link('/a', 'merged'), link('/b', 'merged')])).toBeNull()
    expect(checkAcceptOnMerge(task('review', [repo('/a'), repo('/docs', true)]), [link('/a', 'merged')])).toBeNull()
    expect(checkAcceptOnMerge(task('review', []), [])).toBe('not-merged')
  })

  it('counts only a pull request the host says is merged', () => {
    expect(checkAcceptOnMerge(task('review'), [link('/a', 'open')])).toBe('not-merged')
    expect(checkAcceptOnMerge(task('review'), [link('/a', 'closed')])).toBe('not-merged')
    expect(checkAcceptOnMerge(task('review'), [link('/a', null)])).toBe('not-merged')
    expect(checkAcceptOnMerge(task('review'), [])).toBe('not-merged')
  })

  it('never applies to a task not started, or already closed', () => {
    expect(checkAcceptOnMerge(task('pending'), [link('/a', 'merged')])).toBe('not-finished')
    expect(checkAcceptOnMerge(task('done'), [link('/a', 'merged')])).toBe('not-finished')
    expect(checkAcceptOnMerge(task('abandoned'), [link('/a', 'merged')])).toBe('not-finished')
  })
})

describe('pull requests on GitLab', () => {
  const stored = { taskId: 't', repoPath: '/a', number: 7, url: 'https://github.com/o/r/pull/7', headBranch: 'b', base: 'main', status: null, problem: null, fetchedAt: null, refreshing: false }

  it('still reads the GitHub rows stored before GitLab', () => {
    expect(PullRequestLink.parse({ ...stored, repo: { host: 'github', owner: 'flyhero', name: 'antumi' } }).repo).toEqual({ host: 'github', owner: 'flyhero', name: 'antumi' })
  })

  it('takes a nested namespace and an instance of its own', () => {
    const repo = { host: 'gitlab', owner: 'team/sub/deeper', name: 'app', origin: 'https://git.example.com:8443/gitlab' }
    expect(PullRequestLink.parse({ ...stored, repo }).repo).toEqual(repo)
    expect(PullRequestLink.safeParse({ ...stored, repo: { host: 'bitbucket', owner: 'o', name: 'r' } }).success).toBe(false)
  })

  it('merges by the ways each host has, and calls it by its name', () => {
    expect(mergeMethodsFor('github')).toEqual(['squash', 'merge', 'rebase'])
    expect(mergeMethodsFor('gitlab')).toEqual(['squash', 'merge'])
    expect(mergeMethodsFor('cnb')).toEqual([])
    expect(supportsDraftPullRequest('cnb')).toBe(false)
    expect(supportsDraftPullRequest('github')).toBe(true)
    expect(supportsDraftPullRequest('gitlab')).toBe(true)
    expect(pullRequestNoun('cnb')).toBe('PR')
    expect(PullRequestLink.safeParse({ ...stored, repo: { host: 'cnb', owner: 'team/sub', name: 'app' } }).success).toBe(true)
    expect(pullRequestNoun('gitlab')).toBe('MR')
    expect(pullRequestNoun('github')).toBe('PR')
    expect(pullRequestNoun(undefined)).toBe('PR')
  })
})
