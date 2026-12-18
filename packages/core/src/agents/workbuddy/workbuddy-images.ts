import { UsageFetchError } from '../../usage-source'
import { call, listed, record, tagged, type DrawAuth } from './workbuddy-api'
import { downloadBytes } from './workbuddy-download'

export type { DrawAuth }

// WorkBuddy's image generation, asked as its own CLI asks it: the models the account's config lists (GET /v3/config, by tag), then
// POST /v2/images/generations, the answer OpenAI's wrapped in WorkBuddy's {code, msg, data}. With the sign-in the account holds
// (workbuddy-signin.ts), so each picture costs that account's credits. Written from Magpie's gateway and the CLI's own calls; it
// has not been tried on a real account.

export type ImageModel = { id: string; name: string; edits: boolean }
export type DrawRequest = { model: string; prompt: string; size?: string; count?: number; quality?: string }

const MOST_AT_ONCE = 4
const MAX_PROMPT = 4000
const MAX_BYTES = 10 * 1024 * 1024

// The models the account draws with: those its config tags text-to-image. One that also edits, itself or by the model beside it
// (`<id>-edit`, as the CLI pairs hunyuan-image-alpha), takes images.
export async function imageModels(auth: DrawAuth): Promise<ImageModel[]> {
  const all = await listed(auth)
  return all.filter((model) => tagged(model, 'text-to-image')).map((model) => ({
    id: model.id, name: model.name,
    edits: tagged(model, 'image-to-image') || all.some((other) => other.id === `${model.id}-edit` && tagged(other, 'image-to-image'))
  }))
}

// A picture's bytes from the address WorkBuddy gave, taken as a video's are: https only, no redirect, never more than the limit.
const bytesOf = (url: string): Promise<Uint8Array> => downloadBytes(url, MAX_BYTES, '图片')

// Draws with a model the account lists (one it does not is refused before anything is sent, so nothing is spent). GPT Image is
// given OpenAI's fields and asked for bytes; the others the prompt, count and size alone, as the CLI does.
export async function drawImage(auth: DrawAuth, request: DrawRequest): Promise<{ images: Uint8Array[]; model: string }> {
  const count = request.count ?? 1
  if (!Number.isInteger(count) || count < 1 || count > MOST_AT_ONCE) throw new Error(`一次最多画 ${MOST_AT_ONCE} 张，最少 1 张`)
  if (request.prompt.length > MAX_PROMPT) throw new Error(`提示词最长 ${MAX_PROMPT} 个字，这条有 ${request.prompt.length} 个`)
  const models = await imageModels(auth)
  if (!models.some((model) => model.id === request.model)) throw new Error(`这个账号的 WorkBuddy 没有图片模型 ${request.model}；可用的有：${models.map((model) => model.id).join('、') || '无'}`)
  const gpt = request.model.toLowerCase().includes('gpt-image')
  const body: Record<string, unknown> = { model: request.model, prompt: request.prompt, n: count, ...(request.size ? { size: request.size } : {}) }
  if (gpt) {
    if (request.quality) body.quality = request.quality
    body.response_format = 'b64_json'
  }
  const data = record(await call(auth, 'POST', '/v2/images/generations', body))
  const rows = Array.isArray(data.data) ? data.data.map(record) : []
  const images: Uint8Array[] = []
  for (const row of rows) {
    if (typeof row.b64_json === 'string' && row.b64_json) images.push(new Uint8Array(Buffer.from(row.b64_json, 'base64')))
    else if (typeof row.url === 'string' && row.url) images.push(await bytesOf(row.url))
  }
  if (images.length === 0) throw new UsageFetchError('request-failed', 'WorkBuddy 没有给出图片')
  return { images, model: request.model }
}
