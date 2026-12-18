import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { UsageFetchError } from '../../usage-source'
import type { DrawAuth } from './workbuddy-images'
import { startVideo, videoModels, videoStatus } from './workbuddy-video'

// WorkBuddy's video API as its own CLI asks it: the models and what each takes from GET /v3/config (videoGeneration), a task started
// at POST /v2/videos/generations and followed at POST /v2/videos/tasks. Served by a local stand-in; none of it has been tried on a
// real account, and each real video costs the account's credits.
type Seen = { method: string | undefined; url: string | undefined; headers: IncomingMessage['headers']; body: string }
let server: Server | null = null
const seen: Seen[] = []
async function serve(replies: Record<string, { status?: number; body: unknown }>): Promise<DrawAuth> {
  seen.length = 0
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body })
      const reply = replies[`${request.method} ${request.url}`] ?? { status: 404, body: {} }
      response.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'tok-1', userId: 'u-9', client: { 'X-IDE-Type': 'WorkBuddy' } }
}
afterEach(async () => { await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())); server = null })

const KLING = { id: 'kling-video-v3', name: 'Kling', tags: ['text-to-video', 'image-to-video'], videoGeneration: {
  aspectRatios: ['16:9', '9:16', '1:1'], defaultAspectRatio: '16:9', resolutions: ['720P', '1080P'], defaultResolution: '720P',
  defaultSeconds: 5, supportedSeconds: [5, 10], audioMode: 'switchable', defaultEnableAudio: true, maxPromptLength: 100, supportsFirstFrame: true
} }
const TEXT_ONLY = { id: 'minimax-video-h3', name: 'MiniMax', tags: ['text-to-video'], videoGeneration: { defaultSeconds: 6, minSeconds: 6, maxSeconds: 10, audioMode: 'always-on' } }
// An image-only model, one that cannot take a first frame, one that wants the first frame before a last, one that takes no last frame,
// and one whose spec names a default ratio, a default for sound and a ratio list.
const IMAGE_ONLY = { id: 'img-only', name: 'ImgOnly', tags: ['image-to-video'], videoGeneration: { defaultSeconds: 5, supportedSeconds: [5], supportsFirstFrame: true } }
const NO_FIRST = { id: 'no-first', name: 'NoFirst', tags: ['text-to-video', 'image-to-video'], videoGeneration: { defaultSeconds: 5, supportedSeconds: [5], supportsFirstFrame: false } }
const LAST_NEEDS_FIRST = { id: 'last-needs-first', name: 'L', tags: ['text-to-video', 'image-to-video'], videoGeneration: { defaultSeconds: 5, supportedSeconds: [5], supportsFirstFrame: true, lastFrameRequiresFirstFrame: true } }
const NO_LAST = { id: 'no-last', name: 'NL', tags: ['text-to-video', 'image-to-video'], videoGeneration: { defaultSeconds: 5, supportedSeconds: [5], supportsFirstFrame: true, supportsFirstLastFrame: false } }
const ADAPTIVE = { id: 'adaptive', name: 'A', tags: ['text-to-video'], videoGeneration: { defaultSeconds: 5, supportedSeconds: [5], defaultAspectRatio: 'adaptive' } }
const QUIET = { id: 'quiet', name: 'Quiet', tags: ['text-to-video'], videoGeneration: { defaultSeconds: 5, supportedSeconds: [5], defaultEnableAudio: false, defaultAspectRatio: '1:1', aspectRatios: ['1:1', 'adaptive'] } }
const CONFIG = { code: 0, data: { models: [KLING, TEXT_ONLY, IMAGE_ONLY, NO_FIRST, LAST_NEEDS_FIRST, NO_LAST, QUIET, ADAPTIVE, { id: 'hunyuan-image-alpha', tags: ['text-to-image'] }, { id: 'hy4', tags: [] }] } }
const STARTED = { code: 0, requestId: 'r', data: { id: 'task-1' } }
const sentBody = () => JSON.parse(seen.find((entry) => entry.url === '/v2/videos/generations')!.body)

describe('WorkBuddy video models', () => {
  it('lists the models the config tags for video, with what each takes', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG } })
    const models = await videoModels(auth)
    expect(models.map((model) => model.id)).toEqual(['kling-video-v3', 'minimax-video-h3', 'img-only', 'no-first', 'last-needs-first', 'no-last', 'quiet', 'adaptive'])
    expect(models[0]).toMatchObject({ name: 'Kling', fromImage: true, resolutions: ['720P', '1080P'], seconds: [5, 10], audio: 'switchable' })
    expect(models[1]).toMatchObject({ fromImage: false, seconds: [6, 7, 8, 9, 10], audio: 'always-on' })
  })
})

describe('starting a WorkBuddy video', () => {
  it('asks for a video with the prompt, length, resolution, sound and ratio the model takes, and gives the task', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/videos/generations': { body: STARTED } })
    const started = await startVideo(auth, { model: 'kling-video-v3', prompt: '海边日落' })
    expect(started).toEqual({ task: 'kling-video-v3 task-1', model: 'kling-video-v3' })
    expect(sentBody()).toEqual({ prompt: '海边日落', model: 'kling-video-v3', seconds: 5, negative_prompt: '', watermark: true, extra_parameters: { resolution: '720P', enable_audio: true, aspect_ratio: '16:9' } })
    expect(seen.find((entry) => entry.url === '/v2/videos/generations')!.headers.authorization).toBe('Bearer tok-1')
  })

  it('takes what the caller chose within what the model allows, and a first frame in place of a ratio', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/videos/generations': { body: STARTED } })
    await startVideo(auth, { model: 'kling-video-v3', prompt: 'x', seconds: 10, resolution: '1080p', aspectRatio: '9:16', sound: false })
    expect(sentBody()).toMatchObject({ seconds: 10, extra_parameters: { resolution: '1080P', enable_audio: false, aspect_ratio: '9:16' } })
    seen.length = 0
    await startVideo(auth, { model: 'kling-video-v3', prompt: 'x', firstFrame: 'data:image/png;base64,AAAA' })
    const framed = sentBody()
    expect(framed.image_url).toBe('data:image/png;base64,AAAA')
    expect(framed.extra_parameters.aspect_ratio).toBeUndefined()
  })

  it('refuses, before anything is sent or spent, what the model does not take', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/videos/generations': { body: STARTED } })
    const refuse = async (request: Parameters<typeof startVideo>[1], pattern: RegExp) => {
      await expect(startVideo(auth, request), JSON.stringify(request)).rejects.toThrow(pattern)
    }
    await refuse({ model: 'not-listed', prompt: 'x' }, /not-listed/)
    await refuse({ model: 'hunyuan-image-alpha', prompt: 'x' }, /hunyuan-image-alpha/)
    await refuse({ model: 'kling-video-v3', prompt: 'x', seconds: 7 }, /5.*10/)
    await refuse({ model: 'kling-video-v3', prompt: 'x', resolution: '4K' }, /720P.*1080P/)
    await refuse({ model: 'kling-video-v3', prompt: 'x', aspectRatio: '4:3' }, /16:9/)
    await refuse({ model: 'kling-video-v3', prompt: 'x'.repeat(101) }, /100/)
    await refuse({ model: 'kling-video-v3', prompt: 'x', firstFrame: 'data:image/png;base64,AAAA', aspectRatio: '16:9' }, /aspect/i)
    await refuse({ model: 'minimax-video-h3', prompt: 'x', firstFrame: 'data:image/png;base64,AAAA' }, /文字|text/i)
    await refuse({ model: 'minimax-video-h3', prompt: 'x', sound: false }, /声音|sound/i)
    await refuse({ model: 'minimax-video-h3', prompt: 'x', seconds: 3 }, /6.*10/)
    await refuse({ model: 'kling-video-v3', prompt: 'x', firstFrame: 'http://evil.example/a.png' }, /data/i)
    expect(seen.some((entry) => entry.url === '/v2/videos/generations')).toBe(false)
  })

  it('refuses what a model’s own spec rules out: no first frame, a last frame alone, no last frame, a model that films from an image only, too long a negative prompt', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/videos/generations': { body: STARTED } })
    const frame = 'data:image/png;base64,AAAA'
    await expect(startVideo(auth, { model: 'no-first', prompt: 'x', firstFrame: frame })).rejects.toThrow(/首帧/)
    await expect(startVideo(auth, { model: 'last-needs-first', prompt: 'x', lastFrame: frame })).rejects.toThrow(/首帧/)
    await expect(startVideo(auth, { model: 'no-last', prompt: 'x', firstFrame: frame, lastFrame: frame })).rejects.toThrow(/尾帧/)
    await expect(startVideo(auth, { model: 'img-only', prompt: 'x' })).rejects.toThrow(/图片/)
    await expect(startVideo(auth, { model: 'kling-video-v3', prompt: 'x', negativePrompt: 'n'.repeat(2501) })).rejects.toThrow(/反向提示词/)
    expect(seen.some((entry) => entry.url === '/v2/videos/generations')).toBe(false)
    // The same frames are accepted by a model that takes them.
    await startVideo(auth, { model: 'last-needs-first', prompt: 'x', firstFrame: frame, lastFrame: frame })
    expect(sentBody()).toMatchObject({ image_url: frame, last_image_url: frame })
  })

  it('uses the model’s own defaults for sound and ratio, not its own guesses', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/videos/generations': { body: STARTED } })
    await startVideo(auth, { model: 'quiet', prompt: 'x' })
    expect(sentBody().extra_parameters).toMatchObject({ enable_audio: false, aspect_ratio: '1:1' })
    seen.length = 0
    await startVideo(auth, { model: 'quiet', prompt: 'x', aspectRatio: '1:1' })
    expect(sentBody().extra_parameters.aspect_ratio).toBe('1:1')
    seen.length = 0
    // A default that names no ratio ("adaptive") is not one: 16:9, as the CLI sends with text alone.
    await startVideo(auth, { model: 'adaptive', prompt: 'x' })
    expect(sentBody().extra_parameters.aspect_ratio).toBe('16:9')
  })

  it('says what WorkBuddy said when it refuses the start, and when it gives no task', async () => {
    const refused = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/videos/generations': { body: { code: 40301, msg: 'credits exhausted' } } })
    const error = (await startVideo(refused, { model: 'kling-video-v3', prompt: 'x' }).then(() => null, (caught: unknown) => caught)) as Error
    expect(error).toBeInstanceOf(UsageFetchError)
    expect(error.message).toContain('credits exhausted')
    await server!.close()
    const none = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/videos/generations': { body: { code: 0, data: {} } } })
    await expect(startVideo(none, { model: 'kling-video-v3', prompt: 'x' })).rejects.toThrow(/没有给出/)
  })
})

describe('following a WorkBuddy video', () => {
  it('reads each state of a task, and the video’s address and cost once it is done', async () => {
    for (const [status, expected] of [['queued', 'waiting'], ['pending', 'waiting'], ['processing', 'running'], ['running', 'running']] as const) {
      const auth = await serve({ 'POST /v2/videos/tasks': { body: { code: 0, data: { status } } } })
      expect(await videoStatus(auth, 'kling-video-v3 task-1'), status).toMatchObject({ state: expected })
      await server!.close()
    }
    const done = await serve({ 'POST /v2/videos/tasks': { body: { code: 0, data: { status: 'completed', data: [{ url: 'https://cdn.example/v.mp4' }], usage: { credit: 60 } } } } })
    expect(await videoStatus(done, 'kling-video-v3 task-1')).toEqual({ state: 'done', url: 'https://cdn.example/v.mp4', credits: 60 })
    expect(JSON.parse(seen[0]!.body)).toEqual({ task_id: 'task-1' })
    await server!.close()
    const failed = await serve({ 'POST /v2/videos/tasks': { body: { code: 0, data: { status: 'failed', message: 'content refused' } } } })
    expect(await videoStatus(failed, 'kling-video-v3 task-1')).toEqual({ state: 'failed', error: 'content refused' })
  })

  it('refuses a task it did not start, and a video address that is not https', async () => {
    const auth = await serve({ 'POST /v2/videos/tasks': { body: { code: 0, data: { status: 'completed', data: [{ url: 'http://evil.example/v.mp4' }] } } } })
    await expect(videoStatus(auth, 'no-space-in-this')).rejects.toThrow(/不是/)
    await expect(videoStatus(auth, 'kling-video-v3 ')).rejects.toThrow(/不是/)
    await expect(videoStatus(auth, ' task-1')).rejects.toThrow(/不是/)
    expect(seen).toHaveLength(0)
    await expect(videoStatus(auth, 'kling-video-v3 task-1')).rejects.toThrow(/https/)
  })
})
