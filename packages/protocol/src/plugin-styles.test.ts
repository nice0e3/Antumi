import { describe, expect, it } from 'vitest'
import { paletteValueIssue, paletteValueProblem, PluginPaletteFile, PluginStyleFiles } from './plugin-styles'

describe('palette values', () => {
  it.each([
    '#fff', '#ffff', '#c2542d', '#c2542d55', '#C2542D',
    'rgb(194 84 45)', 'rgb(194, 84, 45)', 'rgba(0, 0, 0, 0.4)', 'rgb(0 0 0 / 4%)', 'rgb(none 0 0)',
    'hsl(12 62% 46%)', 'hsla(12, 62%, 46%, 0.5)', 'hsl(0.5turn 50% 50%)',
    'oklch(62% 0.15 40)', 'oklch(0.62 0.15 40deg / 0.5)',
    'color-mix(in oklab, #c2542d 60%, #000000)', 'color-mix(in srgb, rgb(0 0 0) 20%, white)'.replace('white', '#fff'),
    'color-mix(in oklch shorter hue, oklch(60% 0.1 20), #fff 30%)',
    'color-mix(in oklab, color-mix(in srgb, #fff, #000) 50%, #123)'
  ])('accepts %s', (value) => {
    expect(paletteValueProblem(value)).toBeNull()
  })

  it.each([
    ['url(https://evil.example/x.png)', 'a url'],
    ['rgb(0 0 0); background: red', 'a semicolon'],
    ['red } body { display: none', 'a brace'],
    ['var(--text)', 'a custom property'],
    ['var(--evil, #fff)', 'a custom property with a fallback'],
    ['expression(alert(1))', 'an expression'],
    ['#ggg', 'a bad hex'],
    ['#12345', 'a hex of the wrong length'],
    ['red', 'a named colour'],
    ['rgb(0 0 calc(1 + 2))', 'a calc'],
    ['rgb(0 0 0', 'an unclosed function'],
    ['rgb(0 0 0))', 'an extra bracket'],
    ['color-mix(in oklab, #fff 60%)', 'one colour in a mix'],
    ['color-mix(in oklab, url(x) 50%, #000)', 'a url in a mix'],
    ['color-mix(in oklab, #fff 150%, #000)', 'a share past 100%'],
    ['color-mix(in oklab, color-mix(in oklab, color-mix(in oklab, #fff, #000), #000), #000)', 'a mix nested too deep'],
    ['light-dark(#fff, #000)', 'a pair (a palette gives each side apart)'],
    ['', 'nothing'],
    [`#${'a'.repeat(80)}`, 'too long'],
    ['rgb(0 0 0) !important', 'important'],
    ['\\75rl(x)', 'an escape']
  ])('refuses %s (%s)', (value) => {
    expect(paletteValueProblem(value)).not.toBeNull()
  })
})

describe('palette files', () => {
  const file = { format: 'antumi-palette', version: 1, id: 'sea', name: 'Sea', light: { '--text': '#111111' }, dark: { '--text': '#eeeeee' } }

  it('reads a palette, and refuses a bad value with what it was', () => {
    expect(PluginPaletteFile.safeParse(file).success).toBe(true)
    const refused = PluginPaletteFile.safeParse({ ...file, light: { '--text': 'url(x)' } })
    expect(refused.success).toBe(false)
    expect(refused.error?.issues[0]?.message).toContain('not a plain colour')
    expect(paletteValueIssue(refused.error?.issues[0] ?? { code: 'none' })).toEqual({ problem: 'not-plain-colour', value: 'url(x)' })
    expect(paletteValueProblem(`#${'a'.repeat(80)}`)).toBe('too-long')
    expect(paletteValueIssue({ code: 'too_big' })).toBeNull()
  })

  it('refuses a token name that is no custom property, a bad id, and more than 64 tokens a side', () => {
    expect(PluginPaletteFile.safeParse({ ...file, light: { color: '#fff' } }).success).toBe(false)
    expect(PluginPaletteFile.safeParse({ ...file, light: { '--a;b': '#fff' } }).success).toBe(false)
    expect(PluginPaletteFile.safeParse({ ...file, id: 'Not Valid' }).success).toBe(false)
    expect(PluginPaletteFile.safeParse({ ...file, version: 2 }).success).toBe(false)
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`--t${index}`, '#fff']))
    expect(PluginPaletteFile.safeParse({ ...file, light: many }).success).toBe(false)
  })

  it('serves at most 8 of each kind', () => {
    const entries = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `a/${index}.json`, theme: {} }))
    expect(PluginStyleFiles.safeParse({ themes: entries(8), palettes: [] }).success).toBe(true)
    expect(PluginStyleFiles.safeParse({ themes: entries(9), palettes: [] }).success).toBe(false)
  })
})
