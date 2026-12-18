import { z } from 'zod'

export const VOICE_ENGINE_MODES = ['local', 'openai-compatible'] as const
export const VoiceEngineMode = z.enum(VOICE_ENGINE_MODES)
export type VoiceEngineMode = z.infer<typeof VoiceEngineMode>

export const VOICE_LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko'] as const
export const VoiceLanguage = z.enum(VOICE_LANGUAGES)
export type VoiceLanguage = z.infer<typeof VoiceLanguage>

export const VOICE_SEGMENTATION_PRESETS = ['tight', 'balanced', 'relaxed'] as const
export const VoiceSegmentationPreset = z.enum(VOICE_SEGMENTATION_PRESETS)
export type VoiceSegmentationPreset = z.infer<typeof VoiceSegmentationPreset>

export const VOICE_TRIGGER_MODES = ['toggle', 'hold'] as const
export const VoiceTriggerMode = z.enum(VOICE_TRIGGER_MODES)
export type VoiceTriggerMode = z.infer<typeof VoiceTriggerMode>

export const VOICE_DOWNLOAD_SOURCES = ['mirror', 'github'] as const
export const VoiceDownloadSource = z.enum(VOICE_DOWNLOAD_SOURCES)
export type VoiceDownloadSource = z.infer<typeof VoiceDownloadSource>

export const VOICE_API_PRESETS = ['siliconflow', 'groq', 'openai', 'custom'] as const
export const VoiceApiPreset = z.enum(VOICE_API_PRESETS)
export type VoiceApiPreset = z.infer<typeof VoiceApiPreset>

export const VOICE_PROXY_MODES = ['auto', 'direct', 'system'] as const
export const VoiceProxyMode = z.enum(VOICE_PROXY_MODES)
export type VoiceProxyMode = z.infer<typeof VoiceProxyMode>

export const VOICE_AUTO_STOP_SECONDS = [0, 15, 30] as const
export const VoiceAutoStopSeconds = z.union([z.literal(0), z.literal(15), z.literal(30)])
export type VoiceAutoStopSeconds = z.infer<typeof VoiceAutoStopSeconds>

// Silence durations that mark a natural sentence boundary without ending dictation.
export const SEGMENTATION_SILENCE_MS: Record<VoiceSegmentationPreset, number> = {
  tight: 600,
  balanced: 850,
  relaxed: 1300
}

export const VOICE_API_PRESET_INFO: Record<VoiceApiPreset, {
  baseUrl: string
  model: string
  requiresKey: boolean
  docsUrl: string | null
}> = {
  siliconflow: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    requiresKey: true,
    docsUrl: 'https://cloud.siliconflow.cn/account/ak'
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
    requiresKey: true,
    docsUrl: 'https://console.groq.com/keys'
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-transcribe',
    requiresKey: true,
    docsUrl: 'https://platform.openai.com/api-keys'
  },
  custom: {
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'whisper-1',
    requiresKey: false,
    docsUrl: null
  }
}

export const VOICE_EXTERNAL_LINKS = {
  sherpaReleases: 'https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.3',
  modelGithub: 'https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models',
  modelMirrorHf: 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17',
  modelMirrorModelScope: 'https://www.modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue'
} as const

// Maximum single utterance WAV payload accepted over IPC (~35 seconds @ 16kHz 16-bit mono is ~1.1 MB).
export const MAX_VOICE_WAV_BYTES = 4 * 1024 * 1024

export const VoiceDownloadStage = z.enum([
  'idle',
  'downloading-runtime',
  'extracting-runtime',
  'downloading-model',
  'extracting-model',
  'verifying',
  'done',
  'error'
])
export type VoiceDownloadStage = z.infer<typeof VoiceDownloadStage>

export const VoiceInstallState = z.object({
  supported: z.boolean(),
  platform: z.string(),
  arch: z.string(),
  runtimeInstalled: z.boolean(),
  modelInstalled: z.boolean(),
  ready: z.boolean(),
  customModelDir: z.string().nullable(),
  diskBytes: z.number().nonnegative(),
  downloading: z.boolean(),
  stage: VoiceDownloadStage,
  progress: z.number().min(0).max(1),
  bytesDownloaded: z.number().nonnegative(),
  bytesTotal: z.number().nonnegative().nullable(),
  sourceLabel: z.string().nullable(),
  error: z.string().nullable()
})
export type VoiceInstallState = z.infer<typeof VoiceInstallState>

export const VoiceSecretState = z.object({
  hasApiKey: z.boolean(),
  encryptionAvailable: z.boolean()
})
export type VoiceSecretState = z.infer<typeof VoiceSecretState>

export const VoicePermissionStatus = z.enum(['granted', 'denied', 'restricted', 'not-determined', 'unknown'])
export type VoicePermissionStatus = z.infer<typeof VoicePermissionStatus>

export const VoicePermissionResult = z.object({
  granted: z.boolean(),
  status: VoicePermissionStatus
})
export type VoicePermissionResult = z.infer<typeof VoicePermissionResult>

export const FREE_CLOUD_VOICE_PRESETS = ['siliconflow', 'groq'] as const
export type VoiceFreeCloudPreset = (typeof FREE_CLOUD_VOICE_PRESETS)[number]

export const VoiceFreeFallbackTarget = z.enum(['siliconflow', 'groq', 'local'])
export type VoiceFreeFallbackTarget = z.infer<typeof VoiceFreeFallbackTarget>

export const VoiceApiQuota = z.object({
  preset: VoiceApiPreset,
  model: z.string(),
  freeModel: z.boolean(),
  balance: z.string().optional(),
  chargeBalance: z.string().optional(),
  totalBalance: z.string().optional(),
  remainingRequests: z.number().int().nonnegative().optional(),
  limitRequests: z.number().int().positive().optional(),
  remainingAudioSeconds: z.number().int().nonnegative().optional(),
  limitAudioSeconds: z.number().int().positive().optional(),
  retryAfterSec: z.number().int().nonnegative().optional(),
  exhausted: z.boolean(),
  checkedAt: z.number().int().nonnegative()
})
export type VoiceApiQuota = z.infer<typeof VoiceApiQuota>

export const VoiceApiRequestConfig = z.object({
  preset: VoiceApiPreset,
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1).max(200),
  proxyMode: VoiceProxyMode.optional(),
  autoFallback: z.boolean().optional()
})
export type VoiceApiRequestConfig = z.infer<typeof VoiceApiRequestConfig>

export const VoiceTranscribeRequest = z.object({
  wavBytes: z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength > 44 && bytes.byteLength <= MAX_VOICE_WAV_BYTES, {
    message: 'invalid-wav-size'
  }),
  engine: VoiceEngineMode,
  language: VoiceLanguage,
  customModelDir: z.string().max(1000).optional(),
  api: VoiceApiRequestConfig.optional(),
  // Optional tighter timeout for non-blocking live interim previews.
  timeoutMs: z.number().int().min(2000).max(60_000).optional()
})
export type VoiceTranscribeRequest = z.infer<typeof VoiceTranscribeRequest>

export const VoiceErrorCode = z.enum([
  'not-installed',
  'unsupported-platform',
  'api-key-missing',
  'invalid-url',
  'auth-failed',
  'quota-exhausted',
  'rate-limited',
  'timeout',
  'network-error',
  'invalid-response',
  'process-failed',
  'busy',
  'canceled'
])
export type VoiceErrorCode = z.infer<typeof VoiceErrorCode>

export const VoiceFallbackEvent = z.object({
  from: VoiceApiPreset,
  to: VoiceFreeFallbackTarget,
  reason: z.enum(['quota-exhausted', 'rate-limited', 'api-key-missing'])
})
export type VoiceFallbackEvent = z.infer<typeof VoiceFallbackEvent>

export const VoiceTranscribeResult = z.union([
  z.object({
    ok: z.literal(true),
    text: z.string(),
    durationMs: z.number().nonnegative(),
    quota: VoiceApiQuota.optional(),
    fallback: VoiceFallbackEvent.optional()
  }),
  z.object({
    ok: z.literal(false),
    code: VoiceErrorCode,
    message: z.string(),
    quota: VoiceApiQuota.optional(),
    missingFallbackPresets: z.array(z.enum(FREE_CLOUD_VOICE_PRESETS)).optional(),
    localFallbackReady: z.boolean().optional()
  })
])
export type VoiceTranscribeResult = z.infer<typeof VoiceTranscribeResult>

export const VoiceDownloadRequest = z.object({
  source: VoiceDownloadSource
})
export type VoiceDownloadRequest = z.infer<typeof VoiceDownloadRequest>

export const VoiceApiKeySaveRequest = z.object({
  preset: VoiceApiPreset,
  apiKey: z.string().max(1000)
})
export type VoiceApiKeySaveRequest = z.infer<typeof VoiceApiKeySaveRequest>

export const VoiceTestApiRequest = z.object({
  preset: VoiceApiPreset,
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1).max(200),
  proxyMode: VoiceProxyMode.optional(),
  apiKey: z.string().max(1000).optional()
})
export type VoiceTestApiRequest = z.infer<typeof VoiceTestApiRequest>

export const VoiceTestApiResult = z.union([
  z.object({ ok: z.literal(true), latencyMs: z.number().nonnegative(), quota: VoiceApiQuota.optional() }),
  z.object({ ok: z.literal(false), code: VoiceErrorCode, message: z.string(), quota: VoiceApiQuota.optional() })
])
export type VoiceTestApiResult = z.infer<typeof VoiceTestApiResult>

export const VoiceQuotaQueryRequest = z.object({
  preset: VoiceApiPreset,
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1).max(200),
  proxyMode: VoiceProxyMode.optional(),
  apiKey: z.string().max(1000).optional(),
  forceRefresh: z.boolean().optional()
})
export type VoiceQuotaQueryRequest = z.infer<typeof VoiceQuotaQueryRequest>

export const VoiceQuotaQueryResult = z.union([
  z.object({ ok: z.literal(true), quota: VoiceApiQuota }),
  z.object({
    ok: z.literal(false),
    code: z.enum(['unsupported', 'api-key-missing', 'auth-failed', 'network-error', 'invalid-url']),
    message: z.string()
  })
])
export type VoiceQuotaQueryResult = z.infer<typeof VoiceQuotaQueryResult>

export const VoiceCustomModelValidation = z.union([
  z.object({ ok: z.literal(true), dir: z.string(), modelFile: z.string(), tokensFile: z.string() }),
  z.object({ ok: z.literal(false), reason: z.enum(['canceled', 'missing-files', 'invalid-path']) })
])
export type VoiceCustomModelValidation = z.infer<typeof VoiceCustomModelValidation>

// Validate OpenAI-compatible STT base URLs before any network request leaves main.
export function validateVoiceBaseUrl(raw: string): { ok: true; url: string } | { ok: false; reason: 'invalid' | 'credentials' | 'query' } {
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, reason: 'invalid' }
  if (parsed.username || parsed.password) return { ok: false, reason: 'credentials' }
  if (parsed.search || parsed.hash) return { ok: false, reason: 'query' }
  return { ok: true, url: trimmed.replace(/\/+$/, '') }
}

// Resolve the concrete /audio/transcriptions URL from a user-provided base or full endpoint.
export function transcriptionEndpointUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (/\/audio\/transcriptions$/i.test(clean)) return clean
  return `${clean}/audio/transcriptions`
}

export function isKnownFreeVoiceModel(preset: VoiceApiPreset, model: string): boolean {
  const normalized = model.trim().toLowerCase()
  if (preset === 'siliconflow') return normalized === 'funaudiollm/sensevoicesmall'
  if (preset === 'groq') return normalized.startsWith('whisper-')
  return false
}

// Localhost, private LAN, and China domestic STT hosts should bypass overseas system proxies in
// 'auto' mode so large audio uploads do not detour abroad and time out.
export function shouldBypassVoiceProxy(baseUrl: string, proxyMode: VoiceProxyMode = 'auto'): boolean {
  if (proxyMode === 'direct') return true
  if (proxyMode === 'system') return false
  try {
    const host = new URL(baseUrl.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (!host) return false
    if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return true
    if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return true
    if (host.endsWith('.cn') || host.endsWith('.aliyuncs.com') || host.endsWith('.volces.com') || host.endsWith('.baidubce.com')) return true
    return false
  } catch {
    return false
  }
}
