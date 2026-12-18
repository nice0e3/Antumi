import { concatFloat32, VOICE_SAMPLE_RATE } from './wav-encoder'

export const VAD_FRAME_SAMPLES = 512 // 32 ms at 16 kHz
export const VAD_FRAME_MS = (VAD_FRAME_SAMPLES / VOICE_SAMPLE_RATE) * 1000

export type VoiceVadConfig = {
  // Pause length that commits the current sentence while keeping the microphone open.
  silenceMs: number
  // Sustained silence that ends dictation automatically; 0 disables auto-stop.
  autoStopMs: number
  // Hard cap for one continuous utterance without pauses; split at the quietest trailing trough.
  maxSegmentMs?: number
  // Pre-roll kept before speech triggers so initial consonants are never clipped.
  preRollMs?: number
  // Minimum continuous speech needed to commit a segment (filters clicks/coughs).
  minSpeechMs?: number
  // Initial ambient noise floor calibration window.
  calibrationMs?: number
}

export type VoiceVadStep = {
  // Normalized visual level [0, 1] for the waveform indicator.
  level: number
  speaking: boolean
  segment: Float32Array | null
  autoStop: boolean
}

const DEFAULT_MAX_SEGMENT_MS = 15_000
const DEFAULT_PRE_ROLL_MS = 256
const DEFAULT_MIN_SPEECH_MS = 192
const DEFAULT_CALIBRATION_MS = 160
const MAX_SPLIT_SEARCH_MS = 2000
const MIN_START_THRESHOLD = 0.014
const MAX_START_THRESHOLD = 0.09

export function frameRms(frame: Float32Array): number {
  if (frame.length === 0) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i++) {
    const sample = frame[i] ?? 0
    sum += sample * sample
  }
  return Math.sqrt(sum / frame.length)
}

// Pure acoustic VAD & natural pause endpointing state machine.
// Runs entirely in-memory at 32 ms frame resolution so long dictations stream sentence by sentence.
export class VoiceVadSegmenter {
  private readonly silenceFrames: number
  private readonly autoStopFrames: number
  private readonly maxSegmentFrames: number
  private readonly preRollFrames: number
  private readonly minSpeechFrames: number
  private readonly calibrationFrames: number
  private readonly splitWindowFrames: number

  private seenFrames = 0
  private noiseFloor = 0.004
  private noiseSamples = 0
  private noiseSum = 0

  private preRoll: Float32Array[] = []
  private speechChunks: Float32Array[] = []
  private speechEnergies: number[] = []
  private speaking = false
  private activeSpeechFrames = 0
  private trailingSilenceFrames = 0
  private idleSilenceFrames = 0
  private currentUtteranceId = 0

  constructor(config: VoiceVadConfig) {
    this.silenceFrames = Math.max(4, Math.round(config.silenceMs / VAD_FRAME_MS))
    this.autoStopFrames = config.autoStopMs > 0 ? Math.max(16, Math.round(config.autoStopMs / VAD_FRAME_MS)) : 0
    this.maxSegmentFrames = Math.max(30, Math.round((config.maxSegmentMs ?? DEFAULT_MAX_SEGMENT_MS) / VAD_FRAME_MS))
    this.preRollFrames = Math.max(2, Math.round((config.preRollMs ?? DEFAULT_PRE_ROLL_MS) / VAD_FRAME_MS))
    this.minSpeechFrames = Math.max(2, Math.round((config.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS) / VAD_FRAME_MS))
    this.calibrationFrames = Math.max(0, Math.round((config.calibrationMs ?? DEFAULT_CALIBRATION_MS) / VAD_FRAME_MS))
    this.splitWindowFrames = Math.max(8, Math.round(MAX_SPLIT_SEARCH_MS / VAD_FRAME_MS))
  }

  private startThreshold(): number {
    return Math.min(MAX_START_THRESHOLD, Math.max(MIN_START_THRESHOLD, this.noiseFloor * 2.6 + 0.006))
  }

  private continueThreshold(): number {
    return this.startThreshold() * 0.65
  }

  push(frame: Float32Array): VoiceVadStep {
    this.seenFrames++
    const rms = frameRms(frame)
    const startTh = this.startThreshold()
    const level = Math.min(1, Math.max(0, (rms - this.noiseFloor * 0.8) / Math.max(0.06, startTh * 4)))

    // Brief calibration at startup adapts to room noise (fans, AC) without losing early words.
    if (this.seenFrames <= this.calibrationFrames) {
      if (rms < 0.04) {
        this.noiseSum += rms
        this.noiseSamples++
        this.noiseFloor = this.noiseSum / this.noiseSamples
      }
      this.pushPreRoll(frame)
      // If user starts speaking immediately during calibration, don't wait.
      if (rms < Math.max(MIN_START_THRESHOLD * 1.5, this.noiseFloor * 3)) {
        return { level, speaking: false, segment: null, autoStop: false }
      }
    }

    if (!this.speaking) {
      if (rms >= startTh) {
        this.speaking = true
        this.currentUtteranceId++
        this.idleSilenceFrames = 0
        this.trailingSilenceFrames = 0
        this.activeSpeechFrames = 1
        this.speechChunks = [...this.preRoll, frame]
        this.speechEnergies = [...this.preRoll.map(() => 0), rms]
        this.preRoll = []
        return { level, speaking: true, segment: null, autoStop: false }
      }

      // Slowly track quiet background drift while idle.
      if (rms < startTh * 0.8) {
        this.noiseFloor = this.noiseFloor * 0.98 + rms * 0.02
      }
      this.pushPreRoll(frame)
      this.idleSilenceFrames++
      const autoStop = this.autoStopFrames > 0 && this.idleSilenceFrames >= this.autoStopFrames
      return { level, speaking: false, segment: null, autoStop }
    }

    // Currently inside an utterance.
    this.speechChunks.push(frame)
    this.speechEnergies.push(rms)

    if (rms >= this.continueThreshold()) {
      this.activeSpeechFrames++
      this.trailingSilenceFrames = 0
    } else {
      this.trailingSilenceFrames++
    }

    // 1. Natural pause detected -> commit utterance and stay ready for the next sentence.
    if (this.trailingSilenceFrames >= this.silenceFrames) {
      const segment = this.finalizeUtterance()
      return { level, speaking: false, segment, autoStop: false }
    }

    // 2. Continuous speech hit max duration -> split at the lowest-energy trough in the last ~2 s.
    if (this.speechChunks.length >= this.maxSegmentFrames) {
      const segment = this.splitAtLowestEnergyTrough()
      return { level, speaking: this.speaking, segment, autoStop: false }
    }

    return { level, speaking: true, segment: null, autoStop: false }
  }

  // Returns a non-destructive snapshot of the in-progress utterance for live interim preview.
  peekSpeech(minSpeechFrames = 18): { utteranceId: number; frameCount: number; samples: Float32Array } | null {
    if (!this.speaking || this.activeSpeechFrames < minSpeechFrames || this.speechChunks.length === 0) {
      return null
    }
    return {
      utteranceId: this.currentUtteranceId,
      frameCount: this.speechChunks.length,
      samples: concatFloat32(this.speechChunks)
    }
  }

  utteranceId(): number {
    return this.currentUtteranceId
  }

  // Called when the user stops dictation manually; emits any valid pending speech with 0 ms wait.
  flush(): Float32Array | null {
    if (!this.speaking) {
      this.resetBuffers()
      return null
    }
    return this.finalizeUtterance()
  }

  reset(): void {
    this.seenFrames = 0
    this.noiseFloor = 0.004
    this.noiseSamples = 0
    this.noiseSum = 0
    this.idleSilenceFrames = 0
    this.resetBuffers()
  }

  private pushPreRoll(frame: Float32Array): void {
    this.preRoll.push(frame)
    if (this.preRoll.length > this.preRollFrames) {
      this.preRoll.shift()
    }
  }

  private finalizeUtterance(): Float32Array | null {
    const valid = this.activeSpeechFrames >= this.minSpeechFrames
    // Trim excess trailing silence (keep ~160 ms tail so final consonants aren't clipped).
    const keepTail = Math.min(this.trailingSilenceFrames, 5)
    const trimCount = Math.max(0, this.trailingSilenceFrames - keepTail)
    const end = Math.max(0, this.speechChunks.length - trimCount)
    const segment = valid && end > 0 ? concatFloat32(this.speechChunks.slice(0, end)) : null
    this.resetBuffers()
    return segment
  }

  private splitAtLowestEnergyTrough(): Float32Array | null {
    const total = this.speechChunks.length
    const searchStart = Math.max(this.preRollFrames + this.minSpeechFrames, total - this.splitWindowFrames)
    let splitIdx = total
    let minEnergy = Number.POSITIVE_INFINITY
    for (let i = searchStart; i < total; i++) {
      const energy = this.speechEnergies[i] ?? 0
      if (energy < minEnergy) {
        minEnergy = energy
        splitIdx = i
      }
    }
    const head = this.speechChunks.slice(0, splitIdx)
    const tailChunks = this.speechChunks.slice(splitIdx)
    const tailEnergies = this.speechEnergies.slice(splitIdx)
    const segment = this.activeSpeechFrames >= this.minSpeechFrames && head.length > 0 ? concatFloat32(head) : null

    // Carry the post-trough audio into the next utterance seamlessly.
    const carryTail = tailChunks.slice(-Math.max(this.preRollFrames, tailChunks.length))
    this.speechChunks = carryTail
    this.speechEnergies = tailEnergies.slice(-carryTail.length)
    this.activeSpeechFrames = this.speechEnergies.filter((energy) => energy >= this.continueThreshold()).length
    this.trailingSilenceFrames = 0
    this.speaking = carryTail.length > 0
    if (this.speaking) this.currentUtteranceId++
    return segment
  }

  private resetBuffers(): void {
    this.speechChunks = []
    this.speechEnergies = []
    this.preRoll = []
    this.speaking = false
    this.activeSpeechFrames = 0
    this.trailingSilenceFrames = 0
  }
}
