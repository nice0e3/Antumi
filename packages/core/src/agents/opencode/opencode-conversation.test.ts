import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AttachmentStore } from '../../attachment-store'
import { ConversationService } from '../../conversation-service'
import { ConversationStore } from '../../conversation-store'
import { fakeChatDaemon } from '../../fake-chat-agent'
import { ProjectRegistry } from '../../project-registry'
import { TaskStore } from '../../task-store'
import { writePrivateJson } from '@antumi/protocol/node'
import { NO_FILES_TO_REWIND } from '../../chat-driver'
import { opencodeApi } from './opencode-cli'

vi.mock('./opencode-cli', async (original) => ({ ...await original<object>(), requireOpenCode: vi.fn(async () => '/fake/opencode'), opencodeCatalog: vi.fn(async () => null), opencodeApi: vi.fn() }))
const Frame = z.looseObject({ id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(), params: z.unknown().optional() })
const configOptions = [{ id: 'mode', name: 'Session Mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }, { value: 'antumi-auto', name: 'antumi-auto' }, { value: 'plan', name: 'Plan' }, { value: 'antumi-readonly', name: 'antumi-readonly' }] }]
let root: string
let tasks: TaskStore
let store: ConversationStore
let projects: ProjectRegistry
let service: ConversationService
let daemon: ReturnType<typeof fakeChatDaemon>
let sessions: number
// What the fake OpenCode keeps of each session: its user messages as they came over the wire (the
// start note ahead of the first), each answered by a message of its own with the next id.
let kept: Map<string, Array<{ id: string; text: string }>>
let messages: number
let files: Array<{ file: string; additions: number; deletions: number }>
const api = vi.mocked(opencodeApi)
const id = (n: number) => `msg_${String(n).padStart(3, '0')}`
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'antumi-opencode-conversation-'))
  const database = path.join(root, 'antumi.db')
  tasks = new TaskStore(database); store = new ConversationStore(database); projects = new ProjectRegistry(database)
  mkdirSync(path.join(root, 'attachments'))
  sessions = 0
  kept = new Map()
  messages = 0
  files = [{ file: 'a.txt', additions: 1, deletions: 1 }]
  api.mockReset()
  api.mockImplementation(async (method, url, _cwd, body) => {
    const [, session, rest] = /^\/api\/session\/([^/]+)\/([^?]+)/.exec(url) ?? []
    const users = kept.get(session ?? '') ?? []
    if (method === 'GET' && rest === 'message') return { data: users.map((user) => ({ ...user, type: 'user' })), cursor: { previous: null, next: null } }
    if (method === 'GET' && rest === 'diff') return { data: files.map((file) => ({ ...file, patch: '', status: 'modified' })) }
    if (method === 'POST' && rest === 'revert/stage') return { data: { ...z.object({ messageID: z.string() }).parse(body), files: z.object({ files: z.boolean() }).parse(body).files ? files : [] } }
    if (method === 'POST' && rest === 'revert/commit') {
      const staged = api.mock.calls.findLast(([verb, path]) => verb === 'POST' && path.endsWith('/revert/stage'))
      const from = z.object({ messageID: z.string() }).parse(staged?.[3]).messageID
      kept.set(session ?? '', users.filter((user) => user.id < from))
      return null
    }
    throw new Error(`unexpected ${method} ${url}`)
  })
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
    // OpenCode loads Antumi's MCP server from its config, which reports once it has the tools.
    if (method === 'spawnPipe') {
      const { env } = z.object({ env: z.record(z.string(), z.string()) }).parse(params)
      const config = z.object({ mcp: z.object({ servers: z.object({ antumi: z.object({ command: z.array(z.string()) }) }) }) }).parse(JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}'))
      const command = config.mcp.servers.antumi.command
      await writePrivateJson(command[command.indexOf('--ready-file') + 1]!, { ready: true })
    }
    if (method !== 'write') return result
    const write = z.object({ sessionId: z.string(), data: z.string() }).parse(params)
    for (const line of write.data.split('\n').filter(Boolean)) {
      const frame = Frame.parse(JSON.parse(line))
      const reply = (body: unknown) => queueMicrotask(() => daemon.emit(write.sessionId, { id: frame.id, result: body }))
      if (frame.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { additionalDirectories: {}, fork: {} } }, authMethods: [{ id: 'opencode-login' }] })
      else if (frame.method === 'authenticate') reply({})
      else if (frame.method === 'session/new' || frame.method === 'session/fork') {
        const sessionId = `ses_${++sessions}`
        reply({ sessionId, configOptions })
        queueMicrotask(() => daemon.emit(write.sessionId, {
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'available_commands_update',
              availableCommands: [
                { name: 'goal', description: 'keep working until an objective is met [pause|resume|clear]' },
                { name: 'compact', description: 'Compact the session' }
              ]
            }
          }
        }))
      }
      else if (frame.method === 'session/load') reply({ configOptions })
      else if (frame.method === 'session/set_config_option') reply({ configOptions })
      else if (frame.method === 'session/prompt') {
        const prompt = z.object({ sessionId: z.string(), prompt: z.array(z.object({ text: z.string() })) }).parse(frame.params)
        const text = prompt.prompt.map((part) => part.text).join('')
        kept.set(prompt.sessionId, [...kept.get(prompt.sessionId) ?? [], { id: id(++messages), text }])
        if (text.trim().startsWith('/goal ')) {
          queueMicrotask(() => daemon.emit(write.sessionId, { id: frame.id, result: { stopReason: 'end_turn' } }))
          continue
        }
        const reply = id(++messages)
        queueMicrotask(() => {
          daemon.emit(write.sessionId, { method: 'session/update', params: { sessionId: prompt.sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: reply, content: { type: 'text', text: `echo: ${prompt.prompt.at(-1)?.text}` } } } })
          daemon.emit(write.sessionId, { id: frame.id, result: { stopReason: 'end_turn' } })
        })
      }
    }
    return result
  }
})

afterEach(() => { projects.close(); store.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })

const opened = (sessionId: string) => daemon.written(sessionId).map((frame) => Frame.parse(frame)).filter((frame) => ['session/new', 'session/load', 'session/fork'].includes(frame.method ?? ''))
const turns = (id: string) => service.chatPage(id).items.filter((item) => item.kind === 'turn')

async function twoTurns(): Promise<string> {
  const created = await service.create('opencode', [])
  await service.send(created.id, 'first'); await settle()
  await service.send(created.id, 'second'); await settle()
  expect(turns(created.id)).toHaveLength(2)
  return created.id
}

it('starts OpenCode with the agents Antumi adds and its MCP server, reporting once listed, in its environment', async () => {
  await service.create('opencode', [])
  const env = z.object({ env: z.record(z.string(), z.string()) }).parse(daemon.spawns[0]).env
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}')
  expect(config.agents).toHaveProperty('antumi-readonly')
  expect(config.mcp.servers.antumi).toMatchObject({ codemode: false, command: expect.arrayContaining(['--ready-on-list']) })
})

it('names Antumi\'s tools in its start note as OpenCode lists them, server name first', async () => {
  service.setDelegationAvailable(() => true)
  const created = await service.create('opencode', [])
  await service.send(created.id, 'who can help?'); await settle()
  const note = kept.get('ses_1')![0]!.text
  for (const tool of ['antumi_agent_list', 'antumi_agent_dispatch', 'antumi_agent_status', 'antumi_team_list', 'antumi_team_dispatch']) {
    expect(note).toContain(`antumi_${tool}`)
    expect(note).not.toMatch(new RegExp(`(?<!antumi_)${tool}`))
  }
})

it('forks its session whole from the latest turn, which then holds all the fork shows', async () => {
  const source = await twoTurns()
  const last = turns(source).at(-1)!
  const forked = await service.fork(source, last.stageId, last.id)
  await settle()
  expect(opened('pipe-2')).toEqual([expect.objectContaining({ method: 'session/fork', params: expect.objectContaining({ sessionId: 'ses_1' }) })])
  expect(service.stages(forked.id).at(-1)?.providerSessionId).toBe('ses_2')
})

it('starts a fork from an earlier turn afresh, with the chat up to it as a handoff', async () => {
  const source = await twoTurns()
  const first = turns(source)[0]!
  await service.fork(source, first.stageId, first.id)
  await settle()
  expect(opened('pipe-2')).toEqual([expect.objectContaining({ method: 'session/new' })])
})

it('starts a fork from before the latest message afresh: the session holds what came after', async () => {
  const source = await twoTurns()
  const said = service.chatPage(source).items.filter((item) => item.kind === 'user').at(-1)!
  await service.fork(source, said.stageId, said.id)
  await settle()
  expect(opened('pipe-2')).toEqual([expect.objectContaining({ method: 'session/new' })])
})

const userTexts = (conversation: string) => service.chatPage(conversation).items.flatMap((item) => (item.kind === 'user' ? [item.text] : []))
const userItem = (conversation: string, text: string) => service.chatPage(conversation).items.find((item) => item.kind === 'user' && item.text === text)!
const notices = (conversation: string) => service.chatPage(conversation).items.flatMap((item) => (item.kind === 'notice' ? [item.text] : []))

it('edits a message where it is: its session taken back with the files once its process has stopped, then resumed with the edit', async () => {
  const source = await twoTurns()
  const second = userItem(source, 'second')
  expect(await service.rewindCheck(source, second.stageId, second.id)).toEqual({ inPlace: true, reason: null, files: true, preview: { canRewind: true, files: [expect.stringMatching(/a\.txt$/)], insertions: 1, deletions: 1, error: null } })
  expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true)
  expect(api.mock.calls.at(-1)?.[1]).toBe('/api/session/ses_1/diff?from=msg_003')

  const running: Array<string | null> = []
  api.mockImplementation(((wrapped) => async (...args: Parameters<typeof opencodeApi>) => { running.push(service.get(source).sessionId); return wrapped(...args) })(api.getMockImplementation()!))
  await service.rewind(source, second.stageId, second.id, 'second, better', [], undefined, true)
  await settle()
  expect(api.mock.calls.filter(([method]) => method === 'POST')).toEqual([
    ['POST', '/api/session/ses_1/revert/stage', expect.any(String), { messageID: 'msg_003', files: true }],
    ['POST', '/api/session/ses_1/revert/commit', expect.any(String)]
  ])
  expect(running.every((sessionId) => sessionId === null)).toBe(true)
  // The same OpenCode session goes on, holding the first message and the edit.
  expect(opened('pipe-2')).toEqual([expect.objectContaining({ method: 'session/load', params: expect.objectContaining({ sessionId: 'ses_1' }) })])
  expect(kept.get('ses_1')?.map((user) => user.text.split('\n\n').at(-1))).toEqual(['first', 'second, better'])
  expect(userTexts(source)).toEqual(['first', 'second, better'])
  expect(service.chatPage(source).items.flatMap((item) => (item.kind === 'assistant' ? [item.text.split('\n\n').at(-1)] : []))).toEqual(['first', 'second, better'])
  expect(notices(source)).toContain('已撤回 1 个文件的改动')
  expect(store.list()).toHaveLength(1)
})

it('edits the first message, sent with Antumi\'s note ahead of it, and the session alone where the files are left', async () => {
  const source = await twoTurns()
  const first = userItem(source, 'first')
  expect(kept.get('ses_1')?.[0]?.text).toMatch(/\n\nfirst$/)
  await service.rewind(source, first.stageId, first.id, 'first, better')
  await settle()
  expect(api.mock.calls.find(([method]) => method === 'POST')).toEqual(['POST', '/api/session/ses_1/revert/stage', expect.any(String), { messageID: 'msg_001', files: false }])
  expect(userTexts(source)).toEqual(['first, better'])
  expect(notices(source).some((text) => text.includes('撤回'))).toBe(false)
})

it('says so where there were no file changes to put back', async () => {
  const source = await twoTurns()
  files = []
  const second = userItem(source, 'second')
  expect((await service.rewindCheck(source, second.stageId, second.id)).preview).toMatchObject({ canRewind: true, files: [] })
  await service.rewind(source, second.stageId, second.id, 'again', [], undefined, true)
  await settle()
  expect(notices(source)).toContain(NO_FILES_TO_REWIND)
})

it('forks instead, saying why, where the message cannot be placed in its session', async () => {
  const source = await twoTurns()
  kept.set('ses_1', [{ id: 'msg_001', text: 'something else' }, { id: 'msg_003', text: 'and another' }])
  const second = userItem(source, 'second')
  // OpenCode forks its session only whole, which holds what came after the message.
  expect(await service.rewindCheck(source, second.stageId, second.id)).toEqual({ inPlace: false, reason: '没能在 OpenCode 的会话里对上这条消息', files: false, preview: null, forkHandoff: true })
  await expect(service.rewind(source, second.stageId, second.id, 'again')).rejects.toMatchObject({ reason: 'rewind-unsupported' })
  expect(userTexts(source)).toEqual(['first', 'second'])
  expect(api.mock.calls.some(([method]) => method === 'POST')).toBe(false)
})

it('leaves the chat as it was where OpenCode fails to take its session back', async () => {
  const source = await twoTurns()
  const second = userItem(source, 'second')
  const working = api.getMockImplementation()!
  api.mockImplementation(async (method, url, cwd, body) => (method === 'POST' ? Promise.reject(new Error('database is locked')) : working(method, url, cwd, body)))
  await expect(service.rewind(source, second.stageId, second.id, 'again')).rejects.toMatchObject({ reason: 'rewind-failed', message: 'OpenCode 没能回退会话：database is locked' })
  expect(userTexts(source)).toEqual(['first', 'second'])
  expect(service.get(source).sessionId).toBeNull()
})

it('shows a background-status notice when OpenCode /goal returns end_turn without streaming updates', async () => {
  const created = await service.create('opencode', [])
  await service.send(created.id, '/goal Create hello.txt')
  await settle()
  expect(kept.get('ses_1')?.[0]?.text).toBe('/goal Create hello.txt')
  expect(turns(created.id)).toMatchObject([{ state: 'completed', error: null }])
  expect(notices(created.id)).toEqual([expect.stringContaining('OpenCode 在后台执行')])
  expect(service.get(created.id).chat?.turn).toBe('idle')
})
