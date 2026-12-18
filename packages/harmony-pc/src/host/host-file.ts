import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CoreEndpoint } from '@antumi/protocol'
import { antumiPaths } from '@antumi/protocol/node'

export type HostFile = { webPort: number; core: CoreEndpoint; backend?: { kind: 'ssh'; host: string }; browser?: { port: number; token: string } }

function hostPath(home?: string): string {
  return path.join(antumiPaths(home).home, 'host.json')
}

export async function readHostFile(home?: string): Promise<HostFile | null> {
  try {
    const value: unknown = JSON.parse(await readFile(hostPath(home), 'utf8'))
    if (typeof value !== 'object' || value === null || !('webPort' in value) || !('core' in value)) return null
    const core = CoreEndpoint.safeParse(value.core)
    if (typeof value.webPort !== 'number' || !core.success) return null
    // Where the backend runs, for the shell to reach previews the same way it reaches the page; a
    // malformed one is dropped rather than trusted, so an old shell reads what it knows.
    let backend: { kind: 'ssh'; host: string } | undefined
    if ('backend' in value) {
      const named = value.backend
      if (typeof named === 'object' && named !== null && 'kind' in named && 'host' in named &&
        named.kind === 'ssh' && typeof named.host === 'string' && named.host !== '') {
        backend = { kind: 'ssh', host: named.host }
      }
    }
    // Where the browser bridge listens, likewise dropped when malformed: a bridge the shell cannot
    // parse is no bridge, and the rest of the handshake still stands.
    let browser: { port: number; token: string } | undefined
    if ('browser' in value) {
      const named = value.browser
      if (typeof named === 'object' && named !== null && 'port' in named && 'token' in named &&
        typeof named.port === 'number' && Number.isInteger(named.port) && named.port >= 1 && named.port <= 65535 &&
        typeof named.token === 'string' && named.token !== '') {
        browser = { port: named.port, token: named.token }
      }
    }
    return { webPort: value.webPort, core: core.data, ...(backend !== undefined ? { backend } : {}), ...(browser !== undefined ? { browser } : {}) }
  } catch {
    return null
  }
}

// Written beside the target and renamed, so a shell never reads a half-written handshake.
export async function writeHostFile(file: HostFile, home?: string): Promise<void> {
  const dir = antumiPaths(home).home
  // The app is a different uid and must reach host.json; a new directory is traversable, while an
  // existing one keeps whatever mode the user already had.
  await mkdir(dir, { recursive: true, mode: 0o755 })
  const target = path.join(dir, 'host.json')
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, JSON.stringify(file), { mode: 0o644 })
  // umask can narrow the mode writeFile asks for; the app must be able to read the handshake.
  await chmod(tmp, 0o644)
  await rename(tmp, target)
}

// The host that still owns the port removes its own handshake on close, so the file is a live
// clue instead of a permanent stale one; a file naming another port belongs to a different host
// and stays.
export async function removeHostFile(webPort: number, home?: string): Promise<void> {
  try {
    if ((await readHostFile(home))?.webPort === webPort) await unlink(hostPath(home))
  } catch {
    // Nothing to remove, or already gone.
  }
}

// The token stays out of the url: the page reads it from host.json through the bridge, and a url
// without one cannot leak it into a terminal, a log or a paste.
export function webUrl(port: number, core: CoreEndpoint): string {
  return `http://127.0.0.1:${port}/?port=${core.port}`
}
