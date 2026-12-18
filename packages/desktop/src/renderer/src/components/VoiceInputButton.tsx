import { useRef, useSyncExternalStore } from 'react'
import { setSettingsOpen } from '../core-store'
import { t } from '../i18n'
import { currentShortcutLabel } from '../keyboard-shortcuts'
import { usePreferences } from '../preferences'
import { formatVoiceStage, type VoiceInputHandle } from '../voice/use-voice-input'
import { formatBytes } from '../wire-entries'
import { CloseIcon, MicIcon } from './icons'
import { Popover } from './Popover'
import './voice-input.css'

function formatClock(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

// Computes three organically staggered bar heights in [0.22, 1] from a single RMS level.
function meterScales(level: number, speaking: boolean): [number, number, number] {
  const base = speaking ? Math.max(0.28, level) : Math.max(0.18, level * 0.6)
  const left = Math.min(1, 0.2 + base * 0.68)
  const center = Math.min(1, 0.24 + base * 0.96)
  const right = Math.min(1, 0.2 + base * 0.54)
  return [left, center, right]
}

// Isolated leaf subscriber so 60 ms volume ticks never re-render the parent composer.
function VoiceLevelMeter({ voice }: { voice: VoiceInputHandle }) {
  const meter = useSyncExternalStore(voice.subscribeMeter, voice.getMeter, voice.getMeter)
  const [b1, b2, b3] = meterScales(meter.level, meter.speaking)
  return (
    <span className="chat-voice-meter" aria-hidden="true">
      <span className="chat-voice-bar" style={{ transform: `scaleY(${b1})` }} />
      <span className="chat-voice-bar" style={{ transform: `scaleY(${b2})` }} />
      <span className="chat-voice-bar" style={{ transform: `scaleY(${b3})` }} />
    </span>
  )
}

export function VoiceInputButton({ voice }: { voice: VoiceInputHandle }) {
  const shortcuts = usePreferences((state) => state.panelShortcuts)
  const holdingPointerRef = useRef(false)
  if (!voice.visible) return null

  const { snapshot, installState, setupOpen, setSetupOpen, triggerMode, engine } = voice
  const keyLabel = currentShortcutLabel('toggle-voice-input', shortcuts)
  const keysSuffix = keyLabel ? ` · ${keyLabel}` : ''

  const releaseHold = () => {
    if (!holdingPointerRef.current) return
    holdingPointerRef.current = false
    void voice.stop()
  }

  const tooltip = snapshot.phase === 'listening'
    ? t('Voice.stopTooltip')
    : snapshot.phase === 'preparing'
      ? t('Voice.preparing')
      : snapshot.phase === 'transcribing'
        ? t('Voice.transcribing')
        : triggerMode === 'hold'
          ? t('Voice.holdTooltip', { keys: keysSuffix })
          : t('Voice.buttonTooltip', { keys: keysSuffix })

  const openVoiceSettings = () => {
    setSetupOpen(false)
    setSettingsOpen(true, 'voice')
  }

  return (
    <span className="menu-anchor chat-voice-anchor">
      <button
        type="button"
        className="chat-voice-button"
        data-phase={snapshot.phase}
        aria-label={t('Voice.buttonLabel')}
        aria-pressed={snapshot.phase === 'listening' || snapshot.phase === 'preparing'}
        aria-haspopup={setupOpen ? 'dialog' : undefined}
        aria-expanded={setupOpen || undefined}
        disabled={voice.disabled || snapshot.phase === 'transcribing'}
        data-tooltip={tooltip}
        data-tooltip-side="top-end"
        onClick={() => {
          if (triggerMode === 'hold') {
            if (snapshot.phase !== 'idle') void voice.stop()
            return
          }
          void voice.toggle()
        }}
        onPointerDown={(event) => {
          if (triggerMode !== 'hold' || event.button !== 0 || voice.disabled || snapshot.phase !== 'idle') return
          holdingPointerRef.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          void voice.start()
        }}
        onPointerUp={releaseHold}
        onPointerCancel={releaseHold}
        onLostPointerCapture={releaseHold}
      >
        {snapshot.phase === 'listening' ? (
          <>
            <VoiceLevelMeter voice={voice} />
            <span className="chat-voice-timer">{formatClock(snapshot.elapsedSec)}</span>
          </>
        ) : snapshot.phase === 'preparing' ? (
          <>
            <MicIcon />
            <span className="chat-voice-label">{t('Voice.preparing')}</span>
          </>
        ) : snapshot.phase === 'transcribing' ? (
          <>
            <MicIcon />
            <span className="chat-voice-label">{t('Voice.transcribing')}</span>
          </>
        ) : (
          <MicIcon />
        )}
      </button>

      {snapshot.phase !== 'idle' && (
        <button
          type="button"
          className="chat-voice-cancel"
          aria-label={t('Voice.cancelLabel')}
          data-tooltip={t('Voice.cancelLabel')}
          data-tooltip-side="top-end"
          onClick={() => void voice.cancel()}
        >
          <CloseIcon />
        </button>
      )}

      {setupOpen && (
        <Popover label={t('Voice.setupTitle')} align="end" side="above" onClose={() => setSetupOpen(false)}>
          <div className="voice-setup-popover">
            <div className="voice-setup-head">
              <MicIcon />
              <span>{t('Voice.setupTitle')}</span>
            </div>
            {engine === 'local' ? (
              installState && !installState.supported ? (
                <>
                  <p className="voice-setup-hint">{t('Voice.setupUnsupportedHint')}</p>
                  <div className="voice-setup-actions">
                    <button type="button" className="button primary" onClick={openVoiceSettings}>{t('Voice.openSettings')}</button>
                  </div>
                </>
              ) : installState?.downloading ? (
                <div className="voice-progress">
                  <div className="voice-progress-meta">
                    <span>{formatVoiceStage(installState)}</span>
                    <span>{Math.round(installState.progress * 100)}%</span>
                  </div>
                  <div className="voice-progress-track" role="progressbar" aria-valuenow={Math.round(installState.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                    <div className="voice-progress-fill" style={{ width: `${Math.round(installState.progress * 100)}%` }} />
                  </div>
                  {installState.bytesTotal ? (
                    <div className="voice-progress-meta">
                      <span>{formatBytes(installState.bytesDownloaded)} / {formatBytes(installState.bytesTotal)}</span>
                    </div>
                  ) : null}
                  <div className="voice-setup-actions">
                    <button type="button" className="button ghost" onClick={() => void voice.abortDownload()}>{t('Voice.cancelDownload')}</button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="voice-setup-hint">{t('Voice.setupLocalHint')}</p>
                  {installState?.error && <p className="voice-settings-inline-error" role="alert">{installState.error}</p>}
                  <div className="voice-setup-actions">
                    <button type="button" className="button primary" onClick={() => void voice.beginDownload()}>{t('Voice.downloadNow')}</button>
                    <button type="button" className="button ghost" onClick={openVoiceSettings}>{t('Voice.switchToApi')}</button>
                  </div>
                </>
              )
            ) : (
              <>
                <p className="voice-setup-hint">{t('Voice.setupApiHint')}</p>
                <div className="voice-setup-actions">
                  <button type="button" className="button primary" onClick={openVoiceSettings}>{t('Voice.openSettings')}</button>
                </div>
              </>
            )}
          </div>
        </Popover>
      )}
    </span>
  )
}

export function VoicePreviewBar({ voice }: { voice: VoiceInputHandle }) {
  if (!voice.visible || !voice.snapshot.interimText) return null
  return (
    <div className="chat-voice-preview" role="status" aria-live="polite">
      <span className="chat-voice-preview-dot" aria-hidden="true" />
      <span className="chat-voice-preview-prefix">{t('Voice.previewPrefix')}</span>
      <span className="chat-voice-preview-text">{voice.snapshot.interimText}</span>
    </div>
  )
}

export function VoiceErrorNotice({ voice }: { voice: VoiceInputHandle }) {
  if (!voice.visible || !voice.errorText) return null
  return (
    <div className="chat-voice-notice" data-tone={voice.noticeTone} role="status">
      <span>{voice.errorText}</span>
      <span className="chat-voice-notice-actions">
        <button type="button" className="link-button" onClick={() => setSettingsOpen(true, 'voice')}>{t('Voice.openSettings')}</button>
        <button type="button" className="chat-voice-cancel" aria-label={t('Voice.dismissError')} onClick={voice.clearError}>
          <CloseIcon />
        </button>
      </span>
    </div>
  )
}
