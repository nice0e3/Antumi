import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunch, AgentStage } from '../agent-adapter'
import { codexExecutable, detectCodex, findCodex } from './codex-cli'
import { codex } from './codex-adapter'
import { writeTestNodeCommand } from '../../test-node-command'

describe('Codex CLI discovery', () => {
  let root: string
  let bin: string
  let local: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codex-'))
    bin = path.join(root, 'bin')
    local = path.join(root, 'Local')
    mkdirSync(bin)
  })
  afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

  // Codex Desktop keeps its CLI in a hash-named folder that changes with every update.
  const desktop = (hash: string, at: number) => {
    const dir = path.join(local, 'OpenAI', 'Codex', 'bin', hash)
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'codex.exe')
    writeFileSync(file, '')
    utimesSync(file, at, at)
    return file
  }

  it('takes the codex on PATH before the desktop app', async () => {
    const command = writeTestNodeCommand(bin, 'codex', "console.log('codex-cli 0.174.0-alpha.17')")
    desktop('newer', 2_000_000)
    expect(await findCodex(bin, process.platform, { LOCALAPPDATA: local })).toBe(command)
  })

  it('finds the newest Codex desktop CLI on Windows when PATH has none', async () => {
    desktop('old', 1_000_000)
    const recent = desktop('recent', 2_000_000)
    expect(await findCodex(bin, 'win32', { LOCALAPPDATA: local })).toBe(recent)
  })

  it('does not let a PowerShell shim on PATH hide the desktop CLI even when PATHEXT lists it', async () => {
    writeFileSync(path.join(bin, 'codex.ps1'), '')
    const file = desktop('recent', 2_000_000)
    expect(await findCodex(bin, 'win32', { LOCALAPPDATA: local, PATHEXT: '.PS1;.COM;.EXE;.BAT;.CMD' })).toBe(file)
  })

  it.runIf(process.platform === 'win32')('does not let a shim it cannot start hide the desktop CLI', async () => {
    const shim = path.join(bin, 'codex.cmd')
    writeFileSync(shim, '@echo off\r\nsomething else\r\n')
    chmodSync(shim, 0o755)
    const file = desktop('recent', 2_000_000)
    expect(await findCodex(bin, 'win32', { LOCALAPPDATA: local })).toBe(file)
  })

  it('looks for the desktop CLI only on Windows', async () => {
    desktop('recent', 2_000_000)
    expect(await findCodex(bin, 'linux', { LOCALAPPDATA: local })).toBeNull()
    expect(await findCodex(bin, 'win32', {})).toBeNull()
  })

  it('runs one-off jobs and warmup from the desktop CLI when PATH has none', async () => {
    const file = desktop('recent', 2_000_000)
    expect(await codexExecutable(bin, 'win32', { LOCALAPPDATA: local })).toBe(file)
  })

  it('reports the version of the codex it found', async () => {
    const command = writeTestNodeCommand(bin, 'codex', "console.log('codex-cli 0.174.0-alpha.17')")
    expect(await detectCodex(bin, process.platform)).toEqual({ status: 'ok', version: '0.174.0', path: command, signedIn: null })
  }, 15_000)

  it('reports a desktop CLI it cannot run as found but unknown', async () => {
    const file = desktop('recent', 2_000_000)
    expect(await detectCodex(bin, 'win32', { LOCALAPPDATA: local })).toEqual({
      status: 'unknown', version: null, path: file, signedIn: null, problem: 'probe-failed'
    })
  }, 15_000)

  it('leaves a codex on PATH to the command name', async () => {
    writeTestNodeCommand(bin, 'codex', "console.log('codex-cli 0.174.0')")
    vi.stubEnv('PATH', bin)
    const stage: AgentStage = { sessionsRoot: root, conversationId: 'conversation', stageId: 'stage', planOnly: false }
    const launch: AgentLaunch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
    expect((await codex.launch?.prepare(stage, undefined, launch))?.command).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('starts the desktop CLI it found when PATH has none', async () => {
    const file = desktop('recent', 2_000_000)
    vi.stubEnv('PATH', bin)
    vi.stubEnv('LOCALAPPDATA', local)
    const stage: AgentStage = { sessionsRoot: root, conversationId: 'conversation', stageId: 'stage', planOnly: false }
    const launch: AgentLaunch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
    expect((await codex.launch?.prepare(stage, undefined, launch))?.command).toBe(file)
  })

  it.runIf(process.platform === 'win32')('runs quick jobs and warmup from the desktop CLI it found', async () => {
    const file = desktop('recent', 2_000_000)
    vi.stubEnv('PATH', bin)
    vi.stubEnv('LOCALAPPDATA', local)
    const quick = await codex.quick!.command('prompt', null, path.join(root, 'answer.md'))
    expect(quick.command).toBe(file)
    expect((await codex.warmup!.probe()).command).toBe(file)
  })
})
