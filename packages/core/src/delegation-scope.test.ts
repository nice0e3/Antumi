import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { delegationScopeNote, overlapping, resolveDelegationScope, sameScope } from './delegation-scope'

describe('the directories a delegated member may edit', () => {
  let root: string
  let repo: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-scope-')))
    repo = path.join(root, 'project')
    mkdirSync(path.join(repo, 'sim', 'tb'), { recursive: true })
    mkdirSync(path.join(repo, 'host'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('reads each from the first project, outermost only, and none where it takes in every project', async () => {
    expect(await resolveDelegationScope(['sim/tb', 'host', path.join(repo, 'sim')], [repo], [])).toEqual([path.join(repo, 'sim'), path.join(repo, 'host')].sort((a, b) => a.length - b.length || a.localeCompare(b)))
    // A module about to be made is in the project as much as one already there.
    expect(await resolveDelegationScope(['new-module/src'], [repo], [])).toEqual([path.join(repo, 'new-module', 'src')])
    expect(await resolveDelegationScope(['.', 'sim'], [repo], [])).toBeNull()
  })

  it('refuses a directory out of the caller\'s writable projects, through a link or in a reference', async () => {
    const outside = path.join(root, 'outside'); mkdirSync(outside)
    symlinkSync(outside, path.join(repo, 'link'))
    const docs = path.join(root, 'docs'); mkdirSync(docs)
    for (const scope of [['../outside'], ['link/new'], [outside], [docs]]) {
      await expect(resolveDelegationScope(scope, [repo], [docs])).rejects.toMatchObject({ reason: 'invalid-params' })
    }
    await expect(resolveDelegationScope(['sim'], [], [])).rejects.toMatchObject({ reason: 'invalid-params' })
  })

  it('keeps a scope under the project as the caller has it, though it is reached by a link', async () => {
    const linked = path.join(root, 'linked'); symlinkSync(repo, linked)
    expect(await resolveDelegationScope(['sim'], [linked], [])).toEqual([path.join(linked, 'sim')])
  })

  it('tells overlapping directories apart on Windows, whatever their case or drive', () => {
    expect(overlapping(['C:\\work\\01'], ['c:\\WORK\\01\\项目A'], path.win32)).toBe(true)
    expect(overlapping(['C:\\work\\01\\项目A'], ['C:\\work\\01\\项目B'], path.win32)).toBe(false)
    expect(overlapping(['C:\\work\\01'], ['D:\\work\\01'], path.win32)).toBe(false)
    expect(overlapping(['/work/app-sim'], ['/work/app'])).toBe(false)
  })

  it('shows the member its directories from where it starts, and compares scopes whole', () => {
    expect(delegationScopeNote([path.join(repo, 'sim'), path.join(root, 'other')], repo)).toContain(`你只能修改这些目录里的文件：sim、${path.join(root, 'other')}。`)
    expect(sameScope(null, null)).toBe(true)
    expect(sameScope(['/a'], ['/a'])).toBe(true)
    expect(sameScope(['/a'], null)).toBe(false)
  })
})
