import { describe, expect, it, vi } from 'vitest'
import type { BackendStop } from '@antumi/protocol/node'
import { InstallBlocked } from './app-update'
import { replaceMacBundle } from './mac-update-backend'

function backend(result: BackendStop) {
  return {
    stop: vi.fn(async () => result),
    restore: vi.fn(async () => {}),
    replaceBundle: vi.fn(async () => {})
  }
}

describe('macOS update backend retirement', () => {
  it('waits for backend exit before replacing the bundle', async () => {
    const service = backend({ stopped: true })
    let finish: (() => void) | undefined
    service.stop.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ stopped: true }) }))
    const installing = replaceMacBundle(service)
    expect(service.replaceBundle).not.toHaveBeenCalled()
    finish?.()
    await installing
    expect(service.replaceBundle).toHaveBeenCalledOnce()
    expect(service.restore).not.toHaveBeenCalled()
  })

  it.each([{ blockers: [] }, { blockers: [{ sessionId: 'agent', agent: 'antigravity' as const }] }])('keeps the old bundle when sessions block retirement: $blockers', async ({ blockers }) => {
    const service = backend({ stopped: false, blockers })
    const error = await replaceMacBundle(service).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(InstallBlocked)
    expect(error).toMatchObject({ message: 'agents-running', blockers })
    expect(service.stop).toHaveBeenCalledWith()
    expect(service.replaceBundle).not.toHaveBeenCalled()
    expect(service.restore).not.toHaveBeenCalled()
  })

  it.each(['daemon', 'core'] as const)('does not replace the bundle when %s exit is unproven', async (process) => {
    const service = backend({ stopped: false, blockers: null, process })
    await expect(replaceMacBundle(service)).rejects.toThrow(`${process}-unresponsive`)
    expect(service.replaceBundle).not.toHaveBeenCalled()
    expect(service.restore).toHaveBeenCalledOnce()
  })

  it('restores the original backend if bundle replacement rolls back', async () => {
    const service = backend({ stopped: true })
    const error = new Error('rename failed')
    service.replaceBundle.mockRejectedValue(error)
    await expect(replaceMacBundle(service)).rejects.toBe(error)
    expect(service.restore).toHaveBeenCalledOnce()
  })

  it('preserves the install error when backend recovery also fails', async () => {
    const service = backend({ stopped: true })
    const error = new Error('rename failed')
    service.replaceBundle.mockRejectedValue(error)
    service.restore.mockRejectedValue(new Error('start failed'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(replaceMacBundle(service)).rejects.toBe(error)
      expect(log).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
    }
  })
})
