import type { MobileConnection } from '@antumi/protocol/mobile'
import type { Computer } from './storage'
import type { SshConfig } from './ssh-config'

export type SshTunnel = { id: string; localPort: number }
export type ConnectOptions = { urls: readonly string[]; lateUrls?: Promise<readonly string[]> }
export type SshConnectionDeps = {
  connect: (options: ConnectOptions) => Promise<MobileConnection>
  openTunnel: (config: SshConfig) => Promise<SshTunnel>
  closeTunnel: (tunnel: SshTunnel) => void
  // Start an installed backend when the tunnel is up but its gateway is not listening.
  startBackend?: (tunnel: SshTunnel) => Promise<void>
}

// The hosts first, which win when near; a bridge, which reaches the computer from anywhere, after.
export function computerUrls(computer: Pick<Computer, 'hosts' | 'port' | 'bridges'>): string[] {
  return [...computer.hosts.map((host) => `ws://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${computer.port}/`), ...computer.bridges]
}

export const tunnelUrl = (localPort: number) => `ws://127.0.0.1:${localPort}/`

// Auto: the direct addresses and the tunnel race, and a direct win closes the tunnel. SSH-only: the
// tunnel opens first and is the only address.
export async function connectWithSsh(computer: Computer, deps: SshConnectionDeps): Promise<{ link: MobileConnection; tunnel: SshTunnel | null }> {
  const config = computer.ssh
  if (!config?.enabled) return { link: await deps.connect({ urls: computerUrls(computer) }), tunnel: null }
  // A box, so the tunnel assigned once it opens is still visible after awaiting the link.
  const held: { current: SshTunnel | null } = { current: null }
  let tunnelError: unknown = null
  const opening = deps.openTunnel(config).then((opened) => {
    held.current = opened
    return [tunnelUrl(opened.localPort)]
  }, (error) => {
    tunnelError = error
    throw error
  })
  void opening.catch(() => {})
  if (config.mode === 'ssh') {
    const urls = await opening
    try {
      return { link: await deps.connect({ urls }), tunnel: held.current }
    } catch (error) {
      const tunnel = held.current
      if (!tunnel) throw error
      try {
        if (deps.startBackend) await deps.startBackend(tunnel)
        return { link: await deps.connect({ urls: [tunnelUrl(tunnel.localPort)] }), tunnel }
      } catch (retryError) {
        deps.closeTunnel(tunnel)
        throw retryError
      }
    }
  }
  let link: MobileConnection
  try {
    link = await deps.connect({ urls: computerUrls(computer), lateUrls: opening })
  } catch (error) {
    const tunnel = held.current
    if (tunnel && deps.startBackend) {
      try {
        await deps.startBackend(tunnel)
        return { link: await deps.connect({ urls: [tunnelUrl(tunnel.localPort)] }), tunnel }
      } catch (retryError) {
        deps.closeTunnel(tunnel)
        throw retryError
      }
    }
    if (tunnel) deps.closeTunnel(tunnel)
    // A tunnel still opening when every address failed must not outlive the attempt.
    else void opening.then(() => {
      if (held.current) deps.closeTunnel(held.current)
    }, () => {})
    throw tunnelError ?? error
  }
  if (held.current && link.url !== tunnelUrl(held.current.localPort)) {
    deps.closeTunnel(held.current)
    held.current = null
  } else if (!held.current) {
    // A direct address won before the tunnel was ready; close it as soon as it is.
    void opening.then(() => {
      if (held.current) deps.closeTunnel(held.current)
    }, () => {})
  }
  return { link, tunnel: held.current }
}
