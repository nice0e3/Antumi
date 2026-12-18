// Runs in the AudioWorklet thread (same-origin static file so strict script-src 'self' CSP holds).
// Downsamples mono microphone input to 16 kHz and posts 512-sample (32 ms) Float32 PCM frames.
const TARGET_RATE = 16000
const FRAME_SAMPLES = 512

class AntumiVoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / TARGET_RATE
    this.position = 0
    this.acc = 0
    this.accWeight = 0
    this.buffer = new Float32Array(FRAME_SAMPLES)
    this.offset = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel || channel.length === 0) return true

    if (Math.abs(this.ratio - 1) < 0.001) {
      for (let i = 0; i < channel.length; i++) {
        this.pushSample(channel[i])
      }
      return true
    }

    // Boxcar anti-aliasing decimation for 44.1/48 kHz hardware mics so >8 kHz noise does not alias.
    if (this.ratio > 1.001) {
      for (let i = 0; i < channel.length; i++) {
        const sample = channel[i]
        const remaining = this.ratio - this.accWeight
        if (remaining > 1) {
          this.acc += sample
          this.accWeight += 1
        } else {
          this.acc += sample * remaining
          this.pushSample(this.acc / this.ratio)
          const carry = 1 - remaining
          this.acc = sample * carry
          this.accWeight = carry
        }
      }
      return true
    }

    let pos = this.position
    while (pos < channel.length) {
      const idx = Math.floor(pos)
      const next = idx + 1 < channel.length ? channel[idx + 1] : channel[idx]
      const frac = pos - idx
      this.pushSample(channel[idx] + (next - channel[idx]) * frac)
      pos += this.ratio
    }
    this.position = pos - channel.length
    return true
  }

  pushSample(sample) {
    this.buffer[this.offset++] = sample
    if (this.offset >= FRAME_SAMPLES) {
      const frame = this.buffer
      this.buffer = new Float32Array(FRAME_SAMPLES)
      this.offset = 0
      this.port.postMessage(frame, [frame.buffer])
    }
  }
}

registerProcessor('antumi-voice-capture', AntumiVoiceCaptureProcessor)
