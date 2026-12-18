import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { diffCounts, type ChatItem } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from './acp-driver'
import type { AcpDialect } from './acp-dialect'

// An agent that speaks plain ACP and adds nothing: what a new agent's dialect starts from.
const plain: AcpDialect = { name: 'Plain', idPrefix: 'plain', modes: { ask: 'default', plan: 'plan' } }
const OPTIONS: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const Request = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), error: z.looseObject({ code: z.number() }).optional() })
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] }

const receive = (driver: AcpDriver, frame: unknown, at = 2) => driver.apply({ dir: 'in', at, frame })
const due = (driver: AcpDriver) => {
  const frames = driver.due()
  frames.forEach((frame) => driver.apply({ dir: 'out', at: 1, frame }))
  return frames.map((frame) => Request.parse(frame))
}
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

function opened(options: ChatStageOptions = OPTIONS): AcpDriver {
  const driver = new AcpDriver(plain, 'stage', options)
  due(driver)
  // Listing auth methods asks nothing of a dialect that names none: the CLI is signed in on its own.
  receive(driver, { id: 'plain-init', result: { protocolVersion: 1, authMethods: [{ id: 'oauth' }] } })
  due(driver)
  receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
  return driver
}

describe('ACP without a dialect of its own', () => {
  it('opens a session with nothing but the standard handshake', () => {
    const driver = new AcpDriver(plain, 'stage', OPTIONS)
    const [init] = due(driver)
    expect(init).toMatchObject({ id: 'plain-init', method: 'initialize', params: { clientCapabilities: { terminal: false } } })
    expect(JSON.stringify(init)).not.toContain('_meta')
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, authMethods: [{ id: 'oauth' }] } })
    expect(due(driver).map((frame) => frame.method)).toEqual(['session/new'])
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    expect(driver.ready()).toBe(true)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'plan'] })
  })

  it('runs a turn: streamed reply, a command named by its kind, an approval, the end', () => {
    const driver = opened()
    const message = driver.send('hello')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    expect(Request.parse(message.wire)).toMatchObject({ id: 'plain-prompt-1', method: 'session/prompt' })
    expect(driver.turnSignal(message.logged, 'out')).toBe('prompt')

    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running the tests.' } } } })
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'tool_call', toolCallId: 'call', title: 'pnpm test', kind: 'execute', status: 'pending', rawInput: { command: 'pnpm test' } } } })
    receive(driver, { id: 7, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'call', title: 'pnpm test', kind: 'execute' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    expect(driver.activity()).toBe('awaiting')
    const [approval] = items(driver, 'approval')
    expect(approval).toMatchObject({ tool: 'commandExecution', title: 'pnpm test' })
    const answer = driver.respond(approval!.requestId, { decision: 'allow', choice: 'yes' })
    expect(answer).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'yes' } } }])
    answer.forEach((frame) => driver.apply({ dir: 'out', at: 4, frame }))

    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call', status: 'completed', rawOutput: { exitCode: 0 } } } })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    // The command itself, as Claude's and Codex's cards show one, not the JSON it came in.
    expect(items(driver, 'tool')[0]).toMatchObject({ name: 'commandExecution', input: 'pnpm test', status: 'done', execution: { status: 'completed', exitCode: 0 } })
    expect(items(driver, 'turn')[0]).toMatchObject({ state: 'completed', error: null })
    expect(driver.takeMessages().map((each) => each.role)).toEqual(['user', 'assistant'])
  })

  it('refuses an edit of a reference project itself, and leaves other requests to the user', () => {
    const driver = opened({ ...OPTIONS, references: ['/refs/docs'] })
    driver.apply({ dir: 'out', at: 3, frame: driver.send('hello').logged })
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
    const ask = (id: number, toolCall: object) => receive(driver, { id, method: 'session/request_permission', params: { sessionId: 'session', toolCall, options } })
    ask(7, { toolCallId: 'edit', title: 'Edit `/refs/docs/README.md`', kind: 'edit', content: [{ type: 'diff', path: '/refs/docs/README.md', oldText: 'a', newText: 'b' }] })
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'no' } } }])
    expect(items(driver, 'approval')[0]).toMatchObject({ resolution: 'denied', detail: expect.stringContaining('/refs/docs/README.md') })
    // Antigravity names the file in the request's locations, with no diff.
    ask(10, { toolCallId: 'write', title: 'Run write_to_file?', kind: 'edit', locations: [{ path: '/refs/docs/new.md' }], rawInput: { TargetFile: '/refs/docs/new.md' } })
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 10, result: { outcome: { outcome: 'selected', optionId: 'no' } } }])
    expect(driver.activity()).not.toBe('awaiting')
    // Rejecting for good would bar edits of the project itself too.
    receive(driver, { id: 11, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'again', title: 'Edit', kind: 'edit', rawInput: { path: '/refs/docs/README.md' } }, options: [options[0], { optionId: 'never', name: 'Always reject', kind: 'reject_always' }] } })
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 11, result: { outcome: { outcome: 'cancelled' } } }])
    // Reading there, editing elsewhere, or a folder that only shares the name, is the user's to answer.
    ask(8, { toolCallId: 'read', title: 'Read', kind: 'read', locations: [{ path: '/refs/docs/README.md' }] })
    ask(9, { toolCallId: 'other', title: 'Edit', kind: 'edit', rawInput: { filePath: '/refs/docs-v2/README.md' } })
    ask(12, { toolCallId: 'rel-local', title: 'Edit', kind: 'edit', rawInput: { path: 'src/a.ts' } })
    expect(due(driver)).toEqual([])
    expect(items(driver, 'approval').filter((item) => item.resolution === null)).toHaveLength(3)
    // A relative path from cwd that reaches the reference folder is still refused.
    ask(13, { toolCallId: 'rel-ref', title: 'Edit', kind: 'edit', rawInput: { path: '../refs/docs/README.md' } })
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 13, result: { outcome: { outcome: 'selected', optionId: 'no' } } }])
  })

  it('answers a bare decision with the option of its kind, and refuses one it offers none of', () => {
    const driver = opened()
    driver.apply({ dir: 'out', at: 3, frame: driver.send('hello').logged })
    receive(driver, { id: 7, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'call', title: 'pnpm test', kind: 'execute' }, options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    const [approval] = items(driver, 'approval')
    expect(driver.respond(approval!.requestId, { decision: 'allow' })).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'yes' } } }])
    expect(driver.respond(approval!.requestId, { decision: 'allowForSession' })).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'always' } } }])

    receive(driver, { id: 8, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'other', title: 'rm', kind: 'execute' }, options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    const second = items(driver, 'approval').find((item) => item.requestId !== approval!.requestId)
    expect(() => driver.respond(second!.requestId, { decision: 'allow' })).toThrow(expect.objectContaining({ reason: 'chat-option-invalid' }))
  })

  it('shows no input for a call on a file its title names, and the rest of a search\'s', () => {
    const driver = opened()
    driver.apply({ dir: 'out', at: 3, frame: driver.send('look').logged })
    const call = (toolCallId: string, kind: string, rawInput: unknown) => receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'tool_call', toolCallId, title: kind, kind, status: 'completed', rawInput } } })
    call('read', 'read', { path: '/work/a.ts' })
    call('search', 'search', { path: '/work', pattern: 'TODO' })
    expect(items(driver, 'tool').map((tool) => [tool.title, tool.input])).toEqual([['/work/a.ts', null], ['/work', '{"path":"/work","pattern":"TODO"}']])
  })

  it('tells the agent of the user\'s vault ahead of its first prompt only, and only on the wire', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, knowledgeBase: { path: '/notes/vault', write: true } })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: true } } } })
    const [session] = due(driver)
    expect(session).toMatchObject({ method: 'session/new', params: { additionalDirectories: ['/notes/vault'] } })
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    const first = driver.send('hello')
    expect(Request.parse(first.wire).params).toMatchObject({ prompt: [{ type: 'text', text: expect.stringMatching(/^用户的 Obsidian 知识库在 \/notes\/vault。[\s\S]*\n\nhello$/) }] })
    expect(Request.parse(first.logged).params).toEqual({ sessionId: 'session', prompt: [{ type: 'text', text: 'hello' }] })
    driver.apply({ dir: 'out', at: 3, frame: first.logged })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    expect(Request.parse(driver.send('again').wire).params).toMatchObject({ prompt: [{ type: 'text', text: 'again' }] })
    // A vault it may not write is no folder of the session: it reads the vault by its path.
    const reading = new AcpDriver(plain, 'stage', { ...OPTIONS, knowledgeBase: { path: '/notes/vault', write: false } })
    due(reading)
    receive(reading, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: true } } } })
    expect(JSON.stringify(due(reading))).not.toContain('additionalDirectories')
  })

  it('sends a command as it is, its start note going with the next message, as the log retells', () => {
    const options = { ...OPTIONS, instructions: '以审稿人的身份回答。' }
    const wire = (sent: { wire: unknown }) => z.object({ prompt: z.array(z.object({ text: z.string() })) }).parse(Request.parse(sent.wire).params).prompt[0]?.text
    const turn = (driver: AcpDriver, text: string, n: number) => {
      const sent = driver.send(text)
      driver.apply({ dir: 'out', at: 3, frame: sent.logged })
      receive(driver, { id: `plain-prompt-${n}`, result: { stopReason: 'end_turn' } })
      return sent
    }
    const driver = opened(options)
    expect(wire(turn(driver, ' /compact', 1))).toBe(' /compact')
    expect(wire(turn(driver, 'hello', 2))).toBe('以审稿人的身份回答。\n\nhello')
    expect(wire(turn(driver, 'again', 3))).toBe('again')

    // A stage rebuilt from its log knows what went: the note still owed after the command alone.
    const rebuilt = opened(options)
    rebuilt.apply({ dir: 'out', at: 3, frame: rebuilt.send('/compact').logged })
    receive(rebuilt, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    expect(wire(rebuilt.send('hello'))).toBe('以审稿人的身份回答。\n\nhello')
    rebuilt.apply({ dir: 'out', at: 4, frame: rebuilt.send('hello').logged })
    receive(rebuilt, { id: 'plain-prompt-2', result: { stopReason: 'end_turn' } })
    expect(wire(rebuilt.send('again'))).toBe('again')
  })

  it('gives extra folders to an agent that names the capability with an object, as the protocol now does', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, extraDirs: ['/other'] })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: {} } } } })
    expect(driver.failure()).toBeNull()
    expect(due(driver)).toEqual([expect.objectContaining({ method: 'session/new', params: expect.objectContaining({ additionalDirectories: ['/other'] }) })])
  })

  it('refuses requests from extensions it never declared', () => {
    const driver = opened()
    const message = driver.send('hello')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    receive(driver, { id: 8, method: 'cursor/ask_question', params: { toolCallId: 'q', questions: [{ id: 'a', prompt: 'Which?', options: [] }] } })
    expect(items(driver, 'question')).toEqual([])
    expect(due(driver)).toContainEqual(expect.objectContaining({ id: 8, error: expect.objectContaining({ code: -32601 }) }))
  })

  it('passes Markdown conventions only on the first wire prompt', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, knowledgeBase: { path: '/notes/plain', write: true, kind: 'markdown' } })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    const first = driver.send('hello')
    expect(JSON.stringify(first.wire)).toContain('普通 Markdown')
    expect(JSON.stringify(first.wire)).toContain('相对路径链接')
    expect(JSON.stringify(first.wire)).not.toContain('Obsidian')
    expect(JSON.stringify(first.logged)).not.toContain('知识库')
    driver.apply({ dir: 'out', at: 3, frame: first.logged })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    expect(JSON.stringify(driver.send('again').wire)).not.toContain('知识库')
  })

  it('switches modes by the ids its dialect maps Antumi\'s to', () => {
    const driver = opened()
    expect(Request.parse(driver.setOption('permissionMode', 'plan')[0])).toMatchObject({ method: 'session/set_mode', params: { modeId: 'plan' } })
    expect(() => driver.setOption('permissionMode', 'readOnly')).toThrow()
  })

  it('counts a turn\'s tokens as its answer reports them, cache in the input and reasoning in the output', () => {
    const driver = opened()
    const turn = (n: number, usage: unknown, cost?: number) => {
      const message = driver.send(`turn ${n}`)
      driver.apply({ dir: 'out', at: 3, frame: message.logged })
      if (cost !== undefined) receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: cost, currency: 'USD' } } } })
      receive(driver, { id: `plain-prompt-${n}`, result: { stopReason: 'end_turn', ...(usage ? { usage } : {}) } })
      return items(driver, 'turn').at(-1)
    }
    // The session's cost is a running total: a turn's is what it added.
    expect(turn(1, { inputTokens: 100, outputTokens: 20, thoughtTokens: 5, cachedReadTokens: 900, totalTokens: 1025 }, 0.25)).toMatchObject({
      usage: { input: 1000, output: 25 },
      metering: { models: [{ input: 1000, output: 25, cacheRead: 900, cacheWrite: null, costUsd: 0.25 }], reportedCostUsd: 0.25 }
    })
    expect(turn(2, { inputTokens: 10, outputTokens: 2 }, 0.4)).toMatchObject({ usage: { input: 10, output: 2 }, metering: { reportedCostUsd: 0.15 } })
    // An agent that reports neither leaves the turn without: nothing is made up.
    const silent = turn(3, null)
    expect(silent).not.toHaveProperty('usage')
    expect(silent).not.toHaveProperty('metering')
    // Token reporting does not mean the provider also reported a zero-dollar bill.
    expect(turn(4, { inputTokens: 10, outputTokens: 2 })).toMatchObject({ metering: { reportedCostUsd: null, models: [{ costUsd: null }] } })
  })

  it('on a provider, offers only its models, keeps no cost, and fails rather than run another model', () => {
    const providerModels = [{ id: 'antumi-ark/ark-code-latest', label: 'Ark Code', description: null, efforts: [], isDefault: true }]
    const models = { currentModelId: 'antumi-ark/ark-code-latest', availableModels: [{ modelId: 'opencode/big-pickle', name: 'Big Pickle' }, { modelId: 'antumi-ark/ark-code-latest', name: 'ark-code-latest' }] }
    const start = (model: string) => {
      const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, providerModels, preferred: { model } })
      due(driver)
      receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
      due(driver)
      receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes, models } })
      return driver
    }
    const driver = start('antumi-ark/ark-code-latest')
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'state').at(-1)?.models).toEqual([{ id: 'antumi-ark/ark-code-latest', label: 'Ark Code', description: null, efforts: [], isDefault: true }])
    const message = driver.send('hi')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: 0.5, currency: 'USD' } } } })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } } })
    expect(items(driver, 'turn').at(-1)).toMatchObject({ usage: { input: 10, output: 2 }, metering: { models: [{ costUsd: null }], reportedCostUsd: null } })
    expect(() => driver.setOption('model', 'opencode/big-pickle')).toThrow(expect.objectContaining({ reason: 'chat-option-invalid' }))
    expect(start('opencode/big-pickle').failure()).toContain('opencode/big-pickle')
  })

  it('leaves a resumed session\'s first cost unknown: its running total before the turn is not known', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, resume: 'session' })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { modes } })
    const message = driver.send('again')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: 3, currency: 'USD' } } } })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } } })
    expect(items(driver, 'turn').at(-1)).toMatchObject({ usage: { input: 10, output: 2 }, metering: { reportedCostUsd: null } })
  })
})

describe('ACP agents that run a little off the standard', () => {
  const update = (driver: AcpDriver, body: object) => receive(driver, { method: 'session/update', params: { sessionId: 'session', update: body } })
  const prompt = (driver: AcpDriver) => driver.apply({ dir: 'out', at: 3, frame: driver.send('go').logged })
  const config = [
    { type: 'select', id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
    { type: 'boolean', id: 'multitask', name: 'Multitask', currentValue: false }
  ]
  function openedWith(dialect: AcpDialect, options: ChatStageOptions = OPTIONS): AcpDriver {
    const driver = new AcpDriver(dialect, 'stage', options)
    due(driver)
    receive(driver, { id: `${dialect.idPrefix}-init`, result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: `${dialect.idPrefix}-session`, result: { sessionId: 'session', configOptions: config } })
    return driver
  }

  it('accepts tool-only todos without swallowing JSON-RPC responses that have no method', () => {
    const dialect: AcpDialect = { ...plain, createTodos: () => ({
      tool: (value) => z.looseObject({ name: z.literal('steps') }).safeParse(value).success ? [{ content: 'Look', status: 'pending', activeForm: null }] : null,
      update: () => { throw new Error('Tool-only todos have no RPC method') }
    }) }
    const driver = openedWith(dialect)
    expect(driver.ready()).toBe(true)
    prompt(driver)
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'steps', name: 'steps', kind: 'other' })
    expect(items(driver, 'state').at(-1)?.todos).toEqual([{ content: 'Look', status: 'pending', activeForm: null }])
    expect(items(driver, 'tool')).toEqual([])
    receive(driver, { id: 70, method: 'custom/request', params: { steps: [] } })
    expect(due(driver)).toContainEqual(expect.objectContaining({ id: 70, error: expect.objectContaining({ code: -32601 }) }))
    expect(items(driver, 'state').at(-1)?.todos).toEqual([{ content: 'Look', status: 'pending', activeForm: null }])
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    expect(items(driver, 'turn')[0]?.state).toBe('completed')
  })

  it('uses optional title and description hooks for calls and approvals, retaining them on bare updates', () => {
    const dialect: AcpDialect = { ...plain,
      toolTitle: (raw, context) => {
        if (raw === undefined) {
          expect(context.previousTitle).toBe('rg files')
          return context.previousTitle ?? null
        }
        expect(context).toMatchObject({ name: 'commandExecution', rawName: 'shell', kind: 'execute', title: 'Run shell' })
        return 'rg files'
      },
      toolDescription: (raw) => {
        expect(raw).not.toBeUndefined()
        return '  Search files  '
      },
      toolInput: (raw, context) => {
        if (raw !== undefined) expect(context.name).toBe('shell')
        return raw === undefined ? undefined : { command: 'rg files', description: 'Search files' }
      }
    }
    const driver = openedWith(dialect)
    prompt(driver)
    const call = { toolCallId: 'run', name: 'shell', title: 'Run shell', kind: 'execute', rawInput: {} }
    update(driver, { sessionUpdate: 'tool_call', ...call })
    receive(driver, { id: 71, method: 'session/request_permission', params: { toolCall: call, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } })
    expect(items(driver, 'approval')[0]).toMatchObject({ title: 'rg files', detail: 'Search files' })
    receive(driver, { id: 77, method: 'session/request_permission', params: { toolCall: { toolCallId: 'run', title: 'Run shell' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } })
    expect(items(driver, 'approval')[1]?.title).toBe('rg files')
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'run', status: 'completed' })
    expect(items(driver, 'tool')[0]).toMatchObject({ title: 'rg files', description: 'Search files', input: 'rg files', status: 'done' })
  })

  it('normalizes locations, diffs and saved file contents before a bare completion', () => {
    const dialect: AcpDialect = { ...plain,
      normalizePath: (filePath) => filePath.replace(/^\/wire/, ''),
      toolInput: (raw, context) => {
        if (context.locations) expect(context.locations[0]?.path).toBe('/work/p.md')
        return raw
      },
      toolTitle: (_raw, context) => context.locations?.[0]?.path ?? null,
      permissionPrompt: () => ({ kind: 'plan', path: '/work/p.md', runMode: 'ask' })
    }
    const driver = openedWith(dialect)
    prompt(driver)
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'edit', kind: 'edit', locations: [{ path: '/wire/work/p.md', line: 2 }], content: [{ type: 'diff', path: '/wire/work/p.md', oldText: 'old', newText: '# Plan' }] })
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed' })
    expect(items(driver, 'tool')[0]).toMatchObject({ title: '/work/p.md', diffs: [{ path: '/work/p.md', patch: '@@\n-old\n+# Plan' }] })
    receive(driver, { id: 72, method: 'session/request_permission', params: { toolCall: { toolCallId: 'review' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } })
    expect(items(driver, 'approval')[0]?.detail).toBe('# Plan')
  })

  it('normalizes every write path before fencing reference project permissions', () => {
    const dialect: AcpDialect = { ...plain, normalizePath: (filePath) => filePath.replace(/^\/wire/, '') }
    const driver = new AcpDriver(dialect, 'stage', { ...OPTIONS, references: ['/refs/docs'] })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    prompt(driver)
    const calls = [
      { rawInput: { Path: '/wire/refs/docs/a.md' } },
      { rawInput: { AbsolutePath: '/wire/refs/docs/a.md' } },
      { rawInput: { absolute_path: '/wire/refs/docs/a.md' } },
      { locations: [{ path: '/wire/refs/docs/a.md' }] },
      { content: [{ type: 'diff', path: '/wire/refs/docs/a.md', oldText: 'a', newText: 'b' }] }
    ]
    calls.forEach((call, index) => {
      receive(driver, { id: 73 + index, method: 'session/request_permission', params: { toolCall: { toolCallId: `edit-${index}`, kind: 'edit', ...call }, options: [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
      expect(due(driver)).toContainEqual({ jsonrpc: '2.0', id: 73 + index, result: { outcome: { outcome: 'selected', optionId: 'no' } } })
    })
    expect(items(driver, 'approval')).toHaveLength(5)
    for (const approval of items(driver, 'approval')) expect(approval).toMatchObject({ resolution: 'denied', detail: expect.stringContaining('/refs/docs/a.md') })
  })

  it('fences announced writes without normalizing adapted paths a second time', () => {
    const normalize = (filePath: string) => {
      expect(filePath).toMatch(/^\/wire\//)
      return filePath.replace(/^\/wire/, '')
    }
    const dialect: AcpDialect = { ...plain, normalizePath: normalize,
      toolInput: (raw) => {
        const input = z.looseObject({ wirePath: z.string() }).safeParse(raw).data
        return input ? { path: normalize(input.wirePath), content: 'new' } : raw
      }
    }
    const driver = openedWith(dialect, { ...OPTIONS, references: ['/refs/docs'] })
    prompt(driver)
    const calls = [
      { locations: [{ path: '/wire/refs/docs/a.md' }] },
      { content: [{ type: 'diff', path: '/wire/refs/docs/a.md', oldText: 'a', newText: 'b' }] },
      { rawInput: { wirePath: '/wire/refs/docs/a.md' } }
    ]
    calls.forEach((call, index) => {
      update(driver, { sessionUpdate: 'tool_call', toolCallId: `edit-${index}`, kind: 'edit', ...call })
      receive(driver, { id: 80 + index, method: 'session/request_permission', params: { toolCall: { toolCallId: `edit-${index}` }, options: [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
      expect(due(driver)).toContainEqual({ jsonrpc: '2.0', id: 80 + index, result: { outcome: { outcome: 'selected', optionId: 'no' } } })
    })
    for (const approval of items(driver, 'approval')) expect(approval).toMatchObject({ resolution: 'denied', detail: expect.stringContaining('/refs/docs/a.md') })
  })

  it.each([{ name: 'call_mcp_tool' }, { kind: 'execute' }])('passes the previous resolved name and output context on an incremental $name $kind frame', (patch) => {
    const dialect: AcpDialect = { ...plain,
      toolName: (raw, name, _title, _id, context) => {
        if (raw !== undefined) return 'antumi.show_preview'
        expect(context?.previous).toBe('antumi.show_preview')
        expect(name).toBe(patch.name)
        return context?.previous ?? null
      },
      toolOutput: (_raw, context) => {
        expect(context?.name).toBe('antumi.show_preview')
        return undefined
      }
    }
    const driver = openedWith(dialect)
    prompt(driver)
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'mcp', name: 'call_mcp_tool', kind: 'execute', rawInput: {} })
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'mcp', ...patch, status: 'completed', rawOutput: { exit_code: 0, ok: true }, content: [{ type: 'content', content: { type: 'text', text: 'Preview ready' } }] })
    expect(items(driver, 'tool')[0]).toMatchObject({ name: 'antumi.show_preview', output: 'Preview ready', status: 'done' })
    expect(items(driver, 'tool')[0]?.execution).toBeUndefined()
  })

  it('uses field titles as questions only when the dialect opts into formFieldTitles', () => {
    for (const formFieldTitles of [false, true] as const) {
      const driver = openedWith({ ...plain, formQuestions: true, formFieldTitles })
      prompt(driver)
      receive(driver, { id: 76, method: 'elicitation/create', params: { mode: 'form', message: 'Question from message', requestedSchema: { properties: {
        q1: { title: 'Question from field', description: 'Field description', oneOf: [{ const: '1', title: 'Yes' }] },
        q1_other: { title: 'Other' }
      } } } })
      expect(items(driver, 'question')[0]?.questions).toMatchObject([{ id: 'q1', header: formFieldTitles ? '' : 'Question from field', question: formFieldTitles ? 'Question from field' : 'Question from message' }])
    }
  })

  it('opens past a config option of a kind it cannot read, rather than calling the session invalid', () => {
    const driver = openedWith(plain)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'plan'] })
  })

  it('asks a form (elicitation/create) only for a dialect that takes forms, one question per field with choices', () => {
    const form = (id: number) => ({ id, method: 'elicitation/create', params: { mode: 'form', sessionId: 'session', message: 'Pick the stack', requestedSchema: { type: 'object', properties: {
      db: { type: 'string', title: 'Database', description: 'Which database?', oneOf: [{ const: 'pg', title: 'Postgres' }, { const: 'sqlite', title: 'SQLite' }] },
      tools: { type: 'array', title: 'Tools', description: 'Which tools?', items: { anyOf: [{ const: 'lint', title: 'Lint' }, { const: 'test', title: 'Test' }] } },
      note: { type: 'string', title: 'Other' }
    } } } })
    const plainDriver = openedWith(plain)
    prompt(plainDriver)
    receive(plainDriver, form(8))
    expect(items(plainDriver, 'question')).toEqual([])
    expect(due(plainDriver)).toContainEqual(expect.objectContaining({ id: 8, error: expect.objectContaining({ code: -32601 }) }))
    const dialect: AcpDialect = { ...plain, formQuestions: true }
    const fresh = new AcpDriver(dialect, 'stage', OPTIONS)
    expect(due(fresh)[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: { elicitation: { form: {} } } } })
    const driver = openedWith(dialect)
    prompt(driver)
    receive(driver, form(9))
    const asked = items(driver, 'question')[0]!
    expect(asked.questions).toEqual([
      { id: 'db', header: 'Database', question: 'Which database?', options: [{ id: 'pg', label: 'Postgres', description: null }, { id: 'sqlite', label: 'SQLite', description: null }], multiSelect: false, freeTextField: false },
      { id: 'tools', header: 'Tools', question: 'Which tools?', options: [{ id: 'lint', label: 'Lint', description: null }, { id: 'test', label: 'Test', description: null }], multiSelect: true, freeTextField: false }
    ])
    expect(() => driver.respond(asked.requestId, { decision: 'allow', answers: { db: ['pg', 'sqlite'], tools: [] } })).toThrow()
    const answer = driver.respond(asked.requestId, { decision: 'allow', answers: { db: ['sqlite'], tools: ['lint', 'test'] } })
    expect(answer).toEqual([{ jsonrpc: '2.0', id: 9, result: { action: 'accept', content: { db: 'sqlite', tools: ['lint', 'test'] } } }])
    answer.forEach((frame) => driver.apply({ dir: 'out', at: 4, frame }))
    expect(items(driver, 'question')[0]).toMatchObject({ resolution: 'answered', answers: { db: ['sqlite'], tools: ['lint', 'test'] } })
    // A form with nothing to choose from is declined rather than left waiting.
    receive(driver, { id: 10, method: 'elicitation/create', params: { mode: 'form', sessionId: 'session', message: 'Your name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } } })
    expect(due(driver)).toContainEqual({ jsonrpc: '2.0', id: 10, result: { action: 'decline' } })
  })
  it('lets a dialect read a call\'s result and its input, for the card and the approval', () => {
    const dialect: AcpDialect = {
      ...plain,
      toolInput: (raw) => z.looseObject({ command: z.string(), threadId: z.string() }).safeParse(raw).success ? { command: z.looseObject({ command: z.string() }).parse(raw).command, description: 'why' } : raw,
      toolOutput: (raw) => { const out = z.looseObject({ code: z.number(), text: z.string() }).safeParse(raw).data; return out ? { text: out.text, exitCode: out.code } : undefined }
    }
    const driver = openedWith(dialect)
    prompt(driver)
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'run', title: 'make', kind: 'execute', rawInput: { command: 'make', threadId: 't' } })
    receive(driver, { id: 6, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'run', title: 'make', kind: 'execute', content: [{ type: 'content', content: { type: 'text', text: 'why\nProposed Amendment: make' } }], rawInput: { command: 'make', threadId: 't' } }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } })
    expect(items(driver, 'approval')[0]).toMatchObject({ title: 'make', detail: 'why' })
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'run', status: 'failed', rawOutput: { code: 2, text: '' } })
    // The approval's words it showed while waiting give way to what the call reported: nothing.
    expect(items(driver, 'tool')[0]).toMatchObject({ output: null, execution: { status: 'failed', exitCode: 2 } })
  })
  it('says to sign in when opening a session needs one', () => {
    const driver = new AcpDriver(plain, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', error: { code: -32000, message: 'Authentication required' } })
    expect(driver.failure()).toBe('Plain 未登录，请先在终端里登录后重试')
  })

  it('names an untitled approval after the call it announced, and shows a subagent’s brief once it streams in', () => {
    const driver = openedWith(plain)
    prompt(driver)
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'run', title: 'pnpm test', kind: 'execute', rawInput: { command: 'pnpm test' } })
    receive(driver, { id: 5, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'run' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } })
    expect(items(driver, 'approval')[0]).toMatchObject({ title: 'pnpm test' })
    const tasks = openedWith({ ...plain, toolName: (_input, _name, title) => (title === 'Agent' ? 'Task' : null) })
    prompt(tasks)
    update(tasks, { sessionUpdate: 'tool_call', toolCallId: 'task', title: 'Agent', rawInput: {} })
    update(tasks, { sessionUpdate: 'tool_call_update', toolCallId: 'task', rawInput: { description: 'Check CI', prompt: 'look' } })
    expect(items(tasks, 'tool')[0]).toMatchObject({ name: 'Task', input: expect.stringContaining('look') })
  })

  it('reviews a plan from the file its call wrote, its diff announced before the call completed bare, and switches mode with the approval', () => {
    const dialect: AcpDialect = { ...plain, planApprovalSetsMode: true, permissionPrompt: () => ({ kind: 'plan', path: '/plans/p.md', runMode: 'ask' }) }
    const driver = openedWith(dialect)
    prompt(driver)
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'write', title: 'Write', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: '/plans/p.md', oldText: null, newText: '# Plan' }] })
    update(driver, { sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Wrote it' } }] })
    receive(driver, { id: 6, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'exit' }, options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    const plan = items(driver, 'approval')[0]!
    expect(plan).toMatchObject({ detail: '# Plan', runModes: ['ask'] })
    expect(driver.respond(plan.requestId, { decision: 'allow' })).toEqual([
      { jsonrpc: '2.0', id: 6, result: { outcome: { outcome: 'selected', optionId: 'ok' } } },
      { jsonrpc: '2.0', id: 'plain-plan-run-number%3A6', method: 'session/set_config_option', params: { sessionId: 'session', configId: 'mode', value: 'default' } }
    ])
  })

  it('keeps the steps of a subagent run inside the session on its Task card, each call counted once', () => {
    const dialect: AcpDialect = { ...plain, toolName: (_input, _name, title) => (title === 'Agent' ? 'Task' : null), subagentOf: (body) => z.looseObject({ parent: z.string() }).safeParse(body).data?.parent ?? null }
    const driver = openedWith(dialect)
    prompt(driver)
    update(driver, { sessionUpdate: 'tool_call', toolCallId: 'task', title: 'Agent', rawInput: { description: 'Check CI' } })
    for (const status of ['in_progress', 'pending']) update(driver, { sessionUpdate: 'tool_call', toolCallId: 'child', title: 'Bash', kind: 'execute', status, parent: 'task' })
    update(driver, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'CI is green' }, parent: 'task' })
    expect(items(driver, 'tool')).toMatchObject([{ id: 'tool:task', metrics: { tools: 1 } }])
    expect(items(driver, 'assistant')).toEqual([])
  })

  it('refuses, before it goes, a prompt longer than the line its transport reads', () => {
    const driver = openedWith({ ...plain, maxLineBytes: 1024 })
    expect(() => driver.send('x'.repeat(2048))).toThrow(expect.objectContaining({ reason: 'chat-prompt-too-large' }))
    expect(driver.send('short').wire).toMatchObject({ method: 'session/prompt' })
  })

  it('refuses read-only stages when a dialect declares neither a native readOnly mode nor a readOnlyMode fallback', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, readOnly: true })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    expect(driver.ready()).toBe(false)
    expect(driver.failure()).toContain('readOnly')
  })
})


describe('ACP takeover edge cases', () => {
  const takeover: AcpDialect = { ...plain, steer: { method: 'session/prompt', key: 'prompt', mode: 'takeover', outcome: () => null } }
  function steeringDriver(dialect = takeover) {
    const driver = new AcpDriver(dialect, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    driver.apply({ dir: 'out', at: 3, frame: driver.send('work').logged, ref: 'r1' })
    return driver
  }
  const steer = (driver: AcpDriver, ref: string, strict = false) => {
    const outgoing = driver.steer(ref)
    driver.apply({ dir: 'out', at: 4, frame: outgoing.logged, ref, strict })
    return Request.parse(outgoing.logged).id
  }

  it('classifies a normal prompt before and after initialize, and a takeover response as turn activity', () => {
    const driver = new AcpDriver(takeover, 'stage', OPTIONS)
    expect(driver.turnSignal({ method: 'session/prompt', id: 'plain-prompt-1' }, 'out')).toBe('prompt')
    expect(driver.turnSignal({ method: 'session/prompt' }, 'out')).toBe('prompt')
    expect(driver.turnSignal({ method: 'session/prompt', id: 'plain-steer-1' }, 'out')).toBeNull()
    expect(driver.turnSignal({ id: 'plain-steer-1', result: {} }, 'in')).toBe('turn')
    expect(driver.turnSignal({ id: 'another-steer-1', result: {} }, 'in')).toBeNull()
    const active = steeringDriver()
    expect(active.activeTurnRef()).toBe('r1')
    expect(items(active, 'user')).toMatchObject([{ id: 'u:r1', text: 'work' }])
  })

  it.each([false, true])('ignores a stale prompt response with error=%s while a different prompt owns the turn', (error) => {
    const driver = steeringDriver()
    // A replay can contain a later prompt while an earlier request is still unanswered.
    driver.apply({ dir: 'out', at: 5, frame: { id: 'plain-prompt-2', method: 'session/prompt', params: { sessionId: 'session', prompt: [{ type: 'text', text: 'next' }] } }, ref: 'r2' })
    receive(driver, { id: 'plain-prompt-1', ...(error ? { error: { code: -32603, message: 'stale failure' } } : { result: { stopReason: 'end_turn', usage: { inputTokens: 999, outputTokens: 999 } } }) })
    expect(driver.activeTurnRef()).toBe('r2')
    expect(driver.activity()).toBe('running')
    expect(items(driver, 'turn')).toEqual([])
    receive(driver, { id: 'plain-prompt-2', result: { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 3 } } })
    expect(items(driver, 'turn')).toMatchObject([{ id: 'turn:r2', state: 'completed', usage: { input: 2, output: 3 } }])
  })

  it('ignores duplicate previous-owner responses after a handover', () => {
    const driver = steeringDriver()
    const id = steer(driver, 's1')
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } } })
    receive(driver, { id: 'plain-prompt-1', error: { code: -32603, message: 'late' } })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } } })
    expect(driver.activity()).toBe('running')
    expect(items(driver, 'turn')).toEqual([])
    receive(driver, { id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 2 } } })
    expect(items(driver, 'turn')[0]?.usage).toEqual({ input: 15, output: 3 })
  })

  it('settles pending strict and ordinary steers on process exit, holding ordinary messages', () => {
    const driver = steeringDriver()
    steer(driver, 'ordinary')
    steer(driver, 'strict', true)
    driver.apply({ dir: 'exit', at: 10, code: 1, stderr: '' })
    expect(driver.items.get('steer-refused:strict')).toMatchObject({ kind: 'notice', level: 'warning', text: expect.stringContaining('Plain 进程已退出') })
    expect(driver.items.get('u:ordinary')).toBeUndefined()
    expect(driver.items.get('u:strict')).toBeUndefined()
    expect(items(driver, 'state').at(-1)?.queue).toMatchObject([{ ref: 'ordinary', held: true }])
    expect(items(driver, 'turn')).toMatchObject([{ state: 'failed' }])
    expect(driver.queuedToSend()).toBeNull()
  })

  it.each(['failed', 'interrupted'] as const)('holds an ordinary steer rejected after its turn already %s', (state) => {
    const driver = steeringDriver({ ...plain, steer: { method: 'session/steer', key: 'prompt', outcome: () => null } })
    const id = steer(driver, 'late')
    if (state === 'interrupted') for (const frame of driver.interrupt()) driver.apply({ dir: 'out', at: 5, frame })
    receive(driver, { id: 'plain-prompt-1', error: { code: -32603, message: 'ended before steering' } })
    receive(driver, { id, error: { code: -32603, message: 'cannot steer' } })
    expect(items(driver, 'turn')[0]?.state).toBe(state)
    expect(items(driver, 'state').at(-1)?.queue).toMatchObject([{ ref: 'late', held: true }])
    expect(driver.queuedToSend()).toBeNull()
  })

  it('keeps each in-flight steer interpreter after another steer disables the method', () => {
    const outcome = (result: unknown) => z.looseObject({ accepted: z.boolean() }).parse(result).accepted ? null : 'not accepted'
    const driver = steeringDriver({ ...plain, steer: { method: 'session/steer', key: 'prompt', outcome } })
    const first = steer(driver, 'unknown')
    const second = steer(driver, 'refused', true)
    receive(driver, { id: first, error: { code: -32601, message: 'Method not found' } })
    expect(driver.canSteer()).toBe(false)
    receive(driver, { id: second, result: { accepted: false } })
    expect(driver.items.get('u:refused')).toBeUndefined()
    expect(driver.items.get('steer-refused:refused')).toMatchObject({ text: expect.stringContaining('not accepted') })
    expect(items(driver, 'state').at(-1)?.queue).toMatchObject([{ ref: 'unknown' }])
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    expect(items(driver, 'turn')[0]?.state).toBe('completed')
  })

  it('retains usage from a takeover response received before the original prompt response', () => {
    const driver = steeringDriver()
    const id = steer(driver, 's1')
    receive(driver, { id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 2, thoughtTokens: 1 } } })
    expect(items(driver, 'turn')).toEqual([])
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 3 } } })
    expect(items(driver, 'turn')[0]?.usage).toEqual({ input: 15, output: 6 })
  })

  it('keeps a failed prompt open until its takeover finishes, without leaking into the next turn', () => {
    const driver = steeringDriver()
    const id = steer(driver, 's1')
    receive(driver, { id: 'plain-prompt-1', error: { code: -32603, message: 'prompt failed' } })
    expect(driver.activeTurnRef()).toBe('r1')
    expect(driver.activity()).toBe('running')
    expect(items(driver, 'turn')).toEqual([])
    expect(driver.items.get('u:s1')).toMatchObject({ kind: 'user', steer: true })
    expect(() => driver.send('next')).toThrow(expect.objectContaining({ reason: 'chat-busy' }))
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'takeover reply' } } } })
    receive(driver, { id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 2 } } })
    expect(items(driver, 'turn')).toMatchObject([{ id: 'turn:r1', state: 'failed', error: 'prompt failed', usage: { input: 5, output: 2 } }])
    expect(driver.takeMessages()).toContainEqual(expect.objectContaining({ role: 'assistant', text: 'takeover reply', complete: false }))
    driver.apply({ dir: 'out', at: 5, frame: driver.send('next').logged, ref: 'r2' })
    receive(driver, { id: 'plain-prompt-2', result: { stopReason: 'end_turn' } })
    expect(driver.activeTurnRef()).toBeNull()
    expect(items(driver, 'turn')[1]).toMatchObject({ id: 'turn:r2', state: 'completed', error: null })
  })

  it('does not merge an orphaned takeover response into a different turn', () => {
    const driver = steeringDriver()
    const id = steer(driver, 'old')
    // Replay may start a later turn before an old steer answers.
    driver.apply({ dir: 'out', at: 5, frame: { id: 'plain-prompt-2', method: 'session/prompt', params: { sessionId: 'session', prompt: [{ type: 'text', text: 'next' }] } }, ref: 'r2' })
    receive(driver, { id, result: { stopReason: 'end_turn', usage: { inputTokens: 999, outputTokens: 999 } } })
    receive(driver, { id: 'plain-prompt-2', result: { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 3 } } })
    expect(items(driver, 'turn')).toMatchObject([{ id: 'turn:r2', state: 'completed', usage: { input: 2, output: 3 } }])
  })

  it.each([
    { stop: 'cancelled', state: 'interrupted', error: null },
    { stop: 'refusal', state: 'failed', error: 'Plain 拒绝了请求' }
  ])('preserves $stop when the takeover later completes', ({ stop, state, error }) => {
    const driver = steeringDriver()
    const id = steer(driver, 's1')
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: stop, usage: { inputTokens: 10, outputTokens: 3 } } })
    expect(driver.activity()).toBe('running')
    expect(items(driver, 'turn')).toEqual([])
    receive(driver, { id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 2 } } })
    expect(items(driver, 'turn')).toMatchObject([{ state, error, usage: { input: 15, output: 5 } }])
  })

  it('preserves early takeover cancellation and refusal when the original prompt later completes', () => {
    for (const [stop, state, error] of [['cancelled', 'interrupted', null], ['refusal', 'failed', 'Plain 拒绝了请求']] as const) {
      const driver = steeringDriver()
      const id = steer(driver, 's1')
      receive(driver, { id, result: { stopReason: stop, usage: { inputTokens: 5, outputTokens: 2 } } })
      expect(driver.activeTurnRef()).toBe('r1')
      expect(items(driver, 'turn')).toEqual([])
      receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 3 } } })
      expect(items(driver, 'turn')).toMatchObject([{ state, error, usage: { input: 15, output: 5 } }])
    }
  })

  it('finishes a replayed later turn without adopting an orphaned takeover', () => {
    const driver = steeringDriver()
    const id = steer(driver, 'old')
    driver.apply({ dir: 'out', at: 5, frame: { id: 'plain-prompt-2', method: 'session/prompt', params: { sessionId: 'session', prompt: [{ type: 'text', text: 'next' }] } }, ref: 'r2' })
    receive(driver, { id: 'plain-prompt-2', result: { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 3 } } })
    expect(driver.activeTurnRef()).toBeNull()
    expect(items(driver, 'turn')).toMatchObject([{ id: 'turn:r2', state: 'completed', usage: { input: 2, output: 3 } }])
    receive(driver, { id, result: { stopReason: 'cancelled', usage: { inputTokens: 999, outputTokens: 999 } } })
    expect(driver.activeTurnRef()).toBeNull()
    expect(items(driver, 'turn')).toMatchObject([{ id: 'turn:r2', state: 'completed', usage: { input: 2, output: 3 } }])
  })

  it('preserves provider cancellation and usage on process exit after a handover', () => {
    const driver = steeringDriver()
    steer(driver, 's1')
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'cancelled', usage: { inputTokens: 10, outputTokens: 3, cachedReadTokens: 4, thoughtTokens: 2 } } })
    expect(driver.activeTurnRef()).toBe('r1')
    expect(driver.items.get('u:s1')).toMatchObject({ kind: 'user', steer: true })
    driver.apply({ dir: 'exit', at: 10, code: 1, stderr: '' })
    expect(items(driver, 'turn')).toMatchObject([{
      state: 'interrupted', usage: { input: 14, output: 5 },
      metering: { models: [{ input: 14, output: 5, cacheRead: 4 }] }
    }])
  })

  it.each([false, true])('retains takeover usage on process exit with cancellation=%s', (cancelled) => {
    const driver = steeringDriver()
    steer(driver, 's1')
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 3, cachedReadTokens: 4, thoughtTokens: 2 } } })
    if (cancelled) for (const frame of driver.interrupt()) driver.apply({ dir: 'out', at: 5, frame })
    driver.apply({ dir: 'exit', at: 10, code: 1, stderr: '' })
    expect(items(driver, 'turn')).toMatchObject([{
      state: cancelled ? 'interrupted' : 'failed', usage: { input: 14, output: 5 },
      metering: { models: [{ input: 14, output: 5, cacheRead: 4 }] }
    }])
  })

  it.each([
    { chunk: null, expected: 'answer' },
    { chunk: '', expected: 'answer' },
    { chunk: 'next', expected: 'answer\n\nnext' },
    { chunk: '\n\nnext', expected: 'answer\n\nnext' }
  ])('adds a steer separator only for subsequent text: $chunk', ({ chunk, expected }) => {
    const driver = steeringDriver()
    const text = (value: string) => receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } } })
    text('answer')
    const id = steer(driver, 's1')
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    if (chunk !== null) text(chunk)
    receive(driver, { id, result: { stopReason: 'end_turn' } })
    expect(driver.takeMessages().filter((message) => message.role === 'assistant')).toEqual([
      { role: 'assistant', text: expected, eventKey: 'chat:r1:assistant', complete: true }
    ])
  })

  it('diffs full-file ACP updates by changed lines and keeps added files free of phantom deletions', () => {
    const driver = opened()
    driver.apply({ dir: 'out', at: 3, frame: driver.send('edit').logged })
    const before = Array.from({ length: 200 }, (_, i) => `// line ${i + 1}`).join('\n') + '\n'
    const after = Array.from({ length: 200 }, (_, i) => (i === 50 ? '// line 51 changed' : `// line ${i + 1}`)).join('\n') + '\n'
    receive(driver, {
      method: 'session/update',
      params: {
        sessionId: 'session',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'edit-1',
          kind: 'edit',
          title: 'File server/collect.go',
          status: 'completed',
          content: [{ type: 'diff', path: '/work/server/collect.go', oldText: before, newText: after }]
        }
      }
    })
    receive(driver, {
      method: 'session/update',
      params: {
        sessionId: 'session',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'add-1',
          kind: 'edit',
          title: 'File server/new.go',
          status: 'completed',
          content: [{ type: 'diff', path: '/work/server/new.go', oldText: null, newText: 'package server\n\nfunc Run() {}\n' }]
        }
      }
    })
    const [edited, added] = items(driver, 'tool')
    expect(diffCounts(edited!.diffs)).toEqual({ added: 1, removed: 1 })
    expect(edited!.diffs[0]!.patch).not.toContain('line 1\n')
    expect(added!.diffs[0]!.change).toBe('add')
    expect(diffCounts(added!.diffs)).toEqual({ added: 3, removed: 0 })
  })

  it('enforces the serialized wire size limit on steering, including images', () => {
    const driver = new AcpDriver({ ...takeover, maxLineBytes: 1024 }, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    expect(() => driver.send('x'.repeat(2048))).toThrow(expect.objectContaining({ reason: 'chat-prompt-too-large' }))
    driver.apply({ dir: 'out', at: 3, frame: driver.send('work').logged, ref: 'r1' })
    expect(() => driver.steer('x'.repeat(2048))).toThrow(expect.objectContaining({ reason: 'chat-prompt-too-large' }))
    const image = { id: 'image', mime: 'image/png' as const, name: 'pixel.png', width: 1, height: 1, path: '/pixel.png', read: () => Buffer.alloc(2048) }
    expect(() => driver.steer('look', [image])).toThrow(expect.objectContaining({ reason: 'chat-prompt-too-large' }))
    expect(driver.steer('short').wire).toMatchObject({ id: 'plain-steer-1', method: 'session/prompt' })
  })

  it('uses schema.description as the question prompt when formFieldDescriptions is enabled', () => {
    const driver = new AcpDriver({ ...plain, formQuestions: true, formFieldDescriptions: true }, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    driver.apply({ dir: 'out', at: 3, frame: driver.send('ask').logged, ref: 'r1' })
    receive(driver, {
      id: 'q-desc',
      method: 'elicitation/create',
      params: {
        mode: 'form',
        sessionId: 'session',
        message: 'Answer Questions',
        requestedSchema: {
          type: 'object',
          properties: {
            q0: {
              type: 'string',
              title: 'Framework',
              description: 'Which test runner should we use?',
              oneOf: [{ const: 'Vitest', title: 'Vitest' }, { const: 'Jest', title: 'Jest' }]
            }
          }
        }
      }
    })
    expect(items(driver, 'question')[0]).toMatchObject({
      questions: [{ id: 'q0', header: 'Framework', question: 'Which test runner should we use?', options: [{ id: 'Vitest', label: 'Vitest' }, { id: 'Jest', label: 'Jest' }] }]
    })
  })

  it('reports catalogComplete only once a catalogOnly probe has finished its model reads', () => {
    const driver = new AcpDriver(plain, 'catalog', OPTIONS, true)
    expect(driver.catalogComplete()).toBe(false)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    const configFor = (model: string, efforts: string[]) => ({
      configOptions: [
        { id: 'model', name: 'Model', category: 'model', currentValue: model, options: [{ value: 'auto', name: 'Auto' }, { value: 'pro', name: 'Pro' }] },
        ...(efforts.length ? [{ id: 'reasoning_effort', name: 'Effort', category: 'thought_level', currentValue: efforts[0], options: efforts.map((v) => ({ value: v, name: v })) }] : [])
      ]
    })
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', ...configFor('auto', []) } })
    expect(driver.catalogComplete()).toBe(false)
    const probe1 = due(driver)
    expect(probe1).toMatchObject([{ method: 'session/set_config_option', params: { configId: 'model', value: 'pro' } }])
    receive(driver, { id: Request.parse(probe1[0]).id, result: configFor('pro', ['low', 'high']) })
    expect(driver.catalogComplete()).toBe(true)

    const chatDriver = new AcpDriver(plain, 'stage', OPTIONS, false)
    due(chatDriver)
    receive(chatDriver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(chatDriver)
    receive(chatDriver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    expect(chatDriver.ready()).toBe(true)
    expect(chatDriver.catalogComplete()).toBe(false)
  })

  it('replaces another category=mode option when permissionConfigId is set and reads model _meta from configOptions', () => {
    const dialect: AcpDialect = {
      name: 'Perm',
      idPrefix: 'perm',
      permissionConfigId: 'autopilot',
      modes: { ask: 'off', acceptEdits: 'on' },
      modelMeta: (meta) => {
        const rate = z.looseObject({ rate: z.number() }).safeParse(meta).data?.rate
        return { costRate: rate ? `x${rate}` : null, contextWindow: null }
      }
    }
    const driver = new AcpDriver(dialect, 'stage', { ...OPTIONS, preferred: { permissionMode: 'ask' } })
    due(driver)
    receive(driver, { id: 'perm-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, {
      id: 'perm-session',
      result: {
        sessionId: 'session',
        configOptions: [
          { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'vibe', options: [{ value: 'vibe', name: 'Default' }] },
          { id: 'model', name: 'Model', category: 'model', currentValue: 'sonnet', options: [{ value: 'sonnet', name: 'Sonnet', _meta: { rate: 1.3 } }] },
          { id: 'autopilot', name: 'Autopilot', currentValue: 'on', options: [{ value: 'on', name: 'Autopilot' }, { value: 'off', name: 'Supervised' }] }
        ]
      }
    })
    const [initialSwitch] = due(driver)
    expect(initialSwitch).toMatchObject({ method: 'session/set_config_option', params: { sessionId: 'session', configId: 'autopilot', value: 'off' } })
    receive(driver, {
      id: initialSwitch!.id,
      result: {
        configOptions: [
          { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'vibe', options: [{ value: 'vibe', name: 'Default' }] },
          { id: 'model', name: 'Model', category: 'model', currentValue: 'sonnet', options: [{ value: 'sonnet', name: 'Sonnet', _meta: { rate: 1.3 } }] },
          { id: 'autopilot', name: 'Autopilot', currentValue: 'off', options: [{ value: 'on', name: 'Autopilot' }, { value: 'off', name: 'Supervised' }] }
        ]
      }
    })
    expect(items(driver, 'state').at(-1)).toMatchObject({
      permissionMode: 'ask',
      permissionModes: ['acceptEdits', 'ask'],
      models: [{ id: 'sonnet', costRate: 'x1.3' }]
    })
  })

  it('sends loadMeta and dialect additionalDirectories, treats -32000 not-found as sessionLost, and reads contextUsage', () => {
    const dialect: AcpDialect = {
      ...plain,
      loadMeta: { kiro: { requireExisting: true } },
      additionalDirectories: true,
      contextUsage: (body) => {
        const tokens = z.looseObject({ _meta: z.looseObject({ used: z.number() }) }).safeParse(body).data?._meta.used
        return tokens ? { used: tokens, window: null } : null
      }
    }
    const lost = new AcpDriver(dialect, 'stage', { ...OPTIONS, extraDirs: ['/extra'], resume: 'missing-id' })
    due(lost)
    receive(lost, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    const [loadFrame] = due(lost)
    expect(loadFrame).toMatchObject({
      method: 'session/load',
      params: { sessionId: 'missing-id', additionalDirectories: ['/extra'], _meta: { kiro: { requireExisting: true } } }
    })
    receive(lost, { id: loadFrame!.id, error: { code: -32000, message: "Session 'missing-id' not found" } })
    expect(lost.sessionLost()).toBe(true)
    expect(lost.failure()).toBe("session/load: Session 'missing-id' not found")

    const live = new AcpDriver(dialect, 'stage', OPTIONS)
    due(live)
    receive(live, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(live)
    receive(live, { id: 'plain-session', result: { sessionId: 'session', modes } })
    receive(live, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'session_info_update', _meta: { used: 9054 } } } })
    expect(items(live, 'state').at(-1)?.context).toEqual({ used: 9054, window: null })
  })

  it('merges modelMeta per field from both configOptions._meta and legacy models._meta', () => {
    const dialect: AcpDialect = {
      ...plain,
      modelMeta: (meta) => {
        const data = z.looseObject({ credits: z.string().optional(), maxInputTokens: z.number().optional() }).safeParse(meta).data
        return { costRate: data?.credits ?? null, contextWindow: data?.maxInputTokens ?? null }
      }
    }
    const driver = new AcpDriver(dialect, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, {
      id: 'plain-session',
      result: {
        sessionId: 'session',
        modes,
        configOptions: [{
          id: 'model',
          name: 'Model',
          category: 'model',
          currentValue: 'm1',
          options: [{ value: 'm1', name: 'Model 1', _meta: { supportsImages: true } }]
        }],
        models: {
          currentModelId: 'm1',
          availableModels: [{ modelId: 'm1', name: 'Model 1', _meta: { credits: 'x0.29', maxInputTokens: 200000 } }]
        }
      }
    })
    expect(items(driver, 'state').at(-1)?.models).toEqual([
      expect.objectContaining({ id: 'm1', costRate: 'x0.29', contextWindow: 200000 })
    ])
  })

  it('defers saved model selection and readiness until asyncLoadModels receives config_option_update, and drops unsent requests on replayed prompts', () => {
    const asyncDialect: AcpDialect = { ...plain, asyncLoadModels: true }
    const driver = new AcpDriver(asyncDialect, 'stage', { ...OPTIONS, resume: 'session', preferred: { model: 'pro' } })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    due(driver)
    // Initial session/load returns modes without model config yet -> holds readiness until models arrive.
    receive(driver, { id: 'plain-session', result: { modes } })
    expect(driver.ready()).toBe(false)
    expect(() => driver.send('early')).toThrow(expect.objectContaining({ reason: 'chat-starting' }))
    expect(items(driver, 'notice')).toEqual([])
    expect(due(driver)).toEqual([])
    // Async config_option_update delivers models; deferred preferred model is now requested.
    receive(driver, {
      method: 'session/update',
      params: {
        sessionId: 'session',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }, { value: 'pro', name: 'Pro' }] }]
        }
      }
    })
    const [setModel] = due(driver)
    expect(setModel).toMatchObject({
      method: 'session/set_config_option',
      params: { sessionId: 'session', configId: 'model', value: 'pro' }
    })
    expect(driver.ready()).toBe(false)
    receive(driver, {
      id: 'plain-initial-model',
      result: { configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'pro', options: [{ value: 'auto', name: 'Auto' }, { value: 'pro', name: 'Pro' }] }] }
    })
    expect(driver.ready()).toBe(true)

    // Replaying a legacy log where a prompt was already sent after config_option_update without sending
    // plain-initial-model must clear the unsent initial request so reconnect does not emit it mid-turn.
    const legacy = new AcpDriver(asyncDialect, 'stage', { ...OPTIONS, resume: 'session', preferred: { model: 'pro' } })
    due(legacy)
    receive(legacy, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    due(legacy)
    receive(legacy, { id: 'plain-session', result: { modes } })
    receive(legacy, {
      method: 'session/update',
      params: {
        sessionId: 'session',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }, { value: 'pro', name: 'Pro' }] }]
        }
      }
    })
    legacy.apply({ dir: 'out', at: 10, frame: { jsonrpc: '2.0', id: 'plain-prompt-1', method: 'session/prompt', params: { sessionId: 'session', prompt: [{ type: 'text', text: 'already sent' }] } } })
    expect(legacy.due()).toEqual([])
    expect(legacy.ready()).toBe(true)
    expect(legacy.activity()).toBe('running')

    // Dialects without asyncLoadModels do not block readiness when session/load omits models.
    const immediate = new AcpDriver(plain, 'stage', { ...OPTIONS, resume: 'session', preferred: { model: 'pro' } })
    due(immediate)
    receive(immediate, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    due(immediate)
    receive(immediate, { id: 'plain-session', result: { modes } })
    expect(immediate.ready()).toBe(true)
    expect(items(immediate, 'notice')).toHaveLength(1)
  })

  it('applies dialect readOnlyRefusal on read-only stages without changing default command approval', () => {
    const dialect: AcpDialect = {
      ...plain,
      readOnlyMode: 'ask',
      readOnlyRefusal: (_params, { kind, command }) => kind === 'execute' && command !== 'git status'
        ? { detail: '只读模式，Antumi 已拒绝执行非只读命令', ...(command ? { title: command } : {}) }
        : null
    }
    const driver = new AcpDriver(dialect, 'stage', { ...OPTIONS, readOnly: true })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    driver.apply({ dir: 'out', at: 3, frame: driver.send('inspect').logged })
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
    receive(driver, {
      id: 21,
      method: 'session/request_permission',
      params: { sessionId: 'session', toolCall: { toolCallId: 'py', title: 'python', kind: 'execute', rawInput: { command: 'python -c "open(\'x\',\'w\').write(\'1\')"' } }, options }
    })
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 21, result: { outcome: { outcome: 'selected', optionId: 'no' } } }])
    expect(items(driver, 'approval')[0]).toMatchObject({ resolution: 'denied', detail: '只读模式，Antumi 已拒绝执行非只读命令' })

    receive(driver, {
      id: 22,
      method: 'session/request_permission',
      params: { sessionId: 'session', toolCall: { toolCallId: 'ro', title: 'git status', kind: 'execute', rawInput: { command: 'git status' } }, options }
    })
    expect(due(driver)).toEqual([])
    expect(items(driver, 'approval')[1]).toMatchObject({ title: 'git status', resolution: null })

    // Dialects without readOnlyRefusal leave command permissions awaiting confirmation.
    const defaultDriver = new AcpDriver({ ...plain, readOnlyMode: 'ask' }, 'stage', { ...OPTIONS, readOnly: true })
    due(defaultDriver)
    receive(defaultDriver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(defaultDriver)
    receive(defaultDriver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    defaultDriver.apply({ dir: 'out', at: 3, frame: defaultDriver.send('inspect').logged })
    receive(defaultDriver, {
      id: 23,
      method: 'session/request_permission',
      params: { sessionId: 'session', toolCall: { toolCallId: 'cmd', title: 'fixture-command', kind: 'execute', rawInput: { command: 'fixture-command' } }, options }
    })
    expect(due(defaultDriver)).toEqual([])
    expect(items(defaultDriver, 'approval')[0]).toMatchObject({ resolution: null })
  })

  it('exposes efforts from modelMeta for non-current models, prefers live thought_level and keeps modelMeta across config_option_update', () => {
    const dialect: AcpDialect = {
      ...plain,
      modelMeta: (meta) => {
        const parsed = z.looseObject({
          rate: z.string().optional(),
          window: z.number().optional(),
          efforts: z.array(z.string()).optional()
        }).safeParse(meta).data
        return { costRate: parsed?.rate ?? null, contextWindow: parsed?.window ?? null, ...(parsed?.efforts ? { efforts: parsed.efforts } : {}) }
      }
    }
    const driver = new AcpDriver(dialect, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, {
      id: 'plain-session',
      result: {
        sessionId: 'session',
        modes,
        configOptions: [
          {
            id: 'model', name: 'Model', category: 'model', currentValue: 'm1',
            options: [{ value: 'm1', name: 'Model 1' }, { value: 'm2', name: 'Model 2' }, { value: 'm3', name: 'Model 3' }]
          },
          {
            id: 'thought_level', name: 'Thought', category: 'thought_level', currentValue: 'enabled',
            options: [{ value: 'high', name: 'High' }, { value: 'enabled', name: 'Default' }]
          }
        ],
        models: {
          currentModelId: 'm1',
          availableModels: [
            { modelId: 'm1', name: 'Model 1', _meta: { rate: 'x1', window: 200_000, efforts: ['high'] } },
            { modelId: 'm2', name: 'Model 2', _meta: { rate: 'x2', window: 1_000_000, efforts: ['low', 'high'] } },
            { modelId: 'm3', name: 'Model 3' }
          ]
        }
      }
    })
    expect(items(driver, 'state').at(-1)?.models).toEqual([
      expect.objectContaining({ id: 'm1', costRate: 'x1', contextWindow: 200_000, efforts: ['high', 'enabled'] }),
      expect.objectContaining({ id: 'm2', costRate: 'x2', contextWindow: 1_000_000, efforts: ['low', 'high'] }),
      expect.objectContaining({ id: 'm3', efforts: [] })
    ])

    // A follow-up config_option_update omits models._meta; previously read metadata stays intact.
    receive(driver, {
      method: 'session/update',
      params: {
        sessionId: 'session',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [
            {
              id: 'model', name: 'Model', category: 'model', currentValue: 'm1',
              options: [{ value: 'm1', name: 'Model 1' }, { value: 'm2', name: 'Model 2' }, { value: 'm3', name: 'Model 3' }]
            },
            {
              id: 'thought_level', name: 'Thought', category: 'thought_level', currentValue: 'high',
              options: [{ value: 'high', name: 'High' }, { value: 'enabled', name: 'Default' }]
            }
          ]
        }
      }
    })
    expect(items(driver, 'state').at(-1)?.models).toEqual([
      expect.objectContaining({ id: 'm1', costRate: 'x1', contextWindow: 200_000, efforts: ['high', 'enabled'] }),
      expect.objectContaining({ id: 'm2', costRate: 'x2', contextWindow: 1_000_000, efforts: ['low', 'high'] }),
      expect.objectContaining({ id: 'm3', efforts: [] })
    ])

    // Legacy models-only responses (without a model entry in configOptions) also expose modelMeta efforts.
    const legacy = new AcpDriver(dialect, 'stage', OPTIONS)
    due(legacy)
    receive(legacy, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(legacy)
    receive(legacy, {
      id: 'plain-session',
      result: {
        sessionId: 'session',
        modes,
        models: {
          currentModelId: 'm1',
          availableModels: [
            { modelId: 'm1', name: 'Model 1', _meta: { efforts: ['high'] } },
            { modelId: 'm2', name: 'Model 2', _meta: { efforts: ['low', 'high'] } }
          ]
        }
      }
    })
    expect(items(legacy, 'state').at(-1)?.models.map((model) => [model.id, model.efforts])).toEqual([
      ['m1', []],
      ['m2', ['low', 'high']]
    ])
  })
})
