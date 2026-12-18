import { describe, expect, it } from 'vitest'
import { cgroupPidsMaxFiles, constrainedPidsLimit, parsePidsMax, parseProcessLimit } from './host-limits'

const read = (files: Record<string, string>) => (file: string) => files[file] ?? null

describe('host pids limits', () => {
  it('reads the soft Max processes limit and ignores unlimited', () => {
    expect(parseProcessLimit('Limit                     Soft Limit           Hard Limit           Units\nMax processes             256                  256                  processes\n')).toBe(256)
    expect(parseProcessLimit('Max processes             unlimited            unlimited            processes\n')).toBeNull()
    expect(parseProcessLimit('')).toBeNull()
  })

  it('reads finite pids.max values only', () => {
    expect(parsePidsMax('256\n')).toBe(256)
    expect(parsePidsMax('max\n')).toBeNull()
    expect(parsePidsMax('')).toBeNull()
  })

  it('looks at the cgroup and its ancestors for unified and v1 pids controllers', () => {
    expect(cgroupPidsMaxFiles('0::/user.slice/burrow.scope\n')).toEqual([
      '/sys/fs/cgroup/user.slice/burrow.scope/pids.max',
      '/sys/fs/cgroup/user.slice/pids.max',
      '/sys/fs/cgroup/pids.max'
    ])
    expect(cgroupPidsMaxFiles('11:pids:/user.slice/user-1.slice/session.scope\n')).toEqual([
      '/sys/fs/cgroup/pids/user.slice/user-1.slice/session.scope/pids.max',
      '/sys/fs/cgroup/pids/user.slice/user-1.slice/pids.max',
      '/sys/fs/cgroup/pids/user.slice/pids.max',
      '/sys/fs/cgroup/pids/pids.max'
    ])
    expect(cgroupPidsMaxFiles('10:cpu,cpuacct:/user.slice\n')).toEqual([])
  })

  it('reports a small finite Linux limit from proc limits or cgroups, and nothing else', () => {
    expect(constrainedPidsLimit('linux', read({
      '/proc/self/limits': 'Max processes             256                  256                  processes\n'
    }))).toBe(256)
    expect(constrainedPidsLimit('linux', read({
      '/proc/self/limits': 'Max processes             unlimited            unlimited            processes\n',
      '/proc/self/cgroup': '0::/user.slice/session.scope\n',
      '/sys/fs/cgroup/user.slice/session.scope/pids.max': 'max\n',
      '/sys/fs/cgroup/user.slice/pids.max': '512\n'
    }))).toBe(512)
    expect(constrainedPidsLimit('darwin', read({
      '/proc/self/limits': 'Max processes             256                  256                  processes\n'
    }))).toBeNull()
    expect(constrainedPidsLimit('linux', read({
      '/proc/self/limits': 'Max processes             unlimited            unlimited            processes\n',
      '/proc/self/cgroup': '0::/\n',
      '/sys/fs/cgroup/pids.max': '4096\n'
    }))).toBeNull()
    expect(constrainedPidsLimit('linux', () => null)).toBeNull()
  })
})
