import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { hermesDialect } from './hermes-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame })
const load = (file: string) => readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))
const session = load('hermes-session.jsonl')
const approval = load('hermes-approval.jsonl')
const resumed = load('hermes-resume.jsonl')
const init = session.find((record) => record.dir === 'in' && record.frame.id === 'hermes-init')!.frame.result
const openedResult = session.find((record) => record.dir === 'in' && record.frame.id === 'hermes-session')!.frame.result
const options: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const receive = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'in', at: 10, frame })
const send = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'out', at: 5, frame })
const due = (driver: AcpDriver) => { const frames = driver.due(); frames.forEach((frame) => send(driver, frame)); return frames.map((frame) => Frame.parse(frame)) }
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)
function opened(extra: Partial<ChatStageOptions> = {}) {
  const driver = new AcpDriver(hermesDialect, 'stage', { ...options, ...extra })
  due(driver)
  receive(driver, { id: 'hermes-init', result: init })
  due(driver)
  receive(driver, { id: 'hermes-session', result: openedResult })
  return driver
}

describe('Hermes ACP', () => {
  it('opens a session without authenticating, and maps its three edit-approval modes', () => {
    const driver = new AcpDriver(hermesDialect, 'stage', options)
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 'hermes-init', method: 'initialize', params: { protocolVersion: 1, clientInfo: { name: 'antumi', version: '1' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } }])
    receive(driver, { id: 'hermes-init', result: init })
    expect(due(driver)).toMatchObject([{ id: 'hermes-session', method: 'session/new', params: { cwd: '/work', mcpServers: [] } }])
    receive(driver, { id: 'hermes-session', result: openedResult })
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'acceptEdits', 'auto'] })
    expect(driver.setOption('permissionMode', 'acceptEdits')).toEqual([{ jsonrpc: '2.0', id: 'hermes-config-3', method: 'session/set_mode', params: { sessionId: expect.any(String), modeId: 'accept_edits' } }])
    expect(() => driver.setOption('permissionMode', 'plan')).toThrow()
  })

  it('opens a session whichever provider its auth method is named after', () => {
    const driver = new AcpDriver(hermesDialect, 'stage', options)
    due(driver)
    const authMethods = [
      { id: 'deepseek', name: 'deepseek runtime credentials', description: 'Authenticate Hermes using the currently configured deepseek runtime credentials.' },
      { id: 'hermes-setup', name: 'Configure Hermes provider', type: 'terminal', args: ['--setup'], description: "Open Hermes' interactive model/provider setup in a terminal." }
    ]
    receive(driver, { id: 'hermes-init', result: { ...z.looseObject({}).parse(init), authMethods } })
    expect(driver.failure()).toBeNull()
    expect(due(driver)).toMatchObject([{ id: 'hermes-session', method: 'session/new' }])
  })

  it('keeps the session modes through its edit-policy config updates, and follows another surface', () => {
    const driver = new AcpDriver(hermesDialect, 'stage', options)
    session.forEach((record) => driver.apply(record))
    const sessionId = driver.providerSessionId()
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'acceptEdits', 'auto'] })
    const [switched] = driver.setOption('permissionMode', 'auto')
    expect(switched).toMatchObject({ method: 'session/set_mode', params: { sessionId, modeId: 'dont_ask' } })
    send(driver, switched)
    receive(driver, { id: Frame.parse(switched).id, result: {} })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('auto')
    receive(driver, { method: 'session/update', params: { sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: 'accept_edits' } } })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('acceptEdits')
    const policy = { id: 'edit_approval_policy', name: 'Edits', category: 'mode', type: 'select', currentValue: 'workspace_session', options: [{ value: 'ask', name: 'Default' }, { value: 'workspace_session', name: 'Accept Edits' }, { value: 'session', name: "Don't Ask" }] }
    receive(driver, { method: 'session/update', params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: [policy] } } })
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'acceptEdits', permissionModes: ['ask', 'acceptEdits', 'auto'] })
  })

  it('replays the recording of a turn with a terminal call, with the model and context it reports', () => {
    const driver = new AcpDriver(hermesDialect, 'stage', options)
    session.forEach((record) => driver.apply(record))
    expect(driver.failure()).toBeNull()
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'user')).toHaveLength(1)
    expect(items(driver, 'tool')).toMatchObject([{ name: 'commandExecution', status: 'done' }])
    expect(items(driver, 'assistant').at(-1)?.text).toContain('DONE')
    const [turn] = items(driver, 'turn')
    expect(turn).toMatchObject({ state: 'completed', usage: { input: expect.any(Number), output: expect.any(Number) } })
    expect(items(driver, 'state').at(-1)?.model).toBe('custom:newapi:qwen3.8-flash-next')
    expect(items(driver, 'state').at(-1)?.context).toMatchObject({ window: 524288 })
  })

  it('shows an edit approval, answers allow_once, and the turn goes on', () => {
    const driver = new AcpDriver(hermesDialect, 'stage', options)
    for (const record of approval) {
      driver.apply(record)
      const pending = items(driver, 'approval').find((item) => !item.resolution)
      if (pending) {
        expect(pending).toMatchObject({ tool: 'fileChange', title: expect.stringContaining('/tmp/antumi-edit-test.txt') })
        const answer = driver.respond(pending.requestId, { decision: 'allow' })
        expect(answer).toEqual([{ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } }])
        answer.forEach((frame) => driver.apply({ dir: 'out', at: record.at, frame }))
      }
    }
    expect(items(driver, 'approval')[0]).toMatchObject({ resolution: 'allowed' })
    expect(items(driver, 'turn')[0]).toMatchObject({ state: 'completed' })
  })

  it('restores a session through session/load; the replayed history is Antumi-owned, not duplicated', () => {
    const driver = new AcpDriver(hermesDialect, 'stage', { ...options, resume: 'local-recording' })
    resumed.forEach((record) => driver.apply(record))
    expect(driver.failure()).toBeNull()
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'user')).toHaveLength(0)
    // The load answer names no session: the resumed id stands, so the stage goes on in it.
    expect(driver.providerSessionId()).toBe('local-recording')
  })
})
