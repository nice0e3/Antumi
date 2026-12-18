import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginManifest } from '@antumi/protocol'
import { dueAfter, nextDue, PluginSchedules, type ScheduleTarget } from './plugin-schedules'

const MINUTE = 60_000
const manifest = (id: string, schedules: object[]) => PluginManifest.parse({ id, version: '1.0.0', engines: { antumi: '>=0.15.0 <1.0.0' }, contributes: { sources: [], pages: [], events: ['plugin.installed'], schedules }, entry: { runtime: 'node', main: 'main.mjs' }, access: { antumi: [] } })
const target = (id: string, schedules: object[], features?: string[]): ScheduleTarget => ({ id, manifest: manifest(id, schedules), features })

describe('when a schedule is next due', () => {
  it('puts an interval that many minutes on', () => {
    expect(nextDue({ id: 'a', every: 10 }, 1000)).toBe(1000 + 10 * MINUTE)
  })

  it('puts a cron at its next time, strictly after now', () => {
    const at = new Date(2026, 11, 12, 9, 0, 0).getTime()
    expect(nextDue({ id: 'a', cron: '0 9 * * *' }, at)).toBe(new Date(2026, 11, 13, 9, 0, 0).getTime())
    expect(nextDue({ id: 'a', cron: '30 9 * * *' }, at)).toBe(new Date(2026, 11, 12, 9, 30, 0).getTime())
  })

  it('keeps an interval\'s beat, and goes on from now when the beat is long past', () => {
    expect(dueAfter({ id: 'a', every: 10 }, 100 * MINUTE, 100 * MINUTE + 5)).toBe(110 * MINUTE)
    // The machine slept for hours: one run, then ten minutes from waking.
    expect(dueAfter({ id: 'a', every: 10 }, 100 * MINUTE, 500 * MINUTE)).toBe(510 * MINUTE)
  })

  it('moves a cron on from now, not from when it was due', () => {
    const woke = new Date(2026, 11, 12, 15, 0, 0).getTime()
    expect(dueAfter({ id: 'a', cron: '0 * * * *' }, new Date(2026, 11, 12, 9, 0, 0).getTime(), woke)).toBe(new Date(2026, 11, 12, 16, 0, 0).getTime())
  })
})

describe('the schedule timer', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 12, 8, 0, 0)) })
  afterEach(() => vi.useRealTimers())

  it('sets no timer when no plugin has a schedule', () => {
    const schedules = new PluginSchedules(vi.fn())
    schedules.rebuild([target('acme.a', [])])
    expect(schedules.armed).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fires an interval after that long and again at the interval', () => {
    const due = vi.fn()
    const schedules = new PluginSchedules(due)
    schedules.rebuild([target('acme.a', [{ id: 'sync', every: 10 }])])
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(10 * MINUTE - 1)
    expect(due).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(due).toHaveBeenCalledExactlyOnceWith('acme.a', 'sync')
    vi.advanceTimersByTime(10 * MINUTE)
    expect(due).toHaveBeenCalledTimes(2)
    schedules.stop()
  })

  it('arms one timer for the earliest of all plugins', () => {
    const due = vi.fn()
    const schedules = new PluginSchedules(due)
    schedules.rebuild([target('acme.a', [{ id: 'slow', every: 60 }]), target('acme.b', [{ id: 'quick', every: 5 }])])
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(5 * MINUTE)
    expect(due.mock.calls).toEqual([['acme.b', 'quick']])
    schedules.stop()
  })

  it('fires a cron at its time', () => {
    const due = vi.fn()
    const schedules = new PluginSchedules(due)
    schedules.rebuild([target('acme.a', [{ id: 'morning', cron: '30 8 * * *' }])])
    vi.advanceTimersByTime(30 * MINUTE)
    expect(due).toHaveBeenCalledExactlyOnceWith('acme.a', 'morning')
    schedules.stop()
  })

  it('runs a late timer once and carries on from now, replaying nothing', () => {
    const due = vi.fn()
    const schedules = new PluginSchedules(due)
    schedules.rebuild([target('acme.a', [{ id: 'sync', every: 10 }])])
    // The machine slept six hours: the clock moves, the timer fires on waking.
    vi.setSystemTime(Date.now() + 6 * 60 * MINUTE)
    vi.advanceTimersByTime(10 * MINUTE)
    expect(due).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10 * MINUTE)
    expect(due).toHaveBeenCalledTimes(2)
    schedules.stop()
  })

  it('keeps a schedule\'s time over a rebuild, restarts a changed one and drops what is gone', () => {
    const due = vi.fn()
    const schedules = new PluginSchedules(due)
    schedules.rebuild([target('acme.a', [{ id: 'sync', every: 10 }])])
    vi.advanceTimersByTime(6 * MINUTE)
    schedules.rebuild([target('acme.a', [{ id: 'sync', every: 10 }])])
    vi.advanceTimersByTime(4 * MINUTE)
    expect(due).toHaveBeenCalledTimes(1)
    schedules.rebuild([target('acme.a', [{ id: 'sync', every: 20 }])])
    vi.advanceTimersByTime(10 * MINUTE)
    expect(due).toHaveBeenCalledTimes(1)
    schedules.rebuild([])
    expect(schedules.armed).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves out a plugin whose SDK does not take schedules', () => {
    const schedules = new PluginSchedules(vi.fn())
    schedules.rebuild([target('acme.a', [{ id: 'sync', every: 10 }], ['event'])])
    expect(schedules.armed).toBe(false)
  })
})
