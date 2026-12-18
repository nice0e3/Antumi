import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import type { EditorView } from '@codemirror/view'
import {
  VOICE_API_PRESET_INFO,
  type VoiceApiPreset,
  type VoiceFreeFallbackTarget,
  type VoiceInstallState
} from '../../../shared/voice'
import { t } from '../i18n'
import { isShortcut, recordingShortcut } from '../keyboard-shortcuts'
import { usePreferences } from '../preferences'
import {
  canUseVoiceBridge,
  cancelVoiceInstall,
  ensureVoicePermission,
  getVoiceInstallState,
  getVoiceSecretState,
  startVoiceInstall,
  transcribeVoice
} from './voice-bridge'
import { startMicrophoneCapture } from './voice-capture'
import { VoiceSessionController, type VoiceMeterSnapshot, type VoiceSessionSnapshot } from './voice-controller'
import { insertVoiceTranscript, insertVoiceTranscriptIntoTextarea, type VoiceTextSetter } from './voice-editor-insert'
import { publishVoiceInstallState, publishVoiceSecretState, useVoiceReadiness } from './voice-readiness'

const IDLE: VoiceSessionSnapshot = {
  phase: 'idle',
  elapsedSec: 0,
  pendingSegments: 0,
  committedSegments: 0,
  interimText: '',
  fallbackNotice: null,
  missingFallbackPresets: [],
  localFallbackReady: null,
  errorCode: null,
  errorMessage: null
}

const IDLE_METER: VoiceMeterSnapshot = { level: 0, speaking: false }

export function voiceProviderLabel(target: VoiceApiPreset | VoiceFreeFallbackTarget): string {
  switch (target) {
    case 'siliconflow': return t('Voice.providerSiliconflow')
    case 'groq': return t('Voice.providerGroq')
    case 'openai': return t('Voice.providerOpenai')
    case 'custom': return t('Voice.providerCustom')
    case 'local': return t('Voice.providerLocal')
  }
}

export function formatVoiceNotice(
  snapshot: VoiceSessionSnapshot,
  activePreset: VoiceApiPreset
): { tone: 'warning' | 'info'; text: string } | null {
  if (snapshot.errorCode) {
    const provider = voiceProviderLabel(activePreset)
    const missing = snapshot.missingFallbackPresets.map(voiceProviderLabel).join(' / ')
    let text: string
    switch (snapshot.errorCode) {
      case 'permission-denied': text = t('Voice.errPermission'); break
      case 'no-microphone': text = t('Voice.errNoMic'); break
      case 'device-busy': text = t('Voice.errDeviceBusy'); break
      case 'not-installed': text = t('Voice.errNotInstalled'); break
      case 'unsupported-platform': text = t('Voice.errUnsupportedPlatform'); break
      case 'api-key-missing': text = t('Voice.errApiKeyMissing', { provider }); break
      case 'auth-failed': text = t('Voice.errAuthFailed'); break
      case 'quota-exhausted':
        text = missing
          ? t('Voice.errQuotaMissingFallback', { provider, missing })
          : t('Voice.errQuotaExhausted', { provider })
        break
      case 'rate-limited':
        text = missing
          ? t('Voice.errQuotaMissingFallback', { provider, missing })
          : t('Voice.errRateLimited')
        break
      case 'timeout': text = t('Voice.errTimeout'); break
      default: text = t('Voice.errGeneric', { detail: snapshot.errorMessage || snapshot.errorCode })
    }
    return { tone: 'warning', text }
  }
  if (snapshot.fallbackNotice) {
    return {
      tone: 'info',
      text: t('Voice.fallbackSwitched', {
        from: voiceProviderLabel(snapshot.fallbackNotice.from),
        to: voiceProviderLabel(snapshot.fallbackNotice.to)
      })
    }
  }
  return null
}

export function formatVoiceStage(state: VoiceInstallState): string {
  const source = state.sourceLabel ?? ''
  switch (state.stage) {
    case 'downloading-runtime': return t('Voice.stageDownloadingRuntime', { source })
    case 'extracting-runtime': return t('Voice.stageExtractingRuntime')
    case 'downloading-model': return t('Voice.stageDownloadingModel', { source })
    case 'extracting-model': return t('Voice.stageExtractingModel')
    case 'verifying': return t('Voice.stageVerifying')
    default: return t('Voice.downloading')
  }
}

export function useVoiceInput({
  input,
  textarea,
  setText,
  disabled = false,
  hidden = false,
  resetKey
}: {
  input?: RefObject<EditorView | null>
  textarea?: RefObject<HTMLTextAreaElement | null>
  setText: VoiceTextSetter
  disabled?: boolean
  hidden?: boolean
  resetKey?: string
}) {
  const voicePrefs = usePreferences((state) => state.voice)
  const supported = canUseVoiceBridge()
  const { ready: engineReady, installState } = useVoiceReadiness(voicePrefs)
  const visible = supported && voicePrefs.showButton && engineReady

  const [snapshot, setSnapshot] = useState<VoiceSessionSnapshot>(IDLE)
  const [setupOpen, setSetupOpen] = useState(false)
  const holdingKeyRef = useRef(false)
  // Monotonic attempt token so releasing hold-to-talk during async preflight aborts starting capture.
  const startAttemptRef = useRef(0)

  const latestRef = useRef({ input, textarea, setText, voicePrefs, disabled, hidden })
  latestRef.current = { input, textarea, setText, voicePrefs, disabled, hidden }

  const controllerRef = useRef<VoiceSessionController | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = new VoiceSessionController({
      ensurePermission: ensureVoicePermission,
      startCapture: startMicrophoneCapture,
      transcribe: transcribeVoice,
      onTranscript: (text) => {
        const { input: viewRef, textarea: areaRef, setText: updateText } = latestRef.current
        if (areaRef) {
          insertVoiceTranscriptIntoTextarea(areaRef.current, updateText, text)
        } else {
          insertVoiceTranscript(viewRef?.current ?? null, updateText, text)
        }
      },
      onChange: (next) => setSnapshot(next)
    })
  }

  // Cancel active capture immediately when switching conversations/members or unmounting so
  // pending permission prompts never open the mic and trailing speech never leaks into another draft.
  useEffect(() => {
    return () => {
      holdingKeyRef.current = false
      startAttemptRef.current++
      void controllerRef.current?.cancel()
    }
  }, [resetKey])

  // Cancel active recording whenever the composer is hidden or voice input is turned off.
  useEffect(() => {
    if (!hidden && voicePrefs.showButton) return
    holdingKeyRef.current = false
    startAttemptRef.current++
    setSetupOpen(false)
    void controllerRef.current?.cancel()
  }, [hidden, voicePrefs.showButton])

  const start = useCallback(async (): Promise<boolean> => {
    const { voicePrefs: prefs, disabled: isDisabled, hidden: isHidden } = latestRef.current
    if (!supported || isDisabled || isHidden || !prefs.showButton) return false
    const controller = controllerRef.current
    if (!controller || controller.snapshot().phase !== 'idle') return false

    const attempt = ++startAttemptRef.current
    if (prefs.engine === 'local') {
      const state = await getVoiceInstallState(prefs.customModelDir)
      if (state) publishVoiceInstallState(state, prefs.customModelDir)
      if (attempt !== startAttemptRef.current) return false
      if (!state?.ready) {
        setSetupOpen(true)
        return false
      }
    } else if (VOICE_API_PRESET_INFO[prefs.apiPreset].requiresKey) {
      const secret = await getVoiceSecretState(prefs.apiPreset)
      if (secret) publishVoiceSecretState(prefs.apiPreset, secret)
      if (attempt !== startAttemptRef.current) return false
      if (!secret?.hasApiKey) {
        setSetupOpen(true)
        return false
      }
    }

    if (attempt !== startAttemptRef.current || latestRef.current.disabled || latestRef.current.hidden) return false
    setSetupOpen(false)
    return controller.start(prefs)
  }, [supported])

  const stop = useCallback(async () => {
    startAttemptRef.current++
    await controllerRef.current?.stop()
  }, [])

  const cancel = useCallback(async () => {
    holdingKeyRef.current = false
    startAttemptRef.current++
    await controllerRef.current?.cancel()
  }, [])

  const toggle = useCallback(async () => {
    const phase = controllerRef.current?.snapshot().phase ?? 'idle'
    if (phase === 'listening' || phase === 'preparing') {
      await stop()
    } else if (phase === 'idle') {
      await start()
    }
  }, [start, stop])

  const beginDownload = useCallback(async () => {
    const prefs = latestRef.current.voicePrefs
    const next = await startVoiceInstall(prefs.downloadSource, prefs.customModelDir)
    if (next) {
      publishVoiceInstallState(next, prefs.customModelDir)
      if (next.ready) setSetupOpen(false)
    }
  }, [])

  const abortDownload = useCallback(async () => {
    await cancelVoiceInstall()
  }, [])

  const clearError = useCallback(() => {
    controllerRef.current?.clearError()
  }, [])

  const subscribeMeter = useCallback((listener: () => void) => {
    return controllerRef.current ? controllerRef.current.subscribeMeter(listener) : () => {}
  }, [])

  const getMeter = useCallback((): VoiceMeterSnapshot => {
    return controllerRef.current ? controllerRef.current.meterSnapshot() : IDLE_METER
  }, [])

  const active = snapshot.phase !== 'idle'

  // Composer keydown integration: Esc cancels any active voice phase (including transcribing)
  // before interrupting a running agent turn; toggle-voice-input triggers dictation.
  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>): boolean => {
    if (!visible || recordingShortcut()) return false
    const phase = controllerRef.current?.snapshot().phase ?? 'idle'
    if (event.key === 'Escape' && phase !== 'idle') {
      event.preventDefault()
      void cancel()
      return true
    }
    if (!event.repeat && isShortcut('toggle-voice-input', event.nativeEvent)) {
      event.preventDefault()
      if (latestRef.current.voicePrefs.triggerMode === 'hold') {
        if (phase === 'idle') {
          holdingKeyRef.current = true
          void start()
        }
      } else {
        void toggle()
      }
      return true
    }
    return false
  }, [visible, cancel, start, toggle])

  // Releases hold-to-talk when the user lets go of the voice shortcut key.
  useEffect(() => {
    if (!visible) return
    const onKeyUp = () => {
      if (!holdingKeyRef.current) return
      holdingKeyRef.current = false
      void stop()
    }
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onKeyUp)
    return () => {
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onKeyUp)
    }
  }, [visible, stop])

  const notice = formatVoiceNotice(snapshot, voicePrefs.apiPreset)

  return {
    visible,
    active,
    disabled,
    snapshot,
    installState,
    setupOpen,
    setSetupOpen,
    triggerMode: voicePrefs.triggerMode,
    engine: voicePrefs.engine,
    errorText: notice?.text ?? null,
    noticeTone: notice?.tone ?? 'warning',
    subscribeMeter,
    getMeter,
    start,
    stop,
    cancel,
    toggle,
    beginDownload,
    abortDownload,
    clearError,
    onKeyDown
  }
}

export type VoiceInputHandle = ReturnType<typeof useVoiceInput>
