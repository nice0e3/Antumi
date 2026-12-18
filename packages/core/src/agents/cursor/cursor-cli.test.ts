import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cursorCliInfo, cursorSignedIn, detectCursorCli, findCursorCli, requireCursorCli } from './cursor-cli'
import { writeTestNodeCommand } from '../../test-node-command'

let root: string
const windows = process.platform === 'win32'
const executable = (name: string, body: string, dir = root) => writeTestNodeCommand(dir, name, body)

beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-cursor-cli-')) })
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

describe('Cursor CLI identity and compatibility', () => {
  it('accepts cursor-agent and its agent alias but rejects an unrelated agent executable', async () => {
    const unrelated = executable('agent', "console.log('Other Agent')")
    expect(await findCursorCli(root)).toBeNull()
    const cursor = executable('cursor-agent', "console.log('Cursor Agent')")
    expect(await findCursorCli(root)).toBe(cursor)
    rmSync(unrelated)
    if (!windows) {
      symlinkSync(cursor, unrelated)
      expect(await findCursorCli(root)).toBe(cursor)
      rmSync(unrelated)
    }
    rmSync(cursor)
    if (!windows) {
      const target = executable('cursor-agent-real', 'process.exit(1)')
      symlinkSync(target, unrelated)
      expect(await findCursorCli(root)).toBe(unrelated)
      rmSync(unrelated)
    }
    const alias = executable('agent', "console.log('Cursor Agent')")
    expect(await findCursorCli(root)).toBe(alias)
  })

  it('never passes an unknown acp subcommand to an older CLI that could treat it as a prompt', async () => {
    const cursor = executable('cursor-agent', "if(process.argv[2]!=='--version') process.exit(2); console.log('2026.02.01-old')")
    expect(await cursorCliInfo(cursor)).toEqual({ version: '2026.02.01-old', compatible: false })
  })

  it('recognizes ACP-capable calendar releases and distinguishes signed out from an unreadable account', async () => {
    const cursor = executable('cursor-agent', "console.log(process.argv[2]==='--version'?'2026.10.01-release':process.argv[2]==='acp'?'Usage: cursor-agent acp':JSON.stringify({userEmail:null}))")
    expect(await cursorCliInfo(cursor)).toEqual({ version: '2026.10.01-release', compatible: true })
    expect(await cursorSignedIn(cursor)).toBe(false)
    vi.stubEnv('PATH', root)
    await expect(requireCursorCli()).rejects.toMatchObject({ reason: 'cursor-signed-out' })
    const unavailable = executable('unavailable', 'process.exit(1)')
    expect(await cursorSignedIn(unavailable)).toBeNull()
    const signedIn = executable('signed-in', "console.log(JSON.stringify({userEmail:'test@example.invalid'}))")
    expect(await cursorSignedIn(signedIn)).toBe(true)
  })

  it('launches on the sign-in the environment check last saw, and asks again once it is stale', async () => {
    const asked = path.join(root, 'asked')
    const cursor = executable('cursor-agent', `const fs=require('fs');if(process.argv[2]==='about')fs.appendFileSync(${JSON.stringify(asked)},'x');console.log(process.argv[2]==='--version'?'2026.10.01-release':process.argv[2]==='acp'?'Usage: cursor-agent acp':JSON.stringify({userEmail:'test@example.invalid'}))`)
    vi.stubEnv('PATH', root)
    const times = () => readFileSync(asked, 'utf8').length
    expect(await cursorSignedIn(cursor)).toBe(true)
    await requireCursorCli()
    await requireCursorCli()
    expect(times()).toBe(1)
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000, toFake: ['Date'] })
    try {
      await requireCursorCli()
    } finally {
      vi.useRealTimers()
    }
    expect(times()).toBe(2)
  })

  it('launches the CLI the environment check last found without running each candidate again', async () => {
    const asked = path.join(root, 'asked')
    executable('cursor-agent', `const fs=require('fs');fs.appendFileSync(${JSON.stringify(asked)},process.argv[2]+'\\n');console.log(process.argv[2]==='--version'?'2026.10.01-release':process.argv[2]==='acp'?'Usage: cursor-agent acp':JSON.stringify({userEmail:'test@example.invalid'}))`)
    vi.stubEnv('PATH', root)
    const versions = () => readFileSync(asked, 'utf8').split('\n').filter((arg) => arg === '--version').length
    expect(await detectCursorCli(root, process.platform)).toMatchObject({ status: 'ok', signedIn: true })
    const seen = versions()
    await requireCursorCli()
    await requireCursorCli()
    expect(versions()).toBe(seen)
  })

  it('skips Grok launchers shadowing cursor-agent and agent to find the real Cursor CLI later on PATH', async () => {
    const grokDir = path.join(root, 'grok')
    const cursorDir = path.join(root, 'cursor')
    mkdirSync(grokDir)
    mkdirSync(cursorDir)
    const grokBody = "console.log(process.argv[2]==='--version'?'grok 2.0.7 (11c359439e88, public 1.0.98) [unified]':'Grok Build CLI (formerly Cursor CLI)')"
    executable('cursor-agent', grokBody, grokDir)
    executable('agent', grokBody, grokDir)
    if (windows) writeFileSync(path.join(grokDir, 'cursor-agent.ps1'), 'Write-Output "grok"\r\n')

    expect(await findCursorCli(grokDir)).toBeNull()
    expect(await detectCursorCli(grokDir, process.platform)).toEqual({ status: 'missing', version: null, path: null, signedIn: null })

    const realCursor = executable(
      'cursor-agent',
      "console.log(process.argv[2]==='--version'?'2026.12.02-5c6ebdc':process.argv[2]==='acp'?'Usage: cursor-agent acp':process.argv[2]==='about'?JSON.stringify({userEmail:'dev@example.invalid'}):'Cursor Agent CLI')",
      cursorDir
    )
    const searchPath = [grokDir, windows ? `"${cursorDir}"` : cursorDir].join(path.delimiter)
    expect(await findCursorCli(searchPath)).toBe(realCursor)
    expect(await detectCursorCli(searchPath, process.platform)).toEqual({
      status: 'ok', version: '2026.12.02-5c6ebdc', path: realCursor, signedIn: true
    })
  }, 15_000)

  it('falls back to a real Cursor agent alias when Grok shadows cursor-agent', async () => {
    const grokDir = path.join(root, 'grok')
    const cursorDir = path.join(root, 'cursor')
    mkdirSync(grokDir)
    mkdirSync(cursorDir)
    executable('cursor-agent', "console.log('grok 2.0.7 (11c359439e88, public 1.0.98) [unified]')", grokDir)
    const realAlias = executable(
      'agent',
      "console.log(process.argv[2]==='--version'?'2026.12.02-5c6ebdc':process.argv[2]==='acp'?'Usage: agent acp':'Cursor Agent CLI')",
      cursorDir
    )
    expect(await findCursorCli([grokDir, cursorDir].join(path.delimiter))).toBe(realAlias)
  }, 15_000)

  it('prefers an ACP-compatible Cursor CLI over an older Cursor release or unprobeable shim earlier on PATH', async () => {
    const oldDir = path.join(root, 'old')
    const newDir = path.join(root, 'new')
    mkdirSync(oldDir)
    mkdirSync(newDir)
    const oldCursor = executable('cursor-agent', "if(process.argv[2]!=='--version') process.exit(2); console.log('2026.02.01-old')", oldDir)
    expect(await findCursorCli(oldDir)).toBe(oldCursor)
    expect(await detectCursorCli(oldDir, process.platform)).toMatchObject({
      status: 'unknown', version: '2026.02.01-old', path: oldCursor, problem: 'incompatible-version'
    })

    const newCursor = executable(
      'cursor-agent',
      "console.log(process.argv[2]==='--version'?'2026.12.02-5c6ebdc':'Usage: cursor-agent acp')",
      newDir
    )
    expect(await findCursorCli([oldDir, newDir].join(path.delimiter))).toBe(newCursor)

    if (windows) {
      const shimDir = path.join(root, 'shim')
      mkdirSync(shimDir)
      const unprobeable = path.join(shimDir, 'cursor-agent.cmd')
      writeFileSync(unprobeable, '@echo off\r\n')
      expect(await findCursorCli([shimDir, newDir].join(path.delimiter))).toBe(newCursor)
      expect(await findCursorCli(shimDir)).toBe(unprobeable)
      expect(await detectCursorCli(shimDir, 'win32')).toMatchObject({ status: 'unknown', path: unprobeable, problem: 'probe-failed' })
    }
  }, 15_000)

  it('rejects non-zero Grok launchers and reads stderr version and ACP help', async () => {
    const failingGrokDir = path.join(root, 'failing-grok')
    mkdirSync(failingGrokDir)
    executable('cursor-agent', "console.error('grok 2.0.7 (failed)'); process.exit(1)", failingGrokDir)
    expect(await findCursorCli(failingGrokDir)).toBeNull()

    const stderrDir = path.join(root, 'stderr-cursor')
    mkdirSync(stderrDir)
    const stderrCursor = executable(
      'cursor-agent',
      "if(process.argv[2]==='--version'){console.error('2026.12.02-5c6ebdc');process.exit(0)}if(process.argv[2]==='acp'){console.error('Usage: cursor-agent acp');process.exit(0)}console.log(JSON.stringify({userEmail:'dev@example.invalid'}))",
      stderrDir
    )
    expect(await findCursorCli(stderrDir)).toBe(stderrCursor)
    expect(await detectCursorCli(stderrDir, process.platform)).toEqual({
      status: 'ok', version: '2026.12.02-5c6ebdc', path: stderrCursor, signedIn: true
    })
  }, 15_000)

  it('invalidates cached compatibility after a target-only upgrade behind an unchanged launcher', async () => {
    const upgradeDir = path.join(root, 'upgrade')
    mkdirSync(upgradeDir)
    const stateFile = path.join(upgradeDir, 'version.txt')
    writeFileSync(stateFile, '2026.02.01-old')
    const launcher = executable(
      'cursor-agent',
      `const v=require('fs').readFileSync(${JSON.stringify(stateFile)},'utf8').trim();console.log(process.argv[2]==='--version'?v:'Usage: cursor-agent acp')`,
      upgradeDir
    )
    expect(await detectCursorCli(upgradeDir, process.platform)).toMatchObject({
      status: 'unknown', version: '2026.02.01-old', path: launcher, problem: 'incompatible-version'
    })
    writeFileSync(stateFile, '2026.12.02-5c6ebdc')
    expect(await detectCursorCli(upgradeDir, process.platform)).toMatchObject({
      status: 'ok', version: '2026.12.02-5c6ebdc', path: launcher
    })
  }, 15_000)

  it.skipIf(!windows)('rejects a Windows PowerShell-backed Grok .cmd/.ps1 launcher and finds Cursor later on PATH', async () => {
    const psGrokDir = path.join(root, 'ps-grok')
    const cursorDir = path.join(root, 'cursor-after-ps')
    mkdirSync(psGrokDir)
    mkdirSync(cursorDir)
    writeFileSync(path.join(psGrokDir, 'cursor-agent.cmd'), '@echo off\r\npowershell -File "%~dp0cursor-agent.ps1" %*\r\n')
    writeFileSync(path.join(psGrokDir, 'cursor-agent.ps1'), 'Write-Output "grok 2.0.7 (11c359439e88, public 1.0.98) [unified]"\r\n')
    const realCursor = executable(
      'cursor-agent',
      "console.log(process.argv[2]==='--version'?'2026.12.02-5c6ebdc':'Usage: cursor-agent acp')",
      cursorDir
    )
    expect(await findCursorCli(psGrokDir, 'win32')).toBeNull()
    expect(await findCursorCli([psGrokDir, cursorDir].join(';'), 'win32')).toBe(realCursor)
  }, 20_000)
})
