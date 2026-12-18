import { join } from 'node:path'
import { compareVersions, type CoreEndpoint } from '@antumi/protocol'
import { sshControlDir } from '@antumi/protocol/node'
import { readBackendLocation, writeBackendLocation } from '../../../desktop/src/main/backend-location'
import { readSavedServers, SAVED_SERVER_LIMIT, writeSavedServers } from '../../../desktop/src/main/backend-servers'
import type { BackendFiles } from '../../../desktop/src/main/linux-backend/backend-elsewhere'
import { bundledLinuxBackend, type LinuxArch } from '../../../desktop/src/main/linux-backend/bundled-archive'
import type { LinuxBackendArchive } from '../../../desktop/src/main/linux-backend/linux-backend'
import { fetchNodeInto } from '../../../desktop/src/main/linux-backend/managed-node'
import { nodeSshHost, sshExecutable } from '../../../desktop/src/main/ssh/ssh-command'
import { SshSession } from '../../../desktop/src/main/ssh/ssh-session'
import type {
  BackendAccess,
  BackendLocation,
  BackendLocationState,
  RemoteBackend,
  SaveBackendServer,
  SavedSshServer,
  SshBackendProblem
} from '../../../desktop/src/shared/backend-location'

// Where the host's backend runs: this machine's, or a server's over SSH (docs/REMOTE.md), the
// user's choice read at start and switched live from the settings page. A choice that will not
// start falls back to this machine's, saying why; the fallback answers through the same tunnel
// rules as the desktop app's (app-backend.ts there), minus what the shell has no part in.

// The remote session the host talks through, as the supervisor needs it; the real one is
// ssh-session's, tests stand theirs in.
export interface RemoteSession {
  readonly where: RemoteBackend
  start(): Promise<SshBackendProblem | null>
  endpoint(): Promise<CoreEndpoint | null>
  coreVersion(): string | null
  files(): BackendFiles | null
  stop(): void
}

export type HostBackendOptions = {
  version: string
  // The antumi home (~/.antumi), where the choice and the servers are kept.
  home: string
  // Where the local backend's programs run from; the remote backend's archives sit beside it.
  backendDir: string
  // Starts (or adopts) this machine's backend and waits for core to answer.
  startLocal(): Promise<CoreEndpoint>
  // Builds the session for a chosen server; tests stand theirs in.
  makeSession?(destination: string, allowSharedStorage: boolean): RemoteSession
  // The system's ssh by its absolute path, or null without one; tests stand theirs in.
  sshClient?(): string | null
  log?(line: string): void
}

// A move of the remote endpoint the host must publish again; the poll finds it within this.
const POLL_MS = 2000

const sameEndpoint = (a: CoreEndpoint, b: CoreEndpoint): boolean => a.port === b.port && a.token === b.token

export class HostBackend {
  private readonly options: HostBackendOptions
  private chosen: BackendLocation = { kind: 'local' }
  private servers: SavedSshServer[] = []
  private session: RemoteSession | null = null
  private local: CoreEndpoint | null = null
  private problem: SshBackendProblem | null = null
  private begun: Promise<void> | null = null
  private serversLoaded = false
  private switching = false
  private last: CoreEndpoint | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(options: HostBackendOptions) {
    this.options = options
  }

  private get locationFile(): string {
    return join(this.options.home, 'backend.json')
  }

  private get serversFile(): string {
    return join(this.options.home, 'servers.json')
  }

  // The archive a server of this architecture takes, where the runtime carries it; null without.
  private async archive(arch: LinuxArch): Promise<LinuxBackendArchive | null> {
    return bundledLinuxBackend(join(this.options.backendDir, '..'), arch)
  }

  private async begin(): Promise<void> {
    await this.loadServers()
    this.chosen = await readBackendLocation(this.locationFile)
    if (this.chosen.kind !== 'ssh') return
    const session = this.makeSession(this.chosen.host, this.chosen.allowSharedStorage === true)
    const problem = await session.start()
    if (problem === null) {
      const endpoint = await session.endpoint()
      if (endpoint !== null) {
        this.session = session
        return
      }
      session.stop()
      this.problem = { kind: 'start', detail: 'core did not answer' }
      return
    }
    this.problem = problem
    session.stop()
    this.options.log?.(`[antumi] the backend on ${this.chosen.host} did not start: ${JSON.stringify(problem)}`)
  }

  private makeSession(destination: string, allowSharedStorage: boolean): RemoteSession {
    if (this.options.makeSession !== undefined) return this.options.makeSession(destination, allowSharedStorage)
    return new SshSession({
      destination,
      version: this.options.version,
      archive: (arch) => this.archive(arch),
      host: nodeSshHost(sshControlDir(this.options.home)),
      fetchNode: fetchNodeInto(join(this.options.home, 'cache', 'node')),
      allowSharedStorage,
      ...(this.options.log !== undefined ? { log: this.options.log } : {}),
      report: (stage) => this.options.log?.(`[antumi] ${destination}: ${stage}`)
    })
  }

  // The core the host should publish now: the chosen server's once it answers, this machine's
  // otherwise. A session that went (the server rebooted) answers null only until it is back, so
  // the endpoint it last had keeps being published and the poll names the new one when it returns;
  // this machine's is started only where no session was left.
  async endpoint(): Promise<CoreEndpoint> {
    await (this.begun ??= this.begin())
    if (this.session !== null) {
      const endpoint = await this.session.endpoint()
      if (endpoint !== null) {
        this.last = endpoint
        return endpoint
      }
      if (this.last !== null) return this.last
    }
    this.local ??= await this.options.startLocal()
    return this.local
  }

  // Where the backend runs when not this machine, for the handshake to say.
  remote(): { kind: 'ssh'; host: string } | null {
    const session = this.session
    if (session === null) return null
    return session.where.kind === 'ssh' ? session.where : null
  }

  // Tells of endpoint moves, found by polling the session; the local backend's never move while
  // the host lives. Returns what stops the polling.
  watch(onChange: (endpoint: CoreEndpoint) => void): () => void {
    this.timer ??= setInterval(() => {
      void this.tick(onChange).catch(() => {})
    }, POLL_MS)
    return () => {
      if (this.timer === null) return
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async tick(onChange: (endpoint: CoreEndpoint) => void): Promise<void> {
    if (this.switching || this.session === null) return
    const endpoint = await this.session.endpoint()
    if (endpoint === null || (this.last !== null && sameEndpoint(this.last, endpoint))) return
    this.last = endpoint
    onChange(endpoint)
  }

  async state(): Promise<BackendLocationState> {
    await (this.begun ??= this.begin())
    return {
      wsl: false,
      ssh: await this.sshSupported(),
      chosen: this.chosen,
      running: this.session !== null ? 'ssh' : 'local',
      distros: null,
      problem: this.problem,
      servers: this.servers,
      newerBackend: this.newerBackend()
    }
  }

  private async sshSupported(): Promise<boolean> {
    const client = this.options.sshClient !== undefined ? this.options.sshClient() : sshExecutable(nodeSshHost(null))
    if (client === null) return false
    return (await this.archive('x64')) !== null || (await this.archive('arm64')) !== null
  }

  // The version of a backend newer than this app, which a server several apps reach keeps.
  private newerBackend(): string | null {
    const version = this.session?.coreVersion() ?? null
    return version !== null && compareVersions(version, this.options.version) > 0 ? version : null
  }

  // The running backend's files where this machine has no path to them, or null when they are
  // this machine's own; a preview asks this rather than guessing from the choice.
  async files(): Promise<BackendFiles | null> {
    await (this.begun ??= this.begin())
    return this.session?.files() ?? null
  }

  async access(): Promise<BackendAccess> {
    await (this.begun ??= this.begin())
    const remote = this.remote()
    return remote !== null ? { where: remote, filesHere: false } : { where: null, filesHere: true }
  }

  // Saves the choice and moves to it live: the new backend is brought up before the old one is
  // let go, so the page keeps working until the handshake names the new core. One that will not
  // start leaves the old running, with the problem for the settings page. The file is written only
  // after what it replaces has been started, so a first choice is not started twice over.
  async choose(location: BackendLocation): Promise<void> {
    await (this.begun ??= this.begin())
    await writeBackendLocation(this.locationFile, location)
    this.chosen = location
    if (location.kind === 'ssh') await this.rememberServer(location)
    this.switching = true
    try {
      await this.switchTo(location)
    } finally {
      this.switching = false
    }
  }

  private async switchTo(location: BackendLocation): Promise<void> {
    if (location.kind !== 'ssh') {
      const endpoint = await this.options.startLocal()
      const old = this.session
      this.session = null
      this.problem = null
      this.local = endpoint
      old?.stop()
      this.last = endpoint
      return
    }
    const session = this.makeSession(location.host, location.allowSharedStorage === true)
    const problem = await session.start()
    let endpoint: CoreEndpoint | null = null
    if (problem === null) endpoint = await session.endpoint()
    if (problem === null && endpoint !== null) {
      const old = this.session
      this.session = session
      this.problem = null
      old?.stop()
      this.last = endpoint
      return
    }
    session.stop()
    this.problem = problem ?? { kind: 'start', detail: 'core did not answer' }
    this.options.log?.(`[antumi] the backend on ${location.host} did not start: ${JSON.stringify(this.problem)}`)
    if (this.session === null) {
      // Nothing to fall back on but this machine's, as at a start that failed.
      this.local ??= await this.options.startLocal()
    }
  }

  // A saved server keeps the consent it was last used with, so switching back needs no new prompt.
  private async rememberServer(location: Extract<BackendLocation, { kind: 'ssh' }>): Promise<void> {
    await this.loadServers()
    if (!this.servers.some((server) => server.host === location.host)) return
    this.servers = this.servers.map((server) => server.host === location.host
      ? {
          host: server.host,
          ...(server.name !== undefined ? { name: server.name } : {}),
          ...(location.allowSharedStorage === true ? { allowSharedStorage: true } : {})
        }
      : server)
    await writeSavedServers(this.serversFile, this.servers)
  }

  // Keep or forget a server for the picker; this changes no running backend.
  async setServerSaved(request: SaveBackendServer): Promise<SavedSshServer[]> {
    await this.loadServers()
    const existing = this.servers.find((saved) => saved.host === request.host)
    // A name left out keeps the one it had; an empty one takes it away.
    const name = request.name === undefined ? existing?.name : request.name.trim() || undefined
    const allow = request.allowSharedStorage === undefined ? existing?.allowSharedStorage === true : request.allowSharedStorage === true
    const server: SavedSshServer = {
      host: request.host,
      ...(name !== undefined ? { name } : {}),
      ...(allow ? { allowSharedStorage: true } : {})
    }
    this.servers = request.saved
      ? [server, ...this.servers.filter((saved) => saved.host !== request.host)].slice(0, SAVED_SERVER_LIMIT)
      : this.servers.filter((saved) => saved.host !== request.host)
    await writeSavedServers(this.serversFile, this.servers)
    return this.servers
  }

  private async loadServers(): Promise<void> {
    if (this.serversLoaded) return
    this.servers = await readSavedServers(this.serversFile)
    this.serversLoaded = true
  }

  // Lets go of the tunnel; the server's backend runs on, as this machine's does.
  stop(): void {
    this.session?.stop()
    this.session = null
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
