import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { downloadBytes, downloadVideo } from './workbuddy-download'

let server: Server | null = null
async function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  server = createServer(handler)
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const dirs: string[] = []
const target = () => { const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-down-')); dirs.push(dir); return path.join(dir, 'v.mp4') }
afterEach(async () => { await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())); server = null; dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })) })

describe('downloading a finished video', () => {
  it('gives the bytes of a video served over https, or from this machine’s own stand-in', async () => {
    const origin = await serve((_request, response) => { response.writeHead(200, { 'Content-Type': 'video/mp4' }).end(Buffer.from([1, 2, 3, 4])) })
    const file = target()
    await downloadVideo(`${origin}/v.mp4`, file)
    expect(Array.from(readFileSync(file))).toEqual([1, 2, 3, 4])
    expect(Array.from(await downloadBytes(`${origin}/p.png`, 1024, '图片'))).toEqual([1, 2, 3, 4])
  })

  it('refuses an address that is not https, and one that gives an error', async () => {
    await expect(downloadVideo('http://evil.example/v.mp4', target())).rejects.toThrow(/https/)
    await expect(downloadVideo('file:///etc/passwd', target())).rejects.toThrow(/https/)
    await expect(downloadVideo('not a url', target())).rejects.toThrow()
    const origin = await serve((_request, response) => { response.writeHead(500).end('no') })
    await expect(downloadVideo(`${origin}/v.mp4`, target())).rejects.toThrow(/500/)
  })

  it('refuses a video past the size limit, by what it says and by what it sends', async () => {
    const said = await serve((_request, response) => { response.writeHead(200, { 'Content-Length': String(600 * 1024 * 1024) }).end('x') })
    await expect(downloadVideo(`${said}/v.mp4`, target(), 1024)).rejects.toThrow(/大/)
    await server!.close()
    const sent = await serve((_request, response) => { response.writeHead(200, { 'Transfer-Encoding': 'chunked' }); response.write(Buffer.alloc(800)); response.end(Buffer.alloc(800)) })
    // What arrived before the limit was passed is not left behind.
    const cut = target()
    await expect(downloadVideo(`${sent}/v.mp4`, cut, 1024)).rejects.toThrow(/大/)
    expect(existsSync(cut)).toBe(false)
  })

  it('does not follow a redirect to another address, which could lead off https', async () => {
    const origin = await serve((_request, response) => { response.writeHead(302, { Location: 'http://evil.example/v.mp4' }).end() })
    await expect(downloadVideo(`${origin}/v.mp4`, target())).rejects.toThrow(/跳转/)
  })
})
