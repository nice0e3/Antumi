import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'
import type { ChatDriver, ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { kiro } from './kiro-adapter'
import { createKiroDialect, kiroContextUsage, kiroDialect, kiroModelMeta, kiroUsageLimit } from './kiro-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional(), error: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame })
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))

const session = read('kiro-session')
const resumed = read('kiro-resume')
const lost = read('kiro-session-lost')

const OPTIONS: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const items = <K extends ChatItem['kind']>(driver: Pick<ChatDriver, 'items'>, kind: K) =>
  driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

const replay = (records: z.infer<typeof Record>[], extra: Partial<ChatStageOptions> = {}, dialect = kiroDialect) => {
  const driver = new AcpDriver(dialect, 'stage', { ...OPTIONS, ...extra })
  records.forEach((record) => driver.apply(record))
  return driver
}

describe('Kiro CLI ACP v3', () => {
  it('opens a session via autopilot config option, defaults new stages to Supervised (ask), reads credit multipliers and context usage', () => {
    const driver = kiro.createDriver('stage', { ...OPTIONS, extraDirs: ['/work/extra'] })
    const initFrames = driver.due()
    expect(initFrames[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: { elicitation: { form: {} } } } })
    driver.apply({ dir: 'out', at: 1000, frame: initFrames[0] })
    driver.apply(session[1]!)

    // additionalDirectories is sent even though Kiro's initialize omits sessionCapabilities.additionalDirectories.
    const openFrames = driver.due()
    expect(openFrames[0]).toMatchObject({
      method: 'session/new',
      params: { cwd: '/work', additionalDirectories: ['/work/extra'] }
    })
    driver.apply({ dir: 'out', at: 1200, frame: openFrames[0] })
    driver.apply(session[3]!)

    // Kiro opens new sessions with autopilot=on; kiro.createDriver defaults preferred.permissionMode to ask (off).
    const initialSwitch = driver.due()
    expect(initialSwitch).toMatchObject([{
      method: 'session/set_config_option',
      params: { sessionId: 'sess_00000000-0000-7000-8000-000000000001', configId: 'autopilot', value: 'off' }
    }])
    driver.apply({ dir: 'out', at: 1400, frame: initialSwitch[0] })
    driver.apply(session[5]!)
    driver.apply(session[6]!)
    driver.apply(session[7]!)

    expect(driver.ready()).toBe(true)
    expect(driver.failure()).toBeNull()
    const state = items(driver, 'state').at(-1)
    expect(state).toMatchObject({
      permissionMode: 'ask',
      permissionModes: ['acceptEdits', 'ask'],
      model: 'auto',
      context: { used: 9054, window: null }
    })
    expect(state?.models.find((m) => m.id === 'claude-sonnet-4.5')).toMatchObject({ costRate: 'x1.3' })
    expect(state?.models.find((m) => m.id === 'qwen3-coder-next')).toMatchObject({ costRate: 'x0.05' })
    expect(state?.commands).toEqual([expect.objectContaining({ name: 'general-task-execution' })])

    expect(driver.setOption('permissionMode', 'acceptEdits')).toMatchObject([{
      method: 'session/set_config_option',
      params: { sessionId: 'sess_00000000-0000-7000-8000-000000000001', configId: 'autopilot', value: 'on' }
    }])
    expect(() => driver.setOption('permissionMode', 'bypass')).toThrow()
    expect(() => driver.setOption('permissionMode', 'plan')).toThrow()
  })

  it('restores an existing session with strict requireExisting metadata', () => {
    const driver = kiro.createDriver('stage', { ...OPTIONS, resume: 'sess_00000000-0000-7000-8000-000000000001' })
    const [init] = driver.due()
    driver.apply({ dir: 'out', at: 1000, frame: init })
    driver.apply(resumed[1]!)
    const [load] = driver.due()
    expect(load).toMatchObject({
      method: 'session/load',
      params: {
        sessionId: 'sess_00000000-0000-7000-8000-000000000001',
        cwd: '/work',
        _meta: { kiro: { requireExisting: true } }
      }
    })
    driver.apply({ dir: 'out', at: 1200, frame: load })
    resumed.slice(3).forEach((record) => driver.apply(record))

    expect(driver.ready()).toBe(true)
    expect(driver.providerSessionId()).toBe('sess_00000000-0000-7000-8000-000000000001')
    expect(items(driver, 'state').at(-1)).toMatchObject({
      permissionMode: 'ask',
      model: 'auto',
      context: { used: 9054, window: null }
    })
  })

  it('retains saved model preference across session/load when model config arrives via config_option_update', () => {
    const driver = kiro.createDriver('stage', {
      ...OPTIONS,
      resume: 'sess_00000000-0000-7000-8000-000000000001',
      preferred: { permissionMode: 'ask', model: 'claude-haiku-4.5' }
    })
    const [init] = driver.due()
    driver.apply({ dir: 'out', at: 1000, frame: init })
    driver.apply(resumed[1]!)
    const [load] = driver.due()
    driver.apply({ dir: 'out', at: 1200, frame: load })
    // session/load response arrives without model configOptions yet -> stage stays unready so
    // the first queued message waits for the saved model rather than firing early on `auto`.
    driver.apply(resumed[3]!)
    expect(driver.ready()).toBe(false)
    expect(items(driver, 'notice')).toEqual([])
    expect(driver.due()).toEqual([])
    // config_option_update delivers model catalog -> saved model is applied automatically.
    driver.apply(resumed[4]!)
    const [setModel] = driver.due()
    expect(setModel).toMatchObject({
      method: 'session/set_config_option',
      params: { sessionId: 'sess_00000000-0000-7000-8000-000000000001', configId: 'model', value: 'claude-haiku-4.5' }
    })
    driver.apply({ dir: 'out', at: 1500, frame: setModel })
    expect(driver.ready()).toBe(false)
    driver.apply({
      dir: 'in',
      at: 1600,
      frame: {
        jsonrpc: '2.0',
        id: 'kiro-initial-model',
        result: {
          configOptions: [{
            id: 'model',
            name: 'Model',
            category: 'model',
            currentValue: 'claude-haiku-4.5',
            options: [
              { value: 'auto', name: 'auto', _meta: { kiro: { rateMultiplier: 1 } } },
              { value: 'claude-haiku-4.5', name: 'claude-haiku-4.5', _meta: { kiro: { rateMultiplier: 0.4 } } }
            ]
          }]
        }
      }
    })
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)?.model).toBe('claude-haiku-4.5')
  })

  it('marks -32000 missing-session load errors as sessionLost instead of signed out', () => {
    const driver = replay(lost, { resume: 'sess_00000000-0000-7000-8000-000000000099' })
    expect(driver.ready()).toBe(false)
    expect(driver.sessionLost()).toBe(true)
    expect(driver.failure()).toContain("Session 'sess_00000000-0000-7000-8000-000000000099' not found")
    expect(driver.failure()).not.toContain('未登录')
  })

  it('locks read-only stages to Supervised (autopilot=off) and automatically denies file writes', () => {
    const driver = kiro.createDriver('stage', { ...OPTIONS, readOnly: true, preferred: { permissionMode: 'acceptEdits' } })
    const [init] = driver.due()
    driver.apply({ dir: 'out', at: 1000, frame: init })
    driver.apply(session[1]!)
    const [open] = driver.due()
    driver.apply({ dir: 'out', at: 1200, frame: open })
    driver.apply(session[3]!)

    // Even though preferred was acceptEdits, readOnly forces autopilot=off.
    const [lock] = driver.due()
    expect(lock).toMatchObject({
      method: 'session/set_config_option',
      params: { configId: 'autopilot', value: 'off' }
    })
    driver.apply({ dir: 'out', at: 1400, frame: lock })
    driver.apply(session[5]!)
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)?.permissionModes).toEqual(['ask'])

    driver.apply({ dir: 'out', at: 1600, frame: driver.send('review src/index.ts').logged })
    driver.apply({
      dir: 'in',
      at: 1700,
      frame: {
        jsonrpc: '2.0',
        id: 7,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess_00000000-0000-7000-8000-000000000001',
          toolCall: { toolCallId: 'w1', title: 'Write src/index.ts', kind: 'edit', rawInput: { path: '/work/src/index.ts' } },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
          ]
        }
      }
    })
    const [denyWrite] = driver.due()
    expect(denyWrite).toEqual({ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'reject' } } })
    driver.apply({ dir: 'out', at: 1750, frame: denyWrite })
    expect(items(driver, 'approval')[0]).toMatchObject({ resolution: 'denied', detail: expect.stringContaining('只读模式') })

    // Mutating shell commands are also auto-denied on read-only stages.
    driver.apply({
      dir: 'in',
      at: 1800,
      frame: {
        jsonrpc: '2.0',
        id: 8,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess_00000000-0000-7000-8000-000000000001',
          toolCall: { toolCallId: 'sh1', title: 'python', kind: 'execute', rawInput: { command: 'python -c "open(\'x\',\'w\').write(\'1\')"' } },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
          ]
        }
      }
    })
    const [denyShell] = driver.due()
    expect(denyShell).toEqual({ jsonrpc: '2.0', id: 8, result: { outcome: { outcome: 'selected', optionId: 'reject' } } })
    driver.apply({ dir: 'out', at: 1850, frame: denyShell })
    expect(items(driver, 'approval')[1]).toMatchObject({ resolution: 'denied', detail: '只读模式，Antumi 已拒绝执行非只读命令' })

    // Kiro V3 _meta.kiro.consent fs_write and shell requests are auto-denied even without toolCall.kind/rawInput.
    driver.apply({
      dir: 'in',
      at: 1900,
      frame: {
        jsonrpc: '2.0',
        id: 9,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess_00000000-0000-7000-8000-000000000001',
          toolCall: { toolCallId: 'c1', title: 'Write file', status: 'pending' },
          options: [
            { optionId: 'accept', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Deny', kind: 'reject_once' }
          ],
          _meta: { kiro: { consent: { capability: 'fs_write', resource: '/work/src/index.ts' } } }
        }
      }
    })
    const [denyConsentWrite] = driver.due()
    expect(denyConsentWrite).toEqual({ jsonrpc: '2.0', id: 9, result: { outcome: { outcome: 'selected', optionId: 'reject' } } })
    driver.apply({ dir: 'out', at: 1920, frame: denyConsentWrite })
    expect(items(driver, 'approval')[2]).toMatchObject({ resolution: 'denied', title: '/work/src/index.ts', detail: '只读模式，Antumi 已拒绝修改 /work/src/index.ts' })

    driver.apply({
      dir: 'in',
      at: 1940,
      frame: {
        jsonrpc: '2.0',
        id: 10,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess_00000000-0000-7000-8000-000000000001',
          toolCall: { toolCallId: 'c2', title: 'Run build', status: 'pending' },
          options: [
            { optionId: 'accept', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Deny', kind: 'reject_once' }
          ],
          _meta: { kiro: { consent: { capability: 'shell', triggeringResource: 'npm run build' } } }
        }
      }
    })
    const [denyConsentShell] = driver.due()
    expect(denyConsentShell).toEqual({ jsonrpc: '2.0', id: 10, result: { outcome: { outcome: 'selected', optionId: 'reject' } } })
    driver.apply({ dir: 'out', at: 1960, frame: denyConsentShell })
    expect(items(driver, 'approval')[3]).toMatchObject({ resolution: 'denied', title: 'npm run build', detail: '只读模式，Antumi 已拒绝执行非只读命令' })

    // Confirmed read-only commands remain available for normal approval.
    driver.apply({
      dir: 'in',
      at: 1980,
      frame: {
        jsonrpc: '2.0',
        id: 11,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess_00000000-0000-7000-8000-000000000001',
          toolCall: { toolCallId: 'c3', title: 'git status', status: 'pending' },
          options: [
            { optionId: 'accept', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Deny', kind: 'reject_once' }
          ],
          _meta: { kiro: { consent: { capability: 'shell', triggeringResource: 'git status' } } }
        }
      }
    })
    expect(driver.due()).toEqual([])
    expect(items(driver, 'approval')[4]).toMatchObject({ resolution: null, title: 'git status' })
  })

  it('normalizes Kiro MCP tool names (@server/tool, mcp__server__tool, mcp_server_tool) and parses dialect helpers', () => {
    const dialect = createKiroDialect(['antumi', 'echo_srv', 'echo__srv'])
    expect(dialect.toolName?.(undefined, undefined, '@antumi/show_preview')).toBe('antumi.show_preview')
    expect(dialect.toolName?.(undefined, undefined, 'mcp__echo__srv__ping_now')).toBe('echo__srv.ping_now')
    expect(dialect.toolName?.(undefined, undefined, 'mcp_echo_srv_get_status')).toBe('echo_srv.get_status')
    expect(dialect.toolName?.({ serverName: 'docs', toolName: 'search' }, undefined, 'tool')).toBe('docs.search')
    expect(dialect.toolName?.({ toolName: '@echo_srv/ping' }, undefined, undefined)).toBe('echo_srv.ping')
    expect(dialect.toolName?.({}, undefined, 'read_file')).toBeNull()

    expect(kiroModelMeta({ kiro: { rateMultiplier: 1.3, rateUnit: 'Credit' } })).toEqual({ costRate: 'x1.3', contextWindow: null })
    expect(kiroModelMeta({ kiro: { rateMultiplier: 0 } })).toEqual({ costRate: null, contextWindow: null })
    expect(kiroContextUsage({ _meta: { kiro: { kind: 'context_usage', breakdown: { tools: { tokens: 1200 }, yourPrompts: { tokens: 800 } } } } })).toEqual({ used: 2000, window: null })
    expect(kiroContextUsage({ _meta: { kiro: { kind: 'context_usage', breakdown: { tools: { tokens: 0 }, yourPrompts: { tokens: 0 } } } } })).toEqual({ used: 0, window: null })
    expect(kiroContextUsage({ _meta: { kiro: { kind: 'focus_update', status: 'idle' } } })).toBeNull()

    expect(kiroUsageLimit('Monthly credit limit reached for this account')).toEqual({ resetsAt: null })
    expect(kiroUsageLimit('Insufficient credits to continue')).toEqual({ resetsAt: null })
    expect(kiroUsageLimit('TemporarilySuspendedError: Your User ID is temporarily suspended')).toBeNull()
    expect(kiroUsageLimit('429 Too Many Requests')).toBeNull()
  })

  it('passes explicit --agent-engine=v3 on launch and never claims V2-only flags', () => {
    const cmd = kiro.command({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] })
    expect(cmd).toEqual({ command: 'kiro-cli', args: ['acp', '--agent-engine=v3'] })
  })
})
