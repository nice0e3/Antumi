import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { antumiPaths } from '@antumi/protocol/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readHostFile, type HostFile } from './host-file'
import { startHost, type Host } from './start-host'

const STUB_VERSION = '0.0.0-m0'
const fixtures = fileURLToPath(new URL('./fixtures', import.meta.url))

const root = tmpdir()
const settle = (ms = 200): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function spawnLog(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

async function waitForHostFile(home: string, timeoutMs = 5000): Promise<HostFile | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const file = await readHostFile(home)
    if (file !== null) return file
    if (Date.now() >= deadline) return null
    await settle(25)
  }
}

describe('startHost', () => {
  let home: string
  let webRoot: string
  let logPath: string
  let hosts: Host[]

  beforeEach(() => {
    home = mkdtempSync(path.join(root, 'antumi-host-'))
    webRoot = mkdtempSync(path.join(root, 'antumi-web-'))
    writeFileSync(path.join(webRoot, 'index.html'), 'hello')
    logPath = path.join(home, 'spawn.log')
    hosts = []
  })

  afterEach(async () => {
    await Promise.all(hosts.map((host) => host.close().catch(() => {})))
    hosts = []
    rmSync(home, { recursive: true, force: true })
    rmSync(webRoot, { recursive: true, force: true })
  })

  function options(): Parameters<typeof startHost>[0] {
    const paths = antumiPaths(home)
    return {
      version: STUB_VERSION,
      home,
      webRoot,
      backendDir: fixtures,
      extraEnv: {
        STUB_VERSION,
        STUB_PROTOCOL_VERSION: '1',
        STUB_CORE_FILE: paths.coreEndpoint,
        STUB_DAEMON_SOCKET: paths.daemonSocket,
        STUB_SPAWN_LOG: logPath
      }
    }
  }

  async function mustStart(): Promise<Host> {
    const host = await startHost(options())
    if (host === null) throw new Error('expected the host to start')
    return host
  }

  it('publishes the handshake, serves the site, and adopts the backend on restart', async () => {
    const host = await mustStart()
    hosts.push(host)

    const file = await waitForHostFile(home)
    expect(file?.core.token).toBe('stub')
    expect(spawnLog(logPath)).toBe('daemon\ncore\n')

    const site = await fetch(host.url)
    expect(site.status).toBe(200)

    // A restarted host adopts the detached backends instead of spawning them again.
    await host.close()
    const second = await mustStart()
    hosts.push(second)
    await settle()
    expect(spawnLog(logPath)).toBe('daemon\ncore\n')
  })

  it('yields to a host that already holds the home', async () => {
    const first = await mustStart()
    hosts.push(first)
    expect(await startHost({ ...options(), lockWaitMs: 100 })).toBeNull()
    await settle()
    expect(spawnLog(logPath)).toBe('daemon\ncore\n')
  })

  it('removes its handshake on close', async () => {
    const host = await mustStart()
    hosts.push(host)
    await waitForHostFile(home)
    await host.close()
    expect(await readHostFile(home)).toBeNull()
  })

  it('binds the recorded webPort again on the next launch', async () => {
    const first = await mustStart()
    const firstFile = await waitForHostFile(home)
    expect(firstFile).not.toBeNull()
    const firstPort = firstFile?.webPort ?? 0
    expect(firstPort).toBeGreaterThan(0)
    await first.close()

    // The ArkTS shell passes the previous host.json's webPort back in, so the origin (and the
    // localStorage keyed by it) survives a restart whenever the port is free.
    const second = await startHost({ ...options(), preferredWebPort: firstPort })
    if (second === null) throw new Error('expected the second host to start')
    hosts.push(second)
    const secondFile = await readHostFile(home)
    expect(secondFile?.webPort).toBe(firstPort)
    expect(second.url).toContain(`:${firstPort}/`)
  })
})
