import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ompAgentDir, ompMcpServers } from './omp-mcp'

let home = ''
let project = ''
const agent = () => path.join(home, '.omp', 'agent')
function write(file: string, text: unknown) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text))
}

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'antumi-omp-home-'))
  project = mkdtempSync(path.join(os.tmpdir(), 'antumi-omp-project-'))
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(project, { recursive: true, force: true })
})

describe('omp’s own MCP servers', () => {
  it('finds its agent folder as omp does: a named profile’s, else PI_CODING_AGENT_DIR or the default', () => {
    expect(ompAgentDir({}, '/h')).toBe(path.join('/h', '.omp', 'agent'))
    expect(ompAgentDir({ PI_CODING_AGENT_DIR: '/custom' }, '/h')).toBe('/custom')
    expect(ompAgentDir({ OMP_PROFILE: 'work', PI_CODING_AGENT_DIR: '/custom' }, '/h')).toBe(path.join('/h', '.omp', 'profiles', 'work', 'agent'))
    expect(ompAgentDir({ OMP_PROFILE: 'default' }, '/h')).toBe(path.join('/h', '.omp', 'agent'))
    expect(ompAgentDir({ OMP_PROFILE: 'Bad Name' }, '/h')).toBeNull()
  })

  it('reads the project’s before the user’s, the first of a name winning, without those turned off', () => {
    write(path.join(project, '.omp', 'mcp.json'), { mcpServers: { shared: { command: 'project-shared' }, local: { url: 'http://localhost:9/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } } } })
    write(path.join(agent(), 'mcp.json'), {
      mcpServers: { shared: { command: 'user-shared' }, files: { command: 'npx', args: ['files-mcp'], env: { ROOT: '${PI_CODING_AGENT_DIR}/files' } }, off: { command: 'x', enabled: false }, forced: { command: 'y', enabled: 'false' }, denied: { command: 'z' }, elsewhere: { command: 'w', cwd: '/tmp' }, sse: { type: 'sse', url: 'http://x' } },
      disabledServers: ['denied'],
      enabledServers: ['forced']
    })
    expect(ompMcpServers(project, { TOKEN: 't0k' }, home)).toEqual([
      { name: 'shared', type: 'stdio', command: 'project-shared', args: [] },
      { name: 'local', type: 'http', url: 'http://localhost:9/mcp', headers: { Authorization: 'Bearer t0k' } },
      { name: 'files', type: 'stdio', command: 'npx', args: ['files-mcp'], env: { ROOT: `${agent()}/files` } },
      { name: 'forced', type: 'stdio', command: 'y', args: [] }
    ])
  })

  it('honours the switches in its settings, and reads none where omp would not start', () => {
    write(path.join(project, '.omp', 'mcp.json'), { mcpServers: { project: { command: 'p' } } })
    write(path.join(agent(), 'mcp.json'), { mcpServers: { user: { command: 'u' }, muted: { command: 'm' } } })
    write(path.join(agent(), 'config.yml'), 'mcp:\n  enableProjectConfig: false\ndisabledExtensions:\n  - mcp:muted\n')
    expect(ompMcpServers(project, {}, home).map((server) => server.name)).toEqual(['user'])
    write(path.join(agent(), 'config.yml'), 'disabledProviders: [native]\n')
    expect(ompMcpServers(project, {}, home)).toEqual([])
    write(path.join(agent(), 'config.yml'), 'mcp: [unclosed\n')
    expect(ompMcpServers(project, {}, home)).toEqual([])
  })
})
