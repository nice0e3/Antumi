import { UsageFetchError } from '../../usage-source'
import { call, listed, record, tagged, type DrawAuth, type Listed } from './workbuddy-api'

// WorkBuddy's video generation, asked as its own CLI asks it: the models the account's config tags text-to-video or image-to-video,
// each with a videoGeneration spec of what it takes, then POST /v2/videos/generations to start a task and POST /v2/videos/tasks to
// follow it. With the sign-in the account holds, so each video costs that account's credits (tens, for five seconds). Written from
// Magpie's gateway and the CLI's own calls; it has not been tried on a real account. What the model cannot take is refused here,
// before WorkBuddy is asked and anything is spent.

export type VideoModel = {
  id: string; name: string
  // Whether it films from a first frame, a last frame, as well as from text alone.
  fromImage: boolean
  resolutions: string[]; ratios: string[]; seconds: number[]
  audio: 'switchable' | 'always-on' | 'none'
  maxPrompt: number
}
export type VideoRequest = {
  model: string; prompt: string; negativePrompt?: string
  seconds?: number; resolution?: string; aspectRatio?: string; sound?: boolean
  // The frames the video starts from and ends on, as data URLs (the CLI sends the bytes, never an address).
  firstFrame?: string; lastFrame?: string
}
export type VideoState =
  | { state: 'waiting' | 'running' }
  | { state: 'done'; url: string; credits: number | null }
  | { state: 'failed'; error: string }

const DEFAULT_RESOLUTIONS = ['720P', '1080P']
const DEFAULT_RATIOS = ['16:9', '9:16', '1:1']
const DEFAULT_PROMPT = 2500
const MAX_FRAME_CHARS = 14 * 1024 * 1024

const numbers = (value: unknown): number[] => (Array.isArray(value) ? value.filter((each): each is number => typeof each === 'number' && Number.isFinite(each)) : [])
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [])
const positive = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0)

function modelOf(entry: Listed): VideoModel {
  const spec = entry.spec
  const listedSeconds = numbers(spec.supportedSeconds)
  const min = positive(spec.minSeconds)
  const max = positive(spec.maxSeconds)
  const seconds = listedSeconds.length ? listedSeconds : min && max && max >= min ? Array.from({ length: max - min + 1 }, (_, index) => min + index) : [positive(spec.defaultSeconds) || 5]
  const mode = spec.audioMode === 'always-on' ? 'always-on' : spec.audioMode === 'switchable' ? 'switchable' : 'none'
  return {
    id: entry.id, name: entry.name,
    fromImage: tagged(entry, 'image-to-video') && spec.supportsFirstFrame !== false,
    resolutions: strings(spec.resolutions).length ? strings(spec.resolutions) : DEFAULT_RESOLUTIONS,
    ratios: strings(spec.aspectRatios).filter((each) => each.includes(':')).length ? strings(spec.aspectRatios).filter((each) => each.includes(':')) : DEFAULT_RATIOS,
    seconds,
    audio: mode,
    maxPrompt: positive(spec.maxPromptLength) || DEFAULT_PROMPT
  }
}

const isVideo = (entry: Listed): boolean => tagged(entry, 'text-to-video') || tagged(entry, 'image-to-video')

export async function videoModels(auth: DrawAuth): Promise<VideoModel[]> {
  return (await listed(auth)).filter(isVideo).map(modelOf)
}

const dataUrl = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/

// Starts a video with a model the account lists. Returns the task to follow with videoStatus; it carries the model, as the task WorkBuddy
// answers names none.
export async function startVideo(auth: DrawAuth, request: VideoRequest): Promise<{ task: string; model: string }> {
  const entries = (await listed(auth)).filter(isVideo)
  const entry = entries.find((each) => each.id === request.model)
  if (!entry) throw new Error(`这个账号的 WorkBuddy 没有视频模型 ${request.model}；可用的有：${entries.map((each) => each.id).join('、') || '无'}`)
  const model = modelOf(entry)
  const spec = entry.spec
  const framed = Boolean(request.firstFrame || request.lastFrame)
  if (framed && !tagged(entry, 'image-to-video')) throw new Error(`${model.id} 只能用文字拍视频，不能从图片开始`)
  if (framed && !model.fromImage) throw new Error(`${model.id} 不接受首帧图片`)
  if (request.lastFrame && !request.firstFrame && spec.lastFrameRequiresFirstFrame === true) throw new Error(`${model.id} 要给尾帧，必须同时给首帧`)
  if (request.lastFrame && spec.supportsFirstLastFrame === false) throw new Error(`${model.id} 不接受尾帧图片`)
  if (!framed && !tagged(entry, 'text-to-video')) throw new Error(`${model.id} 只能从图片拍视频，请给首帧图片`)
  for (const frame of [request.firstFrame, request.lastFrame]) {
    if (frame !== undefined && (frame.length > MAX_FRAME_CHARS || !dataUrl.test(frame))) throw new Error('首帧和尾帧要是 data:image/png、jpeg 或 webp 的 base64 图片，不收图片地址')
  }
  if (request.prompt.length > model.maxPrompt) throw new Error(`${model.id} 的提示词最长 ${model.maxPrompt} 个字，这条有 ${request.prompt.length} 个`)
  if ((request.negativePrompt ?? '').length > DEFAULT_PROMPT) throw new Error(`反向提示词最长 ${DEFAULT_PROMPT} 个字`)

  const seconds = request.seconds ?? (positive(spec.defaultSeconds) || model.seconds[0]!)
  if (!model.seconds.includes(seconds)) throw new Error(`${model.id} 只能拍 ${model.seconds.join('、')} 秒，不是 ${seconds} 秒`)
  let resolution = typeof spec.defaultResolution === 'string' && spec.defaultResolution ? spec.defaultResolution : model.resolutions[0]!
  if (request.resolution !== undefined) {
    const found = model.resolutions.find((each) => each.toLowerCase() === request.resolution!.trim().toLowerCase())
    if (!found) throw new Error(`${model.id} 的分辨率有 ${model.resolutions.join('、')}，不是 ${request.resolution}`)
    resolution = found
  }
  const extra: Record<string, unknown> = { resolution }
  if (request.sound === false && model.audio === 'always-on') throw new Error(`${model.id} 拍的视频一定有声音，不能关掉声音`)
  extra.enable_audio = request.sound ?? (spec.defaultEnableAudio !== false)
  if (framed) {
    if (request.aspectRatio !== undefined) throw new Error('给了首帧图片就不能再指定画面比例（aspect ratio）：图片决定画面形状')
  } else {
    if (request.aspectRatio !== undefined && !model.ratios.includes(request.aspectRatio)) throw new Error(`${model.id} 的画面比例有 ${model.ratios.join('、')}，不是 ${request.aspectRatio}`)
    const fallback = typeof spec.defaultAspectRatio === 'string' && spec.defaultAspectRatio.includes(':') ? spec.defaultAspectRatio : '16:9'
    extra.aspect_ratio = request.aspectRatio ?? fallback
  }
  const body: Record<string, unknown> = { prompt: request.prompt, model: model.id, seconds, negative_prompt: request.negativePrompt ?? '', watermark: true }
  if (request.firstFrame) body.image_url = request.firstFrame
  if (request.lastFrame) body.last_image_url = request.lastFrame
  body.extra_parameters = extra

  const data = record(await call(auth, 'POST', '/v2/videos/generations', body))
  const id = typeof data.id === 'string' || typeof data.id === 'number' ? String(data.id) : ''
  if (!id) throw new UsageFetchError('request-failed', 'WorkBuddy 没有给出视频任务，没有开始拍')
  return { task: `${model.id} ${id}`, model: model.id }
}

function secureUrl(url: string): string {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1') throw new UsageFetchError('request-failed', 'WorkBuddy 给出的视频地址不是 https，已拒绝')
  return url
}

// How a task started by startVideo is going. A task that was not started here is refused rather than asked about.
export async function videoStatus(auth: DrawAuth, task: string): Promise<VideoState> {
  const at = task.indexOf(' ')
  const id = at > 0 ? task.slice(at + 1) : ''
  if (!id) throw new Error('这不是用 WorkBuddy 开始的视频任务')
  const data = record(await call(auth, 'POST', '/v2/videos/tasks', { task_id: id }))
  const status = typeof data.status === 'string' ? data.status.toLowerCase() : ''
  if (!status) throw new UsageFetchError('request-failed', 'WorkBuddy 的视频任务回答里没有状态')
  if (['completed', 'succeeded', 'success'].includes(status)) {
    const first = Array.isArray(data.data) ? record(data.data[0]) : {}
    if (typeof first.url !== 'string' || !first.url) throw new UsageFetchError('request-failed', '视频拍好了，但 WorkBuddy 没有给出地址')
    const credit = record(data.usage).credit
    return { state: 'done', url: secureUrl(first.url), credits: typeof credit === 'number' ? credit : null }
  }
  if (['failed', 'failure', 'error'].includes(status)) {
    const error = record(data.error)
    return { state: 'failed', error: (typeof data.error === 'string' ? data.error : typeof error.message === 'string' ? error.message : typeof data.message === 'string' ? data.message : '') || '视频没有拍成' }
  }
  return { state: ['queued', 'pending', 'submitted', 'waiting'].includes(status) ? 'waiting' : 'running' }
}
