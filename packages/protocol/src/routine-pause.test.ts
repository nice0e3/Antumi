import { describe, expect, it } from 'vitest'
import { failedRunsInARow, pausesForFailures, routineRunVerdict } from './routine-pause'

type Run = Parameters<typeof routineRunVerdict>[0]
const at = (createdAt: number, run: Partial<Run>): Run => ({ status: 'started', outcome: null, finishedAt: null, error: null, createdAt, ...run })
const failedStart = (createdAt = 10) => at(createdAt, { status: 'failed', error: 'agent-crashed' })
const failedTurn = (createdAt = 10) => at(createdAt, { finishedAt: createdAt + 1, outcome: 'failed', error: 'boom' })
const completed = (createdAt = 10) => at(createdAt, { finishedAt: createdAt + 1, outcome: 'completed' })
const scheduled = { enabled: true, schedule: { kind: 'daily', time: '10:00' } } as const

describe('routineRunVerdict', () => {
  it.each([
    ['a start core gave up on', failedStart(), 'failed'],
    ['a turn that failed', failedTurn(), 'failed'],
    ['a turn that completed', completed(), 'succeeded'],
    ['a run let pass', at(10, { status: 'cancelled', error: 'previous-running' }), null],
    ['a run waiting on the user', at(10, { finishedAt: 11, outcome: 'awaiting' }), null],
    ['a run interrupted', at(10, { finishedAt: 11, outcome: 'interrupted', error: 'agent-lost' }), null],
    ['a run under way', at(10, {}), null],
    ['a run still waiting to start', at(10, { status: 'waiting' }), null],
    ['a run whose routine was paused meanwhile', at(10, { status: 'failed', error: 'routine-paused' }), null],
    ['a run whose routine was deleted meanwhile', at(10, { status: 'failed', error: 'routine-not-found' }), null]
  ] as const)('%s counts as %s', (_name, run, verdict) => {
    expect(routineRunVerdict(run)).toBe(verdict)
  })
})

describe('pausesForFailures', () => {
  const five = [failedStart(50), failedTurn(40), failedStart(30), failedTurn(20), failedStart(10)]
  it.each([
    ['five failed in a row', five, null, true],
    ['four failed in a row', five.slice(0, 4), null, false],
    ['five failed, with skipped and waiting runs between', [failedStart(70), at(65, { status: 'cancelled', error: 'previous-awaiting' }), failedTurn(60), at(55, { finishedAt: 56, outcome: 'awaiting' }), failedStart(50), failedTurn(40), failedStart(30)], null, true],
    ['a success among them starts the count over', [failedStart(60), failedTurn(50), completed(45), failedStart(40), failedTurn(30), failedStart(20)], null, false],
    ['five failed after a success', [...five, completed(5)], null, true],
    ['failures before the user resumed it do not count', five, 25, false],
    ['five failed since the user resumed it', five, 10, true]
  ] as const)('%s: %s', (_name, runs, since, pauses) => {
    expect(pausesForFailures(scheduled, runs, since)).toBe(pauses)
  })

  it('leaves alone a routine already paused, or one run only by hand', () => {
    expect(pausesForFailures({ ...scheduled, enabled: false }, five, null)).toBe(false)
    expect(pausesForFailures({ enabled: true, schedule: { kind: 'manual' } }, five, null)).toBe(false)
  })

  it('counts back to the latest success', () => {
    expect(failedRunsInARow([failedStart(30), completed(20), failedStart(10)], null)).toBe(1)
    expect(failedRunsInARow([], null)).toBe(0)
  })
})
