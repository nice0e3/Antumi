import { describe, expect, it, vi } from 'vitest'
import type { RpcConnection } from '@antumi/protocol'
import { videoToolsOverCore, VIDEO_TOOL } from './mcp-video-tools'
import { createMcpHandler, filmsWithWorkbuddy } from './mcp-server'

const rpcWith = (calls: Record<string, (params: unknown) => unknown>, features = ['workbuddy-video']): RpcConnection => ({
  features,
  call: async (method: string, params: unknown) => {
    const handler = calls[method]
    if (!handler) throw new Error(`unexpected ${method}`)
    return handler(params)
  }
}) as unknown as RpcConnection
const withCore = (rpc: RpcConnection) => async <T>(work: (rpc: RpcConnection) => Promise<T>): Promise<T> => work(rpc)
const MODELS = { models: [{ id: 'kling-video-v3', name: 'Kling', fromImage: true, resolutions: ['720P', '1080P'], ratios: ['16:9'], seconds: [5, 10], audio: 'switchable', maxPrompt: 100 }] }
const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map((block) => block.text ?? '').join('\n')

describe('the video tool of a WorkBuddy conversation', () => {
  it('lists the models with what each takes, and says what a video costs before any is started', async () => {
    const [tool] = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.videoModels': () => MODELS })), 'c1')
    expect(tool!.spec.name).toBe(VIDEO_TOOL)
    const listing = await tool!.run({})
    expect(listing.isError).toBe(false)
    expect(text(listing)).toContain('kling-video-v3')
    expect(text(listing)).toContain('5、10')
    expect(text(listing)).toContain('积分')
  })

  it('starts a video and says how to follow it, never waiting for it', async () => {
    const start = vi.fn(() => ({ task: 'kling-video-v3 task-1', model: 'kling-video-v3' }))
    const [tool] = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.startVideo': start })), 'c1')
    const result = await tool!.run({ model: 'kling-video-v3', prompt: '海边日落', seconds: 5, resolution: '720P' })
    expect(start).toHaveBeenCalledWith({ conversationId: 'c1', model: 'kling-video-v3', prompt: '海边日落', seconds: 5, resolution: '720P' })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('kling-video-v3 task-1')
    expect(text(result)).toContain('task')
  })

  it('follows a task: still going says to ask again later, done gives the path and the cost, failed says why', async () => {
    const answers: unknown[] = [{ state: 'running' }, { state: 'waiting' }, { state: 'done', path: '/p/workbuddy-video-task-1.mp4', credits: 60 }, { state: 'failed', error: 'content refused' }]
    const [tool] = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.followVideo': () => answers.shift() })), 'c1')
    const running = await tool!.run({ task: 'kling-video-v3 task-1' })
    expect(running.isError).toBe(false)
    expect(text(running)).toContain('还在拍')
    expect(text(await tool!.run({ task: 'kling-video-v3 task-1' }))).toContain('排队')
    const done = await tool!.run({ task: 'kling-video-v3 task-1' })
    expect(text(done)).toContain('/p/workbuddy-video-task-1.mp4')
    expect(text(done)).toContain('60')
    const failed = await tool!.run({ task: 'kling-video-v3 task-1' })
    expect(failed.isError).toBe(true)
    expect(text(failed)).toContain('content refused')
  })

  it('passes on exactly what was asked, including sound turned off, and says not to wait or to ask again at once', async () => {
    const start = vi.fn(() => ({ task: 'kling-video-v3 task-1', model: 'kling-video-v3' }))
    const [tool] = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.startVideo': start })), 'c1')
    const result = await tool!.run({ model: 'kling-video-v3', prompt: 'x', sound: false, negative_prompt: 'blur', aspect_ratio: '16:9', first_frame: 'data:image/png;base64,AAAA' })
    expect(start).toHaveBeenCalledWith({ conversationId: 'c1', model: 'kling-video-v3', prompt: 'x', sound: false, negativePrompt: 'blur', aspectRatio: '16:9', firstFrame: 'data:image/png;base64,AAAA' })
    expect(text(result)).toContain('不要原地等')
    expect(text(result)).toContain('不要连着问')
  })

  it('does not start a video when asked to follow one, and does not follow when asked to start', async () => {
    const start = vi.fn()
    const follow = vi.fn()
    const [tool] = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.startVideo': start, 'workbuddy.followVideo': follow })), 'c1')
    const both = await tool!.run({ task: 'kling-video-v3 task-1', model: 'kling-video-v3', prompt: 'x' })
    expect(both.isError).toBe(true)
    expect(start).not.toHaveBeenCalled()
    expect(follow).not.toHaveBeenCalled()
    const half = await tool!.run({ model: 'kling-video-v3' })
    expect(half.isError).toBe(true)
    expect(start).not.toHaveBeenCalled()
  })

  it('says no cost when the video was already downloaded and the cost is not known', async () => {
    const [tool] = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.followVideo': () => ({ state: 'done', path: '/p/v.mp4', credits: null }) })), 'c1')
    const done = await tool!.run({ task: 'kling-video-v3 task-1' })
    expect(text(done)).toContain('/p/v.mp4')
    expect(text(done)).not.toContain('花了')
  })

  it('refuses arguments it does not take, and a start and a follow at once, without asking core', async () => {
    const calls = vi.fn()
    const [tool] = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.startVideo': calls, 'workbuddy.followVideo': calls })), 'c1')
    for (const bad of [{ model: 'm' }, { prompt: 'x' }, { model: 'm', prompt: 'x', seconds: 0 }, { model: 'm', prompt: 'x', extra: 1 }, { task: 'a b', prompt: 'x' }, { task: 'a b', model: 'm' }]) {
      expect((await tool!.run(bad)).isError, JSON.stringify(bad)).toBe(true)
    }
    expect(calls).not.toHaveBeenCalled()
  })

  it('says so when core has no such tool, and what core said when it refuses', async () => {
    const old = videoToolsOverCore(withCore(rpcWith({}, [])), 'c1')
    expect(text(await old[0]!.run({ model: 'm', prompt: 'x' }))).toContain('不支持')
    const refusing = videoToolsOverCore(withCore(rpcWith({ 'workbuddy.startVideo': () => { throw new Error('kling-video-v3 只能拍 5、10 秒，不是 7 秒') } })), 'c1')
    const refused = await refusing[0]!.run({ model: 'kling-video-v3', prompt: 'x', seconds: 7 })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('只能拍')
  })

  it('is offered to a conversation that may act, never a read-only one, and only to WorkBuddy’s own', async () => {
    const videos = videoToolsOverCore(withCore(rpcWith({})), 'c1')
    const listed = async (options: object) => JSON.stringify(await createMcpHandler({ preview: async () => {}, ...options })(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })))
    expect(await listed({ videos })).toContain(VIDEO_TOOL)
    expect(await listed({ videos, planOnly: true })).not.toContain(VIDEO_TOOL)
    expect(await listed({})).not.toContain(VIDEO_TOOL)
  })

  it('is given to a WorkBuddy conversation on a core that has it, and to no other agent', () => {
    expect(filmsWithWorkbuddy({ agent: 'workbuddy', features: ['workbuddy-video'] })).toBe(true)
    expect(filmsWithWorkbuddy({ agent: 'workbuddy', features: ['workbuddy-images'] })).toBe(false)
    for (const agent of ['claude', 'codex', 'codebuddy']) expect(filmsWithWorkbuddy({ agent, features: ['workbuddy-video'] }), agent).toBe(false)
    expect(filmsWithWorkbuddy(null)).toBe(false)
  })
})
