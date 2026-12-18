import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PluginManifest, type PluginInfo } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { CredentialStore } from './credential-store'
import { LoginFlows } from './source-login-flow'
import { SourceConfigStore } from './source-config'
import { SourceService } from './source-service'
import { PluginService, type PluginServiceOptions } from './plugin-service'
import { PluginData } from './plugin-data'
import { PluginHost } from './plugin-host'
import { PluginSettingsStore } from './plugin-settings'
import { pluginStorageMethods } from './plugin-storage'
import { PluginRateLimits } from './plugin-rate-limits'

// extra: manifest fields laid over the default (access, name, …); contributes merges into its own.
export async function pluginFixture(directory: string, options: { id?: string; version?: string; source?: string | null; pages?: { id: string; label: string; entry: string }[]; behavior?: Record<string, unknown>; env?: string[]; extra?: Record<string, unknown> } = {}) {
  await mkdir(directory, { recursive: true })
  const { contributes, ...extra } = options.extra ?? {}
  const manifest = PluginManifest.parse({
    id: options.id ?? 'demo.source', version: options.version ?? '1.0.0', engines: { antumi: '>=0.15.0 <1.0.0' },
    contributes: { sources: options.source === null ? [] : [{ id: options.source ?? 'demo', name: 'Demo', settings: [{ key: 'query', type: 'text', label: 'Query', required: false }] }], pages: options.pages ?? [], ...(typeof contributes === 'object' ? contributes : {}) },
    entry: { runtime: 'node', main: 'main.mjs' }, env: options.env ?? [], ...extra
  })
  for (const page of manifest.contributes.pages) {
    await mkdir(path.dirname(path.join(directory, page.entry)), { recursive: true })
    await writeFile(path.join(directory, page.entry), '<html>Demo</html>')
  }
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(path.join(directory, 'behavior.json'), JSON.stringify(options.behavior ?? {}))
  await copyFile(new URL('./fixtures/plugin.mjs', import.meta.url), path.join(directory, 'main.mjs'))
  return manifest
}

// A package of data alone: no entry, no code, a skill and a chat command (or what extra says).
export async function packFixture(directory: string, options: { id?: string; version?: string; extra?: Record<string, unknown> } = {}) {
  await mkdir(path.join(directory, 'skills/review'), { recursive: true })
  await writeFile(path.join(directory, 'skills/review/SKILL.md'), '---\nname: review\ndescription: Review\n---\nReview the change.')
  const manifest = PluginManifest.parse({
    id: options.id ?? 'demo.pack', version: options.version ?? '1.0.0', engines: { antumi: '>=0.15.0 <1.0.0' },
    contributes: { skills: [{ path: 'skills/review' }], chatCommands: [{ name: 'review', description: 'Review', prompt: 'Review $ARGUMENTS' }] },
    ...options.extra
  })
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  return manifest
}

// A stored ZIP fixture, allowing deliberately unsafe names without an external ZIP executable.
export function pluginZip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const file = Buffer.from(name)
    const data = Buffer.from(text)
    let crc = 0xffffffff
    for (const byte of data) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
    crc = (crc ^ 0xffffffff) >>> 0
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(file.length, 26)
    parts.push(header, file, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(file.length, 28)
    central.writeUInt32LE(offset, 42)
    directory.push(central, file)
    offset += header.length + file.length + data.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, central, end])
}

// A plugin service wired as main.ts wires it, with the host, data and settings, in a test home.
export async function backendService(root: string, options: PluginServiceOptions = {}, changed: (plugins: PluginInfo[]) => void = () => {}) {
  const config = new SourceConfigStore(path.join(root, 'sources.json'))
  await config.load()
  const credentials = new CredentialStore(path.join(root, 'credentials.json'))
  await credentials.load()
  const sources = new SourceService([], config, credentials, new LoginFlows(), {
    importedKeys: () => new Set(), importTask: () => { throw new Error('unused') }, get: () => { throw new Error('unused') }, setSnapshot: () => { throw new Error('unused') }
  }, { dismissedIssues: () => new Set(), dismissIssue: () => {}, restoreIssue: () => {} }, new AttachmentStore(root), { inboxChanged: () => {}, listChanged: () => {} })
  const data = new PluginData(path.join(root, 'plugin-data'))
  const settings = new PluginSettingsStore(path.join(root, 'plugin-settings.json'), credentials)
  await settings.load()
  const host = new PluginHost()
  host.register(pluginStorageMethods(data, new PluginRateLimits()))
  const plugins = new PluginService(path.join(root, 'plugins'), '0.15.11', sources, config, [], changed, undefined, { ...options, host, data, settings })
  await plugins.load()
  return { plugins, sources, credentials, data, settings, host, async close() { sources.stop(); await plugins.close() } }
}
