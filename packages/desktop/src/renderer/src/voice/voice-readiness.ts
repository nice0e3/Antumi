import { useEffect, useSyncExternalStore } from 'react'
import { VOICE_API_PRESET_INFO, type VoiceApiPreset, type VoiceInstallState, type VoiceSecretState } from '../../../shared/voice'
import { canUseVoiceBridge, getVoiceInstallState, getVoiceSecretState, onVoiceInstallState } from './voice-bridge'
import type { VoicePreferences } from './voice-preferences'

type ReadinessState = {
  installState: VoiceInstallState | null
  installCustomDir: string | null
  secrets: Partial<Record<VoiceApiPreset, VoiceSecretState>>
}

let state: ReadinessState = {
  installState: null,
  installCustomDir: null,
  secrets: {}
}

const listeners = new Set<() => void>()
let installSubCount = 0
let unsubscribeInstallIpc: (() => void) | null = null
let installFetchKey: string | null = null
const secretFetched = new Set<VoiceApiPreset>()

function notify() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): ReadinessState {
  return state
}

// Called by VoiceSettings whenever local install state or saved API keys change so open composers
// show or hide their microphone button immediately without extra IPC polling.
export function publishVoiceInstallState(next: VoiceInstallState | null, customModelDir: string): void {
  state = { ...state, installState: next, installCustomDir: customModelDir }
  notify()
}

export function publishVoiceSecretState(preset: VoiceApiPreset, next: VoiceSecretState): void {
  secretFetched.add(preset)
  state = { ...state, secrets: { ...state.secrets, [preset]: next } }
  notify()
}

export function resetVoiceReadinessForTest(): void {
  state = { installState: null, installCustomDir: null, secrets: {} }
  installFetchKey = null
  secretFetched.clear()
  unsubscribeInstallIpc?.()
  unsubscribeInstallIpc = null
  installSubCount = 0
}

// Lazily tracks whether the user's selected voice engine is ready.
// Performs zero IPC calls and zero subscriptions while voice input is disabled.
export function useVoiceReadiness(prefs: VoicePreferences): { ready: boolean; installState: VoiceInstallState | null } {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const enabled = canUseVoiceBridge() && prefs.showButton
  const wantsLocal = enabled && prefs.engine === 'local'
  const wantsSecret = enabled && prefs.engine === 'openai-compatible' && VOICE_API_PRESET_INFO[prefs.apiPreset].requiresKey

  useEffect(() => {
    if (!wantsLocal) return
    installSubCount++
    if (!unsubscribeInstallIpc) {
      unsubscribeInstallIpc = onVoiceInstallState((next) => {
        state = { ...state, installState: next }
        notify()
      })
    }
    const dir = prefs.customModelDir
    if (installFetchKey !== dir || state.installState === null) {
      installFetchKey = dir
      void getVoiceInstallState(dir).then((next) => {
        if (next && installFetchKey === dir) {
          state = { ...state, installState: next, installCustomDir: dir }
          notify()
        }
      })
    }
    return () => {
      installSubCount = Math.max(0, installSubCount - 1)
      if (installSubCount === 0 && unsubscribeInstallIpc) {
        unsubscribeInstallIpc()
        unsubscribeInstallIpc = null
      }
    }
  }, [wantsLocal, prefs.customModelDir])

  useEffect(() => {
    if (!wantsSecret) return
    const preset = prefs.apiPreset
    if (secretFetched.has(preset) && state.secrets[preset]) return
    secretFetched.add(preset)
    void getVoiceSecretState(preset).then((next) => {
      if (next) {
        state = { ...state, secrets: { ...state.secrets, [preset]: next } }
        notify()
      }
    })
  }, [wantsSecret, prefs.apiPreset])

  if (!enabled) return { ready: false, installState: null }
  if (prefs.engine === 'local') {
    const validForDir = snapshot.installCustomDir === null || snapshot.installCustomDir === prefs.customModelDir
    return { ready: Boolean(validForDir && snapshot.installState?.ready), installState: snapshot.installState }
  }
  if (!VOICE_API_PRESET_INFO[prefs.apiPreset].requiresKey) {
    return { ready: prefs.apiBaseUrl.trim().length > 0, installState: snapshot.installState }
  }
  return { ready: Boolean(snapshot.secrets[prefs.apiPreset]?.hasApiKey), installState: snapshot.installState }
}
