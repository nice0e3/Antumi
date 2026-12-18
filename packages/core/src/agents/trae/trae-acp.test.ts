import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isPlanApproval, type ChatItem } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { traeDialect } from './trae-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame })
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))
const session = read('trae-session')
const question = read('trae-question')
const plan = read('trae-plan')
const resumed = read('trae-resume')
const unsigned = read('trae-auth')
const options: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)
const replay = (records: z.infer<typeof Record>[], extra: Partial<ChatStageOptions> = {}) => {
  const driver = new AcpDriver(traeDialect, 'stage', { ...options, ...extra })
  records.forEach((record) => driver.apply(record))
  return driver
}
// The driver at the point a recording opened its session, to drive it by hand from there.
function opened(records: z.infer<typeof Record>[], extra: Partial<ChatStageOptions> = {}) {
  const driver = new AcpDriver(traeDialect, 'stage', { ...options, ...extra })
  const ready = records.findIndex((record) => record.dir === 'in' && record.frame.id === 'trae-session')
  records.slice(0, ready + 1).forEach((record) => driver.apply(record))
  return driver
}
const receive = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'in', at: 100, frame })
const send = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'out', at: 99, frame })

describe('TRAE CLI ACP', () => {
  it('offers only skills with the native inline hint and sends their text verbatim', () => {
    const driver = opened(session)
    receive(driver, { method: 'session/update', params: { sessionId: driver.providerSessionId(), update: {
      sessionUpdate: 'available_commands_update', availableCommands: [
        { name: 'inspect', description: 'Review code', input: { hint: 'optional skill instructions' } },
        { name: 'compact', description: 'Compact context' }
      ]
    } } })
    expect(items(driver, 'state').at(-1)?.commands).toMatchObject([{ kind: 'skill', inline: true }, { kind: 'command' }])
    const text = '帮我使用 $inspect 请检查'
    expect(driver.send(text).wire).toMatchObject({ params: { prompt: [{ text }] } })
  })

  it('opens a session, says it takes forms, and maps its four modes', () => {
    expect(session[0]!.frame).toMatchObject({ method: 'initialize', params: { clientCapabilities: { elicitation: { form: {} } } } })
    const driver = opened(session)
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'acceptEdits', permissionModes: ['acceptEdits', 'plan', 'auto', 'bypass'] })
    expect(driver.setOption('permissionMode', 'auto')).toMatchObject([{ method: 'session/set_config_option', params: { configId: 'mode', value: 'auto' } }])
    expect(() => driver.setOption('permissionMode', 'ask')).toThrow()
    expect(opened(session, { allowBypass: true }).setOption('permissionMode', 'bypass')).toMatchObject([{ params: { value: 'bypass_permissions' } }])
  })

  it('replays an approved and a refused command, sending the option the user picked', () => {
    const driver = replay(session)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'user')).toHaveLength(2)
    // The command's card shows what it printed, not the approval's words, and how it exited.
    expect(items(driver, 'tool')).toMatchObject([
      { name: 'commandExecution', status: 'done', input: 'printf antumi-trae-smoke > /outside/outside.txt', output: null, execution: { status: 'completed', exitCode: 0 } },
      { name: 'commandExecution', status: 'failed', output: null }
    ])
    // The approval says the agent's reason, not its app-server's bookkeeping around the command.
    expect(items(driver, 'approval')).toMatchObject([
      { title: 'printf antumi-trae-smoke > /outside/outside.txt', detail: 'antumi smoke command', resolution: 'allowed', choices: [{ id: 'approved', decision: 'allow' }, { id: 'approved-execpolicy-amendment', decision: 'allowForSession' }, { id: 'abort', decision: 'deny' }] },
      { resolution: 'denied', chosen: 'abort' }
    ])
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed', 'interrupted'])
    expect(items(driver, 'state').at(-1)?.context).toEqual({ used: 15, window: 258400 })
  })

  it('shows what a command printed and its exit code, which TRAE reports in rawOutput', () => {
    const driver = opened(session)
    send(driver, driver.send('run').logged)
    const update = (body: object) => receive(driver, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: '00000000-0000-7000-8000-000000000001', update: body } })
    update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'printf hi', kind: 'execute', status: 'in_progress', rawInput: { command: 'printf hi', cwd: '/work' } })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi' } }], rawOutput: { exit_code: 0, aggregated_output: 'hi', formatted_output: 'hi', stdout: 'hi', stderr: '' } })
    update({ sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'exit 3', kind: 'execute', status: 'in_progress', rawInput: { command: 'exit 3', cwd: '/work' } })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'failed', content: null, rawOutput: { exit_code: 3, aggregated_output: '', formatted_output: '', stdout: '', stderr: '' } })
    expect(items(driver, 'tool')).toMatchObject([
      { input: 'printf hi', output: 'hi', execution: { status: 'completed', exitCode: 0 } },
      { input: 'exit 3', output: null, execution: { status: 'failed', exitCode: 3 } }
    ])
  })

  it('asks a form question with its choices, leaves out the free-text field, and answers with the label picked', () => {
    const driver = replay(question)
    expect(driver.failure()).toBeNull()
    const asked = items(driver, 'question')[0]!
    expect(asked).toMatchObject({ resolution: 'answered', answers: { question_0: ['Blue'] }, questions: [{ id: 'question_0', header: 'Color', question: 'Which color?', multiSelect: false, options: [{ id: 'Red', label: 'Red' }, { id: 'Blue', label: 'Blue' }] }] })
    expect(question.find((record) => record.dir === 'out' && record.frame.id === question.find((one) => one.frame.method === 'elicitation/create')?.frame.id)?.frame.result).toEqual({ action: 'accept', content: { question_0: 'Blue' } })
    expect(items(driver, 'tool')).toMatchObject([{ name: 'AskUserQuestion', status: 'done' }])
  })

  it('refuses an answer the form did not offer, and declines or cancels as ACP says to', () => {
    const driver = opened(question)
    send(driver, driver.send('ask').logged)
    receive(driver, { jsonrpc: '2.0', id: 'q1', method: 'elicitation/create', params: { mode: 'form', sessionId: '00000000-0000-7000-8000-000000000001', message: 'Which color?', requestedSchema: { type: 'object', properties: { question_0: { type: 'string', title: 'Color', oneOf: [{ const: 'Red', title: 'Red' }, { const: 'Blue', title: 'Blue' }] }, question_0_custom: { type: 'string', title: 'Other' } } } } })
    const asked = items(driver, 'question')[0]!
    expect(asked.questions.map((one) => one.id)).toEqual(['question_0'])
    expect(() => driver.respond(asked.requestId, { decision: 'allow', answers: { question_0: ['Green'] } })).toThrow()
    expect(driver.respond(asked.requestId, { decision: 'deny' })).toEqual([{ jsonrpc: '2.0', id: 'q1', result: { action: 'decline' } }])
    expect(driver.interrupt()).toContainEqual({ jsonrpc: '2.0', id: 'q1', result: { action: 'cancel' } })
  })

  it('shows the plan review with the plan, runs it in Workspace Edit, and keeps the mode it lands in', () => {
    const driver = replay(plan)
    expect(driver.failure()).toBeNull()
    const review = items(driver, 'approval')[0]!
    expect(isPlanApproval(review)).toBe(true)
    expect(review).toMatchObject({ detail: expect.stringContaining('# Smoke plan'), runModes: ['acceptEdits'], resolution: 'allowed', mode: 'acceptEdits' })
    expect(plan.filter((record) => record.dir === 'out' && record.frame.method === 'session/set_config_option').map((record) => z.looseObject({ value: z.string() }).parse(record.frame.params).value)).toEqual(['plan', 'default'])
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('acceptEdits')
    expect(items(driver, 'tool')).toMatchObject([{ name: 'ExitPlanMode', status: 'done' }])
    expect(items(driver, 'assistant').at(-1)?.text).toContain('implementing the approved plan')
  })

  it('takes leaving Plan with no plan written as the plan\'s review, so the turn does not wait unanswered', () => {
    const driver = opened(plan)
    send(driver, driver.send('In one sentence: what does HTTP 404 mean?').logged)
    receive(driver, { jsonrpc: '2.0', id: 'x1', method: 'session/request_permission', params: {
      sessionId: '00000000-0000-7000-8000-000000000001',
      toolCall: { toolCallId: 'call_x', status: 'pending', title: 'Start implementing', rawInput: { target_mode: 'default', allowed_prompts: [] } },
      options: [{ optionId: 'approved', name: 'Yes', kind: 'allow_once' }, { optionId: 'abort', name: 'No', kind: 'reject_once' }]
    } })
    const review = items(driver, 'approval')[0]!
    expect(isPlanApproval(review)).toBe(true)
    expect(review).toMatchObject({ runModes: ['acceptEdits'], resolution: null })
    const answered = driver.respond(review.requestId, { decision: 'allow', mode: 'acceptEdits' })
    expect(answered[0]).toEqual({ jsonrpc: '2.0', id: 'x1', result: { outcome: { outcome: 'selected', optionId: 'approved' } } })
    expect(answered[1]).toMatchObject({ method: 'session/set_config_option', params: { configId: 'mode', value: 'default' } })
    // A plan-only stage keeps planning: it may only turn the request down.
    // The same recording, opened in a stage that only plans: the driver puts it in Plan first.
    const planOnly = new AcpDriver(traeDialect, 'stage', { ...options, planOnly: true })
    const reply = (id: string) => plan.find((record) => record.dir === 'in' && record.frame.id === id)!.frame
    const due = () => planOnly.due().map((frame) => { send(planOnly, frame); return Frame.parse(frame) })
    due()
    receive(planOnly, reply('trae-init'))
    due()
    receive(planOnly, reply('trae-session'))
    for (const frame of due()) if (frame.method === 'session/set_config_option') receive(planOnly, { jsonrpc: '2.0', id: frame.id, result: reply('trae-config-3').result })
    send(planOnly, planOnly.send('again').logged)
    receive(planOnly, { jsonrpc: '2.0', id: 'x2', method: 'session/request_permission', params: {
      sessionId: '00000000-0000-7000-8000-000000000001',
      toolCall: { toolCallId: 'call_y', status: 'pending', title: 'Start implementing', rawInput: { target_mode: 'default', allowed_prompts: [] } },
      options: [{ optionId: 'approved', name: 'Yes', kind: 'allow_once' }, { optionId: 'abort', name: 'No', kind: 'reject_once' }]
    } })
    const held = items(planOnly, 'approval')[0]!
    expect(() => planOnly.respond(held.requestId, { decision: 'allow' })).toThrow()
    // Turned down, as any plan in a plan-only stage is: its turn ends there, still in Plan.
    expect(planOnly.respond(held.requestId, { decision: 'deny' })).toEqual([{ jsonrpc: '2.0', id: 'x2', result: { outcome: { outcome: 'cancelled' } } }])
  })

  it('restores a session without replaying its history into the chat', () => {
    const driver = replay(resumed, { resume: '00000000-0000-7000-8000-000000000001' })
    expect(resumed.find((record) => record.dir === 'out' && record.frame.id === 'trae-session')?.frame.method).toBe('session/load')
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'user').map((one) => one.text)).toEqual(['second turn after resume'])
    expect(items(driver, 'tool')).toEqual([])
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed'])
  })

  it('says to sign in when TRAE refuses the session', () => {
    expect(replay(unsigned).failure()).toBe('TRAE CLI 未登录，请先在终端里登录后重试')
  })
  // A turn the account's allowance stopped ends as a usage limit, which core can wait out or move off
  // to another account; a rate limit or a billing switch is an ordinary failed turn.
  it('ends a turn stopped by the account’s quota as a usage limit, and any other failure as a plain one', () => {
    const stop = (message: string) => {
      const driver = opened(session)
      const prompt = driver.send('go')
      send(driver, prompt.logged)
      receive(driver, { jsonrpc: '2.0', id: (prompt.logged as { id: string }).id, error: { code: -32603, message } })
      return driver
    }
    const spent = stop('You have exceeded your usage quota for this period. Learn more about usage limits and available options: https://example.com')
    expect(items(spent, 'turn').at(-1)).toMatchObject({ state: 'failed' })
    expect(items(spent, 'usageLimit')).toMatchObject([{ status: 'waiting', resetsAt: null, message: expect.stringContaining('usage quota') }])
    for (const message of ['Too many requests were sent in a short period. Please retry later.', 'Pay-as-you-go billing is not enabled for your organization. Contact your administrator to enable it, then try again.']) {
      const failed = stop(message)
      expect(items(failed, 'turn').at(-1)).toMatchObject({ state: 'failed' })
      expect(items(failed, 'usageLimit')).toHaveLength(0)
    }
  })

  // TRAE can answer a failed prompt with a bare "Internal error" and put the cause in its data.
  it('keeps the detail of an Internal error, and takes a spent quota in its data as a usage limit', () => {
    const stop = (data: unknown) => {
      const driver = opened(session)
      const prompt = driver.send('go')
      send(driver, prompt.logged)
      receive(driver, { jsonrpc: '2.0', id: (prompt.logged as { id: string }).id, error: { code: -32603, message: 'Internal error', data } })
      return driver
    }
    const detailed = stop({ details: 'upstream model returned 502' })
    expect(items(detailed, 'turn').at(-1)).toMatchObject({ state: 'failed', error: 'Internal error：upstream model returned 502' })
    expect(items(detailed, 'usageLimit')).toHaveLength(0)
    const spent = stop({ trae_error_info: 'usageLimitExceeded' })
    expect(items(spent, 'turn').at(-1)).toMatchObject({ state: 'failed', error: 'Internal error（usageLimitExceeded）' })
    expect(items(spent, 'usageLimit')).toMatchObject([{ status: 'waiting', resetsAt: null }])
    expect(items(stop(undefined), 'turn').at(-1)).toMatchObject({ state: 'failed', error: 'Internal error' })
  })
})
