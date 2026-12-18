import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { claimCoreHome } from './core-home-lock'

it('only grants one core the same home, even before an endpoint exists', () => {
  const home = mkdtempSync(join(tmpdir(), 'antumi-core-lock-'))
  const otherHome = mkdtempSync(join(tmpdir(), 'antumi-core-lock-'))
  try {
    const owner = claimCoreHome(home)
    const otherOwner = claimCoreHome(otherHome)
    try {
      expect(owner).not.toBeNull()
      expect(otherOwner).not.toBeNull()
      expect(claimCoreHome(home)).toBeNull()
    } finally {
      owner?.close()
      otherOwner?.close()
    }
    const successor = claimCoreHome(home)
    expect(successor).not.toBeNull()
    successor?.close()
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(otherHome, { recursive: true, force: true })
  }
})
