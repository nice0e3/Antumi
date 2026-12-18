import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BACKEND_ENTRIES } from './backend-entries.mjs'

const repo = fileURLToPath(new URL('../../../', import.meta.url))

describe('BACKEND_ENTRIES', () => {
  const names = BACKEND_ENTRIES.map(([name]) => name)

  it('names the programs every app carries', () => {
    expect(names).toEqual(expect.arrayContaining(['daemon', 'core', 'mcp']))
  })

  // The backend for another Linux machine is packaged separately (--linux-backend).
  it('leaves out the Linux-only programs', () => {
    expect(names).not.toContain('backend-tunnel')
    expect(names).not.toContain('backend-control')
  })

  it.each(BACKEND_ENTRIES)('%s has an entry file', (name, entry) => {
    expect(existsSync(path.join(repo, entry)), `${name} -> ${entry}`).toBe(true)
  })
})
