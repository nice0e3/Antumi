import { downsampleTo16k, VOICE_SAMPLE_RATE } from './wav-encoder'
import { VAD_FRAME_SAMPLES } from './voice-vad'

export type AudioCaptureHandle = {
  stop(): Promise<void>
}

export type AudioCaptureCallbacks = {
  deviceId?: string
  onFrame: (frame: Float32Array) => void
  onEnded?: () => void
}

// Same-origin static worklet path (served from public/ so strict script-src 'self' CSP stays intact).
const WORKLET_URL = './voice-capture-worklet.js'

export async function startMicrophoneCapture(options: AudioCaptureCallbacks): Promise<AudioCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('microphone-unsupported')
  }
  const constraints: MediaStreamConstraints = {
    audio: {
      ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    },
    video: false
  }
  const stream = await navigator.mediaDevices.getUserMedia(constraints)
  const track = stream.getAudioTracks()[0]
  const onTrackEnded = () => options.onEnded?.()
  track?.addEventListener('ended', onTrackEnded)

  let context: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let workletNode: AudioWorkletNode | null = null
  let processor: ScriptProcessorNode | null = null
  let sink: GainNode | null = null

  const releaseAll = async () => {
    track?.removeEventListener('ended', onTrackEnded)
    if (workletNode) {
      workletNode.port.onmessage = null
      workletNode.disconnect()
      workletNode = null
    }
    if (processor) {
      processor.onaudioprocess = null
      processor.disconnect()
      processor = null
    }
    source?.disconnect()
    source = null
    sink?.disconnect()
    sink = null
    for (const mediaTrack of stream.getTracks()) mediaTrack.stop()
    if (context) {
      const closing = context
      context = null
      await closing.close().catch(() => {})
    }
  }

  try {
    // Prefer 16 kHz directly, but fall back to the device native rate if macOS Bluetooth
    // or Linux PulseAudio/PipeWire rejects an explicit AudioContext sampleRate.
    try {
      context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE })
    } catch {
      context = new AudioContext()
    }
    if (context.state === 'suspended') {
      await context.resume().catch(() => {})
    }
    source = context.createMediaStreamSource(stream)

    try {
      if (!context.audioWorklet) {
        throw new Error('audioworklet-unavailable')
      }
      await context.audioWorklet.addModule(WORKLET_URL)
      workletNode = new AudioWorkletNode(context, 'antumi-voice-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1
      })
      workletNode.port.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data instanceof Float32Array) {
          options.onFrame(event.data)
        }
      }
      // Keep the graph active with zero gain so the microphone never loops back to speakers.
      sink = context.createGain()
      sink.gain.value = 0
      source.connect(workletNode)
      workletNode.connect(sink)
      sink.connect(context.destination)
    } catch {
      // Fallback when AudioWorklet cannot load in an older/restricted host.
      const activeContext = context
      processor = activeContext.createScriptProcessor(2048, 1, 1)
      let pending = new Float32Array(0)
      processor.onaudioprocess = (audioEvent) => {
        const channel = audioEvent.inputBuffer.getChannelData(0)
        const resampled = downsampleTo16k(channel, activeContext.sampleRate)
        const merged = new Float32Array(pending.length + resampled.length)
        merged.set(pending, 0)
        merged.set(resampled, pending.length)
        let offset = 0
        while (offset + VAD_FRAME_SAMPLES <= merged.length) {
          options.onFrame(merged.slice(offset, offset + VAD_FRAME_SAMPLES))
          offset += VAD_FRAME_SAMPLES
        }
        pending = merged.slice(offset)
      }
      sink = activeContext.createGain()
      sink.gain.value = 0
      source.connect(processor)
      processor.connect(sink)
      sink.connect(activeContext.destination)
    }

    return { stop: releaseAll }
  } catch (error) {
    await releaseAll()
    throw error
  }
}
