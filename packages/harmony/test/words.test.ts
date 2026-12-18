import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STRINGS, fill } from './words'

// Every word the app asks for by name is in its string resources, and none goes unused.
const ets = path.join(path.dirname(fileURLToPath(import.meta.url)), '../entry/src/main/ets')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? files(full) : /\.e?ts$/.test(name) ? [full] : []
  })
}

const source = files(ets).map((file) => readFileSync(file, 'utf8')).join('\n')
// say('name') and sayIfKnown('name') in code, $r('app.string.name') in pages; built names by prefix.
const asked = new Set([
  ...[...source.matchAll(/\bsay(?:IfKnown)?\('([a-z0-9_]+)'/g)].map((match) => match[1]!),
  ...[...source.matchAll(/\$r\('app\.string\.([A-Za-z0-9_]+)'/g)].map((match) => match[1]!)
])
const built = [...source.matchAll(/\bsay(?:IfKnown)?\(`([a-z_]+)\$\{/g)].map((match) => match[1]!)

describe('the HarmonyOS app\'s words', () => {
  it('has every word the code asks for', () => {
    expect([...asked].filter((name) => !STRINGS.has(name))).toEqual([])
    expect([...new Set(built)].sort()).toEqual(['backdrop_', 'effort_', 'markdown_theme_', 'mode_', 'mode_desc_', 'palette_', 'task_status_', 'theme_', 'tool_'])
  })

  it('uses every word it has, apart from the system\'s own', () => {
    const system = new Set(['module_desc', 'EntryAbility_desc', 'EntryAbility_label', 'app_name'])
    const unused = [...STRINGS.keys()].filter((name) => !asked.has(name) && !system.has(name) && !built.some((prefix) => name.startsWith(prefix)))
    expect(unused).toEqual([])
  })

  it('fills each placeholder as the resource manager does', () => {
    expect(fill('%1$d/%2$d', [3, 5])).toBe('3/5')
    expect(fill('上下文 %d%%', [42])).toBe('上下文 42%')
    for (const [name, value] of STRINGS) {
      const count = (value.match(/%(\d+\$)?[sdf]/g) ?? []).length
      expect(() => fill(value, Array.from({ length: count }, () => 1)), name).not.toThrow()
    }
  })
})
