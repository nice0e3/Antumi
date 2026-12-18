import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundleOf, leftovers, relaunchBundle, swapBlocked, swapInto } from './app-bundle-swap'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForFile(path: string, timeoutMs = 3000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (existsSync(path)) return
    await sleep(20)
  }
  throw new Error(`timed out waiting for ${path}`)
}

describe('app bundle swap', () => {
  const dirs: string[] = []
  const children: ChildProcess[] = []
  afterEach(() => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function folder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'antumi-swap-test-'))
    dirs.push(dir)
    return dir
  }

  function app(path: string, version: string): void {
    mkdirSync(join(path, 'Contents'), { recursive: true })
    writeFileSync(join(path, 'Contents', 'version'), version)
  }

  function spawnSleeper(): ChildProcess {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10_000)'], { stdio: 'ignore' })
    children.push(child)
    return child
  }

  async function deadPid(): Promise<number> {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
    children.push(child)
    const pid = child.pid
    if (!pid) throw new Error('missing child pid')
    await new Promise<void>((resolve) => child.once('exit', () => resolve()))
    return pid
  }

  // Stands in for /usr/bin/open: writes its arguments, NUL-delimited, then renames the file into
  // place so a reader never sees half of it.
  function fakeOpen(dir: string): { script: string; output: string } {
    const script = join(dir, 'fake-open.sh')
    const output = join(dir, 'open-args.bin')
    writeFileSync(script, `#!/bin/sh\nfor arg in "$@"; do printf '%s\\0' "$arg"; done > "$0.out.tmp"\nmv "$0.out.tmp" ${JSON.stringify(output)}\n`, { mode: 0o755 })
    return { script, output }
  }

  const recorded = (file: string) => readFileSync(file, 'utf8').split('\0').slice(0, -1)

  it('finds the bundle the executable runs from', () => {
    expect(bundleOf('/Applications/Antumi.app/Contents/MacOS/Antumi')).toBe('/Applications/Antumi.app')
    expect(bundleOf('/usr/local/bin/electron')).toBeNull()
  })

  it('puts the new version in place and the old one aside, both found as leftovers after', async () => {
    const dir = folder()
    const bundle = join(dir, 'Antumi.app')
    const staged = join(dir, '.Antumi-update.app')
    app(bundle, 'old')
    app(staged, 'new')
    const previous = await swapInto(bundle, staged, 42)
    expect(readFileSync(join(bundle, 'Contents', 'version'), 'utf8')).toBe('new')
    expect(readFileSync(join(previous, 'Contents', 'version'), 'utf8')).toBe('old')
    expect(existsSync(staged)).toBe(false)
    expect(await leftovers(bundle)).toEqual([join(dir, '.Antumi-previous-42.app')])
  })

  it('puts the old version back when the new one cannot move in', async () => {
    const dir = folder()
    const bundle = join(dir, 'Antumi.app')
    app(bundle, 'old')
    await expect(swapInto(bundle, join(dir, '.Antumi-update.app'))).rejects.toThrow()
    expect(readFileSync(join(bundle, 'Contents', 'version'), 'utf8')).toBe('old')
  })

  it('will not replace an app run from the dmg or translocated by Gatekeeper', async () => {
    expect(await swapBlocked('/Volumes/Antumi/Antumi.app')).toBe('read-only')
    expect(await swapBlocked('/private/var/folders/x/AppTranslocation/y/d/Antumi.app')).toBe('read-only')
    expect(await swapBlocked(null)).toBe('not-a-bundle')
    const dir = folder()
    app(join(dir, 'Antumi.app'), 'old')
    expect(await swapBlocked(join(dir, 'Antumi.app'))).toBeNull()
  })

  describe.skipIf(process.platform === 'win32')('relaunchBundle', () => {
    it('opens the bundle only once the process has exited', async () => {
      const dir = folder()
      const { script, output } = fakeOpen(dir)
      const bundle = join(dir, 'Antumi.app')
      const target = spawnSleeper()
      await relaunchBundle(bundle, { pid: target.pid, open: script })
      await sleep(200)
      expect(existsSync(output)).toBe(false)

      const exited = new Promise<void>((resolve) => target.once('exit', () => resolve()))
      target.kill('SIGTERM')
      await exited
      await waitForFile(output)
      expect(recorded(output)).toEqual(['-n', bundle])
    })

    it('passes a path with quotes, dollars and commands through untouched', async () => {
      const dir = folder()
      const { script, output } = fakeOpen(dir)
      const injected = join(dir, 'injected')
      const bundle = join(dir, `dir with 'sq' "dq" $HOME \`touch ${injected}\`; touch ${injected}`, 'Antumi Test.app')
      await relaunchBundle(bundle, { pid: await deadPid(), open: script })
      await waitForFile(output)
      expect(recorded(output)).toEqual(['-n', bundle])
      expect(existsSync(injected)).toBe(false)
    })
  })
})
