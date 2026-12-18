import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { writePrivateJson } from '@antumi/protocol/node'
import { AttachmentStore } from '../../attachment-store'
import { ConversationService } from '../../conversation-service'
import { ConversationStore } from '../../conversation-store'
import { fakeChatDaemon } from '../../fake-chat-agent'
import { ProjectRegistry } from '../../project-registry'
import { TaskStore } from '../../task-store'
import { mcpReadyWithin } from '../mcp-ready-file'
import { PI_CONFIG_ENV, PI_EXTENSION_SOURCE } from './pi-extension'

vi.mock('./pi-cli', async (original) => ({ ...await original<object>(), requirePi: vi.fn(async () => '/fake/pi'), piCatalog: vi.fn(async () => null) }))
vi.mock('../mcp-ready-file', { spy: true })
const Frame = z.looseObject({ id: z.string().optional(), type: z.string(), message: z.string().optional() })
const Spawn = z.object({ command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()) })
const MODEL = { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', provider: 'anthropic', reasoning: true, input: ['text', 'image'], contextWindow: 200000 }
let root: string
let tasks: TaskStore
let store: ConversationStore
let projects: ProjectRegistry
let service: ConversationService
let daemon: ReturnType<typeof fakeChatDaemon>
let nextPromptOutcome: 'complete' | 'truncated' = 'complete'
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  nextPromptOutcome = 'complete'
  root = mkdtempSync(path.join(os.tmpdir(), 'antumi-pi-conversation-'))
  vi.stubEnv('PI_CODING_AGENT_DIR', path.join(root, 'pi-account'))
  const database = path.join(root, 'antumi.db')
  tasks = new TaskStore(database); store = new ConversationStore(database); projects = new ProjectRegistry(database)
  mkdirSync(path.join(root, 'attachments'))
  daemon = fakeChatDaemon()
  service = new ConversationService(store, daemon, path.join(root, 'sessions'), () => {}, projects, new AttachmentStore(path.join(root, 'attachments')), (id) => ({ command: 'node', args: ['mcp', '--conversation', id] }))
  daemon.deliver = (event) => {
    if (event.event === 'data') service.handleData(event)
    else if (event.event === 'exit') service.handleExit(event.sessionId, event.exitCode)
    else service.handleStderr(event.sessionId, event.data)
  }
  const request = daemon.request
  daemon.request = async (method, params) => {
    const result = await request(method, params)
    // Pi registers Antumi's MCP server from the extension's config, which reports once listed.
    if (method === 'spawnPipe' || method === 'spawnPipeClean') {
      const config = z.object({ servers: z.object({ antumi: z.object({ args: z.array(z.string()) }) }) }).parse(JSON.parse(Spawn.parse(params).env[PI_CONFIG_ENV] ?? '{}'))
      const args = config.servers.antumi.args
      if (!args.includes('--ready-file')) throw new Error('missing MCP ready file')
      await writePrivateJson(args[args.indexOf('--ready-file') + 1]!, { ready: true })
    }
    if (method !== 'write') return result
    const write = z.object({ sessionId: z.string(), data: z.string() }).parse(params)
    const spawned = Spawn.parse(daemon.spawns[Number(write.sessionId.replace('pipe-', '')) - 1])
    // Its session file: the one resumed, or a new one for each process.
    const at = spawned.args.indexOf('--session')
    const sessionFile = at >= 0 ? spawned.args[at + 1] : `/home/user/.pi/agent/sessions/--work--/${write.sessionId}.jsonl`
    for (const line of write.data.split('\n').filter(Boolean)) {
      const frame = Frame.parse(JSON.parse(line))
      const emit = (body: unknown) => daemon.emit(write.sessionId, body)
      const respond = (data?: unknown) => queueMicrotask(() => emit({ id: frame.id, type: 'response', command: frame.type, success: true, ...(data === undefined ? {} : { data }) }))
      if (frame.type === 'get_state') respond({ model: MODEL, thinkingLevel: 'medium', sessionFile, sessionId: write.sessionId })
      else if (frame.type === 'get_available_models') respond({ models: [MODEL] })
      else if (frame.type === 'get_commands') respond({ commands: [] })
      else if (frame.type === 'prompt') {
        const outcome = nextPromptOutcome
        nextPromptOutcome = 'complete'
        queueMicrotask(() => {
          emit({ id: frame.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } })
          emit({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: frame.message }] } })
          emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
          if (outcome === 'truncated') {
            emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `partial: ${frame.message}` }], provider: 'anthropic', model: MODEL.id, stopReason: 'length', usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { total: 0.001 } } } })
            emit({ type: 'compaction_start', reason: 'threshold' })
            emit({ type: 'compaction_end', reason: 'threshold', result: { summary: 'compacted' }, aborted: false, willRetry: false })
            emit({ type: 'agent_end', messages: [] })
            emit({ type: 'agent_settled', aborted: false })
            return
          }
          emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `echo: ${frame.message}` }], provider: 'anthropic', model: MODEL.id, stopReason: 'stop', usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { total: 0.001 } } } })
          emit({ type: 'agent_end', messages: [] })
          emit({ type: 'agent_settled', aborted: false })
        })
      }
    }
    return result
  }
})

afterEach(() => { vi.mocked(mcpReadyWithin).mockReset(); vi.unstubAllEnvs(); projects.close(); store.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })

const spawn = (index: number) => Spawn.parse(daemon.spawns[index])
const turns = (id: string) => service.chatPage(id).items.filter((item) => item.kind === 'turn')

async function twoTurns(): Promise<string> {
  const created = await service.create('pi', [])
  await service.send(created.id, 'first'); await settle()
  await service.send(created.id, 'second'); await settle()
  expect(turns(created.id)).toHaveLength(2)
  return created.id
}

it('starts Pi in RPC mode with Antumi extension, written for this start, and its MCP server reporting once listed', async () => {
  const created = await service.create('pi', [])
  const { command, args, env } = spawn(0)
  expect(command).toBe('/fake/pi')
  expect(args.slice(0, 2)).toEqual(['--mode', 'rpc'])
  const extension = args[args.indexOf('--extension') + 1]!
  expect(existsSync(extension) && readFileSync(extension, 'utf8')).toBe(PI_EXTENSION_SOURCE)
  expect(JSON.parse(env[PI_CONFIG_ENV] ?? '{}')).toMatchObject({ mode: 'ask', servers: { antumi: { command: 'node', args: expect.arrayContaining(['--ready-on-list']) } } })
  await service.send(created.id, 'hello'); await settle()
  expect(service.chatPage(created.id).items.filter((item) => item.kind === 'assistant').map((item) => item.kind === 'assistant' && item.text)).toEqual(['echo: hello'])
})

it('releases Pi after an MCP timeout and sends the first prompt once from the isolated retry', async () => {
  vi.mocked(mcpReadyWithin).mockResolvedValueOnce(false)
  daemon.exitOnKill = false
  const profile = path.join(root, 'pi-account')
  mkdirSync(profile)
  writeFileSync(path.join(profile, 'auth.json'), '{}')
  writeFileSync(path.join(profile, 'models.json'), '{"providers":{}}')
  writeFileSync(path.join(profile, 'mcp.json'), '{"mcpServers":{"antumi":{"enabled":false}}}')
  writeFileSync(path.join(profile, 'settings.json'), '{"extensions":["-builtin:mcp"]}')

  const created = await service.create('pi', [], undefined, { deferStart: true })
  const starting = service.continue(created.id)
  await vi.waitFor(() => expect(daemon.killed).toHaveLength(1))
  expect(daemon.spawns).toHaveLength(1)
  daemon.exit('pipe-1', 143)
  await starting
  await service.send(created.id, 'first')
  await settle()

  expect(daemon.spawns).toHaveLength(2)
  expect(daemon.released).toContain('pipe-1')
  expect(service.stages(created.id)).toHaveLength(1)
  expect(spawn(0).args).not.toContain('--no-extensions')
  const { args, env } = spawn(1)
  const isolated = env.PI_CODING_AGENT_DIR!
  expect(args).toEqual(expect.arrayContaining(['--no-extensions', 'builtin:mcp', '--no-approve', '--session-dir']))
  expect(isolated).not.toBe(profile)
  expect(readFileSync(path.join(isolated, 'auth.json'), 'utf8')).toBe('{}')
  expect(readFileSync(path.join(isolated, 'models.json'), 'utf8')).toBe('{"providers":{}}')
  expect(existsSync(path.join(isolated, 'mcp.json'))).toBe(false)
  expect(existsSync(path.join(isolated, 'settings.json'))).toBe(false)
  expect(daemon.writes.filter(({ frame }) => Frame.parse(frame).type === 'prompt')).toEqual([
    { sessionId: 'pipe-2', frame: expect.objectContaining({ message: 'first' }) }
  ])
  expect(service.chatPage(created.id).items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'notice', text: expect.stringContaining('独立配置') }),
    expect.objectContaining({ kind: 'assistant', text: 'echo: first' })
  ]))
})

it('stops retrying if the isolated Pi also cannot connect to MCP', async () => {
  vi.mocked(mcpReadyWithin).mockResolvedValueOnce(false).mockResolvedValueOnce(false)
  const created = await service.create('pi', [], undefined, { deferStart: true })
  await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'pi-mcp-unavailable' })
  expect(daemon.spawns).toHaveLength(2)
  expect(daemon.released).toEqual(['pipe-1', 'pipe-2'])
  expect(daemon.writes.some(({ frame }) => Frame.parse(frame).type === 'prompt')).toBe(false)
})

it('does not start a second Pi after the user stops it while MCP is loading', async () => {
  vi.mocked(mcpReadyWithin).mockImplementationOnce((_file, _wait, signal) => new Promise((resolve) => {
    signal?.addEventListener('abort', () => resolve(false), { once: true })
  }))
  const created = await service.create('pi', [], undefined, { deferStart: true })
  const starting = service.continue(created.id).catch((error: unknown) => error)
  await vi.waitFor(() => expect(mcpReadyWithin).toHaveBeenCalled())
  await service.stop(created.id)
  expect(await starting).toMatchObject({ reason: 'chat-start-cancelled' })
  expect(daemon.spawns).toHaveLength(1)
})

it('starts a platform conversation with scoped project tools, a clean environment and MCP readiness intact', async () => {
  service.setChannelTools({ mcp: (id) => ({ command: 'node', args: ['mcp', '--conversation', id, '--tool-set', 'channel'] }), tools: () => ['project_list', 'project_read'] })
  const created = await service.create('pi', [], undefined, { channel: { channelId: '22222222-2222-4222-8222-222222222222', platform: 'slack', asker: 'U1', place: 'C1' } })
  const { args, env } = spawn(0)
  expect(daemon.clean.has(0)).toBe(true)
  expect(args).toEqual(expect.arrayContaining(['--no-builtin-tools', '--no-extensions', '--system-prompt']))
  expect(env.PI_CODING_AGENT_DIR).toContain(path.join('launch', service.stages(created.id)[0]!.id))
  expect(JSON.parse(env[PI_CONFIG_ENV] ?? '{}')).toMatchObject({ lockdown: true, mode: 'readOnly', readTools: ['mcp__antumi__project_list', 'mcp__antumi__project_read'], servers: { antumi: { args: expect.arrayContaining(['--tool-set', 'channel', '--ready-on-list']) } } })
  expect(service.list()).toEqual([])
  await service.send(created.id, 'hello', [], false, false, 'question')
  await settle()
  expect(service.replyOf(created.id, 'question')).toContain('hello')
})

it('forks its session whole from the latest turn', async () => {
  const source = await twoTurns()
  const last = turns(source).at(-1)!
  await service.fork(source, last.stageId, last.id)
  await settle()
  expect(spawn(1).args).toEqual(expect.arrayContaining(['--fork', '/home/user/.pi/agent/sessions/--work--/pipe-1.jsonl']))
})

it('starts a fork from an earlier turn afresh, with the chat up to it as a handoff', async () => {
  const source = await twoTurns()
  const first = turns(source)[0]!
  await service.fork(source, first.stageId, first.id)
  await settle()
  expect(spawn(1).args).not.toContain('--fork')
  expect(spawn(1).args).not.toContain('--session')
})

it('retries a truncated turn after compaction by restarting Pi on the same session', async () => {
  const created = await service.create('pi', [])
  nextPromptOutcome = 'truncated'
  await service.send(created.id, 'write full summary')
  await settle()

  const before = service.chatPage(created.id).items
  expect(before.filter((item) => item.kind === 'assistant').map((item) => item.text)).toEqual(['partial: write full summary'])
  expect(turns(created.id)).toEqual([expect.objectContaining({ state: 'interrupted', error: '输出达到长度上限' })])
  const retryNotice = before.find((item) => item.kind === 'notice' && item.action?.kind === 'retryTurn')
  expect(retryNotice).toBeDefined()

  await service.retryTurn(created.id, retryNotice!.stageId, retryNotice!.id)
  await settle()

  expect(daemon.spawns).toHaveLength(2)
  expect(spawn(1).args).toEqual(expect.arrayContaining(['--session', '/home/user/.pi/agent/sessions/--work--/pipe-1.jsonl']))
  const after = service.chatPage(created.id).items
  expect(after.filter((item) => item.kind === 'assistant').map((item) => item.text)).toEqual(['partial: write full summary', 'echo: write full summary'])
  expect(turns(created.id).map((turn) => turn.state)).toEqual(['interrupted', 'completed'])
  expect(after.find((item) => item.id === retryNotice!.id)).toMatchObject({ kind: 'notice', level: 'info', action: null })
})
