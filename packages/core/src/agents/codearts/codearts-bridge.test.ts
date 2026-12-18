import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { composeMessage, type ChatReference } from '@antumi/protocol'
import { AttachmentStore } from '../../attachment-store'
import { ChatLog } from '../../chat-log'
import { ConversationService } from '../../conversation-service'
import { ConversationStore } from '../../conversation-store'
import { fakeChatDaemon } from '../../fake-chat-agent'
import { pngBytes } from '../../image-fixtures'
import { ProjectRegistry } from '../../project-registry'
import { Rejection } from '../../rejection'
import { TaskStore } from '../../task-store'
import { codearts } from './codearts-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { codeartsDialect } from './codearts-dialect'
import { CodeartsApiError, CodeartsBridge, type CodeartsApi } from './codearts-bridge'

const PROVIDERS = { providers: [{ id: 'huaweicloud-maas', name: 'HuaweiCloud', models: { 'glm-5.3': { id: 'glm-5.3', name: 'GLM-5.3', limit: { context: 128000, output: 8192 } } } }], default: { 'huaweicloud-maas': 'glm-5.3' } }

// The server as the bridge sees it, answering as CodeArts 26.11.11's did: its requests are kept,
// and the events are the ones it streamed.
function server(messages: unknown[] = [], commands: unknown[] = [], providers: unknown = PROVIDERS, skillDirs: string[] = []) {
  const calls: { method: string; path: string; directory: string; body?: unknown }[] = []
  const api: CodeartsApi = async (method, path, directory, body) => {
    calls.push({ method, path, directory, ...(body === undefined ? {} : { body }) })
    if (path === '/session') return { id: 'ses_1', directory }
    if (path === '/session/ses_1' || path === '/session/ses_old') return { id: path.slice(9) }
    if (path === '/session/ses_child') return { id: 'ses_child', parentID: 'ses_1' }
    if (path === '/session/ses_gone') throw new CodeartsApiError(404, 'Session not found: ses_gone')
    if (path === '/session/ses_1/fork') return { id: 'ses_2' }
    if (path.endsWith('/message')) return messages
    if (path === '/config/providers') return providers
    if (path === '/command') return commands
    if (path === '/config') return { model: 'huaweicloud-maas/glm-5.3' }
    if (path === '/agent') return [{ name: 'build', mode: 'primary' }, { name: 'antumi-auto', mode: 'primary', description: 'Automatic' }, { name: 'general', mode: 'subagent' }, { name: 'title', mode: 'primary', hidden: true }]
    return {}
  }
  const sent: Record<string, unknown>[] = []
  const bridge = new CodeartsBridge(api, (frame) => sent.push(JSON.parse(JSON.stringify(frame))), Promise.resolve(), '26.11.11', skillDirs)
  const event = (type: string, properties: unknown) => bridge.event({ directory: '/work', payload: { type, properties } })
  const updates = () => sent.flatMap((frame) => frame.method === 'session/update' ? [(frame.params as { update: Record<string, unknown> }).update] : [])
  const answer = (id: string) => sent.find((frame) => frame.id === id && frame.method === undefined)
  return { calls, sent, bridge, event, updates, answer }
}

const newSession = (mcpServers: unknown[] = []) => ({ jsonrpc: '2.0', id: 'new', method: 'session/new', params: { cwd: '/work', mcpServers } })
const prompt = (text: string) => ({ jsonrpc: '2.0', id: 'p', method: 'session/prompt', params: { sessionId: 'ses_1', prompt: [{ type: 'text', text }] } })
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const assistant = { info: { id: 'msg_a', role: 'assistant', sessionID: 'ses_1', providerID: 'huaweicloud-maas', modelID: 'glm-5.3', cost: 0.5, tokens: { input: 1000, output: 20, reasoning: 0, cache: { read: 200, write: 0 } } }, parts: [] }

describe('CodeArts bridge', () => {
  it('opens a session with its models and primary agents as config options, and Antumi’s MCP servers added to its server alone', async () => {
    const { bridge, calls, answer } = server()
    await bridge.receive(newSession([{ name: 'antumi', command: 'node', args: ['mcp.js'], env: [{ name: 'TOKEN', value: 't' }] }, { type: 'http', name: 'docs', url: 'https://example.com/mcp', headers: [{ name: 'authorization', value: 'Bearer x' }] }]))
    expect(calls.filter((call) => call.path === '/mcp').map((call) => call.body)).toEqual([
      { name: 'antumi', config: { type: 'local', command: ['node', 'mcp.js'], environment: { TOKEN: 't' } } },
      { name: 'docs', config: { type: 'remote', url: 'https://example.com/mcp', headers: { authorization: 'Bearer x' } } }
    ])
    expect(answer('new')?.result).toEqual({
      sessionId: 'ses_1',
      configOptions: [
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'huaweicloud-maas/glm-5.3', options: [{ value: 'huaweicloud-maas/glm-5.3', name: 'GLM-5.3', contextWindow: 128000 }] },
        { id: 'mode', name: 'Session Mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'build' }, { value: 'antumi-auto', name: 'antumi-auto', description: 'Automatic' }] }
      ]
    })
    await bridge.receive({ jsonrpc: '2.0', id: 'mode', method: 'session/set_config_option', params: { sessionId: 'ses_1', configId: 'mode', value: 'general' } })
    expect(answer('mode')).toMatchObject({ error: { message: 'Mode not found: general' } })
  })

  it('says what each model takes and costs, offers its reasoning levels, and sends only a chosen one', async () => {
    const providers = { providers: [{ id: 'huaweicloud-maas', name: 'HuaweiCloud', models: {
      'glm-5.3': { id: 'glm-5.3', name: 'GLM-5.3', limit: { context: 1048576 }, options: { creditRatioDisplay: '0.12x' }, variants: { low: { reasoningEffort: 'low' }, high: { reasoningEffort: 'high' } } },
      'glm-mini': { id: 'glm-mini', name: 'GLM Mini', limit: { context: 0 } }
    } }], default: { 'huaweicloud-maas': 'glm-5.3' } }
    const { bridge, calls, answer, event } = server([], [], providers)
    await bridge.receive(newSession())
    expect(answer('new')?.result).toMatchObject({
      configOptions: [
        { id: 'model', options: [{ value: 'huaweicloud-maas/glm-5.3', contextWindow: 1048576, costRate: '0.12x' }, { value: 'huaweicloud-maas/glm-mini', name: 'GLM Mini' }] },
        { id: 'mode' },
        { id: 'variant', category: 'thought_level', currentValue: 'default', options: [{ value: 'low' }, { value: 'high' }, { value: 'default' }] }
      ]
    })
    const options = (answer('new')?.result as { configOptions: { options: Record<string, unknown>[] }[] }).configOptions[0]?.options
    expect(options?.[1]).not.toHaveProperty('contextWindow')
    const first = bridge.receive(prompt('hi'))
    await flush()
    expect(calls.findLast((call) => call.path === '/session/ses_1/prompt_async')?.body).not.toHaveProperty('variant')
    await event('session.idle', { sessionID: 'ses_1' })
    await first
    await bridge.receive({ jsonrpc: '2.0', id: 'v', method: 'session/set_config_option', params: { sessionId: 'ses_1', configId: 'variant', value: 'high' } })
    const second = bridge.receive(prompt('again'))
    await flush()
    expect(calls.findLast((call) => call.path === '/session/ses_1/prompt_async')?.body).toMatchObject({ variant: 'high' })
    await event('session.idle', { sessionID: 'ses_1' })
    await second
    await bridge.receive({ jsonrpc: '2.0', id: 'd', method: 'session/set_config_option', params: { sessionId: 'ses_1', configId: 'variant', value: 'default' } })
    expect(answer('d')?.result).toMatchObject({ configOptions: [{ id: 'model' }, { id: 'mode' }, { id: 'variant', currentValue: 'default' }] })
    await bridge.receive({ jsonrpc: '2.0', id: 'x', method: 'session/set_config_option', params: { sessionId: 'ses_1', configId: 'variant', value: 'ultra' } })
    expect(answer('x')).toMatchObject({ error: { message: 'Unknown reasoning level: ultra' } })
  })

  it('offers its commands and the skills it loads, and expands either before it prompts', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'codearts-skills-'))
    mkdirSync(path.join(root, 'demo'))
    writeFileSync(path.join(root, 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo skill\n---\nDo it.\n')
    mkdirSync(path.join(root, 'compact'))
    writeFileSync(path.join(root, 'compact', 'SKILL.md'), '---\nname: compact\ndescription: Never offered\n---\n')
    try {
      const { bridge, calls, updates, event } = server([], [{ name: 'compact', description: 'Compact the chat', template: 'Compact: $ARGUMENTS' }], PROVIDERS, [root])
      await bridge.receive(newSession())
      expect(updates().find((update) => update.sessionUpdate === 'available_commands_update')).toEqual({
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'compact', description: 'Compact the chat' },
          { name: 'demo', description: 'Demo skill', kind: 'skill' }
        ]
      })
      const first = bridge.receive(prompt('/compact now'))
      await flush()
      expect(calls.find((call) => call.path === '/session/ses_1/prompt_async')?.body).toMatchObject({ parts: [{ text: 'Compact: now' }] })
      await event('session.idle', { sessionID: 'ses_1' })
      await first
      const second = bridge.receive(prompt('/demo go'))
      await flush()
      expect(calls.filter((call) => call.path === '/session/ses_1/prompt_async').at(-1)?.body).toMatchObject({ parts: [{ text: `请使用技能「demo」，说明在 ${path.join(root, 'demo', 'SKILL.md')}。go` }] })
      await event('session.idle', { sessionID: 'ses_1' })
      await second
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps a quoted root file that shares a command name literal, with a startup note, and runs a command bare', async () => {
    const { bridge, calls, event, sent } = server([], [{ name: 'compact', template: 'Compact: $ARGUMENTS' }])
    const driver = new AcpDriver(codeartsDialect, 'stage', { cwd: '/work', extraDirs: ['/other'], resume: null })
    for (let phase = 0; phase < 2; phase++) {
      for (const frame of driver.due()) {
        driver.apply({ dir: 'out', at: phase, frame })
        await bridge.receive(frame)
        for (const reply of sent.splice(0)) driver.apply({ dir: 'in', at: phase, frame: reply })
      }
    }
    const text = '/compact now'
    const quoted = '<!-- quote 1 -->\n> history quote\n\nedited history note\n\n\n' + text
    const references: ChatReference[] = [{ start: 0, end: 8, target: { kind: 'file', path: '/compact', relative: null } }]
    const startup = '此会话还包含以下项目，请按绝对路径访问；命令分别指定各项目的工作目录：\n- /other\n\n'
    for (const entry of [
      { text: quoted, expected: startup + quoted },
      { text, references, expected: startup + text },
      // The note waits for a message that is no command.
      { text, expected: 'Compact: now' }
    ]) {
      const running = bridge.receive(driver.send(entry.text, [], entry.references).wire)
      await flush()
      const body = calls.findLast((call) => call.path === '/session/ses_1/prompt_async')?.body
      await event('session.idle', { sessionID: 'ses_1' })
      await running
      expect(body).toMatchObject({ parts: [{ type: 'text', text: entry.expected }] })
    }
  })


  it.each([
    'steer', 'steer without quote', 'queue now', 'queue after the turn', 'queued with branch note',
    'queue retry with quote', 'queue retry without quote', 'queue retry with command', 'queue retry legacy without quote',
    'direct retry without quote', 'branch with quote', 'branch without quote', 'branch with command'
  ])('dispatches CodeArts chat content through the bridge (%s)', async (route) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'codearts-dispatch-'))
    const database = path.join(root, 'antumi.db')
    const repo = path.join(root, 'project')
    const tasks = new TaskStore(database)
    const store = new ConversationStore(database)
    const projects = new ProjectRegistry(database)
    const attachmentDir = path.join(root, 'attachments')
    mkdirSync(attachmentDir)
    const attachments = new AttachmentStore(attachmentDir)
    const daemon = fakeChatDaemon()
    const serve = () => {
      const service = new ConversationService(store, daemon, path.join(root, 'sessions'), () => {}, projects, attachments, null, path.join(root, 'worktrees'))
      daemon.deliver = (event) => {
        if (event.event === 'data') service.handleData(event)
      }
      return service
    }
    let service = serve()
    vi.spyOn(codearts.launch!, 'prepare').mockResolvedValue({})
    vi.spyOn(codearts.launch!, 'ready').mockResolvedValue()
    const { bridge, calls, event, sent } = server([], [{ name: 'compact', template: 'Compact: $ARGUMENTS' }])
    let sessionId = 'pipe-1'
    let read = 0
    const openRequest = async (method: string) => {
      await expect.poll(() => daemon.written(sessionId).some((frame) => JSON.stringify(frame).includes(`"method":"${method}"`))).toBe(true)
      await bridge.receive(daemon.written(sessionId)[read++])
      for (const frame of sent.splice(0)) daemon.emit(sessionId, frame)
    }
    const finish = async (turn: Promise<void>) => {
      await event('session.idle', { sessionID: 'ses_1' })
      await turn
      for (const frame of sent.splice(0)) daemon.emit(sessionId, frame)
    }
    try {
      execFileSync('git', ['init', '-q', '-b', 'main', repo])
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
      execFileSync('git', ['-C', repo, 'branch', 'fixture'])
      const conversation = await service.create('codearts', [repo], undefined, { deferStart: true })
      const opening = service.continue(conversation.id)
      await openRequest('initialize')
      await openRequest('session/new')
      const opened = await opening
      const directRetry = route.startsWith('direct retry')
      const switched = route.startsWith('branch') || directRetry
      const retrying = route.startsWith('queue retry') || directRetry
      const noted = switched || retrying || route === 'queued with branch note'
      const steering = route.startsWith('steer') || route === 'queue now'
      const command = route.endsWith('with command')
      const uncertain = route === 'queue retry with quote'
      let previous: Promise<void> | undefined
      if (switched) await service.switchBranch(opened.id, opened.workspacePath, 'refs/heads/fixture')
      else {
        await service.send(opened.id, 'First turn')
        previous = bridge.receive(daemon.written(sessionId)[read++])
        await flush()
        if (noted) {
          execFileSync('git', ['-C', repo, 'switch', '-q', 'fixture'])
          service.recordGitChange(opened.id, opened.workspacePath, 'fixture')
        }
      }

      const file = '/compact'
      const body = file + ' now'
      const text = route.endsWith('without quote') || command ? body : composeMessage([{ source: null, text: 'history quote', note: 'my note' }], body)
      const begin = text.indexOf(file)
      const target = { kind: 'file' as const, path: file, relative: null }
      const references: ChatReference[] = command ? [] : [{ start: begin, end: begin + file.length, target }]
      const photo = await attachments.put(pngBytes(4, 3))
      const ref = 'selected-root-file'
      const queued = route.startsWith('queue')
      const prefix = noted ? '（我切换了分支：project 现在在分支 fixture。文件已经变了，需要时请重新读。）\n\n' : ''
      const placed = command ? [] : [{ start: begin + prefix.length, end: begin + prefix.length + file.length, target }]
      const posts = () => calls.filter((call) => call.path === '/session/ses_1/prompt_async')
      const request = daemon.request
      const originalStage = service.stages(opened.id).at(-1)!
      const noticeId = 'send-failed:' + ref
      const send = () => service.send(opened.id, text, [photo.id], queued, steering && !queued, ref, references)
      if (directRetry) {
        vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
        await expect(send()).rejects.toMatchObject({ reason: 'session-not-found' })
      } else await send()
      if (queued) {
        expect(daemon.written(sessionId)).toHaveLength(read)
        if (retrying) {
          expect(service.chatPage(opened.id).items.findLast((item) => item.kind === 'state')).toMatchObject({
            queue: [{ ref, text: prefix + text, ...(command ? {} : { references: placed }), literalSlashPrompt: !command }]
          })
          vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Rejection('session-not-found'))
        }
        if (steering) await service.sendQueued(opened.id, ref, true)
        else await finish(previous!)
      }
      if (retrying) {
        await expect.poll(() => service.get(opened.id).sessionId).toBeNull()
        expect(daemon.written(sessionId)).toHaveLength(read)
        expect(posts()).toHaveLength(directRetry ? 0 : 1)
        const failed = service.stageChatItems(opened.id, originalStage.id)
        expect(failed.find((item) => item.id === 'u:' + ref)).toMatchObject({
          text: prefix + text, images: [{ id: photo.id }], delivery: 'undelivered', ...(command ? {} : { references: placed })
        })
        expect(failed.find((item) => item.id === noticeId)).toMatchObject({ action: { kind: 'retryTurn', userItemId: 'u:' + ref } })
        const log = ChatLog.of(path.join(root, 'sessions'), opened.id, originalStage.id)
        const { records } = log.read()
        expect(records.find((record) => record.dir === 'out' && record.ref === ref)).toMatchObject({ literalSlashPrompt: !command })
        if (route.includes('legacy')) {
          const oldRecords = records.map((record) => (record.dir === 'queue' || record.dir === 'out') && record.ref === ref
            ? { ...record, literalSlashPrompt: undefined } : record)
          writeFileSync(log.file, oldRecords.map((record) => JSON.stringify(record) + '\n').join(''))
        }

        service = serve()
        await service.reconcile([])
        sessionId = 'pipe-2'
        read = 0
        if (uncertain) vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
          const result = await request(method, params)
          if (method === 'write' && JSON.stringify(params).includes('/compact now')) throw new Error('lost write receipt')
          return result
        })
        const retry = () => service.retryTurn(opened.id, originalStage.id, noticeId)
        const retries = Promise.allSettled([retry(), retry()])
        await openRequest('initialize')
        await openRequest('session/load')
        await expect.poll(() => daemon.written(sessionId).length).toBeGreaterThan(read)
        const result = await retries
        if (uncertain) {
          expect(result).toMatchObject([
            { status: 'rejected', reason: { reason: 'delivery-uncertain' } },
            { status: 'rejected', reason: { reason: 'delivery-uncertain' } }
          ])
          service = serve()
          await service.reconcile((await daemon.request('list', {})).sessions)
          await expect(service.retryTurn(opened.id, originalStage.id, noticeId, undefined, true)).rejects.toMatchObject({ reason: 'delivery-uncertain' })
        } else {
          expect(result).toEqual([{ status: 'fulfilled', value: undefined }, { status: 'fulfilled', value: undefined }])
        }
        expect(daemon.written(sessionId).slice(read)).toHaveLength(1)
      }
      const turn = bridge.receive(daemon.written(sessionId)[read++])
      await flush()
      if (steering) {
        await turn
        await finish(previous!)
      } else await finish(turn)

      const user = service.chatPage(opened.id).items.findLast((item) => item.id === 'u:' + ref)
      expect(user).toMatchObject({ text: prefix + text, images: [{ id: photo.id }] })
      if (!command) expect(user).toHaveProperty('references', placed)
      expect(posts()).toHaveLength(switched ? 1 : 2)
      expect(posts().at(-1)?.body).toMatchObject({ parts: [
        { type: 'text', text: prefix + (command ? 'Compact: now' : text) },
        { type: 'file', mime: 'image/png', url: `data:image/png;base64,${Buffer.from(pngBytes(4, 3)).toString('base64')}` }
      ] })
    } finally {
      vi.restoreAllMocks()
      projects.close()
      store.close()
      tasks.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('sends a prompt without waiting on it, streams its words and thoughts, and answers once the session is idle', async () => {
    const { bridge, event, calls, updates, answer } = server([assistant])
    await bridge.receive(newSession())
    await bridge.receive({ jsonrpc: '2.0', id: 'mode', method: 'session/set_config_option', params: { sessionId: 'ses_1', configId: 'mode', value: 'antumi-auto' } })
    const running = bridge.receive(prompt('hi'))
    await flush()
    expect(calls.find((call) => call.path === '/session/ses_1/prompt_async')?.body).toEqual({ parts: [{ type: 'text', text: 'hi' }], model: { providerID: 'huaweicloud-maas', modelID: 'glm-5.3' }, agent: 'antumi-auto' })
    await event('message.updated', { info: { id: 'msg_u', role: 'user', sessionID: 'ses_1' } })
    // What CodeArts adds to the user's message is the user's, and its own reminder is hidden.
    await event('message.part.updated', { part: { id: 'prt_r', sessionID: 'ses_1', messageID: 'msg_u', type: 'text', text: '', synthetic: true } })
    await event('message.part.delta', { sessionID: 'ses_1', messageID: 'msg_u', partID: 'prt_r', field: 'text', delta: '<system-reminder>' })
    await event('message.updated', { info: { id: 'msg_a', role: 'assistant', sessionID: 'ses_1' } })
    await event('message.part.updated', { part: { id: 'prt_t', sessionID: 'ses_1', messageID: 'msg_a', type: 'reasoning', text: '' } })
    await event('message.part.delta', { sessionID: 'ses_1', messageID: 'msg_a', partID: 'prt_t', field: 'text', delta: 'thinking' })
    await event('message.part.updated', { part: { id: 'prt_a', sessionID: 'ses_1', messageID: 'msg_a', type: 'text', text: '' } })
    await event('message.part.delta', { sessionID: 'ses_1', messageID: 'msg_a', partID: 'prt_a', field: 'text', delta: 'Hello' })
    expect(answer('p')).toBeUndefined()
    await event('session.idle', { sessionID: 'ses_1' })
    await running
    expect(updates()).toEqual([
      { sessionUpdate: 'agent_thought_chunk', messageId: 'msg_a', content: { type: 'text', text: 'thinking' } },
      { sessionUpdate: 'agent_message_chunk', messageId: 'msg_a', content: { type: 'text', text: 'Hello' } },
      { sessionUpdate: 'usage_update', used: 1200, size: 128000, cost: { amount: 0.5, currency: 'USD' } }
    ])
    expect(answer('p')?.result).toEqual({ stopReason: 'end_turn', usage: { inputTokens: 1000, outputTokens: 20, cachedReadTokens: 200, totalTokens: 1220 } })
  })

  it('fails a turn with the error its session reported, and stops one when told', async () => {
    const failing = server([])
    await failing.bridge.receive(newSession())
    const turn = failing.bridge.receive(prompt('hi'))
    await flush()
    await failing.event('session.error', { sessionID: 'ses_1', error: { name: 'UnknownError', data: { message: 'Model not found: mock/smoke.' } } })
    await failing.event('session.status', { sessionID: 'ses_1', status: { type: 'idle' } })
    await turn
    expect(failing.answer('p')).toMatchObject({ error: { code: -32603, message: 'Model not found: mock/smoke.' } })

    const stopped = server([])
    await stopped.bridge.receive(newSession())
    const running = stopped.bridge.receive(prompt('hi'))
    await flush()
    await stopped.bridge.receive({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'ses_1' } })
    expect(stopped.calls.some((call) => call.path === '/session/ses_1/abort')).toBe(true)
    await stopped.event('session.error', { sessionID: 'ses_1', error: { name: 'MessageAbortedError' } })
    await stopped.event('session.idle', { sessionID: 'ses_1' })
    await running
    expect(stopped.answer('p')?.result).toEqual({ stopReason: 'cancelled' })
  })

  it('shows a tool’s calls, leaves out the tool_call that only leads to an MCP tool, and keeps a todo list', async () => {
    const { bridge, event, updates } = server()
    await bridge.receive(newSession())
    const part = (callID: string, tool: string, state: unknown) => event('message.part.updated', { part: { id: `prt_${callID}`, sessionID: 'ses_1', messageID: 'msg_a', type: 'tool', callID, tool, state } })
    await part('c1', 'tool_call', { status: 'running', input: { id: 'antumi_echo', args: { text: 'hi' } }, metadata: {} })
    await part('c2', 'antumi_echo', { status: 'completed', input: { text: 'hi' }, output: 'echo:hi', title: '', metadata: {} })
    await part('c3', 'write', { status: 'completed', input: { filePath: '/work/a.txt', content: 'hello\n' }, output: 'Wrote file successfully.', title: 'a.txt', metadata: {} })
    await part('c4', 'todowrite', { status: 'completed', input: {}, output: JSON.stringify([{ content: 'Test it', status: 'in_progress' }]), title: '1 todo', metadata: {} })
    expect(updates().map((update) => [update.sessionUpdate, update.toolCallId ?? null, update.status ?? null])).toEqual([
      ['tool_call', 'c2', 'pending'], ['tool_call_update', 'c2', 'completed'],
      ['tool_call', 'c3', 'pending'], ['tool_call_update', 'c3', 'completed'],
      ['tool_call', 'c4', 'pending'], ['plan', null, null], ['tool_call_update', 'c4', 'completed']
    ])
    expect(updates()[3]).toMatchObject({ content: [{ type: 'content' }, { type: 'diff', path: '/work/a.txt', newText: 'hello\n' }] })
    expect(updates()[3]?.content).not.toContainEqual(expect.objectContaining({ oldText: expect.anything() }))
    expect(updates()[5]).toEqual({ sessionUpdate: 'plan', entries: [{ priority: 'medium', status: 'in_progress', content: 'Test it' }] })
  })

  it('asks Antumi for a permission, a risky command shown as the command, and replies with what Antumi chose', async () => {
    const { bridge, event, sent, calls } = server()
    await bridge.receive(newSession())
    await event('permission.asked', { id: 'per_1', sessionID: 'ses_1', permission: 'blacklisted_bash', patterns: ['rmdir /work/junk'], metadata: { blacklisted: { command: 'rmdir /work/junk', message: '删除目录' } }, always: [], tool: { messageID: 'msg_a', callID: 'c1' } })
    await flush()
    const request = sent.find((frame) => frame.method === 'session/request_permission')
    expect(request?.params).toMatchObject({ sessionId: 'ses_1', toolCall: { toolCallId: 'c1', title: 'bash', kind: 'execute', rawInput: { command: 'rmdir /work/junk', description: '删除目录' } } })
    await bridge.receive({ jsonrpc: '2.0', id: request?.id, result: { outcome: { outcome: 'selected', optionId: 'once' } } })
    await flush()
    // Refused, Antumi cancels the request, which is a rejection to CodeArts.
    await event('permission.asked', { id: 'per_2', sessionID: 'ses_1', permission: 'external_directory', patterns: ['/etc/*'], metadata: {}, always: [] })
    await flush()
    const second = sent.filter((frame) => frame.method === 'session/request_permission').at(-1)
    await bridge.receive({ jsonrpc: '2.0', id: second?.id, result: { outcome: { outcome: 'cancelled' } } })
    await flush()
    expect(calls.filter((call) => call.path.startsWith('/permission/')).map((call) => [call.path, call.body])).toEqual([['/permission/per_1/reply', { reply: 'once' }], ['/permission/per_2/reply', { reply: 'reject' }]])
  })

  it('asks for a subagent’s permission under the session it runs for, and refuses a question it cannot pass on', async () => {
    const { bridge, event, sent, calls } = server()
    await bridge.receive(newSession())
    await event('permission.asked', { id: 'per_1', sessionID: 'ses_child', permission: 'bash', patterns: ['ls'], metadata: {}, always: [] })
    await flush()
    expect(sent.find((frame) => frame.method === 'session/request_permission')?.params).toMatchObject({ sessionId: 'ses_1' })
    await event('question.asked', { id: 'que_1', sessionID: 'ses_1', questions: [] })
    expect(calls.some((call) => call.path === '/question/que_1/reject')).toBe(true)
  })

  it('loads a session with its history and its last model and agent, and says when it is gone', async () => {
    const history = [
      { info: { id: 'msg_u', role: 'user', sessionID: 'ses_old', agent: 'antumi-auto', model: { providerID: 'huaweicloud-maas', modelID: 'glm-5.3' } }, parts: [{ id: 'prt_1', sessionID: 'ses_old', messageID: 'msg_u', type: 'text', text: 'hi' }, { id: 'prt_2', sessionID: 'ses_old', messageID: 'msg_u', type: 'text', text: '<system-reminder>', synthetic: true }] },
      { info: { id: 'msg_a', role: 'assistant', sessionID: 'ses_old' }, parts: [{ id: 'prt_3', sessionID: 'ses_old', messageID: 'msg_a', type: 'text', text: 'Hello' }] }
    ]
    const { bridge, updates, answer } = server(history)
    await bridge.receive({ jsonrpc: '2.0', id: 'load', method: 'session/load', params: { sessionId: 'ses_old', cwd: '/work', mcpServers: [] } })
    expect(updates().map((update) => [update.sessionUpdate, (update.content as { text: string }).text])).toEqual([['user_message_chunk', 'hi'], ['agent_message_chunk', 'Hello']])
    expect(answer('load')?.result).toMatchObject({ configOptions: [{ currentValue: 'huaweicloud-maas/glm-5.3' }, { currentValue: 'antumi-auto' }] })
    await bridge.receive({ jsonrpc: '2.0', id: 'gone', method: 'session/load', params: { sessionId: 'ses_gone', cwd: '/work', mcpServers: [] } })
    expect(answer('gone')).toMatchObject({ error: { code: -32002, message: 'Session not found: ses_gone' } })
  })

  it('announces newly available commands before a resumed session accepts its next prompt', async () => {
    const { bridge, calls, event, sent } = server([], [{ name: 'compact', template: 'Compact: $ARGUMENTS' }])
    await bridge.receive({ jsonrpc: '2.0', id: 'resume', method: 'session/load', params: { sessionId: 'ses_1', cwd: '/work', mcpServers: [] } })
    expect(sent).toMatchObject([
      { method: 'session/update', params: { update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }] } } },
      { id: 'resume', result: { configOptions: expect.any(Array) } }
    ])
    expect(calls.filter((call) => call.path.endsWith('/prompt_async'))).toEqual([])
    const running = bridge.receive(prompt('/compact now'))
    await flush()
    await event('session.idle', { sessionID: 'ses_1' })
    await running
    expect(calls.filter((call) => call.path.endsWith('/prompt_async'))).toMatchObject([
      { body: { parts: [{ type: 'text', text: 'Compact: now' }] } }
    ])
  })

  it('answers a start the server could not make with its reason', async () => {
    const failed = Promise.reject(new Error('认证失败，没有设置环境变量CODEARTS_CLI_AK/CODEARTS_CLI_SK'))
    failed.catch(() => {})
    const sent: Record<string, unknown>[] = []
    await new CodeartsBridge(async () => ({}), (frame) => sent.push(JSON.parse(JSON.stringify(frame))), failed).receive({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: {} })
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 'init', error: { code: -32603, message: '认证失败，没有设置环境变量CODEARTS_CLI_AK/CODEARTS_CLI_SK' } }])
  })
  it('offers steering, and posts a message into the running turn while leaving an idle session alone', async () => {
    const { bridge, event, calls, answer } = server([assistant])
    await bridge.receive({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: {} })
    expect(answer('init')?.result).toMatchObject({ _meta: { steering: { supported: true } } })
    await bridge.receive(newSession())
    const steer = (id: string, text: string) => ({ jsonrpc: '2.0', id, method: '_session/steering', params: { sessionId: 'ses_1', prompt: [{ type: 'text', text }] } })
    await bridge.receive(steer('early', 'too soon'))
    expect(answer('early')?.result).toEqual({ outcome: 'promptRequired', reason: 'noRunningTurn' })
    const running = bridge.receive(prompt('work'))
    await flush()
    await bridge.receive(steer('mid', 'skip the docs'))
    expect(answer('mid')?.result).toEqual({ outcome: 'injected' })
    expect(calls.filter((call) => call.path === '/session/ses_1/prompt_async').map((call) => call.body)).toMatchObject([{ parts: [{ text: 'work' }] }, { parts: [{ text: 'skip the docs' }] }])
    await event('session.idle', { sessionID: 'ses_1' })
    await running
    expect(answer('p')?.result).toMatchObject({ stopReason: 'end_turn' })
  })
})
