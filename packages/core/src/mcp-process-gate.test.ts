import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import { conversationOwnsProcess } from './agent-process-check'
import { askOwnsProcess, OUTSIDE_AGENT_REFUSAL, processGate } from './mcp-process-gate'
import { createMcpHandler } from './mcp-server'
import { Rejection } from './rejection'

const CONVERSATION = '11111111-1111-4111-8111-111111111111'
const Frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() })

describe('processGate', () => {
  it('lets calls through from under the conversation\'s agent, asking once', async () => {
    const ask = vi.fn(async () => true)
    const gate = processGate(ask)
    expect(await gate()).toBeNull()
    expect(await gate()).toBeNull()
    expect(ask).toHaveBeenCalledOnce()
  })

  it('refuses every call from outside it', async () => {
    const gate = processGate(async () => false)
    expect(await gate()).toBe(OUTSIDE_AGENT_REFUSAL)
    expect(await gate()).toBe(OUTSIDE_AGENT_REFUSAL)
  })

  it('lets calls through when core cannot tell, and asks again after a failed question', async () => {
    expect(await processGate(async () => null)()).toBeNull()
    const ask = vi.fn<() => Promise<boolean | null>>().mockRejectedValueOnce(new Error('core is down')).mockResolvedValue(false)
    const gate = processGate(ask)
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await gate()).toBeNull()
      expect(await gate()).toBe(OUTSIDE_AGENT_REFUSAL)
    } finally {
      quiet.mockRestore()
    }
  })
})

// A core that answers ownsProcess with owns, or one from before the question when features leave it out.
function coreAnswering(owns: boolean, features = ['agent-process-check']) {
  const asked: unknown[] = []
  const client = createRpcClient((sent) => {
    const frame = Frame.parse(JSON.parse(sent))
    asked.push([frame.method, frame.params])
    queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { owns } })))
  })
  const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
  return { rpc, asked }
}

describe('askOwnsProcess', () => {
  it('asks a core that knows the question, with its own pid', async () => {
    const { rpc, asked } = coreAnswering(false)
    expect(await askOwnsProcess(rpc, CONVERSATION, 4321)).toBe(false)
    expect(asked).toEqual([['conversations.ownsProcess', { id: CONVERSATION, pid: 4321 }]])
  })

  it('lets an older core be, asking nothing', async () => {
    const { rpc, asked } = coreAnswering(false, [])
    expect(await askOwnsProcess(rpc, CONVERSATION, 4321)).toBeNull()
    expect(asked).toEqual([])
  })
})

describe('conversationOwnsProcess', () => {
  it('asks the daemon by the owner core started the conversation\'s agent with', async () => {
    const request = vi.fn(async () => ({ under: true }))
    expect(await conversationOwnsProcess(request, CONVERSATION, 77)).toBe(true)
    expect(request).toHaveBeenCalledWith({ pid: 77, owner: `conversation:${CONVERSATION}` })
  })

  it.each([true, false])('checks the stage owner and supports a legacy owner (stage matches: %s)', async (stageMatches) => {
    const stageId = '22222222-2222-4222-8222-222222222222'
    const owner = `conversation:${CONVERSATION}`
    const stageOwner = `${owner}:${stageId}`
    const request = vi.fn(async ({ owner: checked }: { owner: string }) => ({ under: checked === (stageMatches ? stageOwner : owner) }))
    expect(await conversationOwnsProcess(request, CONVERSATION, 77, stageId)).toBe(true)
    expect(request.mock.calls.map(([params]) => params.owner)).toEqual(stageMatches ? [stageOwner] : [stageOwner, owner])
  })

  it('cannot tell with a daemon from before the question, and passes on other failures', async () => {
    expect(await conversationOwnsProcess(async () => { throw new Rejection('unknown-method') }, CONVERSATION, 77)).toBeNull()
    await expect(conversationOwnsProcess(async () => { throw new Rejection('daemon-unavailable') }, CONVERSATION, 77)).rejects.toMatchObject({ reason: 'daemon-unavailable' })
  })
})

describe('Antumi\'s MCP server outside its conversation\'s agent', () => {
  it('lists its tools as ever and answers each call with the refusal, running none', async () => {
    const preview = vi.fn(async () => {})
    const handle = createMcpHandler({ preview, gate: processGate(async () => false) })
    const listed = await handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
    expect(listed?.result).toMatchObject({ tools: [expect.objectContaining({ name: 'show_preview' })] })
    const called = await handle(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'show_preview', arguments: { path: '/tmp/a.html' } } }))
    expect(called?.result).toEqual({ content: [{ type: 'text', text: OUTSIDE_AGENT_REFUSAL }], isError: true })
    expect(preview).not.toHaveBeenCalled()
  })
})
