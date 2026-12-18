import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const launcher = fileURLToPath(new URL('../../scripts/antumi-host.sh', import.meta.url))

// The HarmonyOS home filesystem rewrites modes (0755 becomes 0770, 0644 becomes 0660), so the
// mode assertions need a filesystem that keeps them; /tmp is one.
function tempRoot(): string {
  return existsSync('/tmp') ? '/tmp' : tmpdir()
}

const MARKER_HOST = [
  "import { writeFileSync } from 'node:fs'",
  "import path from 'node:path'",
  "writeFileSync(path.join(process.env.ANTUMI_HOME, 'host-ran'), 'yes')",
  "console.log('[antumi] host listening at http://127.0.0.1:1/?token=SECRET')"
].join('\n')

describe.runIf(process.platform !== 'win32')('antumi-host launcher', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(path.join(tempRoot(), 'antumi-launcher-'))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  function run(args: string[] = [], env: NodeJS.ProcessEnv = {}): ReturnType<typeof spawnSync> {
    return spawnSync('sh', [launcher, ...args], {
      env: { ...process.env, HOME: home, ANTUMI_NODE: process.execPath, ...env },
      encoding: 'utf8'
    })
  }

  function exportRuntime(hostSource: string): void {
    const version = path.join(home, '.antumi/runtime/versions/0.22.4')
    mkdirSync(path.join(version, 'backend'), { recursive: true })
    writeFileSync(path.join(home, '.antumi/runtime/current'), '0.22.4\n')
    writeFileSync(path.join(version, 'backend/host.mjs'), hostSource)
  }

  it('explains that the runtime must be exported first', () => {
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Open the Antumi app')
  })

  it('refuses a version whose host is missing', () => {
    mkdirSync(path.join(home, '.antumi/runtime/versions/0.22.4'), { recursive: true })
    writeFileSync(path.join(home, '.antumi/runtime/current'), '0.22.4\n')
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('incomplete')
  })

  it('runs the host from the current version with ANTUMI_HOME set', () => {
    const version = path.join(home, '.antumi/runtime/versions/0.22.4')
    mkdirSync(path.join(version, 'backend'), { recursive: true })
    writeFileSync(path.join(home, '.antumi/runtime/current'), '0.22.4\n')
    writeFileSync(path.join(version, 'backend/host.mjs'), "console.log(`host-ran ${process.env.ANTUMI_HOME}`)\n")
    const result = run()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`host-ran ${path.join(home, '.antumi')}`)
  })

  it('starts quietly and passes ANTUMI_HOME', () => {
    exportRuntime(MARKER_HOST)
    const result = run(['--autostart'])
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('')
    expect(readFileSync(path.join(home, '.antumi/host-ran'), 'utf8')).toBe('yes')
    expect(readFileSync(path.join(home, '.antumi/logs/host.log'), 'utf8')).toContain('host listening')
  })

  // The probe checks the web port, the core port and the version the runtime names, so a host
  // that "already answers" needs both ports live and that same version.
  async function listen(): Promise<{ server: ReturnType<typeof createServer>, port: number }> {
    const server = createServer(() => {})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    return { server, port: address.port }
  }

  function hostJson(webPort: number, corePort: number, version: string): string {
    return JSON.stringify({ webPort, core: { port: corePort, token: 't', pid: 1, protocolVersion: 1, version } })
  }

  it('does nothing when a host of this version already answers', async () => {
    const web = await listen()
    const core = await listen()
    try {
      exportRuntime(MARKER_HOST)
      writeFileSync(path.join(home, '.antumi/host.json'), hostJson(web.port, core.port, '0.22.4'))
      const result = run(['--autostart'])
      expect(result.status).toBe(0)
      expect(result.stdout).toBe('')
      expect(result.stderr).toBe('')
      expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(false)
    } finally {
      web.server.close()
      core.server.close()
    }
  })

  it('starts when the running host is an older version', async () => {
    const web = await listen()
    const core = await listen()
    try {
      exportRuntime(MARKER_HOST)
      writeFileSync(path.join(home, '.antumi/host.json'), hostJson(web.port, core.port, '0.22.3'))
      expect(run(['--autostart']).status).toBe(0)
      expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(true)
    } finally {
      web.server.close()
      core.server.close()
    }
  })

  it('starts when the recorded port is dead', () => {
    exportRuntime(MARKER_HOST)
    writeFileSync(path.join(home, '.antumi/host.json'), JSON.stringify({ webPort: 1 }))
    expect(run(['--autostart']).status).toBe(0)
    expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(true)
  })

  it('starts when host.json is malformed', () => {
    exportRuntime(MARKER_HOST)
    writeFileSync(path.join(home, '.antumi/host.json'), '{"webPort":')
    expect(run(['--autostart']).status).toBe(0)
    expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(true)
  })

  it('finds HOME from its own location when the shell leaves it unset', () => {
    const copy = path.join(home, '.antumi/bin/antumi-host')
    mkdirSync(path.dirname(copy), { recursive: true })
    writeFileSync(copy, readFileSync(launcher, 'utf8'))
    exportRuntime(MARKER_HOST)
    const result = spawnSync('sh', [copy, '--autostart'], {
      env: { PATH: process.env.PATH ?? '', ANTUMI_NODE: process.execPath },
      encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(true)
  })

  it('refuses an option it does not know', () => {
    const result = run(['--install-autostart'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('Unknown option')
  })
})
