import { useEffect } from 'react'
import { create } from 'zustand'
import { UpdateState } from '../../shared/app-update'
import { useBackendLocation } from './backend-location-state'
import { releaseIdleChats } from './core-store'

// What main last said of a newer Antumi; null outside Electron, or in a dev build that does not look.
export const useUpdate = create<{ state: UpdateState | null }>()(() => ({ state: null }))

function accept(value: unknown): void {
  const parsed = UpdateState.safeParse(value)
  if (parsed.success) useUpdate.setState({ state: parsed.data })
}

export function useUpdateFeed(): void {
  useEffect(() => {
    const bridge = window.antumi
    if (!bridge?.updateState || !bridge.onUpdate) return
    const stop = bridge.onUpdate(accept)
    void bridge.updateState().then(accept, () => {})
    return stop
  }, [])
}

export function checkForUpdate(): void {
  void window.antumi?.checkForUpdate?.().catch(() => {})
}

// Where an install stops the sessions in its way once the user agrees: on both, the backend
// runs from the files the update replaces.
export function canStopForInstall(): boolean {
  return window.antumi?.platform === 'win32' || window.antumi?.platform === 'darwin'
}

// Installs, and answers with the sessions that kept it from going: none when it went or failed
// otherwise. Idle chat agents go first, as they would after their idle wait.
export async function installUpdate(confirmed?: string[]): Promise<UpdateState['blockers']> {
  try {
    if (!confirmed && canStopForInstall() && useBackendLocation.getState().state?.running === 'local') await releaseIdleChats().catch(() => {})
    // An older main answers nothing; its state still arrives through the feed.
    const result = UpdateState.safeParse(await window.antumi?.installUpdate?.(confirmed))
    if (!result.success) return []
    useUpdate.setState({ state: result.data })
    return result.data.status === 'error' && result.data.error === 'agents-running' ? result.data.blockers : []
  } catch {
    return []
  }
}

export function skipUpdate(version: string | null): void {
  void window.antumi?.skipUpdate?.(version).catch(() => {})
}

export function setUpdatePrerelease(prerelease: boolean): void {
  void window.antumi?.setUpdatePrerelease?.(prerelease).catch(() => {})
}

export async function setUpdateAutomatic(automatic: boolean): Promise<void> {
  if (!window.antumi?.setUpdateAutomatic) throw new Error('unsupported')
  await window.antumi.setUpdateAutomatic(automatic)
}

// Whether the status bar offers the update: a newer version the user has not skipped, or one under way.
export function updateOffered(state: UpdateState | null): boolean {
  if (!state?.latest) return false
  if (state.status === 'downloading' || state.status === 'installing') return true
  return state.latest.version !== state.skipped && ['available', 'ready', 'checking', 'error'].includes(state.status)
}
