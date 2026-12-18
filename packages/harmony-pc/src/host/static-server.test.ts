import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listenWeb } from './static-server'

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
}

describe('static server', () => {
  let parent: string
  let root: string
  let server: Server
  let base: string

  beforeAll(async () => {
    parent = mkdtempSync(path.join(tmpdir(), 'antumi-web-'))
    // Two levels below `parent` so the traversal URL's two `..` land on the sibling secret.
    root = path.join(parent, 'nested', 'web')
    mkdirSync(path.join(root, 'assets'), { recursive: true })
    writeFileSync(path.join(root, 'index.html'), 'hello')
    writeFileSync(path.join(root, 'assets', 'app.js'), 'console.log(1)')
    writeFileSync(path.join(root, 'assets', 'app.css'), 'body {}')
    writeFileSync(path.join(parent, 'secret.txt'), 'secret')
    const listening = await listenWeb(root)
    server = listening.server
    base = `http://127.0.0.1:${listening.port}`
  })

  afterAll(async () => {
    if (server !== undefined) await close(server)
    rmSync(parent, { recursive: true, force: true })
  })

  it('serves files with their content type', async () => {
    expect((await fetch(`${base}/`)).headers.get('content-type')).toContain('text/html')
    expect((await fetch(`${base}/assets/app.js`)).headers.get('content-type')).toContain('text/javascript')
    expect((await fetch(`${base}/assets/app.css`)).headers.get('content-type')).toContain('text/css')
  })

  it('returns 404 for a missing file', async () => {
    const missing = await fetch(`${base}/nope`)
    expect(missing.status).toBe(404)
  })

  it('refuses a path that climbs out of the web root', async () => {
    const traversal = await fetch(`${base}/..%2f..%2fsecret.txt`)
    expect(traversal.status).toBe(404)
    expect(await traversal.text()).not.toContain('secret')
  })

  it('answers HEAD without a body', async () => {
    const head = await fetch(`${base}/`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
  })

  it('only serves GET and HEAD', async () => {
    const response = await fetch(`${base}/`, { method: 'POST' })
    expect(response.status).toBe(405)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses a request whose Host names another origin', async () => {
    // fetch keeps its own Host; only a raw request can carry a forged one.
    const ask = (host: string): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const url = new URL(base)
        const request = http.request({ host: '127.0.0.1', port: Number(url.port), path: '/', headers: { host } })
        request.on('response', (response) => {
          let body = ''
          response.on('data', (chunk: Buffer) => (body += chunk.toString()))
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body }))
        })
        request.on('error', reject)
        request.end()
      })
    const rebinding = await ask('evil.example')
    expect(rebinding.status).toBe(403)
    expect(rebinding.body).not.toContain('hello')
    // The loopback names the server actually serves stay allowed.
    expect((await ask(`127.0.0.1:${base.split(':')[2]}`)).status).toBe(200)
    expect((await ask('localhost')).status).toBe(200)
  })

  it('lets the served page connect to its own origin under the desktop CSP', async () => {
    const doc = (policy: string): string => `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"></head><body>csp</body></html>`
    // Vite writes the policy into the attribute with its single quotes escaped as &#39;.
    const policy = (connect: string): string => `default-src &#39;self&#39;; connect-src ${connect}; img-src &#39;self&#39;`
    writeFileSync(path.join(root, 'csp.html'), doc(policy('ws://127.0.0.1:* blob:')))
    const rewritten = await (await fetch(`${base}/csp.html`)).text()
    expect(rewritten).toContain("connect-src 'self' ws://127.0.0.1:* blob:")
    expect(rewritten).toContain("default-src 'self'")
    expect(rewritten).toContain("img-src 'self'")
    writeFileSync(path.join(root, 'csp-self.html'), doc(policy('&#39;self&#39; blob:')))
    const own = await (await fetch(`${base}/csp-self.html`)).text()
    expect(own).toContain("connect-src 'self' blob:")
    expect(own).not.toContain("'self' 'self'")
  })

  it('marks every response uncached', async () => {
    expect((await fetch(`${base}/`)).headers.get('cache-control')).toBe('no-store')
  })
})

describe('static server api routes', () => {
  let parent: string
  let server: Server
  let base: string

  beforeAll(async () => {
    parent = mkdtempSync(path.join(tmpdir(), 'antumi-web-api-'))
    const root = path.join(parent, 'web')
    mkdirSync(root, { recursive: true })
    writeFileSync(path.join(root, 'index.html'), 'hello')
    const listening = await listenWeb(root, undefined, async (request) => {
      if (request.path === '/antumi/echo') return { status: 200, body: await request.body(), type: 'text/plain; charset=utf-8' }
      if (request.path === '/antumi/throw') throw new Error('boom')
      return null
    })
    server = listening.server
    base = `http://127.0.0.1:${listening.port}`
  })

  afterAll(async () => {
    await close(server)
    rmSync(parent, { recursive: true, force: true })
  })

  it('answers an api route a post reaches, ahead of the method check', async () => {
    const response = await fetch(`${base}/antumi/echo`, { method: 'POST', headers: { origin: base }, body: 'asked' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('asked')
  })

  it('refuses an api post from another origin', async () => {
    const response = await fetch(`${base}/antumi/echo`, {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      body: 'asked'
    })
    expect(response.status).toBe(403)
    expect(await response.text()).not.toBe('asked')
  })

  it('refuses an api post with no origin at all', async () => {
    const outcome = await new Promise<number>((resolve) => {
      const ask = http.request(
        { host: '127.0.0.1', port: Number(new URL(base).port), path: '/antumi/echo', method: 'POST' },
        (response) => {
          response.resume()
          response.on('end', () => resolve(response.statusCode ?? 0))
        }
      )
      ask.on('error', () => resolve(0))
      ask.end('asked')
    })
    expect(outcome).toBe(403)
  })

  it('refuses an api get that names another origin', async () => {
    const response = await fetch(`${base}/antumi/unknown`, { headers: { origin: 'https://evil.example' } })
    expect(response.status).toBe(403)
  })

  it('answers 404 where the api knows no route', async () => {
    expect((await fetch(`${base}/antumi/unknown`)).status).toBe(404)
  })

  it('answers 500 when the api fails', async () => {
    expect((await fetch(`${base}/antumi/throw`)).status).toBe(500)
  })

  it('refuses an api body over the cap and stays up', async () => {
    // Over the cap the socket can be reset before the 413 leaves; either way the server lives on.
    const outcome = await new Promise<number>((resolve) => {
      const ask = http.request(
        { host: '127.0.0.1', port: Number(new URL(base).port), path: '/antumi/echo', method: 'POST', headers: { origin: base } },
        (response) => {
          response.resume()
          response.on('end', () => resolve(response.statusCode ?? 0))
        }
      )
      ask.on('error', () => resolve(0))
      ask.end('x'.repeat(70 * 1024))
    })
    expect([0, 413]).toContain(outcome)
    expect((await fetch(`${base}/`)).status).toBe(200)
  })
})

describe('listenWeb', () => {
  let root: string

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'antumi-web-port-'))
    writeFileSync(path.join(root, 'index.html'), 'hello')
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('falls back to another port when the preferred one is taken', async () => {
    const a = await listenWeb(root)
    try {
      const b = await listenWeb(root, a.port)
      try {
        expect(b.port).not.toBe(a.port)
        expect((await fetch(`http://127.0.0.1:${a.port}/`)).status).toBe(200)
        expect((await fetch(`http://127.0.0.1:${b.port}/`)).status).toBe(200)
      } finally {
        await close(b.server)
      }
    } finally {
      await close(a.server)
    }
  })
})
