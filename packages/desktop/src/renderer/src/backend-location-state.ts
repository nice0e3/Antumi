import { useEffect } from 'react'
import { create } from 'zustand'
import type { BackendLocation, BackendLocationState } from '../../shared/backend-location'
import { backendLocation, setBackendLocation } from './desktop-bridge'

// What main says of where the backend runs; null until it has, and outside Electron. `dismissed`
// lasts for this start only: the notice comes back with the next one if the problem does.
// `switchingTo` names the place a switch is moving to, and covers the page until it is replaced.
export const useBackendLocation = create<{ state: BackendLocationState | null; reading: boolean; dismissed: boolean; switchingTo: BackendLocation | null }>()(() => ({ state: null, reading: false, dismissed: false, switchingTo: null }))

// Re-asks main, which lists the distros afresh; a failed read keeps what was known.
export async function readBackendLocation(): Promise<void> {
  useBackendLocation.setState({ reading: true })
  try {
    const state = await backendLocation()
    if (state) useBackendLocation.setState({ state })
  } finally {
    useBackendLocation.setState({ reading: false })
  }
}

export function useBackendLocationFeed(): void {
  useEffect(() => { void readBackendLocation() }, [])
}

export function useBackendLocationShown(): boolean {
  return useBackendLocation((s) => (s.state?.wsl || s.state?.ssh) ?? false)
}

export function dismissBackendLocationNotice(): void {
  useBackendLocation.setState({ dismissed: true })
}

// What the page sits on: the backend whose conversations it shows. A switch that ends on another
// one replaces this page — the shell rebuilds it, the desktop relaunches the app — so this names
// the only switches the page outlives.
function pageBackend(state: BackendLocationState | null): string {
  if (state === null) return 'unknown'
  return state.running === 'ssh' && state.chosen.kind === 'ssh' ? `ssh:${state.chosen.host}` : ''
}

// Follows a choice through: the desktop relaunches the app once the choice is saved, while on
// HarmonyOS the backend moves live, and the new one comes up under the old. The switching state
// covers the page for as long as it has left to live; a switch that did not land uncovers it, so
// the problem shows where the user asked to go.
export async function switchBackendLocation(location: BackendLocation): Promise<'refused' | 'failed' | 'switched'> {
  const before = pageBackend(useBackendLocation.getState().state)
  useBackendLocation.setState({ switchingTo: location })
  if (!await setBackendLocation(location)) {
    useBackendLocation.setState({ switchingTo: null })
    return 'refused'
  }
  await readBackendLocation()
  const state = useBackendLocation.getState().state
  // A live switch that did not land keeps the old backend answering, with the problem to show.
  if (state !== null && state.problem !== null) {
    useBackendLocation.setState({ switchingTo: null })
    return 'failed'
  }
  if (pageBackend(state) === before) useBackendLocation.setState({ switchingTo: null })
  return 'switched'
}

// A place other than this machine.
export type RemoteLocation = Exclude<BackendLocation, { kind: 'local' }>

// The place the user chose when this machine's backend runs instead, because the one there did
// not start: the tasks they see are not the ones they expect. Null otherwise.
export function notStarted(state: BackendLocationState | null): RemoteLocation | null {
  if (!state || state.chosen.kind === 'local' || state.running !== 'local' || !state.problem) return null
  return state.chosen
}

export { sameLocation } from '../../shared/backend-location'
