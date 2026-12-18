import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { adapterOf } from '../index'
import { ompCatalogConfigFiles, ompCompatible, ompInstallation } from './omp-cli'
import { OMP_CONFIG_OVERLAY, ompCommand, ompExtensionConfig, ompSystemNote } from './omp-command'
import type { AgentLaunch } from '../agent-adapter'

const launch: AgentLaunch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }

describe('omp CLI', () => {
  it('runs an omp that sends on past a server that fails to connect: 18.12.6 on', () => {
    expect(ompCompatible('18.12.5')).toBe(false)
    expect(ompCompatible('18.12.6')).toBe(true)
    expect(ompCompatible('19.4.0')).toBe(true)
    expect(ompCompatible(null)).toBe(false)
  })

  it('installs it with its own installers', () => {
    expect(ompInstallation('darwin')).toEqual({ agent: 'omp', shell: 'bash', command: 'curl -fsSL https://omp.sh/install | sh' })
    expect(ompInstallation('win32')).toEqual({ agent: 'omp', shell: 'powershell', command: 'irm https://omp.sh/install.ps1 | iex' })
  })

  it('starts its ACP asking nothing, with no terminal for its bash and Antumi’s skills as a plugin', () => {
    expect(ompCommand({ ...launch, skills: { dir: '/skills' } })).toEqual({ command: 'omp', args: ['acp', '--approval-mode', 'yolo', '--plugin-dir', '/skills'], env: { PI_NO_PTY: '1' } })
    expect(OMP_CONFIG_OVERLAY).toBe('tools:\n  commands: false\nmcp:\n  startupTimeoutMs: 10000\n')
  })

  it('tells the extension the mode and fences of the start, and names Antumi’s read tools as omp does', () => {
    const config = ompExtensionConfig({ ...launch, extraProjects: ['/other'], references: ['/ref'], knowledgeBase: { path: '/vault', write: false }, preferred: { permissionMode: 'acceptEdits' }, mcp: { command: 'antumi-mcp', args: [] } }, '/ready')
    expect(config).toMatchObject({ mode: 'acceptEdits', noEdit: ['/ref', '/vault'], workDirs: ['/other'], readyFile: '/ready' })
    expect(config.readTools).toEqual(expect.arrayContaining(['mcp__antumi_show_preview', 'mcp__antumi_agent_list', 'mcp__antumi_terminal_read']))
    expect(ompExtensionConfig({ ...launch, planOnly: { dirs: ['/work'] }, preferred: { permissionMode: 'acceptEdits' } }, '/ready')).toMatchObject({ mode: 'plan', noEdit: ['/work'], readTools: [] })
    expect(ompExtensionConfig({ ...launch, preferred: { permissionMode: 'bypass' } }, '/ready').mode).toBe('ask')
    expect(ompExtensionConfig({ ...launch, allowBypass: true, preferred: { permissionMode: 'bypass' } }, '/ready').mode).toBe('bypass')
  })

  it('tells it once of its other folders and the ones it may only read', () => {
    expect(ompSystemNote(launch)).toBeNull()
    const note = ompSystemNote({ ...launch, extraProjects: ['/other'], readOnly: { dirs: ['/work'] }, instructions: '你是测试助手' })
    expect(note).toContain('你是测试助手')
    expect(note).toContain('- /other')
    expect(note).toContain('以下文件夹只读')
  })

  it('lists omp user model config files for catalog freshness', () => {
    const home = path.join('/users', 'tester')
    expect(ompCatalogConfigFiles({}, home)).toEqual([
      path.join(home, '.omp', 'agent', 'config.yml'),
      path.join(home, '.omp', 'agent', 'config.yaml'),
      path.join(home, '.omp', 'agent', 'models.yml'),
      path.join(home, '.omp', 'agent', 'models.yaml'),
      path.join(home, '.omp', 'agent', 'models.json')
    ])
    expect(ompCatalogConfigFiles({ OMP_PROFILE: 'work', PI_CONFIG_DIR: '.omp-custom' }, home)[0]).toBe(
      path.join(home, '.omp-custom', 'profiles', 'work', 'agent', 'config.yml')
    )
    expect(ompCatalogConfigFiles({ OMP_PROFILE: '../bad' }, home)).toEqual([])
    expect(adapterOf('omp').catalogConfigFiles).toBe(ompCatalogConfigFiles)
  })
})
