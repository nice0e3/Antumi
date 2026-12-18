import { useEffect } from 'react'
import { create } from 'zustand'
import { DaemonBuildState, StaleDaemonStop, type DaemonBuildState as DaemonBuild, type StaleDaemonStop as StaleStop } from '../../shared/daemon-build'
import { showError } from './core-store'
import { t } from './i18n'

export const useStaleDaemon = create<{ state: DaemonBuild | null }>()(() => ({ state: null }))

function accept(value: unknown): void {
  const parsed = DaemonBuildState.safeParse(value)
  if (parsed.success) useStaleDaemon.setState({ state: parsed.data })
}

export function useStaleDaemonFeed(): void {
  useEffect(() => {
    const bridge = window.antumi
    if (!bridge?.daemonBuild) return
    const stop = bridge.onDaemonBuild?.(accept)
    void bridge.daemonBuild().then(accept, () => {})
    return () => { stop?.() }
  }, [])
}

export async function replaceStaleDaemon(confirmed?: string[]): Promise<StaleStop | null> {
  const answer = await window.antumi?.replaceStaleDaemon?.(confirmed)
  if (answer === undefined) {
    showError(t('StaleDaemon.replaceFailed'))
    return null
  }
  const parsed = StaleDaemonStop.safeParse(answer)
  void window.antumi?.daemonBuild?.().then(accept, () => {})
  if (!parsed.success || !parsed.data.stopped) showError(t('StaleDaemon.replaceFailed'))
  return parsed.success ? parsed.data : null
}

export function leftoverName(state: DaemonBuild | null): string | null {
  if (!state?.stale) return null
  if (state.bundle) return state.bundle.split(/[/\\]/).filter(Boolean).at(-1) ?? state.bundle
  if (state.executable) return state.executable
  return null
}
