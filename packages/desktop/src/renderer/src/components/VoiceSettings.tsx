import { useCallback, useEffect, useState } from 'react'
import {
  FREE_CLOUD_VOICE_PRESETS,
  VOICE_API_PRESET_INFO,
  VOICE_EXTERNAL_LINKS,
  isKnownFreeVoiceModel,
  type VoiceApiPreset,
  type VoiceApiQuota,
  type VoiceAutoStopSeconds,
  type VoiceDownloadSource,
  type VoiceEngineMode,
  type VoiceFreeCloudPreset,
  type VoiceLanguage,
  type VoiceProxyMode,
  type VoiceSegmentationPreset,
  type VoiceTriggerMode,
  type VoiceInstallState,
  type VoiceSecretState
} from '../../../shared/voice'
import { askConfirm } from '../confirm-dialog'
import { setSettingsOpen } from '../core-store'
import { t } from '../i18n'
import { currentShortcutLabel } from '../keyboard-shortcuts'
import { setPreference, usePreferences } from '../preferences'
import { formatVoiceStage, voiceProviderLabel } from '../voice/use-voice-input'
import { publishVoiceInstallState, publishVoiceSecretState } from '../voice/voice-readiness'
import {
  canUseVoiceBridge,
  cancelVoiceInstall,
  getVoiceApiQuota,
  getVoiceInstallState,
  getVoiceSecretState,
  onVoiceInstallState,
  openVoiceExternalLink,
  pickVoiceModelDir,
  saveVoiceApiKey,
  startVoiceInstall,
  testVoiceApi,
  uninstallVoiceLocal
} from '../voice/voice-bridge'
import type { VoicePreferences } from '../voice/voice-preferences'
import { formatBytes } from '../wire-entries'
import { ChatPicker, type PickerOption } from './ChatPicker'
import { CloudIcon, MicIcon, SlidersIcon } from './icons'
import { Segmented, SettingsGroup, SettingsRow, Toggle } from './SettingsControls'
import './voice-input.css'

type AudioInputOption = { deviceId: string; label: string }

function formatQuotaSummary(quota: VoiceApiQuota): { text: string; tone: 'ready' | 'warning' } {
  if (quota.preset === 'siliconflow') {
    const balance = quota.balance ?? '0.00'
    const total = quota.totalBalance ?? balance
    if (quota.exhausted) {
      return { text: t('Voice.quotaSiliconflowExhausted', { total }), tone: 'warning' }
    }
    if (quota.freeModel) {
      return { text: t('Voice.quotaSiliconflowFree', { balance, total }), tone: 'ready' }
    }
    return { text: t('Voice.quotaSiliconflowPaid', { balance, total }), tone: 'ready' }
  }
  if (quota.preset === 'groq') {
    if (quota.exhausted) {
      return { text: t('Voice.quotaGroqExhausted'), tone: 'warning' }
    }
    if (quota.remainingRequests !== undefined && quota.remainingAudioSeconds !== undefined) {
      return {
        text: t('Voice.quotaGroqBoth', { requests: quota.remainingRequests, seconds: quota.remainingAudioSeconds }),
        tone: 'ready'
      }
    }
    if (quota.remainingRequests !== undefined) {
      return {
        text: t('Voice.quotaGroqRequests', {
          requests: quota.remainingRequests,
          limit: quota.limitRequests ?? quota.remainingRequests
        }),
        tone: 'ready'
      }
    }
    if (quota.remainingAudioSeconds !== undefined) {
      return { text: t('Voice.quotaGroqAudio', { seconds: quota.remainingAudioSeconds }), tone: 'ready' }
    }
    return { text: t('Voice.quotaGroqActive'), tone: 'ready' }
  }
  return { text: t('Voice.quotaUnsupported'), tone: 'ready' }
}

export function VoiceSettings() {
  const voice = usePreferences((state) => state.voice)
  const shortcuts = usePreferences((state) => state.panelShortcuts)
  const desktopSupported = canUseVoiceBridge()

  const [installState, setInstallState] = useState<VoiceInstallState | null>(null)
  const [secretState, setSecretState] = useState<VoiceSecretState | null>(null)
  const [backupKeys, setBackupKeys] = useState<Record<VoiceFreeCloudPreset, boolean>>({ siliconflow: false, groq: false })
  const [quota, setQuota] = useState<VoiceApiQuota | null>(null)
  const [quotaLoading, setQuotaLoading] = useState(false)
  const [quotaError, setQuotaError] = useState<{ code: string; message: string } | null>(null)
  const [devices, setDevices] = useState<AudioInputOption[]>([])
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [apiKeySaving, setApiKeySaving] = useState(false)
  const [testingApi, setTestingApi] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: true; ms: number } | { ok: false; message: string } | null>(null)
  const [customModelError, setCustomModelError] = useState<string | null>(null)

  const patch = useCallback((next: Partial<VoicePreferences>) => {
    setPreference('voice', { ...usePreferences.getState().voice, ...next })
  }, [])

  const refreshBackupKeys = useCallback(async () => {
    if (!desktopSupported) return
    const [sf, gq] = await Promise.all([
      getVoiceSecretState('siliconflow'),
      getVoiceSecretState('groq')
    ])
    setBackupKeys({
      siliconflow: Boolean(sf?.hasApiKey),
      groq: Boolean(gq?.hasApiKey)
    })
  }, [desktopSupported])

  const queryQuota = useCallback(async (forceRefresh: boolean) => {
    if (!desktopSupported) return
    const current = usePreferences.getState().voice
    if (current.apiPreset !== 'groq') {
      setQuota(null)
      setQuotaError(null)
      return
    }
    setQuotaLoading(true)
    setQuotaError(null)
    const res = await getVoiceApiQuota({
      preset: current.apiPreset,
      baseUrl: current.apiBaseUrl,
      model: current.apiModel,
      proxyMode: current.apiProxyMode,
      forceRefresh
    })
    if (res.ok) {
      setQuota(res.quota)
      setQuotaError(null)
    } else if (res.code === 'auth-failed' || res.code === 'api-key-missing') {
      setQuota(null)
      setQuotaError({ code: res.code, message: res.message })
    } else {
      // Never surface raw deprecation or endpoint-missing errors in the quota slot.
      setQuota(null)
      setQuotaError(null)
    }
    setQuotaLoading(false)
  }, [desktopSupported])

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return
    try {
      const list = await navigator.mediaDevices.enumerateDevices()
      const inputs = list
        .filter((device) => device.kind === 'audioinput' && device.deviceId)
        .map((device, index) => ({
          deviceId: device.deviceId,
          label: device.label || `${t('Voice.deviceLabel')} ${index + 1}`
        }))
      setDevices(inputs)
    } catch {
      setDevices([])
    }
  }, [])

  useEffect(() => {
    void refreshDevices()
  }, [refreshDevices])

  useEffect(() => {
    if (!desktopSupported) return
    let live = true
    void getVoiceInstallState(voice.customModelDir).then((state) => {
      if (live && state) {
        setInstallState(state)
        publishVoiceInstallState(state, voice.customModelDir)
      }
    })
    const unsubscribe = onVoiceInstallState((next) => {
      if (live) {
        setInstallState(next)
        publishVoiceInstallState(next, voice.customModelDir)
      }
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [desktopSupported, voice.customModelDir])

  useEffect(() => {
    if (!desktopSupported) return
    let live = true
    setSecretState(null)
    setTestResult(null)
    setApiKeyDraft('')
    setQuota(null)
    setQuotaError(null)
    void getVoiceSecretState(voice.apiPreset).then((state) => {
      if (!live) return
      if (state) {
        setSecretState(state)
        publishVoiceSecretState(voice.apiPreset, state)
      }
    })
    void refreshBackupKeys()
    return () => { live = false }
  }, [desktopSupported, voice.apiPreset, voice.engine, refreshBackupKeys])

  if (!desktopSupported) {
    return (
      <div className="settings-card">
        <SettingsRow label={t('Voice.title')} description={t('Voice.desktopOnly')} control={() => null} />
      </div>
    )
  }

  const shortcutText = currentShortcutLabel('toggle-voice-input', shortcuts)
  const presetInfo = VOICE_API_PRESET_INFO[voice.apiPreset]

  const deviceOptions: PickerOption[] = [
    { value: '', label: t('Voice.deviceDefault') },
    ...devices.map((device) => ({ value: device.deviceId, label: device.label }))
  ]

  const languageOptions: PickerOption[] = [
    { value: 'auto', label: t('Voice.langAuto') },
    { value: 'zh', label: t('Voice.langZh') },
    { value: 'en', label: t('Voice.langEn') },
    { value: 'yue', label: t('Voice.langYue') },
    { value: 'ja', label: t('Voice.langJa') },
    { value: 'ko', label: t('Voice.langKo') }
  ]

  const sourceOptions: PickerOption[] = [
    { value: 'mirror', label: t('Voice.sourceMirror') },
    { value: 'github', label: t('Voice.sourceGithub') }
  ]

  const presetOptions: PickerOption[] = [
    { value: 'siliconflow', label: t('Voice.presetSiliconflow') },
    { value: 'groq', label: t('Voice.presetGroq') },
    { value: 'openai', label: t('Voice.presetOpenai') },
    { value: 'custom', label: t('Voice.presetCustom') }
  ]

  const proxyOptions: PickerOption[] = [
    { value: 'auto', label: t('Voice.proxyAuto') },
    { value: 'direct', label: t('Voice.proxyDirect') },
    { value: 'system', label: t('Voice.proxySystem') }
  ]

  const autoStopOptions: PickerOption[] = [
    { value: '15', label: t('Voice.autoStop15') },
    { value: '30', label: t('Voice.autoStop30') },
    { value: '0', label: t('Voice.autoStopOff') }
  ]

  const onPresetChange = (value: string) => {
    const preset: VoiceApiPreset = value === 'groq' || value === 'openai' || value === 'custom' ? value : 'siliconflow'
    const info = VOICE_API_PRESET_INFO[preset]
    patch({ apiPreset: preset, apiBaseUrl: info.baseUrl, apiModel: info.model })
  }

  const onSaveApiKey = async () => {
    setApiKeySaving(true)
    setTestResult(null)
    const state = await saveVoiceApiKey(voice.apiPreset, apiKeyDraft)
    if (state) {
      setSecretState(state)
      publishVoiceSecretState(voice.apiPreset, state)
    }
    setApiKeyDraft('')
    setApiKeySaving(false)
    await refreshBackupKeys()
  }

  const onClearApiKey = async () => {
    setApiKeySaving(true)
    setTestResult(null)
    setQuota(null)
    setQuotaError(null)
    const state = await saveVoiceApiKey(voice.apiPreset, '')
    if (state) {
      setSecretState(state)
      publishVoiceSecretState(voice.apiPreset, state)
    }
    setApiKeyDraft('')
    setApiKeySaving(false)
    await refreshBackupKeys()
  }

  const onTestApi = async () => {
    setTestingApi(true)
    setTestResult(null)
    const result = await testVoiceApi({
      preset: voice.apiPreset,
      baseUrl: voice.apiBaseUrl,
      model: voice.apiModel,
      proxyMode: voice.apiProxyMode,
      ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {})
    })
    setTestResult(result.ok ? { ok: true, ms: result.latencyMs } : { ok: false, message: result.message })
    if (result.quota) {
      setQuota(result.quota)
      setQuotaError(null)
    }
    setTestingApi(false)
  }

  const onInstallLocal = async () => {
    const next = await startVoiceInstall(voice.downloadSource, voice.customModelDir)
    if (next) {
      setInstallState(next)
      publishVoiceInstallState(next, voice.customModelDir)
    }
  }

  const onUninstallLocal = async () => {
    const ok = await askConfirm({
      message: t('Voice.uninstallConfirm'),
      confirm: t('Voice.uninstallLocal'),
      danger: true
    })
    if (!ok) return
    const next = await uninstallVoiceLocal()
    if (next) {
      setInstallState(next)
      publishVoiceInstallState(next, voice.customModelDir)
    }
  }

  const onPickCustomModel = async () => {
    setCustomModelError(null)
    const picked = await pickVoiceModelDir()
    if (picked.ok) {
      patch({ customModelDir: picked.dir })
    } else if (picked.reason !== 'canceled') {
      setCustomModelError(t('Voice.customModelInvalid'))
    }
  }

  const localStatusText = !installState
    ? t('Voice.statusNotInstalled')
    : !installState.supported
      ? t('Voice.errUnsupportedPlatform')
      : installState.ready
        ? t('Voice.statusReady', { size: formatBytes(installState.diskBytes) })
        : installState.runtimeInstalled || installState.modelInstalled
          ? t('Voice.statusPartial', {
            runtime: installState.runtimeInstalled ? t('Voice.installed') : t('Voice.missing'),
            model: installState.modelInstalled ? t('Voice.installed') : t('Voice.missing')
          })
          : t('Voice.statusNotInstalled')

  return (
    <div className="voice-settings-stack">
      <SettingsGroup title={t('Voice.sectionGeneral')} icon={<MicIcon />}>
        <SettingsRow
          label={t('Voice.showButtonLabel')}
          description={t('Voice.showButtonDescription')}
          control={(labelId) => <Toggle labelId={labelId} checked={voice.showButton} onChange={(next) => patch({ showButton: next })} />}
        />
        <SettingsRow
          label={t('Voice.triggerModeLabel')}
          description={t('Voice.triggerModeDescription')}
          control={(labelId) => (
            <Segmented<VoiceTriggerMode>
              labelId={labelId}
              value={voice.triggerMode}
              options={[
                { value: 'toggle', label: t('Voice.triggerToggle') },
                { value: 'hold', label: t('Voice.triggerHold') }
              ]}
              onChange={(next) => patch({ triggerMode: next })}
            />
          )}
        />
        <SettingsRow
          label={t('Voice.deviceLabel')}
          description={t('Voice.deviceDescription')}
          control={() => (
            <div className="voice-settings-actions">
              <ChatPicker
                label={t('Voice.deviceLabel')}
                placeholder={t('Voice.deviceDefault')}
                value={voice.deviceId}
                options={deviceOptions}
                size="large"
                onChange={(next) => patch({ deviceId: next })}
              />
              <button type="button" className="button ghost" onClick={() => void refreshDevices()}>{t('Voice.refreshDevices')}</button>
            </div>
          )}
        />
        <SettingsRow
          label={t('Voice.shortcutLabel')}
          description={t('Voice.shortcutDescription')}
          control={() => (
            <div className="voice-settings-actions">
              {shortcutText && <kbd>{shortcutText}</kbd>}
              <button type="button" className="button ghost" onClick={() => setSettingsOpen(true, 'keyboard-shortcuts')}>{t('Voice.editShortcut')}</button>
            </div>
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Voice.sectionEngine')} icon={<CloudIcon />}>
        <SettingsRow
          label={t('Voice.engineModeLabel')}
          description={t('Voice.engineModeDescription')}
          control={(labelId) => (
            <Segmented<VoiceEngineMode>
              labelId={labelId}
              value={voice.engine}
              options={[
                { value: 'local', label: t('Voice.engineLocal') },
                { value: 'openai-compatible', label: t('Voice.engineApi') }
              ]}
              onChange={(next) => patch({ engine: next })}
            />
          )}
        />
        <SettingsRow
          label={t('Voice.languageLabel')}
          description={t('Voice.languageDescription')}
          control={() => (
            <ChatPicker
              label={t('Voice.languageLabel')}
              placeholder={t('Voice.langAuto')}
              value={voice.language}
              options={languageOptions}
              size="large"
              onChange={(value) => {
                const next: VoiceLanguage = value === 'zh' || value === 'en' || value === 'yue' || value === 'ja' || value === 'ko' ? value : 'auto'
                patch({ language: next })
              }}
            />
          )}
        />

        {voice.engine === 'local' ? (
          <>
            <SettingsRow
              label={t('Voice.localStatusLabel')}
              description={
                <>
                  {t('Voice.localStatusDescription')}
                  {installState?.downloading && (
                    <div className="voice-progress" style={{ marginTop: 8 }}>
                      <div className="voice-progress-meta">
                        <span>{formatVoiceStage(installState)}</span>
                        <span>{Math.round(installState.progress * 100)}%</span>
                      </div>
                      <div className="voice-progress-track">
                        <div className="voice-progress-fill" style={{ width: `${Math.round(installState.progress * 100)}%` }} />
                      </div>
                      {installState.bytesTotal ? (
                        <div className="voice-progress-meta">
                          <span>{formatBytes(installState.bytesDownloaded)} / {formatBytes(installState.bytesTotal)}</span>
                        </div>
                      ) : null}
                    </div>
                  )}
                  {installState?.error && <p className="voice-settings-inline-error" role="alert">{installState.error}</p>}
                </>
              }
              control={() => (
                <div className="voice-settings-actions">
                  <span className="voice-settings-status-pill" data-tone={installState?.ready ? 'ready' : !installState?.supported ? 'warning' : undefined}>
                    {localStatusText}
                  </span>
                  {installState?.downloading ? (
                    <button type="button" className="button" onClick={() => void cancelVoiceInstall()}>{t('Voice.cancelDownload')}</button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={installState?.ready ? 'button' : 'button primary'}
                        disabled={installState !== null && !installState.supported}
                        onClick={() => void onInstallLocal()}
                      >
                        {installState?.ready ? t('Voice.reinstallLocal') : t('Voice.downloadNow')}
                      </button>
                      {installState && (installState.runtimeInstalled || installState.diskBytes > 0) && (
                        <button type="button" className="button ghost" onClick={() => void onUninstallLocal()}>{t('Voice.uninstallLocal')}</button>
                      )}
                    </>
                  )}
                </div>
              )}
            />
            <SettingsRow
              label={t('Voice.downloadSourceLabel')}
              description={t('Voice.downloadSourceDescription')}
              control={() => (
                <ChatPicker
                  label={t('Voice.downloadSourceLabel')}
                  placeholder={t('Voice.sourceMirror')}
                  value={voice.downloadSource}
                  options={sourceOptions}
                  size="large"
                  onChange={(value) => {
                    const next: VoiceDownloadSource = value === 'github' ? 'github' : 'mirror'
                    patch({ downloadSource: next })
                  }}
                />
              )}
            />
            <SettingsRow
              label={t('Voice.customModelLabel')}
              description={
                <>
                  {voice.customModelDir ? <span className="mono">{voice.customModelDir}</span> : t('Voice.customModelDescription')}
                  {customModelError && <p className="voice-settings-inline-error" role="alert">{customModelError}</p>}
                </>
              }
              control={() => (
                <div className="voice-settings-actions">
                  <button type="button" className="button" onClick={() => void onPickCustomModel()}>{t('Voice.pickModelDir')}</button>
                  {voice.customModelDir && (
                    <button type="button" className="button ghost" onClick={() => patch({ customModelDir: '' })}>{t('Voice.clearCustomModel')}</button>
                  )}
                </div>
              )}
            />
            <SettingsRow
              label={t('Voice.manualLinksLabel')}
              description={t('Voice.manualLinksDescription')}
              control={() => (
                <div className="voice-settings-links">
                  <button type="button" className="link-button" onClick={() => void openVoiceExternalLink(VOICE_EXTERNAL_LINKS.modelMirrorHf)}>{t('Voice.linkModelMirrorHf')} ↗</button>
                  <button type="button" className="link-button" onClick={() => void openVoiceExternalLink(VOICE_EXTERNAL_LINKS.modelMirrorModelScope)}>{t('Voice.linkModelMirrorMs')} ↗</button>
                  <button type="button" className="link-button" onClick={() => void openVoiceExternalLink(VOICE_EXTERNAL_LINKS.modelGithub)}>{t('Voice.linkModelGithub')} ↗</button>
                  <button type="button" className="link-button" onClick={() => void openVoiceExternalLink(VOICE_EXTERNAL_LINKS.sherpaReleases)}>{t('Voice.linkRuntimeGithub')} ↗</button>
                </div>
              )}
            />
          </>
        ) : (
          <>
            <SettingsRow
              label={t('Voice.apiPresetLabel')}
              description={
                <>
                  {t('Voice.apiPresetDescription')}
                  {voice.apiPreset === 'siliconflow' && (
                    <span className="voice-settings-inline-note">{t('Voice.siliconflowNote')}</span>
                  )}
                  {voice.apiPreset === 'groq' && (
                    <span className="voice-settings-inline-note">{t('Voice.groqRegionNote')}</span>
                  )}
                </>
              }
              control={() => (
                <ChatPicker
                  label={t('Voice.apiPresetLabel')}
                  placeholder={t('Voice.presetSiliconflow')}
                  value={voice.apiPreset}
                  options={presetOptions}
                  size="large"
                  onChange={onPresetChange}
                />
              )}
            />
            <SettingsRow
              label={t('Voice.apiBaseUrlLabel')}
              description={voice.apiPreset === 'custom' ? t('Voice.apiBaseUrlCustomHint') : t('Voice.apiBaseUrlLockedHint')}
              control={(labelId) => (
                <div className="voice-settings-field-row">
                  <input
                    id={labelId}
                    type="url"
                    className="input mono"
                    readOnly={voice.apiPreset !== 'custom'}
                    value={voice.apiPreset === 'custom' ? voice.apiBaseUrl : presetInfo.baseUrl}
                    placeholder={presetInfo.baseUrl}
                    onChange={(event) => {
                      if (voice.apiPreset !== 'custom') return
                      patch({ apiBaseUrl: event.target.value })
                      if (secretState?.hasApiKey) {
                        void onClearApiKey()
                      }
                    }}
                  />
                </div>
              )}
            />
            <SettingsRow
              label={t('Voice.apiModelLabel')}
              control={(labelId) => (
                <div className="voice-settings-field-row">
                  <input
                    id={labelId}
                    type="text"
                    className="input mono"
                    value={voice.apiModel}
                    placeholder={presetInfo.model}
                    onChange={(event) => patch({ apiModel: event.target.value })}
                  />
                </div>
              )}
            />
            <SettingsRow
              label={t('Voice.proxyModeLabel')}
              description={t('Voice.proxyModeDescription')}
              control={() => (
                <ChatPicker
                  label={t('Voice.proxyModeLabel')}
                  placeholder={t('Voice.proxyAuto')}
                  value={voice.apiProxyMode}
                  options={proxyOptions}
                  size="large"
                  onChange={(value) => {
                    const next: VoiceProxyMode = value === 'direct' || value === 'system' ? value : 'auto'
                    patch({ apiProxyMode: next })
                  }}
                />
              )}
            />
            <SettingsRow
              label={t('Voice.apiKeyLabel')}
              description={
                <>
                  {t('Voice.apiKeyDescription')}
                  {testResult && (
                    <span className={testResult.ok ? 'voice-settings-inline-ok' : 'voice-settings-inline-error'} role="status">
                      {testResult.ok ? t('Voice.apiTestOk', { ms: testResult.ms }) : testResult.message}
                    </span>
                  )}
                </>
              }
              control={(labelId) => (
                <div className="voice-settings-actions">
                  <div className="voice-settings-field-row">
                    <input
                      id={labelId}
                      type="password"
                      className="input mono"
                      value={apiKeyDraft}
                      placeholder={secretState?.hasApiKey ? t('Voice.apiKeySavedPlaceholder') : t('Voice.apiKeyPlaceholder')}
                      onChange={(event) => setApiKeyDraft(event.target.value)}
                    />
                    <button type="button" className="button" disabled={apiKeySaving || !apiKeyDraft.trim()} onClick={() => void onSaveApiKey()}>
                      {t('Voice.apiKeySave')}
                    </button>
                  </div>
                  {secretState?.hasApiKey && (
                    <>
                      <span className="voice-settings-status-pill" data-tone="ready">{t('Voice.apiKeySaved')}</span>
                      <button type="button" className="button ghost" disabled={apiKeySaving} onClick={() => void onClearApiKey()}>{t('Voice.apiKeyClear')}</button>
                    </>
                  )}
                  <button type="button" className="button" disabled={testingApi} onClick={() => void onTestApi()}>
                    {testingApi ? t('Voice.apiTesting') : t('Voice.apiTest')}
                  </button>
                  {presetInfo.docsUrl !== null && (
                    <button type="button" className="link-button" onClick={() => { if (presetInfo.docsUrl) void openVoiceExternalLink(presetInfo.docsUrl) }}>
                      {t('Voice.apiGetKey')}
                    </button>
                  )}
                </div>
              )}
            />
            <SettingsRow
              label={t('Voice.quotaLabel')}
              description={t('Voice.quotaDescription')}
              control={() => {
                const hasKey = Boolean(secretState?.hasApiKey)
                const formatted = quota ? formatQuotaSummary(quota) : null
                const isFreeSf = voice.apiPreset === 'siliconflow' && isKnownFreeVoiceModel('siliconflow', voice.apiModel)
                return (
                  <div className="voice-settings-actions">
                    {presetInfo.requiresKey && !hasKey ? (
                      <span className="voice-settings-status-pill" data-tone="warning">{t('Voice.quotaNeedApiKey')}</span>
                    ) : voice.apiPreset === 'groq' ? (
                      <>
                        {quotaLoading ? (
                          <span className="voice-settings-status-pill">{t('Voice.quotaChecking')}</span>
                        ) : formatted ? (
                          <span className="voice-settings-status-pill" data-tone={formatted.tone}>{formatted.text}</span>
                        ) : quotaError?.code === 'auth-failed' ? (
                          <span className="voice-settings-status-pill" data-tone="warning">{t('Voice.errAuthFailed')}</span>
                        ) : (
                          <span className="voice-settings-status-pill">{t('Voice.quotaGroqActive')}</span>
                        )}
                        <button type="button" className="button ghost" disabled={quotaLoading} onClick={() => void queryQuota(true)}>
                          {t('Voice.quotaRefresh')}
                        </button>
                      </>
                    ) : voice.apiPreset === 'siliconflow' ? (
                      <>
                        <span className="voice-settings-status-pill" data-tone={isFreeSf ? 'ready' : undefined}>
                          {isFreeSf ? t('Voice.quotaSiliconflowFreeNoApi') : t('Voice.quotaUnsupported')}
                        </span>
                        <button type="button" className="link-button" onClick={() => void openVoiceExternalLink('https://cloud.siliconflow.cn')}>
                          {t('Voice.quotaOpenConsole')}
                        </button>
                      </>
                    ) : (
                      <span className="voice-settings-status-pill">{t('Voice.quotaUnsupported')}</span>
                    )}
                  </div>
                )
              }}
            />
            <SettingsRow
              label={t('Voice.autoFallbackLabel')}
              description={
                <>
                  {t('Voice.autoFallbackDescription')}
                  <span className="voice-settings-backup-list">
                    <span>{t('Voice.backupStatusPrefix')}</span>
                    {FREE_CLOUD_VOICE_PRESETS.filter((preset) => preset !== voice.apiPreset).map((preset) => (
                      <span
                        key={preset}
                        className="voice-settings-status-pill"
                        data-tone={backupKeys[preset] ? 'ready' : 'warning'}
                      >
                        {backupKeys[preset]
                          ? t('Voice.backupKeyReady', { name: voiceProviderLabel(preset) })
                          : t('Voice.backupKeyMissing', { name: voiceProviderLabel(preset) })}
                      </span>
                    ))}
                    <span
                      className="voice-settings-status-pill"
                      data-tone={installState?.ready ? 'ready' : undefined}
                    >
                      {installState?.ready ? t('Voice.backupLocalReady') : t('Voice.backupLocalMissing')}
                    </span>
                  </span>
                </>
              }
              control={(labelId) => (
                <Toggle labelId={labelId} checked={voice.autoFallbackFree} onChange={(next) => patch({ autoFallbackFree: next })} />
              )}
            />
          </>
        )}
      </SettingsGroup>

      <SettingsGroup title={t('Voice.sectionSegmentation')} icon={<SlidersIcon />}>
        <SettingsRow
          label={t('Voice.livePreviewLabel')}
          description={voice.engine === 'local' ? t('Voice.livePreviewDescription') : t('Voice.apiLivePreviewDescription')}
          control={(labelId) => (
            <Toggle
              labelId={labelId}
              checked={voice.engine === 'local' ? voice.livePreview : voice.apiLivePreview}
              onChange={(next) => patch(voice.engine === 'local' ? { livePreview: next } : { apiLivePreview: next })}
            />
          )}
        />
        <SettingsRow
          label={t('Voice.segmentationLabel')}
          description={t('Voice.segmentationDescription')}
          control={(labelId) => (
            <Segmented<VoiceSegmentationPreset>
              labelId={labelId}
              value={voice.segmentation}
              options={[
                { value: 'tight', label: t('Voice.segTight') },
                { value: 'balanced', label: t('Voice.segBalanced') },
                { value: 'relaxed', label: t('Voice.segRelaxed') }
              ]}
              onChange={(next) => patch({ segmentation: next })}
            />
          )}
        />
        <SettingsRow
          label={t('Voice.autoStopLabel')}
          description={t('Voice.autoStopDescription')}
          control={() => (
            <ChatPicker
              label={t('Voice.autoStopLabel')}
              placeholder={t('Voice.autoStop15')}
              value={String(voice.autoStopSeconds)}
              options={autoStopOptions}
              size="large"
              onChange={(value) => {
                const next: VoiceAutoStopSeconds = value === '0' ? 0 : value === '30' ? 30 : 15
                patch({ autoStopSeconds: next })
              }}
            />
          )}
        />
        <SettingsRow
          label={t('Voice.filterHallucinationsLabel')}
          description={t('Voice.filterHallucinationsDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={voice.filterHallucinations} onChange={(next) => patch({ filterHallucinations: next })} />
          )}
        />
        <SettingsRow
          label={t('Voice.hotwordsLabel')}
          description={t('Voice.hotwordsDescription')}
          control={(labelId) => (
            <textarea
              id={labelId}
              className="input voice-settings-hotwords"
              value={voice.hotwords}
              placeholder={t('Voice.hotwordsPlaceholder')}
              onChange={(event) => patch({ hotwords: event.target.value })}
            />
          )}
        />
      </SettingsGroup>
    </div>
  )
}
