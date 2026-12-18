import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorktreeRoots } from './worktree-roots'

describe('WorktreeRoots', () => {
  let dir: string
  let home: string
  let fallback: string
  let file: string
  let picked: string | null
  const id = (prefix: string) => `${prefix.padEnd(8, '0')}-0000-4000-8000-000000000000`
  const roots = () => new WorktreeRoots(fallback, { picked: () => picked, file, home })

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-roots-')))
    home = path.join(dir, 'home')
    fallback = path.join(home, 'worktrees')
    file = path.join(home, 'worktree-roots.json')
    mkdirSync(fallback, { recursive: true })
    picked = null
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('takes a folder outside Antumi\'s home and any git checkout, making it if missing', async () => {
    const made = path.join(dir, 'disk', 'worktrees')
    expect(await roots().check(`${made}${path.sep}`)).toBe(made)
    expect(existsSync(made)).toBe(true)
    // The default itself, by any path, is kept as no pick at all.
    expect(await roots().check(fallback)).toBeNull()
    expect(await roots().check(path.join(home, '.', 'worktrees'))).toBeNull()
  })

  it('refuses a relative path, a file, Antumi\'s home and a folder in a git checkout, making nothing', async () => {
    writeFileSync(path.join(dir, 'file'), '')
    const repo = path.join(dir, 'repo')
    execFileSync('git', ['init', '-q', repo])
    const refusals = [
      ['worktrees', 'worktree-root-not-absolute'],
      [path.join(dir, 'file'), 'worktree-root-not-directory'],
      [path.join(dir, 'file', 'below'), 'worktree-root-not-directory'],
      [home, 'worktree-root-in-home'],
      [path.join(home, 'sessions'), 'worktree-root-in-home'],
      [path.join(fallback, 'inner'), 'worktree-root-in-home'],
      [path.join(repo, 'worktrees'), 'worktree-root-in-git']
    ] as const
    for (const [input, reason] of refusals) await expect(roots().check(input), input).rejects.toMatchObject({ reason })
    expect([path.join(home, 'sessions'), path.join(repo, 'worktrees')].map(existsSync)).toEqual([false, false])
  })

  it('remembers every root it took or laid out under, across a restart', async () => {
    const first = path.join(dir, 'first')
    const second = path.join(dir, 'second')
    mkdirSync(second)
    const before = roots()
    await before.load()
    await before.check(first)
    picked = second
    await before.forId(id('a'))
    picked = null
    const after = roots()
    await after.load()
    expect(after.all()).toEqual([fallback, first, second])
    expect(after.current()).toBe(fallback)
  })

  it('lays an id out where it already has worktrees, else under the current root, refusing one that is not there', async () => {
    const old = path.join(dir, 'old')
    const current = path.join(dir, 'current')
    mkdirSync(path.join(old, id('a').slice(0, 8)), { recursive: true })
    mkdirSync(current)
    const known = roots()
    picked = old
    await known.forId(id('z'))
    picked = current
    // Its folder in a root it used before, or a worktree it recorded there, wins over the current root.
    expect(await known.forId(id('a'))).toBe(old)
    expect(await known.forId(id('b'), [null, path.join(fallback, id('b').slice(0, 8), 'app')])).toBe(fallback)
    expect(await known.forId(id('c'))).toBe(current)
    picked = path.join(dir, 'unmounted')
    await expect(known.forId(id('d'))).rejects.toMatchObject({ reason: 'worktree-root-unavailable' })
    expect(existsSync(picked)).toBe(false)
  })
})
