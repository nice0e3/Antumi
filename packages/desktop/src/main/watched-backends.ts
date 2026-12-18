import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { CoreEndpoint } from '@antumi/protocol'
import { BackendLocation } from '../shared/backend-location'
import { BackendLink } from './linux-backend/backend-link'
import { findSshBackendPlace, sshCoreEndpoint, sshTarget, type SshBackendOptions, type SshBackendPlace } from './ssh/ssh-backend'

// The backend the app was on before it switched, watched while the window is on another one. The
// app restarts to switch, but a server's daemon and core keep running; a tunnel is opened again
// from here, without installing or starting anything, and the watcher reads what happens there.

export type WatchedBackend = { endpoint(): Promise<CoreEndpoint | null>; stop(): void }

// The backend left behind, as the window asks for it: where it is and how to reach it.
export type WatchedBackendRef = {
  location: BackendLocation
  // The local backend has no session; it answers with the endpoint in core.json.
  backend: WatchedBackend
}

// Only an ssh host is watched through a tunnel of its own; this machine's core is found by its
// core.json, and WSL's is not watched for now.
export class WatchedSsh implements WatchedBackend {
  private place: SshBackendPlace | null = null
  private link: BackendLink | null = null

  constructor(private readonly options: SshBackendOptions) {}

  async endpoint(): Promise<CoreEndpoint | null> {
    if (!this.place) {
      const found = await findSshBackendPlace(this.options)
      if (!found.ok) return null
      this.place = found.place
    }
    const endpoint = await sshCoreEndpoint(this.options.host, this.place)
    if (!endpoint) {
      this.link?.stop()
      this.link = null
      return null
    }
    this.link ??= new BackendLink(sshTarget(this.options.host, this.place.destination), this.place, { label: 'ssh', connects: true })
    if (!(await this.link.connect({ corePort: endpoint.port, browserHost: null }))) return null
    const port = this.link.corePort()
    return port === null ? null : { ...endpoint, port }
  }

  stop(): void {
    this.link?.stop()
    this.link = null
    this.place = null
  }
}

const Watched = z.object({ location: BackendLocation })

// Where the backend left behind is kept until the next start reads it. One switch, one file: the
// app watches only the place it came from.
export async function writeWatchedBackend(file: string, location: BackendLocation): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  await writeFile(temporary, JSON.stringify({ location }, null, 2))
  await rename(temporary, file)
}

export async function takeWatchedBackend(file: string): Promise<BackendLocation | null> {
  try {
    const parsed = Watched.parse(JSON.parse(await readFile(file, 'utf8')))
    await rm(file, { force: true })
    return parsed.location
  } catch {
    return null
  }
}

export const NoticeTarget = z.object({
  kind: z.union([z.literal('task'), z.literal('conversation')]),
  id: z.string().min(1).max(200)
})
export type NoticeTarget = z.infer<typeof NoticeTarget>

// What a notification click asked to open, carried across the restart that switching needs.
export function pendingTargetArgument(argv: string[]): NoticeTarget | null {
  const at = argv.indexOf('--open-target')
  if (at < 0 || at + 1 >= argv.length) return null
  try {
    const parsed = NoticeTarget.safeParse(JSON.parse(Buffer.from(argv[at + 1] ?? '', 'base64').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function openTargetArgument(target: NoticeTarget): string {
  return Buffer.from(JSON.stringify(target)).toString('base64')
}
