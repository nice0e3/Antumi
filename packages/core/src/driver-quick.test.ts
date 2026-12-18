import { describe, expect, it, vi } from 'vitest'
import { ChatItems } from './chat-items'
import type { ChatAnswer, ChatDriver, ChatOutgoing, ChatRecord } from './chat-driver'
import { executeDriverTurn } from './driver-quick'

function makeFakeDriver(options: { initialModel: string }): ChatDriver {
  const items = new ChatItems('stage-1')
  const pendingOut: unknown[] = [{ type: 'init' }]
  let isReady = false
  let currentModel = options.initialModel

  return {
    items,
    due() {
      return pendingOut.splice(0)
    },
    ready() {
      return isReady
    },
    failure() {
      return null
    },
    activity() {
      return 'idle'
    },
    providerSessionId() {
      return 'sess-1'
    },
    canSteer() {
      return false
    },
    queuedToSend() {
      return null
    },
    logged(frame) {
      return frame
    },
    takeMessages() {
      return []
    },
    steer() {
      throw new Error('unused')
    },
    interrupt() {
      return []
    },
    setOption(option, value) {
      if (option === 'model') {
        currentModel = value
        return [{ type: 'set_model', model: value }]
      }
      return []
    },
    send(text): ChatOutgoing {
      const frame = { type: 'prompt', text, model: currentModel }
      return { wire: frame, logged: frame }
    },
    respond(requestId, answer: ChatAnswer) {
      return [{ type: 'respond', requestId, decision: answer.decision }]
    },
    apply(record: ChatRecord) {
      if (record.dir !== 'in' || typeof record.frame !== 'object' || record.frame === null) return
      const frame = record.frame
      if ('type' in frame && frame.type === 'ready') {
        isReady = true
        items.put({
          id: 'state',
          kind: 'state',
          permissionMode: 'ask',
          permissionModes: ['ask'],
          model: currentModel,
          models: [
            { id: 'gemini-3-flash', label: 'Gemini 3 Flash', description: null, efforts: [], isDefault: true },
            { id: 'gemini-3-pro', label: 'Gemini 3 Pro', description: null, efforts: [], isDefault: false }
          ],
          effort: null,
          context: null,
          todos: [],
          activity: null,
          turnUsage: null,
          queued: null,
          queue: [],
          commands: [],
          steerable: false
        }, record.at)
      } else if ('type' in frame && frame.type === 'ask_tool') {
        items.put({
          id: 'approval:req-1',
          kind: 'approval',
          requestId: 'req-1',
          tool: 'Bash',
          title: 'ls',
          detail: null,
          toolItemId: null,
          decisions: ['allow', 'deny'],
          resolution: null
        }, record.at)
      } else if ('type' in frame && frame.type === 'read_file') {
        items.put({
          id: 'tool:1',
          kind: 'tool',
          name: 'read_file',
          title: 'README.md',
          input: null,
          status: 'running',
          output: null,
          diffs: []
        }, record.at)
      } else if ('type' in frame && frame.type === 'done' && 'text' in frame && typeof frame.text === 'string') {
        items.put({
          id: 'assistant:1',
          kind: 'assistant',
          text: frame.text,
          streaming: false
        }, record.at)
        items.put({
          id: 'turn:1',
          kind: 'turn',
          state: 'completed',
          error: null,
          durationMs: 120,
          metering: {
            models: [{
              model: currentModel,
              input: 210,
              output: 95,
              cacheRead: null,
              cacheWrite: null,
              cacheWrite1h: null,
              costUsd: null
            }],
            calls: 1,
            callsEstimated: false,
            reportedCostUsd: null
          }
        }, record.at)
      }
    }
  }
}

// A fake agent: ready on init, takes a model switch, and answers a prompt as `reply` says.
function agentScript(reply: string): string {
  return [
    'const rl = require("node:readline").createInterface({ input: process.stdin });',
    'let switched = null;',
    'rl.on("line", (line) => {',
    '  const msg = JSON.parse(line);',
    '  if (msg.type === "init") console.log(JSON.stringify({ type: "ready" }));',
    '  else if (msg.type === "set_model") switched = msg.model;',
    '  else if (msg.type === "respond") console.log(JSON.stringify({ type: "denied", decision: msg.decision }));',
    `  else if (msg.type === "prompt") { ${reply} }`,
    '});'
  ].join('\n')
}

const turn = (reply: string, driver = makeFakeDriver({ initialModel: 'gemini-3-flash' })) => executeDriverTurn({
  agent: 'antigravity',
  driver,
  command: { command: process.execPath, args: ['-e', agentScript(reply)] },
  cwd: process.cwd(),
  prompt: 'generate danmaku',
  model: 'gemini-3-pro',
  timeoutMs: 10_000
})

describe('executeDriverTurn', () => {
  it('switches to the chosen model and returns the answer with its metering', async () => {
    const result = await turn('console.log(JSON.stringify({ type: "done", text: `model=${switched}` }));')
    expect(result).toMatchObject({ failed: false, model: 'gemini-3-pro', text: 'model=gemini-3-pro' })
    expect(result.metering?.models[0]).toMatchObject({ model: 'gemini-3-pro', input: 210, output: 95 })
  })

  it('denies a tool the agent asks for and ends the turn as failed', async () => {
    const driver = makeFakeDriver({ initialModel: 'gemini-3-flash' })
    const respond = vi.spyOn(driver, 'respond')
    const result = await turn('console.log(JSON.stringify({ type: "ask_tool" }));', driver)
    expect(respond).toHaveBeenCalledWith('req-1', expect.objectContaining({ decision: 'deny' }))
    expect(result).toMatchObject({ failed: true, text: '', error: 'the agent called a tool: Bash' })
  })

  it('ends the turn as failed on a tool it runs without asking', async () => {
    const result = await turn([
      'console.log(JSON.stringify({ type: "read_file" }));',
      'setTimeout(() => console.log(JSON.stringify({ type: "done", text: "too late" })), 200);'
    ].join(' '))
    expect(result).toMatchObject({ failed: true, text: '', error: 'the agent called a tool: read_file' })
  })
})
