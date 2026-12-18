import { requireOptionalNativeModule, type NativeModule } from 'expo'
import { Platform } from 'react-native'
import type { SshConfig, SshEndpoint } from './ssh-config'

export type SshKeyInfo = { id: string; algorithm: string; fingerprint: string; publicKey: string }
export type SshHostKey = { host: string; port: number; algorithm: string; fingerprint: string; oldFingerprint?: string }
export type SshErrorLayer = 'connect' | 'auth' | 'host-key' | 'forwarding' | 'gateway' | 'internal'
export type SshError = { layer: SshErrorLayer; code: string; message: string; hostKey?: SshHostKey }
export type SshTunnelInfo = { id: string; localPort: number }
export type SshHelperResult = { stdout: string; stderr: string; code: number }

type NativeResult<T> = { ok: true; value: T } | { ok: false; error: SshError }
type NativeEndpoint = {
  host: string
  port: number
  username: string
  auth: { kind: 'key'; keyId: string } | { kind: 'password'; password?: string }
}
type NativeTunnelConfig = {
  endpoint: NativeEndpoint
  jump?: NativeEndpoint
  remoteHost: string
  remotePort: number
}
type TunnelState = { id: string; state: 'opening' | 'open' | 'closed' | 'error'; error?: SshError }
type Events = { tunnelState: (event: TunnelState) => void }

declare class AntumiSshModule extends NativeModule<Events> {
  generateKey(kind: string): Promise<NativeResult<SshKeyInfo>>
  importKey(content: string, passphrase: string | null): Promise<NativeResult<SshKeyInfo>>
  listKeys(): Promise<NativeResult<SshKeyInfo[]>>
  deleteKey(id: string): Promise<NativeResult<null>>
  savePassword(host: string, port: number, username: string, password: string): Promise<NativeResult<null>>
  forgetPassword(host: string, port: number, username: string): Promise<NativeResult<null>>
  openTunnel(config: NativeTunnelConfig): Promise<NativeResult<SshTunnelInfo>>
  closeTunnel(id: string): Promise<NativeResult<null>>
  trustHostKey(host: string, port: number, fingerprint: string): Promise<NativeResult<null>>
  forgetHostKey(host: string, port: number): Promise<NativeResult<null>>
  probeGateway(localPort: number): Promise<NativeResult<boolean>>
  runHelper(id: string, command: string, access: string | null, timeoutMs: number): Promise<NativeResult<SshHelperResult>>
}

const native = Platform.OS === 'android' ? requireOptionalNativeModule<AntumiSshModule>('AntumiSsh') : null
export const sshAvailable = native !== null

export class SshModuleError extends Error {
  constructor(readonly ssh: SshError) {
    super(ssh.message)
    this.name = 'SshModuleError'
  }
}

export function sshError(error: unknown): SshError | null {
  return error instanceof SshModuleError ? error.ssh : null
}

function unwrap<T>(result: NativeResult<T>): T {
  if (result.ok) return result.value
  throw new SshModuleError(result.error)
}

function endpoint(endpoint: SshEndpoint, password?: string): NativeEndpoint {
  return {
    host: endpoint.host,
    port: endpoint.port,
    username: endpoint.username,
    auth: endpoint.auth.kind === 'key'
      ? { kind: 'key', keyId: endpoint.auth.keyId }
      : password === undefined ? { kind: 'password' } : { kind: 'password', password }
  }
}

// The password values are passed in for this connection only; a saved one stays native and is used
// when none is given.
export async function openSshTunnel(config: SshConfig, passwords: { endpoint?: string; jump?: string } = {}): Promise<SshTunnelInfo> {
  if (!native) throw new Error('SSH is not available on this build')
  const jump = config.jump ? endpoint(config.jump, passwords.jump) : undefined
  return unwrap(await native.openTunnel({
    endpoint: endpoint(config.endpoint, passwords.endpoint),
    ...(jump ? { jump } : {}),
    remoteHost: '127.0.0.1',
    remotePort: config.gatewayPort
  }))
}

export async function closeSshTunnel(id: string): Promise<void> {
  if (native) unwrap(await native.closeTunnel(id))
}

export async function probeSshGateway(localPort: number): Promise<boolean> {
  return native ? unwrap(await native.probeGateway(localPort)) : false
}

// Only the helper's fixed commands; the phone never asks the server for a shell.
export async function runSshHelper(
  tunnelId: string,
  command: 'status' | 'start' | 'pair',
  access?: 'operate' | 'view',
  timeoutMs = 90_000
): Promise<SshHelperResult> {
  if (!native) throw new Error('SSH is not available on this build')
  return unwrap(await native.runHelper(tunnelId, command, access ?? null, timeoutMs))
}

export async function trustSshHostKey(key: SshHostKey): Promise<void> {
  if (native) unwrap(await native.trustHostKey(key.host, key.port, key.fingerprint))
}

export async function forgetSshHostKey(host: string, port: number): Promise<void> {
  if (native) unwrap(await native.forgetHostKey(host, port))
}

export async function saveSshPassword(endpoint: SshEndpoint, password: string): Promise<void> {
  if (native) unwrap(await native.savePassword(endpoint.host, endpoint.port, endpoint.username, password))
}

export async function forgetSshPassword(endpoint: SshEndpoint): Promise<void> {
  if (native) unwrap(await native.forgetPassword(endpoint.host, endpoint.port, endpoint.username))
}

export async function generateSshKey(): Promise<SshKeyInfo> {
  if (!native) throw new Error('SSH is not available on this build')
  return unwrap(await native.generateKey('ed25519'))
}

export async function importSshKey(content: string, passphrase: string | null): Promise<SshKeyInfo> {
  if (!native) throw new Error('SSH is not available on this build')
  return unwrap(await native.importKey(content, passphrase))
}

export async function listSshKeys(): Promise<SshKeyInfo[]> {
  return native ? unwrap(await native.listKeys()) : []
}

export async function deleteSshKey(id: string): Promise<void> {
  if (native) unwrap(await native.deleteKey(id))
}
