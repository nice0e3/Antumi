import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_PLUGIN_ICON_BYTES } from '@antumi/protocol'
import { pngProblem, readIconFile, svgProblem } from './plugin-icon-file'
import { packFixture } from './plugin-fixtures'
import { readPluginPackage } from './plugin-package'

// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
// A brand mark as such files come: a BOM, a declaration, a comment, a gradient and a clip path by #id.
const LOGO = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<!-- Generator: a drawing tool -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">
  <defs>
    <linearGradient id="g"><stop offset="0" stop-color="#fc6d26"/><stop offset="1" stop-color="#e24329"/></linearGradient>
    <clipPath id="c"><rect width="24" height="24" rx="4"/></clipPath>
    <style><![CDATA[ .mark { fill: url(#g); } ]]></style>
  </defs>
  <g clip-path="url( '#c' )" style="opacity: .9"><path class="mark" d="M0 0h24v24H0z"/><use xlink:href="#c"/><use href='#c'/></g>
</svg>
`
const svg = (body: string, attributes = '') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"${attributes}>${body}</svg>`)

describe('a plugin\'s logo file', () => {
  it('passes a brand mark that keeps every reference inside itself', () => {
    expect(svgProblem(Buffer.from(LOGO))).toBeNull()
    expect(svgProblem(Buffer.from('<svg/>'))).toBeNull()
    expect(svgProblem(svg('<a href="#c"><title>Mark</title></a><animate attributeName="opacity" values="0;1"/>'))).toBeNull()
    const largest = `<svg><!--${'x'.repeat(MAX_PLUGIN_ICON_BYTES - 18)}--></svg>`
    expect(largest.length).toBe(MAX_PLUGIN_ICON_BYTES)
    expect(svgProblem(Buffer.from(largest))).toBeNull()
  })

  it.each([
    ['a script', svg('<script>alert(1)</script>'), '<script>'],
    ['a script written in capitals', svg('<SCRIPT>alert(1)</SCRIPT>'), '<script>'],
    ['a prefixed script', svg('<svg:script>alert(1)</svg:script>'), '<script>'],
    ['a foreign object', svg('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>'), 'foreignObject'],
    ['an image, even of the same file', svg('<image href="#a"/>'), '<image>'],
    ['a prefixed image', svg('<svg:image href="#a"/>'), '<image>'],
    ['an event handler on the root', svg('<path d="M0 0"/>', ' onload="alert(1)"'), '事件属性'],
    ['an event handler on a child', svg('<path d="M0 0" ONCLICK = "x()"/>'), '事件属性'],
    // Over the whole text on purpose, as the market's scan reads it.
    ['what reads as an event handler in a title', svg('<title>switch on = off</title>'), '事件属性'],
    ['a link leaving the file', svg('<a href="https://example.com"><rect/></a>'), 'href'],
    ['a javascript link', svg('<a xlink:href="javascript:alert(1)"><rect/></a>'), 'xlink:href'],
    ['a use of another file', svg('<use href="other.svg#mark"/>'), 'href'],
    ['an encoded fragment', svg('<use href="&#35;a"/>'), 'href'],
    ['an unquoted reference', svg('<use href=x.svg/>'), 'href'],
    ['an href in a description', svg('<desc>see HREF="https://example.com"</desc>'), 'HREF'],
    ['a remote url()', svg('<rect style="fill:url(https://example.com/x)"/>'), 'url()'],
    ['a data url()', svg('<rect fill="url(data:image/png;base64,AAAA)"/>'), 'url()'],
    ['a quoted remote url()', svg('<style>rect { fill: url( "x.svg#g" ) }</style>'), 'url()'],
    ['a style import', svg('<style>@import url("https://example.com/a.css");</style>'), '@import'],
    ['an import without url()', svg('<style>@import "https://example.com/a.css";</style>'), '@import'],
    ['an escaped url(', svg('<rect style="fill:\\75 rl(https://example.com/x)"/>'), '反斜杠'],
    ['a backslash anywhere', svg('<desc>C:\\logo</desc>'), '反斜杠'],
    ['an entity', Buffer.from('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg>&x;</svg>'), 'DOCTYPE'],
    ['a bare entity', Buffer.from('<!ENTITY x SYSTEM "file:///etc/passwd"><svg/>'), 'DOCTYPE'],
    ['a doctype', Buffer.from('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg/>'), 'DOCTYPE'],
    ['a stylesheet instruction', Buffer.from('<?xml-stylesheet type="text/css"?><svg/>'), '根元素'],
    ['another root', Buffer.from('<html><svg/></html>'), '根元素'],
    ['text before the root', Buffer.from('hello <svg/>'), '根元素'],
    ['a root merely starting with svg', Buffer.from('<svgx/>'), '根元素'],
    ['nothing', Buffer.from(''), '根元素'],
    ['not UTF-8', Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff, 0xfe, 0x3e]), 'UTF-8'],
    ['a NUL', Buffer.from('<svg>\0</svg>'), '文本'],
    ['PNG bytes named .svg', PNG, '扩展名']
  ])('refuses an SVG with %s', (_, data, message) => {
    expect(svgProblem(data)).toContain(message)
  })

  it('takes a PNG by its signature, and nothing else under its name', () => {
    expect(pngProblem(PNG)).toBeNull()
    expect(pngProblem(Buffer.from(LOGO))).toContain('扩展名')
    expect(pngProblem(PNG.subarray(0, 7))).toContain('扩展名')
  })

  describe('read from a package', () => {
    let root: string
    beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-icon-')) })
    afterEach(() => rm(root, { recursive: true, force: true }))

    it('hands an SVG or a PNG over as a data URL of its bytes', async () => {
      await mkdir(path.join(root, 'assets'))
      await writeFile(path.join(root, 'assets/logo.svg'), LOGO)
      await writeFile(path.join(root, 'logo.png'), PNG)
      expect(await readIconFile(root, 'assets/logo.svg')).toEqual({ data: `data:image/svg+xml;base64,${Buffer.from(LOGO).toString('base64')}` })
      expect(await readIconFile(root, 'logo.png')).toEqual({ data: `data:image/png;base64,${PNG.toString('base64')}` })
    })

    it('refuses a file that is missing, oversized, mislabelled, outside the package or a link', async () => {
      await expect(readIconFile(root, 'icon.svg')).rejects.toThrow('找不到插件图标 icon.svg')
      await writeFile(path.join(root, 'big.svg'), `<svg>${' '.repeat(MAX_PLUGIN_ICON_BYTES)}</svg>`)
      await expect(readIconFile(root, 'big.svg')).rejects.toThrow('超过 16 KiB')
      await writeFile(path.join(root, 'fake.png'), LOGO)
      await expect(readIconFile(root, 'fake.png')).rejects.toThrow('内容与扩展名不符')
      await expect(readIconFile(root, '../icon.svg')).rejects.toThrow('路径')
      await writeFile(path.join(root, 'real.svg'), LOGO)
      await symlink(path.join(root, 'real.svg'), path.join(root, 'linked.svg'))
      await expect(readIconFile(root, 'linked.svg')).rejects.toThrow('符号链接')
    })

    it('checks the file with the manifest, which a bad one makes invalid', async () => {
      const manifest = await packFixture(root, { extra: { icon: { file: 'icon.svg' } } })
      await expect(readPluginPackage(root, '0.19.6')).rejects.toThrow('找不到插件图标')
      await writeFile(path.join(root, 'icon.svg'), svg('<script>alert(1)</script>'))
      await expect(readPluginPackage(root, '0.19.6')).rejects.toThrow('<script>')
      await writeFile(path.join(root, 'icon.svg'), LOGO)
      expect(await readPluginPackage(root, '0.19.6')).toEqual({ manifest, icon: { data: `data:image/svg+xml;base64,${Buffer.from(LOGO).toString('base64')}` } })
      // A path icon names no file and brings none.
      const plain = await packFixture(root, { extra: { icon: { path: 'M4 10h12' } } })
      expect(await readPluginPackage(root, '0.19.6')).toEqual({ manifest: plain })
    })
  })
})
