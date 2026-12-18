import { describe, expect, it, vi } from 'vitest'
import type { LinuxBackendPlace } from './linux-backend'
import { installPhoneHelper, PHONE_HELPER_MJS, PHONE_HELPER_SH } from './phone-helper'
import type { LinuxTarget } from './linux-target'

const place: LinuxBackendPlace = {
  node: '/usr/bin/node',
  dir: '/home/me/.antumi/backend/1.2.3-0123456789ab',
  home: '/home/me',
  path: '/usr/bin:/bin'
}

function fakeTarget(code = 0) {
  const calls: { argv: readonly string[]; input?: string | Uint8Array }[] = []
  const run = vi.fn(async (argv: readonly string[], options?: { input?: string | Uint8Array }) => {
    calls.push({ argv, input: options?.input })
    return { code, stdout: '', stderr: '', timedOut: false }
  })
  return { target: { run, spawn: vi.fn(), launch: vi.fn() } as unknown as LinuxTarget, calls }
}

describe('installPhoneHelper', () => {
  it('writes the helper and its wrapper into the user bin directory', async () => {
    const { target, calls } = fakeTarget()
    await expect(installPhoneHelper(target, place)).resolves.toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[0]!.argv).toContain('/home/me/.antumi/bin/antumi-phone.mjs')
    expect(calls[1]!.argv).toContain('/home/me/.antumi/bin/antumi-phone')
    expect(String(calls[0]!.input)).toContain('mobile.beginPairing')
    expect(String(calls[1]!.input)).toContain('exec "$node"')
    expect(PHONE_HELPER_MJS).toContain('pair-confirm')
    expect(PHONE_HELPER_SH).toContain('ERR_NO_NODE')
  })

  it('writes the wrapper only after the module was written', async () => {
    const { target, calls } = fakeTarget(1)
    await expect(installPhoneHelper(target, place)).resolves.toBe(false)
    expect(calls).toHaveLength(1)
  })
})
