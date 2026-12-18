import * as pty from 'node-pty'
import { planLaunch, withoutEnv, type DaemonParsedParams } from '@antumi/protocol/node'
import type { HostedProcess, ProcessEvents } from './session-host'

type Launch = Omit<DaemonParsedParams<'spawn'>, 'cols' | 'rows'>

// A POSIX PTY needs a UTF-8 locale so line editors (zsh ZLE, readline) do not fall back to
// C/ASCII and garble multi-byte input. GUI-launched macOS apps inherit launchd's environment
// without LANG or LC_CTYPE, and bare Linux/SSH hosts may leave LANG unset or set to C/POSIX.
// Explicit LANG values and unsetEnv(['LANG']) from the caller always take precedence.
export function ptyLocaleEnv(
  inherited: NodeJS.ProcessEnv,
  env: Readonly<Record<string, string>>,
  unsetEnv?: readonly string[],
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  if (platform === 'win32') return {}
  if (unsetEnv?.includes('LANG') || Object.hasOwn(env, 'LANG')) return {}
  const merged = { ...inherited, ...env }
  if (merged.LC_ALL || merged.LC_CTYPE) return {}
  const lang = merged.LANG
  if (lang && lang !== 'C' && lang !== 'POSIX') return {}
  return { LANG: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }
}

export function startPty({ command, args, cwd, env, unsetEnv }: Launch, cols: number, rows: number, events: ProcessEvents): HostedProcess {
  // Looked up first: node-pty on macOS and Linux reports a missing program only as exit code 1.
  const inherited = withoutEnv(process.env, unsetEnv)
  const locale = ptyLocaleEnv(inherited, env, unsetEnv)
  const launch = planLaunch(command, args, cwd, { ...inherited, ...locale, ...env, TERM: 'xterm-256color' })
  // On Windows the ConPTY node-pty ships, which keeps wide characters in a TUI's rows where an
  // older system one garbles them.
  const proc = pty.spawn(launch.file, launch.args, { name: 'xterm-256color', cwd, cols, rows, env: launch.env, useConptyDll: process.platform === 'win32' })
  proc.onData(events.output)
  // ConPTY can close without a status. Report an unknown failure, not a missing exit event.
  proc.onExit(({ exitCode }) => events.exit(exitCode ?? -1))
  return {
    pid: proc.pid,
    write: (data) => proc.write(data),
    resize: (cols, rows) => proc.resize(cols, rows),
    // Interrupt the foreground command without typing a shell command into an arbitrary TUI.
    requestExit: () => proc.write('\x03'),
    // node-pty refuses a signal name on Windows, where every kill is forceful anyway.
    kill: (force) => (force && process.platform !== 'win32' ? proc.kill('SIGKILL') : proc.kill())
  }
}
