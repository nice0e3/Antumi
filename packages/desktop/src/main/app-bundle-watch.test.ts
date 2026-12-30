import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchAppBundle } from './app-bundle-watch'

const roots: string[] = []

function app(folder: string, name = 'Antumi.app'): { bundle: string; executable: string; parent: string } {
  const root = mkdtempSync(join(tmpdir(), 'antumi-bundle-watch-'))
  roots.push(root)
  const parent = join(root, folder)
  const bundle = join(parent, name)
  const executable = join(bundle, 'Contents', 'MacOS', 'Antumi')
  mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(executable, '')
  chmodSync(executable, 0o755)
  return { bundle, executable, parent }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('watching the running app bundle', () => {
  it('reports when the bundle is moved away', async () => {
    const { bundle, parent, executable } = app('Applications')
    const lost = vi.fn()
    const stop = watchAppBundle(executable, lost)
    try {
      renameSync(bundle, join(parent, 'Moved.app'))
      await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce(), { timeout: 2000 })
    } finally {
      stop()
    }
  })

  it('reports when a replacement takes the same bundle path', async () => {
    const { bundle, parent, executable } = app('Applications')
    const replacement = app('Replacement')
    const lost = vi.fn()
    const stop = watchAppBundle(executable, lost)
    try {
      renameSync(bundle, join(parent, 'Old.app'))
      renameSync(replacement.bundle, bundle)
      await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce(), { timeout: 2000 })
    } finally {
      stop()
    }
  })

  it('ignores other entries changing beside the bundle', async () => {
    const { bundle, parent, executable } = app('Applications')
    const lost = vi.fn()
    const stop = watchAppBundle(executable, lost)
    try {
      writeFileSync(join(parent, 'another file'), 'changed')
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(lost).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })
})
