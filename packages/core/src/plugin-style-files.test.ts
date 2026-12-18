import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PLUGIN_PALETTE_FILE_BYTES, PLUGIN_THEME_FILE_BYTES } from '@antumi/protocol'
import { readManifest } from './plugin-package'
import { checkStyleFiles, readStyleFiles } from './plugin-style-files'

const palette = (extra: object = {}) => ({ format: 'antumi-palette', version: 1, id: 'sea', name: 'Sea', light: { '--text': '#111111' }, dark: { '--text': '#eeeeee' }, ...extra })
const theme = (extra: object = {}) => ({ format: 'antumi-markdown-theme', version: 1, name: 'Calm', css: 'h2 { color: red; }', ...extra })

describe('themes and palettes a plugin ships', () => {
  let root: string
  const put = async (name: string, content: unknown) => {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await writeFile(path.join(root, name), typeof content === 'string' ? content : JSON.stringify(content))
  }
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'antumi-style-files-')) })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('serves the declared files as parsed JSON', async () => {
    await put('themes/a.json', theme())
    await put('palettes/a.json', palette())
    expect(await readStyleFiles(root, { markdownThemes: [{ path: 'themes/a.json' }], palettes: [{ path: 'palettes/a.json' }] })).toEqual({
      themes: [{ path: 'themes/a.json', theme: theme() }], palettes: [{ path: 'palettes/a.json', palette: palette() }]
    })
  })

  it('serves nothing for a plugin that declares nothing, and leaves out a file gone bad since install', async () => {
    expect(await readStyleFiles(root, {})).toEqual({ themes: [], palettes: [] })
    await put('palettes/bad.json', '{ nope')
    await put('palettes/ok.json', palette())
    const served = await readStyleFiles(root, { palettes: [{ path: 'palettes/bad.json' }, { path: 'palettes/ok.json' }, { path: 'palettes/missing.json' }] })
    expect(served.palettes.map((file) => file.path)).toEqual(['palettes/ok.json'])
  })

  it.each([
    ['a missing file', async () => {}, /找不到/],
    ['not JSON', async () => put('f.json', 'nope'), /不是有效的 JSON/],
    ['a palette over its size', async () => put('f.json', palette({ name: 'x'.repeat(PLUGIN_PALETTE_FILE_BYTES) })), /超过 16 KiB/],
    ['a palette with a url() value', async () => put('f.json', palette({ light: { '--text': 'url(https://x.example/a.png)' } })), /色值「url\(https:\/\/x\.example\/a\.png\)」不是纯色/],
    ['a palette of the wrong format', async () => put('f.json', palette({ format: 'something' })), /配色文件 f.json 无效/]
  ])('refuses at install: %s', async (_name, setup, message) => {
    await setup()
    await expect(checkStyleFiles(root, { palettes: [{ path: 'f.json' }] })).rejects.toThrow(message)
  })

  it.each([
    ['a theme over 64 KiB', async () => put('t.json', theme({ css: 'a{}'.repeat(PLUGIN_THEME_FILE_BYTES) })), /超过 64 KiB/],
    ['a file that is no theme', async () => put('t.json', { hello: 1 }), /Markdown 主题文件 t.json 无效/]
  ])('refuses a theme at install: %s', async (_name, setup, message) => {
    await setup()
    await expect(checkStyleFiles(root, { markdownThemes: [{ path: 't.json' }] })).rejects.toThrow(message)
  })

  it('does not follow a link out of the package', async () => {
    await put('real.json', palette())
    await symlink(path.join(root, 'real.json'), path.join(root, 'link.json'))
    await expect(checkStyleFiles(root, { palettes: [{ path: 'link.json' }] })).rejects.toThrow(/符号链接/)
  })

  it('is checked with the manifest at install', async () => {
    await put('manifest.json', { id: 'demo.look', version: '1.0.0', engines: { antumi: '>=0.1.0' }, contributes: { palettes: [{ path: 'p.json' }], markdownThemes: [{ path: 't.json' }] } })
    await put('p.json', palette())
    await put('t.json', theme())
    expect((await readManifest(root, '1.0.0')).contributes.palettes).toEqual([{ path: 'p.json' }])
    await put('p.json', palette({ dark: { '--text': 'var(--x)' } }))
    await expect(readManifest(root, '1.0.0')).rejects.toThrow()
  })
})
