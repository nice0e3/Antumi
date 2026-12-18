import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { projectIcon } from './project-icon'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>'
const dataUrl = (type: string, text: string) => `data:${type};base64,${Buffer.from(text).toString('base64')}`

describe('projectIcon', () => {
  let base: string
  let root: string
  // Each test asks at a later time than the last, so no answer comes from the cache.
  let now = 0
  const ask = (folder = root) => projectIcon(folder, now += 3_600_000)
  const write = (relative: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true })
    writeFileSync(path.join(root, relative), content)
  }
  beforeEach(() => {
    base = mkdtempSync(path.join(os.tmpdir(), 'antumi-project-icon-'))
    root = path.join(base, 'project')
    mkdirSync(root)
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('takes the likeliest of the usual places first', async () => {
    write('assets/logo.svg', '<svg/>')
    write('public/favicon.svg', SVG)
    expect(await ask()).toBe(dataUrl('image/svg+xml', SVG))
  })

  it('follows a page\'s <link rel="icon"> into public/', async () => {
    write('index.html', '<head><link href="/brand/mark.png?v=2" rel="icon"></head>')
    write('public/brand/mark.png', 'png')
    expect(await ask()).toBe(dataUrl('image/png', 'png'))
  })

  it('is null for no icon, one too large, or one leading outside', async () => {
    expect(await ask()).toBeNull()
    write('favicon.png', Buffer.alloc(1024 * 1024 + 1))
    expect(await ask()).toBeNull()
    writeFileSync(path.join(base, 'outside.svg'), SVG)
    symlinkSync(path.join(base, 'outside.svg'), path.join(root, 'favicon.svg'))
    expect(await ask()).toBeNull()
    write('index.html', '<link rel="icon" href="../outside.svg">')
    expect(await ask()).toBeNull()
  })

  it('answers from memory until the file could have changed', async () => {
    write('favicon.svg', SVG)
    const at = now += 3_600_000
    expect(await projectIcon(root, at)).not.toBeNull()
    rmSync(path.join(root, 'favicon.svg'))
    expect(await projectIcon(root, at + 1_000)).not.toBeNull()
    expect(await projectIcon(root, at + 11 * 60_000)).toBeNull()
  })
})
