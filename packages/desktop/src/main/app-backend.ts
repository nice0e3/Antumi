import type { SpawnOptions } from 'node:child_process'
import { join } from 'node:path'
import { compareVersions, type CoreEndpoint } from '@antumi/protocol'
import { antumiPaths, isProcessAlive, readCoreEndpoint, sshControlDir } from '@antumi/protocol/node'
import type { BackendAccess, BackendLocation, BackendLocationState, BackendProblem, SaveBackendServer, SavedSshServer, SshStartupProgress, SshStartupStage } from '../shared/backend-location'
import { ensureBackend, replaceOldDaemon, restoreCore } from './backend'
import { readBackendLocation, writeBackendLocation } from './backend-location'
import { readSavedServers, SAVED_SERVER_LIMIT, writeSavedServers } from './backend-servers'
import { backendAccess, type BackendElsewhere, type BackendFiles } from './linux-backend/backend-elsewhere'
import { bundledLinuxBackend, type LinuxArch } from './linux-backend/bundled-archive'
import type { LinuxBackendArchive } from './linux-backend/linux-backend'
import { fetchNodeInto } from './linux-backend/managed-node'
import { nodeSshHost, sshExecutable } from './ssh/ssh-command'
import { SshSession } from './ssh/ssh-session'
import { listDistros } from './wsl/wsl-distros'
import { WslSession } from './wsl/wsl-session'
import { WatchedSsh, type WatchedBackend } from './watched-backends'

// The backend this app talks to, wherever the user chose to run it: on this machine as ever, in a
// WSL distro (docs/WSL.md) or on a server over SSH (docs/REMOTE.md), with this machine's as what it
// falls back to when the chosen one will not start. The rest of main asks here what the backend
// can do (BackendElsewhere), never which kind it is.

export type AppBackendOptions = {
  // The user's choice, beside the app's other preferences.
  locationFile: string
  // The servers kept for the location picker, beside the choice.
  serversFile: string
  // The browser host's file when core is not on this machine to read the usual one.
  privateHostFile: string
  version: string
  packaged: boolean
  platform: NodeJS.Platform
  resources: string
  // Where the Linux archives are in a build that does not carry them: one made from source, pointed
  // at pack-linux-backend's output to try a remote backend.
  linuxBackendFolder?: string
  // An ssh config in place of ~/.ssh/config, from source only: to reach a throwaway server.
  sshConfig?: string
  // Where Node archives fetched for a machine that cannot download them itself are kept.
  nodeCache: string
  onSshStartup?: (progress: SshStartupProgress) => void
  onCoreReady?: (endpoint: CoreEndpoint) => void
}


const RESTORE_CHECK_MS = 5_000

export class AppBackend {
  private chosen: BackendLocation = { kind: 'local' }
  private servers: SavedSshServer[] = []
  private serversLoaded = false
  private session: BackendElsewhere | null = null
  private problem: BackendProblem | null = null
  private decided: Promise<void> | null = null
  private started: Promise<void> | null = null
  private restoring: Promise<void> | null = null
  private restoreChecked = 0
  private sshProgress: SshStartupProgress | null = null

  constructor(private readonly options: AppBackendOptions) {}

  // The archive a Linux machine of this architecture takes, where the installer put it; null in a
  // build without it.
  private linuxArchive(arch: LinuxArch): Promise<LinuxBackendArchive | null> {
    if (this.options.packaged) return bundledLinuxBackend(this.options.resources, arch)
    const folder = this.options.linuxBackendFolder
    return folder ? bundledLinuxBackend(folder, arch, '') : Promise.resolve(null)
  }

  // The archive a WSL distro takes; null off Windows or in a build without it.
  private archive(): Promise<LinuxBackendArchive | null> {
    return this.options.platform === 'win32' ? this.linuxArchive('x64') : Promise.resolve(null)
  }

  private async sshSupported(): Promise<boolean> {
    if (!sshExecutable(nodeSshHost(null))) return false
    return (await this.linuxArchive('x64')) !== null || (await this.linuxArchive('arm64')) !== null
  }

  // Starts the backend where the user chose, once. One in WSL that will not start leaves the app
  // on this machine's, and `state` saying why.
  start(): Promise<void> {
    this.started ??= this.decide().then(async () => {
      if (this.session) {
        const endpoint = await this.session.endpoint().catch(() => null)
        if (endpoint) this.options.onCoreReady?.(endpoint)
        return
      }
      await ensureBackend(this.options.onCoreReady)
    })
    return this.started
  }

  // Which backend this is: the one in WSL once it runs, else this machine's.
  private decide(): Promise<void> {
    this.decided ??= (async () => {
      await this.loadServers()
      this.chosen = await readBackendLocation(this.options.locationFile)
      const chosen = this.chosen
      let session: BackendElsewhere
      if (chosen.kind === 'wsl') {
        const archive = await this.archive()
        if (!archive) return
        session = new WslSession({ distro: chosen.distro, version: this.options.version, archive, fetchNode: fetchNodeInto(this.options.nodeCache) })
      } else if (chosen.kind === 'ssh') {
        const real = nodeSshHost(sshControlDir(antumiPaths().home))
        const config = this.options.packaged ? undefined : this.options.sshConfig
        const host = config ? { ...real, spawn: (file: string, args: string[], spawnOptions: SpawnOptions) => real.spawn(file, ['-F', config, ...args], spawnOptions) } : real
        session = new SshSession({
          destination: chosen.host,
          version: this.options.version,
          archive: (arch) => this.linuxArchive(arch),
          host,
          fetchNode: fetchNodeInto(this.options.nodeCache),
          allowSharedStorage: chosen.allowSharedStorage === true,
          report: (stage) => this.reportSshStage(chosen.host, stage),
          reportProblem: (problem) => {
            if (this.sshProgress) this.publishSshStartup({
              ...this.sshProgress,
              failure: { problem, at: Date.now(), fellBack: this.session === null }
            })
          },
          reportTunnelError: (detail) => {
            const progress = this.sshProgress
            const stage = progress?.steps.at(-1)?.stage
            if (progress && (stage === 'tunnel' || stage === 'connect') && detail !== progress.tunnelError) {
              this.publishSshStartup({ ...progress, tunnelError: detail })
            }
          }
        })
      } else {
        return
      }
      this.problem = await session.start()
      if (!this.problem) {
        this.session = session
        return
      }
      console.error(`[antumi] the backend at ${JSON.stringify(chosen)} did not start: ${JSON.stringify(this.problem)}`)
      session.stop()
    })()
    return this.decided
  }

  // Available before decide() finishes, including to a renderer that opened midway through startup.
  sshStartup(): SshStartupProgress | null {
    return this.sshProgress
  }

  private reportSshStage(host: string, stage: SshStartupStage): void {
    const step = { stage, at: Date.now() }
    const current = this.sshProgress
    this.publishSshStartup({
      host,
      steps: stage === 'probe' || !current ? [step] : [...current.steps, step],
      failure: null,
      tunnelError: null
    })
  }

  private publishSshStartup(progress: SshStartupProgress): void {
    this.sshProgress = progress
    this.options.onSshStartup?.(progress)
  }

  // Re-read on every call: core rewrites its endpoint with a new port/token on restart. Nothing
  // until it is known which backend this is: the renderer must not find this machine's core while
  // the chosen one is still starting.
  async coreEndpoint(): Promise<CoreEndpoint | null> {
    await this.decide()
    if (!this.session) {
      const endpoint = await readCoreEndpoint()
      // Drop a stale core.json whose process has already exited so renderers wait for the new
      // core instead of stalling ~2s on Windows TCP ECONNREFUSED and entering backoff.
      if (endpoint && endpoint.pid > 0 && !isProcessAlive(endpoint.pid)) return null
      return endpoint
    }
    const endpoint = await this.session.endpoint()
    const progress = this.sshProgress
    if (endpoint && progress?.steps.at(-1)?.stage === 'tunnel') this.reportSshStage(progress.host, 'connect')
    return endpoint
  }

  // Asked while a window looks for core, which it does only without one: brings back this machine's
  // core if it went away after launch. Not before the launch's own start, and at most every few
  // seconds however many windows retry.
  restoreCore(): void {
    if (!this.started || this.restoring || Date.now() - this.restoreChecked < RESTORE_CHECK_MS) return
    this.restoring = this.started
      .then(() => (this.session ? undefined : restoreCore(this.options.onCoreReady)))
      .catch((error: unknown) => console.error('[antumi] core was not started again', error))
      .finally(() => {
        this.restoring = null
        this.restoreChecked = Date.now()
      })
  }

  async replaceOldDaemon(): Promise<void> {
    await this.decide()
    await (this.session ? this.session.replaceOldDaemon() : replaceOldDaemon())
  }

  // Where the browser host says it listens. Core elsewhere is told through the tunnel instead, and
  // a core of this machine, left running from before, must not find the host as its own.
  browserHostFile(): string {
    return this.session ? this.options.privateHostFile : antumiPaths().browserHostFile
  }

  browserHostStarted(host: { port: number; token: string }): void {
    this.session?.setBrowserHost(host)
  }

  // Where the backend runs, and whether this machine reaches its files, for the renderer.
  access(): BackendAccess {
    return backendAccess(this.session)
  }

  // A path chosen on this machine as core names it; null for one core cannot reach.
  toBackendPath(path: string): string | null {
    return this.session ? this.session.toBackendPath(path) : path
  }

  // A path core named as this machine opens it; null for one with no spelling here.
  fromBackendPath(path: string): string | null {
    return this.session ? this.session.fromBackendPath(path) : path
  }

  // Where a folder dialog opens when the renderer names no place; the system's own choice when
  // undefined.
  dialogStart(): string | undefined {
    return this.session?.dialogStart()
  }

  // The backend's files where this machine has no path to them, read and put through its way
  // there; null where it opens them by path (this machine, WSL).
  files(): BackendFiles | null {
    return this.session?.files() ?? null
  }

  // The proxy the built-in browser goes out through, so a page reaches what the backend's machine
  // does (a dev server on its localhost); null where it goes out from here.
  async browserProxy(): Promise<string | null> {
    await this.decide()
    const port = this.session ? await this.session.socksPort() : null
    return port === null ? null : `socks5://127.0.0.1:${port}`
  }

  async state(): Promise<BackendLocationState> {
    await this.decide()
    const wsl = (await this.archive()) !== null
    const listed = wsl ? await listDistros() : null
    return {
      wsl,
      ssh: await this.sshSupported(),
      chosen: this.chosen,
      servers: this.servers,
      running: this.session?.where.kind ?? 'local',
      newerBackend: this.newerBackend(),
      distros: listed?.status === 'ok' ? listed.distros.map(({ name, version, isDefault }) => ({ name, version, isDefault })) : wsl ? null : [],
      problem: this.problem
    }
  }

  // The version of a backend newer than this app, which a server several apps reach keeps.
  private newerBackend(): string | null {
    const version = this.session?.coreVersion() ?? null
    return version && compareVersions(version, this.options.version) > 0 ? version : null
  }

  // Kept for the next start: the app talks to one backend for as long as it runs.
  async choose(location: BackendLocation): Promise<void> {
    await writeBackendLocation(this.options.locationFile, location)
    this.chosen = location
    if (location.kind === 'ssh') await this.rememberServer(location)
  }

  // A saved server keeps the consent it was last used with, so switching back needs no new prompt.
  private async rememberServer(location: Extract<BackendLocation, { kind: 'ssh' }>): Promise<void> {
    await this.loadServers()
    if (!this.servers.some((server) => server.host === location.host)) return
    this.servers = this.servers.map((server) => server.host === location.host
      ? {
          host: server.host,
          ...(server.name ? { name: server.name } : {}),
          ...(location.allowSharedStorage === true ? { allowSharedStorage: true } : {})
        }
      : server)
    await writeSavedServers(this.options.serversFile, this.servers)
  }

  private async loadServers(): Promise<void> {
    if (this.serversLoaded) return
    this.servers = await readSavedServers(this.options.serversFile)
    this.serversLoaded = true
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
      ...(name ? { name } : {}),
      ...(allow ? { allowSharedStorage: true } : {})
    }
    this.servers = request.saved
      ? [server, ...this.servers.filter((saved) => saved.host !== request.host)].slice(0, SAVED_SERVER_LIMIT)
      : this.servers.filter((saved) => saved.host !== request.host)
    await writeSavedServers(this.options.serversFile, this.servers)
    return this.servers
  }

  // What the user calls a kept server, for notifications about it.
  serverName(host: string): string | undefined {
    return this.servers.find((server) => server.host === host)?.name
  }

  // Where this app actually talks to, after a chosen one that would not start fell back here.
  async runningLocation(): Promise<BackendLocation> {
    await this.decide()
    const where = this.session?.where
    if (!where) return { kind: 'local' }
    if (where.kind === 'wsl') return { kind: 'wsl', distro: where.distro }
    const consent = this.chosen.kind === 'ssh' && this.chosen.host === where.host
      ? this.chosen.allowSharedStorage === true
      : this.servers.find((server) => server.host === where.host)?.allowSharedStorage === true
    return { kind: 'ssh', host: where.host, ...(consent ? { allowSharedStorage: true } : {}) }
  }

  // A backend this app is not on, only to be watched: it is never installed or started here. Null
  // where there is nothing to watch yet, as inside WSL.
  watch(location: BackendLocation): WatchedBackend | null {
    if (location.kind === 'local') return { endpoint: () => readCoreEndpoint(), stop: () => {} }
    if (location.kind !== 'ssh') return null
    const real = nodeSshHost(sshControlDir(antumiPaths().home))
    const config = this.options.packaged ? undefined : this.options.sshConfig
    const host = config ? { ...real, spawn: (file: string, args: string[], spawnOptions: SpawnOptions) => real.spawn(file, ['-F', config, ...args], spawnOptions) } : real
    return new WatchedSsh({
      destination: location.host,
      version: this.options.version,
      archive: (arch) => this.linuxArchive(arch),
      host,
      fetchNode: fetchNodeInto(this.options.nodeCache),
      allowSharedStorage: location.allowSharedStorage === true
    })
  }

  // Lets go of the tunnel to a backend elsewhere; daemon and core run on wherever they are.
  stop(): void {
    this.session?.stop()
  }
}
