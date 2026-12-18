import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { agentDescriptor } from '@antumi/protocol'
import { openclaw } from './openclaw-adapter'

const Record = z.object({
  dir: z.enum(['in', 'out']), at: z.number(),
  frame: z.looseObject({ method: z.string().optional(), id: z.string().or(z.number()).optional() })
})
function recording(name: string) {
  return readFileSync(new URL(`./fixtures/openclaw-${name}.jsonl`, import.meta.url), 'utf8')
    .trim().split('\n').map((line) => Record.parse(JSON.parse(line)))
}

const options = {
  cwd: '/work', extraDirs: [], resume: null, preferred: { permissionMode: 'ask' },
  mcp: { command: 'antumi-mcp', args: ['--private'] },
  userMcp: [{ type: 'http' as const, name: 'local', url: 'http://localhost' }]
}
const start = recording('new')
const resumed = recording('resume')

describe('OpenClaw ACP', () => {
  it('leaves routing, authentication and tool policy to the configured Gateway', () => {
    expect(openclaw.command({ providerSessionId: null, resume: false, extraProjects: [], handoffPath: null })).toEqual({
      command: 'openclaw', args: ['acp'], env: { OPENCLAW_HIDE_BANNER: '1', OPENCLAW_SUPPRESS_NOTES: '1' }
    })
    expect(openclaw.session).toEqual({ preassignedId: false, folderBound: true, nativeFork: 'none' })
    expect(agentDescriptor('openclaw').capabilities).toMatchObject({
      bypass: false, readOnly: false, unattended: false, userMcp: false, antumiMcp: false, skills: false, modelProviders: []
    })
    const driver = openclaw.createDriver('stage', options)
    start.slice(0, 2).forEach((entry) => driver.apply(entry))
    expect(driver.due()).toEqual([{ jsonrpc: '2.0', id: 'openclaw-session', method: 'session/new', params: { cwd: '/work', mcpServers: [] } }])
    start.slice(2, 4).forEach((entry) => driver.apply(entry))
    expect(driver.ready()).toBe(true)
    expect(driver.due()).toEqual([])
    expect(driver.items.list().findLast((item) => item.kind === 'state')).toMatchObject({
      permissionMode: null, permissionModes: [], effort: 'adaptive', models: []
    })
    expect(() => driver.setOption('permissionMode', 'bypass')).toThrow()
    expect(driver.send('hello-432').wire).toEqual(start[4]!.frame)
  })

  it('resumes only the saved ACP id without injecting servers or duplicating prior messages', () => {
    const first = openclaw.createDriver('stage', options)
    start.forEach((entry) => first.apply(entry))
    expect(first.providerSessionId()).toBe('session-a')
    expect(first.takeMessages().map((message) => message.text)).toEqual([
      'hello-432', 'Hello from the local model.', 'remember?', 'I remember hello-432.'
    ])

    const driver = openclaw.createDriver('continued', { ...options, resume: first.providerSessionId() })
    resumed.slice(0, 2).forEach((entry) => driver.apply(entry))
    expect(driver.due()).toEqual([{ jsonrpc: '2.0', id: 'openclaw-session', method: 'session/resume', params: { cwd: '/work', sessionId: 'session-a', mcpServers: [] } }])
    resumed.slice(2).forEach((entry) => driver.apply(entry))
    expect(driver.ready()).toBe(true)
    expect(driver.providerSessionId()).toBe('session-a')
    expect(driver.takeMessages().map((message) => message.text)).toEqual(['remember?', 'I remember hello-432.'])
  })

  it.each(['deny', 'allow'] as const)('relays %s for a Gateway exec request and shows its actual result', (decision) => {
    const driver = openclaw.createDriver('continued', { ...options, resume: 'session-a' })
    resumed.slice(0, 6).forEach((entry) => driver.apply(entry))
    const turn = recording(decision)
    turn.slice(0, 3).forEach((entry) => driver.apply(entry))
    const approval = driver.items.list().findLast((item) => item.kind === 'approval')
    if (!approval) throw new Error('Expected a command approval')
    expect(approval).toMatchObject({ tool: 'commandExecution', resolution: null, title: expect.stringContaining('pwd') })
    expect(driver.respond(approval.requestId, { decision, choice: decision === 'allow' ? 'allow-once' : 'deny' })).toEqual([turn[3]!.frame])
    turn.slice(3).forEach((entry) => driver.apply(entry))
    expect(driver.items.list().findLast((item) => item.kind === 'approval')?.resolution).toBe(decision === 'allow' ? 'allowed' : 'denied')
    expect(driver.items.list().findLast((item) => item.kind === 'tool')).toMatchObject(decision === 'allow'
      ? { status: 'done', output: '/work', execution: { exitCode: 0 } }
      : { status: 'failed', output: expect.stringContaining('user-denied'), execution: { exitCode: null } })
  })

  it('cancels the active turn in its own session', () => {
    const driver = openclaw.createDriver('continued', { ...options, resume: 'session-a' })
    resumed.slice(0, 6).forEach((entry) => driver.apply(entry))
    const turn = recording('cancel')
    driver.apply(turn[0]!)
    expect(driver.interrupt()).toEqual([turn[1]!.frame])
    turn.slice(1).forEach((entry) => driver.apply(entry))
    expect(driver.items.list().findLast((item) => item.kind === 'turn')).toMatchObject({ state: 'interrupted' })
  })
})
