import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeHostFile } from './host-file'
import { resolveHostOptions } from './host-options'

let root: string
let backendDir: string
let home: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'antumi-options-'))
  backendDir = path.join(root, 'backend')
  mkdirSync(backendDir)
  mkdirSync(path.join(root, 'web'))
  writeFileSync(path.join(root, '.version'), '0.22.4\n')
  home = path.join(root, 'user')
  mkdirSync(home)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('resolveHostOptions', () => {
  it('derives version, web root and backend dir from the bundle', async () => {
    const options = await resolveHostOptions({}, backendDir, home)
    expect(options).toEqual({
      version: '0.22.4',
      home: path.join(home, '.antumi'),
      webRoot: path.join(root, 'web'),
      backendDir,
      preferredWebPort: undefined
    })
  })

  it('honors ANTUMI_HOME', async () => {
    const custom = path.join(root, 'custom')
    const options = await resolveHostOptions({ ANTUMI_HOME: custom }, backendDir, home)
    expect(options.home).toBe(path.resolve(custom))
  })

  it('rejects a missing or empty version file', async () => {
    rmSync(path.join(root, '.version'))
    await expect(resolveHostOptions({}, backendDir, home)).rejects.toThrow(/\.version is missing or empty/)
    writeFileSync(path.join(root, '.version'), '  \n')
    await expect(resolveHostOptions({}, backendDir, home)).rejects.toThrow(/\.version is missing or empty/)
  })

  it('prefers ANTUMI_WEB_PORT over the recorded port', async () => {
    await writeHostFile({ webPort: 4321, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }, path.join(home, '.antumi'))
    const options = await resolveHostOptions({ ANTUMI_WEB_PORT: '5555' }, backendDir, home)
    expect(options.preferredWebPort).toBe(5555)
  })

  it('reuses the recorded port when ANTUMI_WEB_PORT is absent or invalid', async () => {
    await writeHostFile({ webPort: 4321, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }, path.join(home, '.antumi'))
    expect((await resolveHostOptions({}, backendDir, home)).preferredWebPort).toBe(4321)
    expect((await resolveHostOptions({ ANTUMI_WEB_PORT: 'nope' }, backendDir, home)).preferredWebPort).toBe(4321)
  })

  it('ignores a recorded webPort that is not a usable port', async () => {
    await writeHostFile({ webPort: 99999, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }, path.join(home, '.antumi'))
    expect((await resolveHostOptions({}, backendDir, home)).preferredWebPort).toBeUndefined()
    await writeHostFile({ webPort: -1, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }, path.join(home, '.antumi'))
    expect((await resolveHostOptions({}, backendDir, home)).preferredWebPort).toBeUndefined()
  })
})
