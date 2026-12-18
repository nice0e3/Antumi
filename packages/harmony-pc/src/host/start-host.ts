import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import type { CoreEndpoint } from '@antumi/protocol'
import { HostBackend } from './app-backend'
import { startBrowserBridge, type BrowserBridge } from './browser-bridge'
import { removeHostFile, webUrl, writeHostFile } from './host-file'
import { acquireHostLock } from './host-lock'
import { backendEnv, startBackend, type Launch } from './start-backend'
import { listenWeb, type WebApi } from './static-server'
import { createWebApi } from './web-api'

export type HostOptions = {
  version: string
  home: string
  webRoot: string
  backendDir: string
  preferredWebPort?: number
  // How long a start waits on a previous host's lock before yielding to it.
  lockWaitMs?: number
  extraEnv?: NodeJS.ProcessEnv
}

export type Host = { url: string; close: () => Promise<void> }

function stop(children: number[]): void {
  for (const pid of children) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // Already gone.
    }
  }
}

// One host per home: a second start yields (null) instead of racing the first over host.json and
// the backends. Closing removes the host's own handshake, drops keep-alive sockets so the web
// server closes promptly, and releases the lock only after the port is truly free — the next host
// can then bind the recorded port again and keep the origin stable.
export async function startHost(options: HostOptions): Promise<Host | null> {
  const lock = await acquireHostLock(options.home, options.version, options.lockWaitMs)
  if (lock === null) return null

  const children: number[] = []
  const env = backendEnv(options.home, options.backendDir, { ...process.env, ...options.extraEnv })

  const launch: Launch = (name) => {
    const dir = join(options.home, 'logs')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const log = openSync(join(dir, `${name}.log`), 'a', 0o600)
    const child = spawn(process.execPath, [join(options.backendDir, `${name}.mjs`)], {
      env,
      detached: true,
      stdio: ['ignore', log, log]
    })
    closeSync(log)
    if (child.pid !== undefined) children.push(child.pid)
    child.unref()
  }

  // Where the backend runs: this machine's, or a server's over SSH (app-backend.ts). A switch the
  // settings page asks for moves it live; the endpoint it answers with is republished into the
  // handshake, so a shell that reads core's port once follows without a restart.
  const backend = new HostBackend({
    version: options.version,
    home: options.home,
    backendDir: options.backendDir,
    startLocal: () => startBackend({ version: options.version, home: options.home, launch }),
    log: (line) => console.error(line)
  })

  // Filled once the web server owns its port; no request can arrive before then.
  let webPort = 0
  // The browser bridge core and the app exchange the wire over; started once the web server is up.
  let bridge: BrowserBridge | null = null
  // Filled once the web server is up, so a start that fails halfway still puts its port back.
  let closeServer: (() => Promise<void>) | null = null

  // The handshake names the core the backend answers now, and where it runs when not here, so the
  // shell reaches previews the same way it reaches the page.
  const publish = async (): Promise<CoreEndpoint> => {
    const core = await backend.endpoint()
    const remote = backend.remote()
    await writeHostFile({ webPort, core, ...(remote !== null ? { backend: remote } : {}), ...(bridge !== null ? { browser: bridge.endpoint } : {}) }, options.home)
    return core
  }

  const api: WebApi = createWebApi(backend, publish)

  try {
    const listening = await listenWeb(options.webRoot, options.preferredWebPort, api)
    const { server, port } = listening
    webPort = port
    // Keep-alive sockets would hold server.close() open while the next host already waits.
    closeServer = async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
    bridge = await startBrowserBridge({ home: options.home, log: (l) => console.error(l) })
    const core = await publish()
    // A remote endpoint that moves (the server rebooted, its core restarted) is found by polling
    // and republished; this machine's never moves while the host lives.
    const unwatch = backend.watch(() => {
      void publish().catch((error: Error) => console.error(`[antumi] republishing the backend failed: ${error.message}`))
    })
    // Closing stops the web server only: core and daemon run detached on purpose, so they survive
    // a closed or replaced host and the next start adopts them.
    const close = async (): Promise<void> => {
      unwatch()
      backend.stop()
      // The port is still ours here, so a host.json naming it is this host's own file; a newer
      // host with another port keeps its own handshake.
      await removeHostFile(port, options.home)
      if (closeServer !== null) await closeServer()
      await bridge?.close()
      await lock.release()
    }
    return { url: webUrl(port, core), close }
  } catch (error) {
    stop(children)
    backend.stop()
    await bridge?.close()
    // A start that failed after the web server came up leaves its port behind otherwise.
    if (closeServer !== null) await closeServer().catch(() => {})
    await lock.release()
    throw error
  }
}
