import { extname } from 'node:path'
import type { BackendFiles } from '../../../desktop/src/main/linux-backend/backend-elsewhere'
import {
  BackendLocation,
  SaveBackendServer,
  type BackendAccess,
  type BackendLocationState,
  type SavedSshServer
} from '../../../desktop/src/shared/backend-location'
import type { WebApi, WebApiRequest, WebApiResponse } from './static-server'

// The routes the renderer's desktop bridge reaches over IPC on the desktop; here the same origin
// the page came from carries them, so the settings pages work unchanged. What needs a desktop of
// its own (restarting the app after a switch, the ssh startup's progress) stays off.

// Mirrors desktop main's PREVIEW_TYPES, so a preview shows the same whatever answers it.
const PREVIEW_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf'
}

const PREVIEW_MAX_BYTES = 32 * 1024 * 1024

function json(body: unknown, status = 200): WebApiResponse {
  return { status, body: JSON.stringify(body), type: 'application/json; charset=utf-8' }
}

function plain(status: number, text: string, headers: Record<string, string> = {}): WebApiResponse {
  return { status, body: text, type: 'text/plain; charset=utf-8', headers }
}

// The renderer posts a location or a server and nothing more; anything unparsable is not its ask.
async function readJson(request: WebApiRequest): Promise<unknown> {
  return JSON.parse((await request.body()).toString('utf8'))
}

// The part of the backend these routes reach; the host's answers it, tests stand theirs in.
export interface HostBackendApi {
  access(): Promise<BackendAccess>
  state(): Promise<BackendLocationState>
  choose(location: BackendLocation): Promise<void>
  setServerSaved(request: SaveBackendServer): Promise<SavedSshServer[]>
  files(): Promise<BackendFiles | null>
}

// One file of the backend's machine, read through whatever way reaches it; the shell wraps the
// answer with the preview's own headers, so only the type and the bytes travel.
async function preview(backend: HostBackendApi, request: WebApiRequest): Promise<WebApiResponse> {
  const path = request.query.get('path')
  if (path === null || !path.startsWith('/')) return plain(404, 'Not found')
  const files = await backend.files()
  if (files === null) return plain(404, 'Not found')
  const found = await files.read(path, PREVIEW_MAX_BYTES)
  if (found.kind === 'file') {
    return {
      status: 200,
      body: found.bytes,
      type: PREVIEW_TYPES[extname(found.real).toLowerCase()] ?? 'application/octet-stream',
      headers: { 'x-content-type-options': 'nosniff' }
    }
  }
  if (found.kind === 'too-large') return plain(413, 'Payload too large')
  if (found.kind === 'unreachable') return plain(502, 'Unreachable')
  return plain(404, 'Not found')
}

// publish rewrites the host file the shell reads, so a switch the page asked for is seen without a
// restart; a failure of it must not read as a failed switch (the backend did move).
export function createWebApi(backend: HostBackendApi, publish: () => Promise<unknown>): WebApi {
  return async (request) => {
    if (request.path === '/antumi/backend-access' && request.method === 'GET') return json(await backend.access())
    if (request.path === '/antumi/backend-location') {
      if (request.method === 'GET') return json(await backend.state())
      if (request.method === 'POST') {
        const parsed = BackendLocation.safeParse(await readJson(request).catch(() => null))
        if (!parsed.success) return json(false, 400)
        try {
          await backend.choose(parsed.data)
          await publish()
          return json(true)
        } catch (error) {
          console.error(`[antumi] switching backend failed: ${error instanceof Error ? error.message : String(error)}`)
          return json(false)
        }
      }
      return null
    }
    if (request.path === '/antumi/backend-servers' && request.method === 'POST') {
      const parsed = SaveBackendServer.safeParse(await readJson(request).catch(() => null))
      if (!parsed.success) return json(null, 400)
      return json(await backend.setServerSaved(parsed.data))
    }
    if (request.path === '/antumi/preview' && request.method === 'GET') return await preview(backend, request)
    return null
  }
}
