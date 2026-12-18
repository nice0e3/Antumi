import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { acceptsValue, missingSetting, pluginSettingValues, PluginSettingValue, type PluginSettingField, type PluginSettingsChange, type PluginSettingsState } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import type { CredentialStore } from './credential-store'

const SettingsFile = z.object({ version: z.literal(1), plugins: z.record(z.string(), z.record(z.string(), PluginSettingValue)) })
type Saved = Record<string, PluginSettingValue>
// Secrets go to the store the source credentials use, one record per plugin, never to a file a
// client can read back.
const SECRETS = 'plugin-settings'

// The values of each plugin's contributes.settings. Configuration, not the plugin's data: kept
// across disable, enable and updates, gone on uninstall.
export class PluginSettingsStore {
  private plugins: Record<string, Saved> = {}
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string, private readonly credentials: Pick<CredentialStore, 'get' | 'set' | 'delete'>) {}

  async load(): Promise<void> {
    try {
      const raw = await readJsonIfExists(this.file)
      const parsed = raw === undefined ? null : SettingsFile.safeParse(raw)
      if (parsed && !parsed.success) console.error(`[plugins] ${this.file} is not a plugin settings file; ignoring it until settings are saved`)
      this.plugins = parsed?.success ? parsed.data.plugins : {}
    } catch (error) {
      console.error(`[plugins] cannot read ${this.file}:`, error instanceof Error ? error.message : error)
      this.plugins = {}
    }
  }

  // What a call carries: the values over the defaults, and the secrets that are set.
  values(id: string, fields: readonly PluginSettingField[]): Record<string, PluginSettingValue> {
    return pluginSettingValues(fields, this.plugins[id] ?? {})
  }

  secrets(id: string): Record<string, string> {
    return { ...this.credentials.get(SECRETS, id)?.payload }
  }

  state(id: string, fields: readonly PluginSettingField[]): PluginSettingsState {
    const secrets = this.secrets(id)
    return {
      fields: [...fields], values: this.values(id, fields),
      secrets: Object.fromEntries(fields.filter((field) => field.type === 'secret').map((field) => [field.key, Object.hasOwn(secrets, field.key)]))
    }
  }

  missing(id: string, fields: readonly PluginSettingField[]): boolean {
    return fields.length > 0 && missingSetting(fields, this.values(id, fields), new Set(Object.keys(this.secrets(id)))) !== null
  }

  save(id: string, fields: readonly PluginSettingField[], change: PluginSettingsChange): Promise<PluginSettingsState> {
    return this.serialized(async () => {
      const values: Saved = { ...this.plugins[id] }
      const secrets = this.secrets(id)
      for (const [key, value] of Object.entries(change)) {
        const field = fields.find((entry) => entry.key === key)
        if (!field) throw new Error(`插件没有设置项 ${key}`)
        const target = field.type === 'secret' ? secrets : values
        if (value === null || (field.type === 'secret' && value === '')) { delete target[key]; continue }
        if (field.type === 'secret' ? typeof value !== 'string' : !acceptsValue(field, value)) throw new Error(`${field.label} 的值无效`)
        target[key] = value
      }
      const missing = missingSetting(fields, pluginSettingValues(fields, values), new Set(Object.keys(secrets)))
      if (missing) throw new Error(`${fields.find((field) => field.key === missing)?.label ?? missing} 为必填项`)
      if (!isDeepStrictEqual(secrets, this.secrets(id))) await this.writeSecrets(id, secrets)
      if (!isDeepStrictEqual(values, this.plugins[id] ?? {})) await this.writeValues(id, values)
      return this.state(id, fields)
    })
  }

  // A new version's fields: values with no field, or that no longer fit theirs, go.
  retain(id: string, fields: readonly PluginSettingField[]): Promise<void> {
    return this.serialized(async () => {
      const saved = this.plugins[id] ?? {}
      const values = Object.fromEntries(Object.entries(saved).filter(([key, value]) => fields.some((field) => field.key === key && field.type !== 'secret' && acceptsValue(field, value))))
      const secrets = Object.fromEntries(Object.entries(this.secrets(id)).filter(([key]) => fields.some((field) => field.key === key && field.type === 'secret')))
      if (Object.keys(secrets).length !== Object.keys(this.secrets(id)).length) await this.writeSecrets(id, secrets)
      if (Object.keys(values).length !== Object.keys(saved).length) await this.writeValues(id, values)
    })
  }

  remove(id: string): Promise<void> {
    return this.serialized(async () => {
      if (this.credentials.get(SECRETS, id)) await this.credentials.delete(SECRETS, id)
      if (this.plugins[id]) await this.writeValues(id, {})
    })
  }

  private async writeSecrets(id: string, secrets: Record<string, string>): Promise<void> {
    if (Object.keys(secrets).length === 0) {
      if (this.credentials.get(SECRETS, id)) await this.credentials.delete(SECRETS, id)
      return
    }
    await this.credentials.set(SECRETS, id, { kind: SECRETS, payload: secrets, account: null, updatedAt: Date.now() })
  }

  private async writeValues(id: string, values: Saved): Promise<void> {
    const { [id]: _previous, ...others } = this.plugins
    const plugins = Object.keys(values).length > 0 ? { ...others, [id]: values } : others
    await writePrivateJson(this.file, { version: 1, plugins })
    this.plugins = plugins
  }

  private serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run)
    this.queue = next.catch(() => {})
    return next
  }
}
