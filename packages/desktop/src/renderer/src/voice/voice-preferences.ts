import { z } from 'zod'
import {
  VOICE_API_PRESET_INFO,
  VoiceApiPreset,
  VoiceAutoStopSeconds,
  VoiceDownloadSource,
  VoiceEngineMode,
  VoiceLanguage,
  VoiceProxyMode,
  VoiceSegmentationPreset,
  VoiceTriggerMode
} from '../../../shared/voice'

export const MAX_VOICE_HOTWORDS_LENGTH = 4000

const VoicePreferencesObject = z.object({
  // Off by default; microphone buttons appear in composers only once enabled and the chosen engine is ready.
  showButton: z.boolean().catch(false),
  // Free local offline model by default; users can switch to OpenAI-compatible APIs any time.
  engine: VoiceEngineMode.catch('local'),
  language: VoiceLanguage.catch('auto'),
  segmentation: VoiceSegmentationPreset.catch('balanced'),
  autoStopSeconds: VoiceAutoStopSeconds.catch(15),
  triggerMode: VoiceTriggerMode.catch('toggle'),
  // Selected microphone deviceId; empty means the system default input device.
  deviceId: z.string().max(300).catch(''),
  // China mirror first with automatic GitHub fallback, or GitHub first.
  downloadSource: VoiceDownloadSource.catch('mirror'),
  // Optional user-picked folder containing model.int8.onnx / model.onnx and tokens.txt.
  customModelDir: z.string().max(1000).catch(''),
  // OpenAI-compatible API configuration (keys stay encrypted in Electron main, never here).
  apiPreset: VoiceApiPreset.catch('siliconflow'),
  apiBaseUrl: z.string().max(500).catch(VOICE_API_PRESET_INFO.siliconflow.baseUrl),
  apiModel: z.string().max(200).catch(VOICE_API_PRESET_INFO.siliconflow.model),
  // Auto bypasses system proxies for domestic (.cn) and localhost endpoints so uploads stay fast.
  apiProxyMode: VoiceProxyMode.catch('auto'),
  // Automatically falls back to another free provider (SiliconFlow <-> Groq -> local offline) when quota runs out.
  autoFallbackFree: z.boolean().catch(true),
  // Live interim preview: on by default for free local CPU mode, off by default for API mode to avoid extra requests/quota burn.
  livePreview: z.boolean().catch(true),
  apiLivePreview: z.boolean().catch(false),
  // Deterministic post-processing: filters common silence hallucinations and applies user jargon fixes.
  filterHallucinations: z.boolean().catch(true),
  hotwords: z.string().max(MAX_VOICE_HOTWORDS_LENGTH).catch('')
})

export const DEFAULT_VOICE_PREFERENCES = VoicePreferencesObject.parse({})
export const VoicePreferences = VoicePreferencesObject.catch(DEFAULT_VOICE_PREFERENCES)
export type VoicePreferences = z.infer<typeof VoicePreferences>
