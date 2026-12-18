import { describe, expect, it, vi } from 'vitest'
import type { RpcConnection } from '@antumi/protocol'
import { imageToolsOverCore, IMAGE_TOOL } from './mcp-image-tools'
import { createMcpHandler, drawsWithWorkbuddy } from './mcp-server'

const rpcWith = (calls: Record<string, (params: unknown) => unknown>, features = ['workbuddy-images']): RpcConnection => ({
  features,
  call: async (method: string, params: unknown) => {
    const handler = calls[method]
    if (!handler) throw new Error(`unexpected ${method}`)
    return handler(params)
  }
}) as unknown as RpcConnection
const withCore = (rpc: RpcConnection) => async <T>(work: (rpc: RpcConnection) => Promise<T>): Promise<T> => work(rpc)
const attachments = { pathOf: async (id: string) => (id === 'abc.png' ? '/tmp/abc.png' : null) }
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

describe('the image tool of a WorkBuddy conversation', () => {
  it('lists the models and draws with the one asked for, giving the picture back as an image the agent can see', async () => {
    const draw = vi.fn(() => ({ images: [{ id: 'abc.png', width: 1, height: 1 }], model: 'hunyuan-image-alpha' }))
    const rpc = rpcWith({ 'workbuddy.imageModels': () => ({ models: [{ id: 'hunyuan-image-alpha', name: 'Hunyuan Image', edits: true }] }), 'workbuddy.drawImage': draw })
    const [tool] = imageToolsOverCore(withCore(rpc), 'c1', { pathOf: async () => '/dev/null' } as never, async () => PNG_B64)
    expect(tool!.spec.name).toBe(IMAGE_TOOL)
    const listing = await tool!.run({})
    expect(listing.isError).toBe(false)
    expect(listing.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('hunyuan-image-alpha') })
    const drawn = await tool!.run({ model: 'hunyuan-image-alpha', prompt: '一只猫', size: '1024x1024' })
    expect(draw).toHaveBeenCalledWith({ conversationId: 'c1', model: 'hunyuan-image-alpha', prompt: '一只猫', size: '1024x1024' })
    expect(drawn.isError).toBe(false)
    expect(drawn.content.map((block) => block.type)).toEqual(['image', 'text'])
    expect(drawn.content[1]).toMatchObject({ text: expect.stringContaining('积分') })
  })

  it('says why it cannot draw, and says so rather than going on, when core has no such tool or refuses', async () => {
    const old = rpcWith({}, [])
    const [tool] = imageToolsOverCore(withCore(old), 'c1', attachments as never, async () => PNG_B64)
    const none = await tool!.run({ model: 'm', prompt: 'x' })
    expect(none.isError).toBe(true)
    expect(none.content[0]).toMatchObject({ text: expect.stringContaining('不支持') })
    const refusing = rpcWith({ 'workbuddy.drawImage': () => { throw new Error('这个账号的 WorkBuddy 没有图片模型 nope') } })
    const [again] = imageToolsOverCore(withCore(refusing), 'c1', attachments as never, async () => PNG_B64)
    const refused = await again!.run({ model: 'nope', prompt: 'x' })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]).toMatchObject({ text: expect.stringContaining('nope') })
  })

  it('refuses arguments it does not take, without asking core', async () => {
    const draw = vi.fn()
    const [tool] = imageToolsOverCore(withCore(rpcWith({ 'workbuddy.drawImage': draw })), 'c1', attachments as never, async () => PNG_B64)
    for (const bad of [{ model: 'm' }, { prompt: 'x', count: 9 }, { model: 'm', prompt: 'x', count: 0 }, { model: 'm', prompt: '' }, { model: 'm', prompt: 'x', extra: 1 }]) {
      const result = await tool!.run(bad)
      expect(result.isError, JSON.stringify(bad)).toBe(true)
    }
    expect(draw).not.toHaveBeenCalled()
  })

  it('is offered to a conversation that may act, and to none that is read-only or has no such tool', async () => {
    const images = imageToolsOverCore(withCore(rpcWith({})), 'c1', attachments as never, async () => PNG_B64)
    const listed = async (options: object) => JSON.stringify(await createMcpHandler({ preview: async () => {}, ...options })(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })))
    expect(await listed({ images })).toContain(IMAGE_TOOL)
    expect(await listed({ images, planOnly: true })).not.toContain(IMAGE_TOOL)
    expect(await listed({})).not.toContain(IMAGE_TOOL)
  })

  it('is given to a WorkBuddy conversation on a core that has it, and to no other agent', () => {
    expect(drawsWithWorkbuddy({ agent: 'workbuddy', features: ['workbuddy-images'] })).toBe(true)
    expect(drawsWithWorkbuddy({ agent: 'workbuddy', features: [] })).toBe(false)
    for (const agent of ['claude', 'codex', 'codebuddy']) expect(drawsWithWorkbuddy({ agent, features: ['workbuddy-images'] }), agent).toBe(false)
    expect(drawsWithWorkbuddy(null)).toBe(false)
  })
})
