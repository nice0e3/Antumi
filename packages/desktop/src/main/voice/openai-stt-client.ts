import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import {
  VOICE_API_PRESET_INFO,
  isKnownFreeVoiceModel,
  transcriptionEndpointUrl,
  validateVoiceBaseUrl,
  type VoiceApiPreset,
  type VoiceApiQuota,
  type VoiceLanguage,
  type VoiceTestApiResult,
  type VoiceTranscribeResult
} from '../../shared/voice'

export type VoiceFetch = (input: string, init?: RequestInit) => Promise<Response>

const DEFAULT_TIMEOUT_MS = 45_000
const TEST_TIMEOUT_MS = 15_000

const TranscriptionJson = z.object({ text: z.string() })

const QUOTA_DETAIL_RE = /insufficient|balance|quota|credit|exhausted|daily\s+limit|audio\s+seconds|余额不足|额度不足|额度已用尽/i

function parseNonNegInt(raw: string | null): number | undefined {
  if (!raw) return undefined
  const num = Number.parseInt(raw.trim(), 10)
  return Number.isFinite(num) && num >= 0 ? num : undefined
}

function parsePosInt(raw: string | null): number | undefined {
  const num = parseNonNegInt(raw)
  return num !== undefined && num > 0 ? num : undefined
}

export function extractRateLimitQuota(
  headers: Headers,
  preset: VoiceApiPreset,
  model: string,
  exhaustedHint = false
): VoiceApiQuota | undefined {
  const remainingRequests = parseNonNegInt(headers.get('x-ratelimit-remaining-requests'))
  const limitRequests = parsePosInt(headers.get('x-ratelimit-limit-requests'))
  const remainingAudioSeconds = parseNonNegInt(headers.get('x-ratelimit-remaining-audio-seconds'))
  const limitAudioSeconds = parsePosInt(headers.get('x-ratelimit-limit-audio-seconds'))
  const retryAfterSec = parseNonNegInt(headers.get('retry-after'))
  const hasAnyHeader =
    remainingRequests !== undefined ||
    limitRequests !== undefined ||
    remainingAudioSeconds !== undefined ||
    limitAudioSeconds !== undefined ||
    retryAfterSec !== undefined
  if (!hasAnyHeader && !exhaustedHint) return undefined

  const exhausted =
    exhaustedHint ||
    remainingRequests === 0 ||
    remainingAudioSeconds === 0

  return {
    preset,
    model: model.trim(),
    freeModel: isKnownFreeVoiceModel(preset, model),
    ...(remainingRequests !== undefined ? { remainingRequests } : {}),
    ...(limitRequests !== undefined ? { limitRequests } : {}),
    ...(remainingAudioSeconds !== undefined ? { remainingAudioSeconds } : {}),
    ...(limitAudioSeconds !== undefined ? { limitAudioSeconds } : {}),
    ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
    exhausted,
    checkedAt: Date.now()
  }
}

// Builds a single contiguous multipart/form-data Uint8Array so fetch sends a known fixed
// payload length without chunked FormData streaming stalls across proxies.
export function buildMultipartWavBody(fields: readonly [string, string][], wavBytes: Uint8Array): { contentType: string; body: Uint8Array<ArrayBuffer> } {
  const boundary = `----AntumiVoice${randomBytes(12).toString('hex')}`
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  for (const [name, value] of fields) {
    parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`))
  parts.push(wavBytes)
  parts.push(encoder.encode(`\r\n--${boundary}--\r\n`))

  let total = 0
  for (const part of parts) total += part.byteLength
  const body = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const part of parts) {
    body.set(part, offset)
    offset += part.byteLength
  }
  return { contentType: `multipart/form-data; boundary=${boundary}`, body }
}

export type OpenAiTranscribeOptions = {
  preset: VoiceApiPreset
  baseUrl: string
  model: string
  apiKey: string | null
  language: VoiceLanguage
  wavBytes: Uint8Array
  fetchImpl: VoiceFetch
  timeoutMs?: number
}

// Encodes a short 16kHz 16-bit mono silent WAV solely for endpoint & credential probes.
export function buildSilentTestWav(durationMs = 400): Uint8Array<ArrayBuffer> {
  const sampleRate = 16_000
  const samples = Math.max(160, Math.round((sampleRate * durationMs) / 1000))
  const dataBytes = samples * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, dataBytes, true)
  return new Uint8Array(buffer)
}

function mapLanguageCode(language: VoiceLanguage): string | null {
  if (language === 'auto') return null
  if (language === 'yue') return 'zh'
  return language
}

function extractErrorDetail(body: string): string {
  const trimmed = body.trim()
  if (!trimmed) return ''
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === 'object' && parsed !== null) {
      if ('error' in parsed && typeof parsed.error === 'object' && parsed.error !== null && 'message' in parsed.error && typeof parsed.error.message === 'string') {
        return parsed.error.message.slice(0, 240)
      }
      if ('message' in parsed && typeof parsed.message === 'string') return parsed.message.slice(0, 240)
    }
  } catch {
    // Fall back to plain body text.
  }
  return trimmed.slice(0, 240)
}

export async function transcribeWithOpenAiApi(options: OpenAiTranscribeOptions): Promise<VoiceTranscribeResult> {
  const checkedUrl = validateVoiceBaseUrl(options.baseUrl)
  if (!checkedUrl.ok) {
    return { ok: false, code: 'invalid-url', message: `Invalid STT endpoint URL (${checkedUrl.reason})` }
  }
  const key = options.apiKey?.trim() || null
  if (VOICE_API_PRESET_INFO[options.preset].requiresKey && !key) {
    return { ok: false, code: 'api-key-missing', message: 'API key is not configured for this voice provider' }
  }

  const endpoint = transcriptionEndpointUrl(checkedUrl.url)
  const fields: [string, string][] = [
    ['model', options.model.trim()],
    ['response_format', 'json']
  ]
  const lang = mapLanguageCode(options.language)
  if (lang) fields.push(['language', lang])
  const { contentType, body: payload } = buildMultipartWavBody(fields, options.wavBytes)

  // Do not set Content-Length manually: Chromium/Electron net.fetch forbids it (ERR_INVALID_ARGUMENT),
  // while passing a contiguous Uint8Array body already emits an exact fixed Content-Length automatically.
  const headers: Record<string, string> = {
    'Content-Type': contentType
  }
  if (key) headers.Authorization = `Bearer ${key}`

  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const response = await options.fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: payload,
      signal: controller.signal
    })
    const body = await response.text()
    const headerQuota = extractRateLimitQuota(response.headers, options.preset, options.model)
    if (!response.ok) {
      const detail = extractErrorDetail(body) || `HTTP ${response.status}`
      const looksQuotaExhausted = response.status === 402 || QUOTA_DETAIL_RE.test(detail)
      const errorQuota = extractRateLimitQuota(response.headers, options.preset, options.model, looksQuotaExhausted)
      if (response.status === 402 || (looksQuotaExhausted && (response.status === 400 || response.status === 403 || response.status === 429))) {
        return { ok: false, code: 'quota-exhausted', message: detail, ...(errorQuota ? { quota: errorQuota } : {}) }
      }
      if (response.status === 401 || response.status === 403) return { ok: false, code: 'auth-failed', message: detail }
      if (response.status === 429) {
        const exhausted = errorQuota?.exhausted ?? false
        return {
          ok: false,
          code: exhausted ? 'quota-exhausted' : 'rate-limited',
          message: detail,
          ...(errorQuota ? { quota: errorQuota } : {})
        }
      }
      return { ok: false, code: 'network-error', message: `HTTP ${response.status}: ${detail}` }
    }
    const respContentType = response.headers.get('content-type') ?? ''
    if (respContentType.includes('text/plain')) {
      return { ok: true, text: body.trim(), durationMs: Date.now() - startedAt, ...(headerQuota ? { quota: headerQuota } : {}) }
    }
    try {
      const parsed = TranscriptionJson.safeParse(JSON.parse(body))
      if (parsed.success) {
        return {
          ok: true,
          text: parsed.data.text.trim(),
          durationMs: Date.now() - startedAt,
          ...(headerQuota ? { quota: headerQuota } : {})
        }
      }
    } catch {
      // Some local OpenAI-compatible servers return plain text without setting text/plain.
      const plain = body.trim()
      if (plain && !plain.startsWith('{') && !plain.startsWith('<')) {
        return { ok: true, text: plain, durationMs: Date.now() - startedAt, ...(headerQuota ? { quota: headerQuota } : {}) }
      }
    }
    return { ok: false, code: 'invalid-response', message: 'STT endpoint returned an unexpected payload' }
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, code: 'timeout', message: 'STT request timed out' }
    }
    return { ok: false, code: 'network-error', message: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
  }
}

export async function testOpenAiSttConnection(options: Omit<OpenAiTranscribeOptions, 'wavBytes' | 'language'>): Promise<VoiceTestApiResult> {
  const result = await transcribeWithOpenAiApi({
    ...options,
    language: 'auto',
    wavBytes: buildSilentTestWav(400),
    timeoutMs: options.timeoutMs ?? TEST_TIMEOUT_MS
  })
  return result.ok
    ? { ok: true, latencyMs: result.durationMs, ...(result.quota ? { quota: result.quota } : {}) }
    : { ok: false, code: result.code, message: result.message, ...(result.quota ? { quota: result.quota } : {}) }
}
