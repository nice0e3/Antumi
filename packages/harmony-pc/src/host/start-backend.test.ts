import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startBackend } from './start-backend'

let homes: string[] = []

function tempHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), 'antumi-backend-'))
  homes.push(home)
  return home
}

afterEach(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true })
  homes = []
})

describe('startBackend', () => {
  it('rejects when no core answers before the timeout', async () => {
    const home = tempHome()
    await expect(
      startBackend({ version: '0.0.0-m0', home, launch: () => {}, timeoutMs: 300 })
    ).rejects.toThrow(/did not answer/)
  })
})
