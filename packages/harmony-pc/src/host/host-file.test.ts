import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHostFile, removeHostFile, webUrl, writeHostFile } from './host-file'

// Some filesystems (OpenHarmony's home among them) grant the group access whatever mode is asked,
// so prefer a temp root that honors the modes the host file needs.
function tempRoot(): string {
  for (const candidate of [tmpdir(), '/tmp']) {
    if (!existsSync(candidate)) continue
    let probe: string | undefined
    try {
      probe = mkdtempSync(path.join(candidate, 'antumi-mode-'))
      writeFileSync(path.join(probe, 'probe'), '', { mode: 0o644 })
      if ((statSync(path.join(probe, 'probe')).mode & 0o777) === 0o644) return candidate
    } catch {
      // Not usable; try the next root.
    } finally {
      if (probe !== undefined) rmSync(probe, { recursive: true, force: true })
    }
  }
  return tmpdir()
}

const root = tempRoot()
let homes: string[] = []

function tempHome(): string {
  const home = mkdtempSync(path.join(root, 'antumi-host-'))
  homes.push(home)
  return home
}

afterEach(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true })
  homes = []
})

const file = { webPort: 1234, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }
const sshFile = { ...file, backend: { kind: 'ssh' as const, host: 'server.example' } }

describe('host file', () => {
  it('round-trips the host file', async () => {
    const home = tempHome()
    await writeHostFile(file, home)
    expect(await readHostFile(home)).toEqual(file)
  })

  it('round-trips a backend on another machine', async () => {
    const home = tempHome()
    await writeHostFile(sshFile, home)
    expect(await readHostFile(home)).toEqual(sshFile)
  })

  it('drops a malformed backend and keeps the handshake', async () => {
    const home = tempHome()
    for (const backend of [{ kind: 'ssh' }, { kind: 'ssh', host: '' }, { kind: 'ssh', host: 5 }, { kind: 'local' }, 'server.example']) {
      writeFileSync(path.join(home, 'host.json'), JSON.stringify({ webPort: 1234, core: file.core, backend }))
      expect(await readHostFile(home)).toEqual(file)
    }
  })

  it('round-trips the browser bridge endpoint', async () => {
    const home = tempHome()
    await writeHostFile({ ...file, browser: { port: 4321, token: 't' } }, home)
    expect(await readHostFile(home)).toEqual({ ...file, browser: { port: 4321, token: 't' } })
  })

  it('drops a malformed browser endpoint but keeps the file readable', async () => {
    const home = tempHome()
    writeFileSync(path.join(home, 'host.json'), JSON.stringify({ ...file, browser: { port: 'x', token: '' } }))
    expect(await readHostFile(home)).toEqual(file)
  })

  it('returns null for a missing file', async () => {
    expect(await readHostFile(tempHome())).toBeNull()
  })

  it('returns null for unparseable json', async () => {
    const home = tempHome()
    writeFileSync(path.join(home, 'host.json'), 'not json')
    expect(await readHostFile(home)).toBeNull()
  })

  it('returns null when the core endpoint is malformed', async () => {
    const home = tempHome()
    writeFileSync(path.join(home, 'host.json'), JSON.stringify({ webPort: 1234, core: { port: 'x' } }))
    expect(await readHostFile(home)).toBeNull()
  })

  it('writes a cross-user readable handshake and leaves no temp file behind', async () => {
    const home = tempHome()
    await writeHostFile(file, home)
    if (process.platform !== 'win32') {
      expect(statSync(path.join(home, 'host.json')).mode & 0o777).toBe(0o644)
    }
    expect(readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('builds the renderer url from the port, without the token', () => {
    expect(webUrl(1234, file.core)).toBe('http://127.0.0.1:1234/?port=5678')
  })

  it('removes only the handshake naming the given port', async () => {
    const home = tempHome()
    await writeHostFile(file, home)
    // A newer host's handshake naming another port is not this host's to remove.
    await removeHostFile(file.webPort + 1, home)
    expect(await readHostFile(home)).toEqual(file)
    await removeHostFile(file.webPort, home)
    expect(await readHostFile(home)).toBeNull()
  })

  it('leaves a missing or malformed handshake alone', async () => {
    const home = tempHome()
    await removeHostFile(file.webPort, home)
    writeFileSync(path.join(home, 'host.json'), 'not json')
    await removeHostFile(file.webPort, home)
    expect(existsSync(path.join(home, 'host.json'))).toBe(true)
  })
})
