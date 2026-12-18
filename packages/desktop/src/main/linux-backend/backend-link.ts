import type { ChildProcess } from 'node:child_process'
import { BROWSER_HOST_PROTOCOL_VERSION, connectTunnelHelper, type TunnelHelperLink } from '@antumi/protocol/node'
import type { LinuxBackendPlace } from './linux-backend'
import type { LinuxTarget } from './linux-target'
import { startSocksEntry, type SocksEntry } from './socks-entry'

// The loopback connections between the app and a backend on another Linux machine, carried over
// the stdio of one tunnel helper there (docs/WSL.md 连接, docs/REMOTE.md): core reaches the
// browser host through it, and the UI reaches core through it, neither 127.0.0.1 reaching the other.

// What the tunnel joins: core's port there, and the browser host's here once it is up.
export type BackendLinkEnds = { corePort: number; browserHost: { port: number; token: string } | null }

export type BackendLinkOptions = {
  // Names the machine in what is logged: "WSL", "ssh".
  label?: string
  // Whether the helper also connects to any host and port from there, for the built-in browser.
  connects?: boolean
  log?: (line: string) => void
  onError?: (detail: string | null) => void
  // How long after the helper went before it is started again; doubles up to a minute.
  retryMs?: number
}

const sameEnds = (a: BackendLinkEnds | null, b: BackendLinkEnds) =>
  a !== null && a.corePort === b.corePort && a.browserHost?.port === b.browserHost?.port && a.browserHost?.token === b.browserHost?.token

export class BackendLink {
  private ends: BackendLinkEnds | null = null
  private child: ChildProcess | null = null
  private link: TunnelHelperLink | null = null
  private retry: NodeJS.Timeout | null = null
  private failures = 0
  // Counts starts, so what an earlier helper reports late is told from the current one's.
  private run = 0
  private stopped = false
  private socks: Promise<SocksEntry> | null = null

  constructor(private readonly target: LinuxTarget, private readonly place: LinuxBackendPlace, private readonly options: BackendLinkOptions = {}) {}

  // The port on this machine that reaches core through the tunnel; null while it is down.
  corePort(): number | null {
    return this.link?.localPort ?? null
  }

  // Brings the tunnel to these ends, leaving one that already joins them as it is. A helper that
  // goes is started again by itself; false when this start did not come up.
  async connect(ends: BackendLinkEnds): Promise<boolean> {
    if (this.stopped) return false
    if (sameEnds(this.ends, ends) && this.link) return true
    this.ends = ends
    this.drop()
    const run = ++this.run
    const log = this.options.log ?? ((line: string) => console.error(line))
    const label = this.options.label ?? 'backend'
    let child: ChildProcess
    try {
      child = this.target.spawn([this.place.node, `${this.place.dir}/backend-tunnel.mjs`])
    } catch (error) {
      log(`[antumi] the ${label} tunnel did not start: ${String(error)}`)
      this.options.onError?.(String(error))
      this.again(run)
      return false
    }
    this.child = child
    child.stderr?.on('data', (chunk: Buffer) => log(chunk.toString().trimEnd()))
    child.on('error', (error) => log(`[antumi] the ${label} tunnel: ${String(error)}`))
    if (!child.stdout || !child.stdin) return false
    try {
      const link = await connectTunnelHelper({
        fromHelper: child.stdout,
        toHelper: child.stdin,
        config: {
          dial: { port: ends.corePort },
          ...(this.options.connects ? { connect: true as const } : {}),
          // The file core reads to find the browser host, naming the helper's port in its place.
          ...(ends.browserHost ? { listen: { endpointFile: `${this.place.home}/.antumi/browser/host.json`, endpoint: { token: ends.browserHost.token, protocolVersion: BROWSER_HOST_PROTOCOL_VERSION } } } : {})
        },
        ...(ends.browserHost ? { appPort: ends.browserHost.port } : {})
      })
      if (run !== this.run) {
        link.close()
        child.kill()
        return false
      }
      this.link = link
      this.failures = 0
      this.options.onError?.(null)
      void link.closed.then((reason) => {
        if (run !== this.run) return
        if (reason) {
          log(`[antumi] the ${label} tunnel broke: ${reason.message}`)
          this.options.onError?.(reason.message)
        }
        this.drop()
        this.again(run)
      })
      return true
    } catch (error) {
      if (run !== this.run) return false
      log(`[antumi] the ${label} tunnel did not come up: ${String(error)}`)
      this.options.onError?.(String(error))
      this.drop()
      this.again(run)
      return false
    }
  }

  // A SOCKS5 proxy here whose connections are made from there, for as long as the link runs:
  // the same port across the helper's restarts, so what is set to use it need not change.
  socksPort(): Promise<number> {
    this.socks ??= startSocksEntry((host, port, socket) => {
      if (this.link) this.link.connect(host, port, socket)
      else socket.destroy()
    })
    return this.socks.then((entry) => entry.port)
  }

  // The helper leaves as its stdin closes, taking the browser host's file there with it.
  stop(): void {
    this.stopped = true
    this.run += 1
    this.drop()
    void this.socks?.then((entry) => entry.close())
  }

  private drop(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    this.link?.close()
    this.link = null
    this.child?.stdin?.end()
    this.child?.kill()
    this.child = null
  }

  private again(run: number): void {
    const ends = this.ends
    if (this.stopped || run !== this.run || !ends) return
    const wait = Math.min((this.options.retryMs ?? 1000) * 2 ** this.failures, 60_000)
    this.failures += 1
    this.retry = setTimeout(() => {
      this.retry = null
      if (run !== this.run) return
      this.ends = null
      void this.connect(ends)
    }, wait)
    this.retry.unref()
  }
}
