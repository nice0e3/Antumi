import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireHostLock, type HostLock } from './host-lock'

// /proc only exists on Linux; the start-time half of the checks is skipped elsewhere.
const itProc = existsSync('/proc/self/stat') ? it : it.skip

const VERSION = '0.0.0-lock-test'
const OTHER_VERSION = '0.0.0-other'

let homes: string[] = []
let children: Array<ReturnType<typeof spawn>> = []

function tempHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), 'antumi-lock-'))
  homes.push(home)
  return home
}

function lockPath(home: string): string {
  return path.join(home, 'host.lock')
}

async function mustLock(home: string, waitMs: number, takeoverWaitMs?: number): Promise<HostLock> {
  const lock = await acquireHostLock(home, VERSION, waitMs, takeoverWaitMs)
  if (lock === null) throw new Error(`expected the lock on ${home}`)
  return lock
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['--eval', 'process.exit(0)'])
  children.push(child)
  return await new Promise<number>((resolve) => child.on('exit', () => resolve(child.pid ?? 0)))
}

// A child that holds the lock the way a host of `version` would, leaving on SIGTERM unless wedged.
// The handler goes in before the lock is written: a waiter may signal the moment the file names
// the pid, and without the handler the default action would kill the child before it could leave.
function spawnHolder(
  home: string,
  version: string,
  wedged: boolean,
  verifiable: boolean = true
): ReturnType<typeof spawn> {
  const child = spawn(
    process.execPath,
    [
      '--eval',
      `const fs = require('node:fs')
      process.on('SIGTERM', () => { ${wedged ? '' : "fs.unlinkSync(process.argv[1]); process.exit(0)"} })
      let start = '-'
      try { start = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1).split(' ')[19] } catch {}
      if (!${verifiable}) start = '-'
      fs.writeFileSync(process.argv[1], process.pid + ' ' + start + ' ' + process.argv[2], { mode: 0o644 })
      setInterval(() => {}, 10000)`,
      lockPath(home),
      version
    ],
    { stdio: 'ignore' }
  )
  children.push(child)
  return child
}

async function waitForLock(home: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!existsSync(lockPath(home))) {
    if (Date.now() >= deadline) throw new Error(`no lock appeared in ${home}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

afterEach(() => {
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  children = []
  for (const home of homes) rmSync(home, { recursive: true, force: true })
  homes = []
})

describe('acquireHostLock', () => {
  it('takes the lock and releases it', async () => {
    const home = tempHome()
    const lock = await mustLock(home, 100)
    expect(readFileSync(lockPath(home), 'utf8')).toContain(String(process.pid))
    await lock.release()
    expect(existsSync(lockPath(home))).toBe(false)
  })

  it('re-acquires after a release', async () => {
    const home = tempHome()
    const first = await mustLock(home, 100)
    await first.release()
    const second = await mustLock(home, 100)
    await second.release()
  })

  it('yields to a holder in the same process', async () => {
    const home = tempHome()
    const first = await mustLock(home, 100)
    expect(await acquireHostLock(home, VERSION, 100)).toBeNull()
    await first.release()
  })

  it('waits for the given waitMs before yielding', async () => {
    const home = tempHome()
    const first = await mustLock(home, 100)
    const startedAt = Date.now()
    expect(await acquireHostLock(home, VERSION, 250)).toBeNull()
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(200)
    await first.release()
  })

  it('reclaims a lock left by a dead pid', async () => {
    const home = tempHome()
    writeFileSync(lockPath(home), `${await deadPid()} 12345`, { mode: 0o644 })
    const lock = await mustLock(home, 100)
    await lock.release()
  })

  itProc('treats a reused pid as a stale holder', async () => {
    const home = tempHome()
    // This process is alive, but the recorded start time is not ours: pid reuse, not a holder.
    writeFileSync(lockPath(home), `${process.pid} 999999`, { mode: 0o644 })
    const lock = await mustLock(home, 100)
    await lock.release()
  })

  it('does not release a lock stolen by another holder', async () => {
    const home = tempHome()
    const lock = await mustLock(home, 100)
    writeFileSync(lockPath(home), `${await deadPid()} 1`, { mode: 0o644 })
    await lock.release()
    expect(readFileSync(lockPath(home), 'utf8')).not.toContain(String(process.pid))
  })

  // Takeover signals a pid, so it needs the start time that proves the pid still names that host.
  itProc('takes over from a holder of another version that leaves on SIGTERM', async () => {
    const home = tempHome()
    const holder = spawnHolder(home, OTHER_VERSION, false)
    const exited = new Promise<number>((resolve) => holder.on('exit', (code) => resolve(code ?? -1)))
    await waitForLock(home)
    const lock = await mustLock(home, 200, 5000)
    expect(await exited).toBe(0)
    await lock.release()
  })

  itProc('steals the lock from a wedged holder of another version', async () => {
    const home = tempHome()
    spawnHolder(home, OTHER_VERSION, true)
    await waitForLock(home)
    const startedAt = Date.now()
    const lock = await mustLock(home, 200, 300)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250)
    await lock.release()
  })

  it('yields to a holder whose start time cannot be verified', async () => {
    const home = tempHome()
    const holder = spawnHolder(home, OTHER_VERSION, false, false)
    await waitForLock(home)
    expect(await acquireHostLock(home, VERSION, 100)).toBeNull()
    expect(holder.exitCode).toBeNull()
  })

  it('yields to a holder of an unknown version', async () => {
    const home = tempHome()
    const holder = spawnHolder(home, '', true)
    await waitForLock(home)
    expect(await acquireHostLock(home, VERSION, 100)).toBeNull()
    expect(holder.exitCode).toBeNull()
  })
})
