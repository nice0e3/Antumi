import type { RemoteBackend, SshBackendProblem, SshStartupStage } from '../../shared/backend-location'
import type { BackendElsewhere, BackendFiles } from '../linux-backend/backend-elsewhere'
import { BackendLink } from '../linux-backend/backend-link'
import type { LinuxArch } from '../linux-backend/bundled-archive'
import type { LinuxBackendArchive } from '../linux-backend/linux-backend'
import type { FetchNode } from '../linux-backend/managed-node'
import { BackendSession, type BackendSessionParts } from '../linux-backend/backend-session'
import { ensureSshBackend, replaceOldSshDaemon, sshCoreEndpoint, sshTarget, type SshBackendPlace } from './ssh-backend'
import type { SshHost } from './ssh-command'
import { sshFiles } from './ssh-files'

// The app's side of a backend on an SSH host. Its paths are the server's, which nothing on this
// machine opens: what a path would be used for here goes through core instead (docs/REMOTE.md 路径和文件).

export type SshSessionOptions = {
  destination: string
  version: string
  archive(arch: LinuxArch): Promise<LinuxBackendArchive | null>
  host: SshHost
  fetchNode?: FetchNode | null
  allowSharedStorage?: boolean
  log?: (line: string) => void
  report?: (stage: SshStartupStage) => void
  reportProblem?: (problem: SshBackendProblem) => void
  reportTunnelError?: (detail: string | null) => void
}

export type SshSessionParts = BackendSessionParts<SshSessionOptions, SshBackendPlace, SshBackendProblem>

function realParts({ host, reportTunnelError }: SshSessionOptions): SshSessionParts {
  return {
    async ensure(options) {
      const result = await ensureSshBackend(options).catch((error: unknown) => ({
        ok: false as const, problem: { kind: 'start' as const, detail: String(error) }
      }))
      if (!result.ok) options.reportProblem?.(result.problem)
      return result
    },
    coreEndpoint: (place) => sshCoreEndpoint(host, place),
    replaceDaemon: (place, version) => replaceOldSshDaemon(host, place, version),
    link: (place, log) => new BackendLink(sshTarget(host, place.destination), place, { label: 'ssh', connects: true, ...(log ? { log } : {}), ...(reportTunnelError ? { onError: reportTunnelError } : {}) }),
    now: () => Date.now()
  }
}

export class SshSession extends BackendSession<SshSessionOptions, SshBackendPlace, SshBackendProblem> implements BackendElsewhere {
  private readonly serverFiles: BackendFiles

  constructor(options: SshSessionOptions, parts: SshSessionParts = realParts(options)) {
    super(options, parts)
    this.serverFiles = sshFiles(options.host, options.destination, () => this.place?.home ?? null)
  }

  get where(): RemoteBackend {
    return { kind: 'ssh', host: this.options.destination }
  }

  // No path of this machine's is one the server reads, nor the other way round.
  toBackendPath(_local: string): null {
    return null
  }

  fromBackendPath(_path: string): null {
    return null
  }

  dialogStart(): undefined {
    return undefined
  }

  files(): BackendFiles {
    return this.serverFiles
  }
}
