import { describe, expect, it, vi } from 'vitest'
import type { MobileConnection } from '@antumi/protocol/mobile'
import type { Computer } from './storage'
import type { SshConfig } from './ssh-config'
import { computerUrls, connectWithSsh, tunnelUrl, type SshTunnel } from './ssh-connection'

const config: SshConfig = {
  enabled: true,
  mode: 'auto',
  gatewayPort: 7820,
  endpoint: { host: 'srv', port: 22, username: 'u', auth: { kind: 'key', keyId: 'k' } }
}
const base: Computer = {
  key: 'c', name: 'PC', port: 7820, hosts: ['10.0.0.2'], bridges: [],
  deviceId: null, access: null, pairedAt: 1, lastOnlineAt: null
}

function link(url: string): MobileConnection {
  return { url, close() {} } as unknown as MobileConnection
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

describe('computer URLs', () => {
  it('brackets IPv6 hosts and appends bridges', () => {
    expect(computerUrls({ hosts: ['10.0.0.2', '::1'], port: 7820, bridges: ['ws://bridge/'] }))
      .toEqual(['ws://10.0.0.2:7820/', 'ws://[::1]:7820/', 'ws://bridge/'])
  })
})

describe('connectWithSsh', () => {
  it('leaves a computer without SSH on the direct addresses', async () => {
    const connect = vi.fn(async () => link('ws://10.0.0.2:7820/'))
    const openTunnel = vi.fn()
    const result = await connectWithSsh(base, { connect, openTunnel, closeTunnel: vi.fn() })
    expect(result).toEqual({ link: expect.objectContaining({ url: 'ws://10.0.0.2:7820/' }), tunnel: null })
    expect(connect).toHaveBeenCalledWith({ urls: ['ws://10.0.0.2:7820/'] })
    expect(openTunnel).not.toHaveBeenCalled()
  })

  it('uses only the tunnel in SSH-only mode', async () => {
    const tunnel: SshTunnel = { id: 't', localPort: 4567 }
    const connect = vi.fn(async ({ urls }: { urls: readonly string[] }) => link(urls[0]!))
    const result = await connectWithSsh({ ...base, ssh: { ...config, mode: 'ssh' } }, {
      connect, openTunnel: async () => tunnel, closeTunnel: vi.fn()
    })
    expect(connect).toHaveBeenCalledWith({ urls: [tunnelUrl(4567)] })
    expect(result.tunnel).toEqual(tunnel)
  })

  it('closes the tunnel when SSH-only connecting fails', async () => {
    const tunnel: SshTunnel = { id: 't', localPort: 4567 }
    const closeTunnel = vi.fn()
    await expect(connectWithSsh({ ...base, ssh: { ...config, mode: 'ssh' } }, {
      connect: async () => { throw new Error('handshake failed') },
      openTunnel: async () => tunnel,
      closeTunnel
    })).rejects.toThrow('handshake failed')
    expect(closeTunnel).toHaveBeenCalledWith(tunnel)
  })

  it('races direct addresses and closes a tunnel that opens after a direct win', async () => {
    const pending = deferred<SshTunnel>()
    const closeTunnel = vi.fn()
    const result = await connectWithSsh({ ...base, ssh: config }, {
      connect: async ({ urls }) => link(urls[0]!),
      openTunnel: () => pending.promise,
      closeTunnel
    })
    expect(result.link.url).toBe('ws://10.0.0.2:7820/')
    expect(result.tunnel).toBeNull()
    pending.resolve({ id: 't', localPort: 4567 })
    await Promise.resolve()
    await Promise.resolve()
    expect(closeTunnel).toHaveBeenCalledWith({ id: 't', localPort: 4567 })
  })

  it('keeps the tunnel when its address wins', async () => {
    const tunnel: SshTunnel = { id: 't', localPort: 4567 }
    const connect = vi.fn(async ({ lateUrls }: { lateUrls?: Promise<readonly string[]> }) => {
      expect(await lateUrls).toEqual([tunnelUrl(4567)])
      return link(tunnelUrl(4567))
    })
    const result = await connectWithSsh({ ...base, ssh: config }, {
      connect, openTunnel: async () => tunnel, closeTunnel: vi.fn()
    })
    expect(result.tunnel).toEqual(tunnel)
  })

  it('closes a tunnel that was already open when a direct address won', async () => {
    const tunnel: SshTunnel = { id: 't', localPort: 4567 }
    const closeTunnel = vi.fn()
    const result = await connectWithSsh({ ...base, ssh: config }, {
      connect: async ({ urls }) => link(urls[0]!),
      openTunnel: async () => tunnel,
      closeTunnel
    })
    expect(result.tunnel).toBeNull()
    expect(closeTunnel).toHaveBeenCalledWith(tunnel)
  })

  it('closes a tunnel that opens after every address failed', async () => {
    const pending = deferred<SshTunnel>()
    const closeTunnel = vi.fn()
    await expect(connectWithSsh({ ...base, ssh: config }, {
      connect: async () => { throw new Error('cannot reach') },
      openTunnel: () => pending.promise,
      closeTunnel
    })).rejects.toThrow('cannot reach')
    pending.resolve({ id: 't', localPort: 4567 })
    await Promise.resolve()
    await Promise.resolve()
    expect(closeTunnel).toHaveBeenCalledWith({ id: 't', localPort: 4567 })
  })

  it('starts the backend and retries once when the gateway is down', async () => {
    const tunnel: SshTunnel = { id: 't', localPort: 4567 }
    const startBackend = vi.fn(async () => {})
    let attempts = 0
    const connect = vi.fn(async ({ urls }: { urls: readonly string[] }) => {
      attempts += 1
      if (attempts === 1) throw new Error('gateway not listening')
      return link(urls[0]!)
    })
    const result = await connectWithSsh({ ...base, ssh: config }, {
      connect, openTunnel: async () => tunnel, closeTunnel: vi.fn(), startBackend
    })
    expect(startBackend).toHaveBeenCalledWith(tunnel)
    expect(result.link.url).toBe(tunnelUrl(4567))
    expect(result.tunnel).toEqual(tunnel)
    expect(connect).toHaveBeenCalledTimes(2)
  })

  it('starts the backend in SSH-only mode too', async () => {
    const tunnel: SshTunnel = { id: 't', localPort: 4567 }
    const startBackend = vi.fn(async () => {})
    let attempts = 0
    const connect = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) throw new Error('gateway not listening')
      return link(tunnelUrl(4567))
    })
    const result = await connectWithSsh({ ...base, ssh: { ...config, mode: 'ssh' } }, {
      connect, openTunnel: async () => tunnel, closeTunnel: vi.fn(), startBackend
    })
    expect(startBackend).toHaveBeenCalledWith(tunnel)
    expect(result.tunnel).toEqual(tunnel)
  })

  it('reports the tunnel failure when every address failed', async () => {
    const failure = new Error('auth failed')
    await expect(connectWithSsh({ ...base, ssh: config }, {
      connect: async () => { throw new Error('cannot reach') },
      openTunnel: async () => { throw failure },
      closeTunnel: vi.fn()
    })).rejects.toBe(failure)
  })
})
