import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PALETTES } from './palettes'
import { PALETTE_ALIASES, PALETTE_TOKENS, paletteStyle, readPluginPalette, resolvePalette, type PluginPalette } from './plugin-palettes'

const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
// The custom properties one palette block declares, and what each is set to.
function block(palette: string): Map<string, string> {
  const found = new RegExp(`(?::root,\\s*)?\\[data-palette='${palette}'\\]\\s*\\{([^}]*)\\}`).exec(styles)
  expect(found, palette).not.toBeNull()
  return new Map([...(found?.[1] ?? '').matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1] ?? '', (match[2] ?? '').trim()]))
}

describe('the tokens a plugin palette sets', () => {
  it.each(PALETTES)('are all defined by the built-in %s palette itself', (palette) => {
    const defined = block(palette)
    for (const token of PALETTE_TOKENS) expect(defined.has(token), `${palette} lacks ${token}`).toBe(true)
  })

  it('derive the aliases exactly as the built-in blocks do', () => {
    for (const palette of PALETTES) {
      const defined = block(palette)
      for (const [alias, token] of Object.entries(PALETTE_ALIASES)) expect(defined.get(alias), `${palette} ${alias}`).toBe(`var(${token})`)
    }
  })

  it('are colours, not sizes or fonts', () => {
    for (const token of PALETTE_TOKENS) expect(block('terracotta').get(token), token).toMatch(/^(?:light-dark\(|#|rgb|var\()/)
  })
})

const side = (value: string) => Object.fromEntries(PALETTE_TOKENS.map((token) => [token, value]))
const file = (extra: object = {}) => ({ format: 'antumi-palette', version: 1, id: 'sea', name: 'Sea', translations: { en: { name: 'Sea EN' } }, light: side('#112233'), dark: side('#ddeeff'), ...extra })
const owner = { id: 'acme.look', name: 'Look' }

describe('reading a plugin palette', () => {
  it('takes a palette that gives every token for light and dark', () => {
    const read = readPluginPalette(file(), owner, 'looks/sea.json')
    expect(read).toMatchObject({ palette: { selection: 'plugin:acme.look:sea', plugin: 'acme.look', pluginName: 'Look', path: 'looks/sea.json', id: 'sea', name: 'Sea', nameEn: 'Sea EN' } })
  })

  it('refuses one that leaves tokens out, naming them', () => {
    const { '--accent': _a, ...light } = side('#112233')
    const { '--text': _t, '--fill': _f, ...dark } = side('#ddeeff')
    expect(readPluginPalette(file({ light, dark }), owner, 'p.json')).toEqual({ problem: 'missing tokens', missing: ['--fill', '--text', '--accent'].sort((a, b) => PALETTE_TOKENS.indexOf(a as never) - PALETTE_TOKENS.indexOf(b as never)) })
  })

  it('refuses a token the built-in palettes do not have', () => {
    expect(readPluginPalette(file({ light: { ...side('#112233'), '--radius': '#fff', '--pointer-events': '#fff' } }), owner, 'p.json')).toEqual({ problem: 'unknown tokens', unknown: ['--radius', '--pointer-events'] })
  })

  it('refuses a value that is no plain colour, and a file of the wrong format', () => {
    expect(readPluginPalette(file({ dark: { ...side('#ddeeff'), '--bg': 'x' } }), owner, 'p.json')).toMatchObject({ problem: expect.stringContaining('not a plain colour') })
    const read = readPluginPalette(file({ light: { ...side('#112233'), '--text': 'url(https://x.example/a.png)' } }), owner, 'p.json')
    expect(read).toMatchObject({ problem: expect.stringContaining('not a plain colour'), value: { problem: 'not-plain-colour', value: 'url(https://x.example/a.png)' } })
    expect(readPluginPalette({ ...file(), format: 'other' }, owner, 'p.json')).toHaveProperty('problem')
    expect(readPluginPalette(null, owner, 'p.json')).toHaveProperty('problem')
  })
})

describe('wearing a palette', () => {
  const palette = (): PluginPalette => {
    const read = readPluginPalette(file(), owner, 'p.json')
    if (!('palette' in read)) throw new Error('fixture palette refused')
    return read.palette
  }

  it('sets each token as a light-dark() pair and the aliases the built-in blocks derive', () => {
    const style = paletteStyle(palette())
    expect(style['--accent']).toBe('light-dark(#112233, #ddeeff)')
    expect(style['--bg']).toBe('var(--palette-bg)')
    expect(Object.keys(style)).toHaveLength(PALETTE_TOKENS.length + Object.keys(PALETTE_ALIASES).length)
  })

  it('wears the built-in one the preference names, or the plugin\'s while it is there', () => {
    expect(resolvePalette({ palette: 'nord', pluginPalette: null }, [])).toEqual({ attribute: 'nord', style: null })
    const worn = resolvePalette({ palette: 'nord', pluginPalette: 'plugin:acme.look:sea' }, [palette()])
    expect(worn.attribute).toBe('plugin:acme.look:sea')
    expect(worn.style).not.toBeNull()
  })

  it('falls back to the default when the plugin\'s palette is gone, whatever built-in one was saved', () => {
    expect(resolvePalette({ palette: 'nord', pluginPalette: 'plugin:acme.look:sea' }, [])).toEqual({ attribute: 'terracotta', style: null })
  })

  it('never carries a value into the stylesheet as anything but a pair of plain colours', () => {
    for (const value of Object.values(paletteStyle(palette()))) expect(value).toMatch(/^(?:var\(--[\w-]+\)|light-dark\(#[\da-f]+, #[\da-f]+\))$/)
  })
})
