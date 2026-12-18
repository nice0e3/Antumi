import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { OMP_CONFIG_ENV, OMP_EXTENSION_SOURCE, type OmpExtensionConfig } from './omp-extension'

type Ui = { select: (title: string, options: string[]) => Promise<string | undefined> }
type Handler = (event: { toolName: string; input: Record<string, unknown> }, ctx: { ui: Ui }) => Promise<{ block: true; reason: string } | undefined>
type Command = { handler: (args: string) => Promise<void> }

const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-omp-extension-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let loads = 0

// The extension as omp loads it, with the config of one start, into a stand-in for omp's API; the
// user's answers to what it asks come from answer.
async function load(config: Partial<OmpExtensionConfig>, answer: (title: string, options: string[]) => string | undefined = () => undefined) {
  const file = path.join(dir, `extension-${++loads}.mjs`)
  writeFileSync(file, OMP_EXTENSION_SOURCE)
  const readyFile = path.join(dir, `ready-${loads}`)
  process.env[OMP_CONFIG_ENV] = JSON.stringify({ mode: 'ask', noEdit: [], workDirs: [], readTools: ['mcp__antumi_show_preview'], readyFile, ...config })
  const extension: { default: (pi: unknown) => void } = await import(pathToFileURL(file).href)
  const commands = new Map<string, Command>()
  const asked: string[] = []
  let toolCall: Handler = async () => undefined
  extension.default({
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    on: (event: string, handler: Handler) => { if (event === 'tool_call') toolCall = handler }
  })
  const ui: Ui = { select: async (title, options) => { asked.push(title); return answer(title, options) } }
  const blocked = async (toolName: string, input: Record<string, unknown> = {}) => (await toolCall({ toolName, input }, { ui }))?.reason ?? null
  return { commands, blocked, asked, ready: existsSync(readyFile) }
}

const cwd = process.cwd()

describe('Antumi extension for omp', () => {
  it('says it is loaded and switches mode on its command', async () => {
    const { commands, blocked, ready } = await load({ mode: 'readOnly' })
    expect(ready).toBe(true)
    expect(await blocked('write', { path: 'a.txt', content: '' })).toContain('只读模式')
    await commands.get('antumi-mode')?.handler('bypass')
    expect(await blocked('write', { path: 'a.txt', content: '' })).toBeNull()
    await expect(commands.get('antumi-mode')?.handler('nonsense')).rejects.toThrow('unknown mode')
  })

  it('lets plan and readOnly read, search and run read-only commands, and refuses the rest', async () => {
    for (const mode of ['plan', 'readOnly'] as const) {
      const { blocked } = await load({ mode })
      for (const tool of ['read', 'grep', 'glob', 'ast_grep', 'ask', 'todo', 'mcp__antumi_show_preview']) expect(await blocked(tool, { path: 'a.txt' })).toBeNull()
      for (const command of [
        'git diff HEAD', 'git status', 'ls -la', 'rg TODO src', 'find . -name "*.ts"',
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
      for (const tool of ['write', 'edit', 'ast_edit', 'eval', 'task', 'mcp__antumi_terminal_run', 'mcp__echo_echo']) expect(await blocked(tool, { path: 'a.txt' })).toContain(mode === 'plan' ? '规划模式' : '只读模式')
      // A session's scratch file is no project's.
      expect(await blocked('write', { path: 'local://notes.md', content: '' })).toBeNull()
    }
  })

  it('refuses edits outside the project in acceptEdits, and edits it cannot place', async () => {
    const other = path.join(os.tmpdir(), 'antumi-other-project')
    const { blocked } = await load({ mode: 'acceptEdits', workDirs: [other] })
    expect(await blocked('write', { path: 'src/a.ts', content: '' })).toBeNull()
    expect(await blocked('write', { path: '..notes.ts', content: '' })).toBeNull()
    expect(await blocked('write', { path: path.join(other, 'b.ts'), content: '' })).toBeNull()
    expect(await blocked('write', { path: path.join(other, '..draft.ts'), content: '' })).toBeNull()
    expect(await blocked('bash', { command: 'rm -rf build' })).toBeNull()
    expect(await blocked('write', { path: '/etc/hosts', content: '' })).toContain(`${path.resolve(cwd, '/etc/hosts')} 在项目外`)
    expect(await blocked('write', { path: '..', content: '' })).toContain('在项目外')
    expect(await blocked('write', { path: '../outside.ts', content: '' })).toContain('在项目外')
    // omp's hashline and patch edits name their files in their input.
    expect(await blocked('edit', { input: '[src/a.ts#5BF9]\nPUT 1.=1:\n+x' })).toBeNull()
    expect(await blocked('edit', { input: '[/etc/passwd#5BF9]\nREM' })).toContain(`${path.resolve(cwd, '/etc/passwd')} 在项目外`)
    expect(await blocked('edit', { input: '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: /tmp/elsewhere.ts\n*** End Patch' })).toContain(`${path.resolve(cwd, '/tmp/elsewhere.ts')} 在项目外`)
    expect(await blocked('edit', { input: 'nothing to tell a file by' })).toContain('看不出 edit 要改哪些文件')
    expect(await blocked('ast_edit', { paths: ['src/**/*.ts'] })).toBeNull()
    expect(await blocked('ast_edit', { paths: ['/usr/**/*.ts'] })).toContain('在项目外')
  })

  it('never edits a read-only folder, whatever the mode', async () => {
    const reference = path.join(cwd, 'reference')
    for (const mode of ['ask', 'acceptEdits', 'bypass'] as const) {
      const { blocked, asked } = await load({ mode, noEdit: [reference] }, () => 'Approve')
      expect(await blocked('write', { path: 'reference/a.ts', content: '' })).toContain('在只读文件夹里')
      expect(await blocked('write', { path: 'reference', content: '' })).toContain('在只读文件夹里')
      expect(await blocked('write', { path: 'reference/..secret.ts', content: '' })).toContain('在只读文件夹里')
      expect(await blocked('edit', { input: `[${path.join(reference, 'b.ts')}#ABCD]\nREM` })).toContain('在只读文件夹里')
      expect(await blocked('edit', { input: `[${path.join(reference, '..dir', 'c.ts')}#ABCD]\nREM` })).toContain('在只读文件夹里')
      expect(asked).toEqual([])
    }
  })

  it('asks in ask mode for whatever readOnly would refuse, as omp asks, and remembers a session grant', async () => {
    const answers = new Map([['write', 'Approve'], ['bash', 'Deny'], ['mcp__echo_echo', 'Approve mcp__echo_echo for this session']])
    let options: string[] = []
    const { blocked, asked } = await load({ mode: 'ask' }, (title, offered) => { options = offered; return answers.get(title.split('\n')[0]?.replace('Allow tool: ', '') ?? '') })
    expect(await blocked('read', { path: 'a.txt' })).toBeNull()
    expect(await blocked('bash', { command: 'ls' })).toBeNull()
    expect(asked).toEqual([])
    expect(await blocked('write', { path: 'a.txt', content: 'x' })).toBeNull()
    expect(asked.at(-1)).toBe('Allow tool: write\na.txt')
    expect(options).toEqual(['Approve', 'Approve write for this session', 'Deny'])
    expect(await blocked('bash', { command: 'echo hi > b.txt' })).toContain('用户拒绝了')
    expect(asked.at(-1)).toBe('Allow tool: bash\n$ echo hi > b.txt')
    expect(await blocked('mcp__echo_echo', { text: 'ping' })).toBeNull()
    expect(await blocked('mcp__echo_echo', { text: 'again' })).toBeNull()
    expect(asked.filter((title) => title.startsWith('Allow tool: mcp__echo_echo'))).toHaveLength(1)
  })

  it('refuses what it asked about when the question goes unanswered', async () => {
    const { blocked } = await load({ mode: 'ask' })
    expect(await blocked('write', { path: 'a.txt', content: 'x' })).toContain('用户拒绝了')
  })
})
