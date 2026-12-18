import { spawn } from 'node:child_process'

const SHELL_TIMEOUT_MS = 3000

// Use a separate session so rc files cannot take over the terminal or keep the probe waiting.
export function runLoginShell(shell: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve) => {
    let stdout = ''
    const child = spawn(shell, args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // Already gone.
      }
      resolve(stdout)
    }, SHELL_TIMEOUT_MS)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.on('error', () => { clearTimeout(timer); resolve(stdout) })
    child.on('close', () => { clearTimeout(timer); resolve(stdout) })
  })
}
