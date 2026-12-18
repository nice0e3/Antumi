import { readFileSync } from 'node:fs'
import path from 'node:path'

// A per-user task limit at or below this is small enough that a few Codex conversations' idle
// workers can fill it; a higher or absent limit keeps Codex's default pools.
export const CONSTRAINED_PIDS_LIMIT = 1024

const PROC_LIMITS = '/proc/self/limits'
const PROC_CGROUP = '/proc/self/cgroup'
const CGROUP_ROOT = '/sys/fs/cgroup'

export type HostReader = (file: string) => string | null

function readHostFile(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

// The soft Max processes limit from proc(5): "Max processes 256 256 processes".
export function parseProcessLimit(text: string): number | null {
  for (const line of text.split('\n')) {
    if (!line.startsWith('Max processes')) continue
    const value = line.trim().split(/\s+/)[2] ?? ''
    return /^\d+$/.test(value) ? Number(value) : null
  }
  return null
}

export function parsePidsMax(text: string): number | null {
  const value = text.trim()
  return /^\d+$/.test(value) ? Number(value) : null
}

// A task's pids limit can sit on its cgroup or any ancestor that caps it too (user slice,
// container). Both cgroup v1's pids controller and the unified hierarchy are checked.
export function cgroupPidsMaxFiles(cgroup: string): string[] {
  const files = new Set<string>()
  for (const line of cgroup.split('\n')) {
    const first = line.indexOf(':')
    const second = line.indexOf(':', first + 1)
    if (first < 0 || second < 0) continue
    const id = line.slice(0, first)
    const controllers = line.slice(first + 1, second)
    const relative = line.slice(second + 1)
    const unified = id === '0' && controllers === ''
    const pids = controllers.split(',').includes('pids')
    if (!unified && !pids) continue
    const mount = unified ? CGROUP_ROOT : path.posix.join(CGROUP_ROOT, 'pids')
    let dir = relative.replace(/^\/+/, '')
    for (;;) {
      files.add(path.posix.join(mount, dir, 'pids.max'))
      if (!dir) break
      const parent = path.posix.dirname(dir)
      dir = parent === '.' ? '' : parent
    }
  }
  return [...files]
}

// The smallest finite task limit the host applies, when it is small enough to matter, else null.
export function constrainedPidsLimit(platform: NodeJS.Platform, read: HostReader = readHostFile): number | null {
  if (platform !== 'linux') return null
  const values: number[] = []
  const limits = read(PROC_LIMITS)
  const processes = limits === null ? null : parseProcessLimit(limits)
  if (processes !== null) values.push(processes)
  const cgroup = read(PROC_CGROUP)
  if (cgroup !== null) {
    for (const file of cgroupPidsMaxFiles(cgroup)) {
      const text = read(file)
      const max = text === null ? null : parsePidsMax(text)
      if (max !== null) values.push(max)
    }
  }
  const smallest = values.length > 0 ? Math.min(...values) : null
  return smallest !== null && smallest <= CONSTRAINED_PIDS_LIMIT ? smallest : null
}
