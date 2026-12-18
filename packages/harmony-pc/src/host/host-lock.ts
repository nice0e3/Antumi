import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { antumiPaths } from '@antumi/protocol/node'

// One host per home: a starting host takes ~/.antumi/host.lock, and a second start of the same
// build yields instead of fighting over host.json and the backends. The lock names its holder by
// pid, by the process start time (/proc field 22, so a reused pid never counts) and by version:
// a holder of another build is asked to leave — an app upgrade replaces a host the older app left
// running — while a wedged one is waited out and its lock taken. A crashed host's lock is
// reclaimed instead of blocking forever.

export type HostLock = { release: () => Promise<void> }

const POLL_MS = 50
const DEFAULT_WAIT_MS = 3000
const DEFAULT_TAKEOVER_WAIT_MS = 5000

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
}

async function startTime(pid: number): Promise<string> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    return stat.split(') ').at(-1)?.split(' ')[19] ?? ''
  } catch {
    // No /proc (macOS) or the process is already gone; liveness is then the whole check.
    return ''
  }
}

type Holder = { pid: number; start: string; version: string }

function parseLock(content: string): Holder | null {
  const [pidText, start, ...version] = content.trim().split(/\s+/)
  const pid = Number(pidText)
  if (!Number.isInteger(pid) || pid <= 0) return null
  return { pid, start: start !== undefined && start !== '-' ? start : '', version: version.join(' ') }
}

async function holderAlive(holder: Holder): Promise<boolean> {
  try {
    process.kill(holder.pid, 0)
  } catch (error) {
    return errorCode(error) === 'EPERM' // Exists, just not ours to signal.
  }
  const liveStart = await startTime(holder.pid)
  if (holder.start === '' || liveStart === '') return true
  return liveStart === holder.start
}

export async function acquireHostLock(
  home: string,
  version: string,
  waitMs: number = DEFAULT_WAIT_MS,
  takeoverWaitMs: number = DEFAULT_TAKEOVER_WAIT_MS
): Promise<HostLock | null> {
  const dir = antumiPaths(home).home
  await mkdir(dir, { recursive: true, mode: 0o755 })
  const lockPath = path.join(dir, 'host.lock')
  const mine = `${process.pid} ${(await startTime(process.pid)) || '-'} ${version}`

  const tryWrite = async (): Promise<boolean> => {
    try {
      await writeFile(lockPath, mine, { flag: 'wx', mode: 0o644 })
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return false
      throw error
    }
    // A waiter can unlink a lock it saw empty mid-write; only a read-back proves the file on disk
    // still names this process.
    try {
      return (await readFile(lockPath, 'utf8')) === mine
    } catch {
      return false
    }
  }

  const deadline = Date.now() + waitMs
  for (;;) {
    if (await tryWrite()) {
      return {
        release: async (): Promise<void> => {
          // Released only while the lock still names this process, so a stolen lock is not deleted.
          try {
            if ((await readFile(lockPath, 'utf8')) === mine) await unlink(lockPath)
          } catch {
            // Already gone; nothing to release.
          }
        }
      }
    }
    let content: string
    try {
      content = await readFile(lockPath, 'utf8')
    } catch {
      continue // Vanished between the failed write and the read.
    }
    const holder = parseLock(content)
    if (holder === null || !(await holderAlive(holder))) {
      try {
        await unlink(lockPath)
      } catch {
        // Another waiter removed it first; just retry.
      }
      continue
    }
    // A holder of an unknown version could be anything; only a known other build is asked to go.
    if (holder.version !== '' && holder.version !== version) {
      // Without a recorded start time the pid cannot be proven to be that host — on a platform
      // without /proc it may already be someone else's process. Yield rather than signal it.
      if (holder.start === '') return null
      try {
        process.kill(holder.pid, 'SIGTERM')
      } catch (error) {
        const code = errorCode(error)
        if (code === 'EPERM') return null // Not ours to stop; yield rather than fight.
        if (code === 'ESRCH') continue // Gone between the liveness check and the signal.
      }
      // It closes and releases the lock on SIGTERM; one that will not leave is waited out and
      // taken over — its content-guarded release then cannot delete the new holder's lock.
      const until = Date.now() + takeoverWaitMs
      let current = content
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        try {
          current = await readFile(lockPath, 'utf8')
        } catch {
          current = ''
          break // Released.
        }
        if (current !== content) break
      }
      if (current === content) {
        try {
          await unlink(lockPath)
        } catch {
          // Someone else already did.
        }
      }
      continue
    }
    if (Date.now() >= deadline) return null
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}
