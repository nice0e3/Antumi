import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSilentTestWav } from './openai-stt-client'
import { SherpaRunner, parseSherpaStdout, sherpaOfflineArgs, sherpaRuntimeEnv } from './sherpa-runner'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('SherpaRunner', () => {
  it('builds SenseVoice CLI arguments with ITN punctuation enabled and clamped threads', () => {
    const args = sherpaOfflineArgs(
      { dir: '/m', modelFile: '/m/model.int8.onnx', tokensFile: '/m/tokens.txt' },
      '/tmp/a.wav',
      'auto',
      16
    )
    expect(args).toEqual([
      '--tokens=/m/tokens.txt',
      '--sense-voice-model=/m/model.int8.onnx',
      '--sense-voice-use-itn=true',
      '--sense-voice-language=auto',
      '--num-threads=4',
      '/tmp/a.wav'
    ])
  })

  it('sets platform-specific library loader paths cleanly for win32, darwin and linux', () => {
    const runtime = { executable: '/rt/bin/sherpa-onnx-offline', binDir: '/rt/bin', libDir: '/rt/lib' }
    const winEnv = sherpaRuntimeEnv(runtime, 'win32', { Path: 'C:\\Windows' })
    expect(winEnv.Path).toBe('/rt/bin;/rt/lib;C:\\Windows')

    const macEnv = sherpaRuntimeEnv(runtime, 'darwin', { DYLD_LIBRARY_PATH: '/usr/local/lib' })
    expect(macEnv.DYLD_LIBRARY_PATH).toBe('/rt/bin:/rt/lib:/usr/local/lib')

    const linuxEnv = sherpaRuntimeEnv(runtime, 'linux', {})
    expect(linuxEnv.LD_LIBRARY_PATH).toBe('/rt/bin:/rt/lib')
  })

  it('extracts JSON transcript from sherpa-onnx-offline stdout and cleans up temporary WAV files', async () => {
    expect(parseSherpaStdout('{"lang":"<|zh|>","text":"你好，这是测试。"}\n')).toBe('你好，这是测试。')
    expect(parseSherpaStdout('non-json log\n{"text":"second line"}\n')).toBe('second line')
    expect(parseSherpaStdout('no json here')).toBeNull()

    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'antumi-runner-'))
    dirs.push(tempDir)
    const exec = vi.fn(async (_exe, args) => {
      expect(args.at(-1)?.startsWith(tempDir)).toBe(true)
      return { code: 0, stdout: '{"text":"帮我优化一下断句。"}\n', stderr: '', timedOut: false }
    })

    const runner = new SherpaRunner({ platform: 'win32', tempDir, threads: 2, exec })
    const result = await runner.transcribe(
      { executable: 'C:\\rt\\sherpa-onnx-offline.exe', binDir: 'C:\\rt', libDir: null },
      { dir: 'C:\\m', modelFile: 'C:\\m\\model.int8.onnx', tokensFile: 'C:\\m\\tokens.txt' },
      buildSilentTestWav(200),
      'auto'
    )

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.text).toBe('帮我优化一下断句。')
    // Temp WAV file must be removed even right after transcription.
    expect(await readdir(tempDir)).toEqual([])
  })
})
