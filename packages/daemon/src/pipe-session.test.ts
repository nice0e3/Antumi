import { ChildProcess, spawn } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { startPipe } from './pipe-session'

vi.mock(import('node:child_process'), async (original) => ({ ...await original(), spawn: vi.fn() }))

afterEach(() => vi.useRealTimers())

it('keeps draining after a stop request races exit, up to the deadline', () => {
  vi.useFakeTimers()
  const child = Object.assign(new ChildProcess(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: 0,
    signalCode: null,
    unref: vi.fn()
  })
  vi.mocked(spawn).mockImplementationOnce(() => child)
  const events = { output: vi.fn(), errorOutput: vi.fn(), exit: vi.fn() }
  const processHandle = startPipe({ command: process.execPath, args: [], cwd: process.cwd(), env: {} }, events)

  child.emit('exit', 0, null)
  processHandle.kill(true)
  expect(events.exit).not.toHaveBeenCalled()

  for (let elapsed = 50; elapsed < 500; elapsed += 50) {
    vi.advanceTimersByTime(50)
    child.stdout.write('last output\n')
    child.stderr.write('last error\n')
  }
  expect(events.exit).not.toHaveBeenCalled()
  expect(events.output).toHaveBeenCalledTimes(9)
  expect(events.errorOutput).toHaveBeenCalledTimes(9)
  vi.advanceTimersByTime(50)
  expect(events.exit).toHaveBeenCalledExactlyOnceWith(0)

  child.stdout.write('background output\n')
  child.stderr.write('background error\n')
  child.emit('close', 0, null)
  expect(events.output).toHaveBeenCalledTimes(9)
  expect(events.errorOutput).toHaveBeenCalledTimes(9)
  expect(events.exit).toHaveBeenCalledExactlyOnceWith(0)
})
