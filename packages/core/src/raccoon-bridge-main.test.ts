import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, beforeEach, expect, it } from 'vitest'
import CATALOG from './agents/raccoon/fixtures/model-catalog.json' with { type: 'json' }
import { raccoonFiles } from './agents/raccoon/raccoon-home'
import { parseRaccoonCatalog } from './agents/raccoon/raccoon-models'
import { raccoonBridgeCommand } from './raccoon-bridge-command'
import { writeTestNodeCommand } from './test-node-command'

// A stand-in for box-agent-acp: it answers as box-agent does, logs what it was sent and with which
// MCP file, and ends a turn with its bookkeeping and an action_hint.
const FAKE = String.raw`
const fs = require('node:fs')
const log = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(entry) + '\n')
log({ home: process.env.BOX_AGENT_HOME, mcp: fs.readFileSync(process.env.BOX_AGENT_MCP_CONFIG_PATH, 'utf8'), electron: process.env.ELECTRON_RUN_AS_NODE ?? null })
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  log({ method: frame.method, params: frame.params })
  if (frame.method === 'initialize') send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
  else if (frame.method === 'session/new') send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 's1' } })
  else if (frame.method === 'session/resume') send({ jsonrpc: '2.0', id: frame.id, result: {} })
  else if (frame.method === 'session/prompt') {
    const update = (u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: u } })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'llm-output-1', rawOutput: {} })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi\nFENCEaction_hint\n{}\nFENCE' } })
    send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } })
  }
})
`.replaceAll('FENCE', '```')

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-raccoon-bridge-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it.skipIf(process.platform === 'win32')('switches a model by resuming box-agent\'s session, with each process\'s own MCP file', async () => {
  const home = path.join(root, 'raccoon')
  mkdirSync(path.join(home, 'config'), { recursive: true })
  writeFileSync(raccoonFiles(home).catalog, JSON.stringify(parseRaccoonCatalog(CATALOG)))
  const bin = path.join(root, 'bin')
  mkdirSync(bin)
  const fake = writeTestNodeCommand(bin, 'box-agent-acp', FAKE)
  const logFile = path.join(root, 'log.jsonl')
  const command = raccoonBridgeCommand()
  const mcp = JSON.stringify({ mcpServers: { antumi: { command: '/bin/antumi-mcp', args: ['--conversation', 'c1'], env: {} } } })
  const bridge = spawn(command.command, [...command.args, '--box-agent', fake], {
    cwd: root,
    env: { ...process.env, ...command.env, BOX_AGENT_HOME: home, FAKE_LOG: logFile, ANTUMI_RACCOON_START: JSON.stringify({ model: 'sn-pro', effort: 'none' }), ANTUMI_RACCOON_MCP: mcp },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const received: { id?: string; method?: string; result?: unknown; params?: unknown }[] = []
  const waiters: (() => void)[] = []
  createInterface({ input: bridge.stdout }).on('line', (line) => { received.push(JSON.parse(line)); waiters.splice(0).forEach((wake) => wake()) })
  const answer = async (id: string) => {
    for (;;) {
      const found = received.find((frame) => frame.id === id)
      if (found) return found
      await new Promise<void>((resolve) => waiters.push(resolve))
    }
  }
  const send = (frame: unknown) => bridge.stdin.write(`${JSON.stringify(frame)}\n`)

  send({ jsonrpc: '2.0', id: 'raccoon-init', method: 'initialize', params: { protocolVersion: 1 } })
  await answer('raccoon-init')
  send({ jsonrpc: '2.0', id: 'raccoon-session', method: 'session/new', params: { cwd: root, mcpServers: [] } })
  expect(await answer('raccoon-session')).toMatchObject({ result: { sessionId: 's1', configOptions: [{ id: 'mode' }, { id: 'model', currentValue: 'sn-pro' }, { id: 'effort', currentValue: 'none' }] } })
  send({ jsonrpc: '2.0', id: 'raccoon-switch', method: 'session/set_config_option', params: { sessionId: 's1', configId: 'model', value: 'sn-flash' } })
  expect(await answer('raccoon-switch')).toMatchObject({ result: { configOptions: [{ id: 'mode' }, { id: 'model', currentValue: 'sn-flash' }, { id: 'effort', currentValue: 'minimal' }] } })
  send({ jsonrpc: '2.0', id: 'raccoon-prompt-1', method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] } })
  await answer('raccoon-prompt-1')
  expect(received.filter((frame) => frame.method === 'session/update').map((frame) => frame.params)).toEqual([
    { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi\n' } } }
  ])

  const sentToAgent = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(sentToAgent[0]).toEqual({ home, mcp, electron: null })
  expect(sentToAgent.find((entry) => entry.method === 'session/resume')).toMatchObject({ params: { sessionId: 's1', cwd: root, _meta: { llm_binding: { model: 'sn-flash' }, raccoon_thinking_level: 'level_1' } } })
  expect(sentToAgent.some((entry) => entry.method === 'session/set_config_option')).toBe(false)

  bridge.stdin.end()
  await new Promise((resolve) => bridge.once('exit', resolve))
  // Its MCP file goes with it.
  expect(readdirSync(path.join(home, 'config')).filter((name) => name.startsWith('mcp-'))).toEqual([])
  expect(existsSync(raccoonFiles(home).catalog)).toBe(true)
}, 30_000)
