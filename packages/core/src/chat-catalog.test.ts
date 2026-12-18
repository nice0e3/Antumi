import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { probeChatCatalog, probeChatCommands } from './chat-catalog'
import { Rejection } from './rejection'
import { createDriver } from './chat-host'
import { AcpDriver } from './agents/acp/acp-driver'
import { antigravityDialect } from './agents/antigravity/antigravity-dialect'
import { qoderDialect } from './agents/qoder/qoder-dialect'

// Stand-ins for the CLIs, answering on stdout the way each protocol does.
const FAKE_CLAUDE = `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  const reply = (response) => console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response } }))
  if (frame.request?.subtype === 'initialize') {
    reply({ models: [
      { value: 'default', resolvedModel: 'claude-sonnet-5', displayName: 'Default', supportedEffortLevels: ['low', 'high'] },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', supportedEffortLevels: ['low', 'high'] }
    ] })
  } else if (frame.request?.subtype === 'get_settings') {
    reply({ effective: {} })
  }
})`

// Writes each method it is sent to the file named after the script.
const FAKE_CODEX = `
const log = process.argv[1]
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  require('fs').appendFileSync(log, frame.method + '\\n')
  const reply = (result) => console.log(JSON.stringify({ id: frame.id, result }))
  if (frame.method === 'initialize') reply({})
  if (frame.method === 'thread/start') reply({ thread: { id: 'thread-1' } })
  if (frame.method === 'model/list') reply({ data: [
    { id: 'gpt-x', displayName: 'GPT X', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
    { id: 'gpt-y', displayName: 'GPT Y', isDefault: false }
  ] })
  if (frame.method === 'config/read') reply({ config: { model: 'gpt-y', mcp_servers: { secret: { env: { TOKEN: 'x' } } } } })
})`

const FAKE_ANTIGRAVITY = `
const log = process.argv[1]
const levels = { flash: ['low', 'medium', 'high'], neon: ['low', 'medium', 'high', 'xhigh'], none: [] }
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  require('fs').appendFileSync(log, frame.method + '\\n')
  const reply = (result) => console.log(JSON.stringify({ id: frame.id, result }))
  const config = (model) => ({ configOptions: [
    { id: 'model', name: 'Model', category: 'model', currentValue: model, options: Object.keys(levels).map(value => ({ value, name: value })) },
    ...(levels[model].length ? [{ id: 'thinking_level', name: 'Thinking Level', category: 'thought_level', currentValue: levels[model][0], options: levels[model].map(value => ({ value, name: value })) }] : [])
  ] })
  if (frame.method === 'initialize') reply({ protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] })
  if (frame.method === 'authenticate') reply({})
  if (frame.method === 'session/new') reply({ sessionId: 'probe', ...config('flash') })
  if (frame.method === 'session/set_config_option') reply(config(frame.params.value))
})`

describe('probeChatCatalog', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-catalog-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const driver = (agent: 'claude' | 'codex') =>
    createDriver({ conversationId: '', stageId: 'catalog', agent, options: { cwd: root, extraDirs: [], resume: null } })

  it('lists what Claude Code offers once it has answered every question asked', async () => {
    const catalog = await probeChatCatalog(driver('claude'), { command: process.execPath, args: ['-e', FAKE_CLAUDE] }, root)
    expect(catalog?.models).toEqual([{ id: 'sonnet', label: 'Sonnet', description: null, efforts: ['low', 'high'], isDefault: true }])
    expect(catalog).toMatchObject({ source: 'probe', complete: true, observedAt: expect.any(Number) })
  })

  it('asks Codex for its models without opening a thread, the one config.toml names as default', async () => {
    const log = path.join(root, 'methods')
    const catalog = await probeChatCatalog(driver('codex'), { command: process.execPath, args: ['-e', FAKE_CODEX, log] }, root)
    expect(catalog?.models.map((model) => [model.id, model.efforts, model.isDefault])).toEqual([['gpt-x', ['low'], false], ['gpt-y', [], true]])
    expect(catalog).toMatchObject({ source: 'probe', complete: true, observedAt: expect.any(Number) })
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['initialize', 'initialized', 'model/list', 'config/read'])

    const paginated = FAKE_CODEX.replace("isDefault: false }\n  ] })", "isDefault: false }\n  ], nextCursor: 'page-2' })")
    const partial = await probeChatCatalog(driver('codex'), { command: process.execPath, args: ['-e', paginated, log] }, root)
    expect(partial).toMatchObject({ source: 'probe', complete: false, observedAt: expect.any(Number) })
  })

  it('reads every Antigravity model’s efforts without sending a prompt or moving its default', async () => {
    const log = path.join(root, 'methods')
    const driver = new AcpDriver(antigravityDialect, 'catalog', { cwd: root, extraDirs: [], resume: null }, true)
    const catalog = await probeChatCatalog(driver, { command: process.execPath, args: ['-e', FAKE_ANTIGRAVITY, log] }, root)
    expect(catalog?.models.map((model) => [model.id, model.efforts, model.isDefault])).toEqual([
      ['flash', ['low', 'medium', 'high'], true], ['neon', ['low', 'medium', 'high', 'xhigh'], false], ['none', [], false]
    ])
    expect(catalog).toMatchObject({ source: 'probe', complete: true, observedAt: expect.any(Number) })
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['initialize', 'authenticate', 'session/new', 'session/set_config_option', 'session/set_config_option'])
    expect(driver.items.list().some((item) => item.kind === 'user')).toBe(false)
  })

  it('says why a CLI that is not there or quits lists nothing, with what it printed', async () => {
    await expect(probeChatCatalog(driver('claude'), { command: path.join(root, 'missing'), args: [] }, root)).rejects.toMatchObject({ reason: 'chat-catalog-spawn-failed' })
    const quits = `console.error('starting'); console.error('Error: plugin @antumi/dsh-runtime failed to load'); console.error('    at load (x.js:1:1)'); process.exit(3)`
    const failure = await probeChatCatalog(driver('claude'), { command: process.execPath, args: ['-e', quits] }, root).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Rejection)
    expect(failure).toMatchObject({ reason: 'chat-catalog-exited', message: 'Error: plugin @antumi/dsh-runtime failed to load' })
    expect(failure instanceof Rejection && failure.detail).toContain('exit code 3')
    expect(failure instanceof Rejection && failure.detail).toContain('    at load (x.js:1:1)')
  })

  it('says it timed out rather than that the list was empty', async () => {
    await expect(probeChatCatalog(driver('claude'), { command: process.execPath, args: ['-e', 'process.stdin.resume()'] }, root, 200)).rejects.toMatchObject({ reason: 'chat-catalog-timeout' })
  })

  it('reads commands without needing models or sending Claude a prompt', async () => {
    const cli = `require('readline').createInterface({ input: process.stdin }).on('line', line => {
      const frame = JSON.parse(line)
      if (frame.type !== 'control_request') process.exit(1)
      const response = frame.request.subtype === 'initialize' ? { commands: [{ name: 'review', description: 'Review code' }] } : { effective: {} }
      console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response } }))
    })`
    expect(await probeChatCommands(driver('claude'), { command: process.execPath, args: ['-e', cli] }, root)).toEqual([
      { name: 'review', description: 'Review code', argumentHint: null }
    ])
  })

  it('reads enabled Codex skills in the chosen folder without opening a thread or turn', async () => {
    const log = path.join(root, 'commands-methods')
    const cli = FAKE_CODEX.replace("if (frame.method === 'initialize')", `if (frame.method === 'skills/list') setTimeout(() => reply({ data: [{ skills: [
      { name: 'local-review', description: 'Review here', path: process.cwd() + '/SKILL.md', enabled: true },
      { name: 'disabled', description: '', path: '/disabled/SKILL.md', enabled: false }
    ] }] }), 250)\n  if (frame.method === 'initialize')`)
    const discovered = driver('codex')
    const commands = await probeChatCommands(discovered, { command: process.execPath, args: ['-e', cli, log] }, root)
    expect(commands?.map(({ name, kind }) => [name, kind])).toEqual([['compact', undefined], ['review', undefined], ['local-review', 'skill']])
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['initialize', 'initialized', 'model/list', 'config/read', 'skills/list'])
    expect(discovered.items.list().some((item) => item.kind === 'user')).toBe(false)
  })

  it('waits for ACP commands announced after its session response', async () => {
    const log = path.join(root, 'acp-commands')
    const cli = FAKE_ANTIGRAVITY.replace("if (frame.method === 'session/new') reply({ sessionId: 'probe', ...config('flash') })", `if (frame.method === 'session/new') {
      reply({ sessionId: 'probe', ...config('flash') })
      setTimeout(() => console.log(JSON.stringify({ method: 'session/update', params: { sessionId: 'probe', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review code', kind: 'skill' }] } } })), 50)
    }`)
    const driver = new AcpDriver(antigravityDialect, 'commands', { cwd: root, extraDirs: [], resume: null })
    expect(await probeChatCommands(driver, { command: process.execPath, args: ['-e', cli, log] }, root)).toEqual([
      { name: 'review', description: 'Review code', argumentHint: null, kind: 'skill' }
    ])
    expect(readFileSync(log, 'utf8')).not.toContain('session/prompt')
  })

  it('says promptly when an ACP catalog session opens with no models or fails auth', async () => {
    const emptyAcp = `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  const reply = (result) => console.log(JSON.stringify({ id: frame.id, result }))
  if (frame.method === 'initialize') reply({ protocolVersion: 1 })
  if (frame.method === 'session/new') reply({ sessionId: 'empty', configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'auto', options: [] }] })
})`
    const unauthAcp = `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.method === 'initialize') console.log(JSON.stringify({ id: frame.id, result: { protocolVersion: 1 } }))
  if (frame.method === 'session/new') console.log(JSON.stringify({ id: frame.id, error: { code: -32000, message: 'Authentication required' } }))
})`
    const start = Date.now()
    await expect(probeChatCatalog(new AcpDriver(qoderDialect, 'catalog', { cwd: root, extraDirs: [], resume: null }, true), { command: process.execPath, args: ['-e', emptyAcp] }, root, 10_000)).rejects.toMatchObject({ reason: 'chat-catalog-empty' })
    await expect(probeChatCatalog(new AcpDriver(qoderDialect, 'catalog', { cwd: root, extraDirs: [], resume: null }, true), { command: process.execPath, args: ['-e', unauthAcp] }, root, 10_000)).rejects.toMatchObject({ reason: 'chat-catalog-failed', message: expect.stringContaining('未登录') })
    expect(Date.now() - start).toBeLessThan(5_000)
  })

  it('keeps waiting when a driver is ready before delayed model notifications arrive without catalogComplete', async () => {
    const delayed = `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.method === 'initialize') {
    console.log(JSON.stringify({ id: frame.id, result: { protocolVersion: 1 } }))
  } else if (frame.method === 'session/new') {
    console.log(JSON.stringify({ id: frame.id, result: { sessionId: 'delayed' } }))
    setTimeout(() => console.log(JSON.stringify({
      method: 'session/update',
      params: { sessionId: 'delayed', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'late', options: [{ value: 'late', name: 'Late Model' }] }] } }
    })), 60)
  }
})`
    // Non-catalogOnly AcpDriver leaves catalogComplete() false even once ready(), modelling drivers
    // that announce models via notifications after session open.
    const acp = new AcpDriver(qoderDialect, 'delayed', { cwd: root, extraDirs: [], resume: null }, false)
    const catalog = await probeChatCatalog(acp, { command: process.execPath, args: ['-e', delayed] }, root, 5_000)
    expect(catalog?.models).toEqual([{ id: 'late', label: 'Late Model', description: null, efforts: [], isDefault: true }])
    expect(catalog).toMatchObject({ source: 'probe', complete: false, observedAt: expect.any(Number) })
  })

  it('returns null for missing or unresponsive command providers', async () => {
    expect(await probeChatCommands(driver('claude'), { command: path.join(root, 'missing'), args: [] }, root)).toBeNull()
    expect(await probeChatCommands(driver('claude'), { command: process.execPath, args: ['-e', 'process.stdin.resume()'] }, root, 100)).toBeNull()
  })
})
