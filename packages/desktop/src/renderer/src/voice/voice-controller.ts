import {
  SEGMENTATION_SILENCE_MS,
  VOICE_API_PRESET_INFO,
  type VoiceErrorCode,
  type VoiceFallbackEvent,
  type VoiceFreeCloudPreset,
  type VoiceFreeFallbackTarget,
  type VoiceTranscribeRequest,
  type VoiceTranscribeResult
} from '../../../shared/voice'
import type { AudioCaptureHandle } from './voice-capture'
import type { VoicePreferences } from './voice-preferences'
import { cleanTranscriptSegment, parseHotwords, segmentPeakRms, type HotwordRule } from './voice-text-merger'
import { VoiceVadSegmenter } from './voice-vad'
import { encodePcm16Wav, VOICE_SAMPLE_RATE } from './wav-encoder'

export type VoiceSessionPhase = 'idle' | 'preparing' | 'listening' | 'transcribing'

export type VoiceMeterSnapshot = {
  level: number
  speaking: boolean
}

export type VoiceSessionSnapshot = {
  phase: VoiceSessionPhase
  elapsedSec: number
  pendingSegments: number
  committedSegments: number
  interimText: string
  fallbackNotice: VoiceFallbackEvent | null
  missingFallbackPresets: VoiceFreeCloudPreset[]
  localFallbackReady: boolean | null
  errorCode: VoiceErrorCode | 'permission-denied' | 'no-microphone' | 'device-busy' | 'capture-failed' | null
  errorMessage: string | null
}

export type VoiceControllerDeps = {
  ensurePermission: () => Promise<{ granted: boolean; status: string }>
  startCapture: (options: { deviceId?: string; onFrame: (frame: Float32Array) => void; onEnded: () => void }) => Promise<AudioCaptureHandle>
  transcribe: (request: VoiceTranscribeRequest) => Promise<VoiceTranscribeResult>
  onTranscript: (text: string) => void
  onChange: (snapshot: VoiceSessionSnapshot) => void
}

const IDLE_METER: VoiceMeterSnapshot = { level: 0, speaking: false }

const INITIAL_SNAPSHOT: VoiceSessionSnapshot = {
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

const PREVIEW_INTERVAL_API_MS = 1400
const PREVIEW_INTERVAL_LOCAL_MS = 2200
const PREVIEW_TIMEOUT_MS = 8000
const PREVIEW_MIN_NEW_FRAMES = 12

function classifyCaptureError(error: unknown): { code: NonNullable<VoiceSessionSnapshot['errorCode']>; message: string } {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return { code: 'permission-denied', message }
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || message === 'microphone-unsupported') {
    return { code: 'no-microphone', message }
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return { code: 'device-busy', message }
  }
  return { code: 'capture-failed', message }
}

// Drives one microphone dictation session: captures audio, slices utterances via VAD,
// transcribes asynchronously while preserving strict utterance order, and frees hardware cleanly.
export class VoiceSessionController {
  private state: VoiceSessionSnapshot = { ...INITIAL_SNAPSHOT }
  private meter: VoiceMeterSnapshot = IDLE_METER
  private readonly meterListeners = new Set<() => void>()
  private capture: AudioCaptureHandle | null = null
  private vad: VoiceVadSegmenter | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private previewTimer: ReturnType<typeof setInterval> | null = null
  private previewInflight = false
  private lastPreviewUtteranceId = -1
  private lastPreviewFrames = 0
  private startedAt = 0
  private sessionId = 0
  private activePrefs: VoicePreferences | null = null
  private activeHotwords: HotwordRule[] = []
  private sessionFallbackTarget: VoiceFreeFallbackTarget | null = null

  // Ordered commit queue: segments transcribe concurrently/serially, always commit strictly by seq.
  private nextSeq = 0
  private nextCommitSeq = 0
  private readonly readyResults = new Map<number, string>()
  private inflight = 0
  private stopping = false
  private lastLevelEmit = 0

  constructor(private readonly deps: VoiceControllerDeps) {}

  snapshot(): VoiceSessionSnapshot {
    return this.state
  }

  meterSnapshot = (): VoiceMeterSnapshot => this.meter

  subscribeMeter = (listener: () => void): (() => void) => {
    this.meterListeners.add(listener)
    return () => {
      this.meterListeners.delete(listener)
    }
  }

  async start(prefs: VoicePreferences): Promise<boolean> {
    if (this.state.phase !== 'idle') return false
    const sid = ++this.sessionId
    this.activePrefs = prefs
    this.activeHotwords = parseHotwords(prefs.hotwords)
    this.sessionFallbackTarget = null
    this.nextSeq = 0
    this.nextCommitSeq = 0
    this.readyResults.clear()
    this.inflight = 0
    this.stopping = false
    this.previewInflight = false
    this.lastPreviewUtteranceId = -1
    this.lastPreviewFrames = 0

    this.emit({
      ...INITIAL_SNAPSHOT,
      phase: 'preparing'
    })

    const perm = await this.deps.ensurePermission()
    if (sid !== this.sessionId) return false
    if (!perm.granted) {
      this.emit({ ...INITIAL_SNAPSHOT, errorCode: 'permission-denied', errorMessage: perm.status })
      return false
    }

    const vad = new VoiceVadSegmenter({
      silenceMs: SEGMENTATION_SILENCE_MS[prefs.segmentation],
      autoStopMs: prefs.autoStopSeconds * 1000
    })
    this.vad = vad

    try {
      const handle = await this.deps.startCapture({
        deviceId: prefs.deviceId || undefined,
        onFrame: (frame) => this.handleFrame(sid, frame),
        onEnded: () => {
          if (sid === this.sessionId) void this.stop()
        }
      })
      if (sid !== this.sessionId) {
        await handle.stop()
        return false
      }
      this.capture = handle
      this.startedAt = Date.now()
      this.timer = setInterval(() => {
        if (sid !== this.sessionId || this.state.phase !== 'listening') return
        const elapsedSec = Math.floor((Date.now() - this.startedAt) / 1000)
        if (elapsedSec !== this.state.elapsedSec) {
          this.emit({ ...this.state, elapsedSec })
        }
      }, 250)
      if (prefs.livePreview || prefs.apiLivePreview) {
        const intervalMs = prefs.engine === 'local' ? PREVIEW_INTERVAL_LOCAL_MS : PREVIEW_INTERVAL_API_MS
        this.previewTimer = setInterval(() => {
          this.maybeRunPreview(sid)
        }, intervalMs)
      }
      this.emitMeter(IDLE_METER)
      this.emit({ ...this.state, phase: 'listening', elapsedSec: 0 })
      return true
    } catch (error) {
      if (sid !== this.sessionId) return false
      this.vad = null
      this.emitMeter(IDLE_METER)
      const classified = classifyCaptureError(error)
      this.emit({ ...INITIAL_SNAPSHOT, errorCode: classified.code, errorMessage: classified.message })
      return false
    }
  }

  // Stops microphone capture and flushes the final spoken utterance cleanly.
  async stop(): Promise<void> {
    if (this.state.phase === 'idle' || this.stopping) return
    // Stopping before capture finishes opening must invalidate sessionId so pending permission or
    // getUserMedia calls cannot subsequently open the microphone.
    if (this.state.phase === 'preparing') {
      await this.cancel()
      return
    }
    const sid = this.sessionId
    this.stopping = true
    this.clearTimer()
    this.emitMeter(IDLE_METER)
    const handle = this.capture
    this.capture = null
    if (handle) await handle.stop().catch(() => {})

    const tail = this.vad?.flush() ?? null
    this.vad = null
    if (tail && sid === this.sessionId) {
      this.dispatchSegment(sid, tail)
    }

    if (sid !== this.sessionId) return
    if (this.inflight > 0) {
      this.emit({ ...this.state, phase: 'transcribing', interimText: '' })
    } else {
      this.finishSession(sid)
    }
  }

  // Aborts recording immediately without committing in-flight or trailing utterances (Esc key).
  async cancel(): Promise<void> {
    this.sessionId++
    this.stopping = false
    this.sessionFallbackTarget = null
    this.clearTimer()
    this.vad = null
    this.readyResults.clear()
    this.inflight = 0
    this.emitMeter(IDLE_METER)
    const handle = this.capture
    this.capture = null
    if (handle) await handle.stop().catch(() => {})
    this.emit({ ...INITIAL_SNAPSHOT })
  }

  clearError(): void {
    if (this.state.errorCode || this.state.errorMessage || this.state.fallbackNotice) {
      this.emit({
        ...this.state,
        fallbackNotice: null,
        missingFallbackPresets: [],
        localFallbackReady: null,
        errorCode: null,
        errorMessage: null
      })
    }
  }

  private handleFrame(sid: number, frame: Float32Array): void {
    if (sid !== this.sessionId || !this.vad || this.stopping) return
    const step = this.vad.push(frame)
    if (step.segment) {
      if (this.state.interimText) {
        this.emit({ ...this.state, interimText: '' })
      }
      this.dispatchSegment(sid, step.segment)
    }
    if (step.autoStop) {
      void this.stop()
      return
    }
    const now = Date.now()
    if (step.speaking !== this.meter.speaking || now - this.lastLevelEmit >= 60) {
      this.lastLevelEmit = now
      this.emitMeter({ speaking: step.speaking, level: step.level })
    }
  }

  private buildRequest(
    prefs: VoicePreferences,
    samples: Float32Array,
    options?: { timeoutMs?: number; allowFallback?: boolean }
  ): VoiceTranscribeRequest {
    const wavBytes = encodePcm16Wav(samples, VOICE_SAMPLE_RATE)
    const fallback = this.sessionFallbackTarget
    if (fallback === 'local') {
      return {
        wavBytes,
        engine: 'local',
        language: prefs.language,
        ...(prefs.customModelDir ? { customModelDir: prefs.customModelDir } : {}),
        ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
      }
    }
    if (fallback === 'siliconflow' || fallback === 'groq') {
      const info = VOICE_API_PRESET_INFO[fallback]
      return {
        wavBytes,
        engine: 'openai-compatible',
        language: prefs.language,
        ...(prefs.customModelDir ? { customModelDir: prefs.customModelDir } : {}),
        api: {
          preset: fallback,
          baseUrl: info.baseUrl,
          model: info.model,
          proxyMode: 'auto',
          autoFallback: options?.allowFallback ?? false
        },
        ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
      }
    }
    return {
      wavBytes,
      engine: prefs.engine,
      language: prefs.language,
      ...(prefs.customModelDir ? { customModelDir: prefs.customModelDir } : {}),
      ...(prefs.engine === 'openai-compatible' ? {
        api: {
          preset: prefs.apiPreset,
          baseUrl: prefs.apiBaseUrl,
          model: prefs.apiModel,
          proxyMode: prefs.apiProxyMode,
          autoFallback: options?.allowFallback ?? prefs.autoFallbackFree
        }
      } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    }
  }

  private maybeRunPreview(sid: number): void {
    const prefs = this.activePrefs
    if (!prefs || sid !== this.sessionId || this.stopping || this.previewInflight || !this.vad) return
    const effectiveEngine = this.sessionFallbackTarget === 'local' ? 'local' : this.sessionFallbackTarget ? 'openai-compatible' : prefs.engine
    const previewEnabled = effectiveEngine === 'local' ? prefs.livePreview : prefs.apiLivePreview
    if (!previewEnabled) return
    // Avoid competing with finalized local CPU jobs while one is already decoding.
    if (effectiveEngine === 'local' && this.inflight > 0) return
    const peek = this.vad.peekSpeech()
    if (!peek) return
    if (peek.utteranceId === this.lastPreviewUtteranceId && peek.frameCount - this.lastPreviewFrames < PREVIEW_MIN_NEW_FRAMES) {
      return
    }
    this.previewInflight = true
    this.lastPreviewUtteranceId = peek.utteranceId
    this.lastPreviewFrames = peek.frameCount
    const peakRms = segmentPeakRms(peek.samples)
    const request = this.buildRequest(prefs, peek.samples, { timeoutMs: PREVIEW_TIMEOUT_MS, allowFallback: false })
    void this.deps.transcribe(request).then((result) => {
      if (sid !== this.sessionId) return
      this.previewInflight = false
      if (!result.ok || this.stopping || !this.vad || this.vad.utteranceId() !== peek.utteranceId) return
      const cleaned = cleanTranscriptSegment(result.text, {
        filterHallucinations: prefs.filterHallucinations,
        hotwords: this.activeHotwords,
        peakRms
      })
      if (cleaned && cleaned !== this.state.interimText) {
        this.emit({ ...this.state, interimText: cleaned })
      }
    }).catch(() => {
      if (sid === this.sessionId) this.previewInflight = false
    })
  }

  private dispatchSegment(sid: number, samples: Float32Array): void {
    const prefs = this.activePrefs
    if (!prefs) return
    const seq = this.nextSeq++
    this.inflight++
    this.emit({ ...this.state, pendingSegments: this.inflight })

    const peakRms = segmentPeakRms(samples)
    const request = this.buildRequest(prefs, samples, { allowFallback: prefs.autoFallbackFree })

    void this.deps.transcribe(request).then((result) => {
      if (sid !== this.sessionId) return
      this.inflight = Math.max(0, this.inflight - 1)
      if (!result.ok) {
        // Keep queue unblocked for any subsequent segments, and surface the error clearly.
        this.readyResults.set(seq, '')
        this.drainReady(sid)
        this.emit({
          ...this.state,
          pendingSegments: this.inflight,
          missingFallbackPresets: result.missingFallbackPresets ?? [],
          localFallbackReady: result.localFallbackReady ?? null,
          errorCode: result.code,
          errorMessage: result.message
        })
        if (
          !this.stopping &&
          (result.code === 'not-installed' || result.code === 'api-key-missing' || result.code === 'auth-failed' || result.code === 'quota-exhausted')
        ) {
          void this.stop()
          return
        }
      } else {
        if (result.fallback) {
          this.sessionFallbackTarget = result.fallback.to
          this.state = { ...this.state, fallbackNotice: result.fallback }
        }
        const cleaned = cleanTranscriptSegment(result.text, {
          filterHallucinations: prefs.filterHallucinations,
          hotwords: this.activeHotwords,
          peakRms
        })
        this.readyResults.set(seq, cleaned)
        this.drainReady(sid)
      }

      if (this.stopping && this.inflight === 0) {
        this.finishSession(sid)
      } else {
        this.emit({ ...this.state, pendingSegments: this.inflight })
      }
    })
  }

  private drainReady(sid: number): void {
    while (this.readyResults.has(this.nextCommitSeq)) {
      if (sid !== this.sessionId) return
      const text = this.readyResults.get(this.nextCommitSeq) ?? ''
      this.readyResults.delete(this.nextCommitSeq)
      this.nextCommitSeq++
      if (text) {
        this.state = { ...this.state, committedSegments: this.state.committedSegments + 1 }
        this.deps.onTranscript(text)
      }
    }
  }

  private finishSession(sid: number): void {
    if (sid !== this.sessionId) return
    this.stopping = false
    this.sessionFallbackTarget = null
    this.clearTimer()
    this.emit({
      ...INITIAL_SNAPSHOT,
      committedSegments: this.state.committedSegments,
      fallbackNotice: this.state.fallbackNotice,
      missingFallbackPresets: this.state.missingFallbackPresets,
      localFallbackReady: this.state.localFallbackReady,
      errorCode: this.state.errorCode,
      errorMessage: this.state.errorMessage
    })
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.previewTimer !== null) {
      clearInterval(this.previewTimer)
      this.previewTimer = null
    }
    this.previewInflight = false
  }

  private emitMeter(next: VoiceMeterSnapshot): void {
    if (next.level === this.meter.level && next.speaking === this.meter.speaking) return
    this.meter = next
    for (const listener of this.meterListeners) listener()
  }

  private emit(next: VoiceSessionSnapshot): void {
    this.state = next
    this.deps.onChange(next)
  }
}
