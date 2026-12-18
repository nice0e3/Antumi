import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export type PtyBinding = {
  connect(file: string, args: string[], cwd: string, cols: number, rows: number, env: string, onData: (data: string) => void, onExit: (code: number) => void): { fd: number; pid: number }
  write(fd: number, data: string): void
  resize(fd: number, cols: number, rows: number): void
  close(fd: number): void
}

export type PtyOptions = {
  cwd: string
  cols: number
  rows: number
  env: Record<string, string | undefined>
  // node-pty options the daemon passes; this binding has no use for them.
  name?: string
  useConptyDll?: boolean
}

export type PtyProcess = {
  pid: number
  onData(callback: (data: string) => void): void
  onExit(callback: (event: { exitCode: number }) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

export type PtySpawn = (file: string, args: string[], options: PtyOptions) => PtyProcess

export function createPty(native: PtyBinding): { spawn: PtySpawn } {
  return {
    spawn(file, args, options) {
      const dataListeners: Array<(data: string) => void> = []
      const exitListeners: Array<(event: { exitCode: number }) => void> = []

      const { fd, pid } = native.connect(
        file,
        args,
        options.cwd,
        options.cols,
        options.rows,
        serializeEnv(options.env),
        (data) => {
          for (const listener of dataListeners) listener(data)
        },
        (exitCode) => {
          for (const listener of exitListeners) listener({ exitCode })
        },
      )

      return {
        pid,
        onData(callback) {
          dataListeners.push(callback)
        },
        onExit(callback) {
          exitListeners.push(callback)
        },
        write(data) {
          native.write(fd, data)
        },
        resize(cols, rows) {
          native.resize(fd, cols, rows)
        },
        // M0 only closes: node-pty's signal argument has nowhere to go.
        kill() {
          native.close(fd)
        },
      }
    },
  }
}

export function spawn(file: string, args: string[], options: PtyOptions): PtyProcess {
  return createPty(loadBinding()).spawn(file, args, options)
}

function serializeEnv(env: Record<string, string | undefined>): string {
  return Object.entries(env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
}

function loadBinding(): PtyBinding {
  // The device probe bundles this file to CJS, where import.meta is not reliable. The explicit
  // path is checked first so that path never depends on it.
  const explicit = process.env.ANTUMI_PTY_BINDING
  if (explicit !== undefined && explicit !== '') return requireBinding(explicit)
  return requireBinding(fileURLToPath(new URL('../build/pty.node', import.meta.url)))
}

function requireBinding(path: string): PtyBinding {
  try {
    return createRequire(path)(path)
  } catch (error) {
    throw new Error(`pty binding not found: ${path}`, { cause: error })
  }
}
