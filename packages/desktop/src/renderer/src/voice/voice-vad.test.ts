import { describe, expect, it } from 'vitest'
import { VAD_FRAME_SAMPLES, VoiceVadSegmenter } from './voice-vad'

function toneFrame(amplitude: number): Float32Array {
  const frame = new Float32Array(VAD_FRAME_SAMPLES)
  for (let i = 0; i < frame.length; i++) {
    frame[i] = Math.sin((i / frame.length) * Math.PI * 16) * amplitude
  }
  return frame
}

describe('VoiceVadSegmenter', () => {
  it('commits a sentence after configured pause while keeping pre-roll audio and staying active', () => {
    const vad = new VoiceVadSegmenter({ silenceMs: 640, autoStopMs: 15_000, calibrationMs: 96, preRollMs: 128, minSpeechMs: 128 })
    const quiet = toneFrame(0.002)
    const speech = toneFrame(0.12)

    // 4 quiet frames (calibration + pre-roll)
    for (let i = 0; i < 4; i++) expect(vad.push(quiet).segment).toBeNull()
    // 10 speech frames (~320 ms)
    for (let i = 0; i < 10; i++) {
      const step = vad.push(speech)
      expect(step.speaking).toBe(true)
      expect(step.segment).toBeNull()
    }
    // 19 quiet frames (~608 ms): still waiting
    for (let i = 0; i < 19; i++) expect(vad.push(quiet).segment).toBeNull()
    // 20th quiet frame (640 ms): natural sentence boundary!
    const committed = vad.push(quiet)
    expect(committed.segment).not.toBeNull()
    expect(committed.speaking).toBe(false)
    // Pre-roll + speech + short tail should exceed raw speech length.
    expect((committed.segment?.length ?? 0)).toBeGreaterThan(10 * VAD_FRAME_SAMPLES)
  })

  it('ignores brief clicks/keystrokes shorter than minSpeechMs', () => {
    const vad = new VoiceVadSegmenter({ silenceMs: 320, autoStopMs: 0, calibrationMs: 64, minSpeechMs: 192 })
    const quiet = toneFrame(0.001)
    const click = toneFrame(0.18)

    for (let i = 0; i < 4; i++) vad.push(quiet)
    for (let i = 0; i < 2; i++) vad.push(click) // only 64 ms
    let emitted = false
    for (let i = 0; i < 15; i++) {
      if (vad.push(quiet).segment) emitted = true
    }
    expect(emitted).toBe(false)
  })

  it('splits continuous speech at the quietest trailing trough when hitting maxSegmentMs', () => {
    const vad = new VoiceVadSegmenter({ silenceMs: 960, autoStopMs: 0, maxSegmentMs: 1280, calibrationMs: 0, preRollMs: 64, minSpeechMs: 128 })
    const loud = toneFrame(0.15)
    const dip = toneFrame(0.03)

    let emitted: Float32Array | null = null
    for (let i = 0; i < 45; i++) {
      // Place a breath dip at frame 30 (well inside the trailing search window).
      const step = vad.push(i === 30 ? dip : loud)
      if (step.segment) {
        emitted = step.segment
        break
      }
    }
    expect(emitted).not.toBeNull()
    // Should split near the dip instead of dumping all 40 frames blindly.
    expect((emitted?.length ?? 0)).toBeLessThan(40 * VAD_FRAME_SAMPLES)
  })

  it('triggers autoStop after sustained idle silence and flushes immediately on manual stop', () => {
    const vad = new VoiceVadSegmenter({ silenceMs: 640, autoStopMs: 640, calibrationMs: 0 })
    const quiet = toneFrame(0.001)
    let stopped = false
    for (let i = 0; i < 25; i++) {
      if (vad.push(quiet).autoStop) {
        stopped = true
        break
      }
    }
    expect(stopped).toBe(true)

    const vad2 = new VoiceVadSegmenter({ silenceMs: 1200, autoStopMs: 0, calibrationMs: 0, minSpeechMs: 128 })
    const speech = toneFrame(0.15)
    for (let i = 0; i < 8; i++) vad2.push(speech)
    expect(vad2.peekSpeech(6)?.frameCount).toBe(8)
    expect(vad2.flush()).not.toBeNull()
    expect(vad2.peekSpeech(1)).toBeNull()
    expect(vad2.flush()).toBeNull()
  })
})
