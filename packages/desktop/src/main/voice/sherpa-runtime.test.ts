import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SherpaRuntimeManager,
  findModelInDir,
  findRuntimeInDir,
  runtimeBinaryName,
  shouldDownloadDirectly,
  validateCustomModelDir
} from './sherpa-runtime'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('SherpaRuntimeManager & local layout validation', () => {
  it('resolves platform-specific executables and sibling lib directories across win32, darwin and linux', async () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const dir = await mkdtemp(path.join(os.tmpdir(), `antumi-rt-${platform}-`))
      dirs.push(dir)
      const binDir = path.join(dir, 'sherpa-onnx-v2.0.3', 'bin')
      const libDir = path.join(dir, 'sherpa-onnx-v2.0.3', 'lib')
      await mkdir(binDir, { recursive: true })
      await mkdir(libDir, { recursive: true })
      const exe = path.join(binDir, runtimeBinaryName(platform))
      await writeFile(exe, 'stub')

      const found = await findRuntimeInDir(dir, platform)
      expect(found).toEqual({ executable: exe, binDir, libDir })
    }
  })

  it('validates custom model folders with either int8 or fp32 ONNX weights alongside tokens.txt', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-model-'))
    dirs.push(dir)
    expect(await validateCustomModelDir('relative/path')).toEqual({ ok: false, reason: 'invalid-path' })
    expect(await validateCustomModelDir(dir)).toEqual({ ok: false, reason: 'missing-files' })

    const nested = path.join(dir, 'sense-voice')
    await mkdir(nested, { recursive: true })
    await writeFile(path.join(nested, 'model.int8.onnx'), 'weights')
    await writeFile(path.join(nested, 'tokens.txt'), 'tokens')

    const valid = await validateCustomModelDir(dir)
    expect(valid).toEqual({
      ok: true,
      dir: nested,
      modelFile: path.join(nested, 'model.int8.onnx'),
      tokensFile: path.join(nested, 'tokens.txt')
    })
    expect(await findModelInDir(dir)).toEqual({
      dir: nested,
      modelFile: path.join(nested, 'model.int8.onnx'),
      tokensFile: path.join(nested, 'tokens.txt')
    })
  })

  it('rejects tampered downloads on SHA256 mismatch and falls back cleanly across sources', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-dl-'))
    dirs.push(dir)
    const attempted: string[] = []
    const manager = new SherpaRuntimeManager({
      voiceDir: dir,
      platform: 'win32',
      arch: 'x64',
      fetchImpl: async (url) => {
        attempted.push(url)
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
      }
    })

    const state = await manager.install('mirror')
    expect(state.ready).toBe(false)
    expect(state.stage).toBe('error')
    expect(state.error).toContain('SHA256 mismatch')
    // Must try both mirrors and official GitHub before failing.
    expect(attempted.length).toBeGreaterThanOrEqual(3)
    expect(attempted[0]).toContain('gh-proxy.org')
    expect(attempted.at(-1)).toContain('github.com')
  })

  it('reports ready state when runtime and custom model directory are installed and cleans managed files on uninstall', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-ready-'))
    const customModel = await mkdtemp(path.join(os.tmpdir(), 'antumi-custom-'))
    dirs.push(dir, customModel)

    const binDir = path.join(dir, 'runtime', 'bin')
    await mkdir(binDir, { recursive: true })
    await writeFile(path.join(binDir, 'sherpa-onnx-offline'), 'bin')
    await writeFile(path.join(customModel, 'model.onnx'), 'fp32')
    await writeFile(path.join(customModel, 'tokens.txt'), 'tok')

    const manager = new SherpaRuntimeManager({
      voiceDir: dir,
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: async () => new Response('', { status: 500 })
    })

    const state = await manager.getState(customModel)
    expect(state.supported).toBe(true)
    expect(state.runtimeInstalled).toBe(true)
    expect(state.modelInstalled).toBe(true)
    expect(state.ready).toBe(true)

    const cleaned = await manager.uninstall()
    expect(cleaned.runtimeInstalled).toBe(false)
    // Custom user folder outside userData/voice is never deleted by uninstall.
    expect(cleaned.modelInstalled).toBe(true)
  })

  it('routes China mirrors through directFetchImpl and keeps GitHub/HuggingFace on system proxy fetchImpl', async () => {
    expect(shouldDownloadDirectly('https://www.modelscope.cn/models/foo')).toBe(true)
    expect(shouldDownloadDirectly('https://hf-mirror.com/foo')).toBe(true)
    expect(shouldDownloadDirectly('https://gh-proxy.org/https://github.com/foo')).toBe(true)
    expect(shouldDownloadDirectly('https://github.com/k2-fsa/sherpa-onnx/releases/foo')).toBe(false)
    expect(shouldDownloadDirectly('https://huggingface.co/foo')).toBe(false)

    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-direct-dl-'))
    dirs.push(dir)
    const directUrls: string[] = []
    const proxyUrls: string[] = []
    const manager = new SherpaRuntimeManager({
      voiceDir: dir,
      platform: 'win32',
      arch: 'x64',
      fetchImpl: async (url) => {
        proxyUrls.push(url)
        return new Response('', { status: 500 })
      },
      directFetchImpl: async (url) => {
        directUrls.push(url)
        return new Response('', { status: 500 })
      }
    })

    await manager.install('mirror')
    expect(directUrls.some((url) => url.includes('gh-proxy.org'))).toBe(true)
    expect(proxyUrls.some((url) => url.startsWith('https://github.com/'))).toBe(true)
  })
})
