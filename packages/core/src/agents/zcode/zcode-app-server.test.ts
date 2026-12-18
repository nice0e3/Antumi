import { readFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'
import { NO_FILES_TO_REWIND, type ChatRecord, type ChatStageOptions } from '../../chat-driver'
import { parseChatRecord } from '../../chat-log'
import { ZCodeAppServer } from './zcode-app-server'

// Recorded from zcode-runtime 0.17.0 (ZCode 3.16.2) on a mock model service: fixtures/zcode-recordings.md.
const MCP = { command: 'node', args: ['/antumi/mcp.mjs'] }
const OPTIONS: ChatStageOptions = { cwd: '/work/repo', extraDirs: [], resume: null, mcp: MCP, allowBypass: true }
const SESSION = 'sess_43e10858-7f17-4180-9666-cbbb489cf482'

const records = (name: string): ChatRecord[] => readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8').trim().split('\n').flatMap((line) => {
  const record = parseChatRecord(line)
  return record ? [record] : []
})
const items = <K extends ChatItem['kind']>(driver: ZCodeAppServer, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)
const state = (driver: ZCodeAppServer) => items(driver, 'state').at(-1)
const shown = (driver: ZCodeAppServer) => driver.items.list().map(({ at: _at, revision: _revision, ...item }) => item)
const Sent = z.looseObject({ id: z.string(), method: z.string(), params: z.looseObject({ type: z.string().optional(), payload: z.looseObject({}).optional() }).optional() })

// The stage as it ran, and as its log rebuilds it.
function play(name: string, options: ChatStageOptions): { live: ZCodeAppServer; replayed: ZCodeAppServer } {
  const live = new ZCodeAppServer('stage', options)
  const replayed = new ZCodeAppServer('stage', options)
  for (const record of records(name)) {
    live.apply(record)
    if (record.dir !== 'in') { replayed.apply(record); continue }
    const kept = live.logged(record.frame)
    if (kept !== null) replayed.apply({ ...record, frame: kept })
  }
  return { live, replayed }
}

const out = (driver: ZCodeAppServer, frame: unknown, at = 1) => driver.apply({ dir: 'out', at, frame })
const receive = (driver: ZCodeAppServer, frame: unknown, at = 2) => driver.apply({ dir: 'in', at, frame })
const topic = (session: string, payload: unknown, from = 0, to = 1) => ({ method: 'v4/conversation/frame', params: { wireVersion: 3, kind: 'complete', topic: `conversation/${session}`, logicalFrameId: `lf-${to}`, frame: { topic: `conversation/${session}`, subscriptionId: 's', fromSeq: from, toSeq: to, payload } } })
const snapshot = (session: string, rows: unknown[] = [], config: object = { provider: 'zai', model: 'glm-5.3', thought: 'enabled', thoughtLevels: ['disabled', 'enabled'], mode: 'build', planEnabled: false }) =>
  topic(session, { kind: 'snapshot', snapshot: { sessionId: session, revision: 3, control: { phase: 'completedSuccess' }, config, usage: { contextWindow: null, cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }, rows: { window: rows } } }, 0, 0)
const settings = { model: { available: [{ ref: { providerId: 'zai', modelId: 'glm-5.3' }, label: 'GLM-5.3', providerLabel: 'Z.ai', reasoning: { levels: [{ value: 'disabled' }, { value: 'enabled' }] }, properties: { inputFormat: { supportsImage: false } } }, { ref: { providerId: 'zai', modelId: 'glm-5.3-flash' }, label: 'GLM-5.3-Flash', reasoning: { levels: [] } }], current: { providerId: 'zai', modelId: 'glm-5.3' } } }

// A driver past its handshake on a new session, its models what session/resume answered.
function opened(options: ChatStageOptions = OPTIONS, resumed: object = settings): ZCodeAppServer {
  const driver = new ZCodeAppServer('stage', options)
  const [create] = driver.due()
  out(driver, create)
  receive(driver, { id: 'zcode-create', result: { status: 'accepted', result: { type: 'createSession', sessionId: 'sess_1' } } })
  for (const frame of driver.due()) out(driver, frame)
  receive(driver, { id: 'zcode-subscribe', result: { ack: { subscriptionId: 's', mode: 'snapshot', logEpoch: 'e' } } })
  receive(driver, snapshot('sess_1'))
  receive(driver, { id: 'zcode-resume', result: { settings: resumed, slashCommands: [{ name: 'compact', description: 'Compact the conversation', inputHint: '/compact [instructions]' }] } })
  return driver
}

function sendText(driver: ZCodeAppServer, text: string, ref: string) {
  const { wire, logged } = driver.send(text)
  driver.apply({ dir: 'out', at: 3, frame: logged, ref })
  return Sent.parse(wire)
}

const permission = (requestId: string, toolName: string, input: object) => ({
  id: `server-${requestId}`,
  method: 'interaction/requestPermission',
  params: {
    requestId, sessionId: 'sess_1', toolCallId: `call_${requestId}`, toolName, input, reason: 'Tool has side effects and requires approval', riskLevel: 'medium',
    options: [
      { kind: 'allow_once', name: 'Allow once', optionId: 'allow_once', response: { decision: 'allow', reason: 'Approved once' } },
      { kind: 'allow_always', name: 'Always allow in this project', optionId: 'allow_project', response: { decision: 'allow', permissionUpdates: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName, ruleContent: 'x' }] }], reason: 'Approved for this project' } },
      { kind: 'deny', name: 'Deny', optionId: 'deny', response: { decision: 'deny', reason: 'The user does not want this.' } }
    ]
  }
})

describe('ZCode over its app-server', () => {
  it.each<[string, ChatStageOptions]>([
    ['zcode-session', OPTIONS],
    ['zcode-resume', { ...OPTIONS, resume: SESSION, preferred: { permissionMode: 'ask' } }],
    ['zcode-plan', { ...OPTIONS, preferred: { permissionMode: 'plan' } }],
    ['zcode-readonly', { ...OPTIONS, preferred: { permissionMode: 'readOnly' }, readOnly: true }]
  ])('rebuilds %s from its log as it ran', (name, options) => {
    const { live, replayed } = play(name, options)
    expect(shown(replayed)).toEqual(shown(live))
    expect(live.activity()).toBe('idle')
  })

  it('sends /compact and /compress as ZCode\'s compact command, not as text', () => {
    const driver = opened()
    for (const text of ['/compact', '/compress', '  /compact  ']) {
      const { wire } = driver.send(text)
      expect(wire).toMatchObject({ method: 'v4/command', params: { type: 'compact', payload: {} } })
    }
  })

  it('holds the queue for a compaction and releases it when the marker arrives', () => {
    const driver = opened()
    driver.apply({ dir: 'queue', at: 1, text: '/compact', ref: 'compact-1' })
    driver.apply({ dir: 'queue', at: 1, text: 'next', ref: 'next-1' })
    const queued = driver.queuedToSend()!
    const { wire, logged } = driver.send(queued.text)
    driver.apply({ dir: 'out', at: 2, frame: logged, ref: queued.ref })
    expect(driver.queuedToSend()).toBeNull()
    const sent = Sent.parse(wire)
    receive(driver, { id: sent.id, result: { status: 'accepted' } })
    expect(driver.queuedToSend()).toBeNull()
    receive(driver, topic('sess_1', { kind: 'deltas', deltas: [{ op: 'row.appended', row: { kind: 'timelineMarker', rowId: 1, marker: { type: 'compact' } } }] }))
    expect(driver.queuedToSend()?.ref).toBe('next-1')
    expect(items(driver, 'turn').at(-1)).toMatchObject({ state: 'completed' })
  })

  it.each(['success', 'noop'])('waits for the compact turn header after a %s marker', (status) => {
    const driver = opened({ ...OPTIONS, instructions: 'Keep the first message instructions' })
    const sent = sendText(driver, '/compact', 'compact-1')
    const commandId = sent.params?.commandId
    driver.apply({ dir: 'queue', at: 4, text: 'next', ref: 'next-1' })
    receive(driver, { id: sent.id, result: { status: 'accepted' } })
    const header = { kind: 'turnHeader', rowId: 1, turnId: 'compact-turn', sourceCommandId: commandId }
    const marker = { kind: 'timelineMarker', rowId: 2, turnId: 'compact-turn', sourceCommandId: commandId }
    const delta = (sequence: number, op: string, row: unknown) =>
      receive(driver, topic('sess_1', { kind: 'deltas', deltas: [{ op, row }] }, sequence - 1, sequence))

    delta(1, 'row.appended', { ...header, state: 'running' })
    delta(2, 'row.appended', { ...marker, marker: { type: 'compact', status: 'running' } })
    expect(driver.canSteer()).toBe(false)
    expect(driver.queuedToSend()).toBeNull()
    expect(items(driver, 'notice')).toHaveLength(0)

    delta(3, 'row.upserted', { ...marker, marker: { type: 'compact', status } })
    expect(driver.queuedToSend()).toBeNull()
    delta(4, 'row.upserted', { ...header, state: 'completedSuccess' })

    expect(items(driver, 'notice').map((item) => item.text)).toEqual([status === 'success' ? '对话上下文已压缩' : '当前上下文无需压缩'])
    expect(driver.queuedToSend()?.ref).toBe('next-1')
    expect(driver.send('next').wire).toMatchObject({ params: { payload: { text: expect.stringContaining('Keep the first message instructions') } } })
  })

  it('reports a top-level error for compact as a failed turn', () => {
    const driver = opened()
    const { wire, logged } = driver.send('/compact')
    driver.apply({ dir: 'out', at: 2, frame: logged, ref: 'compact-1' })
    const sent = Sent.parse(wire)
    receive(driver, { id: sent.id, error: { message: 'bad params' } })
    expect(items(driver, 'turn').at(-1)).toMatchObject({ state: 'failed', error: expect.stringContaining('bad params') })
  })

  it('lists the whole catalog, on a session it makes as on one it resumes, from session/resume alone', () => {
    // The recordings hold two mock models; session/read would have named the one each session runs.
    const sent = (name: string) => records(name).flatMap((record) => { const frame = Sent.safeParse(record.dir === 'out' ? record.frame : null); return frame.success ? [frame.data] : [] })
    const cases: [string, ChatStageOptions][] = [['zcode-session', OPTIONS], ['zcode-resume', { ...OPTIONS, resume: SESSION, preferred: { permissionMode: 'ask' } }]]
    for (const [name, options] of cases) {
      const { live, replayed } = play(name, options)
      expect(state(live)?.models.map((model) => model.id)).toEqual(['mock/mock-model', 'mock/mock-fast'])
      // Kept in the log, so a stage rebuilt from it offers the same.
      expect(state(replayed)?.models).toEqual(state(live)?.models)
      expect(sent(name).map((frame) => frame.method)).not.toContain('session/read')
    }
    // A session just made is resumed for the list as soon as it is made, alongside its subscription.
    expect(sent('zcode-session').slice(1, 3)).toEqual([
      expect.objectContaining({ id: 'zcode-subscribe', method: 'v4/conversation/subscribe' }),
      expect.objectContaining({ id: 'zcode-resume', method: 'session/resume', params: { sessionId: SESSION, workspace: { workspaceKey: '/work/repo', workspacePath: '/work/repo' }, mcpServers: [{ name: 'antumi', command: 'node', args: ['/antumi/mcp.mjs'], env: [] }] } })
    ])
  })

  it('shows a session turn by turn: approvals, a refusal, Antumi tools, a question, a stop and a steer', () => {
    const { live } = play('zcode-session', OPTIONS)
    expect(live.providerSessionId()).toBe(SESSION)
    const turns = items(live, 'turn')
    expect(turns.map((turn) => [turn.id, turn.state])).toEqual([
      ['turn:r1', 'completed'], ['turn:r2', 'completed'], ['turn:r3', 'completed'], ['turn:r4', 'completed'],
      ['turn:r5', 'completed'], ['turn:r6', 'completed'], ['turn:r7', 'interrupted'], ['turn:r8', 'completed']
    ])
    expect(turns[0]?.usage).toEqual({ input: 120, output: 12 })
    expect(turns[0]?.metering?.models[0]).toMatchObject({ model: 'mock/mock-model', input: 120, output: 12, costUsd: null })
    const tools = items(live, 'tool')
    expect(tools.map((tool) => [tool.name, tool.status])).toEqual([['Write', 'done'], ['Bash', 'denied'], ['mcp__antumi__user_todo_list', 'done'], ['Bash', 'done']])
    expect(tools[0]?.diffs).toEqual([{ path: '/work/repo/hello.txt', change: 'add', patch: '+hello from zcode' }])
    expect(tools[2]?.display).toEqual({ name: 'user_todo_list', server: 'antumi' })
    expect(tools[3]).toMatchObject({ title: 'echo hi-from-bash', output: 'hi-from-bash', execution: { status: 'completed', exitCode: null } })
    // Antumi's read-only tools went through without a card.
    expect(items(live, 'approval').map((approval) => [approval.tool, approval.resolution])).toEqual([['Write', 'allowed'], ['Bash', 'denied']])
    expect(items(live, 'question')[0]).toMatchObject({ resolution: 'answered', answers: { 'Which color?': ['Blue'] } })
    // The message sent into the running turn shows as the user's, before the turn's reply.
    const steered = live.items.list().findIndex((item) => item.id === 'u:r9')
    expect(live.items.get('u:r9')).toMatchObject({ kind: 'user', text: 'also say hi', steer: true })
    expect(steered).toBeLessThan(live.items.list().findIndex((item) => item.id === 'turn:r8'))
    expect(state(live)).toMatchObject({ permissionMode: 'bypass', effort: 'low', model: 'mock/mock-model', context: { used: 132, window: 200000 } })
    // The start note goes to ZCode, not into the chat.
    expect(live.items.get('u:r1')).toMatchObject({ text: 'hello there' })
  })

  it('resumes a session with Antumi MCP server given again and the saved mode switched back', () => {
    const resumed = records('zcode-resume')
    const sent = resumed.flatMap((record) => { const frame = Sent.safeParse(record.dir === 'out' ? record.frame : null); return frame.success ? [frame.data] : [] })
    expect(sent[0]).toMatchObject({ method: 'session/resume', params: { sessionId: SESSION, mcpServers: [{ name: 'antumi', command: 'node', args: ['/antumi/mcp.mjs'], env: [] }] } })
    const { live } = play('zcode-resume', { ...OPTIONS, resume: SESSION, preferred: { permissionMode: 'ask' } })
    // The first stage's rows are not shown again.
    expect(items(live, 'user').map((item) => item.id)).toEqual(['u:r1', 'u:r2'])
    expect(live.items.get('u:r2')).toMatchObject({ text: 'what is in this image' })
    expect(state(live)).toMatchObject({ permissionMode: 'ask' })
  })

  it('carries a plan out in the mode it is approved in', () => {
    const { live } = play('zcode-plan', { ...OPTIONS, preferred: { permissionMode: 'plan' } })
    expect(items(live, 'approval')[0]).toMatchObject({ tool: 'ExitPlanMode', title: '计划', resolution: 'allowedForSession', mode: 'acceptEdits' })
    expect(state(live)).toMatchObject({ permissionMode: 'acceptEdits' })
  })

  it('refuses a file edit in a read-only stage without asking', () => {
    const { live } = play('zcode-readonly', { ...OPTIONS, preferred: { permissionMode: 'readOnly' }, readOnly: true })
    expect(items(live, 'approval')[0]).toMatchObject({ tool: 'Write', resolution: 'denied', detail: '此阶段只读，Antumi 已拒绝这次修改' })
    expect(items(live, 'tool')[0]).toMatchObject({ name: 'Write', status: 'denied' })
    expect(state(live)).toMatchObject({ permissionMode: 'readOnly' })
  })

  it('switches a resumed session to the chosen mode, then model, one revision after the other, before it is ready', () => {
    const driver = new ZCodeAppServer('stage', { ...OPTIONS, resume: 'sess_r', preferred: { permissionMode: 'ask', model: 'zai/glm-5.3-flash' } })
    const [resume] = driver.due()
    out(driver, resume)
    receive(driver, { id: 'zcode-resume', result: { settings } })
    // Subscribed to once it is back, and asked nothing further of its models.
    expect(driver.due().map((frame) => Sent.parse(frame).method)).toEqual(['v4/conversation/subscribe'])
    for (const frame of driver.due()) out(driver, frame)
    receive(driver, snapshot('sess_r', [], { provider: 'zai', model: 'glm-5.3', thought: 'enabled', mode: 'yolo', planEnabled: false }))
    const [mode] = driver.due()
    expect(mode).toMatchObject({ id: 'zcode-initial-mode', params: { type: 'switchCollaborationMode', payload: { mode: 'build' }, baseRevision: 3 } })
    out(driver, mode)
    receive(driver, { id: 'zcode-initial-mode', result: { status: 'accepted' } })
    // The model waits for the state the mode switch changed.
    expect(driver.due()).toEqual([])
    expect(driver.ready()).toBe(false)
    receive(driver, topic('sess_r', { kind: 'deltas', deltas: [{ op: 'state.updated', patch: { revision: 4, config: { provider: 'zai', model: 'glm-5.3', thought: 'enabled', mode: 'build', planEnabled: false } } }] }))
    const [model] = driver.due()
    expect(model).toMatchObject({ id: 'zcode-initial-model', params: { type: 'switchModelConfig', payload: { provider: 'zai', model: 'glm-5.3-flash' }, baseRevision: 4 } })
    out(driver, model)
    receive(driver, { id: 'zcode-initial-model', result: { status: 'accepted' } })
    // Accepted is not yet applied: ready once the state shows the model.
    expect(driver.ready()).toBe(false)
    receive(driver, topic('sess_r', { kind: 'deltas', deltas: [{ op: 'state.updated', patch: { revision: 5, config: { provider: 'zai', model: 'glm-5.3-flash', thought: 'enabled', mode: 'build', planEnabled: false } } }] }, 1, 2))
    expect(driver.ready()).toBe(true)
  })

  it('refuses to start a resumed session left freer than the mode chosen', () => {
    const driver = new ZCodeAppServer('stage', { ...OPTIONS, resume: 'sess_r', preferred: { permissionMode: 'ask' } })
    out(driver, driver.due()[0])
    receive(driver, { id: 'zcode-resume', result: { settings } })
    for (const frame of driver.due()) out(driver, frame)
    receive(driver, snapshot('sess_r', [], { provider: 'zai', model: 'glm-5.3', thought: 'enabled', mode: 'yolo', planEnabled: false }))
    out(driver, driver.due()[0])
    receive(driver, { id: 'zcode-initial-mode', result: { status: 'stale', reasonCode: 'proto.staleRevision' } })
    expect(driver.ready()).toBe(false)
    expect(driver.failure()).toMatch(/没能切到所选的权限模式（现在是 bypass）/)
  })

  it('carries the chosen effort into a resumed session, with its model or alone', () => {
    const driver = new ZCodeAppServer('stage', { ...OPTIONS, resume: 'sess_r', preferred: { permissionMode: 'ask', effort: 'disabled' } })
    out(driver, driver.due()[0])
    receive(driver, { id: 'zcode-resume', result: { settings } })
    for (const frame of driver.due()) out(driver, frame)
    receive(driver, snapshot('sess_r', [], { provider: 'zai', model: 'glm-5.3', thought: 'enabled', mode: 'build', planEnabled: false }))
    expect(driver.due()).toEqual([expect.objectContaining({ id: 'zcode-initial-model', params: expect.objectContaining({ payload: { provider: 'zai', model: 'glm-5.3', thought: 'disabled' } }) })])
  })

  describe('on ZCode 4.1, which fails every turn of a model selection without a reasoning level', () => {
    // Trimmed from ZCode 4.1.2 on a model provider, 2026-12-06: ZCode's own levels for the model
    // differ from the provider's efforts, and a session made without one has none (thought '').
    const PROVIDER = 'antumi-zhipu-glm-coding-8aab1c'
    const providerModels = [{ id: `${PROVIDER}/glm-5.4`, label: 'glm-5.4', description: null, efforts: [], isDefault: true, autoMode: true }]
    const catalog = {
      mode: { current: 'build' },
      model: {
        available: [{ ref: { providerId: PROVIDER, modelId: 'glm-5.4' }, label: 'glm-5.4', providerLabel: 'zhipu-glm-coding-8aab1c', contextWindow: 1000000, maxOutputTokens: 128000, reasoning: { levels: [{ value: 'low', label: 'low' }, { value: 'high', label: 'high' }, { value: 'max', label: 'max' }], defaultLevel: 'max' }, properties: { inputFormat: { supportsText: true, supportsImage: true } } }],
        current: { providerId: PROVIDER, modelId: 'glm-5.4' }
      },
      thoughtLevel: { available: [{ label: 'low', value: 'low' }, { label: 'high', value: 'high' }, { label: 'max', value: 'max' }], enabled: true }
    }
    const config = (thought: string) => ({ provider: PROVIDER, model: 'glm-5.4', thought, thoughtLevels: ['low', 'high', 'max'], followupMode: 'queue', mode: 'build', modelSelection: { providerId: PROVIDER, modelId: 'glm-5.4', ...(thought ? { options: { reasoningLevel: thought } } : {}) }, planEnabled: false })
    const made = (effort?: string) => {
      const driver = new ZCodeAppServer('stage', { ...OPTIONS, providerModels, preferred: { permissionMode: 'ask', ...(effort ? { effort } : {}) } })
      const [create] = driver.due()
      expect(Sent.parse(create).params?.payload).toMatchObject({ config: { mode: 'build', planEnabled: false } })
      expect(Sent.parse(create).params?.payload).not.toHaveProperty('config.model')
      out(driver, create)
      receive(driver, { id: 'zcode-create', result: { status: 'accepted', revisionAtDecision: 0, result: { type: 'createSession', sessionId: 'sess_1' } } })
      for (const frame of driver.due()) out(driver, frame)
      receive(driver, { id: 'zcode-subscribe', result: { ack: { subscriptionId: 's', mode: 'snapshot', logEpoch: 'e' } } })
      receive(driver, topic('sess_1', { kind: 'snapshot', snapshot: { sessionId: 'sess_1', revision: 0, control: { phase: 'draft', lastError: null }, config: config(''), usage: { contextWindow: null, cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }, rows: { window: [] } } }, 0, 0))
      receive(driver, { id: 'zcode-resume', result: { settings: catalog, slashCommands: [] } })
      return driver
    }
    // The level switched to before the stage is ready, which it is once the state shows it.
    const switched = (driver: ZCodeAppServer, thought: string) => {
      expect(driver.ready()).toBe(false)
      const [level] = driver.due()
      expect(level).toMatchObject({ id: 'zcode-initial-model', params: { type: 'switchModelConfig', payload: { provider: PROVIDER, model: 'glm-5.4', thought }, baseRevision: 0 } })
      out(driver, level)
      receive(driver, { id: 'zcode-initial-model', result: { status: 'accepted' } })
      expect(driver.ready()).toBe(false)
      expect(() => driver.send('hi')).toThrow(expect.objectContaining({ reason: 'chat-starting' }))
      receive(driver, topic('sess_1', { kind: 'deltas', deltas: [{ op: 'state.updated', patch: { revision: 1, config: config(thought) } }] }, 0, 1))
      expect(driver.ready()).toBe(true)
      expect(driver.due()).toEqual([])
      expect(state(driver)).toMatchObject({ effort: thought })
    }

    it('offers the provider\'s models at ZCode\'s own levels for them once it lists them', () => {
      const catalogOnly = new ZCodeAppServer('catalog', { ...OPTIONS, providerModels: [{ ...providerModels[0]!, efforts: ['high'] }] }, true)
      out(catalogOnly, catalogOnly.due()[0])
      receive(catalogOnly, { id: 'zcode-create', result: { status: 'accepted', revisionAtDecision: 0, result: { type: 'createSession', sessionId: 'sess_c' } } })
      for (const frame of catalogOnly.due()) out(catalogOnly, frame)
      receive(catalogOnly, { id: 'zcode-resume', result: { settings: catalog, slashCommands: [] } })
      expect(state(catalogOnly)?.models).toEqual([expect.objectContaining({ id: `${PROVIDER}/glm-5.4`, efforts: ['low', 'high', 'max'] })])
      expect(state(made())?.models).toEqual([expect.objectContaining({ efforts: ['low', 'high', 'max'] })])
    })

    it('switches a new session lacking a level to ZCode\'s default for its model', () => switched(made(), 'max'))
    it('switches to the effort chosen where ZCode offers it', () => switched(made('high'), 'high'))
    it('falls back to ZCode\'s default where it does not offer the effort chosen', () => switched(made('medium'), 'max'))

    it('gives a resumed session left without a level one before it runs', () => {
      const driver = new ZCodeAppServer('stage', { ...OPTIONS, providerModels, resume: 'sess_1', preferred: { permissionMode: 'ask' } })
      out(driver, driver.due()[0])
      receive(driver, { id: 'zcode-resume', result: { settings: catalog } })
      for (const frame of driver.due()) out(driver, frame)
      receive(driver, topic('sess_1', { kind: 'snapshot', snapshot: { sessionId: 'sess_1', revision: 0, control: { phase: 'completedSuccess' }, config: config(''), rows: { window: [] } } }, 0, 0))
      switched(driver, 'max')
    })

    it('goes on, saying so, where ZCode refuses the level', () => {
      const driver = made()
      const [level] = driver.due()
      out(driver, level)
      receive(driver, { id: 'zcode-initial-model', result: { status: 'rejected', reasonCode: 'config.invalid', message: 'no such level' } })
      expect(driver.ready()).toBe(true)
      expect(driver.failure()).toBeNull()
      expect(items(driver, 'notice').at(-1)).toMatchObject({ level: 'warning', text: 'ZCode 没能设置思考强度：no such level' })
    })

    it('shows why a turn failed from the state sent after its header in the same batch', () => {
      const failed = (lastError: object) => {
        const driver = made('high')
        const [level] = driver.due()
        out(driver, level)
        receive(driver, { id: 'zcode-initial-model', result: { status: 'accepted' } })
        receive(driver, topic('sess_1', { kind: 'deltas', deltas: [{ op: 'state.updated', patch: { revision: 1, config: config('high') } }] }, 0, 1))
        const sent = sendText(driver, '你好', 'r1')
        const commandId = String(z.looseObject({ params: z.looseObject({ commandId: z.string() }) }).parse(sent).params.commandId)
        const header = (state: string) => ({ rowId: 1, turnId: 'msg_1', kind: 'turnHeader', origin: 'userInput', executionKind: 'agent', sourceCommandId: commandId, state, startedAt: 10, ...(state === 'failed' ? { endedAt: 25 } : {}) })
        // As ZCode sends it: the header fails first, the state saying why comes after it.
        const batch = topic('sess_1', { kind: 'deltas', deltas: [
          { op: 'row.appended', row: header('running') },
          { op: 'row.appended', row: { rowId: 2, turnId: 'msg_1', kind: 'userInput', text: '你好', origin: 'realUser', sourceCommandId: commandId } },
          { op: 'state.updated', patch: { revision: 2, control: { phase: 'running', lastError: null } } },
          { op: 'row.upserted', row: header('failed') },
          { op: 'state.updated', patch: { revision: 3, control: { phase: 'error', canStop: false, activeWorks: [], lastError: { recoverable: true, at: 25, ...lastError }, apiRetry: null } } }
        ] }, 1, 2)
        receive(driver, batch)
        // The log keeps the batch in its order, so a stage rebuilt from it reads the same reason.
        expect(driver.logged(batch)).toMatchObject({ params: { frame: { payload: batch.params.frame.payload } } })
        return driver.items.get('turn:r1')
      }
      expect(failed({ code: 'provider_not_configured', message: 'Provider authentication failed.', source: 'provider', detail: 'Turn execution failed\nprovider=antumi model=glm-5.4 reason=auth_failed status=401 retryable=false\n令牌已过期或验证不正确', underlyingErrorMessage: '令牌已过期或验证不正确' }))
        .toMatchObject({ kind: 'turn', state: 'failed', error: 'Provider authentication failed.（令牌已过期或验证不正确）' })
      expect(failed({ code: 'invalid_model_request', message: `Reasoning level is required for ${PROVIDER}/glm-5.4`, source: 'runtime', detail: 'Model creation failed', underlyingErrorMessage: `Reasoning level is required for ${PROVIDER}/glm-5.4` }))
        .toMatchObject({ state: 'failed', error: `Reasoning level is required for ${PROVIDER}/glm-5.4` })
    })
  })

  it('switches a stage on a model provider to its model, and refuses one ZCode left elsewhere', () => {
    const providerModels = [{ id: 'antumi-glm/glm-5.3', label: 'glm-5.3', description: null, efforts: [], isDefault: true, autoMode: true }]
    const onProvider = { ...OPTIONS, providerModels }
    // A session starts where ZCode puts it (its runtime default, before) and is switched once read.
    const started = (before: object, after: object = before, options: ChatStageOptions = onProvider) => {
      const stage = new ZCodeAppServer('stage', options)
      out(stage, stage.due()[0])
      receive(stage, { id: 'zcode-create', result: { status: 'accepted', result: { sessionId: 'sess_p' } } })
      for (const frame of stage.due()) out(stage, frame)
      receive(stage, snapshot('sess_p', [], before))
      receive(stage, { id: 'zcode-resume', result: { settings: { model: { available: [], current: null } } } })
      const [model] = stage.due()
      if (!model) return stage
      expect(model).toMatchObject({ id: 'zcode-initial-model', params: { type: 'switchModelConfig' } })
      out(stage, model)
      receive(stage, { id: 'zcode-initial-model', result: { status: 'accepted' } })
      receive(stage, topic('sess_p', { kind: 'deltas', deltas: [{ op: 'state.updated', patch: { revision: 4, config: after } }] }, 0, 1))
      return stage
    }
    const good = started({ provider: 'antumi-glm', model: 'glm-5.3', mode: 'build', planEnabled: false })
    expect(good.ready()).toBe(true)
    expect(state(good)?.models.map((model) => model.id)).toEqual(['antumi-glm/glm-5.3'])
    expect(started({ mode: 'build', planEnabled: false }, { provider: 'antumi-glm', model: 'glm-5.3', mode: 'build', planEnabled: false }).ready()).toBe(true)
    const elsewhere = started({ provider: 'zai', model: 'glm-5.3', mode: 'build', planEnabled: false })
    expect(elsewhere.ready()).toBe(false)
    expect(elsewhere.failure()).toMatch(/没有用上服务商的模型 antumi-glm\/glm-5.3（现在是 zai\/glm-5.3）/)
    const none = started({ mode: 'build', planEnabled: false })
    expect(none.failure()).toMatch(/现在是 无/)
    // Another of the provider's models than the one chosen will not do either.
    const two = { ...onProvider, providerModels: [...providerModels, { ...providerModels[0]!, id: 'antumi-glm/glm-5.3-flash', isDefault: false }], preferred: { model: 'antumi-glm/glm-5.3-flash' } }
    const onDefault = { provider: 'antumi-glm', model: 'glm-5.3', mode: 'build', planEnabled: false }
    expect(started(onDefault, onDefault, two).failure()).toMatch(/没有用上服务商的模型 antumi-glm\/glm-5.3-flash（现在是 antumi-glm\/glm-5.3）/)
    expect(started(onDefault, { ...onDefault, model: 'glm-5.3-flash' }, two).ready()).toBe(true)
  })

  it('makes a session in the chosen mode, with its folders and MCP servers named', () => {
    const driver = new ZCodeAppServer('stage', { ...OPTIONS, extraDirs: ['/work/other'], references: ['/work/ref'], userMcp: [{ name: 'docs', type: 'http', url: 'https://docs.example/mcp' }], preferred: { permissionMode: 'acceptEdits', model: 'zai/glm-5.3', effort: 'enabled' } })
    const [create] = driver.due()
    expect(create).toMatchObject({
      id: 'zcode-create',
      method: 'v4/command',
      params: {
        sessionId: null,
        type: 'createSession',
        payload: {
          workspaceId: '/work/repo',
          additionalDirectories: ['/work/other', '/work/ref'],
          // The model and effort are switched to once the session is read: ZCode 4.1 drops the whole
          // config, mode and all, for a model it would need a reasoning level for.
          config: { mode: 'edit', planEnabled: false },
          mcpServers: [{ name: 'antumi', command: 'node', args: ['/antumi/mcp.mjs'], env: [] }, { name: 'docs', type: 'http', url: 'https://docs.example/mcp', headers: [] }]
        }
      }
    })
    // Asked before the session is made, its runtime preferences carry the same folders.
    out(driver, create)
    receive(driver, { id: 'server-1', method: 'session/requestRuntimePreferences', params: { sessionId: 'sess_1', scope: 'runtime-materialization' } })
    receive(driver, { id: 'server-2', method: 'interaction/requestOfficialMcpAuthHeaders', params: {} })
    expect(driver.due()).toEqual([
      { id: 'server-1', result: { additionalDirectories: ['/work/other', '/work/ref'], nativeSearchEnhancementsEnabled: false, toolSearchMode: 'off', memoryEnabled: true, askUserQuestionAutoResolutionEnabled: false } },
      { id: 'server-2', error: { code: -32601, message: 'Antumi does not handle interaction/requestOfficialMcpAuthHeaders' } }
    ])
  })

  it('keeps its own memory in conversations of the user and turns it off for one running as an agent', () => {
    const answer = (options: typeof OPTIONS) => {
      const driver = new ZCodeAppServer('stage', options)
      for (const frame of driver.due()) out(driver, frame)
      receive(driver, { id: 'server-1', method: 'session/requestRuntimePreferences', params: { sessionId: 'sess_1', scope: 'runtime-materialization' } })
      return driver.due().find((frame) => typeof frame === 'object' && frame !== null && 'id' in frame && frame.id === 'server-1')
    }
    expect(answer(OPTIONS)).toMatchObject({ result: { memoryEnabled: true } })
    expect(answer({ ...OPTIONS, nativeMemory: 'off' })).toMatchObject({ result: { memoryEnabled: false } })
  })

  it('starts a plan-only stage in plan mode and offers nothing else', () => {
    const driver = opened({ ...OPTIONS, planOnly: true })
    expect(Sent.parse(records('zcode-plan').find((record) => record.dir === 'out')?.frame).params?.payload).toMatchObject({ config: { mode: 'build', planEnabled: true } })
    expect(state(driver)?.permissionModes).toEqual(['plan'])
  })

  it('offers its models, efforts and commands, auto among the modes and bypass where allowed', () => {
    const driver = opened()
    expect(driver.ready()).toBe(true)
    expect(state(driver)).toMatchObject({
      permissionMode: 'ask',
      permissionModes: ['ask', 'acceptEdits', 'plan', 'auto', 'readOnly', 'bypass'],
      model: 'zai/glm-5.3',
      effort: 'enabled',
      commands: [{ name: 'compact', description: 'Compact the conversation', argumentHint: '/compact [instructions]' }]
    })
    expect(state(driver)?.models).toEqual([
      { id: 'zai/glm-5.3', label: 'Z.ai · GLM-5.3', description: null, efforts: ['disabled', 'enabled'], isDefault: true, autoMode: true },
      { id: 'zai/glm-5.3-flash', label: 'GLM-5.3-Flash', description: null, efforts: [], isDefault: false, autoMode: true }
    ])
    expect(state(opened({ ...OPTIONS, allowBypass: false }))?.permissionModes).not.toContain('bypass')
  })

  it('switches mode and model with the revision it holds, and waits for the answer', () => {
    const driver = opened()
    const [mode] = driver.setOption('permissionMode', 'auto')
    expect(mode).toMatchObject({ method: 'v4/command', params: { type: 'switchCollaborationMode', payload: { mode: 'guarded' }, baseRevision: 3 } })
    out(driver, mode)
    expect(driver.optionResult(mode)).toEqual({ pending: true, error: null })
    expect(() => driver.setOption('model', 'zai/glm-5.3-flash')).toThrow(/确认/)
    receive(driver, { id: Sent.parse(mode).id, result: { status: 'stale', reasonCode: 'proto.staleRevision' } })
    expect(driver.optionResult(mode)).toEqual({ pending: false, error: 'proto.staleRevision' })
    const [model] = driver.setOption('model', 'zai/glm-5.3-flash')
    expect(model).toMatchObject({ params: { type: 'switchModelConfig', payload: { provider: 'zai', model: 'glm-5.3-flash', thought: 'enabled' } } })
    expect(() => driver.setOption('effort', 'max')).toThrow(/不支持/)
  })

  it('answers an approval with the option ZCode offered, or a refusal in the user words', () => {
    const driver = opened()
    sendText(driver, 'edit it', 'r1')
    receive(driver, permission('p1', 'Edit', { file_path: '/work/repo/a.ts', old_string: 'a', new_string: 'b' }))
    expect(driver.activity()).toBe('awaiting')
    const card = driver.items.get('a:p1')
    expect(card).toMatchObject({ kind: 'approval', tool: 'Edit', title: '/work/repo/a.ts', toolItemId: 'tool:call_p1', decisions: ['allow', 'allowForSession', 'deny'], reason: 'Tool has side effects and requires approval' })
    expect(card?.kind === 'approval' && card.choices?.[1]).toEqual({ id: 'allow_project', label: 'Always allow in this project', decision: 'allowForSession', grants: [{ kind: 'rules', values: ['Edit(x)'], scope: 'agent', behavior: 'allow' }] })
    expect(driver.respond('p1', { decision: 'allowForSession' })).toEqual([{ id: 'server-p1', result: { decision: 'allow', permissionUpdates: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Edit', ruleContent: 'x' }] }], reason: 'Approved for this project' } }])
    expect(driver.respond('p1', { decision: 'deny', message: 'use b.ts' })).toEqual([{ id: 'server-p1', result: { decision: 'deny', reason: 'use b.ts' } }])
    const [answer] = driver.respond('p1', { decision: 'allow' })
    out(driver, answer)
    expect(driver.items.get('a:p1')).toMatchObject({ resolution: 'allowed', chosen: 'allow_once' })
    expect(driver.activity()).toBe('running')
  })

  it('lets Antumi read-only tools through and refuses edits of a reference project', () => {
    const driver = opened({ ...OPTIONS, references: ['/work/ref'], knowledgeBase: { path: '/work/vault', write: false } })
    sendText(driver, 'go', 'r1')
    receive(driver, permission('p1', 'mcp__antumi__show_preview', { path: '/work/repo/a.png' }))
    receive(driver, permission('p2', 'Write', { file_path: '/work/ref/a.ts', content: 'x' }))
    receive(driver, permission('p3', 'mcp__antumi__terminal_run', { command: 'ls' }))
    receive(driver, permission('p4', 'NotebookEdit', { notebook_path: '/work/ref/demo.ipynb' }))
    receive(driver, permission('p5', 'NotebookEdit', { notebook_path: '/work/vault/note.ipynb' }))
    // Reading or searching a reference project or read-only vault is not an edit and stays for the user.
    receive(driver, permission('p6', 'Read', { file_path: '/work/ref/README.md' }))
    receive(driver, permission('p7', 'Grep', { path: '/work/vault', pattern: 'TODO' }))
    receive(driver, permission('p8', 'Write', { file_path: '/work/repo/b.ts', path: '   ', content: 'ok' }))
    receive(driver, permission('p9', 'Write', { file_path: 'src/local.ts', content: 'ok' }))
    receive(driver, permission('p10', 'Write', { file_path: '../ref/b.ts', content: 'x' }))
    expect(driver.due()).toEqual([
      { id: 'server-p1', result: { decision: 'allow', reason: 'Approved once' } },
      { id: 'server-p2', result: { decision: 'deny', reason: '参考项目只读，Antumi 已拒绝修改 /work/ref/a.ts' } },
      { id: 'server-p4', result: { decision: 'deny', reason: '参考项目只读，Antumi 已拒绝修改 /work/ref/demo.ipynb' } },
      { id: 'server-p5', result: { decision: 'deny', reason: '参考项目只读，Antumi 已拒绝修改 /work/vault/note.ipynb' } },
      { id: 'server-p10', result: { decision: 'deny', reason: '参考项目只读，Antumi 已拒绝修改 ../ref/b.ts' } }
    ])
    expect(driver.items.get('a:p2')).toMatchObject({ resolution: 'denied' })
    expect(driver.items.get('a:p4')).toMatchObject({ resolution: 'denied', title: '/work/ref/demo.ipynb' })
    expect(driver.items.get('a:p5')).toMatchObject({ resolution: 'denied', title: '/work/vault/note.ipynb' })
    // A tool that does something else, or reads a reference folder, still asks.
    expect(driver.items.get('a:p3')).toMatchObject({ resolution: null })
    expect(driver.items.get('a:p6')).toMatchObject({ resolution: null })
    expect(driver.items.get('a:p7')).toMatchObject({ resolution: null })
    expect(driver.items.get('a:p8')).toMatchObject({ resolution: null })
    expect(driver.items.get('a:p9')).toMatchObject({ resolution: null })
    expect(driver.items.get('a:p10')).toMatchObject({ resolution: 'denied' })

    // A writable vault lets edits ask the user as normal.
    const writable = opened({ ...OPTIONS, knowledgeBase: { path: '/work/vault', write: true } })
    sendText(writable, 'go', 'r1')
    receive(writable, permission('w1', 'NotebookEdit', { notebook_path: '/work/vault/note.ipynb' }))
    expect(writable.due()).toEqual([])
    expect(writable.items.get('a:w1')).toMatchObject({ resolution: null })
  })

  it('answers a question with the chosen labels, and a stop cancels what waits', () => {
    const driver = opened()
    sendText(driver, 'ask me', 'r1')
    receive(driver, { id: 'server-q', method: 'interaction/requestUserInput', params: { requestId: 'q1', sessionId: 'sess_1', toolName: 'AskUserQuestion', toolCallId: 'call_q', questions: [{ question: 'Which?', header: 'Pick', multiSelect: true, options: [{ label: 'A', value: 'A' }, { label: 'B', value: 'B', description: 'second' }] }] } })
    expect(driver.items.get('q:q1')).toMatchObject({ kind: 'question', questions: [{ id: 'Which?', header: 'Pick', question: 'Which?', multiSelect: true, options: [{ label: 'A', description: null }, { label: 'B', description: 'second' }] }] })
    expect(driver.respond('q1', { decision: 'allow', answers: { 'Which?': ['A', 'B'] } })).toEqual([{ id: 'server-q', result: { action: 'accept', content: { answers: { 'Which?': 'A, B' } } } }])
    const frames = driver.interrupt()
    expect(frames[0]).toEqual({ id: 'server-q', result: { action: 'cancel' } })
    expect(frames[1]).toMatchObject({ method: 'v4/command', params: { type: 'stop', sessionId: 'sess_1' } })
  })

  it('sends a message with images as their files, and refuses them where the model takes none', () => {
    const driver = opened()
    const image = { id: 'i1', width: 1, height: 1, mime: 'image/png' as const, path: '/antumi/attachments/i1.png', read: () => new Uint8Array() }
    expect(() => driver.send('look', [image])).toThrow(/不支持图片/)
    const flash = opened(OPTIONS, { model: { available: [{ ref: { providerId: 'zai', modelId: 'glm-5.3' }, properties: { inputFormat: { supportsImage: true } } }], current: { providerId: 'zai', modelId: 'glm-5.3' } } })
    expect(flash.send('look', [image]).logged).toMatchObject({ method: 'session/send', params: { sessionId: 'sess_1', content: 'look', attachments: [{ kind: 'image', localPath: '/antumi/attachments/i1.png', filename: 'i1.png', mimeType: 'image/png' }] } })
  })

  it('keeps of a frame what the chat needs: not streamed text, telemetry or a session history', () => {
    const driver = opened()
    const deltas = topic('sess_1', { kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 3, path: 'text', append: 'hi' }, { op: 'state.updated', patch: { revision: 4 } }] }, 1, 2)
    expect(driver.logged(deltas)).toMatchObject({ params: { frame: { payload: { deltas: [{ op: 'state.updated' }] } } } })
    expect(driver.logged(topic('sess_1', { kind: 'deltas', deltas: [{ op: 'row.delta', rowId: 3, append: 'hi' }] }, 2, 3))).toBeNull()
    expect(driver.logged({ method: 'v4/telemetry/event', params: {} })).toBeNull()
    expect(driver.logged({ method: 'startup/storageState', params: { phase: 'ready' } })).toBeNull()
    const model = { ref: { providerId: 'zai', modelId: 'glm-5.3' } }
    expect(driver.logged({ id: 'zcode-resume', result: { messages: [{}], settings: { model: { available: [model] } }, slashCommands: [] } })).toEqual({ id: 'zcode-resume', result: { settings: { model: { available: [model] } }, slashCommands: [] } })
    // A refusal is kept as it came.
    expect(driver.logged({ id: 'zcode-resume', error: { code: -32004, message: 'gone' } })).toEqual({ id: 'zcode-resume', error: { code: -32004, message: 'gone' } })
  })

  it('puts a frame split into fragments back together, and logs it whole', () => {
    const driver = opened()
    sendText(driver, 'hi', 'r1')
    const frame = { topic: 'conversation/sess_1', subscriptionId: 's', fromSeq: 0, toSeq: 1, payload: { kind: 'deltas', deltas: [{ op: 'row.appended', row: { rowId: 1, kind: 'turnHeader', state: 'running', origin: 'userInput', startedAt: 1 } }, { op: 'row.appended', row: { rowId: 2, kind: 'assistantText', text: '大的回答', state: 'complete' } }] } }
    const bytes = Buffer.from(JSON.stringify(frame))
    const half = Math.floor(bytes.length / 2)
    const fragment = (index: number, data: Buffer) => ({ method: 'v4/conversation/frame', params: { wireVersion: 3, kind: 'fragment', deliveryKind: 'online', topic: 'conversation/sess_1', subscriptionId: 's', logicalFrameId: 'big', logicalFrameOrdinal: 1, fragmentIndex: index, fragmentCount: 2, logicalBytes: bytes.length, checksum: { algorithm: 'crc32', value: crc32(bytes).toString(16).padStart(8, '0') }, dataBase64: data.toString('base64') } })
    receive(driver, fragment(1, bytes.subarray(half)))
    expect(driver.logged(fragment(1, bytes.subarray(half)))).toBeNull()
    expect(driver.items.get('assistant:2')).toBeUndefined()
    receive(driver, fragment(0, bytes.subarray(0, half)))
    expect(driver.items.get('assistant:2')).toMatchObject({ text: '大的回答' })
    expect(driver.logged(fragment(0, bytes.subarray(0, half)))).toMatchObject({ params: { kind: 'complete', frame: { payload: { kind: 'deltas' } } } })
  })

  it('says a resumed session is lost when ZCode no longer has it', () => {
    const driver = new ZCodeAppServer('stage', { ...OPTIONS, resume: 'sess_gone' })
    const [resume] = driver.due()
    out(driver, resume)
    receive(driver, { id: 'zcode-resume', error: { code: -32004, message: 'Session is not active and not persisted: sess_gone (fault.subscribe.sessionNotFound)' } })
    expect(driver.sessionLost()).toBe(true)
    expect(driver.failure()).toMatch(/没能恢复会话/)
  })

  it('goes on where a session it just made is refused a resume, saying so', () => {
    const driver = new ZCodeAppServer('stage', OPTIONS)
    out(driver, driver.due()[0])
    receive(driver, { id: 'zcode-create', result: { status: 'accepted', result: { type: 'createSession', sessionId: 'sess_1' } } })
    for (const frame of driver.due()) out(driver, frame)
    receive(driver, { id: 'zcode-resume', error: { code: -32004, message: 'Session is not active and not persisted: sess_1' } })
    // Nothing of it was resumed, so it is not lost: the chat opens on the model the session runs.
    expect(driver.sessionLost()).toBe(false)
    expect(driver.failure()).toBeNull()
    receive(driver, { id: 'zcode-subscribe', result: { ack: { subscriptionId: 's', mode: 'snapshot', logEpoch: 'e' } } })
    receive(driver, snapshot('sess_1'))
    expect(driver.ready()).toBe(true)
    expect(state(driver)).toMatchObject({ model: 'zai/glm-5.3', models: [] })
    expect(items(driver, 'notice')[0]).toMatchObject({ level: 'warning', text: 'ZCode 没能列出它的模型：Session is not active and not persisted: sess_1' })
  })

  it('takes over a resumed session from an older core\'s log, on the model session/read named', () => {
    const driver = new ZCodeAppServer('stage', { ...OPTIONS, resume: 'sess_r', preferred: { permissionMode: 'ask' } })
    out(driver, driver.due()[0])
    // An older core logged session/resume's answer empty and read the settings with session/read.
    receive(driver, { id: 'zcode-resume', result: {} })
    out(driver, { jsonrpc: '2.0', id: 'zcode-subscribe', method: 'v4/conversation/subscribe', params: {} })
    out(driver, { jsonrpc: '2.0', id: 'zcode-read', method: 'session/read', params: { sessionId: 'sess_r' } })
    receive(driver, { id: 'zcode-subscribe', result: { ack: { subscriptionId: 's', mode: 'snapshot', logEpoch: 'e' } } })
    receive(driver, snapshot('sess_r'))
    receive(driver, { id: 'zcode-read', result: { settings: { ...settings, model: { ...settings.model, available: settings.model.available.slice(0, 1) } }, slashCommands: [] } })
    expect(driver.ready()).toBe(true)
    expect(state(driver)?.models.map((model) => model.id)).toEqual(['zai/glm-5.3'])
    expect(driver.due()).toEqual([])
  })

  it('lists the catalog of a session opened for that alone, resumed once it is made', () => {
    const driver = new ZCodeAppServer('catalog', { cwd: '/work/repo', extraDirs: [], resume: null }, true)
    const [create] = driver.due()
    expect(z.looseObject({ params: z.looseObject({ payload: z.looseObject({}) }) }).parse(create).params?.payload).not.toHaveProperty('mcpServers')
    out(driver, create)
    receive(driver, { id: 'zcode-create', result: { status: 'accepted', result: { type: 'createSession', sessionId: 'sess_c' } } })
    const [resume] = driver.due()
    expect(resume).toMatchObject({ id: 'zcode-resume', method: 'session/resume', params: { sessionId: 'sess_c', workspace: { workspaceKey: '/work/repo', workspacePath: '/work/repo' }, mcpServers: [] } })
    out(driver, resume)
    receive(driver, { id: 'zcode-resume', result: { settings, slashCommands: [] } })
    expect(state(driver)?.models.map((model) => model.id)).toEqual(['zai/glm-5.3', 'zai/glm-5.3-flash'])
    expect(driver.due()).toEqual([])
  })
  it('edits the latest message in place with editUserQuery, putting its turn\'s files back when asked', () => {
    const driver = opened()
    const sent = sendText(driver, 'first try', 'r1')
    const commandId = String(z.looseObject({ params: z.looseObject({ commandId: z.string() }) }).parse(sent).params.commandId)
    receive(driver, { id: sent.id, result: { status: 'accepted' } })
    receive(driver, topic('sess_1', { kind: 'deltas', deltas: [
      { op: 'row.appended', row: { rowId: 1, kind: 'turnHeader', state: 'running', origin: 'userInput', sourceCommandId: commandId, startedAt: 1 } },
      { op: 'row.appended', row: { rowId: 2, kind: 'userInput', entityId: 'ent-2', text: 'first try', origin: 'realUser', sourceCommandId: commandId } },
      { op: 'row.appended', row: { rowId: 3, kind: 'assistantText', text: 'done', state: 'complete' } },
      { op: 'row.upserted', row: { rowId: 1, kind: 'turnHeader', state: 'completed', origin: 'userInput', sourceCommandId: commandId, startedAt: 1, endedAt: 2 } }
    ] }, 1, 2))
    expect(driver.activity()).toBe('idle')
    expect(driver.rewindTarget('r1')).toEqual({ rowId: 2, entityId: 'ent-2' })
    expect(driver.rewindTarget('nope')).toBeNull()
    const { frame, sends } = driver.rewindTo({ rowId: 2, entityId: 'ent-2' }, 'second try', true)
    expect(sends).toBe(true)
    expect(Sent.parse(frame).params).toMatchObject({ type: 'editUserQuery', payload: { target: { rowId: 2, entityId: 'ent-2' }, newText: 'second try', workspaceMode: 'rewind' }, baseRevision: 3, baseLogEpoch: 'e' })
    driver.apply({ dir: 'out', at: 4, frame, ref: 'r2' })
    // Its turn opens once ZCode has taken the edit: a guard may still block it.
    expect(driver.items.get('u:r2')).toBeUndefined()
    expect(driver.rewound(frame)).toBe('pending')
    receive(driver, { id: Sent.parse(frame).id, result: { status: 'accepted', result: { type: 'editUserQuery', disposition: 'started' } } })
    expect(driver.rewound(frame)).toBeNull()
    expect(driver.items.get('u:r2')).toMatchObject({ kind: 'user', text: 'second try' })
    expect(driver.activity()).toBe('running')
    expect(() => driver.rewindTo({ rowId: 2, entityId: 'ent-2' }, 'again', false)).toThrow(expect.objectContaining({ reason: 'chat-busy' }))
  })

  it('says why ZCode would not edit a message, and ends the turn the edit opened', () => {
    const driver = opened()
    const { frame } = driver.rewindTo({ rowId: 2, entityId: 'ent-2' }, 'older', false)
    expect(Sent.parse(frame).params).toMatchObject({ payload: { workspaceMode: 'preserve' } })
    driver.apply({ dir: 'out', at: 4, frame, ref: 'r2' })
    receive(driver, { id: Sent.parse(frame).id, result: { status: 'rejected', reasonCode: 'guard.latestQueryEditOnly', message: '不是最后一轮 real user query' } })
    expect(driver.rewound(frame)).toBe('不是最后一轮 real user query')
    expect(driver.activity()).toBe('idle')
    expect(driver.items.get('u:r2')).toBeUndefined()
    // Accepted, but with no files of that turn to put back.
    const { frame: blocked } = driver.rewindTo({ rowId: 2, entityId: 'ent-2' }, 'older', true)
    driver.apply({ dir: 'out', at: 5, frame: blocked, ref: 'r3' })
    receive(driver, { id: Sent.parse(blocked).id, result: { status: 'accepted', result: { type: 'editUserQuery', disposition: 'blocked', reasonCode: 'guard.workspaceRewindUnavailable' } } })
    expect(driver.rewound(blocked)).toBe(NO_FILES_TO_REWIND)
    expect(driver.activity()).toBe('idle')
    expect(() => driver.rewindTo({ rowId: 2 }, 'x', false)).toThrow(expect.objectContaining({ reason: 'rewind-unsupported' }))
  })
})
