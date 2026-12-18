import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PluginCommandArgs, PluginManifest, resolveUiLocale, type PluginInfo, type UiLocale } from '@antumi/protocol'
import { backendService, pluginFixture } from './plugin-fixtures'

const ACCESS = { antumi: [{ scope: 'tasks:read' }] }
const COMMANDS = [{ id: 'open-it', title: 'Open it' }, { id: 'slow', title: 'Slow' }]

describe('running a plugin command through a real plugin process', () => {
  let root: string
  let backend: Awaited<ReturnType<typeof backendService>>
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-command-'))
    backend = await backendService(root)
  })
  afterEach(async () => { await backend.close(); await rm(root, { recursive: true, force: true }) })

  const install = async (id: string, behavior: Record<string, unknown> = {}, contributes: Record<string, unknown> = { commands: COMMANDS }): Promise<PluginInfo> => {
    const from = path.join(root, `input-${id}`)
    await pluginFixture(from, { id, source: null, behavior: { features: ['command'], ...behavior }, extra: { access: ACCESS, contributes } })
    return backend.plugins.install({ kind: 'local', path: from })
  }
  const log = async (id: string) => (await readFile(path.join(root, 'plugins', id, '1.0.0', 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { method: string; params: { id: string; args?: unknown; context: { locale: string; dataDir: string; settings: unknown } } })

  it('runs a declared command with its args, the call context and the host', async () => {
    const info = await install('acme.cmd', { commandResult: { notice: 'done', open: 'https://example.com/x' }, hostCalls: [{ method: 'storage.set', params: { key: 'ran', value: 1 } }] })
    const args = { target: { kind: 'task' as const, id: 't1' }, text: 'hello' }
    // hostCalls makes the fixture answer {} once its host calls are served: the call itself reaching it is what counts.
    await expect(backend.plugins.command(info.id, 'open-it', args, 'en')).resolves.toEqual({})
    const [call] = await log(info.id)
    expect(call).toMatchObject({ method: 'command', params: { id: 'open-it', args, context: { locale: 'en', dataDir: expect.any(String) } } })
    expect(await backend.host.call({ manifest: PluginManifest.parse(JSON.parse(await readFile(path.join(root, 'plugins', info.id, '1.0.0', 'manifest.json'), 'utf8'))), signal: AbortSignal.timeout(2000) }, 'storage.get', { key: 'ran' })).toEqual({ result: { value: 1 } })
  })

  it('hands the plugin an action\'s params, parsed from what a client sent', async () => {
    const info = await install('acme.cmd')
    const sent = { params: { job: 'test', retries: 2, tags: ['a'] }, target: { kind: 'conversation', id: 'c1' }, ignored: 1 }
    const args = PluginCommandArgs.parse(sent)
    await backend.plugins.command(info.id, 'open-it', args, 'en')
    const [call] = await log(info.id)
    expect(call?.params.args).toEqual({ params: { job: 'test', retries: 2, tags: ['a'] }, target: { kind: 'conversation', id: 'c1' } })
  })

  it('gives calls with no client the language a client last used, across a restart', async () => {
    const info = await install('acme.cmd', { features: ['command', 'schedule'] })
    // The one the machine does not speak, so the system's fallback cannot pass for it.
    const seen: UiLocale = resolveUiLocale('system', [Intl.DateTimeFormat().resolvedOptions().locale]) === 'en' ? 'zh-CN' : 'en'
    await backend.plugins.command(info.id, 'open-it', undefined, seen)
    await backend.plugins.deliverSchedule(info.id, 'tick')
    await backend.close()
    backend = await backendService(root)
    await backend.plugins.deliverSchedule(info.id, 'tock')
    const locales = (await log(info.id)).map((call) => call.params.context.locale)
    expect(locales).toEqual([seen, seen, seen])
  })

  it('returns what the handler answers', async () => {
    const info = await install('acme.cmd', { commandResult: { notice: 'done', open: 'https://example.com/x' } })
    await expect(backend.plugins.command(info.id, 'open-it', undefined)).resolves.toEqual({ notice: 'done', open: 'https://example.com/x' })
  })

  it('refuses a command the plugin did not declare, and a disabled plugin', async () => {
    const info = await install('acme.cmd')
    await expect(backend.plugins.command(info.id, 'nope', undefined)).rejects.toMatchObject({ message: expect.stringContaining('没有声明') })
    await backend.plugins.setEnabled(info.id, false)
    await expect(backend.plugins.command(info.id, 'open-it', undefined)).rejects.toMatchObject({ message: expect.stringContaining('停用') })
    expect(await log(info.id)).toEqual([])
  })

  it('refuses a plugin whose SDK announced no commands', async () => {
    const info = await install('acme.old', { features: [] })
    await expect(backend.plugins.command(info.id, 'open-it', undefined)).rejects.toMatchObject({ message: expect.stringContaining('不处理命令') })
  })

  it('runs a command on a plugin core has not started since it began', async () => {
    const info = await install('acme.cmd', { commandResult: { notice: 'done' } })
    await backend.close()
    backend = await backendService(root)
    await expect(backend.plugins.command(info.id, 'open-it', undefined)).resolves.toEqual({ notice: 'done' })
  })

  it('still refuses, in the same words, a plugin whose SDK announces no commands once it is started after a restart', async () => {
    const info = await install('acme.old', { features: [] })
    await backend.close()
    backend = await backendService(root)
    await expect(backend.plugins.command(info.id, 'open-it', undefined)).rejects.toMatchObject({ message: expect.stringContaining('不处理命令') })
  })

  it('passes a handler\'s failure on as its message', async () => {
    const info = await install('acme.cmd', { commandError: 'no token' })
    await expect(backend.plugins.command(info.id, 'open-it', undefined)).rejects.toMatchObject({ message: expect.stringContaining('no token') })
  })

  it('runs at most two at once per plugin and frees the slot when one ends', async () => {
    const info = await install('acme.cmd', { commandDelay: 400 })
    const first = backend.plugins.command(info.id, 'slow', undefined)
    const second = backend.plugins.command(info.id, 'slow', undefined)
    await expect(backend.plugins.command(info.id, 'slow', undefined)).rejects.toMatchObject({ message: expect.stringContaining('不能超过 2') })
    await Promise.all([first, second])
    await expect(backend.plugins.command(info.id, 'slow', undefined)).resolves.toEqual({})
  })
})

describe('what a command is given to act on', () => {
  it('takes a task, a conversation, a message with its conversation or a file, and words', () => {
    for (const target of [{ kind: 'task', id: 't' }, { kind: 'conversation', id: 'c' }, { kind: 'message', id: 'm', conversationId: 'c' }, { kind: 'file', path: '/a/b.ts' }]) expect(PluginCommandArgs.safeParse({ target, text: 'x' }).success).toBe(true)
  })
  it('refuses a message without its conversation, an unknown kind and text over 4000', () => {
    expect(PluginCommandArgs.safeParse({ target: { kind: 'message', id: 'm' } }).success).toBe(false)
    expect(PluginCommandArgs.safeParse({ target: { kind: 'repo', id: 'r' } }).success).toBe(false)
    expect(PluginCommandArgs.safeParse({ text: 'x'.repeat(4001) }).success).toBe(false)
    expect(PluginCommandArgs.safeParse({ text: 'x'.repeat(4000) }).success).toBe(true)
  })
})
