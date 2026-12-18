import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { VoiceApiPreset } from '../../shared/voice'

export type SecretCipher = {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

const StoredSecret = z.object({
  scheme: z.enum(['safe-storage', 'plain']),
  value: z.string()
})

const SecretFile = z.object({
  version: z.literal(1),
  keys: z.partialRecord(VoiceApiPreset, StoredSecret)
})
type SecretFile = z.infer<typeof SecretFile>

const EMPTY: SecretFile = { version: 1, keys: {} }

// Keeps STT API keys in main (0600 on disk, encrypted via Electron safeStorage when available)
// so credentials never enter localStorage or renderer memory.
export class VoiceSecretStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly cipher: SecretCipher
  ) {}

  isEncryptionAvailable(): boolean {
    try {
      return this.cipher.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  async hasKey(preset: VoiceApiPreset): Promise<boolean> {
    return (await this.getKey(preset)) !== null
  }

  async getKey(preset: VoiceApiPreset): Promise<string | null> {
    const data = await this.read()
    const entry = data.keys[preset]
    if (!entry) return null
    if (entry.scheme === 'plain') return entry.value || null
    if (!this.isEncryptionAvailable()) return null
    try {
      const plain = this.cipher.decryptString(Buffer.from(entry.value, 'base64'))
      return plain || null
    } catch {
      return null
    }
  }

  async setKey(preset: VoiceApiPreset, apiKey: string): Promise<void> {
    await this.serially(async () => {
      const data = await this.read()
      const trimmed = apiKey.trim()
      if (!trimmed) {
        delete data.keys[preset]
      } else if (this.isEncryptionAvailable()) {
        data.keys[preset] = {
          scheme: 'safe-storage',
          value: this.cipher.encryptString(trimmed).toString('base64')
        }
      } else {
        data.keys[preset] = { scheme: 'plain', value: trimmed }
      }
      await this.write(data)
    })
  }

  async clearKey(preset: VoiceApiPreset): Promise<void> {
    await this.setKey(preset, '')
  }

  private async read(): Promise<SecretFile> {
    try {
      const raw = await readFile(this.file, 'utf8')
      const parsed = SecretFile.safeParse(JSON.parse(raw))
      return parsed.success ? { version: 1, keys: { ...parsed.data.keys } } : { version: 1, keys: {} }
    } catch {
      return { ...EMPTY, keys: {} }
    }
  }

  private async write(data: SecretFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    try {
      await chmod(tmp, 0o600).catch(() => {})
      await rename(tmp, this.file)
    } catch (error) {
      await unlink(tmp).catch(() => {})
      throw error
    }
  }

  private serially<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task, task)
    this.chain = next.catch(() => {})
    return next
  }
}
