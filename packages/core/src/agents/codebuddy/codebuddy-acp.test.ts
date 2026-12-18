import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isPlanApproval, type ChatItem } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { codebuddyDialect } from './codebuddy-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame })
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))
const recording = read('codebuddy-session.jsonl')
const planRecording = read('codebuddy-plan.jsonl')
const resumedRecording = read('codebuddy-resume.jsonl')
const subagentRecording = read('codebuddy-subagent.jsonl')
const answerTo = (records: typeof recording, id: string) => records.find((record) => record.dir === 'in' && record.frame.id === id)!.frame
const init = answerTo(recording, 'codebuddy-init').result
const openedResult = answerTo(recording, 'codebuddy-session').result
const options: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const receive = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'in', at: 10, frame })
const send = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'out', at: 5, frame })
const due = (driver: AcpDriver) => { const frames = driver.due(); frames.forEach((frame) => send(driver, frame)); return frames.map((frame) => Frame.parse(frame)) }
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)
const replayed = (records: typeof recording, extra: Partial<ChatStageOptions> = {}) => {
  const driver = new AcpDriver(codebuddyDialect, 'stage', { ...options, ...extra })
  records.forEach((record) => driver.apply(record))
  return driver
}
function opened(extra: Partial<ChatStageOptions> = {}) {
  const driver = new AcpDriver(codebuddyDialect, 'stage', { ...options, ...extra })
  due(driver)
  receive(driver, { id: 'codebuddy-init', result: init })
  due(driver)
  receive(driver, { id: 'codebuddy-session', result: openedResult })
  return driver
}
const planOptions = [{ kind: 'allow_always', name: 'Always Allow', optionId: 'allow_always' }, { kind: 'allow_once', name: 'Allow', optionId: 'allow' }, { kind: 'reject_once', name: 'Reject', optionId: 'reject' }, { kind: 'reject_once', name: 'Exit plan mode', optionId: 'reject_and_exit_plan' }]

describe('CodeBuddy Code ACP', () => {
  it('opens its session past the switch it lists as a boolean option, with its seven modes and the configured model', () => {
    const driver = opened()
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypass', 'fullAccess'], model: 'custom-local:smoke' })
    expect(driver.setOption('permissionMode', 'auto')).toMatchObject([{ method: 'session/set_config_option', params: { sessionId: 'provider-session', configId: 'mode', value: 'auto' } }])
    expect(opened({ allowBypass: true }).setOption('permissionMode', 'bypass')).toMatchObject([{ params: { value: 'bypassPermissions' } }])
    expect(() => driver.setOption('permissionMode', 'readOnly')).toThrow()
  })

  it.each(['dontAsk', 'fullAccess'])('starts in the selected native mode %s and remembers the acknowledged mode', (permissionMode) => {
    const driver = opened({ preferred: { permissionMode } })
    const [change] = due(driver)
    expect(change).toMatchObject({ method: 'session/set_config_option', params: { configId: 'mode', value: permissionMode } })
    receive(driver, { id: change?.id, result: {} })
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe(permissionMode)
  })

  it('only offers Full Access where the stage has no access restrictions', () => {
    const driver = opened({ references: ['/reference'] })
    expect(items(driver, 'state').at(-1)?.permissionModes).not.toContain('fullAccess')
    expect(() => driver.setOption('permissionMode', 'fullAccess')).toThrow('无法使用 Full Access')
    expect(driver.setOption('permissionMode', 'dontAsk')).toMatchObject([{ params: { value: 'dontAsk' } }])
  })

  it('reports Full Access after the ACP server acknowledges an explicit switch', () => {
    const driver = opened()
    const [change] = driver.setOption('permissionMode', 'fullAccess').map((frame) => Frame.parse(frame))
    expect(change?.params).toMatchObject({ configId: 'mode', value: 'fullAccess' })
    send(driver, change)
    receive(driver, { id: change?.id, result: {} })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('fullAccess')
  })

  it('does not adopt Full Access from an ACP session without an explicit selection', () => {
    const result = z.looseObject({ configOptions: z.array(z.looseObject({ id: z.string() })) }).parse(openedResult)
    const driver = new AcpDriver(codebuddyDialect, 'stage', options)
    due(driver)
    receive(driver, { id: 'codebuddy-init', result: init })
    due(driver)
    receive(driver, { id: 'codebuddy-session', result: {
      ...result, configOptions: result.configOptions.map((entry) => entry.id === 'mode' ? { ...entry, currentValue: 'fullAccess' } : entry)
    } })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBeNull()
    const [change] = due(driver)
    expect(change).toMatchObject({ params: { configId: 'mode', value: 'default' } })
    receive(driver, { id: change?.id, result: {} })
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('ask')
  })

  it('replays a recorded session: a reply, an approved command and an approved Antumi MCP call', () => {
    const driver = replayed(recording)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'user').map((item) => item.text)).toEqual(['say hi', 'RUN-BASH please', 'RUN-MCP please'])
    expect(items(driver, 'assistant').map((item) => item.text)).toEqual(['CodeBuddy ACP smoke OK', expect.stringContaining('antumi-codebuddy-smoke'), 'done: echo:hi'])
    expect(items(driver, 'tool')).toMatchObject([
      { name: 'commandExecution', title: 'printf antumi-codebuddy-smoke', status: 'done', output: expect.stringContaining('Stdout: antumi-codebuddy-smoke') },
      { name: 'antumi.echo', status: 'done', output: 'echo:hi' }
    ])
    // Its permission requests carry no title: the call they belong to names them.
    expect(items(driver, 'approval')).toMatchObject([{ tool: 'commandExecution', title: 'printf antumi-codebuddy-smoke', resolution: 'allowed' }, { tool: 'antumi.echo', title: 'mcp__antumi__echo', resolution: 'allowed' }])
    expect(items(driver, 'turn').map((turn) => turn.state)).toEqual(['completed', 'completed', 'completed'])
  })

  it('reviews the plan from the file it wrote, and puts the session back in Antumi’s mode along with the approval', () => {
    const driver = replayed(planRecording)
    expect(driver.failure()).toBeNull()
    const plan = items(driver, 'approval')[0]!
    expect(isPlanApproval(plan)).toBe(true)
    expect(plan).toMatchObject({ tool: 'ExitPlanMode', detail: '# Plan\n\n1. Create notes.txt\n2. Write a line\n', runModes: ['ask'], resolution: 'allowed' })
    expect(planRecording.filter((record) => record.dir === 'out' && record.frame.method === 'session/set_config_option').map((record) => record.frame.params)).toMatchObject([{ value: 'plan' }, { value: 'default' }])
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('ask')
  })

  it('answers a plan approval with the mode switch CodeBuddy would otherwise make unannounced, and nothing more for a rejection', () => {
    const driver = opened()
    send(driver, driver.send('plan it').logged)
    const toolCall = { toolCallId: 'exit', rawInput: {}, _meta: { 'codebuddy.ai/toolName': 'ExitPlanMode', 'codebuddy.ai/planFilePath': '/home/.codebuddy/plans/p.md' } }
    receive(driver, { jsonrpc: '2.0', id: 7, method: 'session/request_permission', params: { sessionId: 'provider-session', toolCall, options: planOptions } })
    const plan = items(driver, 'approval')[0]!
    expect(plan).toMatchObject({ detail: '计划文件：/home/.codebuddy/plans/p.md', runModes: ['ask'] })
    expect(driver.respond(plan.requestId, { decision: 'allow' })).toEqual([
      { jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'allow' } } },
      { jsonrpc: '2.0', id: 'codebuddy-plan-run-number%3A7', method: 'session/set_config_option', params: { sessionId: 'provider-session', configId: 'mode', value: 'default' } }
    ])
    expect(driver.respond(plan.requestId, { decision: 'deny' })).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'cancelled' } } }])
  })

  it('keeps a subagent’s steps, which run in the parent’s session, on its Task card rather than in the chat', () => {
    const driver = replayed(subagentRecording)
    expect(driver.failure()).toBeNull()
    // Its one command, announced twice, counts once; its words are the card's report, not a reply.
    expect(items(driver, 'tool')).toMatchObject([{
      name: 'Task', title: 'Print the marker', status: 'done', metrics: { tools: 1 },
      input: expect.stringContaining('RUN-BASH now and report'), output: expect.stringContaining('done: Stdout: antumi-codebuddy-smoke')
    }])
    expect(items(driver, 'assistant').map((item) => item.text)).toEqual([expect.stringMatching(/^done: done: /)])
    // Its permission request names neither the call nor its tool: the subagent's call announced them.
    expect(items(driver, 'approval')).toMatchObject([{ tool: 'commandExecution', title: 'printf antumi-codebuddy-smoke', detail: expect.stringContaining('子 Agent 的请求：'), resolution: 'allowed' }])
  })

  it('resumes through session/load without repeating the history it replays', () => {
    const driver = replayed(resumedRecording, { resume: 'provider-session' })
    expect(driver.failure()).toBeNull()
    expect(resumedRecording.find((record) => record.dir === 'out' && record.frame.method === 'session/load')?.frame.params).toMatchObject({ sessionId: 'provider-session', cwd: '/work' })
    expect(items(driver, 'user').map((item) => item.text)).toEqual(['say hi again'])
    expect(items(driver, 'assistant').map((item) => item.text)).toEqual(['CodeBuddy ACP smoke OK'])
    expect(items(driver, 'tool')).toEqual([])
  })

  it('refuses a prompt longer than the line its ACP reads, which would stall the process, before it goes', () => {
    const driver = opened()
    const image = (bytes: number) => ({ id: `${'a'.repeat(64)}.png`, width: 4, height: 3, mime: 'image/png' as const, path: '/store/a.png', read: () => new Uint8Array(bytes) })
    // Four of Antumi's largest images come to about 22 MB in base64; seven pass 32 MiB.
    expect(driver.send('look', Array.from({ length: 4 }, () => image(4 * 1024 * 1024))).wire).toMatchObject({ method: 'session/prompt' })
    expect(() => driver.send('look', Array.from({ length: 7 }, () => image(4 * 1024 * 1024)))).toThrow(expect.objectContaining({ reason: 'chat-prompt-too-large', message: expect.stringContaining('最多接收 32 MB') }))
  })

  it('says to sign in when the CLI is signed out', () => {
    const driver = new AcpDriver(codebuddyDialect, 'stage', options)
    due(driver)
    receive(driver, { id: 'codebuddy-init', result: init })
    due(driver)
    receive(driver, { id: 'codebuddy-session', error: { code: -32000, message: 'Authentication required', data: { category: 'auth' } } })
    expect(driver.ready()).toBe(false)
    expect(driver.failure()).toBe('CodeBuddy 未登录，请先在终端里登录后重试')
  })
  it('puts a message into the running turn with session/steer, and keeps one it refused for after the turn', () => {
    const driver = opened()
    expect(driver.canSteer()).toBe(false)
    send(driver, driver.send('do the work').logged)
    expect(driver.canSteer()).toBe(true)
    expect(items(driver, 'state').at(-1)?.steerable).toBe(true)
    const steer = Frame.parse(driver.steer('also mind the tests').wire)
    expect(steer).toMatchObject({ id: 'codebuddy-steer-1', method: 'session/steer', params: { sessionId: 'provider-session', contentBlocks: [{ type: 'text', text: 'also mind the tests' }] } })
    driver.apply({ dir: 'out', at: 6, frame: steer, ref: 'mind-tests' })
    expect(items(driver, 'user').map((item) => item.text)).toEqual(['do the work'])
    receive(driver, { id: 'codebuddy-steer-1', result: { steered: true, ownerRequestId: 'r1' } })
    expect(items(driver, 'user').at(-1)).toMatchObject({ id: 'u:mind-tests', text: 'also mind the tests', steer: true })

    const late = Frame.parse(driver.steer('one more').logged)
    driver.apply({ dir: 'out', at: 7, frame: late, ref: 'one-more' })
    receive(driver, { id: late.id, result: { steered: false, reason: 'idle' } })
    expect(items(driver, 'user').map((item) => item.text)).not.toContain('one more')
    expect(driver.items.list().filter((item) => item.kind === 'notice').at(-1)).toMatchObject({ text: expect.stringContaining('已排到回合结束后发送') })
    expect(items(driver, 'state').at(-1)?.queue).toMatchObject([{ ref: 'one-more', text: 'one more' }])
  })

  it('drops a message meant for the running turn alone that CodeBuddy refused, and stops offering it where the method is unknown', () => {
    const driver = opened()
    send(driver, driver.send('do the work').logged)
    const strict = Frame.parse(driver.steer('only now').logged)
    driver.apply({ dir: 'out', at: 6, frame: strict, ref: 'only-now', strict: true })
    receive(driver, { id: strict.id, result: { steered: false, reason: 'stale' } })
    expect(driver.items.get('steer-refused:only-now')).toMatchObject({ kind: 'notice', text: expect.stringContaining('这一轮刚好结束了') })
    expect(items(driver, 'state').at(-1)?.queue).toEqual([])

    const old = Frame.parse(driver.steer('try').logged)
    driver.apply({ dir: 'out', at: 7, frame: old, ref: 'try' })
    receive(driver, { id: old.id, error: { code: -32601, message: 'Method not found' } })
    expect(driver.canSteer()).toBe(false)
    expect(() => driver.steer('again')).toThrow()
  })
  it('takes its session back to just before a message with its rollback, named by the userMessageId its prompt answer gave', () => {
    const driver = opened()
    const prompt = Frame.parse(driver.send('first try').logged)
    driver.apply({ dir: 'out', at: 5, frame: prompt, ref: 'r1' })
    receive(driver, { id: prompt.id, result: { stopReason: 'end_turn', userMessageId: 'um-1' } })
    expect(driver.rewindTarget('r1')).toBe('um-1')
    const { frame, sends } = driver.rewindTo('um-1', 'second try', false)
    expect(sends).toBe(false)
    expect(Frame.parse(frame)).toMatchObject({ method: '_codebuddy.ai/session/rollback', params: { sessionId: 'provider-session', targetMessageId: 'um-1', files: false, reason: 'resend_edit' } })
    send(driver, frame)
    expect(driver.rewound(frame)).toBe('pending')
    receive(driver, { id: Frame.parse(frame).id, result: { applied: true, actualForkPointId: 'fp' } })
    expect(driver.rewound(frame)).toBeNull()

    const failed = driver.rewindTo('um-1', 'x', true).frame
    send(driver, failed)
    receive(driver, { id: Frame.parse(failed).id, error: { code: -32010, message: 'File backup metadata is unavailable' } })
    expect(driver.rewound(failed)).toBe('File backup metadata is unavailable')
  })

  it('reads per-model _meta.effortOptions for non-default models while keeping live thought_level for the active model', () => {
    const driver = new AcpDriver(codebuddyDialect, 'stage', options)
    due(driver)
    receive(driver, { id: 'codebuddy-init', result: init })
    due(driver)
    receive(driver, {
      id: 'codebuddy-session',
      result: {
        sessionId: 'provider-session',
        models: {
          currentModelId: 'default-model',
          availableModels: [
            { modelId: 'default-model', name: 'Default', _meta: { effortOptions: [{ value: 'high', name: 'High' }] } },
            { modelId: 'reasoning-model', name: 'Reasoning', _meta: { effortOptions: [{ value: 'low', name: 'Low' }, { value: 'xhigh', name: 'X-High' }] } },
            { modelId: 'plain-model', name: 'Plain', _meta: { effortOptions: 'not-an-array' } },
            { modelId: 'no-meta-model', name: 'No Meta' }
          ]
        },
        configOptions: [
          {
            type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'default-model',
            options: [
              { value: 'default-model', name: 'Default' },
              { value: 'reasoning-model', name: 'Reasoning' },
              { value: 'plain-model', name: 'Plain' },
              { value: 'no-meta-model', name: 'No Meta' }
            ]
          },
          {
            type: 'select', id: 'thought_level', name: 'Deep Thinking', category: 'thought_level', currentValue: 'enabled',
            options: [{ value: 'high', name: 'High' }, { value: 'enabled', name: 'On (default)' }]
          }
        ]
      }
    })
    expect(items(driver, 'state').at(-1)?.models.map((model) => [model.id, model.efforts])).toEqual([
      ['default-model', ['high', 'enabled']],
      ['reasoning-model', ['low', 'xhigh']],
      ['plain-model', []],
      ['no-meta-model', []]
    ])
  })
})
