import path from 'node:path'
import { realpath } from 'node:fs/promises'
import { Rejection } from './rejection'

type Paths = Pick<typeof path, 'relative' | 'isAbsolute' | 'sep'>

// Whether dir is root or lies in it.
export function within(root: string, dir: string, paths: Paths = path): boolean {
  const relative = paths.relative(root, dir)
  return relative === '' || (!relative.startsWith(`..${paths.sep}`) && relative !== '..' && !paths.isAbsolute(relative))
}

// Whether any directory of one set lies in, or holds, one of the other.
export function overlapping(left: readonly string[], right: readonly string[], paths: Paths = path): boolean {
  return left.some((a) => right.some((b) => within(a, b, paths) || within(b, a, paths)))
}

// The real path of a directory that may not exist yet (a module about to be made): its nearest
// existing parent's, with the rest as written, so a link cannot carry it out of the project.
async function realOrPlanned(dir: string): Promise<string> {
  const rest: string[] = []
  let at = dir
  for (;;) {
    try { return path.join(await realpath(at), ...rest.reverse()) } catch (error) {
      const parent = path.dirname(at)
      if (parent === at || !(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      rest.push(path.basename(at))
      at = parent
    }
  }
}

// The directories a shared developing member may edit: each in one of the caller's writable
// projects and none in a reference, relative ones read from the first project. Kept under the
// project as the caller has it, which is what other conversations' directories are compared
// with; outermost first, none in another. null where they take in every writable project.
export async function resolveDelegationScope(scope: readonly string[], writable: readonly string[], references: readonly string[]): Promise<string[] | null> {
  const base = writable[0]
  if (!base) throw new Rejection('invalid-params', '主会话没有可写的项目，不能指定 scope')
  const roots = await Promise.all(writable.map(async (root) => ({ root, real: await realOrPlanned(root) })))
  const referenced = await Promise.all(references.map((reference) => realOrPlanned(reference)))
  const resolved: string[] = []
  for (const entry of scope) {
    const real = await realOrPlanned(path.resolve(base, entry))
    const owner = roots.find(({ real: root }) => within(root, real))
    if (!owner || referenced.some((reference) => within(reference, real))) throw new Rejection('invalid-params', `scope 里的 ${entry} 不在主会话可写的项目里`)
    resolved.push(path.join(owner.root, path.relative(owner.real, real)))
  }
  const outermost = [...new Set(resolved)].sort((a, b) => a.length - b.length || a.localeCompare(b))
    .filter((dir, index, all) => !all.slice(0, index).some((outer) => within(outer, dir)))
  return writable.every((root) => outermost.some((dir) => within(dir, root))) ? null : outermost
}

// Whether two calls were given the same scope.
export function sameScope(left: readonly string[] | null, right: readonly string[] | null): boolean {
  return (left ?? []).join('\0') === (right ?? []).join('\0')
}

// What a scoped member is told: where it may edit, shown from where it starts.
export function delegationScopeNote(scope: readonly string[], cwd: string): string {
  const shown = scope.map((dir) => within(cwd, dir) ? (path.relative(cwd, dir) || '.') : dir).join('、')
  return `你只能修改这些目录里的文件：${shown}。其他目录只读，你运行的命令也只能把输出写进这些目录。其他成员可能正同时在别的目录工作：不要提交、切换分支、stash 或做其他写 git 的操作，交给主会话。需要修改这些目录以外的文件时就停下，在结果里说明要改什么、为什么，由主会话安排。`
}
