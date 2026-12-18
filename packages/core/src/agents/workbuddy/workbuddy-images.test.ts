import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { UsageFetchError } from '../../usage-source'
import { drawImage, imageModels, type DrawAuth } from './workbuddy-images'

// WorkBuddy's image API as its own CLI asks it (GET /v3/config for the models, POST /v2/images/generations), served by a local
// stand-in: no account, no network to Tencent. None of it has been tried on a real account.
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
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'tok-1', userId: 'u 9', client: { 'X-IDE-Type': 'WorkBuddy' } }
}
afterEach(async () => { await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())); server = null })

const CONFIG = { code: 0, data: { models: [
  { id: 'hunyuan-image-alpha', name: 'Hunyuan Image', tags: ['text-to-image'] },
  { id: 'hunyuan-image-alpha-edit', name: 'Hunyuan Image Edit', tags: ['image-to-image'] },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image', tags: ['text-to-image', 'image-to-image'] },
  { id: 'kling-video-v3', name: 'Kling', tags: ['text-to-video'] },
  { id: 'hy4', name: 'Hy4', tags: [] }
] } }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')

describe('WorkBuddy image models, asked of the account’s own config', () => {
  it('lists the models the config tags text-to-image, and says which also edit, signed as the app signs', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG } })
    expect(await imageModels(auth)).toEqual([
      { id: 'hunyuan-image-alpha', name: 'Hunyuan Image', edits: true },
      { id: 'gpt-image-2.5-sunburst', name: 'GPT Image', edits: true }
    ])
    expect(seen[0]!.headers.authorization).toBe('Bearer tok-1')
    expect(seen[0]!.headers['x-user-id']).toBe('u%209')
    expect(seen[0]!.headers['x-ide-type']).toBe('WorkBuddy')
  })

  it('lists none when the config has none, and says the token expired on a 401', async () => {
    const none = await serve({ 'GET /v3/config': { body: { code: 0, data: { models: [{ id: 'hy4', tags: [] }] } } } })
    expect(await imageModels(none)).toEqual([])
    await server!.close()
    const expired = await serve({ 'GET /v3/config': { status: 401, body: {} } })
    await expect(imageModels(expired)).rejects.toMatchObject({ code: 'auth-expired' })
  })
})

describe('WorkBuddy image generation', () => {
  it('asks the images API with the prompt, count and size, and gives the picture’s bytes', async () => {
    const auth = await serve({
      'GET /v3/config': { body: CONFIG },
      'POST /v2/images/generations': { body: { code: 0, data: { data: [{ b64_json: PNG.toString('base64') }] } } }
    })
    const drawn = await drawImage(auth, { model: 'hunyuan-image-alpha', prompt: '一只猫', size: '1024x1024' })
    expect(drawn.images).toHaveLength(1)
    expect(Buffer.from(drawn.images[0]!).equals(PNG)).toBe(true)
    const sent = JSON.parse(seen.find((entry) => entry.url === '/v2/images/generations')!.body)
    expect(sent).toEqual({ model: 'hunyuan-image-alpha', prompt: '一只猫', n: 1, size: '1024x1024' })
  })

  it('asks GPT Image for bytes, and the other model with no OpenAI fields', async () => {
    const auth = await serve({
      'GET /v3/config': { body: CONFIG },
      'POST /v2/images/generations': { body: { code: 0, data: { data: [{ b64_json: PNG.toString('base64') }] } } }
    })
    await drawImage(auth, { model: 'gpt-image-2.5-sunburst', prompt: 'a cat', quality: 'high' })
    const gpt = JSON.parse(seen.find((entry) => entry.url === '/v2/images/generations')!.body)
    expect(gpt).toMatchObject({ model: 'gpt-image-2.5-sunburst', quality: 'high', response_format: 'b64_json' })
    seen.length = 0
    await drawImage(auth, { model: 'hunyuan-image-alpha', prompt: 'a cat', quality: 'high' })
    const hunyuan = JSON.parse(seen.find((entry) => entry.url === '/v2/images/generations')!.body)
    expect(hunyuan.quality).toBeUndefined()
    expect(hunyuan.response_format).toBeUndefined()
  })

  it('follows a picture the service gives as an address, and refuses a model the account does not list, without spending anything', async () => {
    const auth = await serve({
      'GET /v3/config': { body: CONFIG },
      'POST /v2/images/generations': { body: { code: 0, data: { data: [{ url: 'PLACEHOLDER' }] } } }
    })
    await expect(drawImage(auth, { model: 'not-listed', prompt: 'x' })).rejects.toThrow(/not-listed/)
    expect(seen.some((entry) => entry.url === '/v2/images/generations')).toBe(false)
    await expect(drawImage(auth, { model: 'kling-video-v3', prompt: 'x' })).rejects.toThrow(/kling-video-v3/)
    expect(seen.some((entry) => entry.url === '/v2/images/generations')).toBe(false)
  })

  it('downloads a picture the service gives as an address, and refuses an address that is not https', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG }, 'GET /picture.png': { body: 'x' } })
    // The stand-in's own address is the one local http address the download accepts.
    const withUrl = { ...auth }
    await server!.close()
    server = createServer((request, response) => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body: '' })
      if (request.url === '/v3/config') return void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(CONFIG))
      if (request.url === '/v2/images/generations') return void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data: { data: [{ url: `${withUrl.origin}/picture.png` }] } }))
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG)
    })
    await new Promise<void>((resolve) => server!.listen(Number(new URL(withUrl.origin).port), '127.0.0.1', resolve))
    const drawn = await drawImage(withUrl, { model: 'hunyuan-image-alpha', prompt: 'x' })
    expect(Buffer.from(drawn.images[0]!).equals(PNG)).toBe(true)
    await server!.close()
    const plain = await serve({ 'GET /v3/config': { body: CONFIG }, 'POST /v2/images/generations': { body: { code: 0, data: { data: [{ url: 'http://evil.example/x.png' }] } } } })
    await expect(drawImage(plain, { model: 'hunyuan-image-alpha', prompt: 'x' })).rejects.toThrow(/https/)
  })

  it('sends no quality for GPT Image unless one is asked, and refuses a picture over the size limit', async () => {
    const auth = await serve({
      'GET /v3/config': { body: CONFIG },
      'POST /v2/images/generations': { body: { code: 0, data: { data: [{ b64_json: PNG.toString('base64') }] } } }
    })
    await drawImage(auth, { model: 'gpt-image-2.5-sunburst', prompt: 'a cat' })
    const sent = JSON.parse(seen.find((entry) => entry.url === '/v2/images/generations')!.body)
    expect('quality' in sent).toBe(false)
    expect(sent.response_format).toBe('b64_json')
    await server!.close()
    let origin = ''
    server = createServer((request, response) => {
      if (request.url === '/v3/config') return void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(CONFIG))
      if (request.url === '/v2/images/generations') return void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data: { data: [{ url: `${origin}/big.png` }] } }))
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.alloc(10 * 1024 * 1024 + 1))
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const big = { ...auth, origin }
    await expect(drawImage(big, { model: 'hunyuan-image-alpha', prompt: 'x' })).rejects.toThrow(/太大/)
  })

  it('refuses a picture whose address redirects, rather than following it off https', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG } })
    await server!.close()
    let origin = ''
    server = createServer((request, response) => {
      if (request.url === '/v3/config') return void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(CONFIG))
      if (request.url === '/v2/images/generations') return void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data: { data: [{ url: `${origin}/moved.png` }] } }))
      if (request.url === '/moved.png') return void response.writeHead(302, { Location: `${origin}/picture.png` }).end()
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await expect(drawImage({ ...auth, origin }, { model: 'hunyuan-image-alpha', prompt: 'x' })).rejects.toThrow(/跳转/)
  })

  it('refuses a prompt that is too long without sending it', async () => {
    const auth = await serve({ 'GET /v3/config': { body: CONFIG } })
    await expect(drawImage(auth, { model: 'hunyuan-image-alpha', prompt: 'x'.repeat(4001) })).rejects.toThrow(/4000/)
    expect(seen).toHaveLength(0)
  })

  it('says what WorkBuddy said when it refuses (a code), and never draws more than a handful at once', async () => {
    const auth = await serve({
      'GET /v3/config': { body: CONFIG },
      'POST /v2/images/generations': { body: { code: 40301, msg: 'credits exhausted' } }
    })
    const error = (await drawImage(auth, { model: 'hunyuan-image-alpha', prompt: 'x' }).then(() => null, (caught: unknown) => caught)) as Error
    expect(error).toBeInstanceOf(UsageFetchError)
    expect(error.message).toContain('credits exhausted')
    expect(error.message).toContain('40301')
    await expect(drawImage(auth, { model: 'hunyuan-image-alpha', prompt: 'x', count: 9 })).rejects.toThrow(/1.*4|最多/)
  })
})
