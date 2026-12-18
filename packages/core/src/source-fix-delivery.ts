import path from 'node:path'
import type { PullRequestEligibility, PullRequestLink, Task } from '@antumi/protocol'
import type { Delivery } from './source-fix-service'

type PullRequests = {
  check(taskId: string): Promise<PullRequestEligibility[]>
  create(fields: { taskId: string; repoPath: string; base: string; from: string; title: string; body: string; draft: boolean }, options: { verify: () => Promise<void> }): Promise<PullRequestLink>
  push(taskId: string, repoPath: string, options: { verify: () => Promise<void>; opening: { title: string; body: string; draft: boolean } }): Promise<PullRequestLink>
}
type Deps = {
  prs: PullRequests
  // The pull request's description, and the check that the task is still what was checked.
  body: string
  verify(): Promise<void>
  // How many commits a repo's branch has past where it started; null when that cannot be told.
  since(repo: Task['repos'][number]): Promise<string | null>
}

// An automatic task's work, out where whoever checks it can see it: each repo's branch pushed to
// the pull request it has (a reworked task's new commits go where its first ones did, or to a new
// one where that was merged or closed since), or one opened for it (a merge request on GitLab);
// on no host Antumi can open one on, the commits stay on the task's branch, named for the summary.
export async function deliverSourceFix(task: Task, { prs, body, verify, since }: Deps): Promise<Delivery> {
  const checks = await prs.check(task.id)
  await verify()
  const urls: string[] = []
  const local: string[] = []
  // Validate every repository before the first external write.
  for (const check of checks) if (check.blocker && !['existing-pr', 'no-commits', 'not-github'].includes(check.blocker)) throw new Error(`无法自动创建 PR：${check.blocker}`)
  for (const check of checks) {
    if (check.existing) {
      const link = check.blocker === 'existing-pr' && check.needsPush
        ? await prs.push(task.id, check.repoPath, { verify, opening: { title: task.title.slice(0, 256), body, draft: check.draftDefault ?? false } })
        : check.existing
      urls.push(link.url)
      continue
    }
    if (check.blocker === 'no-commits') continue
    // No pull request where it is on neither GitHub nor a GitLab: the commits stay on the task's branch for the user.
    if (check.blocker === 'not-github') {
      const repo = task.repos.find((each) => each.path === check.repoPath)
      const count = repo?.worktreePath && repo.start?.commit ? await since(repo) : null
      if (repo?.branch && (count === null || Number(count) > 0)) local.push(`${path.basename(repo.path)} 的 ${repo.branch}`)
      continue
    }
    if (!check.base || !check.headBranch) throw new Error('PR 的目标分支或任务分支缺失')
    const link = await prs.create({ taskId: task.id, repoPath: check.repoPath, base: check.base, from: check.headBranch, title: task.title.slice(0, 256), body, draft: check.draftDefault ?? false }, { verify })
    urls.push(link.url)
  }
  if (!urls.length && !local.length) throw new Error('任务没有可交付的提交')
  return { urls, local }
}
