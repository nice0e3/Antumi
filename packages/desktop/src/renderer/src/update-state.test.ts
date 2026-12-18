import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('./core-store', () => ({ releaseIdleChats: vi.fn(async () => {}) }))
import { installUpdate as installUpdateNow, updateOffered, useUpdate } from './update-state'
import { releaseIdleChats } from './core-store'
import { useBackendLocation } from './backend-location-state'
import { UpdateState } from '../../shared/app-update'

describe('downloaded updates', () => {
  it('keeps a downloaded update visible until skipped and defaults automatic updates on', () => {
    const state = UpdateState.parse({ current: '0.20.1', status: 'ready', latest: { version: '0.20.2', notes: '', page: 'https://example.com', download: null }, canInstall: true, progress: null, error: null, blockers: [], checkedAt: null, prerelease: false, skipped: null })
    expect(state.automatic).toBe(true)
    expect(updateOffered(state)).toBe(true)
    expect(updateOffered({ ...state, skipped: '0.20.2' })).toBe(false)
  })
})

describe('installing', () => {
  const state = (overrides: Partial<UpdateState>) => UpdateState.parse({ current: '0.20.1', status: 'error', latest: { version: '0.20.2', notes: '', page: 'https://example.com', download: null }, canInstall: true, progress: null, error: 'agents-running', blockers: [{ sessionId: 'chat' }], checkedAt: null, prerelease: false, skipped: null, ...overrides })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(releaseIdleChats).mockClear()
  })

  it.each(['darwin', 'win32'])('releases idle chats on %s and answers with the sessions that blocked it', async (platform) => {
    const installUpdate = vi.fn(async () => state({}))
    vi.stubGlobal('window', { antumi: { platform, installUpdate } })
    useBackendLocation.setState({ state: { wsl: false, ssh: false, chosen: { kind: 'local' }, running: 'local', distros: null, problem: null } })
    expect(await installUpdateNow()).toEqual([{ sessionId: 'chat' }])
    expect(releaseIdleChats).toHaveBeenCalledOnce()
    expect(useUpdate.getState().state?.error).toBe('agents-running')
  })

  it('does not release chats again for a confirmed install', async () => {
    const installUpdate = vi.fn(async () => state({ status: 'installing', error: null, blockers: [] }))
    vi.stubGlobal('window', { antumi: { platform: 'darwin', installUpdate } })
    expect(await installUpdateNow(['chat'])).toEqual([])
    expect(installUpdate).toHaveBeenCalledWith(['chat'])
    expect(releaseIdleChats).not.toHaveBeenCalled()
  })

  it('answers no blockers from a main that returns nothing', async () => {
    vi.stubGlobal('window', { antumi: { platform: 'linux', installUpdate: vi.fn(async () => undefined) } })
    expect(await installUpdateNow()).toEqual([])
    expect(releaseIdleChats).not.toHaveBeenCalled()
  })
})
