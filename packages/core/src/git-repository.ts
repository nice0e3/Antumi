import { access, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { GitCommit, ChangedFile, FileDiff } from '@antumi/protocol'
import { git, gitOrNull } from './git-changes'
import { Rejection } from './rejection'
import { execFileAsync } from './hidden-exec'
import { gitMissing } from './git-workspaces'

export const GIT_MISSING_DETAIL = '没有找到 Git，请先安装 Git。'


export async function repositoryKey(dir: string): Promise<string | null> {
  const common = await gitOrNull(dir, ['rev-parse', '--git-common-dir'])
  return common ? realpath(path.resolve(dir, common)) : null
}

// One working tree of a repository: its own HEAD, branch and index, which another worktree's agent
// does not touch.
export async function checkoutKey(dir: string): Promise<string | null> {
  const real = await realpath(dir).catch(() => null)
  if (!real) return null
  const found = await checkoutRoot(real)
  if (found !== undefined) return found
  const top = await gitOrNull(dir, ['rev-parse', '--show-toplevel'])
  return top ? realpath(top.trim()).catch(() => null) : null
}

// The checkout read from the files git itself would find, without starting git: a panel matches
// hundreds of paths at once. undefined leaves what this does not plainly recognise to git: a bare
// repository, a folder inside .git, a .git that names nothing.
async function checkoutRoot(real: string): Promise<string | null | undefined> {
  for (let dir = real; ; dir = path.dirname(dir)) {
    if (path.basename(dir) === '.git' || await exists(path.join(dir, 'HEAD')) && await exists(path.join(dir, 'objects'))) return undefined
    const dotGit = path.join(dir, '.git')
    const entry = await stat(dotGit).catch(() => null)
    if (entry?.isDirectory()) return await exists(path.join(dotGit, 'HEAD')) ? dir : undefined
    if (entry?.isFile()) {
      const pointer = /^gitdir: (.+)$/m.exec(await readFile(dotGit, 'utf8').catch(() => ''))?.[1]?.trim()
      return pointer && await exists(path.join(path.resolve(dir, pointer), 'HEAD')) ? dir : undefined
    }
    if (entry) return undefined
    if (path.dirname(dir) === dir) return null
  }
}

const exists = (file: string) => access(file).then(() => true, () => false)

// Each distinct path resolved once and all together: hundreds of conversations name the same few projects.
export async function checkoutKeys(paths: Iterable<string>): Promise<Map<string, string | null>> {
  const unique = [...new Set(paths)]
  const keys = await Promise.all(unique.map(checkoutKey))
  return new Map(unique.map((dir, index) => [dir, keys[index] ?? null]))
}

export async function writeGit(dir: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args], {
      timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
      // Git's editor.c treats ':' as a no-op on every platform: no shell or 'true' on PATH.
      // Override inherited editors and config (including VISUAL/EDITOR) for non-interactive writes.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no', GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':' }
    })
    return stdout.trim()
  } catch (error) {
    if (gitMissing(error)) throw new Rejection('git-operation-failed', GIT_MISSING_DETAIL)
    const message = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : String(error)
    throw new Rejection('git-operation-failed', message || 'Git 操作失败或超时，请刷新检查仓库状态。')
  }
}

export async function commitRef(dir: string, ref: string): Promise<string> {
  if (!(ref === 'HEAD' || /^refs\/(heads|remotes|tags)\/[^\s]+$/.test(ref) || /^[0-9a-f]{40,64}$/.test(ref))) {
    throw new Rejection('branch-not-found', '无效的 Git 引用。')
  }
  const sha = await gitOrNull(dir, ['rev-parse', '--verify', `${ref}^{commit}`])
  if (!sha) throw new Rejection('branch-not-found', '引用已不存在，请刷新分支列表。')
  return sha
}

export async function gitOperation(dir: string): Promise<'merge' | 'other' | null> {
  for (const [name, kind] of [['MERGE_HEAD', 'merge'], ['rebase-merge', 'other'], ['rebase-apply', 'other'], ['CHERRY_PICK_HEAD', 'other'], ['REVERT_HEAD', 'other'], ['BISECT_LOG', 'other']] as const) {
    const file = await gitOrNull(dir, ['rev-parse', '--git-path', name])
    if (file && await access(path.resolve(dir, file)).then(() => true, () => false)) return kind
  }
  return null
}

// Which of the picking operations stopped part way, carried on and aborted by its own command.
export async function picking(dir: string): Promise<'cherry-pick' | 'revert' | undefined> {
  for (const [name, kind] of [['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const) {
    const file = await gitOrNull(dir, ['rev-parse', '--git-path', name])
    if (file && await access(path.resolve(dir, file)).then(() => true, () => false)) return kind
  }
  return undefined
}

export async function conflictFiles(dir: string): Promise<string[]> {
  const output = await git(dir, ['ls-files', '--unmerged', '-z'])
  return [...new Set(output.split('\0').filter(Boolean).map((entry) => entry.slice(entry.indexOf('\t') + 1)))]
}

export async function logCommits(dir: string, revisions: string[], offset = 0): Promise<GitCommit[]> {
  const args = ['log', '--topo-order', '--no-show-signature', '--no-color', '--format=%H%x00%P%x00%s%x00%an%x00%aI%x00%D%x00', `--skip=${offset}`, '--max-count=101']
  const output = await git(dir, [...args, ...revisions, '--'])
  return parseLog(output)
}

export function parseLog(output: string): GitCommit[] {
  const fields = output.split('\0')
  const commits: GitCommit[] = []
  for (let i = 0; i + 5 < fields.length; i += 6) {
    const sha = fields[i]?.trim() ?? ''
    if (!sha) continue
    commits.push({ sha, parents: (fields[i + 1] ?? '').split(' ').filter(Boolean), subject: fields[i + 2] ?? '', author: fields[i + 3] ?? '', date: fields[i + 4] ?? '', refs: (fields[i + 5] ?? '').split(', ').filter(Boolean) })
  }
  return commits
}

export async function filesBetween(dir: string, base: string | null, sha: string): Promise<ChangedFile[]> {
  const args = base ? ['diff', base, sha] : ['diff-tree', '--root', '--no-commit-id', '-r', sha]
  const [names, stats] = await Promise.all([
    git(dir, [...args, '--no-ext-diff', '--no-textconv', '-M', '--name-status', '-z', '--']),
    git(dir, [...args, '--no-ext-diff', '--no-textconv', '-M', '--numstat', '-z', '--'])
  ])
  const counts = new Map<string, { additions: number | null; deletions: number | null }>()
  const tokens = stats.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(tokens[i] ?? '')
    if (!match) continue
    const file = match[3] || tokens[(i += 2)] || ''
    counts.set(file, { additions: match[1] === '-' ? null : Number(match[1]), deletions: match[2] === '-' ? null : Number(match[2]) })
  }
  const fields = names.split('\0')
  const files: ChangedFile[] = []
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i++] ?? ''
    const oldPath = status.startsWith('R') ? fields[i++] ?? null : null
    const file = fields[i++] ?? ''
    const kind = status.startsWith('R') ? 'renamed' : status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified'
    files.push({ path: file, oldPath, kind, ...counts.get(file) ?? { additions: null, deletions: null } })
  }
  return files
}

export async function committedDiff(dir: string, base: string | null, sha: string, file: string): Promise<FileDiff> {
  const entry = (await filesBetween(dir, base, sha)).find((entry) => entry.path === file)
  if (!entry) throw new Rejection('file-not-changed', '文件不在这次比较的改动中。')
  const args = base ? ['diff', base, sha] : ['diff-tree', '--root', '--no-commit-id', '-r', sha]
  const diff = await git(dir, [...args, '--no-ext-diff', '--no-textconv', '-M', '-p', '--', ...(entry.oldPath ? [entry.oldPath] : []), entry.path])
  return { diff: diff.slice(0, 256 * 1024), truncated: diff.length > 256 * 1024 }
}
