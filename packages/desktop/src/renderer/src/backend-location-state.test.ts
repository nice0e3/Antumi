import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendLocationState } from '../../shared/backend-location'
import { switchBackendLocation, useBackendLocation } from './backend-location-state'

// Where the backend runs, switched from the settings page or the menu; the desktop restarts the
// app for it, HarmonyOS moves it live under the switching state.

const backendLocation = vi.hoisted(() => vi.fn())
const setBackendLocation = vi.hoisted(() => vi.fn())
vi.mock('./desktop-bridge', () => ({ backendLocation, setBackendLocation }))

const LOCAL: BackendLocationState = { wsl: false, ssh: true, chosen: { kind: 'local' }, running: 'local', distros: null, problem: null }
const SSHBOX: BackendLocationState = { ...LOCAL, chosen: { kind: 'ssh', host: 'dev@box' }, running: 'ssh' }

beforeEach(() => {
  useBackendLocation.setState(useBackendLocation.getInitialState(), true)
  backendLocation.mockReset()
  setBackendLocation.mockReset()
})

describe('switching the running backend', () => {
  it('says refused when the choice could not be saved, clearing the page for another try', async () => {
    setBackendLocation.mockResolvedValue(false)
    expect(await switchBackendLocation({ kind: 'ssh', host: 'dev@box' })).toBe('refused')
    expect(useBackendLocation.getState().switchingTo).toBeNull()
    expect(setBackendLocation).toHaveBeenCalledWith({ kind: 'ssh', host: 'dev@box' })
  })

  it('says failed and uncovers the old page when the other side did not come up', async () => {
    useBackendLocation.setState({ state: LOCAL })
    setBackendLocation.mockResolvedValue(true)
    backendLocation.mockResolvedValue({ ...LOCAL, chosen: { kind: 'ssh', host: 'dev@box' }, problem: { kind: 'ssh-auth', detail: '' } })
    expect(await switchBackendLocation({ kind: 'ssh', host: 'dev@box' })).toBe('failed')
    expect(useBackendLocation.getState().switchingTo).toBeNull()
    expect(useBackendLocation.getState().state?.problem).toEqual({ kind: 'ssh-auth', detail: '' })
  })

  it('keeps the page covered until the new backend replaces it', async () => {
    useBackendLocation.setState({ state: LOCAL })
    setBackendLocation.mockResolvedValue(true)
    backendLocation.mockResolvedValue(SSHBOX)
    expect(await switchBackendLocation({ kind: 'ssh', host: 'dev@box' })).toBe('switched')
    expect(useBackendLocation.getState().switchingTo).toEqual({ kind: 'ssh', host: 'dev@box' })
  })

  it('uncovers the page at once where the switch lands on the backend it already shows', async () => {
    // The server did not come up before, so the page runs this machine's backend; choosing this
    // machine changes nothing the page shows, so there is nothing to wait out.
    const fallenBack: BackendLocationState = { ...LOCAL, chosen: { kind: 'ssh', host: 'dev@box' }, problem: { kind: 'ssh-auth', detail: '' } }
    useBackendLocation.setState({ state: fallenBack })
    setBackendLocation.mockResolvedValue(true)
    backendLocation.mockResolvedValue(LOCAL)
    expect(await switchBackendLocation({ kind: 'local' })).toBe('switched')
    expect(useBackendLocation.getState().switchingTo).toBeNull()
    expect(useBackendLocation.getState().state?.problem).toBeNull()
  })

  it('keeps the page covered when one server takes over from another', async () => {
    useBackendLocation.setState({ state: { ...SSHBOX, chosen: { kind: 'ssh', host: 'old@box' } } })
    setBackendLocation.mockResolvedValue(true)
    backendLocation.mockResolvedValue(SSHBOX)
    expect(await switchBackendLocation({ kind: 'ssh', host: 'dev@box' })).toBe('switched')
    expect(useBackendLocation.getState().switchingTo).toEqual({ kind: 'ssh', host: 'dev@box' })
  })
})
