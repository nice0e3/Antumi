import { describe, expect, it } from 'vitest'
import { runsUnder } from './process-lineage'
import type { ProcessIdentity } from './listening-processes'

const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, '0')}:00.0000000Z`
const table: ProcessIdentity[] = [
  { pid: 1, parentPid: 0, startedAt: at(0), command: 'launchd' },
  { pid: 100, parentPid: 1, startedAt: at(1), command: 'opencode' },
  { pid: 110, parentPid: 100, startedAt: at(2), command: 'opencode' },
  { pid: 120, parentPid: 110, startedAt: at(3), command: 'node' },
  // Another conversation's agent, and the background service one of its shells started, which left the tree.
  { pid: 200, parentPid: 1, startedAt: at(1), command: 'opencode' },
  { pid: 300, parentPid: 1, startedAt: at(4), command: 'opencode' },
  { pid: 310, parentPid: 300, startedAt: at(5), command: 'node' }
]

describe('runsUnder', () => {
  it('takes a root and anything below it', () => {
    expect(runsUnder(100, [100], table)).toBe(true)
    expect(runsUnder(120, [100], table)).toBe(true)
  })

  it('refuses a process that left the tree, belongs to another root, or is gone', () => {
    expect(runsUnder(310, [100], table)).toBe(false)
    expect(runsUnder(120, [200], table)).toBe(false)
    expect(runsUnder(999, [100], table)).toBe(false)
  })

  it('does not climb through a pid that was reused after its process ended', () => {
    // On Windows an orphan keeps its dead parent's pid, which a later process may hold.
    const reused = [...table, { pid: 400, parentPid: 100, startedAt: at(0), command: 'node' }]
    expect(runsUnder(400, [100], reused)).toBe(false)
  })

  it('ends on a cycle', () => {
    expect(runsUnder(500, [100], [{ pid: 500, parentPid: 501, startedAt: 'x', command: 'a' }, { pid: 501, parentPid: 500, startedAt: 'y', command: 'b' }])).toBe(false)
  })
})
