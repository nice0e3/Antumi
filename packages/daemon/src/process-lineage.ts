import type { ProcessIdentity } from './listening-processes'

// A parent started after its child cannot be its parent: Windows does not reparent an orphan, so
// the pid it names may since have gone to another process. Times that do not parse prove nothing.
function startedAfter(parent: ProcessIdentity, child: ProcessIdentity): boolean {
  return Date.parse(parent.startedAt) > Date.parse(child.startedAt)
}

// The root a process runs under: the closest of its ancestors, itself included, that is a root.
export function rootOf<T>(identity: ProcessIdentity, processes: ReadonlyMap<number, ProcessIdentity>, roots: ReadonlyMap<number, T>): T | undefined {
  let ancestor: ProcessIdentity | undefined = identity
  const visited = new Set<number>()
  while (ancestor && !visited.has(ancestor.pid)) {
    visited.add(ancestor.pid)
    const root = roots.get(ancestor.pid)
    if (root !== undefined) return root
    const parent: ProcessIdentity | undefined = processes.get(ancestor.parentPid)
    ancestor = parent && !startedAfter(parent, ancestor) ? parent : undefined
  }
  return undefined
}

// Whether pid is one of the roots or runs under one, as the process table has it now.
export function runsUnder(pid: number, roots: readonly number[], processes: readonly ProcessIdentity[]): boolean {
  const table = new Map(processes.map((each) => [each.pid, each]))
  const identity = table.get(pid)
  return identity !== undefined && rootOf(identity, table, new Map(roots.map((root) => [root, true]))) !== undefined
}
