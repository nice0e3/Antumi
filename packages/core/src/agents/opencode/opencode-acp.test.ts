import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { antumiToolName, ChatItem, CONTEXT_COMPACTED } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { isOpenCodeGoalCommand, OpenCodeAcp } from './opencode-acp'
import { parseChatRecord } from '../../chat-log'

// Frames as OpenCode 2.1's ACP (packages/cli/src/acp) sends them: capabilities named by objects,
// its primary agents, models and effort as session config options, and tool calls with a name.
const OPTIONS: ChatStageOptions = { cwd: '/work/repo', extraDirs: ['/work/other'], resume: null, mcp: { command: 'node', args: ['mcp.mjs'] } }
const INITIALIZED = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    mcpCapabilities: { http: true, sse: false },
    promptCapabilities: { embeddedContext: true, image: true },
    sessionCapabilities: { additionalDirectories: {}, close: {}, delete: {}, fork: {}, list: {}, resume: {} },
    _meta: { 'opencode/child-session-updates': true }
  },
  authMethods: [{ id: 'opencode-login', name: 'Login with opencode', description: 'Run `opencode auth login` in the terminal' }],
  agentInfo: { name: 'OpenCode', version: '2.1.1' }
}
const config = (model = 'anthropic/claude-sonnet-5-5', mode = 'build') => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'anthropic/claude-sonnet-5-5', name: 'anthropic/Claude Sonnet 5.5' }, { value: 'openai/gpt-6', name: 'openai/GPT-6' }] },
  ...(model.startsWith('anthropic/') ? [{ id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'default', options: [{ value: 'high', name: 'High' }, { value: 'default', name: 'Default' }] }] : []),
  { id: 'mode', name: 'Session Mode', category: 'mode', type: 'select', currentValue: mode, options: [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }, { value: 'antumi-readonly', name: 'antumi-readonly' }] }
]
const Request = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional() })
const receive = (driver: OpenCodeAcp, frame: unknown, at = 2) => driver.apply({ dir: 'in', at, frame })
const due = (driver: OpenCodeAcp) => {
  const frames = driver.due()
  frames.forEach((frame) => driver.apply({ dir: 'out', at: 1, frame }))
  return frames.map((frame) => Request.parse(frame))
}
const update = (driver: OpenCodeAcp, content: unknown) => receive(driver, { method: 'session/update', params: { sessionId: 'ses_1', update: content } })
const items = <K extends ChatItem['kind']>(driver: OpenCodeAcp, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

function opened(options: ChatStageOptions = OPTIONS, initialized: unknown = INITIALIZED, driver = new OpenCodeAcp('stage', options)): OpenCodeAcp {
  due(driver)
  receive(driver, { id: 'opencode-init', result: initialized })
  expect(due(driver).map((frame) => frame.method)).toEqual(['authenticate'])
  receive(driver, { id: 'opencode-auth', result: {} })
  const [session] = due(driver)
  // Antumi's own MCP server rides in its config instead (opencodeConfig), where Code Mode can be off.
  expect(session).toMatchObject({ method: 'session/new', params: { cwd: '/work/repo', additionalDirectories: ['/work/other'], mcpServers: [] } })
  receive(driver, { id: 'opencode-session', result: { sessionId: 'ses_1', configOptions: config() } })
  return driver
}

describe('OpenCode over ACP', () => {
  it('opens a session with its login and extra folders, and reads its config', () => {
    const driver = opened()
    expect(driver.ready()).toBe(true)
    expect(driver.failure()).toBeNull()
    expect(driver.providerSessionId()).toBe('ses_1')
    expect(items(driver, 'state').at(-1)).toMatchObject({
      permissionMode: 'ask',
      permissionModes: ['ask', 'plan', 'readOnly'],
      model: 'anthropic/claude-sonnet-5-5',
      effort: 'default',
      models: [expect.objectContaining({ id: 'anthropic/claude-sonnet-5-5', efforts: ['high', 'default'] }), expect.objectContaining({ id: 'openai/gpt-6' })]
    })
  })

  it('switches mode, model and effort through its config options', () => {
    const driver = opened()
    expect(Request.parse(driver.setOption('permissionMode', 'readOnly')[0])).toMatchObject({ method: 'session/set_config_option', params: { configId: 'mode', value: 'antumi-readonly' } })
    expect(Request.parse(driver.setOption('effort', 'high')[0])).toMatchObject({ method: 'session/set_config_option', params: { configId: 'effort', value: 'high' } })
    const [model] = driver.setOption('model', 'openai/gpt-6')
    driver.apply({ dir: 'out', at: 3, frame: model })
    expect(Request.parse(model)).toMatchObject({ method: 'session/set_config_option', params: { configId: 'model', value: 'openai/gpt-6' } })
    // The new model has no effort levels: the previous one's level goes with it.
    receive(driver, { id: Request.parse(model).id, result: { configOptions: config('openai/gpt-6') } })
    expect(items(driver, 'state').at(-1)).toMatchObject({ model: 'openai/gpt-6', effort: null })
  })

  it('starts a read-only stage in the agent Antumi adds for it', () => {
    const driver = new OpenCodeAcp('stage', { ...OPTIONS, readOnly: true, preferred: { permissionMode: 'readOnly' } })
    due(driver)
    receive(driver, { id: 'opencode-init', result: INITIALIZED })
    due(driver)
    receive(driver, { id: 'opencode-auth', result: {} })
    due(driver)
    receive(driver, { id: 'opencode-session', result: { sessionId: 'ses_1', configOptions: config() } })
    const [initial] = due(driver)
    expect(initial).toMatchObject({ method: 'session/set_config_option', params: { configId: 'mode', value: 'antumi-readonly' } })
    receive(driver, { id: initial!.id, result: { configOptions: config(undefined, 'antumi-readonly') } })
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'readOnly', permissionModes: ['readOnly'] })
  })

  it('runs a turn: shell by its kind, Antumi\'s tools by Antumi\'s names, others by their own', () => {
    const driver = opened()
    const message = driver.send('show me')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })

    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'call_1', name: 'shell', title: 'pnpm test', kind: 'execute', status: 'pending', rawInput: { command: 'pnpm test' } })
    receive(driver, { id: 4, method: 'session/request_permission', params: { sessionId: 'ses_1', toolCall: { toolCallId: 'call_1', name: 'shell', title: 'pnpm test', kind: 'execute', status: 'pending' }, options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'always', kind: 'allow_always', name: 'Always allow' }, { optionId: 'reject', kind: 'reject_once', name: 'Reject' }] } })
    const [approval] = items(driver, 'approval')
    expect(approval).toMatchObject({ tool: 'commandExecution', choices: [expect.objectContaining({ id: 'once', decision: 'allow' }), expect.objectContaining({ id: 'always', decision: 'allowForSession' }), expect.objectContaining({ id: 'reject', decision: 'deny' })] })
    driver.respond(approval!.requestId, { decision: 'allow', choice: 'always' }).forEach((frame) => driver.apply({ dir: 'out', at: 4, frame }))
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'in_progress', kind: 'execute', title: 'pnpm test' })
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', rawOutput: {} })

    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'call_2', name: 'antumi_show_preview', title: 'antumi_show_preview', kind: 'other', status: 'pending', rawInput: { path: '/work/repo/out.png' } })
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'in_progress', kind: 'other' })
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'call_3', name: 'todowrite', title: 'todowrite', kind: 'other', status: 'pending', rawInput: {} })
    update(driver, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } })
    receive(driver, { id: 'opencode-prompt-1', result: { stopReason: 'end_turn' } })

    const tools = items(driver, 'tool')
    expect(tools.map((tool) => tool.name)).toEqual(['commandExecution', 'antumi.show_preview', 'todowrite'])
    expect(antumiToolName(tools[1]!.name)).toBe('show_preview')
    expect(items(driver, 'turn')[0]).toMatchObject({ state: 'completed', error: null })
  })

  it('resumes a session by loading it, where OpenCode answers with its config alone', () => {
    const driver = new OpenCodeAcp('stage', { ...OPTIONS, resume: 'ses_1' })
    due(driver)
    receive(driver, { id: 'opencode-init', result: INITIALIZED })
    due(driver)
    receive(driver, { id: 'opencode-auth', result: {} })
    expect(due(driver)).toEqual([expect.objectContaining({ method: 'session/load', params: expect.objectContaining({ sessionId: 'ses_1' }) })])
    receive(driver, { id: 'opencode-session', result: { configOptions: config() } })
    expect(driver.ready()).toBe(true)
    expect(driver.providerSessionId()).toBe('ses_1')
  })

  const compaction = (status: string, messageId: string, extra: object = {}) => ({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status, messageId, reason: 'manual', ...extra } } })

  it('shows a compaction going on, then a divider once, and a failure the user did not cause', () => {
    const driver = opened()
    driver.apply({ dir: 'out', at: 3, frame: driver.send('/compact').logged })
    update(driver, compaction('started', 'msg_1'))
    expect(items(driver, 'state').at(-1)).toMatchObject({ activity: '正在压缩上下文' })
    update(driver, compaction('completed', 'msg_1'))
    update(driver, compaction('completed', 'msg_1'))
    expect(items(driver, 'state').at(-1)).toMatchObject({ activity: null })
    expect(items(driver, 'notice')).toEqual([expect.objectContaining({ id: 'compact:msg_1', level: 'info', text: CONTEXT_COMPACTED })])

    update(driver, compaction('started', 'msg_2'))
    update(driver, compaction('failed', 'msg_2', { error: { type: 'aborted', message: 'The operation was aborted.' } }))
    update(driver, compaction('started', 'msg_3'))
    update(driver, compaction('failed', 'msg_3', { error: { type: 'compaction.interrupted', message: 'interrupted' } }))
    expect(items(driver, 'notice')).toHaveLength(1)
    expect(items(driver, 'state').at(-1)).toMatchObject({ activity: null })
    update(driver, compaction('started', 'msg_4'))
    update(driver, compaction('failed', 'msg_4', { error: { type: 'provider', message: 'context window exceeded' } }))
    expect(items(driver, 'notice').at(-1)).toMatchObject({ level: 'warning', text: expect.stringContaining('context window exceeded') })

    // Whatever else is going on, the turn's end clears it.
    update(driver, compaction('started', 'msg_5'))
    receive(driver, { id: 'opencode-prompt-1', result: { stopReason: 'cancelled' } })
    expect(items(driver, 'state').at(-1)).toMatchObject({ activity: null })
  })

  it('leaves the compactions a loaded session replays out of the chat and its log', () => {
    const driver = new OpenCodeAcp('stage', { ...OPTIONS, resume: 'ses_1' })
    due(driver)
    receive(driver, { id: 'opencode-init', result: INITIALIZED })
    due(driver)
    receive(driver, { id: 'opencode-auth', result: {} })
    due(driver)
    const replayed = { method: 'session/update', params: { sessionId: 'ses_1', update: compaction('completed', 'msg_old') } }
    expect(driver.logged(replayed)).toBeNull()
    receive(driver, replayed)
    receive(driver, { id: 'opencode-session', result: { configOptions: config() } })
    expect(items(driver, 'notice')).toEqual([])
    expect(driver.logged(replayed)).toEqual(replayed)
  })

  // Recorded from OpenCode 2.1.1 (fixtures/opencode-recordings.md).
  const replay = (file: string, options: ChatStageOptions) => {
    const records = readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8').trim().split('\n').map(parseChatRecord)
    expect(records.flatMap((record, index) => record ? [] : [index])).toEqual([])
    const driver = new OpenCodeAcp('stage', options)
    records.forEach((record) => { if (record) driver.apply(record) })
    for (const item of driver.items.list()) expect(ChatItem.safeParse(item).success).toBe(true)
    expect(driver.due()).toEqual([])
    return driver
  }

  it('replays a real session: Antumi\'s preview, browser and terminal tools by Antumi\'s names, its own ask answered', () => {
    const driver = replay('opencode-session.jsonl', { ...OPTIONS, extraDirs: [] })
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed', 'completed', 'completed'])
    // Its answer's tokens, the cache counted as input; the free model costs nothing.
    expect(items(driver, 'turn')[0]).toMatchObject({ usage: { input: 15232 + 27136, output: 475 }, metering: { reportedCostUsd: 0 } })
    const tools = items(driver, 'tool').map((tool) => tool.name)
    expect(tools).toEqual(expect.arrayContaining(['fileChange', 'antumi.show_preview', 'antumi.browser_navigate', 'antumi.browser_screenshot', 'antumi.terminal_run', 'antumi.terminal_read']))
    expect(tools.filter((name) => name === 'execute')).toEqual([])
    expect(items(driver, 'approval').find((approval) => approval.tool === 'antumi_terminal_run' || approval.tool === 'antumi.terminal_run')).toMatchObject({ resolution: 'allowed' })
  })

  it('replays a real resume: the loaded session goes on under its id', () => {
    const driver = replay('opencode-resume.jsonl', { ...OPTIONS, extraDirs: [], resume: 'ses_0001' })
    expect(driver.providerSessionId()).toBe('ses_0001')
    expect(items(driver, 'turn').at(-1)).toMatchObject({ state: 'completed', usage: { input: expect.any(Number), output: expect.any(Number) } })
  })
  it('takes no message into a running turn before 2.3, and steers it with _session/steering once initialize offers it', () => {
    const old = opened()
    old.apply({ dir: 'out', at: 3, frame: old.send('work').logged })
    expect(old.canSteer()).toBe(false)
    expect(() => old.steer('more')).toThrow()

    const driver = opened(OPTIONS, { ...INITIALIZED, agentInfo: { name: 'OpenCode', version: '2.3.0' }, _meta: { steering: { supported: true } } })
    driver.apply({ dir: 'out', at: 3, frame: driver.send('work').logged })
    expect(driver.canSteer()).toBe(true)
    const steer = Request.parse(driver.steer('skip the docs').logged)
    expect(steer).toMatchObject({ method: '_session/steering', params: { sessionId: 'ses_1', prompt: [{ type: 'text', text: 'skip the docs' }], _meta: { steering: { idleBehavior: 'promptRequired' } } } })
    driver.apply({ dir: 'out', at: 4, frame: steer, ref: 'docs' })
    receive(driver, { id: steer.id, result: { outcome: 'injected' } })
    expect(items(driver, 'user').at(-1)).toMatchObject({ id: 'u:docs', text: 'skip the docs', steer: true })

    const late = Request.parse(driver.steer('and lint').logged)
    driver.apply({ dir: 'out', at: 5, frame: late, ref: 'lint' })
    receive(driver, { id: late.id, result: { outcome: 'promptRequired', reason: 'noRunningTurn' } })
    expect(items(driver, 'state').at(-1)?.queue).toMatchObject([{ ref: 'lint', text: 'and lint' }])
  })

  it('places each message between the replies around it, by the ids its chunks carry, the same when rebuilt from its log', () => {
    const records: Parameters<OpenCodeAcp['apply']>[0][] = []
    const logged = new OpenCodeAcp('stage', OPTIONS)
    const applied = logged.apply.bind(logged)
    logged.apply = (record) => { records.push(record); applied(record) }
    const driver = opened(OPTIONS, { ...INITIALIZED, agentInfo: { name: 'OpenCode', version: '2.3.0' }, _meta: { steering: { supported: true } } }, logged)
    const apply = (record: Parameters<OpenCodeAcp['apply']>[0]) => driver.apply(record)
    const chunk = (sessionUpdate: string, messageId: string) => apply({ dir: 'in', at: 2, frame: { method: 'session/update', params: { sessionId: 'ses_1', update: { sessionUpdate, messageId, content: { type: 'text', text: 'x' } } } } })
    const turn = (ref: string, text: string) => apply({ dir: 'out', at: 3, frame: driver.send(text).logged, ref })
    const done = (n: number) => apply({ dir: 'in', at: 4, frame: { id: `opencode-prompt-${n}`, result: { stopReason: 'end_turn' } } })

    turn('a', 'first')
    chunk('agent_thought_chunk', 'msg_02:reasoning:0')
    chunk('agent_message_chunk', 'msg_02')
    done(1)
    // Stopped before any reply, then sent again under its ref: it keeps where it first went.
    turn('b', 'second')
    apply({ dir: 'in', at: 4, frame: { id: 'opencode-prompt-2', result: { stopReason: 'cancelled' } } })
    apply({ dir: 'out', at: 3, frame: driver.send('second').logged, ref: 'b' })
    chunk('agent_message_chunk', 'msg_05')
    // Taken into the turn while its reply is still going: placed after that reply, not before it.
    const steer = Request.parse(driver.steer('also this').logged)
    apply({ dir: 'out', at: 4, frame: steer, ref: 'c' })
    apply({ dir: 'in', at: 4, frame: { id: steer.id, result: { outcome: 'injected' } } })
    chunk('agent_message_chunk', 'msg_05')
    chunk('agent_message_chunk', 'msg_07')
    done(3)

    expect(driver.rewindTarget('a')).toEqual({ text: 'first', after: null, reply: 'msg_02' })
    expect(driver.rewindTarget('b')).toEqual({ text: 'second', after: 'msg_02', reply: 'msg_05' })
    expect(driver.rewindTarget('c')).toEqual({ text: 'also this', after: 'msg_05', reply: 'msg_07' })
    expect(driver.rewindTarget('nope')).toBeNull()

    const rebuilt = new OpenCodeAcp('stage', OPTIONS)
    for (const record of records) rebuilt.apply(record)
    expect(['a', 'b', 'c'].map((ref) => rebuilt.rewindTarget(ref))).toEqual(['a', 'b', 'c'].map((ref) => driver.rewindTarget(ref)))
  })

  it('recognises OpenCode /goal commands that carry an argument', () => {
    for (const text of ['/goal Create hello.txt', '  /goal   "Ship the release"  ', '/goal\nCreate hello.txt', '/goal pause', '/goal resume', '/goal clear']) {
      expect(isOpenCodeGoalCommand(text)).toBe(true)
    }
    for (const text of ['/goal', '/goal   ', '/GOAL Create hello.txt', '/goals Create hello.txt', 'please run /goal Create hello.txt', '/compact']) {
      expect(isOpenCodeGoalCommand(text)).toBe(false)
    }
  })

  it('notes native GoalPlugin background status on silent end_turn and replays identically through ChatLog', () => {
    const serialized: string[] = []
    const driver = new OpenCodeAcp('stage', OPTIONS)
    const recordAndApply = (record: Parameters<OpenCodeAcp['apply']>[0]) => {
      if (record.dir === 'in') {
        const kept = driver.logged(record.frame)
        if (kept !== null) serialized.push(JSON.stringify({ ...record, frame: kept }))
      } else {
        serialized.push(JSON.stringify(record))
      }
      driver.apply(record)
    }
    const flushDue = () => {
      for (const frame of driver.due()) recordAndApply({ dir: 'out', at: 1, frame })
    }
    flushDue()
    recordAndApply({ dir: 'in', at: 2, frame: { id: 'opencode-init', result: INITIALIZED } })
    flushDue()
    recordAndApply({ dir: 'in', at: 2, frame: { id: 'opencode-auth', result: {} } })
    flushDue()
    recordAndApply({ dir: 'in', at: 2, frame: { id: 'opencode-session', result: { sessionId: 'ses_1', configOptions: config() } } })
    recordAndApply({
      dir: 'in',
      at: 2,
      frame: {
        method: 'session/update',
        params: {
          sessionId: 'ses_1',
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [
              { name: 'goal', description: 'keep working until an objective is met [pause|resume|clear]' },
              { name: 'compact', description: 'Compact the session' }
            ]
          }
        }
      }
    })

    const cases = [
      { ref: 'g-start', text: '/goal Create hello.txt' },
      { ref: 'g-pause', text: '/goal pause' },
      { ref: 'g-resume', text: '/goal resume' },
      { ref: 'g-clear', text: '/goal clear' }
    ]
    cases.forEach(({ ref, text }, index) => {
      const sent = driver.send(text)
      expect(sent.wire).toMatchObject({ method: 'session/prompt', params: { sessionId: 'ses_1', prompt: [{ type: 'text', text }] } })
      recordAndApply({ dir: 'out', at: 10 + index * 10, frame: sent.logged, ref })
      recordAndApply({ dir: 'in', at: 15 + index * 10, frame: { id: `opencode-prompt-${index + 1}`, result: { stopReason: 'end_turn' } } })
    })

    expect(driver.activity()).toBe('idle')
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed', 'completed', 'completed', 'completed'])
    const notices = items(driver, 'notice')
    expect(notices).toHaveLength(4)
    cases.forEach(({ ref }, index) => {
      expect(notices[index]).toMatchObject({
        id: `opencode-goal:${ref}`,
        level: 'info',
        text: expect.stringContaining('OpenCode 在后台执行')
      })
      expect(notices[index]?.text).not.toContain('ACP')
    })

    const rebuilt = new OpenCodeAcp('stage', OPTIONS)
    for (const line of serialized) {
      const parsed = parseChatRecord(line)
      expect(parsed).not.toBeNull()
      if (parsed) rebuilt.apply(parsed)
    }
    expect(items(rebuilt, 'notice')).toEqual(notices)
  })

  it('says nothing about /goal before OpenCode has listed its commands', () => {
    const early = opened()
    early.apply({ dir: 'out', at: 3, frame: early.send('/goal pause').logged, ref: 'early-pause' })
    receive(early, { id: 'opencode-prompt-1', result: { stopReason: 'end_turn' } }, 4)
    expect(items(early, 'notice')).toEqual([])
  })

  it('ignores non-visible updates and updates for other sessions when checking silent /goal turns, and handles command updates and retries', () => {
    const driver = opened()
    update(driver, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'goal', description: 'keep working until an objective is met [pause|resume|clear]' }]
    })
    // A commands update for a different session does not overwrite this session's command catalog.
    receive(driver, {
      method: 'session/update',
      params: { sessionId: 'ses_other', update: { sessionUpdate: 'available_commands_update', availableCommands: [] } }
    })

    // Empty plan, unattached subagent_spawned, whitespace-only chunks, and other-session chunks produce no visible item.
    driver.apply({ dir: 'out', at: 3, frame: driver.send('/goal Create hello.txt').logged, ref: 'non-visible' })
    update(driver, { sessionUpdate: 'plan', entries: [] })
    update(driver, { sessionUpdate: 'subagent_spawned', subagentSessionId: 'ses_sub' })
    update(driver, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '   ' } })
    receive(driver, {
      method: 'session/update',
      params: { sessionId: 'ses_other', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'other session' } } }
    })
    receive(driver, { id: 'opencode-prompt-1', result: { stopReason: 'end_turn' } }, 4)
    expect(items(driver, 'notice')).toEqual([
      expect.objectContaining({ id: 'opencode-goal:non-visible', text: expect.stringContaining('OpenCode 在后台执行') })
    ])

    // Retrying a failed /goal turn under the same ref emits the notice once the retry ends silently.
    driver.apply({ dir: 'out', at: 5, frame: driver.send('/goal retry me').logged, ref: 'retried' })
    receive(driver, { id: 'opencode-prompt-2', error: { code: -32603, message: 'temporary error' } }, 6)
    expect(items(driver, 'notice')).toHaveLength(1)
    driver.apply({ dir: 'out', at: 7, frame: driver.send('/goal retry me').logged, ref: 'retried' })
    receive(driver, { id: 'opencode-prompt-3', result: { stopReason: 'end_turn' } }, 8)
    expect(items(driver, 'notice').at(-1)).toMatchObject({ id: 'opencode-goal:retried', text: expect.stringContaining('OpenCode 在后台执行') })

    // A later available_commands_update removing `goal` suppresses subsequent notices.
    update(driver, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact' }] })
    driver.apply({ dir: 'out', at: 9, frame: driver.send('/goal after removal').logged, ref: 'removed' })
    receive(driver, { id: 'opencode-prompt-4', result: { stopReason: 'end_turn' } }, 10)
    expect(items(driver, 'notice')).toHaveLength(2)

    // Steering into a silent /goal turn does not count as agent output.
    const steerable = opened(OPTIONS, { ...INITIALIZED, agentInfo: { name: 'OpenCode', version: '2.3.0' }, _meta: { steering: { supported: true } } })
    update(steerable, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'goal', description: 'keep working until an objective is met [pause|resume|clear]' }]
    })
    steerable.apply({ dir: 'out', at: 3, frame: steerable.send('/goal steer me').logged, ref: 'steered' })
    const steer = Request.parse(steerable.steer('extra note').logged)
    steerable.apply({ dir: 'out', at: 4, frame: steer, ref: 'steer-1' })
    receive(steerable, { id: steer.id, result: { outcome: 'injected' } }, 4)
    receive(steerable, { id: 'opencode-prompt-1', result: { stopReason: 'end_turn' } }, 5)
    expect(items(steerable, 'notice')).toEqual([
      expect.objectContaining({ id: 'opencode-goal:steered', text: expect.stringContaining('OpenCode 在后台执行') })
    ])
  })

  it('skips the /goal notice when OpenCode does not advertise goal, produces visible output, fails, exits, or ends without end_turn', () => {
    // OpenCode 2.1.x without GoalPlugin: available_commands_update has no `goal` command.
    const older = opened()
    update(older, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact' }] })
    older.apply({ dir: 'out', at: 3, frame: older.send('/goal Create hello.txt').logged, ref: 'no-goal' })
    receive(older, { id: 'opencode-prompt-1', result: { stopReason: 'end_turn' } }, 4)
    expect(items(older, 'notice')).toEqual([])

    // Visible output (text, whitespace-then-text, reasoning, tool_call_update, non-empty plan, permission, ask) suppresses the notice.
    const driver = opened()
    update(driver, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'goal', description: 'keep working until an objective is met [pause|resume|clear]' }]
    })

    driver.apply({ dir: 'out', at: 3, frame: driver.send('/goal write hi').logged, ref: 'streamed-text' })
    update(driver, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '   ' } })
    update(driver, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on it.' } })
    receive(driver, { id: 'opencode-prompt-1', result: { stopReason: 'end_turn' } }, 4)

    driver.apply({ dir: 'out', at: 4, frame: driver.send('/goal think only').logged, ref: 'streamed-reasoning' })
    update(driver, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning steps...' } })
    receive(driver, { id: 'opencode-prompt-2', result: { stopReason: 'end_turn' } }, 5)

    driver.apply({ dir: 'out', at: 5, frame: driver.send('/goal run tool').logged, ref: 'streamed-tool' })
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
    receive(driver, { id: 'opencode-prompt-3', result: { stopReason: 'end_turn' } }, 6)

    driver.apply({ dir: 'out', at: 7, frame: driver.send('/goal plan work').logged, ref: 'streamed-plan' })
    update(driver, { sessionUpdate: 'plan', entries: [{ content: 'Step 1', status: 'in_progress' }] })
    receive(driver, { id: 'opencode-prompt-4', result: { stopReason: 'end_turn' } }, 8)

    driver.apply({ dir: 'out', at: 9, frame: driver.send('/goal ask permission').logged, ref: 'permission' })
    receive(driver, {
      id: 9,
      method: 'session/request_permission',
      params: {
        sessionId: 'ses_1',
        toolCall: { toolCallId: 'call_2', name: 'shell', title: 'ls', kind: 'execute', status: 'pending' },
        options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }]
      }
    }, 9)
    receive(driver, { id: 'opencode-prompt-5', result: { stopReason: 'end_turn' } }, 10)

    driver.apply({ dir: 'out', at: 11, frame: driver.send('/goal antumi ask').logged, ref: 'antumi-ask' })
    driver.apply({ dir: 'ask', at: 11, requestId: 'antumi:terminal-run:1', ask: { kind: 'terminal-run', command: 'echo hi', cwd: '/work/repo' } })
    receive(driver, { id: 'opencode-prompt-6', result: { stopReason: 'end_turn' } }, 12)

    // Errors, cancellations, non-end_turn stopReason, and non-/goal commands emit no goal notice.
    driver.apply({ dir: 'out', at: 13, frame: driver.send('/goal pause').logged, ref: 'failed' })
    receive(driver, { id: 'opencode-prompt-7', error: { code: -32603, message: 'Internal error: No active goal to pause.' } }, 14)

    driver.apply({ dir: 'out', at: 15, frame: driver.send('/goal cancel me').logged, ref: 'cancelled' })
    receive(driver, { id: 'opencode-prompt-8', result: { stopReason: 'cancelled' } }, 16)

    driver.apply({ dir: 'out', at: 17, frame: driver.send('/goal max tokens').logged, ref: 'max-tokens' })
    receive(driver, { id: 'opencode-prompt-9', result: { stopReason: 'max_tokens' } }, 18)

    driver.apply({ dir: 'out', at: 19, frame: driver.send('/review').logged, ref: 'other-command' })
    receive(driver, { id: 'opencode-prompt-10', result: { stopReason: 'end_turn' } }, 20)

    // Process exit during a /goal turn emits no goal notice.
    driver.apply({ dir: 'out', at: 21, frame: driver.send('/goal exit mid-turn').logged, ref: 'exited' })
    driver.apply({ dir: 'exit', at: 22, code: 1, stderr: 'crashed' })

    expect(items(driver, 'notice')).toEqual([])
  })
})

