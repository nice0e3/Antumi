import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import type { VoiceLanguage, VoiceTranscribeResult } from '../../shared/voice'
import type { ResolvedLocalModel, ResolvedLocalRuntime } from './sherpa-runtime'

const SherpaJson = z.object({ text: z.string() })

const DEFAULT_TIMEOUT_MS = 30_000

export type SherpaExecResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean }
export type SherpaExecFn = (
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number
) => Promise<SherpaExecResult>

export function sherpaOfflineArgs(model: ResolvedLocalModel, wavPath: string, language: VoiceLanguage, threads: number): string[] {
  const numThreads = Math.max(1, Math.min(4, Math.floor(threads)))
  return [
    `--tokens=${model.tokensFile}`,
    `--sense-voice-model=${model.modelFile}`,
    '--sense-voice-use-itn=true',
    `--sense-voice-language=${language}`,
    `--num-threads=${numThreads}`,
    wavPath
  ]
}

// Prepends runtime bin/lib folders to the platform's dynamic loader variable without mutating process.env.
export function sherpaRuntimeEnv(runtime: ResolvedLocalRuntime, platform: string, baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv }
  const extraDirs = [runtime.binDir, ...(runtime.libDir ? [runtime.libDir] : [])]
  if (platform === 'win32') {
    const pathKey = Object.keys(next).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    const current = next[pathKey] ?? ''
    next[pathKey] = current ? `${extraDirs.join(';')};${current}` : extraDirs.join(';')
  } else if (platform === 'darwin') {
    const current = next.DYLD_LIBRARY_PATH ?? ''
    next.DYLD_LIBRARY_PATH = current ? `${extraDirs.join(':')}:${current}` : extraDirs.join(':')
  } else {
    const current = next.LD_LIBRARY_PATH ?? ''
    next.LD_LIBRARY_PATH = current ? `${extraDirs.join(':')}:${current}` : extraDirs.join(':')
  }
  return next
}

// sherpa-onnx-offline prints one JSON line per WAV to stdout while diagnostic logs go to stderr.
export function parseSherpaStdout(stdout: string): string | null {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line || !line.startsWith('{')) continue
    try {
      const parsed = SherpaJson.safeParse(JSON.parse(line))
      if (parsed.success) return parsed.data.text.trim()
    } catch {
      // Continue scanning earlier lines.
    }
  }
  return null
}

// Runs sherpa-onnx-offline per utterance without opening any network port (zero firewall popups
// and zero idle RAM). Requests run serially so consecutive VAD segments never fight for CPU.
export class SherpaRunner {
  private chain: Promise<unknown> = Promise.resolve()
  private activeChild: ChildProcess | null = null
  private disposed = false

  constructor(
    private readonly options: {
      platform: string
      tempDir?: string
      threads?: number
      timeoutMs?: number
      exec?: SherpaExecFn
    }
  ) {}

  transcribe(
    runtime: ResolvedLocalRuntime,
    model: ResolvedLocalModel,
    wavBytes: Uint8Array,
    language: VoiceLanguage,
    timeoutMs?: number
  ): Promise<VoiceTranscribeResult> {
    if (this.disposed) {
      return Promise.resolve({ ok: false, code: 'canceled', message: 'Voice runner is shutting down' })
    }
    const task = () => this.runOnce(runtime, model, wavBytes, language, timeoutMs)
    const next = this.chain.then(task, task)
    this.chain = next.catch(() => {})
    return next
  }

  dispose(): void {
    this.disposed = true
    this.activeChild?.kill()
    this.activeChild = null
  }

  private async runOnce(
    runtime: ResolvedLocalRuntime,
    model: ResolvedLocalModel,
    wavBytes: Uint8Array,
    language: VoiceLanguage,
    overrideTimeoutMs?: number
  ): Promise<VoiceTranscribeResult> {
    const startedAt = Date.now()
    const tempDir = this.options.tempDir ?? path.join(os.tmpdir(), 'antumi-voice')
    await mkdir(tempDir, { recursive: true, mode: 0o700 })
    const wavPath = path.join(tempDir, `${randomUUID()}.wav`)
    await writeFile(wavPath, wavBytes, { mode: 0o600 })

    try {
      const threads = this.options.threads ?? Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2) || 2))
      const args = sherpaOfflineArgs(model, wavPath, language, threads)
      const env = sherpaRuntimeEnv(runtime, this.options.platform)
      const timeoutMs = overrideTimeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const result = this.options.exec
        ? await this.options.exec(runtime.executable, args, env, timeoutMs)
        : await this.spawnProcess(runtime.executable, args, env, timeoutMs)

      if (result.timedOut) {
        return { ok: false, code: 'timeout', message: 'Local transcription timed out' }
      }
      if (result.code !== 0) {
        const detail = result.stderr.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 240)
        return { ok: false, code: 'process-failed', message: detail || `sherpa-onnx exited with code ${String(result.code)}` }
      }
      const text = parseSherpaStdout(result.stdout)
      if (text === null) {
        return { ok: false, code: 'invalid-response', message: 'Local recognizer produced no JSON transcript' }
      }
      return { ok: true, text, durationMs: Date.now() - startedAt }
    } catch (error) {
      return { ok: false, code: 'process-failed', message: error instanceof Error ? error.message : String(error) }
    } finally {
      await unlink(wavPath).catch(() => {})
    }
  }

  private spawnProcess(executable: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<SherpaExecResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(executable, [...args], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
      this.activeChild = child
      const stdoutChunks: Buffer[] = []
      const stderrChunks: Buffer[] = []
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill()
      }, timeoutMs)

      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk))
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrChunks.length < 64) stderrChunks.push(chunk)
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        if (this.activeChild === child) this.activeChild = null
        reject(error)
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        if (this.activeChild === child) this.activeChild = null
        resolve({
          code,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut
        })
      })
    })
  }
}
