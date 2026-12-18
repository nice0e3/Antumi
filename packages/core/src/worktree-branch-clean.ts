import path from 'node:path'
import type { PullRequestLink, TaskRepo, WorktreeBranchKeep, WorktreeBranchResult } from '@antumi/protocol'
import { git, gitOrNull } from './git-changes'
import { writeGit } from './git-repository'

type Proof = { ref: string; oid: string; base: string; baseRef?: string }
type BranchCheck = Proof | WorktreeBranchResult

export async function proveWorktreeBranch(
  dir: string,
  branch: string,
  start: TaskRepo['start'],
  startRef: TaskRepo['startRef'],
  links: readonly PullRequestLink[]
): Promise<BranchCheck> {
  const ref = `refs/heads/${branch}`
  const keep = (reason: WorktreeBranchKeep, base?: string): WorktreeBranchResult =>
    ({ name: branch, deleted: false, reason, base })
  if (!await gitOrNull(dir, ['check-ref-format', '--normalize', ref]).then((name) => name === ref)) return keep('branch-changed')
  const head = await gitOrNull(dir, ['symbolic-ref', '-q', 'HEAD'])
  const oid = await gitOrNull(dir, ['rev-parse', '--verify', 'HEAD'])
  if (head !== ref || !oid || await gitOrNull(dir, ['symbolic-ref', '-q', ref])) return keep('branch-changed')
  const matching = links.filter((link) => link.headBranch === branch)
  // The host can prove squash merges; tree equivalence and the list's default branch cannot.
  const merged = matching.find((link) => link.status?.state === 'merged' && link.status.headSha === oid && link.status.base)
  if (merged?.status) return { ref, oid, base: merged.status.base }
  if (matching.length) return keep('not-merged', matching[0]?.status?.base || matching[0]?.base)
  if (!start?.ref || start.ref === 'HEAD') return keep('no-base')
  const possible = startRef && /^refs\/(heads|remotes)\//.test(startRef) &&
    startRef.replace(/^refs\/(heads|remotes)\//, '') === start.ref
    ? [startRef] : [`refs/heads/${start.ref}`, `refs/remotes/${start.ref}`]
  const bases = (await Promise.all(possible.map(async (candidate) =>
    candidate !== ref && await gitOrNull(dir, ['show-ref', '--verify', '--hash', candidate]) ? candidate : null
  ))).filter((candidate) => candidate !== null)
  const baseRef = bases.length === 1 ? bases[0] : null
  if (!baseRef) return keep('no-base', start.ref)
  if (!await contains(dir, oid, baseRef)) return keep('not-merged', start.ref)
  return { ref, oid, base: start.ref, baseRef }
}

async function contains(dir: string, oid: string, base: string): Promise<boolean> {
  return git(dir, ['--no-replace-objects', 'merge-base', '--is-ancestor', oid, base]).then(() => true, () => false)
}

// Everything is asked again just before the ref goes: the base may have moved back, another
// worktree may have checked the branch out, and the ref itself is deleted only at the checked OID.
export async function deleteProvenWorktreeBranch(
  repo: string,
  branch: string,
  proof: Proof,
  retain: () => WorktreeBranchKeep | null
): Promise<WorktreeBranchResult> {
  const keep = (reason: WorktreeBranchKeep): WorktreeBranchResult =>
    ({ name: branch, deleted: false, reason, base: proof.base })
  const first = retain()
  if (first) return keep(first)
  if (proof.baseRef && !await contains(repo, proof.oid, proof.baseRef)) return keep('not-merged')
  const checkedOut = await gitOrNull(repo, ['worktree', 'list', '--porcelain', '-z'])
  if (!checkedOut) return keep('branch-check-failed')
  const branchField = `branch ${proof.ref}`.toLowerCase()
  // A checkout on a case-insensitive filesystem is grounds to keep the ref even if casing differs.
  if (checkedOut.split('\0').some((field) => field.toLowerCase() === branchField)) return keep('checked-out')
  const latest = retain()
  if (latest) return keep(latest)
  const deleted = await writeGit(repo, ['update-ref', '--no-deref', '-d', proof.ref, proof.oid]).then(() => true, () => false)
  return deleted ? { name: branch, deleted: true, reason: null, base: proof.base } : keep('branch-changed')
}

export function sameWorktreePath(a: string, b: string): boolean {
  return path.relative(a, b) === ''
}
