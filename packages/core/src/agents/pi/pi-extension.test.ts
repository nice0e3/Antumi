import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { PI_CONFIG_ENV, PI_EXTENSION_SOURCE, type PiExtensionConfig } from './pi-extension'

type Handler = (event: { toolName: string; input: Record<string, unknown> }) => Promise<{ block: true; reason: string } | undefined>
type Command = { handler: (args: string) => Promise<void> }

const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-pi-extension-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let loads = 0

// The extension as Pi loads it, with the config of one start, into a stand-in for Pi's API.
async function load(config: PiExtensionConfig) {
  const file = path.join(dir, `extension-${++loads}.mjs`)
  writeFileSync(file, PI_EXTENSION_SOURCE)
  process.env[PI_CONFIG_ENV] = JSON.stringify(config)
  const extension: { default: (pi: unknown) => void } = await import(pathToFileURL(file).href)
  const servers: Array<[string, unknown]> = []
  const providers: Array<[string, unknown]> = []
  const commands = new Map<string, Command>()
  let toolCall: Handler = async () => undefined
  extension.default({
    registerMcpServer: (name: string, server: unknown) => servers.push([name, server]),
    registerProvider: (name: string, provider: unknown) => providers.push([name, provider]),
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    on: (event: string, handler: Handler) => { if (event === 'tool_call') toolCall = handler }
  })
  const blocked = async (toolName: string, input: Record<string, unknown> = {}) => (await toolCall({ toolName, input }))?.reason ?? null
  return { servers, providers, commands, blocked }
}

const CONFIG: PiExtensionConfig = { mode: 'ask', servers: {}, noEdit: [], workDirs: [], readTools: ['mcp__antumi__show_preview'] }

const PROVIDER = { name: 'antumi-glm', baseUrl: 'https://open.bigmodel.cn/api/anthropic', api: 'anthropic-messages' as const, bearer: true, headers: {}, models: [] }
const KEY = 'ANTUMI_MODEL_PROVIDER_KEY'

describe('Antumi extension for Pi', () => {
  it('allows only named project tools in a channel, regardless of mode, and registers no mode command', async () => {
    const { commands, blocked } = await load({ ...CONFIG, lockdown: true, mode: 'bypass', readTools: ['mcp__antumi__project_read'] })
    expect(commands.size).toBe(0)
    expect(await blocked('mcp__antumi__project_read')).toBeNull()
    for (const tool of ['read', 'grep', 'find', 'ls', 'bash', 'powershell', 'edit', 'write', 'codemode', 'tool_search', 'mcp__hostile__read', 'mcp__antumi__terminal_run']) {
      expect(await blocked(tool, { command: 'cat /etc/passwd' })).toContain('只能使用指定的项目工具')
    }
  })
  it('registers the model provider with its key, then takes the key out of the environment Pi starts tools in', async () => {
    process.env[KEY] = 'sk-secret'
    const { providers } = await load({ ...CONFIG, provider: PROVIDER })
    expect(providers).toEqual([['antumi-glm', { name: 'antumi-glm', baseUrl: 'https://open.bigmodel.cn/api/anthropic', api: 'anthropic-messages', apiKey: 'sk-secret', headers: { authorization: 'Bearer sk-secret' }, models: [] }]])
    expect(process.env[KEY]).toBeUndefined()
  })

  it('keeps a key Pi would read as a variable or a command its own', async () => {
    process.env[KEY] = '$dollar'
    expect((await load({ ...CONFIG, provider: { ...PROVIDER, bearer: false } })).providers[0]?.[1]).toMatchObject({ apiKey: '$$dollar' })
    process.env[KEY] = '!bang'
    expect((await load({ ...CONFIG, provider: { ...PROVIDER, bearer: false } })).providers[0]?.[1]).toMatchObject({ apiKey: '$ANTUMI_MODEL_PROVIDER_KEY' })
    expect(process.env[KEY]).toBe('!bang')
    delete process.env[KEY]
  })

  it('brings Antumi MCP servers in as tools the model sees', async () => {
    const { servers } = await load({ ...CONFIG, servers: { antumi: { command: 'node', args: ['mcp.mjs'] }, docs: { url: 'https://docs.example/mcp' } } })
    expect(servers).toEqual([['antumi', { command: 'node', args: ['mcp.mjs'], exposure: 'direct' }], ['docs', { url: 'https://docs.example/mcp', exposure: 'direct' }]])
  })

  it('lets everything through by default, but edits in a read-only folder', async () => {
    const { blocked } = await load({ ...CONFIG, noEdit: ['/vault'] })
    expect(await blocked('bash', { command: 'rm -rf build' })).toBeNull()
    expect(await blocked('write', { path: 'src/a.ts' })).toBeNull()
    expect(await blocked('edit', { path: '/vault/note.md' })).toMatch(/只读文件夹/)
    expect(await blocked('edit', { path: '/vault' })).toMatch(/只读文件夹/)
    expect(await blocked('edit', { path: '/vault/..secret.md' })).toMatch(/只读文件夹/)
    expect(await blocked('write', { path: '/vault/..dir/note.md' })).toMatch(/只读文件夹/)
    expect(await blocked('write', { path: '/vault-other/note.md' })).toBeNull()
  })

  it('edits only in its folders in the automatic mode, and runs any command', async () => {
    const { blocked } = await load({ ...CONFIG, mode: 'acceptEdits', workDirs: ['/work/other'] })
    expect(await blocked('edit', { path: 'src/a.ts' })).toBeNull()
    expect(await blocked('edit', { path: '..notes.ts' })).toBeNull()
    expect(await blocked('write', { path: '..cache/a.ts' })).toBeNull()
    expect(await blocked('write', { path: path.join(process.cwd(), 'b.ts') })).toBeNull()
    expect(await blocked('write', { path: '/work/other/c.ts' })).toBeNull()
    expect(await blocked('write', { path: '/work/other/..draft.ts' })).toBeNull()
    expect(await blocked('write', { path: '/etc/hosts' })).toMatch(/项目外/)
    expect(await blocked('edit', { path: '..' })).toMatch(/项目外/)
    expect(await blocked('edit', { path: '../outside.ts' })).toMatch(/项目外/)
    expect(await blocked('bash', { command: 'rm -rf build' })).toBeNull()
  })

  it.each(['plan', 'readOnly'] as const)('enforces read-only tools in %s mode', async (mode) => {
    const { blocked } = await load({ ...CONFIG, mode })
    for (const tool of ['read', 'grep', 'find', 'ls', 'mcp__antumi__show_preview']) expect(await blocked(tool, { path: 'a' })).toBeNull()
    for (const command of [
      'git log --oneline', 'git status', 'ls -la', 'rg TODO src', 'find . -name "*.ts"',
      'rg -n "alpha|beta" README.md', 'grep -nE "(a|b)" "file name"', 'rg -in -e "a|b" src',
    ]) expect(await blocked('bash', { command })).toBeNull()
    const singleQuoted = await blocked('bash', { command: "rg -n 'alpha|beta' README.md" })
    if (process.platform === 'win32') expect(singleQuoted).toContain('只读命令')
    else expect(singleQuoted).toBeNull()
    for (const command of [
      'rm a', 'git branch new', 'find . -delete', 'find . -name "a|b"', 'rg foo | head',
      'rg "a|b" | head', 'rg "a|b" > out.txt', 'rg "a|b" < in.txt', 'rg "a|b"; echo hello',
      'rg "a|$HOME"', 'rg "a|$(echo beta)"', 'rg "unterminated|pattern', 'rg "a|b" \\',
      'rg "a|b"' + '\n' + 'echo hello', 'rg "a|b"' + '\r' + 'echo hello', 'rg "a|b" --help',
    ]) expect(await blocked('bash', { command })).toContain('只读命令')
    const modeLabel = mode === 'plan' ? '规划模式' : '只读模式'
    expect(await blocked('edit', { path: 'a' })).toContain(modeLabel)
    expect(await blocked('mcp__antumi__terminal_run', { command: 'ls' })).toContain(modeLabel)
  })

  it('switches mode by its command, which takes only Antumi modes', async () => {
    const { commands, blocked } = await load(CONFIG)
    const command = commands.get('antumi-mode')
    await command?.handler('readOnly')
    expect(await blocked('write', { path: 'a' })).toMatch(/只读模式/)
    await expect(command?.handler('yolo') ?? Promise.resolve()).rejects.toThrow(/unknown mode/)
    await command?.handler(' bypass ')
    expect(await blocked('write', { path: 'a' })).toBeNull()
  })
})
