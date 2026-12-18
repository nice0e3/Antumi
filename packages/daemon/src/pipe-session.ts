import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { cleanEnv, envValue, planLaunch, withoutEnv, type DaemonParsedParams } from '@antumi/protocol/node'
import type { HostedProcess, ProcessEvents } from './session-host'

const ignore = () => {}

// When a background descendant inherits stdout or stderr, `close` never fires after the main
// process exits. Drain buffered output briefly after `exit`, with a hard ceiling for noisy children.
const EXIT_DRAIN_IDLE_MS = 100
const EXIT_DRAIN_MAX_MS = 500

function unrefStream(stream: object): void {
  if ('unref' in stream && typeof stream.unref === 'function') stream.unref()
}

// A shell reports a process killed by a signal as 128 plus the signal's number.
function signalExitCode(signal: NodeJS.Signals | null): number {
  return signal ? 128 + (os.constants.signals[signal] ?? 0) : -1
}

function killWindowsTree(child: ReturnType<typeof spawn>, pid: number): void {
  const root = envValue(process.env, 'SystemRoot', 'win32') ?? 'C:\\Windows'
  const fallback = () => {
    // Restrictive hosts may forbid process enumeration, which taskkill /T requires.
    // At least stop the process we own, without looking up another process by PID.
    if (!child.killed && child.exitCode === null && child.signalCode === null) child.kill()
  }
  const killer = spawn(path.win32.join(root, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  killer.once('error', fallback)
  killer.once('close', (code) => { if (code !== 0) fallback() })
}

// clean: the daemon's own environment is cut down to what any process needs (cleanEnv).
export function startPipe({ command, args, cwd, env, unsetEnv }: DaemonParsedParams<'spawnPipe'>, events: ProcessEvents, clean = false): HostedProcess {
  // Agent argv never goes through a shell: a Windows .cmd shim is read for what it runs.
  const inherited = withoutEnv(clean ? cleanEnv(process.env) : process.env, unsetEnv)
  const launch = planLaunch(command, args, cwd, { ...inherited, ...env })
  // Its own process group on POSIX, so a kill also reaches what the agent started (a background shell).
  const group = process.platform !== 'win32'
  const child = spawn(launch.file, launch.args, { cwd, env: launch.env, stdio: 'pipe', detached: group, windowsHide: true })
  let exited = false
  let processExited = false
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined

  const finish = (exitCode: number) => {
    if (exited) return
    exited = true
    clearTimeout(idleTimer)
    clearTimeout(deadlineTimer)
    idleTimer = undefined
    deadlineTimer = undefined
    child.stdout.off('data', onStdout)
    child.stderr.off('data', onStderr)
    child.off('error', onError)
    child.off('exit', onExit)
    child.off('close', onClose)
    // Keep a closure-free error handler so later child errors cannot crash the daemon while
    // allowing the finished session's buffers to be garbage-collected even if stdio stays open.
    child.on('error', ignore)
    if (!child.stdin.destroyed) child.stdin.destroy()
    // Keep draining any inherited stdout/stderr silently without destroying them, so a detached
    // background server (e.g. a dev preview) neither blocks on a full pipe nor dies with EPIPE,
    // while unref lets the daemon exit cleanly if it retires before that server stops.
    if (!child.stdout.destroyed && !child.stdout.readableEnded) {
      child.stdout.resume()
      unrefStream(child.stdout)
    }
    if (!child.stderr.destroyed && !child.stderr.readableEnded) {
      child.stderr.resume()
      unrefStream(child.stderr)
    }
    child.unref()
    events.exit(exitCode)
  }

  const onStdout = (chunk: string) => {
    idleTimer?.refresh()
    events.output(chunk)
  }

  const onStderr = (chunk: string) => {
    idleTimer?.refresh()
    events.errorOutput(chunk)
  }

  // Without a pid the spawn itself failed (EACCES, say), and nothing else will report it.
  const onError = () => {
    if (child.pid === undefined) finish(-1)
  }

  // Prefer `close` so buffered output finishes draining; fall back after `exit` if a descendant keeps stdio open.
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    const exitCode = code ?? signalExitCode(signal)
    processExited = true
    idleTimer = setTimeout(() => finish(exitCode), EXIT_DRAIN_IDLE_MS).unref()
    deadlineTimer = setTimeout(() => finish(exitCode), EXIT_DRAIN_MAX_MS).unref()
  }

  const onClose = (code: number | null, signal: NodeJS.Signals | null) => finish(code ?? signalExitCode(signal))

  // Decoded as a stream, so a character split across chunks is not garbled.
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', onStdout)
  child.stderr.on('data', onStderr)
  // A write racing the exit fails with EPIPE; unhandled, it would take the daemon and every PTY with it.
  child.stdin.on('error', ignore)
  child.stdout.on('error', ignore)
  child.stderr.on('error', ignore)
  child.on('error', onError)
  child.on('exit', onExit)
  child.on('close', onClose)

  return {
    get pid() { return child.exitCode === null && child.signalCode === null ? child.pid : undefined },
    write(data) {
      if (!exited && !processExited && child.stdin.writable) child.stdin.write(data)
    },
    resize() {},
    requestExit() { if (!exited && !processExited && child.stdin.writable) child.stdin.end() },
    kill(force) {
      // After exit the bounded drain will confirm the stop without dropping queued output.
      if (exited || processExited || child.pid === undefined) return
      if (process.platform === 'win32') {
        // Windows has no polite signal to send; /T takes the agent's own children with it.
        killWindowsTree(child, child.pid)
        return
      }
      try {
        process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM')
      } catch {
        // The group is already gone.
      }
    }
  }
}
