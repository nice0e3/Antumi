import { afterEach, describe, expect, it, vi } from 'vitest'
import { startMicrophoneCapture } from './voice-capture'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('startMicrophoneCapture', () => {
  it('stops all acquired MediaStream tracks when AudioContext initialization fails', async () => {
    const stopTrack = vi.fn()
    const fakeTrack = {
      stop: stopTrack,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }
    const fakeStream = {
      getAudioTracks: () => [fakeTrack],
      getTracks: () => [fakeTrack]
    }
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => fakeStream)
      }
    })
    vi.stubGlobal('AudioContext', function FailingAudioContext() {
      throw new Error('audio-device-unavailable')
    })

    await expect(startMicrophoneCapture({ onFrame: () => {} })).rejects.toThrow('audio-device-unavailable')
    expect(stopTrack).toHaveBeenCalledTimes(1)
  })
})
