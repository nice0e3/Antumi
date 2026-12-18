import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'
import type { ChatDriver, ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { qoder, qodercn, qoderMemoryArgs } from './qoder-adapter'
import { qoderDialect, qodercnDialect } from './qoder-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame })
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))

const session = read('qoder-session')
const mcpCancel = read('qoder-mcp-cancel')
const question = read('qoder-question')
const resumed = read('qoder-resume')
const lost = read('qoder-session-lost')
const unsignedGlobal = read('qoder-auth')
const cnSession = read('qodercn-session')
const cnResumed = read('qodercn-resume')
const unsignedCn = read('qodercn-auth')

const OPTIONS: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const items = <K extends ChatItem['kind']>(driver: Pick<ChatDriver, 'items'>, kind: K) =>
  driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

const replay = (dialect: typeof qoderDialect, records: z.infer<typeof Record>[], extra: Partial<ChatStageOptions> = {}) => {
  const driver = new AcpDriver(dialect, 'stage', { ...OPTIONS, ...extra })
  records.forEach((record) => driver.apply(record))
  return driver
}

function opened(dialect: typeof qoderDialect, records: z.infer<typeof Record>[], sessionIdPrefix: string, extra: Partial<ChatStageOptions> = {}) {
  const driver = new AcpDriver(dialect, 'stage', { ...OPTIONS, ...extra })
  const ready = records.findIndex((record) => record.dir === 'in' && record.frame.id === `${sessionIdPrefix}-session`)
  records.slice(0, ready + 1).forEach((record) => driver.apply(record))
  return driver
}

describe('Qoder Global & Qoder CN ACP', () => {
  it('opens a Qoder Global session, declares form elicitation, maps four modes, and hides dontAsk', () => {
    expect(session[0]!.frame).toMatchObject({ method: 'initialize', params: { clientCapabilities: { elicitation: { form: {} } } } })
    const driver = opened(qoderDialect, session, 'qoder')
    expect(driver.ready()).toBe(true)
    const state = items(driver, 'state').at(-1)
    expect(state).toMatchObject({
      permissionMode: 'ask',
      permissionModes: ['ask', 'acceptEdits', 'auto', 'bypass'],
      model: 'auto'
    })
    expect(state?.models.length).toBeGreaterThan(1)
    expect(driver.setOption('permissionMode', 'acceptEdits')).toMatchObject([{ method: 'session/set_config_option', params: { configId: 'mode', value: 'acceptEdits' } }])
    expect(() => driver.setOption('permissionMode', 'plan')).toThrow()
    expect(() => driver.setOption('permissionMode', 'readOnly')).toThrow()
    expect(opened(qoderDialect, session, 'qoder', { allowBypass: true }).setOption('permissionMode', 'bypass')).toMatchObject([{ params: { configId: 'mode', value: 'yolo' } }])
  })

  it('replays approved and denied edits in Qoder Global', () => {
    const driver = replay(qoderDialect, session)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'user')).toHaveLength(2)
    expect(items(driver, 'approval')).toMatchObject([
      {
        title: 'Edit approved.txt',
        resolution: 'allowed',
        chosen: 'proceed_once',
        choices: [
          { id: 'proceed_always', decision: 'allowForSession' },
          { id: 'proceed_once', decision: 'allow' },
          { id: 'cancel', decision: 'deny' }
        ]
      },
      { title: 'Edit denied.txt', resolution: 'cancelled', chosen: null }
    ])
    expect(items(driver, 'tool')).toMatchObject([
      { name: 'fileChange', status: 'done' },
      { name: 'fileChange', status: 'failed' }
    ])
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed', 'completed'])

    // Explicit choice selection sends the CLI's own optionId (`cancel` for reject_once).
    const live = opened(qoderDialect, session, 'qoder')
    live.apply({ dir: 'out', at: 100, frame: live.send('edit').logged })
    live.apply({
      dir: 'in',
      at: 110,
      frame: {
        jsonrpc: '2.0',
        id: 7,
        method: 'session/request_permission',
        params: {
          sessionId: '00000000-0000-7000-8000-000000000001',
          toolCall: { toolCallId: 'c-deny', status: 'pending', title: 'Edit foo.txt', kind: 'edit' },
          options: [
            { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }
          ]
        }
      }
    })
    const pending = items(live, 'approval')[0]!
    expect(live.respond(pending.requestId, { decision: 'deny', choice: 'cancel' })).toEqual([
      { jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'cancel' } } }
    ])
  })

  it('normalizes MCP tool names (including server names containing double underscores) and handles session/cancel cleanly', () => {
    const driver = replay(qoderDialect, mcpCancel)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'tool').some((tool) => tool.name === 'echo_srv.ping' && tool.output === 'PONG:hello-antumi')).toBe(true)
    expect(items(driver, 'assistant')[0]?.text).toContain('PONG:hello-antumi')
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed', 'interrupted'])
    expect(mcpCancel.some((record) => record.dir === 'out' && record.frame.method === 'session/cancel')).toBe(true)

    const withUnderscoreServer = qoder.createDriver('stage', {
      ...OPTIONS,
      userMcp: [{ type: 'stdio', name: 'echo__srv', command: '/usr/bin/node', args: [], env: {} }]
    })
    const ready = session.findIndex((record) => record.dir === 'in' && record.frame.id === 'qoder-session')
    session.slice(0, ready + 1).forEach((record) => withUnderscoreServer.apply(record))
    withUnderscoreServer.apply({ dir: 'out', at: 200, frame: withUnderscoreServer.send('call mcp').logged })
    withUnderscoreServer.apply({
      dir: 'in',
      at: 210,
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: '00000000-0000-7000-8000-000000000001',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'mcp-1',
            status: 'in_progress',
            title: 'mcp_call',
            kind: 'other',
            rawInput: { toolName: 'mcp__echo__srv__get__status', arguments: {} }
          }
        }
      }
    })
    expect(items(withUnderscoreServer, 'tool')).toMatchObject([{ name: 'echo__srv.get__status' }])
  })

  it('reads AskUserQuestion form descriptions and answers via elicitation/create', () => {
    const driver = replay(qoderDialect, question)
    expect(driver.failure()).toBeNull()
    const asked = items(driver, 'question')[0]!
    expect(asked).toMatchObject({
      resolution: 'answered',
      answers: { q0: ['Blue'] },
      questions: [{
        id: 'q0',
        header: 'Color',
        question: expect.stringContaining('Which color do you prefer?'),
        multiSelect: false,
        options: [{ id: 'Red', label: 'Red' }, { id: 'Blue', label: 'Blue' }]
      }]
    })
    expect(items(driver, 'tool')).toMatchObject([{ name: 'AskUserQuestion', status: 'done' }])
    expect(items(driver, 'assistant').at(-1)?.text).toContain('Blue')
  })

  it('resumes sessions via session/resume and recognizes lost session identifiers', () => {
    const driver = replay(qoderDialect, resumed, { resume: '00000000-0000-7000-8000-000000000001' })
    expect(resumed.find((record) => record.dir === 'out' && record.frame.id === 'qoder-session')?.frame.method).toBe('session/resume')
    expect(driver.ready()).toBe(true)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'assistant').at(-1)?.text).toContain('approved.txt')

    const failed = replay(qoderDialect, lost, { resume: 'nonexistent-session-id-99999' })
    expect(failed.ready()).toBe(false)
    expect(failed.sessionLost()).toBe(true)
  })

  it('reports sign-in failures separately for Qoder Global and Qoder CN', () => {
    expect(replay(qoderDialect, unsignedGlobal).failure()).toBe('Qoder（国际版） 未登录，请先在终端里登录后重试')
    expect(replay(qodercnDialect, unsignedCn).failure()).toBe('Qoder CN（国内版） 未登录，请先在终端里登录后重试')
  })

  it('opens Qoder CN with empty availableModels, switches to yolo bypass, and resumes', () => {
    const driver = replay(qodercnDialect, cnSession, { allowBypass: true })
    expect(driver.ready()).toBe(true)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'state').at(-1)).toMatchObject({
      permissionMode: 'bypass',
      permissionModes: ['ask', 'acceptEdits', 'auto', 'bypass'],
      models: []
    })

    const resumedCn = replay(qodercnDialect, cnResumed, { resume: '00000000-0000-7000-8000-000000000010' })
    expect(cnResumed.find((record) => record.dir === 'out' && record.frame.id === 'qodercn-session')?.frame.method).toBe('session/resume')
    expect(resumedCn.ready()).toBe(true)
    expect(resumedCn.failure()).toBeNull()
  })

  it('builds distinct launch commands and passes --plugin-dir when Antumi skills are attached', () => {
    const base = { providerSessionId: null, resume: false, handoffPath: null, cwd: '/work', extraProjects: [] }
    expect(qoder.command(base)).toEqual({ command: 'qoder', args: ['--acp'] })
    expect(qodercn.command(base)).toEqual({ command: 'qodercn', args: ['--acp'] })
    expect(qoder.command({ ...base, skills: { dir: '/bundle' }, account: { id: 'a1', env: { QODER_CONFIG_DIR: '/acct/qoder' } } })).toEqual({
      command: 'qoder',
      args: ['--acp', '--plugin-dir', '/bundle'],
      env: { QODER_CONFIG_DIR: '/acct/qoder' }
    })
    expect(qodercn.command({ ...base, skills: { dir: '/bundle' }, account: { id: 'a2', env: { QODERCN_CONFIG_DIR: '/acct/cn' } } })).toEqual({
      command: 'qodercn',
      args: ['--acp', '--plugin-dir', '/bundle'],
      env: { QODERCN_CONFIG_DIR: '/acct/cn' }
    })
  })

  it('starts without its own memory when it runs as an agent, through a settings file of the stage', async () => {
    const stage = { sessionsRoot: mkdtempSync(path.join(os.tmpdir(), 'qoder-memory-')), conversationId: 'c1', stageId: 's1', planOnly: false }
    expect(await qoderMemoryArgs(stage, {})).toEqual([])
    const args = await qoderMemoryArgs(stage, { nativeMemory: 'off' })
    expect(args[0]).toBe('--settings')
    expect(JSON.parse(readFileSync(args[1]!, 'utf8'))).toEqual({ autoMemoryEnabled: false, autoMemoryUserScopeEnabled: false })
  })
})
