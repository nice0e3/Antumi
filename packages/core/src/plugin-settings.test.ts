import { access, chmod, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialStore } from './credential-store'
import { backendService, pluginFixture } from './plugin-fixtures'

const page = { id: 'demo', label: 'Demo', entry: 'page/index.html' }
const fields = [
  { key: 'webhook', type: 'url', label: '机器人地址', required: true },
  { key: 'token', type: 'secret', label: '密钥', required: true },
  { key: 'loud', type: 'boolean', label: '提醒', required: false, default: true },
  { key: 'channel', type: 'select', label: '频道', required: false, options: [{ value: 'dev', label: 'Dev' }, { value: 'ops', label: 'Ops' }], default: 'dev' }
]

describe('plugin settings', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-settings-'))
    backend = await backendService(root)
  })
  afterEach(async () => { await backend.close(); await rm(root, { recursive: true, force: true }) })

  const install = async (version = '1.0.0', settings: unknown[] = fields) => {
    const from = path.join(root, `input-${version}`)
    await pluginFixture(from, { source: null, version, pages: [page], behavior: { echoContext: true }, extra: { contributes: { settings } } })
    return backend.plugins.install({ kind: 'local', path: from })
  }
  const context = async (id: string) => (await backend.plugins.pageCall(id, 'demo', 'echo', null, undefined, 'zh-CN')).result

  it('starts from the defaults and says what is missing', async () => {
    const info = await install()
    expect(info).toMatchObject({ settings: [{ key: 'webhook' }, { key: 'token' }, { key: 'loud' }, { key: 'channel' }], settingsMissing: true })
    expect(backend.plugins.settings(info.id)).toEqual({ fields: info.settings, values: { loud: true, channel: 'dev' }, secrets: { token: false } })
    expect(await context(info.id)).toMatchObject({ settings: { loud: true, channel: 'dev' }, secrets: {}, locale: 'zh-CN' })
  })

  it('validates what is saved against the fields', async () => {
    const { id } = await install()
    const valid = { webhook: 'https://hooks.example.test/1', token: 's3cret' }
    for (const values of [{ ...valid, webhook: 'not a url' }, { ...valid, channel: 'qa' }, { ...valid, loud: 'yes' }, { ...valid, token: true }, { ...valid, unknown: 'x' }, { webhook: valid.webhook }, { ...valid, webhook: null }]) {
      await expect(backend.plugins.saveSettings(id, values)).rejects.toMatchObject({ reason: 'plugin-failed' })
    }
    expect(backend.plugins.settings(id).secrets).toEqual({ token: false })
    await expect(backend.plugins.saveSettings(id, { ...valid, loud: false, channel: 'ops' })).resolves.toEqual({ fields: expect.any(Array), values: { webhook: valid.webhook, loud: false, channel: 'ops' }, secrets: { token: true } })
    expect(backend.plugins.list()[0]).not.toHaveProperty('settingsMissing')
  })

  it('keeps a secret when it is left out, replaces it, clears it, and never shows it back', async () => {
    const { id } = await install()
    await backend.plugins.saveSettings(id, { webhook: 'https://hooks.example.test/1', token: 'first' })
    await backend.plugins.saveSettings(id, { loud: false })
    expect(await context(id)).toMatchObject({ settings: { webhook: 'https://hooks.example.test/1', loud: false }, secrets: { token: 'first' } })
    await backend.plugins.saveSettings(id, { token: 'second' })
    expect(await context(id)).toMatchObject({ secrets: { token: 'second' } })
    expect(JSON.stringify(backend.plugins.settings(id))).not.toContain('second')
    expect(await readFile(path.join(root, 'plugin-settings.json'), 'utf8')).not.toContain('second')
    // A required secret cannot be cleared; null resets a value to its default.
    await expect(backend.plugins.saveSettings(id, { token: null })).rejects.toThrow('必填')
    await backend.plugins.saveSettings(id, { loud: null })
    expect(backend.plugins.settings(id).values.loud).toBe(true)
    // Secrets live in the credential store, read back by a fresh one.
    const credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    expect(credentials.get('plugin-settings', id)?.payload).toEqual({ token: 'second' })
  })

  it('survives disable and enable, drops what a new version no longer declares, and goes on uninstall', async () => {
    const { id } = await install()
    await backend.plugins.saveSettings(id, { webhook: 'https://hooks.example.test/1', token: 's3cret', channel: 'ops' })
    await backend.plugins.setEnabled(id, false)
    await backend.plugins.setEnabled(id, true)
    expect(backend.plugins.settings(id)).toMatchObject({ values: { webhook: 'https://hooks.example.test/1', channel: 'ops' }, secrets: { token: true } })
    // 1.1.0 drops the channel and the secret, and makes loud plain text.
    await install('1.1.0', [fields[0], { key: 'loud', type: 'text', label: '提醒', required: false }])
    expect(backend.plugins.settings(id)).toEqual({ fields: expect.any(Array), values: { webhook: 'https://hooks.example.test/1' }, secrets: {} })
    expect(backend.credentials.get('plugin-settings', id)).toBeNull()
    await backend.plugins.saveSettings(id, { loud: 'always' })
    await backend.plugins.uninstall(id)
    expect(JSON.parse(await readFile(path.join(root, 'plugin-settings.json'), 'utf8'))).toEqual({ version: 1, plugins: {} })
    await install('1.1.0', [fields[0], { key: 'loud', type: 'text', label: '提醒', required: false }])
    expect(backend.plugins.settings(id).values).toEqual({})
  })

  // A folder an agent's MCP server still holds on Windows; a read-only parent stands in for it here.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('drops settings, secrets and data even when its files cannot go yet, and sweeps the files at the next start', async () => {
    const { id } = await install()
    await backend.plugins.saveSettings(id, { webhook: 'https://hooks.example.test/1', token: 's3cret' })
    await backend.data.set(id, 'k', 'v')
    const folder = path.join(root, 'plugins', id)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await chmod(folder, 0o500)
    try {
      await expect(backend.plugins.uninstall(id, true)).resolves.toBeUndefined()
      expect(backend.plugins.list()).toEqual([])
      expect(backend.credentials.get('plugin-settings', id)).toBeNull()
      expect(JSON.parse(await readFile(path.join(root, 'plugin-settings.json'), 'utf8'))).toEqual({ version: 1, plugins: {} })
      expect(backend.data.hasData(id)).toBe(false)
      await expect(access(path.join(folder, '1.0.0'))).resolves.toBeUndefined()
    } finally { await chmod(folder, 0o700) }
    await backend.close()
    backend = await backendService(root, { sweepAfterMs: 0 })
    await vi.waitFor(() => expect(access(folder)).rejects.toThrow())
  })
})
