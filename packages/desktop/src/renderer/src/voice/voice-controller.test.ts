import { describe, expect, it, vi } from 'vitest'
import type { VoiceTranscribeResult } from '../../../shared/voice'
import { DEFAULT_VOICE_PREFERENCES } from './voice-preferences'
import { VoiceSessionController } from './voice-controller'
import { VAD_FRAME_SAMPLES } from './voice-vad'

function tone(amp: number): Float32Array {
  const frame = new Float32Array(VAD_FRAME_SAMPLES)
  for (let i = 0; i < frame.length; i++) frame[i] = Math.sin((i / frame.length) * Math.PI * 16) * amp
  return frame
}

describe('VoiceSessionController', () => {
  it('commits out-of-order segment responses strictly in spoken sequence', async () => {
    const capture: { push?: (frame: Float32Array) => void } = {}
    const resolvers: Array<(res: VoiceTranscribeResult) => void> = []
    const committed: string[] = []
    const stopSpy = vi.fn(async () => {})

    const controller = new VoiceSessionController({
      ensurePermission: async () => ({ granted: true, status: 'granted' }),
      startCapture: async ({ onFrame }) => {
        capture.push = onFrame
        return { stop: stopSpy }
      },
      transcribe: () => new Promise<VoiceTranscribeResult>((resolve) => { resolvers.push(resolve) }),
      onTranscript: (text) => committed.push(text),
      onChange: () => {}
    })

    const started = await controller.start({ ...DEFAULT_VOICE_PREFERENCES, segmentation: 'tight', autoStopSeconds: 0 })
    expect(started).toBe(true)

    const quiet = tone(0.001)
    const speech = tone(0.15)
    // Calibrate + sentence 1 + pause (600 ms -> ~19 frames)
    for (let i = 0; i < 6; i++) capture.push?.(quiet)
    for (let i = 0; i < 10; i++) capture.push?.(speech)
    for (let i = 0; i < 20; i++) capture.push?.(quiet)
    // Sentence 2 + pause
    for (let i = 0; i < 10; i++) capture.push?.(speech)
    for (let i = 0; i < 20; i++) capture.push?.(quiet)

    expect(resolvers.length).toBe(2)
    // Resolve sentence 2 BEFORE sentence 1.
    resolvers[1]?.({ ok: true, text: '第二句。', durationMs: 50 })
    await Promise.resolve()
    expect(committed).toEqual([])

    resolvers[0]?.({ ok: true, text: '<|zh|><|withitn|>第一句，', durationMs: 120 })
    await Promise.resolve()
    expect(committed).toEqual(['第一句，', '第二句。'])

    await controller.stop()
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(controller.snapshot().phase).toBe('idle')
  })

  it('aborts pending transcriptions on cancel without committing them', async () => {
    const capture: { push?: (frame: Float32Array) => void } = {}
    const pending: { resolve?: (res: VoiceTranscribeResult) => void } = {}
    const committed: string[] = []

    const controller = new VoiceSessionController({
      ensurePermission: async () => ({ granted: true, status: 'granted' }),
      startCapture: async ({ onFrame }) => {
        capture.push = onFrame
        return { stop: async () => {} }
      },
      transcribe: () => new Promise<VoiceTranscribeResult>((resolve) => { pending.resolve = resolve }),
      onTranscript: (text) => committed.push(text),
      onChange: () => {}
    })

    await controller.start({ ...DEFAULT_VOICE_PREFERENCES, segmentation: 'tight', autoStopSeconds: 0 })
    for (let i = 0; i < 6; i++) capture.push?.(tone(0.001))
    for (let i = 0; i < 10; i++) capture.push?.(tone(0.15))
    for (let i = 0; i < 20; i++) capture.push?.(tone(0.001))

    await controller.cancel()
    pending.resolve?.({ ok: true, text: '不该被写入', durationMs: 40 })
    await Promise.resolve()
    expect(committed).toEqual([])
    expect(controller.snapshot().phase).toBe('idle')
  })

  it('surfaces denied microphone permission without starting capture', async () => {
    const startCapture = vi.fn()
    const controller = new VoiceSessionController({
      ensurePermission: async () => ({ granted: false, status: 'denied' }),
      startCapture,
      transcribe: vi.fn(),
      onTranscript: vi.fn(),
      onChange: () => {}
    })

    expect(await controller.start(DEFAULT_VOICE_PREFERENCES)).toBe(false)
    expect(startCapture).not.toHaveBeenCalled()
    expect(controller.snapshot().errorCode).toBe('permission-denied')
  })

  it('updates live interim preview while speaking and clears it once the sentence finalizes', async () => {
    vi.useFakeTimers()
    try {
      const capture: { push?: (frame: Float32Array) => void } = {}
      const committed: string[] = []
      let calls = 0

      const controller = new VoiceSessionController({
        ensurePermission: async () => ({ granted: true, status: 'granted' }),
        startCapture: async ({ onFrame }) => {
          capture.push = onFrame
          return { stop: async () => {} }
        },
        transcribe: async (req) => {
          calls++
          if (req.timeoutMs === 8000) {
            return { ok: true, text: '正在说的话', durationMs: 40 }
          }
          return { ok: true, text: '正在说的话，已完成断句。', durationMs: 60 }
        },
        onTranscript: (text) => committed.push(text),
        onChange: () => {}
      })

      await controller.start({
        ...DEFAULT_VOICE_PREFERENCES,
        engine: 'openai-compatible',
        apiLivePreview: true,
        segmentation: 'tight',
        autoStopSeconds: 0
      })

      for (let i = 0; i < 6; i++) capture.push?.(tone(0.001))
      for (let i = 0; i < 20; i++) capture.push?.(tone(0.15))

      await vi.advanceTimersByTimeAsync(1500)
      expect(controller.snapshot().interimText).toBe('正在说的话')
      expect(committed).toEqual([])

      // Pause to finalize sentence: interim preview clears immediately and final text commits.
      for (let i = 0; i < 20; i++) capture.push?.(tone(0.001))
      await Promise.resolve()
      await Promise.resolve()
      expect(controller.snapshot().interimText).toBe('')
      expect(committed).toEqual(['正在说的话，已完成断句。'])
      expect(calls).toBe(2)

      await controller.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips live preview requests in API mode by default when apiLivePreview is false', async () => {
    vi.useFakeTimers()
    try {
      const capture: { push?: (frame: Float32Array) => void } = {}
      const transcribe = vi.fn(async () => ({ ok: true as const, text: 'hello', durationMs: 20 }))
      const controller = new VoiceSessionController({
        ensurePermission: async () => ({ granted: true, status: 'granted' }),
        startCapture: async ({ onFrame }) => {
          capture.push = onFrame
          return { stop: async () => {} }
        },
        transcribe,
        onTranscript: () => {},
        onChange: () => {}
      })

      await controller.start({
        ...DEFAULT_VOICE_PREFERENCES,
        engine: 'openai-compatible',
        segmentation: 'tight',
        autoStopSeconds: 0
      })
      for (let i = 0; i < 6; i++) capture.push?.(tone(0.001))
      for (let i = 0; i < 20; i++) capture.push?.(tone(0.15))
      await vi.advanceTimersByTimeAsync(5000)
      expect(transcribe).not.toHaveBeenCalled()
      await controller.cancel()
    } finally {
      vi.useRealTimers()
    }
  })

  it('finishes cleanly instead of sticking in transcribing when final segment fails auth after stop', async () => {
    const capture: { push?: (frame: Float32Array) => void } = {}
    const pending: { resolve?: (res: VoiceTranscribeResult) => void } = {}
    const controller = new VoiceSessionController({
      ensurePermission: async () => ({ granted: true, status: 'granted' }),
      startCapture: async ({ onFrame }) => {
        capture.push = onFrame
        return { stop: async () => {} }
      },
      transcribe: () => new Promise<VoiceTranscribeResult>((resolve) => { pending.resolve = resolve }),
      onTranscript: () => {},
      onChange: () => {}
    })

    await controller.start({ ...DEFAULT_VOICE_PREFERENCES, livePreview: false, autoStopSeconds: 0 })
    for (let i = 0; i < 6; i++) capture.push?.(tone(0.001))
    for (let i = 0; i < 12; i++) capture.push?.(tone(0.15))

    await controller.stop()
    expect(controller.snapshot().phase).toBe('transcribing')

    pending.resolve?.({ ok: false, code: 'auth-failed', message: 'Invalid API key' })
    await Promise.resolve()
    await Promise.resolve()

    expect(controller.snapshot().phase).toBe('idle')
    expect(controller.snapshot().errorCode).toBe('auth-failed')
  })

  it('never opens the microphone if stop is called while preparing permission or capture', async () => {
    let resolvePermission!: (res: { granted: boolean; status: string }) => void
    const startCapture = vi.fn(async () => ({ stop: vi.fn(async () => {}) }))
    const controller = new VoiceSessionController({
      ensurePermission: () => new Promise((resolve) => { resolvePermission = resolve }),
      startCapture,
      transcribe: vi.fn(),
      onTranscript: vi.fn(),
      onChange: () => {}
    })

    const starting = controller.start(DEFAULT_VOICE_PREFERENCES)
    expect(controller.snapshot().phase).toBe('preparing')
    await controller.stop()
    expect(controller.snapshot().phase).toBe('idle')

    resolvePermission({ granted: true, status: 'granted' })
    expect(await starting).toBe(false)
    expect(startCapture).not.toHaveBeenCalled()
    expect(controller.snapshot().phase).toBe('idle')

    // Also verify stop during startCapture immediately stops the newly created handle.
    let resolveCapture!: (handle: { stop: () => Promise<void> }) => void
    const stopHandle = vi.fn(async () => {})
    const controller2 = new VoiceSessionController({
      ensurePermission: async () => ({ granted: true, status: 'granted' }),
      startCapture: () => new Promise((resolve) => { resolveCapture = resolve }),
      transcribe: vi.fn(),
      onTranscript: vi.fn(),
      onChange: () => {}
    })
    const starting2 = controller2.start(DEFAULT_VOICE_PREFERENCES)
    await Promise.resolve()
    await controller2.stop()
    resolveCapture({ stop: stopHandle })
    expect(await starting2).toBe(false)
    expect(stopHandle).toHaveBeenCalledTimes(1)
  })

  it('publishes 60ms volume meter updates only to meter subscribers without re-emitting session state', async () => {
    const capture: { push?: (frame: Float32Array) => void } = {}
    const onChange = vi.fn()
    const onMeter = vi.fn()
    const controller = new VoiceSessionController({
      ensurePermission: async () => ({ granted: true, status: 'granted' }),
      startCapture: async ({ onFrame }) => {
        capture.push = onFrame
        return { stop: async () => {} }
      },
      transcribe: vi.fn(),
      onTranscript: vi.fn(),
      onChange
    })
    const unsub = controller.subscribeMeter(onMeter)
    await controller.start({ ...DEFAULT_VOICE_PREFERENCES, livePreview: false, autoStopSeconds: 0 })
    const changesAfterStart = onChange.mock.calls.length

    for (let i = 0; i < 6; i++) capture.push?.(tone(0.001))
    for (let i = 0; i < 8; i++) capture.push?.(tone(0.15))

    expect(onChange.mock.calls.length).toBe(changesAfterStart)
    expect(onMeter).toHaveBeenCalled()
    expect(controller.meterSnapshot().speaking).toBe(true)
    unsub()
    await controller.cancel()
  })

  it('sticks to the working free fallback target for subsequent utterances and exposes fallback notices', async () => {
    const capture: { push?: (frame: Float32Array) => void } = {}
    const seenPresets: string[] = []
    const committed: string[] = []

    const controller = new VoiceSessionController({
      ensurePermission: async () => ({ granted: true, status: 'granted' }),
      startCapture: async ({ onFrame }) => {
        capture.push = onFrame
        return { stop: async () => {} }
      },
      transcribe: async (req) => {
        seenPresets.push(req.api?.preset ?? req.engine)
        if (seenPresets.length === 1) {
          return {
            ok: true,
            text: '第一句切换成功。',
            durationMs: 50,
            fallback: { from: 'siliconflow', to: 'groq', reason: 'quota-exhausted' }
          }
        }
        return { ok: true, text: '第二句直走备用。', durationMs: 40 }
      },
      onTranscript: (text) => committed.push(text),
      onChange: () => {}
    })

    await controller.start({
      ...DEFAULT_VOICE_PREFERENCES,
      engine: 'openai-compatible',
      apiPreset: 'siliconflow',
      livePreview: false,
      segmentation: 'tight',
      autoStopSeconds: 0
    })

    for (let i = 0; i < 6; i++) capture.push?.(tone(0.001))
    for (let i = 0; i < 10; i++) capture.push?.(tone(0.15))
    for (let i = 0; i < 20; i++) capture.push?.(tone(0.001))
    await Promise.resolve()
    await Promise.resolve()

    expect(controller.snapshot().fallbackNotice).toEqual({
      from: 'siliconflow',
      to: 'groq',
      reason: 'quota-exhausted'
    })

    for (let i = 0; i < 10; i++) capture.push?.(tone(0.15))
    for (let i = 0; i < 20; i++) capture.push?.(tone(0.001))
    await Promise.resolve()
    await Promise.resolve()

    expect(seenPresets).toEqual(['siliconflow', 'groq'])
    expect(committed).toEqual(['第一句切换成功。', '第二句直走备用。'])
    await controller.stop()
    // Fallback notice stays visible after stop so user still sees why provider switched.
    expect(controller.snapshot().fallbackNotice?.to).toBe('groq')
  })
})
