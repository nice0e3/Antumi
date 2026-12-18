import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BROWSER_HOST_PROTOCOL_VERSION, antumiPaths, browserHostUrl } from '@antumi/protocol/node'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { startBrowserBridge, type BrowserBridge } from './browser-bridge'

// Some filesystems (OpenHarmony's home among them) grant the group access whatever mode is asked,
// so prefer a temp root that honors the modes the handshake file needs.
function tempRoot(): string {
  for (const candidate of [tmpdir(), '/tmp']) {
    if (!existsSync(candidate)) continue
    let probe: string | undefined
    try {
      probe = mkdtempSync(path.join(candidate, 'antumi-mode-'))
      writeFileSync(path.join(probe, 'probe'), '', { mode: 0o644 })
      if ((statSync(path.join(probe, 'probe')).mode & 0o777) === 0o644) return candidate
    } catch {
      // Not usable; try the next root.
    } finally {
      if (probe !== undefined) rmSync(probe, { recursive: true, force: true })
    }
  }
  return tmpdir()
}

const root = tempRoot()
let homes: string[] = []

function tempHome(): string {
  const home = mkdtempSync(path.join(root, 'antumi-host-'))
  homes.push(home)
  return home
}

let bridges: BrowserBridge[] = []
let clients: WebSocket[] = []

afterEach(async () => {
  for (const client of clients) client.close()
  clients = []
  for (const bridge of bridges) await bridge.close().catch(() => {})
  bridges = []
  for (const home of homes) rmSync(home, { recursive: true, force: true })
  homes = []
})

// The bridge file names where the core connects and with which token; the shell reads the same file
// back through the host, so both sides meet on the token the bridge wrote.
type BridgeFile = { port: number; token: string; pid: number; protocolVersion: number }

function bridgePath(home: string): string {
  return antumiPaths(home).browserHostFile
}

async function waitForFile(home: string, timeoutMs = 2000): Promise<BridgeFile | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const parsed: BridgeFile = JSON.parse(readFileSync(bridgePath(home), 'utf8'))
      return parsed
    } catch {
      // Not written yet.
    }
    if (Date.now() >= deadline) return null
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    clients.push(socket)
    socket.on('open', () => resolve(socket))
    socket.on('error', reject)
    socket.on('close', () => reject(new Error('socket closed before it opened')))
  })
}

function nextMessage(socket: WebSocket, timeoutMs = 2000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage)
      reject(new Error('no message arrived in time'))
    }, timeoutMs)
    const onMessage = (data: unknown): void => {
      clearTimeout(timer)
      resolve(JSON.parse(String(data)))
    }
    socket.on('message', onMessage)
  })
}

// Whether a socket stays silent for a while, so a refused request is seen never to reach the app.
function messageWithin(socket: WebSocket, timeoutMs: number): Promise<unknown | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage)
      resolve(null)
    }, timeoutMs)
    const onMessage = (data: unknown): void => {
      clearTimeout(timer)
      socket.off('message', onMessage)
      resolve(JSON.parse(String(data)))
    }
    socket.on('message', onMessage)
  })
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (check()) return
    if (Date.now() >= deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe('browser bridge', () => {
  it('writes the handshake file when the app connects, and removes it when the app leaves', async () => {
    const home = tempHome()
    const bridge = await startBrowserBridge({ home })
    bridges.push(bridge)
    const app = await connect(browserHostUrl({ port: bridge.endpoint.port, token: bridge.endpoint.token }))
    const file = await waitForFile(home)
    expect(file).not.toBeNull()
    expect(file?.port).toBe(bridge.endpoint.port)
    expect(file?.token).not.toBe(bridge.endpoint.token)
    expect(file?.pid).toBe(process.pid)
    expect(file?.protocolVersion).toBe(BROWSER_HOST_PROTOCOL_VERSION)
    if (process.platform !== 'win32') {
      expect(statSync(bridgePath(home)).mode & 0o777).toBe(0o600)
    }

    // The app leaving ends the handshake and the core link with it.
    if (file === null) throw new Error('the bridge never wrote the handshake file')
    const core = await connect(browserHostUrl({ port: file.port, token: file.token }))
    const closed = new Promise<void>((resolve) => { core.on('close', () => resolve()) })
    app.close()
    await waitFor(() => !existsSync(bridgePath(home)))
    await closed
  })

  // The first connection to leave is not necessarily the last app: a second one has already taken the
  // app connection over, and the core link and the handshake file are the second one's to lose.
  it('leaves the core connected and the file in place when a second app takes the app connection over', async () => {
    const home = tempHome()
    const bridge = await startBrowserBridge({ home })
    bridges.push(bridge)
    const first = await connect(browserHostUrl({ port: bridge.endpoint.port, token: bridge.endpoint.token }))
    const file = await waitForFile(home)
    if (file === null) throw new Error('the bridge never wrote the handshake file')
    const core = await connect(browserHostUrl({ port: file.port, token: file.token }))

    const second = await connect(browserHostUrl({ port: bridge.endpoint.port, token: bridge.endpoint.token }))
    const closed = new Promise<void>((resolve) => { first.on('close', () => resolve()) })
    first.close()
    await closed
    // A chance to tear the link down if it were going to.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(existsSync(bridgePath(home))).toBe(true)

    // The core is still there, and the app that took over still reaches it.
    const received = nextMessage(core)
    second.send(JSON.stringify({ id: 7, result: { running: true } }))
    expect(await received).toEqual({ id: 7, result: { running: true } })
    // A reply back reaches the app that holds the connection, and not the one that left.
    const answered = nextMessage(second)
    core.send(JSON.stringify({ id: 8, method: 'status', params: {} }))
    expect(await answered).toEqual({ id: 8, method: 'status', params: {} })
  })

  // Each side speaks one shape: a core sends requests, an app sends events and replies. A line in the
  // other's shape is dropped rather than guessed at.
  it('drops a line in the shape the other side sent it in', async () => {
    const home = tempHome()
    const bridge = await startBrowserBridge({ home })
    bridges.push(bridge)
    const app = await connect(browserHostUrl({ port: bridge.endpoint.port, token: bridge.endpoint.token }))
    const file = await waitForFile(home)
    if (file === null) throw new Error('the bridge never wrote the handshake file')
    const core = await connect(browserHostUrl({ port: file.port, token: file.token }))

    core.send(JSON.stringify({ event: 'tabs', tabs: [] }))
    expect(await messageWithin(app, 150)).toBeNull()
    // Nor does the core get an answer: an event is not a request, so there is nothing to answer to.
    expect(await messageWithin(core, 150)).toBeNull()

    app.send(JSON.stringify({ id: 1, method: 'status', params: {} }))
    expect(await messageWithin(core, 150)).toBeNull()
  })

  it('relays a request from core to the app, and the reply back', async () => {
    const home = tempHome()
    const bridge = await startBrowserBridge({ home })
    bridges.push(bridge)
    const app = await connect(browserHostUrl({ port: bridge.endpoint.port, token: bridge.endpoint.token }))
    const file = await waitForFile(home)
    if (file === null) throw new Error('the bridge never wrote the handshake file')
    const core = await connect(browserHostUrl({ port: file.port, token: file.token }))

    const received = nextMessage(app)
    core.send(JSON.stringify({ id: 1, method: 'status', params: {} }))
    expect(await received).toEqual({ id: 1, method: 'status', params: {} })

    const replied = nextMessage(core)
    app.send(JSON.stringify({ id: 1, result: { running: true } }))
    expect(await replied).toEqual({ id: 1, result: { running: true } })
  })

  it('refuses a method the app cannot carry, without telling the app', async () => {
    const home = tempHome()
    const bridge = await startBrowserBridge({ home })
    bridges.push(bridge)
    const app = await connect(browserHostUrl({ port: bridge.endpoint.port, token: bridge.endpoint.token }))
    const file = await waitForFile(home)
    if (file === null) throw new Error('the bridge never wrote the handshake file')
    const core = await connect(browserHostUrl({ port: file.port, token: file.token }))

    const refused = nextMessage(core)
    core.send(JSON.stringify({ id: 2, method: 'devtools', params: { tabId: 't' } }))
    expect(await refused).toEqual({ id: 2, error: { reason: 'browser-unsupported', message: '鸿蒙版的浏览器暂不支持这一操作' } })
    // The app never sees the refused request.
    expect(await messageWithin(app, 150)).toBeNull()
  })

  it('relays an event from the app to the core', async () => {
    const home = tempHome()
    const bridge = await startBrowserBridge({ home })
    bridges.push(bridge)
    const app = await connect(browserHostUrl({ port: bridge.endpoint.port, token: bridge.endpoint.token }))
    const file = await waitForFile(home)
    if (file === null) throw new Error('the bridge never wrote the handshake file')
    const core = await connect(browserHostUrl({ port: file.port, token: file.token }))

    const received = nextMessage(core)
    app.send(JSON.stringify({ event: 'tabs', tabs: [] }))
    expect(await received).toEqual({ event: 'tabs', tabs: [] })
  })

  it('rejects a connection with a token the bridge does not know', async () => {
    const home = tempHome()
    const bridge = await startBrowserBridge({ home })
    bridges.push(bridge)
    await expect(connect(browserHostUrl({ port: bridge.endpoint.port, token: 'not-the-token' }))).rejects.toThrow()
  })
})