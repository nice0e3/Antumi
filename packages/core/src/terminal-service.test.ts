import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProxySettings, type Terminal } from '@antumi/protocol'
import { AgentProxyService, setActiveAgentProxy } from './agent-proxy'
import type { DaemonMethod, DaemonParams, DaemonResult } from '@antumi/protocol/node'
import type { SessionHost } from './daemon-client'
import { TaskStore } from './task-store'
import { commandShell, plainOutput, TerminalService, userShell, webAddressIn } from './terminal-service'

type Handlers = { [M in DaemonMethod]: (params: DaemonParams<M>) => DaemonResult<M> }

function fakeDaemon(): SessionHost & { features: string[]; spawns: DaemonParams<'spawn'>[]; killed: string[]; released: string[]; buffers: Map<string, string>; exited: Map<string, number> } {
  const features = ['agent-cli-maintenance', 'clean-pipe', 'unset-env']
  const spawns: DaemonParams<'spawn'>[] = []
  const killed: string[] = []
  const released: string[] = []
  const buffers = new Map<string, string>()
  const exited = new Map<string, number>()
  const handlers: Handlers = {
    spawnCliUpgrade: () => { throw new Error('upgrade not mocked') },
    portsList: () => [],
    portsStop: () => ({ ok: true }),
    processUnder: () => { throw new Error('unused') },
    spawn: (params) => {
      spawns.push(params)
      return { sessionId: `session-${spawns.length}` }
    },
    write: () => ({ ok: true }),
    resize: () => ({ ok: true }),
    requestSessionExit: () => { throw new Error('unused') },
    kill: ({ sessionId }) => {
      killed.push(sessionId)
      return { ok: true }
    },
    attach: ({ sessionId }) => ({ sessionId, buffer: buffers.get(sessionId) ?? '', bufferStart: 0, endOffset: 0, exited: exited.has(sessionId), exitCode: exited.get(sessionId) ?? null }),
    list: () => ({ sessions: [] }),
    spawnPipe: () => ({ sessionId: 'pipe-login' }),
    spawnPipeClean: () => { throw new Error('unused') },
    release: ({ sessionId }) => {
      released.push(sessionId)
      return { ok: true }
    },
    awakeSet: () => ({ active: false, supported: true, problem: null }),
    awakeStatus: () => ({ active: false, supported: true, problem: null }),
    info: () => ({ version: '0.0.0', pid: process.pid, features }),
    retire: () => ({ retired: false, live: 0 })
  }
  return { features, spawns, killed, released, buffers, exited, request: async (method, params) => handlers[method](params), onEvent: () => () => {} }
}

describe('TerminalService', () => {
  let root: string
  let database: string
  let tasks: TaskStore
  let daemon: ReturnType<typeof fakeDaemon>
  let emitted: Terminal[][]
  let service: TerminalService

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-terminals-'))
    database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    daemon = fakeDaemon()
    emitted = []
    service = new TerminalService(database, daemon, (list) => emitted.push(list))
  })

  afterEach(() => {
    service.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps a noninteractive login in the terminal panel without allocating a PTY', async () => {
    const tab = await service.signIn({ command: 'test-helper', args: [], io: 'pipe' }, {}, 'Sign in')
    expect(tab.sessionId).toBe('pipe-login')
    const done = service.waitForExit(tab.id)
    service.handleExit(tab.sessionId, 1)
    expect(await done).toBe(1)
    expect(service.list()).toContainEqual(expect.objectContaining({ id: tab.id, exited: true, exitCode: 1 }))
  })
  it('requires unset-env support before signing in with environment isolation', async () => {
    const argv = { command: 'agy', args: ['login'] }
    const terminal = await service.signIn(argv, {}, 'Antigravity login', 'antigravity', root, ['GOOGLE_API_KEY'])
    expect(terminal.sessionId).toBe('session-1')
    expect(daemon.spawns).toMatchObject([{ unsetEnv: ['GOOGLE_API_KEY'] }])
    daemon.features.splice(daemon.features.indexOf('unset-env'), 1)
    await expect(service.signIn(argv, {}, 'Antigravity login', 'antigravity', root, ['GOOGLE_API_KEY']))
      .rejects.toMatchObject({ reason: 'daemon-outdated' })
    expect(daemon.spawns).toHaveLength(1)
    expect(service.list()).toHaveLength(1)
  })

  it('blanks proxy variables on a daemon that cannot unset them, rather than refusing', async () => {
    daemon.features.splice(daemon.features.indexOf('unset-env'), 1)
    await service.signIn({ command: 'claude', args: ['login'] }, { HTTPS_PROXY: 'http://proxy:7897' }, 'Claude login', 'claude', root, ['HTTPS_PROXY', 'http_proxy'])
    expect(daemon.spawns[0]?.unsetEnv).toBeUndefined()
    expect(daemon.spawns[0]?.env).toMatchObject({ HTTPS_PROXY: 'http://proxy:7897', ...(process.platform === 'win32' ? { HTTP_PROXY: '' } : { http_proxy: '' }) })
  })

  it('opens the user\'s shell in the folder asked for, or home when that is not a folder', async () => {
    const opened = await service.open(root)
    expect(opened).toMatchObject({ cwd: root, title: path.basename(root), sessionId: 'session-1' })
    expect(daemon.spawns[0]).toMatchObject({ ...userShell(), cwd: root })
    // What it starts carries the tab, to find a server the shell outlives.
    expect(daemon.spawns[0]?.env).toMatchObject({ ANTUMI_OWNER: `terminal:${opened.id}` })
    expect((await service.open(path.join(root, 'missing'))).cwd).toBe(os.homedir())
    expect((await service.open('relative/dir')).cwd).toBe(os.homedir())
    expect(emitted.at(-1)).toHaveLength(3)
  })

  it('passes the host proxy to new interactive shells and keeps OAuth callbacks local', async () => {
    const proxy = new AgentProxyService(AgentProxySettings.parse({ mode: 'system', agents: { antigravity: 'noProxy' } }), {
      platform: 'win32', env: {}, run: async () => '    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7897'
    })
    setActiveAgentProxy(proxy)
    try {
      await service.open(root)
      expect(daemon.spawns[0]?.env).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY: 'localhost,127.0.0.1,::1' })
      expect(daemon.spawns[0]?.unsetEnv).toContain('ALL_PROXY')
      daemon.features.splice(daemon.features.indexOf('unset-env'), 1)
      await service.open(root)
      expect(daemon.spawns[1]?.unsetEnv).toBeUndefined()
      expect(daemon.spawns[1]?.env).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:7897', ALL_PROXY: '' })

      await proxy.updateSettings(AgentProxySettings.parse({ mode: 'none' }))
      await service.open(root)
      expect(daemon.spawns[2]?.env).not.toHaveProperty('HTTPS_PROXY')
    } finally {
      setActiveAgentProxy(null)
      await proxy.close()
    }
  })

  it.each(['win32', 'linux'] as const)('keeps inherited proxy exclusions when injecting a manual proxy on %s', async (platform) => {
    const proxy = new AgentProxyService(AgentProxySettings.parse({ mode: 'manual', manual: { url: 'http://127.0.0.1:7897', noProxy: '.manual.test' } }), {
      platform,
      env: platform === 'win32' ? { No_Proxy: '.intranet.test' } : { no_proxy: '.intranet.test' },
      run: async () => ''
    })
    setActiveAgentProxy(proxy)
    try {
      await service.open(root)
      const bypass = 'localhost,127.0.0.1,::1,.intranet.test,.manual.test'
      expect(daemon.spawns[0]?.env).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY: bypass })
      if (platform !== 'win32') expect(daemon.spawns[0]?.env).toHaveProperty('no_proxy', bypass)
    } finally {
      setActiveAgentProxy(null)
      await proxy.close()
    }
  })

  it('says the terminal takes colour, and asks for a prompt in colour only when the client does', async () => {
    const prompt = { env: async () => ({ ZDOTDIR: '/antumi/shell/zsh' }) }
    service.close()
    service = new TerminalService(database, daemon, () => {}, Date.now, prompt)
    await service.open(root)
    await service.open(root, true)
    expect(daemon.spawns[0]?.env).toMatchObject({ COLORTERM: 'truecolor', TERM_PROGRAM: 'Antumi' })
    expect(daemon.spawns[0]?.env).not.toHaveProperty('ZDOTDIR')
    expect(daemon.spawns[1]?.env).toMatchObject({ COLORTERM: 'truecolor', ZDOTDIR: '/antumi/shell/zsh' })
  })

  it('keeps its terminals across a core restart', async () => {
    await service.open(root)
    const restarted = new TerminalService(database, daemon, () => {})
    expect(restarted.list()).toHaveLength(1)
    restarted.close()
  })

  it('drops a terminal when it is closed, when its shell exits, or when the daemon lost it', async () => {
    const first = await service.open(root)
    const second = await service.open(root)
    const third = await service.open(root)
    await service.kill(first.id)
    expect(daemon.killed).toEqual([first.sessionId])
    service.handleExit(second.sessionId)
    expect(service.list().map((terminal) => terminal.id)).toEqual([third.id])
    service.reconcile([{ sessionId: third.sessionId, exited: true, exitCode: 0 }])
    expect(service.list()).toEqual([])
    expect(emitted.at(-1)).toEqual([])
  })

  it('runs an agent\'s command in a tab of its own, which outlives the command, saying how it ended', async () => {
    const run = await service.run('conv-1', root, 'pnpm dev')
    expect(run).toMatchObject({ conversationId: 'conv-1', command: 'pnpm dev', title: 'pnpm dev', cwd: root, exited: false })
    expect(daemon.spawns[0]).toMatchObject({ ...commandShell('pnpm dev'), cwd: root })
    expect(daemon.spawns[0]?.env).toMatchObject({ ANTUMI_OWNER: 'conversation:conv-1' })
    daemon.buffers.set(run.sessionId, '\x1b[32mready\x1b[0m on http://localhost:5173\r\n')
    expect(await service.read('conv-1', run.id)).toMatchObject({ command: 'pnpm dev', output: 'ready on http://localhost:5173', running: true, exitCode: null })
    service.handleExit(run.sessionId, 130)
    expect(service.list()).toEqual([expect.objectContaining({ id: run.id, exited: true, exitCode: 130 })])
    expect(await service.read('conv-1', run.id)).toMatchObject({ running: false, exitCode: 130 })
    // Closing it then lets the daemon forget what it printed.
    await service.kill(run.id)
    expect(daemon.released).toEqual([run.sessionId])
    expect(service.list()).toEqual([])
  })

  it('runs a project command with its own title and environment, and says when it ends', async () => {
    const run = await service.run('conv-1', root, 'pnpm install', { title: 'setup · app', env: { ANTUMI_ROOT_PATH: '/code/app' }, purpose: 'setup' })
    expect(run).toMatchObject({ title: 'setup · app', purpose: 'setup' })
    expect(daemon.spawns[0]?.env).toMatchObject({ ANTUMI_ROOT_PATH: '/code/app' })
    const ended = service.waitForExit(run.id)
    service.handleExit(run.sessionId, 1)
    expect(await ended).toBe(1)
    expect(await service.waitForExit(run.id)).toBe(1)

    // A tab closed while its command runs ends the wait too.
    const closed = await service.run('conv-1', root, 'pnpm test', { purpose: 'check' })
    const waiting = service.waitForExit(closed.id)
    await service.kill(closed.id)
    expect(await waiting).toBeNull()
  })

  it('lets a conversation reach only the terminals it opened', async () => {
    const mine = await service.run('conv-1', root, 'pnpm dev')
    const shell = await service.open(root)
    await expect(service.read('conv-2', mine.id)).rejects.toMatchObject({ reason: 'terminal-not-found' })
    await expect(service.stop('conv-1', shell.id)).rejects.toMatchObject({ reason: 'terminal-not-found' })
    await service.stop('conv-1', mine.id)
    expect(daemon.killed).toEqual([mine.sessionId])
    expect(service.list().map((terminal) => terminal.id)).toContain(mine.id)
  })

  it('stops and closes only the requesting conversation\'s tab', async () => {
    const mine = await service.run('conv-1', root, 'pnpm dev')
    const other = await service.run('conv-2', root, 'pnpm dev')
    const shell = await service.open(root)
    await expect(service.stop('conv-1', other.id, true)).rejects.toMatchObject({ reason: 'terminal-not-found' })
    await expect(service.stop('conv-1', shell.id, true)).rejects.toMatchObject({ reason: 'terminal-not-found' })
    await service.stop('conv-1', mine.id, true)
    expect(daemon.killed).toEqual([mine.sessionId])
    expect(service.list().map((terminal) => terminal.id)).toEqual([other.id, shell.id])
    expect(emitted.at(-1)?.map((terminal) => terminal.id)).toEqual([other.id, shell.id])
    await expect(service.read('conv-1', mine.id)).rejects.toMatchObject({ reason: 'terminal-not-found' })
  })

  it('closes an already finished agent tab and releases its output without killing again', async () => {
    const mine = await service.run('conv-1', root, 'pnpm dev')
    service.handleExit(mine.sessionId, 1)
    await service.stop('conv-1', mine.id, true)
    expect(daemon.killed).toEqual([])
    expect(daemon.released).toEqual([mine.sessionId])
    expect(service.list()).toEqual([])
    expect(emitted.at(-1)).toEqual([])
  })

  it('keeps the tab when stopping its process fails', async () => {
    const mine = await service.run('conv-1', root, 'pnpm dev')
    vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Error('daemon unavailable'))
    await expect(service.stop('conv-1', mine.id, true)).rejects.toThrow('daemon unavailable')
    expect(service.list().map((terminal) => terminal.id)).toEqual([mine.id])
    expect(daemon.released).toEqual([])
  })


  it('shares a pending kill and waits for attach to confirm setup has exited', async () => {
    const run = await service.run('conv-1', root, 'pnpm install', { purpose: 'setup' })
    let acknowledge = () => {}
    const kill = new Promise<{ ok: true }>((resolve) => { acknowledge = () => resolve({ ok: true }) })
    const requests = vi.spyOn(daemon, 'request').mockImplementationOnce(() => kill)
    const didExit = vi.fn()
    const didStop = vi.fn()
    const exit = service.waitForExit(run.id).then(didExit)
    const stopping = service.stop('conv-1', run.id)
    const stoppingConversation = service.stopForConversation('conv-1').then(didStop)

    expect(requests.mock.calls).toEqual([['kill', { sessionId: run.sessionId }]])
    expect(service.list()).toMatchObject([{ id: run.id, exited: false }])
    expect(didExit).not.toHaveBeenCalled()
    acknowledge()
    await stopping
    await expect.poll(() => requests.mock.calls.some(([method]) => method === 'attach')).toBe(true)
    expect(didStop).not.toHaveBeenCalled()
    expect(didExit).not.toHaveBeenCalled()
    expect(service.list()).toMatchObject([{ id: run.id, exited: false }])

    daemon.exited.set(run.sessionId, 130)
    await Promise.all([stoppingConversation, exit])
    expect(didExit).toHaveBeenCalledWith(130)
    expect(didStop).toHaveBeenCalledOnce()
    expect(service.list()).toMatchObject([{ id: run.id, exited: true, exitCode: 130 }])
  })

  it.each(['kill', 'stop'] as const)('waits for daemon exit after %s closes an active command tab', async (action) => {
    const run = await service.run('conv-1', root, 'pnpm install')
    let acknowledge = () => {}
    const kill = new Promise<{ ok: true }>((resolve) => { acknowledge = () => resolve({ ok: true }) })
    const requests = vi.spyOn(daemon, 'request').mockImplementationOnce(() => kill)
    const closing = action === 'kill' ? service.kill(run.id) : service.stop('conv-1', run.id, true)
    const stopped = vi.fn()
    const stopping = service.stopForConversation('conv-1').then(stopped)
    acknowledge()
    await closing
    expect(service.list()).toEqual([])

    const stoppingAfterClose = service.stopForConversation('conv-1').then(stopped)
    await expect.poll(() => requests.mock.calls.some(([method]) => method === 'attach')).toBe(true)
    expect(stopped).not.toHaveBeenCalled()
    expect(requests.mock.calls.filter(([method]) => method === 'kill')).toEqual([['kill', { sessionId: run.sessionId }]])

    daemon.exited.set(run.sessionId, 130)
    await Promise.all([stopping, stoppingAfterClose])
    expect(stopped).toHaveBeenCalledTimes(2)
  })

  it('waits for an in-flight command spawn and confirms the resulting terminal has exited', async () => {
    const sessionId = 'held-spawn'
    let acknowledge = () => {}
    const spawn = new Promise<{ sessionId: string }>((resolve) => { acknowledge = () => resolve({ sessionId }) })
    const requests = vi.spyOn(daemon, 'request').mockImplementationOnce(() => spawn)
    const running = service.run('conv-1', root, 'pnpm install')
    await expect.poll(() => requests.mock.calls[0]?.[0]).toBe('spawn')
    const stopped = vi.fn()
    const stopping = service.stopForConversation('conv-1').then(stopped)
    await Promise.resolve()
    expect(stopped).not.toHaveBeenCalled()

    acknowledge()
    const run = await running
    await expect.poll(() => daemon.killed).toEqual([sessionId])
    expect(stopped).not.toHaveBeenCalled()

    daemon.exited.set(sessionId, 130)
    await stopping
    expect(service.list()).toMatchObject([{ id: run.id, exited: true, exitCode: 130 }])
  })

  it('propagates a shared kill failure and leaves the command available for another stop', async () => {
    const run = await service.run('conv-1', root, 'pnpm install', { purpose: 'setup' })
    const requests = vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Error('kill failed'))
    const didExit = vi.fn()
    const exit = service.waitForExit(run.id).then(didExit)
    const stopping = service.stop('conv-1', run.id)
    await Promise.all([
      expect(stopping).rejects.toThrow('kill failed'),
      expect(service.stopForConversation('conv-1')).rejects.toThrow('kill failed')
    ])
    expect(requests.mock.calls).toEqual([['kill', { sessionId: run.sessionId }]])
    expect(service.list()).toMatchObject([{ id: run.id, exited: false }])
    expect(didExit).not.toHaveBeenCalled()

    daemon.exited.set(run.sessionId, 130)
    await service.stopForConversation('conv-1')
    await exit
    expect(daemon.killed).toEqual([run.sessionId])
    expect(didExit).toHaveBeenCalledWith(130)
  })

  it('stops a deleted conversation\'s commands and drops their tabs, leaving other conversations\' alone', async () => {
    const server = await service.run('conv-1', root, 'pnpm dev')
    const finished = await service.run('conv-1', root, 'pnpm test')
    const other = await service.run('conv-2', root, 'pnpm dev')
    service.handleExit(finished.sessionId, 0)
    const closing = service.closeForConversation('conv-1')
    await expect.poll(() => daemon.killed).toEqual([server.sessionId])
    daemon.exited.set(server.sessionId, 130)
    await closing
    expect(service.list()).toEqual([expect.objectContaining({ id: other.id, exited: false })])
    expect(daemon.released.sort()).toEqual([server.sessionId, finished.sessionId].sort())
  })

  it('keeps the tab of a command that would not stop', async () => {
    const run = await service.run('conv-1', root, 'pnpm dev')
    vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Error('kill failed'))
    await expect(service.closeForConversation('conv-1')).rejects.toThrow('kill failed')
    expect(service.list()).toEqual([expect.objectContaining({ id: run.id, exited: false })])
    expect(daemon.released).toEqual([])
  })

  it('keeps an agent\'s finished command while the daemon still holds it', async () => {
    const run = await service.run('conv-1', root, 'pnpm test')
    service.reconcile([{ sessionId: run.sessionId, exited: true, exitCode: 1 }])
    expect(service.list()).toEqual([expect.objectContaining({ id: run.id, exited: true, exitCode: 1 })])
    service.reconcile([])
    expect(service.list()).toEqual([])
  })

  it.each(['bash', 'powershell'] as const)('keeps a user installer in its own %s tab across exit and core restart', async (shell) => {
    const command = shell === 'bash' ? 'curl https://cursor.com/install -fsS | bash' : "irm 'https://cursor.com/install?win32=true' | iex"
    const run = await service.installCli({ agent: 'cursor', shell, command })
    expect(daemon.spawns[0]).toMatchObject(shell === 'bash'
      ? { command: '/bin/bash', args: ['-o', 'pipefail', '-c', command] }
      : { command: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; ${command}`] })
    expect(run).toMatchObject({ command, title: '安装 Cursor CLI', conversationId: null, exited: false })
    await expect(service.read('conv-1', run.id)).rejects.toMatchObject({ reason: 'terminal-not-found' })
    const restarted = new TerminalService(database, daemon, () => {})
    restarted.reconcile([{ sessionId: run.sessionId, exited: true, exitCode: 7 }])
    expect(restarted.list()).toEqual([expect.objectContaining({ id: run.id, command, exited: true, exitCode: 7 })])
    await restarted.kill(run.id)
    expect(daemon.released).toEqual([run.sessionId])
    restarted.close()
  })

  it('retains an installer that already failed before its spawn reply instead of leaving it running', async () => {
    daemon.exited.set('session-1', 127)
    const run = await service.installCli({ agent: 'cursor', shell: 'bash', command: 'curl https://cursor.com/install -fsS | bash' })
    expect(run).toMatchObject({ exited: true, exitCode: 127 })
    expect(service.list()).toEqual([run])
  })

  it('reads output as plain text, a redrawn line as it last stood', () => {
    expect(plainOutput('\x1b]0;title\x07\x1b[1mbold\x1b[22m\r\nstep 1\rstep 2\rdone\n')).toBe('bold\ndone\n')
  })

  it('takes the first web address a terminal printed whole, with Unix or Windows line endings and colour codes around it', () => {
    const url = 'https://www.trae.ai/authorization?login_version=1&auth_from=trae&client_id=abc&redirect=0&state=xyz'
    // macOS and Linux: lines end in \n.
    expect(webAddressIn(`Opening personal sign-in in your browser. If it did not open, visit:\n\n${url}\n\nAfter signing in...\n`)).toBe(url)
    // Windows: ConPTY ends lines in \r\n, and the address is not part of a line wrapped at the terminal's width.
    expect(webAddressIn(`Opening personal sign-in...\r\n\r\n${url}\r\n\r\nAfter signing in\r\n`)).toBe(url)
    // A colour or a link-escape around it is not part of it.
    expect(webAddressIn(`\x1b[36m${url}\x1b[0m\r\n`)).toBe(url)
    expect(webAddressIn(`\x1b]8;;${url}\x07${url}\x1b]8;;\x07\r\n`)).toBe(url)
  })

  it('leaves a sentence\'s end off an address, takes the first of several, and gives none where there is none', () => {
    expect(webAddressIn('see https://a.test/x. Then https://b.test/y')).toBe('https://a.test/x')
    // A bracket around the address is not its own; one the address opened is.
    expect(webAddressIn('(https://a.test/x)\n')).toBe('https://a.test/x')
    expect(webAddressIn('https://a.test/wiki/Foo_(bar)\n')).toBe('https://a.test/wiki/Foo_(bar)')
    expect(webAddressIn('<https://a.test/x> and "https://b.test/y"')).toBe('https://a.test/x')
    expect(webAddressIn('')).toBeNull()
    expect(webAddressIn('no address here\r\nftp://x.test is not web\r\nhttps:// alone')).toBeNull()
  })

  it('starts a login shell, falling back to sh', () => {
    if (process.platform === 'win32') return
    expect(userShell({ SHELL: '/bin/zsh' })).toEqual({ command: '/bin/zsh', args: ['-l'] })
    expect(userShell({})).toEqual({ command: '/bin/sh', args: ['-l'] })
    // Windows: PowerShell 7 where it is installed, else the Windows PowerShell every Windows has.
    const windows = (files: string[]) => ({ platform: 'win32' as const, isFile: (file: string) => files.includes(file), isExecutable: (file: string) => files.includes(file), read: () => null })
    expect(userShell({ Path: 'C:\\Program Files\\PowerShell\\7' }, windows(['C:\\Program Files\\PowerShell\\7\\pwsh.exe'])))
      .toEqual({ command: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: ['-NoLogo'] })
    expect(userShell({ Path: 'C:\\Windows' }, windows([]))).toEqual({ command: 'powershell.exe', args: ['-NoLogo'] })
  })
})
