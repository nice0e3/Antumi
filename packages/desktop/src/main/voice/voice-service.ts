import {
  FREE_CLOUD_VOICE_PRESETS,
  VOICE_API_PRESET_INFO,
  isKnownFreeVoiceModel,
  shouldBypassVoiceProxy,
  type VoiceApiPreset,
  type VoiceApiQuota,
  type VoiceCustomModelValidation,
  type VoiceDownloadSource,
  type VoiceFreeCloudPreset,
  type VoiceInstallState,
  type VoicePermissionResult,
  type VoiceProxyMode,
  type VoiceQuotaQueryRequest,
  type VoiceQuotaQueryResult,
  type VoiceSecretState,
  type VoiceTestApiRequest,
  type VoiceTestApiResult,
  type VoiceTranscribeRequest,
  type VoiceTranscribeResult
} from '../../shared/voice'
import { testOpenAiSttConnection, transcribeWithOpenAiApi, type VoiceFetch } from './openai-stt-client'
import { SherpaRunner } from './sherpa-runner'
import { SherpaRuntimeManager, validateCustomModelDir, type ExtractArchiveFn } from './sherpa-runtime'
import { VoiceSecretStore, type SecretCipher } from './voice-secret-store'

export type MediaPermissionQuery = {
  permission: string
  isMainWindow: boolean
  isMainFrame: boolean
  mediaTypes?: readonly string[]
}

// Only the main Electron window's top-level frame may request microphone audio; never camera,
// iframes, or built-in browser WebContentsView tabs.
export function isMainVoicePermissionAllowed(query: MediaPermissionQuery): boolean {
  if (!query.isMainWindow || !query.isMainFrame || query.permission !== 'media') return false
  if (query.mediaTypes && query.mediaTypes.length > 0) {
    return query.mediaTypes.every((kind) => kind === 'audio')
  }
  return true
}

export type SystemMicrophoneAccess = {
  getStatus(): 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'
  ask(): Promise<boolean>
}

export type VoiceServiceDeps = {
  voiceDir: string
  secretsFile: string
  platform: string
  arch: string
  cipher: SecretCipher
  fetchImpl: VoiceFetch
  // Optional proxy-free fetch used for domestic/local endpoints so audio uploads do not detour abroad.
  directFetchImpl?: VoiceFetch
  extractArchive?: ExtractArchiveFn
  microphoneAccess?: SystemMicrophoneAccess
  onInstallStateChanged?: (state: VoiceInstallState) => void
}

export class VoiceService {
  readonly secrets: VoiceSecretStore
  readonly runtime: SherpaRuntimeManager
  readonly runner: SherpaRunner
  private readonly quotaCache = new Map<VoiceApiPreset, VoiceApiQuota>()

  constructor(private readonly deps: VoiceServiceDeps) {
    this.secrets = new VoiceSecretStore(deps.secretsFile, deps.cipher)
    this.runtime = new SherpaRuntimeManager({
      voiceDir: deps.voiceDir,
      platform: deps.platform,
      arch: deps.arch,
      fetchImpl: deps.fetchImpl,
      directFetchImpl: deps.directFetchImpl,
      extractArchive: deps.extractArchive,
      onStateChange: deps.onInstallStateChanged
    })
    this.runner = new SherpaRunner({ platform: deps.platform })
  }

  getInstallState(customModelDir?: string | null): Promise<VoiceInstallState> {
    return this.runtime.getState(customModelDir)
  }

  installLocal(source: VoiceDownloadSource, customModelDir?: string | null): Promise<VoiceInstallState> {
    return this.runtime.install(source, customModelDir)
  }

  cancelInstall(): void {
    this.runtime.cancelDownload()
  }

  uninstallLocal(): Promise<VoiceInstallState> {
    return this.runtime.uninstall()
  }

  validateCustomModel(dir: string): Promise<VoiceCustomModelValidation> {
    return validateCustomModelDir(dir)
  }

  async getSecretState(preset: VoiceApiPreset): Promise<VoiceSecretState> {
    return {
      hasApiKey: await this.secrets.hasKey(preset),
      encryptionAvailable: this.secrets.isEncryptionAvailable()
    }
  }

  async saveApiKey(preset: VoiceApiPreset, apiKey: string): Promise<VoiceSecretState> {
    await this.secrets.setKey(preset, apiKey)
    this.quotaCache.delete(preset)
    return this.getSecretState(preset)
  }

  async ensureMicrophonePermission(): Promise<VoicePermissionResult> {
    if (this.deps.platform !== 'darwin' || !this.deps.microphoneAccess) {
      return { granted: true, status: 'granted' }
    }
    const status = this.deps.microphoneAccess.getStatus()
    if (status === 'granted') return { granted: true, status }
    if (status === 'denied' || status === 'restricted') return { granted: false, status }
    const granted = await this.deps.microphoneAccess.ask().catch(() => false)
    return { granted, status: granted ? 'granted' : 'denied' }
  }

  private fetchForApi(baseUrl: string, proxyMode?: VoiceProxyMode): VoiceFetch {
    return shouldBypassVoiceProxy(baseUrl, proxyMode ?? 'auto')
      ? (this.deps.directFetchImpl ?? this.deps.fetchImpl)
      : this.deps.fetchImpl
  }

  // Pin built-in presets to their official base URLs so a stored provider key can never be
  // redirected to an arbitrary host; only the 'custom' preset accepts user-defined URLs.
  private resolveApiBaseUrl(preset: VoiceApiPreset, requestedBaseUrl: string): string {
    return preset === 'custom' ? requestedBaseUrl : VOICE_API_PRESET_INFO[preset].baseUrl
  }

  async getApiQuota(request: VoiceQuotaQueryRequest): Promise<VoiceQuotaQueryResult> {
    const apiKey = request.apiKey?.trim() || (await this.secrets.getKey(request.preset))
    // Only Groq exposes live remaining free-tier quota via standard rate-limit response headers;
    // SiliconFlow permanently deprecated /v1/user/info (HTTP 410), and OpenAI restricts billing APIs.
    if (request.preset === 'groq') {
      if (!apiKey) {
        return { ok: false, code: 'api-key-missing', message: 'API key is not configured for Groq' }
      }
      if (!request.forceRefresh) {
        const cached = this.quotaCache.get('groq')
        if (cached) return { ok: true, quota: cached }
      }
      const baseUrl = this.resolveApiBaseUrl('groq', request.baseUrl)
      const probe = await testOpenAiSttConnection({
        preset: 'groq',
        baseUrl,
        model: request.model,
        apiKey,
        fetchImpl: this.fetchForApi(baseUrl, request.proxyMode)
      })
      if (probe.quota) {
        this.quotaCache.set('groq', probe.quota)
        return { ok: true, quota: probe.quota }
      }
      if (probe.ok) {
        const fallbackQuota: VoiceApiQuota = {
          preset: 'groq',
          model: request.model.trim(),
          freeModel: isKnownFreeVoiceModel('groq', request.model),
          exhausted: false,
          checkedAt: Date.now()
        }
        this.quotaCache.set('groq', fallbackQuota)
        return { ok: true, quota: fallbackQuota }
      }
      if (probe.code === 'auth-failed') return { ok: false, code: 'auth-failed', message: probe.message }
      if (probe.code === 'invalid-url') return { ok: false, code: 'invalid-url', message: probe.message }
      return { ok: false, code: 'unsupported', message: '' }
    }
    return { ok: false, code: 'unsupported', message: '' }
  }

  async testApi(request: VoiceTestApiRequest): Promise<VoiceTestApiResult> {
    const apiKey = request.apiKey?.trim() || (await this.secrets.getKey(request.preset))
    const baseUrl = this.resolveApiBaseUrl(request.preset, request.baseUrl)
    const fetchImpl = this.fetchForApi(baseUrl, request.proxyMode)
    const result = await testOpenAiSttConnection({
      preset: request.preset,
      baseUrl,
      model: request.model,
      apiKey,
      fetchImpl
    })
    if (result.quota) this.quotaCache.set(request.preset, result.quota)
    return result
  }

  async transcribe(request: VoiceTranscribeRequest): Promise<VoiceTranscribeResult> {
    if (request.engine === 'openai-compatible') {
      if (!request.api) {
        return { ok: false, code: 'invalid-url', message: 'Missing OpenAI-compatible API configuration' }
      }
      const apiKey = await this.secrets.getKey(request.api.preset)
      const baseUrl = this.resolveApiBaseUrl(request.api.preset, request.api.baseUrl)
      const primary = await transcribeWithOpenAiApi({
        preset: request.api.preset,
        baseUrl,
        model: request.api.model,
        apiKey,
        language: request.language,
        wavBytes: request.wavBytes,
        fetchImpl: this.fetchForApi(baseUrl, request.api.proxyMode),
        timeoutMs: request.timeoutMs
      })
      if (primary.quota) this.quotaCache.set(request.api.preset, primary.quota)
      if (primary.ok) return primary

      const canFallback =
        request.api.autoFallback !== false &&
        (primary.code === 'quota-exhausted' || primary.code === 'rate-limited')
      if (!canFallback) return primary

      return this.tryFreeFallback(request, request.api.preset, primary)
    }

    return this.transcribeLocal(request)
  }

  private async tryFreeFallback(
    request: VoiceTranscribeRequest,
    failedPreset: VoiceApiPreset,
    primaryFailure: Extract<VoiceTranscribeResult, { ok: false }>
  ): Promise<VoiceTranscribeResult> {
    const reason = primaryFailure.code === 'quota-exhausted' ? 'quota-exhausted' : 'rate-limited'
    const missingFallbackPresets: VoiceFreeCloudPreset[] = []

    // 1. Try other free cloud presets whose API key is already configured.
    for (const candidate of FREE_CLOUD_VOICE_PRESETS) {
      if (candidate === failedPreset) continue
      const candidateKey = await this.secrets.getKey(candidate)
      if (!candidateKey) {
        missingFallbackPresets.push(candidate)
        continue
      }
      const info = VOICE_API_PRESET_INFO[candidate]
      const res = await transcribeWithOpenAiApi({
        preset: candidate,
        baseUrl: info.baseUrl,
        model: info.model,
        apiKey: candidateKey,
        language: request.language,
        wavBytes: request.wavBytes,
        fetchImpl: this.fetchForApi(info.baseUrl, 'auto'),
        timeoutMs: request.timeoutMs
      })
      if (res.quota) this.quotaCache.set(candidate, res.quota)
      if (res.ok) {
        return {
          ...res,
          fallback: { from: failedPreset, to: candidate, reason }
        }
      }
    }

    // 2. Fall back to the local free offline model if installed and ready.
    const runtime = await this.runtime.resolveRuntime()
    const model = await this.runtime.resolveModel(request.customModelDir ?? null)
    const localFallbackReady = Boolean(runtime && model)
    if (runtime && model) {
      const localRes = await this.runner.transcribe(runtime, model, request.wavBytes, request.language, request.timeoutMs)
      if (localRes.ok) {
        return {
          ...localRes,
          fallback: { from: failedPreset, to: 'local', reason }
        }
      }
    }

    return {
      ...primaryFailure,
      missingFallbackPresets,
      localFallbackReady
    }
  }

  private async transcribeLocal(request: VoiceTranscribeRequest): Promise<VoiceTranscribeResult> {
    const state = await this.runtime.getState(request.customModelDir ?? null)
    if (!state.supported) {
      return { ok: false, code: 'unsupported-platform', message: `Local voice runtime is not available for ${state.platform}/${state.arch}` }
    }
    const runtime = await this.runtime.resolveRuntime()
    const model = await this.runtime.resolveModel(request.customModelDir ?? null)
    if (!runtime || !model) {
      return { ok: false, code: 'not-installed', message: 'Local voice model is not installed yet' }
    }
    return this.runner.transcribe(runtime, model, request.wavBytes, request.language, request.timeoutMs)
  }

  dispose(): void {
    this.runtime.cancelDownload()
    this.runner.dispose()
  }
}
