import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { VoiceCustomModelValidation, VoiceDownloadSource, VoiceDownloadStage, VoiceInstallState } from '../../shared/voice'
import type { VoiceFetch } from './openai-stt-client'
import { modelDownloadPlans, runtimeDownloadPlan, runtimePlatformKey, type ModelDownloadPlan } from './voice-manifest'

export type ResolvedLocalRuntime = {
  executable: string
  binDir: string
  libDir: string | null
}

export type ResolvedLocalModel = {
  dir: string
  modelFile: string
  tokensFile: string
}

export type ExtractArchiveFn = (archivePath: string, destinationDir: string, signal: AbortSignal) => Promise<void>

export type SherpaRuntimeDeps = {
  voiceDir: string
  platform: string
  arch: string
  fetchImpl: VoiceFetch
  // Optional proxy-free fetch so domestic China mirrors download directly instead of detouring abroad.
  directFetchImpl?: VoiceFetch
  extractArchive?: ExtractArchiveFn
  onStateChange?: (state: VoiceInstallState) => void
}

export function shouldDownloadDirectly(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return (
      host.endsWith('.cn') ||
      host === 'hf-mirror.com' ||
      host.endsWith('.hf-mirror.com') ||
      host === 'gh-proxy.org' ||
      host.endsWith('.gh-proxy.org')
    )
  } catch {
    return false
  }
}

const MAX_SCAN_DEPTH = 4
const DOWNLOAD_CONNECT_TIMEOUT_MS = 25_000

export function runtimeBinaryName(platform: string): string {
  return platform === 'win32' ? 'sherpa-onnx-offline.exe' : 'sherpa-onnx-offline'
}

async function pathStat(target: string) {
  try {
    return await stat(target)
  } catch {
    return null
  }
}

async function directorySize(root: string, depth = 0): Promise<number> {
  if (depth > MAX_SCAN_DEPTH) return 0
  const info = await pathStat(root)
  if (!info) return 0
  if (info.isFile()) return info.size
  if (!info.isDirectory()) return 0
  let total = 0
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(root, entry.name)
    if (entry.isFile()) {
      total += (await pathStat(full))?.size ?? 0
    } else if (entry.isDirectory()) {
      total += await directorySize(full, depth + 1)
    }
  }
  return total
}

async function findFile(root: string, names: readonly string[], depth = 0): Promise<string | null> {
  if (depth > MAX_SCAN_DEPTH) return null
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const name of names) {
    const hit = entries.find((entry) => entry.isFile() && entry.name === name)
    if (hit) return path.join(root, hit.name)
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const nested = await findFile(path.join(root, entry.name), names, depth + 1)
    if (nested) return nested
  }
  return null
}

export async function findRuntimeInDir(runtimeDir: string, platform: string): Promise<ResolvedLocalRuntime | null> {
  const executable = await findFile(runtimeDir, [runtimeBinaryName(platform)])
  if (!executable) return null
  const binDir = path.dirname(executable)
  const siblingLib = path.join(path.dirname(binDir), 'lib')
  const libInfo = await pathStat(siblingLib)
  return {
    executable,
    binDir,
    libDir: libInfo?.isDirectory() ? siblingLib : null
  }
}

export async function findModelInDir(modelDir: string): Promise<ResolvedLocalModel | null> {
  const info = await pathStat(modelDir)
  if (!info?.isDirectory()) return null
  const modelFile = await findFile(modelDir, ['model.int8.onnx', 'model.onnx'])
  if (!modelFile) return null
  const folder = path.dirname(modelFile)
  const tokensDirect = path.join(folder, 'tokens.txt')
  const tokensFile = (await pathStat(tokensDirect))?.isFile()
    ? tokensDirect
    : await findFile(modelDir, ['tokens.txt'])
  if (!tokensFile) return null
  return { dir: folder, modelFile, tokensFile }
}

export async function validateCustomModelDir(dir: string): Promise<VoiceCustomModelValidation> {
  const trimmed = dir.trim()
  if (!trimmed || !path.isAbsolute(trimmed) || trimmed.includes('\0')) {
    return { ok: false, reason: 'invalid-path' }
  }
  const found = await findModelInDir(trimmed)
  if (!found) return { ok: false, reason: 'missing-files' }
  return { ok: true, dir: found.dir, modelFile: found.modelFile, tokensFile: found.tokensFile }
}

function runCommand(command: string, args: readonly string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('canceled'))
      return
    }
    const child = spawn(command, [...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-600)
    })
    const onAbort = () => {
      child.kill()
      reject(new Error('canceled'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.once('error', (error) => {
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.once('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) reject(new Error('canceled'))
      else if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `${command} exited with code ${String(code)}`))
    })
  })
}

export const defaultExtractTarBz2: ExtractArchiveFn = async (archivePath, destinationDir, signal) => {
  await mkdir(destinationDir, { recursive: true })
  try {
    await runCommand('tar', ['-xjf', archivePath, '-C', destinationDir], signal)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (/bzip2/i.test(msg)) {
      throw new Error(`Failed to extract .tar.bz2 archive (missing bzip2 utility): ${msg}`)
    }
    throw error
  }
}

async function downloadVerifiedFile(options: {
  url: string
  destination: string
  expectedSha256: string
  expectedBytes: number
  fetchImpl: VoiceFetch
  signal: AbortSignal
  onProgress: (loaded: number, total: number) => void
}): Promise<void> {
  const { url, destination, expectedSha256, expectedBytes, fetchImpl, signal, onProgress } = options
  const connectTimer = new AbortController()
  const timer = setTimeout(() => connectTimer.abort(), DOWNLOAD_CONNECT_TIMEOUT_MS)
  const combined = AbortSignal.any([signal, connectTimer.signal])

  let response: Response
  try {
    response = await fetchImpl(url, { redirect: 'follow', signal: combined })
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} from ${url}`)
  }

  const headerTotal = Number(response.headers.get('content-length') ?? 0)
  const total = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : expectedBytes
  await mkdir(path.dirname(destination), { recursive: true })
  const partFile = `${destination}.part`
  await rm(partFile, { force: true }).catch(() => {})

  const hash = createHash('sha256')
  const out = createWriteStream(partFile)
  let loaded = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      if (signal.aborted) throw new Error('canceled')
      const chunk = await reader.read()
      if (chunk.done) break
      const bytes = chunk.value
      hash.update(bytes)
      loaded += bytes.byteLength
      if (!out.write(bytes)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            out.off('error', onError)
            resolve()
          }
          const onError = (err: Error) => {
            out.off('drain', onDrain)
            reject(err)
          }
          out.once('drain', onDrain)
          out.once('error', onError)
        })
      }
      onProgress(loaded, total)
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve())
      out.once('error', reject)
    })
    const actual = hash.digest('hex')
    if (actual !== expectedSha256) {
      throw new Error(`SHA256 mismatch (expected ${expectedSha256.slice(0, 12)}, got ${actual.slice(0, 12)})`)
    }
    await rm(destination, { force: true }).catch(() => {})
    await rename(partFile, destination)
  } catch (error) {
    out.destroy()
    await reader.cancel().catch(() => {})
    await rm(partFile, { force: true }).catch(() => {})
    throw error
  }
}

// Manages on-demand download, SHA256 verification, extraction, and cleanup of the local
// sherpa-onnx runtime + SenseVoiceSmall INT8 model under userData/voice/.
export class SherpaRuntimeManager {
  private readonly runtimeDir: string
  private readonly modelDir: string
  private readonly stagingDir: string
  private readonly extract: ExtractArchiveFn

  private activeDownload: AbortController | null = null
  private downloadPromise: Promise<VoiceInstallState> | null = null
  private customModelDir: string | null = null
  private lastProgressPublishAt = 0
  private progressState: Pick<VoiceInstallState, 'downloading' | 'stage' | 'progress' | 'bytesDownloaded' | 'bytesTotal' | 'sourceLabel' | 'error'> = {
    downloading: false,
    stage: 'idle',
    progress: 0,
    bytesDownloaded: 0,
    bytesTotal: null,
    sourceLabel: null,
    error: null
  }

  constructor(private readonly deps: SherpaRuntimeDeps) {
    this.runtimeDir = path.join(deps.voiceDir, 'runtime')
    this.modelDir = path.join(deps.voiceDir, 'model')
    this.stagingDir = path.join(deps.voiceDir, 'staging')
    this.extract = deps.extractArchive ?? defaultExtractTarBz2
  }

  setCustomModelDir(dir: string | null): void {
    const trimmed = dir?.trim() ?? ''
    this.customModelDir = trimmed || null
  }

  async resolveRuntime(): Promise<ResolvedLocalRuntime | null> {
    return findRuntimeInDir(this.runtimeDir, this.deps.platform)
  }

  async resolveModel(overrideDir?: string | null): Promise<ResolvedLocalModel | null> {
    const preferred = overrideDir?.trim() || this.customModelDir
    if (preferred) {
      const custom = await findModelInDir(preferred)
      if (custom) return custom
    }
    return findModelInDir(this.modelDir)
  }

  async getState(customModelDir?: string | null): Promise<VoiceInstallState> {
    if (customModelDir !== undefined) this.setCustomModelDir(customModelDir)
    const supported = runtimePlatformKey(this.deps.platform, this.deps.arch) !== null
    const runtime = await this.resolveRuntime()
    const model = await this.resolveModel()
    const diskBytes = (await directorySize(this.runtimeDir)) + (await directorySize(this.modelDir))
    return {
      supported,
      platform: this.deps.platform,
      arch: this.deps.arch,
      runtimeInstalled: runtime !== null,
      modelInstalled: model !== null,
      ready: supported && runtime !== null && model !== null,
      customModelDir: this.customModelDir,
      diskBytes,
      ...this.progressState
    }
  }

  async install(source: VoiceDownloadSource, customModelDir?: string | null): Promise<VoiceInstallState> {
    if (customModelDir !== undefined) this.setCustomModelDir(customModelDir)
    if (this.downloadPromise) return this.downloadPromise

    const plan = runtimeDownloadPlan(this.deps.platform, this.deps.arch, source)
    if (!plan) {
      this.updateProgress({
        downloading: false,
        stage: 'error',
        progress: 0,
        bytesDownloaded: 0,
        bytesTotal: null,
        sourceLabel: null,
        error: `Unsupported platform: ${this.deps.platform}/${this.deps.arch}`
      })
      return this.publish()
    }

    const controller = new AbortController()
    this.activeDownload = controller
    const work = this.runInstall(source, plan, controller.signal).finally(() => {
      if (this.activeDownload === controller) this.activeDownload = null
      this.downloadPromise = null
    })
    this.downloadPromise = work
    return work
  }

  cancelDownload(): void {
    this.activeDownload?.abort()
  }

  async uninstall(): Promise<VoiceInstallState> {
    this.cancelDownload()
    if (this.downloadPromise) await this.downloadPromise.catch(() => {})
    await rm(this.runtimeDir, { recursive: true, force: true }).catch(() => {})
    await rm(this.modelDir, { recursive: true, force: true }).catch(() => {})
    await rm(this.stagingDir, { recursive: true, force: true }).catch(() => {})
    this.updateProgress({
      downloading: false,
      stage: 'idle',
      progress: 0,
      bytesDownloaded: 0,
      bytesTotal: null,
      sourceLabel: null,
      error: null
    })
    return this.publish()
  }

  private async runInstall(
    source: VoiceDownloadSource,
    runtimePlan: NonNullable<ReturnType<typeof runtimeDownloadPlan>>,
    signal: AbortSignal
  ): Promise<VoiceInstallState> {
    try {
      await mkdir(this.stagingDir, { recursive: true })
      const runtimeReady = (await this.resolveRuntime()) !== null
      const modelReady = (await this.resolveModel()) !== null
      const runtimeWeight = runtimeReady ? 0 : 0.2
      const modelWeight = modelReady ? 0 : 0.8
      const totalWeight = runtimeWeight + modelWeight || 1

      if (!runtimeReady) {
        await this.installRuntime(runtimePlan, signal, (fraction, loaded, total, label) => {
          this.updateProgress({
            downloading: true,
            stage: 'downloading-runtime',
            progress: Math.min(0.99, (fraction * runtimeWeight) / totalWeight),
            bytesDownloaded: loaded,
            bytesTotal: total,
            sourceLabel: label,
            error: null
          })
          this.publishProgressThrottled(runtimeReady, modelReady)
        })
      }

      if (!modelReady) {
        await this.installModel(source, signal, (stage, fraction, loaded, total, label) => {
          this.updateProgress({
            downloading: true,
            stage,
            progress: Math.min(0.99, (runtimeWeight + fraction * modelWeight) / totalWeight),
            bytesDownloaded: loaded,
            bytesTotal: total,
            sourceLabel: label,
            error: null
          })
          this.publishProgressThrottled(runtimeReady, modelReady)
        })
      }

      this.updateProgress({
        downloading: false,
        stage: 'done',
        progress: 1,
        bytesDownloaded: 0,
        bytesTotal: null,
        sourceLabel: null,
        error: null
      })
      return this.publish()
    } catch (error) {
      const canceled = signal.aborted || (error instanceof Error && error.message === 'canceled')
      this.updateProgress({
        downloading: false,
        stage: canceled ? 'idle' : 'error',
        progress: 0,
        bytesDownloaded: 0,
        bytesTotal: null,
        sourceLabel: null,
        error: canceled ? null : error instanceof Error ? error.message : String(error)
      })
      return this.publish()
    } finally {
      await rm(this.stagingDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  private fetchForUrl(url: string): VoiceFetch {
    return shouldDownloadDirectly(url) ? (this.deps.directFetchImpl ?? this.deps.fetchImpl) : this.deps.fetchImpl
  }

  private async installRuntime(
    plan: NonNullable<ReturnType<typeof runtimeDownloadPlan>>,
    signal: AbortSignal,
    onProgress: (fraction: number, loaded: number, total: number, label: string) => void
  ): Promise<void> {
    const archivePath = path.join(this.stagingDir, plan.archive.filename)
    let lastError: unknown = null
    let downloaded = false

    for (const candidate of plan.urls) {
      if (signal.aborted) throw new Error('canceled')
      try {
        await downloadVerifiedFile({
          url: candidate.url,
          destination: archivePath,
          expectedSha256: plan.archive.sha256,
          expectedBytes: plan.archive.bytes,
          fetchImpl: this.fetchForUrl(candidate.url),
          signal,
          onProgress: (loaded, total) => onProgress(total > 0 ? loaded / total : 0, loaded, total, candidate.label)
        })
        downloaded = true
        break
      } catch (error) {
        if (signal.aborted) throw new Error('canceled')
        lastError = error
      }
    }
    if (!downloaded) {
      throw lastError instanceof Error ? lastError : new Error('Failed to download sherpa-onnx runtime from all sources')
    }

    this.updateProgress({ ...this.progressState, stage: 'extracting-runtime', bytesDownloaded: 0, bytesTotal: null })
    void this.publish()

    const extractedDir = path.join(this.stagingDir, 'runtime-extracted')
    await rm(extractedDir, { recursive: true, force: true }).catch(() => {})
    await this.extract(archivePath, extractedDir, signal)
    const found = await findRuntimeInDir(extractedDir, this.deps.platform)
    if (!found) {
      throw new Error(`Extracted runtime archive did not contain ${runtimeBinaryName(this.deps.platform)}`)
    }
    if (this.deps.platform !== 'win32') {
      await chmod(found.executable, 0o755).catch(() => {})
    }
    if (this.deps.platform === 'darwin') {
      // Clear quarantine bit best-effort so macOS Gatekeeper does not silently block the binary.
      await runCommand('xattr', ['-dr', 'com.apple.quarantine', extractedDir]).catch(() => {})
    }

    await rm(this.runtimeDir, { recursive: true, force: true }).catch(() => {})
    await rename(extractedDir, this.runtimeDir)
  }

  private async installModel(
    source: VoiceDownloadSource,
    signal: AbortSignal,
    onProgress: (stage: VoiceDownloadStage, fraction: number, loaded: number, total: number, label: string) => void
  ): Promise<void> {
    const plans = modelDownloadPlans(source)
    let lastError: unknown = null

    for (const plan of plans) {
      if (signal.aborted) throw new Error('canceled')
      try {
        await this.tryModelPlan(plan, signal, onProgress)
        return
      } catch (error) {
        if (signal.aborted) throw new Error('canceled')
        lastError = error
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Failed to download SenseVoiceSmall model from all sources')
  }

  private async tryModelPlan(
    plan: ModelDownloadPlan,
    signal: AbortSignal,
    onProgress: (stage: VoiceDownloadStage, fraction: number, loaded: number, total: number, label: string) => void
  ): Promise<void> {
    const stagedDir = path.join(this.stagingDir, `model-${plan.id}`)
    await rm(stagedDir, { recursive: true, force: true }).catch(() => {})
    await mkdir(stagedDir, { recursive: true })

    if (plan.kind === 'files') {
      let completedBytes = 0
      for (const file of plan.files) {
        await downloadVerifiedFile({
          url: file.url,
          destination: path.join(stagedDir, file.targetName),
          expectedSha256: file.sha256,
          expectedBytes: file.bytes,
          fetchImpl: this.fetchForUrl(file.url),
          signal,
          onProgress: (loaded) => {
            const current = completedBytes + loaded
            onProgress('downloading-model', Math.min(1, current / plan.totalBytes), current, plan.totalBytes, plan.label)
          }
        })
        completedBytes += file.bytes
      }
      const verified = await findModelInDir(stagedDir)
      if (!verified) throw new Error('Downloaded model files failed layout check')
      await rm(this.modelDir, { recursive: true, force: true }).catch(() => {})
      await rename(stagedDir, this.modelDir)
      return
    }

    const archivePath = path.join(this.stagingDir, plan.archive.filename)
    let lastError: unknown = null
    let downloaded = false
    for (const candidate of plan.urls) {
      if (signal.aborted) throw new Error('canceled')
      try {
        await downloadVerifiedFile({
          url: candidate.url,
          destination: archivePath,
          expectedSha256: plan.archive.sha256,
          expectedBytes: plan.archive.bytes,
          fetchImpl: this.fetchForUrl(candidate.url),
          signal,
          onProgress: (loaded, total) => onProgress('downloading-model', total > 0 ? loaded / total : 0, loaded, total, candidate.label)
        })
        downloaded = true
        break
      } catch (error) {
        if (signal.aborted) throw new Error('canceled')
        lastError = error
      }
    }
    if (!downloaded) throw lastError instanceof Error ? lastError : new Error('Failed to download model archive')

    onProgress('extracting-model', 0.96, 0, 0, plan.label)
    await this.extract(archivePath, stagedDir, signal)
    const verified = await findModelInDir(stagedDir)
    if (!verified) throw new Error('Extracted model archive did not contain model.int8.onnx and tokens.txt')
    await rm(this.modelDir, { recursive: true, force: true }).catch(() => {})
    await rename(stagedDir, this.modelDir)
  }

  private updateProgress(next: typeof this.progressState): void {
    this.progressState = next
  }

  // Throttles IPC progress broadcasts during multi-hundred-MB downloads without scanning disk on every chunk.
  private publishProgressThrottled(runtimeInstalled: boolean, modelInstalled: boolean): void {
    const now = Date.now()
    if (now - this.lastProgressPublishAt < 150) return
    this.lastProgressPublishAt = now
    const supported = runtimePlatformKey(this.deps.platform, this.deps.arch) !== null
    this.deps.onStateChange?.({
      supported,
      platform: this.deps.platform,
      arch: this.deps.arch,
      runtimeInstalled,
      modelInstalled,
      ready: supported && runtimeInstalled && modelInstalled,
      customModelDir: this.customModelDir,
      diskBytes: 0,
      ...this.progressState
    })
  }

  private async publish(): Promise<VoiceInstallState> {
    this.lastProgressPublishAt = Date.now()
    const snapshot = await this.getState()
    this.deps.onStateChange?.(snapshot)
    return snapshot
  }
}
