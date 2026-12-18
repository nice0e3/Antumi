import { describe, expect, it } from 'vitest'
import { VOICE_SAMPLE_RATE, concatFloat32, downsampleTo16k, encodePcm16Wav } from './wav-encoder'

describe('wav-encoder', () => {
  it('writes a valid 16kHz 16-bit mono RIFF/WAVE header and clamps samples cleanly', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1.5, -1.5])
    const wav = encodePcm16Wav(samples, VOICE_SAMPLE_RATE)
    expect(wav.byteLength).toBe(44 + samples.length * 2)

    const view = new DataView(wav.buffer)
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE')
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(samples.length * 2)
    expect(view.getInt16(44, true)).toBe(0)
    expect(view.getInt16(44 + 6, true)).toBe(32767)
    expect(view.getInt16(44 + 8, true)).toBe(-32768)
  })

  it('downsamples 48kHz audio to 16kHz and concatenates frames accurately', () => {
    const input = new Float32Array(480).fill(0.25)
    const down = downsampleTo16k(input, 48_000)
    expect(down.length).toBe(160)
    expect(down[0]).toBeCloseTo(0.25, 4)

    const merged = concatFloat32([new Float32Array([1, 2]), new Float32Array([3])])
    expect([...merged]).toEqual([1, 2, 3])
  })
})
