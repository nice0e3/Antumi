import { z } from 'zod'

const SSH_DESTINATION = /^[^-\s][^\s]*$/

// Where the app's backend (daemon and core) runs: on this machine, inside a WSL distro, or on a
// server reached over SSH, with the app as its client (docs/WSL.md, docs/REMOTE.md). Chosen in
// Settings, kept by main, applied at the next start.
export const BackendLocation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }),
  z.object({ kind: z.literal('wsl'), distro: z.string().min(1).max(200) }),
  // What ssh takes as the destination: `user@host` or an alias of ~/.ssh/config. The flag is the
  // user accepting a data home on a shared filesystem for this one server (docs/REMOTE.md).
  z.object({
    kind: z.literal('ssh'),
    host: z.string().min(1).max(255).regex(SSH_DESTINATION),
    allowSharedStorage: z.boolean().optional()
  })
])
export type BackendLocation = z.infer<typeof BackendLocation>

// Two names of the same place: this machine, one distro, or one ssh destination.
export function sameLocation(a: BackendLocation, b: BackendLocation): boolean {
  if (a.kind === 'local' || b.kind === 'local') return a.kind === b.kind
  if (a.kind === 'ssh' || b.kind === 'ssh') return a.kind === 'ssh' && b.kind === 'ssh' && a.host === b.host
  return a.distro === b.distro
}

// A server the user kept in the runtime location picker, with the shared-storage consent it was
// last used with, so switching back to it needs no new prompt.
export const SavedSshServer = z.object({
  host: z.string().min(1).max(255).regex(SSH_DESTINATION),
  // What the user calls it in the picker, in place of the ssh destination.
  name: z.string().trim().max(60).optional(),
  allowSharedStorage: z.boolean().optional()
})
export type SavedSshServer = z.infer<typeof SavedSshServer>

// The renderer asking main to keep or forget a server; saving does not change the running backend.
export const SaveBackendServer = z.object({
  host: z.string().min(1).max(255).regex(SSH_DESTINATION),
  name: z.string().trim().max(60).optional(),
  allowSharedStorage: z.boolean().optional(),
  saved: z.boolean()
})
export type SaveBackendServer = z.infer<typeof SaveBackendServer>

// Why a backend on another Linux machine did not start, whichever reaches it: what that machine
// lacks, or what went wrong putting the backend there.
export const LinuxBackendProblem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('arch'), arch: z.string() }),
  z.object({ kind: z.literal('login-environment') }),
  z.object({ kind: z.literal('node-missing') }),
  z.object({ kind: z.literal('node-old'), version: z.string(), path: z.string() }),
  // No Node new enough there, and the one Antumi installs could not be put there either.
  z.object({ kind: z.literal('node-download'), detail: z.string() }),
  z.object({ kind: z.literal('install'), detail: z.string() }),
  // node-pty does not load there; `detail` is why, ptyNeedsNewerLibc() tells whose problem it is.
  z.object({ kind: z.literal('pty'), detail: z.string() }),
  z.object({ kind: z.literal('start'), detail: z.string() })
])
export type LinuxBackendProblem = z.infer<typeof LinuxBackendProblem>

// node-pty's binding asks for a newer glibc or libstdc++ than the machine has: the one way it fails
// that the machine's owner fixes, by upgrading. Any other way is the package's.
export const ptyNeedsNewerLibc = (detail: string) => /version `(?:GLIBC|GLIBCXX|CXXABI)_[\d.]+' not found/.test(detail)

// Why a backend in WSL did not start, for the renderer to say what to do about it.
export const WslBackendProblem = z.discriminatedUnion('kind', [
  // No wsl.exe, so no WSL on this machine.
  z.object({ kind: z.literal('wsl-unavailable') }),
  // wsl.exe would not say: nothing is known, least of all that the distro is gone.
  z.object({ kind: z.literal('wsl-unknown'), detail: z.string() }),
  z.object({ kind: z.literal('distro-missing'), distro: z.string() }),
  z.object({ kind: z.literal('distro-wsl1'), distro: z.string() }),
  ...LinuxBackendProblem.options
])
export type WslBackendProblem = z.infer<typeof WslBackendProblem>

// Why a backend on an SSH host did not start.
export const SshBackendProblem = z.discriminatedUnion('kind', [
  // No ssh client on this machine.
  z.object({ kind: z.literal('ssh-unavailable') }),
  // The host's key is unknown or changed: the user checks it in a terminal once.
  z.object({ kind: z.literal('ssh-host-key'), detail: z.string() }),
  // No key ssh could log in with and no prompt to ask for one.
  z.object({ kind: z.literal('ssh-auth'), detail: z.string() }),
  z.object({ kind: z.literal('ssh-unreachable'), detail: z.string() }),
  z.object({ kind: z.literal('ssh-shared-storage'), filesystem: z.string() }),
  z.object({ kind: z.literal('os'), os: z.string() }),
  // systemd kills a user's processes when their last session ends, and this user does not linger:
  // the backend would go with the connection.
  z.object({ kind: z.literal('linger') }),
  ...LinuxBackendProblem.options
])
export type SshBackendProblem = z.infer<typeof SshBackendProblem>

const SshStartupStage = z.enum(['probe', 'node', 'managed-node', 'local-node', 'send-node', 'backend', 'install', 'core', 'tunnel', 'connect'])
export type SshStartupStage = z.infer<typeof SshStartupStage>
const SshStartupStep = z.object({ stage: SshStartupStage, at: z.number() })

export const SshStartupProgress = z.object({
  host: z.string(),
  steps: z.tuple([SshStartupStep]).rest(SshStartupStep),
  failure: z.object({ problem: SshBackendProblem, at: z.number(), fellBack: z.boolean() }).nullable(),
  tunnelError: z.string().nullable()
})
export type SshStartupProgress = z.infer<typeof SshStartupProgress>

export type BackendProblem = WslBackendProblem | SshBackendProblem

// Where a backend runs that is not on this machine.
export const RemoteBackend = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('wsl'), distro: z.string() }),
  z.object({ kind: z.literal('ssh'), host: z.string() })
])
export type RemoteBackend = z.infer<typeof RemoteBackend>

// What the renderer knows of where the backend runs: the place, null for this machine, and whether
// this machine reaches its files by a path (here, or a distro's through \\wsl.localhost) or only
// through the backend (a server), which decides the folder dialog, Finder and dropped files.
export const BackendAccess = z.object({ where: RemoteBackend.nullable(), filesHere: z.boolean() })
export type BackendAccess = z.infer<typeof BackendAccess>

export const BackendLocationState = z.object({
  // Whether this app can run its backend in WSL at all: Windows, installed, carrying the archive.
  wsl: z.boolean(),
  // Whether it can run it on an SSH host: installed, carrying the archives, with an ssh client.
  ssh: z.boolean(),
  chosen: BackendLocation,
  // Where the backend this app talks to runs now: the chosen place, or this machine when the one
  // chosen did not start.
  running: z.enum(['local', 'wsl', 'ssh']),
  // The distros to choose from; null when wsl.exe would not say.
  distros: z.array(z.object({ name: z.string(), version: z.union([z.literal(1), z.literal(2)]), isDefault: z.boolean() })).nullable(),
  problem: z.union([WslBackendProblem, SshBackendProblem]).nullable(),
  // Servers kept for the location picker, most recent first. Optional only for a main of before it.
  servers: z.array(SavedSshServer).optional(),
  // A server's backend newer than this app, kept for the other computers using it: this app is
  // the one to update. Null otherwise. Optional only for a main of before it.
  newerBackend: z.string().nullable().optional()
})
export type BackendLocationState = z.infer<typeof BackendLocationState>
