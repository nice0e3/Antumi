import type { VoiceDownloadSource } from '../../shared/voice'

export type VoiceRuntimePlatformKey = 'win32-x64' | 'darwin-arm64' | 'darwin-x64' | 'linux-x64'

export type VerifiedArchive = {
  id: string
  filename: string
  bytes: number
  sha256: string
  githubUrl: string
}

export type VerifiedDirectFile = {
  targetName: 'model.int8.onnx' | 'tokens.txt'
  bytes: number
  sha256: string
  url: string
}

export type ModelDownloadPlan =
  | { kind: 'files'; id: string; label: string; totalBytes: number; files: readonly VerifiedDirectFile[] }
  | { kind: 'archive'; id: string; label: string; archive: VerifiedArchive; urls: readonly { label: string; url: string }[] }

export const SHERPA_ONNX_VERSION = '2.0.3'

// Mirror prefixes for GitHub Release downloads in regions where github.com is unreachable.
// Every downloaded archive is SHA256-verified against the pinned official digest before use.
export const GITHUB_RELEASE_MIRRORS = [
  { label: 'gh-proxy.org', prefix: 'https://gh-proxy.org/' },
  { label: 'hk.gh-proxy.org', prefix: 'https://hk.gh-proxy.org/' }
] as const

const RUNTIME_WIN_X64: VerifiedArchive = {
  id: 'sherpa-onnx-win32-x64',
  filename: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-win-x64-shared-MT-Release-no-tts.tar.bz2`,
  bytes: 30_850_705,
  sha256: 'e1536db1fcd1dde829f3cf26dfdbf60909aee6984983f6cd16b03b1352ac43fc',
  githubUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-win-x64-shared-MT-Release-no-tts.tar.bz2`
}

// Universal binary covers both Apple Silicon (arm64) and Intel (x64) Macs.
const RUNTIME_DARWIN_UNIVERSAL: VerifiedArchive = {
  id: 'sherpa-onnx-darwin-universal2',
  filename: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-osx-universal2-shared-no-tts.tar.bz2`,
  bytes: 43_399_439,
  sha256: '9fa9f41b28b961a32ff538ae640dd54f7e92c3c2942d1a41728f36153e747ce5',
  githubUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-osx-universal2-shared-no-tts.tar.bz2`
}

const RUNTIME_LINUX_X64: VerifiedArchive = {
  id: 'sherpa-onnx-linux-x64',
  filename: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-linux-x64-shared-no-tts.tar.bz2`,
  bytes: 27_264_882,
  sha256: 'c16987540bc90cd10bab271023b2dcfb0864892b5af74cb1c9a9c7f1c4efe3af',
  githubUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-linux-x64-shared-no-tts.tar.bz2`
}

export const SHERPA_RUNTIMES: Record<VoiceRuntimePlatformKey, VerifiedArchive> = {
  'win32-x64': RUNTIME_WIN_X64,
  'darwin-arm64': RUNTIME_DARWIN_UNIVERSAL,
  'darwin-x64': RUNTIME_DARWIN_UNIVERSAL,
  'linux-x64': RUNTIME_LINUX_X64
}

export const SENSE_VOICE_ARCHIVE: VerifiedArchive = {
  id: 'sense-voice-int8-2024-07-17',
  filename: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2',
  bytes: 163_002_883,
  sha256: '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e',
  githubUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2'
}

// Official FunAudioLLM/SenseVoiceSmall INT8 weights (identical SHA256 across HF-Mirror, ModelScope and Hugging Face).
const TOKENS_SHA256 = 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'
const TOKENS_BYTES = 315_894

const MODEL_INT8_SHA256 = 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'
const MODEL_INT8_BYTES = 239_233_841

export function runtimePlatformKey(platform: string, arch: string): VoiceRuntimePlatformKey | null {
  if (platform === 'win32' && arch === 'x64') return 'win32-x64'
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return `darwin-${arch}`
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  return null
}

export function orderedGithubUrls(githubUrl: string, source: VoiceDownloadSource): { label: string; url: string }[] {
  const official = { label: 'GitHub', url: githubUrl }
  const mirrors = GITHUB_RELEASE_MIRRORS.map((mirror) => ({ label: mirror.label, url: `${mirror.prefix}${githubUrl}` }))
  return source === 'mirror' ? [...mirrors, official] : [official, ...mirrors]
}

export function runtimeDownloadPlan(platform: string, arch: string, source: VoiceDownloadSource): { archive: VerifiedArchive; urls: { label: string; url: string }[] } | null {
  const key = runtimePlatformKey(platform, arch)
  if (!key) return null
  const archive = SHERPA_RUNTIMES[key]
  return { archive, urls: orderedGithubUrls(archive.githubUrl, source) }
}

// China mirrors (HF-Mirror + ModelScope) serve raw model files directly with pinned SHA256s;
// GitHub Releases serves the smaller bzip2 archive. Both directions fall back across all sources.
export function modelDownloadPlans(source: VoiceDownloadSource): ModelDownloadPlan[] {
  const hfMirror: ModelDownloadPlan = {
    kind: 'files',
    id: 'hf-mirror',
    label: 'HF-Mirror',
    totalBytes: MODEL_INT8_BYTES + TOKENS_BYTES,
    files: [
      {
        targetName: 'tokens.txt',
        bytes: TOKENS_BYTES,
        sha256: TOKENS_SHA256,
        url: 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt'
      },
      {
        targetName: 'model.int8.onnx',
        bytes: MODEL_INT8_BYTES,
        sha256: MODEL_INT8_SHA256,
        url: 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx'
      }
    ]
  }

  const modelScope: ModelDownloadPlan = {
    kind: 'files',
    id: 'modelscope',
    label: 'ModelScope',
    totalBytes: MODEL_INT8_BYTES + TOKENS_BYTES,
    files: [
      {
        targetName: 'tokens.txt',
        bytes: TOKENS_BYTES,
        sha256: TOKENS_SHA256,
        url: 'https://www.modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/master/tokens.txt'
      },
      {
        targetName: 'model.int8.onnx',
        bytes: MODEL_INT8_BYTES,
        sha256: MODEL_INT8_SHA256,
        url: 'https://www.modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/master/model.int8.onnx'
      }
    ]
  }

  const githubArchive: ModelDownloadPlan = {
    kind: 'archive',
    id: 'github-archive',
    label: 'GitHub',
    archive: SENSE_VOICE_ARCHIVE,
    urls: orderedGithubUrls(SENSE_VOICE_ARCHIVE.githubUrl, source)
  }

  const huggingFace: ModelDownloadPlan = {
    kind: 'files',
    id: 'huggingface',
    label: 'Hugging Face',
    totalBytes: MODEL_INT8_BYTES + TOKENS_BYTES,
    files: [
      {
        targetName: 'tokens.txt',
        bytes: TOKENS_BYTES,
        sha256: TOKENS_SHA256,
        url: 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt'
      },
      {
        targetName: 'model.int8.onnx',
        bytes: MODEL_INT8_BYTES,
        sha256: MODEL_INT8_SHA256,
        url: 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx'
      }
    ]
  }

  return source === 'mirror'
    ? [modelScope, hfMirror, githubArchive, huggingFace]
    : [githubArchive, huggingFace, modelScope, hfMirror]
}
