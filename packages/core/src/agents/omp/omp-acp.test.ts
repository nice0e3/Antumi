import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isPlanApproval, type ChatItem } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { PLAN_NOTE, PLAN_RUN, PLAN_SAVED } from '../../plan-replies'
import { AcpDriver } from '../acp/acp-driver'
import type { AcpDialect } from '../acp/acp-dialect'
import { ompDialect, ompMcpToolName } from './omp-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame, ref: z.string().optional() })
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))
const session = read('omp-session.jsonl')
const answerTo = (records: typeof session, id: string) => records.find((record) => record.dir === 'in' && record.frame.id === id)!.frame
const init = answerTo(session, 'omp-init').result
const openedResult = answerTo(session, 'omp-session').result
const SESSION = z.object({ sessionId: z.string() }).parse(openedResult).sessionId
const options: ChatStageOptions = { cwd: '/work/proj', extraDirs: [], resume: null }
const receive = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'in', at: 10, frame })
const send = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'out', at: 5, frame })
const due = (driver: AcpDriver) => { const frames = driver.due(); frames.forEach((frame) => send(driver, frame)); return frames.map((frame) => Frame.parse(frame)) }
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)
const state = (driver: AcpDriver) => items(driver, 'state').at(-1)
const replayed = (records: typeof session, extra: Partial<ChatStageOptions> = {}) => {
  const driver = new AcpDriver(ompDialect, 'stage', { ...options, ...extra })
  records.forEach((record) => driver.apply(record))
  return driver
}
function opened(extra: Partial<ChatStageOptions> = {}, dialect: AcpDialect = ompDialect) {
  const driver = new AcpDriver(dialect, 'stage', { ...options, ...extra })
  due(driver)
  receive(driver, { id: 'omp-init', result: init })
  const frames = due(driver)
  receive(driver, { id: 'omp-session', result: openedResult })
  return { driver, frames }
}
const prompt = (frame: unknown) => z.object({ params: z.object({ prompt: z.array(z.object({ text: z.string() })) }) }).parse(frame).params.prompt[0]!.text
const approvalForm = (tool: string, detail: string) => ({ jsonrpc: '2.0', id: 0, method: 'elicitation/create', params: { mode: 'form', sessionId: SESSION, message: `Allow tool: ${tool}\n${detail}`, requestedSchema: { type: 'object', properties: { value: { type: 'string', enum: ['Approve', `Approve ${tool} for this session`, 'Deny'] } }, required: ['value'] } } })

describe('omp ACP', () => {
  it('opens in the mode Antumi’s extension was started in, and offers its modes, bypass only where allowed', () => {
    const { driver } = opened()
    expect(driver.ready()).toBe(true)
    expect(state(driver)).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], model: 'mock/mock-1' })
    expect(state(opened({ allowBypass: true, preferred: { permissionMode: 'bypass' } }).driver)).toMatchObject({ permissionMode: 'bypass', permissionModes: ['ask', 'acceptEdits', 'plan', 'readOnly', 'bypass'] })
    expect(state(opened({ preferred: { permissionMode: 'bypass' } }).driver)?.permissionMode).toBe('ask')
    expect(state(opened({ planOnly: true, preferred: { permissionMode: 'acceptEdits' } }).driver)).toMatchObject({ permissionMode: 'plan', permissionModes: ['plan'] })
    expect(state(opened({ readOnly: true }).driver)).toMatchObject({ permissionMode: 'readOnly', permissionModes: ['readOnly'] })
  })

  it('switches mode with the extension’s command, which is no turn and waits for its answer', () => {
    const { driver } = opened()
    const [command] = driver.setOption('permissionMode', 'acceptEdits')
    expect(command).toMatchObject({ method: 'session/prompt', params: { sessionId: SESSION, prompt: [{ type: 'text', text: '/antumi-mode acceptEdits' }] } })
    expect(driver.turnSignal(command, 'out')).toBeNull()
    send(driver, command)
    expect(items(driver, 'user')).toEqual([])
    expect(driver.activity()).toBe('running')
    expect(() => driver.send('hi')).toThrow()
    receive(driver, { jsonrpc: '2.0', id: Frame.parse(command).id, result: { stopReason: 'end_turn' } })
    expect(state(driver)?.permissionMode).toBe('acceptEdits')
    expect(driver.activity()).toBe('idle')
    // Refused, it stays where it was and says why.
    const [again] = driver.setOption('permissionMode', 'readOnly')
    send(driver, again)
    receive(driver, { jsonrpc: '2.0', id: Frame.parse(again).id, error: { code: -32603, message: 'unknown mode: readOnly' } })
    expect(state(driver)?.permissionMode).toBe('acceptEdits')
    expect(driver.optionResult(again)).toEqual({ pending: false, error: 'unknown mode: readOnly' })
    expect(() => driver.setOption('permissionMode', 'bypass')).toThrow()
    expect(() => opened({ readOnly: true }).driver.setOption('permissionMode', 'ask')).toThrow()
  })

  it('replays a recorded session: approvals asked through the extension, a question, and a refusal in read-only', () => {
    const driver = replayed(session)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'user').map((item) => item.text)).toEqual(['hello', 'WRITE_THEN', 'BASH_DENY', 'BASH_FAIL', 'ANTUMI_ECHO', 'ASK_Q', 'WRITE_IN'])
    expect(items(driver, 'approval').map(({ tool, title, resolution }) => ({ tool, title, resolution }))).toEqual([
      { tool: 'fileChange', title: 'new.txt', resolution: 'allowed' },
      { tool: 'commandExecution', title: 'echo hi > b.txt', resolution: 'denied' },
      { tool: 'commandExecution', title: 'echo oops; exit 3', resolution: 'allowedForSession' },
      { tool: 'antumi.echo', title: 'antumi.echo', resolution: 'allowed' }
    ])
    expect(items(driver, 'tool')).toMatchObject([
      { name: 'fileChange', title: 'new.txt', status: 'done' },
      { name: 'commandExecution', title: 'echo hi > b.txt', status: 'failed', output: '用户拒绝了这次调用（Antumi）' },
      { name: 'commandExecution', status: 'failed', output: 'oops', execution: { exitCode: 3 } },
      { name: 'antumi.echo', status: 'done', output: 'echo: hi' },
      { name: 'ask', status: 'done' },
      { name: 'fileChange', status: 'failed', output: expect.stringContaining('只读模式下不能运行write') }
    ])
    expect(items(driver, 'question')).toMatchObject([{ questions: [{ id: 'color', question: 'Which color?', options: [{ id: 'Red' }, { id: 'Blue' }], freeTextField: 'color__other' }], answers: { color: ['Blue'] }, resolution: 'answered' }])
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(Array(7).fill('completed'))
    expect(items(driver, 'turn')[1]).toMatchObject({ usage: { input: 200, output: 40 }, metering: { reportedCostUsd: 0.0012 } })
    expect(state(driver)?.permissionMode).toBe('readOnly')
    // Its mode command is Antumi's alone, never offered with omp's own.
    expect(state(driver)?.commands.map((command) => command.name)).toEqual(['model', 'compact', 'init'])
  })

  it('submits and replays a custom answer to the recorded omp question in its own field', () => {
    const form = z.looseObject({ requestedSchema: z.looseObject({ properties: z.object({ color__other: z.unknown() }) }) })
    const index = session.findIndex(({ frame }) => frame.method === 'elicitation/create' && form.safeParse(frame.params).success)
    expect(index).toBeGreaterThan(0)
    const driver = replayed(session.slice(0, index + 1))
    const question = items(driver, 'question').at(-1)!
    expect(() => driver.respond(question.requestId, { decision: 'allow', answers: { color: ['Green'] } })).toThrow()
    expect(() => driver.respond(question.requestId, { decision: 'allow', answers: { color: ['Red'], color__other: ['Green'] } })).toThrow()
    const [answer] = driver.respond(question.requestId, { decision: 'allow', answers: { color__other: ['Green'] } })
    expect(answer).toEqual({ jsonrpc: '2.0', id: session[index]?.frame.id, result: { action: 'accept', content: { color__other: 'Green' } } })
    send(driver, answer)
    expect(items(driver, 'question').at(-1)).toMatchObject({ resolution: 'answered', answers: { color__other: ['Green'] } })
  })

  it('keeps an omp multi-select and custom text distinct, including a question with only a text field', () => {
    const { driver } = opened()
    send(driver, driver.send('go').logged)
    receive(driver, { id: 4, method: 'elicitation/create', params: { mode: 'form', sessionId: SESSION, message: 'Answer two questions', requestedSchema: { properties: {
      q0: { title: 'Which tools?', type: 'array', items: { anyOf: [{ const: 'Lint' }, { const: 'Test' }] } },
      q0__other: { type: 'string', title: 'Other (type your own)' },
      q1__other: { type: 'string', title: 'What else?' }
    } } } })
    const question = items(driver, 'question').at(-1)!
    expect(question.questions).toMatchObject([
      { id: 'q0', multiSelect: true, freeTextField: 'q0__other' },
      { id: 'q1__other', options: [], freeTextField: 'q1__other' }
    ])
    expect(driver.respond(question.requestId, { decision: 'allow', answers: { q0: ['Lint'], q0__other: ['Build'], q1__other: ['Leave a note'] } })).toEqual([
      { jsonrpc: '2.0', id: 4, result: { action: 'accept', content: { q0: ['Lint'], q0__other: 'Build', q1__other: 'Leave a note' } } }
    ])
  })

  it('does not send a custom choice into an unrelated field that uses the usual suffix', () => {
    const { driver } = opened()
    send(driver, driver.send('go').logged)
    receive(driver, { id: 5, method: 'elicitation/create', params: { mode: 'form', sessionId: SESSION, message: 'Choose a color', requestedSchema: { properties: {
      color: { type: 'string', title: 'Color', oneOf: [{ const: 'Red' }] },
      color__other_: { type: 'string', title: 'Color — Other', description: 'Your own answer instead' },
      color__other: { type: 'string', title: 'An unrelated text field' },
      size: { type: 'string', title: 'Size', enum: ['S'] },
      size__other: { type: 'string', title: 'Another unrelated text field' }
    } } } })
    const question = items(driver, 'question').at(-1)!
    expect(question.questions).toMatchObject([{ id: 'color', freeTextField: 'color__other_' }, { id: 'size', freeTextField: false }])
    expect(driver.respond(question.requestId, { decision: 'allow', answers: { color__other_: ['Green'], size: ['S'] } })).toEqual([
      { jsonrpc: '2.0', id: 5, result: { action: 'accept', content: { color__other_: 'Green', size: 'S' } } }
    ])
  })

  it('answers an approval with the form’s own words, and cancels it with the turn', () => {
    const { driver } = opened()
    send(driver, driver.send('go').logged)
    receive(driver, approvalForm('write', 'src/a.ts'))
    const approval = items(driver, 'approval')[0]!
    expect(approval).toMatchObject({ tool: 'fileChange', title: 'src/a.ts', detail: null, decisions: ['allow', 'allowForSession', 'deny'] })
    expect(driver.activity()).toBe('awaiting')
    expect(driver.respond(approval.requestId, { decision: 'allowForSession' })).toEqual([{ jsonrpc: '2.0', id: 0, result: { action: 'accept', content: { value: 'Approve write for this session' } } }])
    expect(driver.respond(approval.requestId, { decision: 'deny' })).toEqual([{ jsonrpc: '2.0', id: 0, result: { action: 'accept', content: { value: 'Deny' } } }])
    expect(driver.interrupt()).toEqual([{ jsonrpc: '2.0', id: 0, result: { action: 'cancel' } }, { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: SESSION } }])
    // omp's own approval names an MCP tool its way, and shows its arguments.
    receive(driver, { ...approvalForm(ompMcpToolName('antumi', 'antumi_agent_list'), 'Arguments:\n{}'), id: 1 })
    expect(items(driver, 'approval')[1]).toMatchObject({ tool: 'antumi.antumi_agent_list', detail: 'Arguments:\n{}' })
  })

  it('asks a form with plain choices that is no approval as a question', () => {
    const { driver } = opened()
    send(driver, driver.send('go').logged)
    receive(driver, { jsonrpc: '2.0', id: 3, method: 'elicitation/create', params: { mode: 'form', sessionId: SESSION, message: 'Fill in the form', requestedSchema: { type: 'object', properties: { size: { type: 'string', title: 'Which size?', enum: ['S', 'L'] } } } } })
    expect(items(driver, 'question')).toMatchObject([{ questions: [{ id: 'size', question: 'Which size?', options: [{ id: 'S', label: 'S' }, { id: 'L', label: 'L' }] }] }])
  })

  it('plans in its reply: the plan is offered, and approved it switches mode and then runs', () => {
    const driver = replayed(read('omp-plan.jsonl'), { preferred: { permissionMode: 'plan' } })
    expect(driver.failure()).toBeNull()
    const plan = items(driver, 'approval').at(-1)!
    expect(isPlanApproval(plan)).toBe(true)
    expect(plan).toMatchObject({ tool: 'plan', detail: '# Plan\n\n1. Write notes.txt\n2. Done', resolution: 'allowedForSession', mode: 'acceptEdits' })
    expect(items(driver, 'user').map((item) => item.text)).toEqual(['PLAN_IT', PLAN_RUN])
    expect(items(driver, 'tool')).toMatchObject([{ status: 'failed', output: expect.stringContaining('规划模式下不能运行这条命令') }, { name: 'fileChange', title: 'notes.txt', status: 'done' }])
    expect(state(driver)?.permissionMode).toBe('acceptEdits')
    expect(driver.waitingPlans()).toEqual([])
  })

  it('leads each message in plan mode with the plan note, on the wire only, and keeps or sends back a plan as asked', () => {
    const { driver } = opened({ preferred: { permissionMode: 'plan' } })
    const sent = driver.send('plan it')
    expect(prompt(sent.wire)).toBe(`${PLAN_NOTE}\n\nplan it`)
    expect(prompt(sent.logged)).toBe('plan it')
    send(driver, sent.logged)
    receive(driver, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: SESSION, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '1. Do it' } } } })
    receive(driver, { jsonrpc: '2.0', id: Frame.parse(sent.logged).id, result: { stopReason: 'end_turn' } })
    const [requestId] = driver.waitingPlans()
    expect(driver.activity()).toBe('awaiting')
    expect(prompt(driver.respond(requestId!, { decision: 'allow', saved: true })[0])).toBe(`${PLAN_NOTE}\n\n${PLAN_SAVED}`)
    const back = driver.respond(requestId!, { decision: 'deny', message: '再细一点' })[0]
    expect(prompt(back)).toBe(`${PLAN_NOTE}\n\n继续规划：再细一点`)
    expect(() => driver.respond(requestId!, { decision: 'allow', mode: 'plan' })).toThrow()
    // The message sent back shows as the user's, without the note, and leaves the plan denied.
    send(driver, back)
    expect(items(driver, 'user').at(-1)?.text).toBe('继续规划：再细一点')
    expect(items(driver, 'approval')[0]?.resolution).toBe('denied')
  })

  it('keeps a plan-only stage’s plan, never running it', () => {
    const { driver } = opened({ planOnly: true })
    const sent = driver.send('plan it')
    send(driver, sent.logged)
    receive(driver, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: SESSION, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the plan' } } } })
    receive(driver, { jsonrpc: '2.0', id: Frame.parse(sent.logged).id, result: { stopReason: 'end_turn' } })
    expect(() => driver.respond(driver.waitingPlans()[0]!, { decision: 'allow', mode: 'acceptEdits' })).toThrow()
  })

  it('resumes a session in a new process, and hands off one omp no longer has', () => {
    const resumed = read('omp-resume.jsonl')
    const resumeId = z.object({ params: z.object({ sessionId: z.string() }) }).parse(resumed.find((record) => record.frame.method === 'session/load')!.frame).params.sessionId
    const driver = replayed(resumed, { resume: resumeId })
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'user').map((item) => item.text)).toEqual(['hello again'])
    const lost = replayed(read('omp-lost.jsonl'), { resume: '01a22fff-0000-7000-8000-000000000000' })
    expect(lost.failure()).toContain('ACP session not found')
    expect(lost.sessionLost()).toBe(true)
  })

  it('takes a message into the running turn, and stops a turn when told', () => {
    const driver = replayed(read('omp-steer.jsonl'), { allowBypass: true, preferred: { permissionMode: 'bypass' } })
    expect(items(driver, 'user')).toMatchObject([{ text: 'SLOW' }, { text: 'also this', steer: true }, { text: 'SLOWBASH' }])
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed', 'interrupted'])
  })

  it('says how to give it a model when it has none', () => {
    const driver = replayed(read('omp-no-model.jsonl'))
    expect(items(driver, 'turn')).toMatchObject([{ state: 'failed', error: expect.stringContaining('用 /login 登录模型服务商') }])
  })

  it('sends no start note ahead of a message: its system prompt has it', () => {
    const { driver } = opened({ instructions: '你是测试助手' })
    expect(prompt(driver.send('hi').wire)).toBe('hi')
  })

  it('sends the MCP servers omp’s own config names, beside the user’s picked in Antumi, which win a name', () => {
    const dialect: AcpDialect = { ...ompDialect, ownMcpServers: () => [{ name: 'docs', type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: 'Bearer x' } }, { name: 'shared', type: 'stdio', command: 'own', args: [] }, { name: 'antumi', type: 'stdio', command: 'fake', args: [] }] }
    const { frames } = opened({ mcp: { command: 'antumi-mcp', args: [] }, userMcp: [{ name: 'shared', type: 'stdio', command: 'picked', args: [] }] }, dialect)
    const opening = frames.find((frame) => frame.method === 'session/new')
    expect(opening?.params).toMatchObject({ mcpServers: [
      { name: 'antumi', command: 'antumi-mcp' },
      { name: 'shared', command: 'picked' },
      { type: 'http', name: 'docs', url: 'https://docs.example/mcp', headers: [{ name: 'Authorization', value: 'Bearer x' }] }
    ] })
    expect(z.object({ mcpServers: z.array(z.unknown()) }).parse(opening?.params).mcpServers).toHaveLength(3)
  })
})
