import { describe, expect, it } from 'vitest'
import { modelDownloadPlans, runtimeDownloadPlan, runtimePlatformKey } from './voice-manifest'

describe('voice download manifest', () => {
  it('resolves supported platforms and rejects unsupported ones cleanly', () => {
    expect(runtimePlatformKey('win32', 'x64')).toBe('win32-x64')
    expect(runtimePlatformKey('darwin', 'arm64')).toBe('darwin-arm64')
    expect(runtimePlatformKey('darwin', 'x64')).toBe('darwin-x64')
    expect(runtimePlatformKey('linux', 'x64')).toBe('linux-x64')
    expect(runtimePlatformKey('win32', 'arm64')).toBeNull()
    expect(runtimePlatformKey('freebsd', 'x64')).toBeNull()
  })

  it('orders China mirrors before GitHub in mirror mode and falls back to GitHub', () => {
    const plan = runtimeDownloadPlan('win32', 'x64', 'mirror')
    expect(plan).not.toBeNull()
    expect(plan?.urls[0]?.url).toContain('gh-proxy.org')
    expect(plan?.urls.at(-1)?.label).toBe('GitHub')
    expect(plan?.archive.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it('orders GitHub first in github mode and still provides mirror fallbacks', () => {
    const plan = runtimeDownloadPlan('darwin', 'arm64', 'github')
    expect(plan).not.toBeNull()
    expect(plan?.urls[0]?.label).toBe('GitHub')
    expect(plan?.urls.length).toBeGreaterThan(1)
  })

  it('provides verified SHA256 digests on every model source in both modes', () => {
    const mirrorPlans = modelDownloadPlans('mirror')
    expect(mirrorPlans.map((plan) => plan.id)).toEqual(['modelscope', 'hf-mirror', 'github-archive', 'huggingface'])
    const githubPlans = modelDownloadPlans('github')
    expect(githubPlans.map((plan) => plan.id)).toEqual(['github-archive', 'huggingface', 'modelscope', 'hf-mirror'])

    for (const plan of mirrorPlans) {
      if (plan.kind === 'files') {
        expect(plan.files.map((file) => file.targetName)).toEqual(['tokens.txt', 'model.int8.onnx'])
        for (const file of plan.files) {
          expect(file.sha256).toMatch(/^[a-f0-9]{64}$/)
          expect(file.bytes).toBeGreaterThan(0)
        }
      } else {
        expect(plan.archive.sha256).toMatch(/^[a-f0-9]{64}$/)
        expect(plan.urls.length).toBeGreaterThan(1)
      }
    }
  })
})
