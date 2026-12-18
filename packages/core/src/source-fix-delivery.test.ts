import { describe, expect, it, vi } from 'vitest'
import { Task, type PullRequestEligibility, type PullRequestLink } from '@antumi/protocol'
import { deliverSourceFix } from './source-fix-delivery'

const link = (repoPath: string, number: number): PullRequestLink => ({
  taskId: 't', repoPath, repo: { host: 'github', owner: 'o', name: 'r' }, number, url: `https://github.com/o/r/pull/${number}`, headBranch: 'antumi/fix', base: 'main',
  status: null, problem: null, fetchedAt: null, refreshing: false
})
const eligible = (repoPath: string, patch: Partial<PullRequestEligibility> = {}): PullRequestEligibility => ({
  repoPath, repo: { host: 'github', owner: 'o', name: 'r' }, headBranch: 'antumi/fix', base: 'main', baseFallback: null, needsPush: true, blocker: null, existing: null, ...patch
})
const task = Task.parse({ id: '20000000-0000-4000-8000-000000000001', title: 'Fix redirect', details: '', status: 'running', repos: [
  { path: '/api', worktreePath: '/wt/api', branch: 'antumi/fix', startRef: null, start: { ref: 'origin/main', commit: 'c0', note: null, at: 0 } },
  { path: '/web', worktreePath: '/wt/web', branch: 'antumi/fix', startRef: null, start: { ref: 'origin/main', commit: 'c0', note: null, at: 0 } }
], dependsOn: [], agent: 'codex', createdAt: 0, updatedAt: 0 })

describe('deliverSourceFix', () => {
  const deliver = (checks: PullRequestEligibility[]) => {
    const prs = {
      check: vi.fn(async () => checks),
      create: vi.fn(async ({ repoPath }: { repoPath: string }) => link(repoPath, 9)),
      push: vi.fn(async (_taskId: string, repoPath: string) => link(repoPath, 7))
    }
    const verify = vi.fn(async () => {})
    return { prs, verify, run: () => deliverSourceFix(task, { prs, body: 'Why.', verify, since: async () => '1' }) }
  }

  it('pushes a reworked branch to the pull request it has, and opens one where there is none', async () => {
    const { prs, verify, run } = deliver([
      eligible('/api', { blocker: 'existing-pr', existing: link('/api', 7), needsPush: true }),
      eligible('/web')
    ])
    expect(await run()).toEqual({ urls: ['https://github.com/o/r/pull/7', 'https://github.com/o/r/pull/9'], local: [] })
    expect(prs.push).toHaveBeenCalledWith(task.id, '/api', { verify, opening: { title: task.title, body: 'Why.', draft: false } })
    expect(prs.create).toHaveBeenCalledOnce()
    expect(prs.create.mock.calls[0]?.[0]).toMatchObject({ repoPath: '/web', from: 'antumi/fix', base: 'main', body: 'Why.' })
  })

  it('leaves a pull request with nothing new as it is', async () => {
    const { prs, run } = deliver([eligible('/api', { blocker: 'existing-pr', existing: link('/api', 7), needsPush: false })])
    expect(await run()).toEqual({ urls: ['https://github.com/o/r/pull/7'], local: [] })
    expect(prs.push).not.toHaveBeenCalled()
  })

  it('writes nothing out where one repo cannot be delivered', async () => {
    const { prs, run } = deliver([eligible('/api', { blocker: 'existing-pr', existing: link('/api', 7) }), eligible('/web', { blocker: 'dirty' })])
    await expect(run()).rejects.toThrow('无法自动创建 PR：dirty')
    expect(prs.push).not.toHaveBeenCalled()
    expect(prs.create).not.toHaveBeenCalled()
  })

  it('names the branch where there is no GitHub, and refuses a task with nothing to deliver', async () => {
    expect(await deliver([eligible('/api', { blocker: 'not-github', repo: null })]).run()).toEqual({ urls: [], local: ['api 的 antumi/fix'] })
    await expect(deliver([eligible('/api', { blocker: 'no-commits' })]).run()).rejects.toThrow('任务没有可交付的提交')
  })
})
