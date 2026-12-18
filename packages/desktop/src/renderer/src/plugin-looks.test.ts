import { describe, expect, it } from 'vitest'
import type { PluginInfo } from '@antumi/protocol'
import { looksFallback, planLooksSync, refusalText, type RefusedLook } from './plugin-looks'

const plugin = (id: string, extra: Partial<PluginInfo> = {}): PluginInfo => ({
  id, version: '1.0.0', enabled: true, problem: null, contributions: [{ kind: 'palette', name: 'p.json' }],
  ...extra
} as PluginInfo)

describe('which plugins\' looks to fetch and drop', () => {
  it('fetches an enabled plugin that declares looks, and nothing for one that does not', () => {
    const plain = plugin('acme.plain', { contributions: [{ kind: 'skill', name: 's' }] })
    const none = plugin('acme.none', { contributions: undefined })
    expect(planLooksSync({}, [plugin('acme.look'), plain, none], true)).toEqual({ fetch: [plugin('acme.look')], drop: [] })
  })

  it('does not fetch again what is held at the same version, but does a new version', () => {
    expect(planLooksSync({ 'acme.look': '1.0.0' }, [plugin('acme.look')], true)).toEqual({ fetch: [], drop: [] })
    expect(planLooksSync({ 'acme.look': '0.9.0' }, [plugin('acme.look')], true).fetch).toHaveLength(1)
  })

  it('asks a dev plugin each time, its files changing under one version', () => {
    expect(planLooksSync({ 'acme.look': '1.0.0' }, [plugin('acme.look', { dev: true })], true).fetch).toHaveLength(1)
  })

  it('drops those disabled, failing, uninstalled, or all on a core without the feature', () => {
    const held = { 'acme.off': '1', 'acme.bad': '1', 'acme.gone': '1', 'acme.on': '1' }
    const plugins = [plugin('acme.off', { enabled: false }), plugin('acme.bad', { problem: 'broken' }), plugin('acme.on', { version: '1' })]
    expect(planLooksSync(held, plugins, true).drop.sort()).toEqual(['acme.bad', 'acme.gone', 'acme.off'])
    expect(planLooksSync(held, plugins, false)).toEqual({ fetch: [], drop: Object.keys(held) })
  })
})

describe('a saved theme or palette when plugins change', () => {
  const theme = { id: 'themes/calm.json', plugin: { id: 'acme.look', name: 'Look' } }
  const palette = { selection: 'plugin:acme.look:sea', plugin: 'acme.look' }
  const looks = { held: { 'acme.look': '1.0.0' }, themes: [theme], palettes: [palette] }
  const choice = { markdownTheme: 'plugin:acme.look:themes/calm.json', pluginPalette: 'plugin:acme.look:sea' }

  it('keeps both while the plugin is on and still ships them', () => {
    expect(looksFallback(choice, [plugin('acme.look')], looks)).toEqual({})
  })

  it('goes back to the defaults when the plugin is disabled or uninstalled', () => {
    const fallen = { markdownTheme: 'default', pluginPalette: null, palette: 'terracotta' }
    expect(looksFallback(choice, [plugin('acme.look', { enabled: false })], looks)).toEqual(fallen)
    expect(looksFallback(choice, [], looks)).toEqual(fallen)
  })

  it('goes back when the enabled plugin no longer has the one chosen', () => {
    expect(looksFallback(choice, [plugin('acme.look')], { held: { 'acme.look': '2.0.0' }, themes: [], palettes: [] })).toEqual({ markdownTheme: 'default', pluginPalette: null, palette: 'terracotta' })
  })

  it('waits while the plugin is on but its files are not here yet, so a start forgets nothing', () => {
    expect(looksFallback(choice, [plugin('acme.look')], { held: {}, themes: [], palettes: [] })).toEqual({})
  })

  it('leaves a built-in or personal choice alone', () => {
    expect(looksFallback({ markdownTheme: 'quiet', pluginPalette: null }, [], looks)).toEqual({})
    expect(looksFallback({ markdownTheme: 'user:5dde10ce-045e-42d5-b2d7-3510edf38fc1', pluginPalette: null }, [], looks)).toEqual({})
  })

  it('falls back only the one that went', () => {
    expect(looksFallback(choice, [plugin('acme.look')], { held: { 'acme.look': '1' }, themes: [theme], palettes: [] })).toEqual({ pluginPalette: null, palette: 'terracotta' })
  })
})

describe('a refusal in words', () => {
  const refused = (reason: RefusedLook['reason']): RefusedLook => ({ plugin: 'a.b', pluginName: 'A', path: 'p.json', kind: 'palette', reason })
  it('says a refused colour in Chinese, without the checker\'s English', () => {
    const text = refusalText(refused({ value: { problem: 'not-plain-colour', value: 'url(x)' } }))
    expect(text).toContain('url(x)')
    expect(text).toMatch(/不是纯色/)
    expect(text).not.toMatch(/plain colour/)
    expect(refusalText(refused({ value: { problem: 'too-long', value: '#aaa' } }))).toMatch(/太长/)
    expect(refusalText(refused({ duplicateId: 'sea' }))).toMatch(/重复/)
  })
})
