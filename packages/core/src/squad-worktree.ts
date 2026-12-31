import path from 'node:path'
import { readdir, stat } from 'node:fs/promises'
import { shortTaskId, type SquadWork, type Task } from '@antumi/protocol'
import { countStatusEntries } from './delegation-worktree'
import { overlapping, resolveDelegationScope, within } from './delegation-scope'
import { execFileAsync } from './hidden-exec'
import { Rejection } from './rejection'
import { prepareConversationWorktrees } from './workspace'

export type SquadWorktree = NonNullable<SquadWork['worktree']>
type Repo = SquadWorktree['repos'][number]

const GIT_TIMEOUT_MS = 15_000
const gitOptions = { timeout: GIT_TIMEOUT_MS }
const message = (error: unknown): string => error instanceof Error ? error.message.split('\n')[0] || error.message : String(error)

async function gitRaw(dir: string, args: readonly string[], options: Parameters<typeof execFileAsync>[2] = {}): Promise<string> {
  return (await execFileAsync('git', ['--no-optional-locks', '-C', dir, ...args], { ...gitOptions, ...options })).stdout
}

async function git(dir: string, args: readonly string[], options: Parameters<typeof execFileAsync>[2] = {}): Promise<string> {
  return (await gitRaw(dir, args, options)).trim()
}

const show = (error: unknown, dir: string): string => {
  const detail = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : ''
  return detail || message(error) || `git failed in ${dir}`
}

const writableRepos = (task: Task) => task.repos.filter((repo) => !repo.reference)
const writableDirs = (task: Task) => writableRepos(task).map((repo) => path.resolve(repo.worktreePath ?? repo.path))

// A task can point at a plain workspace directory that holds several Git repositories (for
// example one parent folder for a Rust beacon and its web UI). Only direct children are
// discovered: an unrelated repository deeper in a tree or an application bundle is not part of
// this task, and walking whole installed applications would be both slow and surprising.
async function childGitRepos(root: string): Promise<string[]> {
  let entries
  try { entries = await readdir(root, { withFileTypes: true }) } catch { return [] }
  const found: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const child = path.join(root, entry.name)
    try {
      const marker = await stat(path.join(child, '.git'))
      if (!marker.isDirectory() && !marker.isFile()) continue
      if (path.resolve(await git(child, ['rev-parse', '--show-toplevel'])) === path.resolve(child)) found.push(child)
    } catch { /* not a readable Git repository */ }
  }
  return found.sort()
}

// A scope entry names a writable path in the task's repository. A relative path without a repo
// prefix is under the first writable repo, as in delegation scope. Multi-repo tasks can name the
// repo first: `harbor/src/parser`. Paths stay inside a task worktree; .git/task bookkeeping is not
// a place to give a worker.
export async function resolveSquadScope(input: readonly string[], task: Task): Promise<string[]> {
  const repos = writableRepos(task)
  const writable = writableDirs(task)
  if (!writable.length) throw new Rejection('invalid-params', '任务没有可写的项目，不能指定 scope')
  if (!input.length) throw new Rejection('invalid-params', 'scope 不能为空；不需要隔离的旧派活不要传 scope')
  const labels = new Map<string, number[]>()
  for (const [index, repo] of repos.entries()) {
    const names = new Set([path.basename(repo.path), path.basename(writable[index]!)])
    for (const name of names) labels.set(name, [...(labels.get(name) ?? []), index])
  }
  const expanded: string[] = []
  for (const raw of input) {
    const entry = raw.trim().replaceAll('\\', '/')
    if (!entry) throw new Rejection('invalid-params', 'scope 不能包含空路径')
    if (path.isAbsolute(entry)) {
      expanded.push(entry)
      continue
    }
    const parts = entry.split('/').filter(Boolean)
    const owners = labels.get(parts[0] ?? '') ?? []
    if (owners.length > 1) throw new Rejection('invalid-params', `scope 的仓库前缀 ${parts[0]} 有歧义：${raw}`)
    if (owners.length === 1) expanded.push(path.join(writable[owners[0]!]!, ...parts.slice(1)))
    else expanded.push(path.resolve(writable[0]!, entry))
  }
  const references = task.repos.filter((repo) => repo.reference).map((repo) => path.resolve(repo.path))
  const resolved = await resolveDelegationScope(expanded, writable, references)
  return resolved ?? writable
}

// What a work without a scope owns: the whole task workspace. Scoped and unscoped development
// therefore overlap and cannot start together.
export function effectiveSquadScope(work: Pick<SquadWork, 'scope'>, task: Task): string[] {
  return work.scope?.length ? work.scope : writableDirs(task)
}

export function squadScopesOverlap(left: readonly string[], right: readonly string[]): boolean {
  return overlapping(left, right)
}

// Lay a conversation's worktrees out for a squad work. The source is the task's integration
// worktree, so a work starts from the task's current branch instead of the user's checkout.
export async function prepareSquadWorktree(task: Task, conversationId: string, worktreesRoot: string): Promise<SquadWorktree> {
  const repos = writableRepos(task)
  if (!repos.length) throw new Rejection('squad-worktree-no-repo', '任务没有可写的 Git 项目，不能创建隔离 worktree')
  const sources: Array<{ path: string; source: string }> = []
  for (const repo of repos) {
    const source = path.resolve(repo.worktreePath ?? repo.path)
    try {
      await git(source, ['rev-parse', '--show-toplevel'])
      sources.push({ path: repo.path, source })
    } catch (error) {
      const nested = await childGitRepos(source)
      if (!nested.length) throw new Rejection('squad-worktree-no-git', `${source} 不能作为 Git 工作区使用：${show(error, source)}`)
      for (const child of nested) sources.push({ path: child, source: child })
    }
  }
  const heads: string[] = []
  for (const { source } of sources) {
    try {
      await git(source, ['rev-parse', '--show-toplevel'])
      const dirty = countStatusEntries(await gitRaw(source, ['status', '--porcelain=v2', '-z', '--untracked-files=no']))
      if (dirty > 0) throw new Rejection('squad-worktree-dirty', `任务主线 ${source} 有 ${dirty} 个未提交的已跟踪改动；先提交再做隔离派发，避免新分支从旧提交开始。`)
      heads.push(await git(source, ['rev-parse', '--verify', 'HEAD']))
    } catch (error) {
      if (error instanceof Rejection) throw error
      throw new Rejection('squad-worktree-no-git', `${source} 不能作为 Git 工作区使用：${show(error, source)}`)
    }
  }
  const made = await prepareConversationWorktrees(conversationId, sources.map((each) => each.source), worktreesRoot)
  const placed: Repo[] = []
  for (const [index, repo] of sources.entries()) {
    const source = repo.source
    const worktree = made[index]!
    // A worktree found rather than created (a start retried after a restart) is at its branch's
    // actual merge point, not necessarily at what the task branch is now.
    const base = worktree.created ? heads[index]! : await git(worktree.dir, ['merge-base', 'HEAD', heads[index]!]).catch(() => heads[index]!)
    placed.push({ path: repo.path, source, dir: worktree.dir, base })
  }
  return { branch: `antumi/${shortTaskId(conversationId)}`, repos: placed }
}

// Where a scope claim lives inside a member's own worktree. Used in its prompt and to display the
// paths that the integration check will allow.
export function scopeInWorktree(scope: readonly string[], worktree: SquadWorktree): string[] {
  const allowed: string[] = []
  const seen = new Set<string>()
  for (const claim of scope) {
    for (const repo of worktree.repos) {
      // A claim of the umbrella workspace (or one of its ordinary directories) covers every Git
      // repository beneath it; a claim inside a repository keeps its path relative to that repo.
      let dir: string | null = null
      if (within(repo.source, claim)) {
        const relative = path.relative(repo.source, claim)
        dir = relative ? path.join(repo.dir, relative) : repo.dir
      } else if (within(claim, repo.source)) {
        dir = repo.dir
      }
      if (dir && !seen.has(dir)) { seen.add(dir); allowed.push(dir) }
    }
  }
  return allowed
}

export type SquadWorktreeMemberNote = { allowed: string[]; text: string }

export function squadWorktreeMemberNote(work: Pick<SquadWork, 'scope' | 'worktree'>): SquadWorktreeMemberNote {
  const worktree = work.worktree
  if (!worktree) return { allowed: [], text: '' }
  const allowed = scopeInWorktree(work.scope ?? [], worktree)
  const setupFailures = worktree.setupFailures?.length
    ? `\n\n项目的自动 setup 没有全部成功，请先处理运行环境：\n${worktree.setupFailures.join('\n')}`
    : ''
  return {
    allowed,
    text: [
      `你在独立的 worktree 里工作：目录 ${worktree.repos.map((repo) => `\`${repo.dir}\``).join('、')}，分支 \`${worktree.branch}\`，起点 ${worktree.repos.map((repo) => repo.base.slice(0, 8)).join('、')}。`,
      `只允许修改这些路径：${allowed.map((dir) => `\`${dir}\``).join('、')}。超出范围的改动会在合入前被拒绝；范围不够时停下来，在结果里说明还需要改什么。`,
      '结束前把所有改动提交到当前分支（git add -A && git commit），不要 push、不要切换到别的分支、不要合并到别的分支。系统会按完成顺序把分支 rebase 到任务主线、运行项目检查并合入；合入失败时保留分支。',
      setupFailures
    ].filter(Boolean).join('\n')
  }
}

export type SquadWorkInspection =
  | { ok: true; commits: number; repos: Array<{ repo: Repo; commits: number }> }
  | { ok: false; detail: string }

// Check the worker's actual commits before integration: branch, clean tree, committed changes, and
// that every changed path was in the scope the work claimed. Git facts, not the worker's report.
export async function inspectSquadWork(work: Pick<SquadWork, 'scope' | 'worktree'>): Promise<SquadWorkInspection> {
  const worktree = work.worktree
  if (!worktree) return { ok: false, detail: '这项工作没有独立 worktree。' }
  let total = 0
  const repos: Array<{ repo: Repo; commits: number }> = []
  try {
    for (const repo of worktree.repos) {
      let branch: string
      try { branch = await git(repo.dir, ['symbolic-ref', '--short', '-q', 'HEAD']) } catch (error) {
        return { ok: false, detail: `${repo.dir} 的 worktree 分支不可读：${show(error, repo.dir)}` }
      }
      if (branch !== worktree.branch) return { ok: false, detail: `worktree 已切到分支 ${branch}，不是派发的 ${worktree.branch}。请切回原分支后再继续。` }
      const changes = countStatusEntries(await gitRaw(repo.dir, ['status', '--porcelain=v2', '-z', '--untracked-files=all']))
      if (changes > 0) return { ok: false, detail: `${path.basename(repo.path)} 的独立工作区还有 ${changes} 个未提交文件（含未跟踪文件）；请提交后再结束。` }
      const target = await git(repo.source, ['symbolic-ref', '--short', '-q', 'HEAD'])
      const base = await git(repo.dir, ['merge-base', 'HEAD', target])
      const commits = Number(await git(repo.dir, ['rev-list', '--count', `${base}..HEAD`]))
      if (commits > 0) {
        const changed = (await gitRaw(repo.dir, ['diff', '--name-only', '--no-renames', '-z', `${base}..HEAD`]))
          .split('\0').filter(Boolean).map((file) => file.replaceAll('\\', '/'))
        const claims = (work.scope ?? []).flatMap((claim) => {
          if (within(repo.source, claim)) return [path.relative(repo.source, claim).replaceAll('\\', '/')]
          // A scope over the umbrella workspace (or a directory above a nested repository) covers
          // the whole repository, as an empty relative claim does for a single-repository task.
          if (within(claim, repo.source)) return ['']
          return []
        })
        const disallowed = changed.filter((file) => !claims.some((claim) => claim === '' || file === claim || file.startsWith(`${claim}/`)))
        if (disallowed.length) {
          return { ok: false, detail: `改动超出了派发 scope：${disallowed.slice(0, 12).join('、')}${disallowed.length > 12 ? ` 等 ${disallowed.length} 个文件` : ''}。请撤回范围外的改动后再完成。` }
        }
      }
      repos.push({ repo, commits })
      total += commits
    }
  } catch (error) {
    return { ok: false, detail: `读取 worktree 的 Git 状态失败：${message(error)}` }
  }
  return { ok: true, commits: total, repos }
}

type IntegrationResult = { ok: true; detail: string } | { ok: false; detail: string }

const rebaseEnv = { ...process.env, GIT_COMMITTER_NAME: 'Antumi Squad', GIT_COMMITTER_EMAIL: 'antumi-squad@localhost' }

async function rollback(sources: readonly Repo[], before: ReadonlyMap<string, string>): Promise<string[]> {
  const failures: string[] = []
  for (const repo of sources) {
    try { await git(repo.source, ['reset', '--hard', before.get(repo.source)!]) } catch (error) {
      failures.push(`${repo.source}: ${show(error, repo.source)}`)
    }
  }
  return failures
}

// The serial integration queue for one work. Validate, rebase its branch(es) onto the current task
// branch, fast-forward the task, then run the project's configured check. A failed check rolls the
// task back to the exact commits it had before this work and leaves the worker's branch intact.
export async function integrateSquadWork(
  work: Pick<SquadWork, 'scope' | 'worktree'> & { merge?: SquadWork['merge'] },
  check?: () => Promise<string[] | null>,
  rememberBefore?: (before: Record<string, string>) => void | Promise<void>
): Promise<IntegrationResult> {
  const worktree = work.worktree
  if (!worktree) return { ok: true, detail: '' }
  const inspected = await inspectSquadWork(work)
  if (!inspected.ok) return inspected
  const merging = inspected.repos.filter((each) => each.commits > 0).map((each) => each.repo)
  for (const repo of merging) {
    const dirty = countStatusEntries(await gitRaw(repo.source, ['status', '--porcelain=v2', '-z', '--untracked-files=no']))
    if (dirty > 0) {
      return { ok: false, detail: `任务主线工作区 ${repo.source} 还有 ${dirty} 个未提交的已跟踪改动，不能安全合入；请先提交或清理任务主线后重试。`, }
    }
  }
  const saved = work.merge?.before
  const before = new Map<string, string>()
  for (const repo of worktree.repos) {
    before.set(repo.source, saved?.[repo.source] ?? await git(repo.source, ['rev-parse', 'HEAD']))
  }
  if (!saved && rememberBefore) await rememberBefore(Object.fromEntries(before))
  for (const repo of merging) {
    const target = await git(repo.source, ['symbolic-ref', '--short', '-q', 'HEAD'])
    try {
      await git(repo.dir, ['rebase', target], { env: rebaseEnv })
    } catch (error) {
      let conflicts = ''
      try { conflicts = (await gitRaw(repo.dir, ['diff', '--name-only', '--diff-filter=U'])).trim().split('\n').filter(Boolean).join('、') } catch { /* best effort */ }
      await git(repo.dir, ['rebase', '--abort']).catch(() => {})
      return { ok: false, detail: `合并冲突：分支 ${worktree.branch} 无法 rebase 到 ${target}${conflicts ? `（冲突文件：${conflicts}）` : ''}。原分支与提交已保留，可 retryOf 重派后在自己 worktree 里解决冲突。` }
    }
  }
  const merged: Repo[] = []
  // After a restart a pending integration may already have been fast-forwarded, so its worker
  // commits no longer show as ahead. The saved pre-merge heads still identify it as ours to roll
  // back if the post-merge check now fails.
  const rollbackTargets = saved ? worktree.repos : merged
  try {
    for (const repo of merging) {
      await git(repo.source, ['merge', '--ff-only', worktree.branch])
      merged.push(repo)
    }
  } catch (error) {
    const failures = await rollback(rollbackTargets, before)
    return { ok: false, detail: `合入任务主线失败：${show(error, merged.at(-1)?.source ?? worktree.repos[0]!.source)}${failures.length ? `；回退失败：${failures.join('；')}` : '；已回退到合入前的提交'}。分支 ${worktree.branch} 保留。` }
  }
  let checked = false
  if (check) {
    let failures: string[] | null = null
    try { failures = await check() } catch (error) {
      const rollbackFailures = await rollback(rollbackTargets, before)
      return { ok: false, detail: `合入后的项目检查无法运行：${message(error)}${rollbackFailures.length ? `；回退失败：${rollbackFailures.join('；')}` : '；已回退任务主线'}。分支 ${worktree.branch} 保留。` }
    }
    checked = failures !== null
    if (failures?.length) {
      const rollbackFailures = await rollback(rollbackTargets, before)
      return { ok: false, detail: `合入后的项目检查未通过${rollbackFailures.length ? `（回退失败：${rollbackFailures.join('；')}）` : '，已回退任务主线'}。分支 ${worktree.branch} 保留，请按检查结果修订后重试：\n${failures.join('\n')}` }
    }
  }
  const names = merging.map((repo) => path.basename(repo.path)).join('、')
  return { ok: true, detail: merging.length
    ? `已把分支 ${worktree.branch} rebase 到任务主线并合入（${names}，${inspected.commits} 个提交${checked ? '，项目检查通过' : ''}）。`
    : `没有新的提交需要合入（分支 ${worktree.branch} 仍在${checked ? '，项目检查通过' : ''}）。` }
}
