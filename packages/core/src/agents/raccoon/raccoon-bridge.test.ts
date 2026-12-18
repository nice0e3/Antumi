import { describe, expect, it } from 'vitest'
import CATALOG from './fixtures/model-catalog.json' with { type: 'json' }
import { ActionHintFilter, RaccoonBridge } from './raccoon-bridge'
import { parseRaccoonCatalog } from './raccoon-models'

const models = parseRaccoonCatalog(CATALOG)

function bridge(start = {}) {
  const toAgent: unknown[] = []
  const toClient: unknown[] = []
  const subject = new RaccoonBridge(models, 'rev', start, (frame) => toAgent.push(frame), (frame) => toClient.push(frame))
  return { subject, toAgent, toClient }
}

const update = (update: Record<string, unknown>) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } })
const chunk = (text: string) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

function opened(start = {}) {
  const parts = bridge(start)
  parts.subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-session', method: 'session/new', params: { cwd: '/work', mcpServers: [{ name: 'user', command: 'x', args: [], env: [] }], additionalDirectories: ['/other'] } })
  parts.subject.fromAgent({ jsonrpc: '2.0', id: 'raccoon-session', result: { sessionId: 's1' } })
  return parts
}

describe('ActionHintFilter', () => {
  it('takes a block out wherever the pieces split it', () => {
    const text = 'Hello there.\n```action_hint\n{"action":"open_settings"}\n```\nBye'
    for (let at = 1; at < text.length; at++) {
      const filter = new ActionHintFilter()
      expect(filter.push(text.slice(0, at)) + filter.push(text.slice(at)) + filter.flush(), `split at ${at}`).toBe('Hello there.\n\nBye')
    }
  })

  it('gives back held text that never became a block, and drops one never closed', () => {
    const held = new ActionHintFilter()
    expect(held.push('ends with ``')).toBe('ends with ')
    expect(held.flush()).toBe('``')
    const open = new ActionHintFilter()
    expect(open.push('tail ```action_hint {"a":1')).toBe('tail ')
    expect(open.flush()).toBe('')
  })
})

describe('RaccoonBridge', () => {
  it('opens a session with its model, level and mode, and answers with the config box-agent leaves out', () => {
    const { toAgent, toClient } = opened({ mode: 'unrestricted_filesystem', model: 'sn-flash', effort: 'max' })
    expect(toAgent[0]).toEqual({ jsonrpc: '2.0', id: 'raccoon-session', method: 'session/new', params: {
      cwd: '/work', mcpServers: [], additionalDirectories: ['/other'],
      _meta: {
        permission_mode: 'unrestricted_filesystem',
        llm_binding: { source: 'profile', version: 2, profileId: 'antumi', profileRevision: 'rev', routingMode: 'manual', model: 'sn-flash', contextWindow: 128_000 },
        raccoon_thinking_level: 'level_5',
        filesystem_policy: { allowed_directories: ['/other'] }
      }
    } })
    expect(toClient[0]).toMatchObject({ id: 'raccoon-session', result: { sessionId: 's1', configOptions: [
      { id: 'mode', currentValue: 'unrestricted_filesystem' }, { id: 'model', currentValue: 'sn-flash' }, { id: 'effort', currentValue: 'max' }
    ] } })
  })

  it('applies a new value by resuming the session, and only then says it took it', () => {
    const { subject, toAgent, toClient } = opened()
    subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-switch', method: 'session/set_config_option', params: { sessionId: 's1', configId: 'model', value: 'sn-flash' } })
    expect(toAgent[1]).toEqual({ jsonrpc: '2.0', id: 'antumi-raccoon-1', method: 'session/resume', params: { sessionId: 's1', cwd: '/work', mcpServers: [], _meta: expect.objectContaining({
      llm_binding: expect.objectContaining({ model: 'sn-flash' }), raccoon_thinking_level: 'level_1'
    }) } })
    expect(toClient).toHaveLength(1)
    subject.fromAgent({ jsonrpc: '2.0', id: 'antumi-raccoon-1', result: {} })
    expect(toClient[1]).toMatchObject({ id: 'raccoon-switch', result: { configOptions: [{ id: 'mode' }, { id: 'model', currentValue: 'sn-flash' }, { id: 'effort', currentValue: 'minimal' }] } })

    // A refused resume leaves the session as it was.
    subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-mode', method: 'session/set_config_option', params: { sessionId: 's1', configId: 'mode', value: 'full_access' } })
    subject.fromAgent({ jsonrpc: '2.0', id: 'antumi-raccoon-2', error: { code: -32012, message: 'SESSION_BUSY' } })
    expect(toClient[2]).toEqual({ jsonrpc: '2.0', id: 'raccoon-mode', error: { code: -32012, message: 'SESSION_BUSY' } })
    subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-effort', method: 'session/set_config_option', params: { sessionId: 's1', configId: 'effort', value: 'medium' } })
    expect(toAgent[3]).toMatchObject({ params: { _meta: { permission_mode: 'default', raccoon_thinking_level: 'level_3' } } })
  })

  it('refuses a value the catalog does not have without asking box-agent', () => {
    const { subject, toAgent, toClient } = opened()
    subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-bad', method: 'session/set_config_option', params: { sessionId: 's1', configId: 'model', value: 'gone' } })
    expect(toAgent).toHaveLength(1)
    expect(toClient[1]).toMatchObject({ id: 'raccoon-bad', error: { code: -32602 } })
  })

  it('applies a reopened session\'s choice on session/resume after a restart', () => {
    const { subject, toAgent, toClient } = bridge({ model: 'sn-pro', effort: 'minimal' })
    subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-session-load', method: 'session/resume', params: { sessionId: 's1', cwd: '/work', mcpServers: [] } })
    expect(toAgent[0]).toMatchObject({ method: 'session/resume', params: { sessionId: 's1', _meta: { raccoon_thinking_level: 'level_1' } } })
    subject.fromAgent({ jsonrpc: '2.0', id: 'raccoon-session-load', result: {} })
    expect(toClient[0]).toMatchObject({ result: { configOptions: [{ id: 'mode' }, { id: 'model', currentValue: 'sn-pro' }, { id: 'effort', currentValue: 'minimal' }] } })
    subject.fromClient({ jsonrpc: '2.0', id: 'x', method: 'session/set_config_option', params: { sessionId: 's1', configId: 'mode', value: 'full_access' } })
    expect(toAgent[1]).toMatchObject({ method: 'session/resume', params: { sessionId: 's1' } })
  })

  it('leaves out its bookkeeping updates and action hints, and flushes held text at the end of a turn', () => {
    const { subject, toClient } = opened()
    subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-prompt-1', method: 'session/prompt', params: { sessionId: 's1', prompt: [] } })
    const before = toClient.length
    subject.fromAgent(update({ sessionUpdate: 'tool_call_update', toolCallId: 'llm-output-1', rawOutput: { type: 'llm_output' } }))
    subject.fromAgent(update({ sessionUpdate: 'tool_call_update', toolCallId: 'turn-usage-ab', rawOutput: {} }))
    subject.fromAgent(update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'read_file', kind: 'read' }))
    subject.fromAgent(update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' }))
    subject.fromAgent(chunk('Done.\n``'))
    subject.fromAgent(chunk('`action_hint\n{}\n```'))
    subject.fromAgent(chunk(' ok ``'))
    subject.fromAgent({ jsonrpc: '2.0', id: 'raccoon-prompt-1', result: { stopReason: 'end_turn' } })
    expect(toClient.slice(before)).toEqual([
      update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'read_file', kind: 'read' }),
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' }),
      chunk('Done.\n'),
      chunk(' ok '),
      chunk('``'),
      { jsonrpc: '2.0', id: 'raccoon-prompt-1', result: { stopReason: 'end_turn' } }
    ])
  })

  it('ties a permission request to the call it holds up', () => {
    const { subject, toClient } = opened()
    subject.fromClient({ jsonrpc: '2.0', id: 'raccoon-prompt-1', method: 'session/prompt', params: { sessionId: 's1', prompt: [] } })
    subject.fromAgent(update({ sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'read_file', kind: 'execute' }))
    subject.fromAgent(update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed' }))
    subject.fromAgent(update({ sessionUpdate: 'tool_call', toolCallId: 'call_2', title: "write_file(path='/home/me/out.txt')", kind: 'execute' }))
    // As box-agent 1.0.8 asks before writing outside the session's workspace.
    const options = [{ optionId: 'approve', name: '仅本次允许', kind: 'allow_once' }, { optionId: 'approve_session', name: '始终允许此目录', kind: 'allow_always' }, { optionId: 'reject', name: '拒绝', kind: 'reject_once' }]
    const asked = { jsonrpc: '2.0', id: 0, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 'perm-filesystem-user_home', rawInput: { type: 'permission_request', scope: 'filesystem', requested_scope: 'user_home', path: '/home/me/out.txt', reason: 'Path is outside session_workspace' } }, options } }
    subject.fromAgent(asked)
    expect(toClient.at(-1)).toEqual({ jsonrpc: '2.0', id: 0, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 'call_2' }, options } })
    // With no call under way it goes on as it came.
    subject.fromAgent(update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'failed' }))
    subject.fromAgent({ ...asked, id: 1 })
    expect(toClient.at(-1)).toEqual({ ...asked, id: 1 })
  })
})
