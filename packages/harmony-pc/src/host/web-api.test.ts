import type { BackendFileRead, BackendFiles } from '../../../desktop/src/main/linux-backend/backend-elsewhere'
import type { BackendAccess, BackendLocationState, SaveBackendServer, SavedSshServer } from '../../../desktop/src/shared/backend-location'
import { describe, expect, it, vi } from 'vitest'
import { createWebApi, type HostBackendApi } from './web-api'
import type { WebApiRequest } from './static-server'

// The backend the routes ask, standing in for the host's: answers preset, calls watched.
class FakeBackend implements HostBackendApi {
  accessResult: BackendAccess = { where: null, filesHere: true }
  stateResult: BackendLocationState = {
    wsl: false,
    ssh: true,
    chosen: { kind: 'local' },
    running: 'local',
    distros: null,
    problem: null,
    servers: [],
    newerBackend: null
  }
  choose = vi.fn(async (): Promise<void> => {})
  setServerSaved = vi.fn(async (_request: SaveBackendServer): Promise<SavedSshServer[]> => [])
  read: BackendFileRead = { kind: 'missing' }
  hasFiles = true

  async access(): Promise<BackendAccess> {
    return this.accessResult
  }

  async state(): Promise<BackendLocationState> {
    return this.stateResult
  }

  async files(): Promise<BackendFiles | null> {
    if (!this.hasFiles) return null
    return {
      read: async (_path: string, _maxBytes: number): Promise<BackendFileRead> => this.read,
      isDirectory: async (_path: string): Promise<boolean | null> => null,
      put: async () => ({ kind: 'failed' as const, detail: 'not in test' }),
      editors: [],
      editorUrl: () => null
    }
  }
}

function request(method: 'GET' | 'POST', path: string, query = '', body = ''): WebApiRequest {
  return { method, path, query: new URLSearchParams(query), body: async () => Buffer.from(body) }
}

describe('web api', () => {
  it('answers where the backend runs and whether its files are here', async () => {
    const backend = new FakeBackend()
    backend.accessResult = { where: { kind: 'ssh', host: 'server.example' }, filesHere: false }
    const response = await createWebApi(backend, async () => {})(request('GET', '/antumi/backend-access'))
    expect(response?.status).toBe(200)
    expect(JSON.parse(String(response?.body))).toEqual(backend.accessResult)
  })

  it('answers the backend state', async () => {
    const response = await createWebApi(new FakeBackend(), async () => {})(request('GET', '/antumi/backend-location'))
    expect(response?.status).toBe(200)
    expect(JSON.parse(String(response?.body))).toMatchObject({ chosen: { kind: 'local' }, running: 'local' })
  })

  it('switches the backend and publishes the handshake again', async () => {
    const backend = new FakeBackend()
    const publish = vi.fn(async (): Promise<unknown> => undefined)
    const response = await createWebApi(backend, publish)(request('POST', '/antumi/backend-location', '', JSON.stringify({ kind: 'ssh', host: 'server.example' })))
    expect(response?.status).toBe(200)
    expect(JSON.parse(String(response?.body))).toBe(true)
    expect(backend.choose).toHaveBeenCalledWith({ kind: 'ssh', host: 'server.example' })
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('rejects a switch the schema refuses, without touching the backend', async () => {
    const backend = new FakeBackend()
    const publish = vi.fn(async (): Promise<unknown> => undefined)
    for (const body of ['not json', '{"kind":"ssh"}', '{"kind":"nope"}']) {
      const response = await createWebApi(backend, publish)(request('POST', '/antumi/backend-location', '', body))
      expect(response?.status).toBe(400)
    }
    expect(backend.choose).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  it('answers false when the switch fails, not an error', async () => {
    const backend = new FakeBackend()
    backend.choose = vi.fn(async (): Promise<void> => {
      throw new Error('cannot')
    })
    const response = await createWebApi(backend, async () => {})(request('POST', '/antumi/backend-location', '', JSON.stringify({ kind: 'local' })))
    expect(response?.status).toBe(200)
    expect(JSON.parse(String(response?.body))).toBe(false)
  })

  it('keeps and forgets servers without touching the running backend', async () => {
    const backend = new FakeBackend()
    backend.setServerSaved = vi.fn(async (): Promise<SavedSshServer[]> => [{ host: 'server.example' }])
    const response = await createWebApi(backend, async () => {})(request('POST', '/antumi/backend-servers', '', JSON.stringify({ host: 'server.example', saved: true })))
    expect(response?.status).toBe(200)
    expect(JSON.parse(String(response?.body))).toEqual([{ host: 'server.example' }])
    expect(backend.setServerSaved).toHaveBeenCalledWith({ host: 'server.example', saved: true })
  })

  it('rejects an unparsable server save', async () => {
    const response = await createWebApi(new FakeBackend(), async () => {})(request('POST', '/antumi/backend-servers', '', 'not json'))
    expect(response?.status).toBe(400)
  })

  it('serves a preview of the backend\'s machine with the preview\'s headers', async () => {
    const backend = new FakeBackend()
    backend.read = { kind: 'file', real: '/srv/site/index.html', bytes: Buffer.from('<pre>hi</pre>') }
    const response = await createWebApi(backend, async () => {})(request('GET', '/antumi/preview', 'path=/srv/site/index.html'))
    expect(response?.status).toBe(200)
    expect(response?.type).toBe('text/html; charset=utf-8')
    expect(response?.headers).toEqual({ 'x-content-type-options': 'nosniff' })
    expect(String(response?.body)).toBe('<pre>hi</pre>')
  })

  it('types a preview by what the asked path resolves to', async () => {
    const backend = new FakeBackend()
    backend.read = { kind: 'file', real: '/srv/pics/logo.svg', bytes: Buffer.from('<svg/>') }
    const response = await createWebApi(backend, async () => {})(request('GET', '/antumi/preview', 'path=/link'))
    expect(response?.type).toBe('image/svg+xml')
  })

  it('answers 404 for a preview without an absolute path or a files tunnel', async () => {
    const backend = new FakeBackend()
    const api = createWebApi(backend, async () => {})
    expect((await api(request('GET', '/antumi/preview')))?.status).toBe(404)
    expect((await api(request('GET', '/antumi/preview', 'path=relative')))?.status).toBe(404)
    backend.hasFiles = false
    expect((await api(request('GET', '/antumi/preview', 'path=/srv/site/index.html')))?.status).toBe(404)
  })

  it('answers 502 for an unreachable backend and 413 for a too-large file', async () => {
    const backend = new FakeBackend()
    const api = createWebApi(backend, async () => {})
    backend.read = { kind: 'unreachable', detail: 'down' }
    expect((await api(request('GET', '/antumi/preview', 'path=/srv/x')))?.status).toBe(502)
    backend.read = { kind: 'too-large' }
    expect((await api(request('GET', '/antumi/preview', 'path=/srv/x')))?.status).toBe(413)
  })

  it('leaves unknown routes and methods to the server', async () => {
    const api = createWebApi(new FakeBackend(), async () => {})
    expect(await api(request('GET', '/antumi/unknown'))).toBeNull()
    expect(await api(request('POST', '/antumi/backend-access'))).toBeNull()
    expect(await api(request('GET', '/'))).toBeNull()
  })
})
