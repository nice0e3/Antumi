import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CORE_FEATURES } from '@antumi/protocol'

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name === 'out') return []
    const full = path.join(directory, name)
    if (statSync(full).isDirectory()) return sources(full)
    return /\.(ts|tsx|ets)$/.test(name) && !/\.test\./.test(name) ? [full] : []
  })
}

// A client that checks a flag core never announces reads core as old, and hides what it gates.
describe('feature flags the clients check', () => {
  it('are all announced by core', () => {
    const files = [
      ...['desktop/src', 'mobile/src', 'harmony/entry/src'].flatMap((directory) => sources(path.join(packages, directory))),
      ...sources(path.join(packages, 'core/src')).filter((file) => /\/(mcp-[\w-]+|wechat-remote)\.ts$/.test(file))
    ]
    const check = /(?:features?\w*|hasFeature)\s*(?:\??\.\s*(?:includes|has)\s*)?\(\s*'([a-z][a-z0-9]*(?:-[a-z0-9]+)+)'/g
    const checked = new Set<string>()
    for (const file of files) for (const match of readFileSync(file, 'utf8').matchAll(check)) checked.add(match[1] ?? '')
    expect(checked.size).toBeGreaterThan(50)
    const announced: ReadonlySet<string> = new Set(CORE_FEATURES)
    expect([...checked].filter((feature) => !announced.has(feature))).toEqual([])
  })

  it('announces the flags the permission work added', () => {
    for (const feature of ['read-only-by-instruction', 'caller-permission-mode', 'channel-connection-open']) {
      expect(CORE_FEATURES).toContain(feature)
    }
  })
})
