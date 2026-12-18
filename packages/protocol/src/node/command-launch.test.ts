import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commandExists, launchFile, parseWindowsShim, planLaunch, resolveCommand, type LaunchHost } from './command-launch'

// What npm's cmd-shim writes today, for codex.
const NPM_SHIM = [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*'
].join('\r\n')

// What pnpm writes for a global install.
const PNPM_SHIM = [
  '@SETLOCAL', '@IF NOT DEFINED NODE_PATH (', '  @SET "NODE_PATH=C:\\pnpm\\global\\5\\.pnpm\\node_modules"', ') ELSE (',
  '  @SET "NODE_PATH=C:\\pnpm\\global\\5\\.pnpm\\node_modules;%NODE_PATH%"', ')', '@IF EXIST "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe"  "%~dp0\\..\\@anthropic-ai\\claude-code\\cli.js" %*', ') ELSE (', '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
  '  node  "%~dp0\\..\\@anthropic-ai\\claude-code\\cli.js" %*', ')'
].join('\r\n')

// What cmd-shim 9 writes (current npm): the PATHEXT strip moved onto the run line.
const NPM9_SHIM = [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', ')', '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*'
].join('\r\n')

// What Pi's own installer (pi.dev/install.ps1, Pi 1.10) writes, without and with its standalone node.
const PI_TAIL = [
  'SET "pi_exit_code=%ERRORLEVEL%"', 'IF "%pi_exit_code%"=="9009" (', '  IF "%node%"=="node" (', '    "%SystemRoot%\\System32\\where.exe" /Q node',
  '    IF ERRORLEVEL 1 GOTO node_missing', '  ) ELSE IF NOT EXIST "%node%" GOTO node_missing', ')', 'EXIT /B %pi_exit_code%', ':node_missing',
  'ECHO Pi could not find Node.js. Install Node.js 22.19.0 or newer, or rerun the installer at https://pi.dev. 1>&2', 'EXIT /B %pi_exit_code%', ''
]
const PI_SHIM = ['@ECHO off', 'SETLOCAL', 'SET "node=node"', '"%node%" "%~dp0pi-launcher.js" %*', ...PI_TAIL].join('\r\n')
const PI_STANDALONE_SHIM = [
  '@ECHO off', 'SETLOCAL', 'SET "node=node"', 'IF EXIST "%LOCALAPPDATA%\\pi-node\\current\\node.exe" SET "node=%LOCALAPPDATA%\\pi-node\\current\\node.exe"',
  '"%node%" "%~dp0pi-launcher.js" %*', ...PI_TAIL
].join('\r\n')

// A Windows machine in memory: a file is its path, with contents.
function windows(files: Record<string, string>): LaunchHost {
  const has = (file: string) => Object.keys(files).some((each) => each.toLowerCase() === file.toLowerCase())
  return { platform: 'win32', isFile: has, isExecutable: has, read: (file) => files[file] ?? null }
}

describe('parseWindowsShim', () => {
  it('reads the script an npm or pnpm shim runs with node', () => {
    expect(parseWindowsShim(NPM_SHIM)).toEqual({ kind: 'node', script: 'node_modules\\@openai\\codex\\bin\\codex.js' })
    expect(parseWindowsShim(PNPM_SHIM)).toEqual({ kind: 'node', script: '..\\@anthropic-ai\\claude-code\\cli.js', nodePath: 'C:\\pnpm\\global\\5\\.pnpm\\node_modules' })
  })

  it('reads cmd-shim 9 with the PATHEXT strip on the run line, as current npm writes it', () => {
    expect(parseWindowsShim(NPM9_SHIM)).toEqual({ kind: 'node', script: 'node_modules\\@deepseek-ai\\dsh\\lib\\bin.js' })
  })

  it('reads a Volta shim', () => {
    expect(parseWindowsShim('@echo off\r\nvolta run %~n0 %*\r\n')).toEqual({ kind: 'volta' })
    expect(parseWindowsShim('@echo off\r\nvolta run %~n0 %* & calc\r\n')).toBeNull()
  })

  it('reads a shim that runs an exe directly', () => {
    expect(parseWindowsShim('@ECHO off\r\n"%~dp0\\bin\\tool.exe"   %*\r\n')).toEqual({ kind: 'direct', target: 'bin\\tool.exe' })
  })

  it("reads the launcher Pi's own installer writes", () => {
    expect(parseWindowsShim(PI_SHIM)).toEqual({ kind: 'pi', script: 'pi-launcher.js', standaloneNode: false })
    expect(parseWindowsShim(PI_STANDALONE_SHIM)).toEqual({ kind: 'pi', script: 'pi-launcher.js', standaloneNode: true })
    expect(parseWindowsShim(PI_SHIM.replace('pi-launcher.js" %*', 'pi-launcher.js" %* & calc'))).toBeNull()
    expect(parseWindowsShim(PI_SHIM.replace('EXIT /B %pi_exit_code%\r\n:node_missing', 'calc\r\nEXIT /B %pi_exit_code%\r\n:node_missing'))).toBeNull()
    expect(parseWindowsShim(PI_SHIM.replace('https://pi.dev. 1>&2', 'https://pi.dev. & calc 1>&2'))).toBeNull()
    expect(parseWindowsShim(PI_SHIM.replace('%~dp0pi-launcher.js', '%~dp0..\\%OTHER%.js'))).toBeNull()
  })

  it('refuses anything it does not recognise exactly', () => {
    expect(parseWindowsShim('@echo off\r\n')).toBeNull()
    expect(parseWindowsShim('@ECHO off\r\n"%~dp0\\%OTHER%\\tool.exe" %*')).toBeNull()
    expect(parseWindowsShim('@ECHO off\r\n"%~dp0\\D:evil.exe" %*')).toBeNull()
    expect(parseWindowsShim(NPM_SHIM.replace('codex.js" %*', 'codex.js" %* & calc'))).toBeNull()
    // Shebang arguments would run before the script; dropping them changes what the shim runs.
    expect(parseWindowsShim(NPM9_SHIM.replace('& "%_prog%"  "%dp0%', '& "%_prog%" --max-old-space-size=4096 "%dp0%'))).toBeNull()
    expect(parseWindowsShim(NPM9_SHIM.replace('bin.js" %*', 'bin.js" %* & calc'))).toBeNull()
    // No generator writes the PATHEXT strip twice or not at all.
    expect(parseWindowsShim(NPM_SHIM.replace('& "%_prog%"', '& set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"'))).toBeNull()
    expect(parseWindowsShim(NPM9_SHIM.replace('set PATHEXT=%PATHEXT:;.JS;=;% & ', ''))).toBeNull()
  })
})

describe('planLaunch on Windows', () => {
  const env = { Path: 'C:\\npm;C:\\Program Files\\nodejs', PATHEXT: '.COM;.EXE;.BAT;.CMD' }

  it('runs an npm shim through node, without cmd', () => {
    const host = windows({
      'C:\\npm\\codex': '#!/bin/sh',
      'C:\\npm\\codex.cmd': NPM_SHIM,
      'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js': '',
      'C:\\Program Files\\nodejs\\node.exe': ''
    })
    expect(planLaunch('codex', ['app-server', 'a "quoted"\nprompt'], 'C:\\work', env, host)).toEqual({
      file: 'C:\\Program Files\\nodejs\\node.exe',
      args: ['C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js', 'app-server', 'a "quoted"\nprompt'],
      env
    })
  })

  it('runs a cmd-shim 9 launcher through node, without cmd', () => {
    const host = windows({
      'C:\\npm\\dsh': '#!/bin/sh',
      'C:\\npm\\dsh.cmd': NPM9_SHIM,
      'C:\\npm\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js': '',
      'C:\\Program Files\\nodejs\\node.exe': ''
    })
    expect(planLaunch('dsh', ['--version'], 'C:\\work', env, host)).toEqual({
      file: 'C:\\Program Files\\nodejs\\node.exe',
      args: ['C:\\npm\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js', '--version'],
      env
    })
  })

  it('prefers the node beside the shim, and adds what pnpm prepends to NODE_PATH', () => {
    const host = windows({
      'C:\\pnpm\\claude.cmd': PNPM_SHIM,
      'C:\\pnpm\\node.exe': '',
      'C:\\@anthropic-ai\\claude-code\\cli.js': ''
    })
    const launch = planLaunch('claude', ['-p'], 'C:\\', { Path: 'C:\\pnpm', NODE_PATH: 'C:\\mine' }, host)
    expect(launch.file).toBe('C:\\pnpm\\node.exe')
    expect(launch.args).toEqual(['C:\\@anthropic-ai\\claude-code\\cli.js', '-p'])
    expect(launch.env.NODE_PATH).toBe('C:\\pnpm\\global\\5\\.pnpm\\node_modules;C:\\mine')
  })

  it('does not run a node.exe that a node.cmd earlier on PATH would shadow', () => {
    const host = windows({
      'C:\\npm\\codex.cmd': NPM_SHIM,
      'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js': '',
      'C:\\npm\\node.cmd': '',
      'C:\\Program Files\\nodejs\\node.exe': ''
    })
    expect(() => planLaunch('codex', [], 'C:\\', env, host)).toThrow('command-needs-shell')
  })

  it("runs Pi's own launcher through the node it installed, else the one on PATH", () => {
    const piEnv = { ...env, Path: 'C:\\Users\\me\\.pi\\agent\\bin;C:\\Program Files\\nodejs', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }
    const files = { 'C:\\Users\\me\\.pi\\agent\\bin\\pi-launcher.js': '', 'C:\\Program Files\\nodejs\\node.exe': '' }
    const standalone = 'C:\\Users\\me\\AppData\\Local\\pi-node\\current\\node.exe'
    const launcher = 'C:\\Users\\me\\.pi\\agent\\bin\\pi-launcher.js'
    expect(planLaunch('pi', ['--version'], 'C:\\', piEnv, windows({ ...files, 'C:\\Users\\me\\.pi\\agent\\bin\\pi.cmd': PI_SHIM, [standalone]: '' }))).toEqual({
      file: 'C:\\Program Files\\nodejs\\node.exe', args: [launcher, '--version'], env: piEnv
    })
    expect(planLaunch('pi', ['--mode', 'rpc'], 'C:\\', piEnv, windows({ ...files, 'C:\\Users\\me\\.pi\\agent\\bin\\pi.cmd': PI_STANDALONE_SHIM, [standalone]: '' }))).toEqual({
      file: standalone, args: [launcher, '--mode', 'rpc'], env: piEnv
    })
    // The standalone node was removed: the launcher falls back to PATH, as the .cmd would.
    expect(planLaunch('pi', [], 'C:\\', piEnv, windows({ ...files, 'C:\\Users\\me\\.pi\\agent\\bin\\pi.cmd': PI_STANDALONE_SHIM })).file).toBe('C:\\Program Files\\nodejs\\node.exe')
    // No launcher script beside it.
    expect(() => planLaunch('pi', [], 'C:\\', piEnv, windows({ 'C:\\Users\\me\\.pi\\agent\\bin\\pi.cmd': PI_SHIM, 'C:\\Program Files\\nodejs\\node.exe': '' }))).toThrow('command-needs-shell')
  })

  it('runs a Volta shim through volta.exe, by the name it was found under', () => {
    const shim = '@echo off\nvolta run %~n0 %*\n'
    const voltaEnv = { Path: 'D:\\Volta\\bin;C:\\Program Files\\Volta', PATHEXT: '.COM;.EXE;.BAT;.CMD' }
    const host = windows({ 'D:\\Volta\\bin\\codex': '#!/bin/bash', 'D:\\Volta\\bin\\codex.cmd': shim, 'C:\\Program Files\\Volta\\volta.exe': '' })
    expect(planLaunch('codex', ['app-server', '--', 'a "quoted" prompt'], 'C:\\', voltaEnv, host)).toEqual({
      file: 'C:\\Program Files\\Volta\\volta.exe',
      args: ['run', 'codex', 'app-server', '--', 'a "quoted" prompt'],
      env: voltaEnv
    })
    // No volta.exe to start: cmd would be needed to find one.
    const shadowed = windows({ 'D:\\Volta\\bin\\codex.cmd': shim, 'D:\\Volta\\bin\\volta.cmd': '', 'C:\\Program Files\\Volta\\volta.exe': '' })
    expect(() => planLaunch('codex', [], 'C:\\', voltaEnv, shadowed)).toThrow('command-needs-shell')
  })

  it('runs a .cmd that has a PowerShell script beside it through -File', () => {
    const host = windows({
      'C:\\npm\\cursor-agent.cmd': '@echo off\r\npowershell -File "%~dp0cursor-agent.ps1" %*',
      'C:\\npm\\cursor-agent.ps1': '',
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe': ''
    })
    expect(planLaunch('cursor-agent', ['acp'], 'C:\\', { ...env, SystemRoot: 'C:\\Windows' }, host)).toMatchObject({
      file: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\npm\\cursor-agent.ps1', 'acp']
    })
    // Windows PowerShell would drop the quotes.
    expect(() => planLaunch('cursor-agent', ['say "hi"'], 'C:\\', { ...env, SystemRoot: 'C:\\Windows' }, host)).toThrow('command-needs-shell')
  })

  it('skips bare PowerShell scripts on PATH even when PATHEXT lists them', () => {
    const search = { ...env, PATHEXT: '.PS1;.EXE;.CMD' }
    const script = 'C:\\npm\\codex.ps1'
    const exe = 'C:\\Program Files\\nodejs\\codex.exe'
    expect(planLaunch('codex', [], 'C:\\work', search, windows({ [script]: '', [exe]: '' }))).toMatchObject({ file: exe })
    expect(resolveCommand('codex', 'C:\\work', search, windows({ [script]: '' }))).toBeNull()
    expect(() => launchFile(script, [], search, windows({ [script]: '' }))).toThrow('command-needs-shell')
  })

  it('refuses a shim it cannot read, and reports a missing command', () => {
    const host = windows({ 'C:\\npm\\tool.bat': '@echo off\r\nset X=1\r\ntool.exe %*' })
    expect(() => planLaunch('tool', [], 'C:\\', env, host)).toThrow('command-needs-shell')
    expect(() => planLaunch('missing', [], 'C:\\', env, host)).toThrow('command-not-found')
  })

  it('starts an exe as it is, found by PATHEXT or by an explicit path', () => {
    const host = windows({ 'C:\\Program Files\\nodejs\\node.exe': '', 'C:\\work\\bin\\tool.exe': '' })
    expect(planLaunch('node', ['-v'], 'C:\\', env, host)).toEqual({ file: 'C:\\Program Files\\nodejs\\node.exe', args: ['-v'], env })
    expect(resolveCommand('bin\\tool', 'C:\\work', env, host)).toBe('C:\\work\\bin\\tool.exe')
    expect(resolveCommand('node.exe', 'C:\\', env, host)).toBe('C:\\Program Files\\nodejs\\node.exe')
  })
})

describe.skipIf(process.platform === 'win32')('commandExists', () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('finds only an executable file on PATH', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-command-'))
    const file = path.join(dir, 'agent')
    writeFileSync(file, '#!/bin/sh\n')
    const env = { PATH: `/nowhere${path.delimiter}${dir}` }
    expect(commandExists('agent', '/', env)).toBe(false)
    chmodSync(file, 0o755)
    expect(commandExists('agent', '/', env)).toBe(true)
    expect(commandExists('claude-not-installed', '/', env)).toBe(false)
  })

  it('checks a path as it is, relative to the working directory', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-command-'))
    expect(commandExists(process.execPath, '/', {})).toBe(true)
    expect(commandExists('./missing', dir, {})).toBe(false)
  })
})
