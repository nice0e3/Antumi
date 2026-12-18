import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceSecretStore, type SecretCipher } from './voice-secret-store'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function xorCipher(available: boolean): SecretCipher {
  const flip = (buf: Buffer) => Buffer.from(buf.map((byte) => byte ^ 0x5a))
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => flip(Buffer.from(plain, 'utf8')),
    decryptString: (encrypted) => flip(encrypted).toString('utf8')
  }
}

describe('VoiceSecretStore', () => {
  it('encrypts keys with safeStorage when available and never writes plaintext to disk', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-voice-sec-'))
    dirs.push(dir)
    const file = path.join(dir, 'secrets.json')
    const store = new VoiceSecretStore(file, xorCipher(true))

    expect(await store.hasKey('siliconflow')).toBe(false)
    await store.setKey('siliconflow', '  sk-test-secret-123  ')
    expect(await store.hasKey('siliconflow')).toBe(true)
    expect(await store.getKey('siliconflow')).toBe('sk-test-secret-123')

    const onDisk = await readFile(file, 'utf8')
    expect(onDisk).not.toContain('sk-test-secret-123')
    expect(onDisk).toContain('"safe-storage"')

    await store.clearKey('siliconflow')
    expect(await store.hasKey('siliconflow')).toBe(false)
    expect(await store.getKey('siliconflow')).toBeNull()
  })

  it('keeps presets isolated and falls back cleanly when safeStorage is unavailable', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-voice-sec-'))
    dirs.push(dir)
    const store = new VoiceSecretStore(path.join(dir, 'secrets.json'), xorCipher(false))

    await store.setKey('groq', 'gsk_demo_key')
    expect(await store.getKey('groq')).toBe('gsk_demo_key')
    expect(await store.getKey('openai')).toBeNull()
  })
})
