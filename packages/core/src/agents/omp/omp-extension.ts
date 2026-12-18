import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { AgentStage } from '../agent-adapter'
import { clearMcpReadyFile } from '../mcp-ready-file'
import { READ_ONLY_COMMAND_SOURCE } from '../read-only-command'
import { OMP_FENCED_MODES, OMP_MODE_COMMAND, OMP_MODES, type OmpMode } from './omp-modes'

// What the extension is told, through ANTUMI_OMP in omp's environment: one process's mode and
// fences, so the file itself is the same for every start.
export type OmpExtensionConfig = {
  mode: OmpMode
  // Folders no edit or write may touch, in any mode.
  noEdit: string[]
  // Folders besides its own that acceptEdits lets it edit: the other projects, a vault it may write.
  workDirs: string[]
  // MCP tools, as omp names them, that plan and readOnly still allow and ask does not ask about.
  readTools: string[]
  // Written once the extension is loaded: without it the process runs unguarded, so it never starts.
  readyFile: string
}

export const OMP_CONFIG_ENV = 'ANTUMI_OMP'

// omp's tools that only read or ask the user, by the approval tier each declares as read (its
// tools/*.ts in 19.4); tool_search only loads other tools' descriptions.
const READ_TOOLS = ['read', 'grep', 'glob', 'find', 'ls', 'ast_grep', 'ask', 'think', 'todo', 'wait', 'yield', 'checkpoint', 'recall', 'reflect', 'web_search', 'tool_search']

// Antumi's extension for omp, which asks nothing itself: it holds Antumi's modes, refusing in plan
// and readOnly what would change anything, and in ask asking the user (ctx.ui.select, which omp's
// ACP sends as a form shaped as its own approvals). Plain JavaScript omp loads with --extension:
// no build step, no imports beyond Node's own.
export const OMP_EXTENSION_SOURCE = `import fs from 'node:fs'
import path from 'node:path'

const config = JSON.parse(process.env.${OMP_CONFIG_ENV} || '{}')
const MODES = new Set(${JSON.stringify(OMP_MODES)})
const FENCED = new Set(${JSON.stringify(OMP_FENCED_MODES)})
const READ_TOOLS = new Set(${JSON.stringify(READ_TOOLS)})
${READ_ONLY_COMMAND_SOURCE}
// Its tools that change files, whose targets the fences check.
const EDIT_TOOLS = new Set(['write', 'edit', 'ast_edit'])
let mode = MODES.has(config.mode) ? config.mode : 'ask'
// Tools the user let run for the rest of the session, in ask.
const granted = new Set()

function inside(file, dir) {
  const relative = path.relative(dir, file)
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
}

// The files a call writes, as omp's own plan-mode guard reads them: write's path, the [path#TAG]
// headers and patch lines of an edit, the folders an ast_edit's globs start in. null: not told.
function targets(name, input) {
  if (name === 'write') return typeof input.path === 'string' ? [input.path] : null
  if (name === 'ast_edit') return Array.isArray(input.paths) && input.paths.length ? input.paths.map((glob) => String(glob).split(/[*?[{]/)[0] || '.') : ['.']
  if (name !== 'edit') return []
  const found = []
  if (typeof input.path === 'string') found.push(input.path)
  for (const each of Array.isArray(input.edits) ? input.edits : []) if (each && typeof each.path === 'string') found.push(each.path)
  for (const line of (typeof input.input === 'string' ? input.input : '').split('\\n')) {
    const header = /^\\[(?:(.+)#[0-9A-Fa-f]{4}|([^#\\]]+))\\]\\s*$/.exec(line)
    const patch = /^\\*\\*\\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/.exec(line)
    const hit = header ? header[1] ?? header[2] : patch ? patch[1] : null
    if (hit) found.push(hit.trim())
  }
  return found.length ? found : null
}

// A session's scratch files (local://) are no project's; another scheme names no file.
const scheme = (target) => /^[a-z][a-z0-9+.-]*:\\/\\//i.exec(target)?.[0] ?? null

// Why a call may not run, or null; ask: whether it is one to ask about rather than refuse.
function refusal(name, input) {
  const files = EDIT_TOOLS.has(name) ? targets(name, input) : []
  const paths = (files ?? []).filter((target) => !scheme(target)).map((target) => path.resolve(process.cwd(), target))
  const fenced = paths.find((file) => (config.noEdit || []).some((dir) => inside(file, dir)))
  if (fenced) return { reason: fenced + ' 在只读文件夹里，不能修改（Antumi）' }
  if (mode === 'bypass') return null
  if (mode === 'acceptEdits') {
    if (files === null) return { reason: '看不出 ' + name + ' 要改哪些文件，自动模式下不能运行（Antumi）' }
    const outside = paths.find((file) => ![process.cwd(), ...(config.workDirs || [])].some((dir) => inside(file, dir)))
    return outside ? { reason: outside + ' 在项目外，自动模式下不能修改（Antumi）' } : null
  }
  if (READ_TOOLS.has(name) || (config.readTools || []).includes(name)) return null
  if (name === 'bash' && readOnlyCommand(input.command)) return null
  if (files && files.length && files.every((target) => scheme(target) === 'local://')) return null
  if (mode === 'ask') return { ask: true }
  const where = mode === 'plan' ? '规划模式' : '只读模式'
  const what = name === 'bash' ? '这条命令（只允许不带管道、重定向的只读命令）' : name
  return { reason: where + '下不能运行' + what + '：只读代码、搜索文件，不要修改任何东西（Antumi）' }
}

// What the approval says beyond the tool: the command, the files, or the arguments.
function summary(name, input) {
  if (name === 'bash' && typeof input.command === 'string') return '$ ' + input.command
  const files = EDIT_TOOLS.has(name) ? targets(name, input) : null
  if (files && files.length) return files.join('\\n')
  const text = JSON.stringify(input, null, 2) || ''
  return text.length > 2000 ? text.slice(0, 2000) + '…' : text
}

// The same choices omp's own approvals offer, so one reading in Antumi serves both.
async function asked(ctx, name, input) {
  if (granted.has(name)) return true
  const session = 'Approve ' + name + ' for this session'
  const choice = await ctx.ui.select('Allow tool: ' + name + '\\n' + summary(name, input), ['Approve', session, 'Deny'])
  if (choice === session) granted.add(name)
  return choice === 'Approve' || choice === session
}

export default function antumi(pi) {
  pi.registerCommand(${JSON.stringify(OMP_MODE_COMMAND)}, {
    description: 'Antumi: switch permission mode',
    handler: async (args) => {
      const next = String(args || '').trim()
      if (!MODES.has(next)) throw new Error('unknown mode: ' + next)
      mode = next
    }
  })
  pi.on('tool_call', async (event, ctx) => {
    const name = event.toolName
    const input = event.input || {}
    const refused = refusal(name, input)
    if (!refused) return undefined
    if (refused.ask) return (ctx && ctx.ui && await asked(ctx, name, input)) ? undefined : { block: true, reason: '用户拒绝了这次调用（Antumi）' }
    return { block: true, reason: refused.reason }
  })
  if (config.readyFile) fs.writeFileSync(config.readyFile, 'ready')
}
`

// Where one stage's start puts the extension: the conversation's own folder, beside its ready file.
export function ompExtensionFile(stage: Pick<AgentStage, 'sessionsRoot' | 'conversationId' | 'stageId'>): string {
  return path.join(stage.sessionsRoot, stage.conversationId, 'omp', `antumi-extension-${stage.stageId}.mjs`)
}

export function ompReadyFile(stage: Pick<AgentStage, 'sessionsRoot' | 'conversationId' | 'stageId'>): string {
  return path.join(stage.sessionsRoot, stage.conversationId, 'omp', `extension-ready-${stage.stageId}`)
}

export async function writeOmpExtension(stage: Pick<AgentStage, 'sessionsRoot' | 'conversationId' | 'stageId'>): Promise<string> {
  const file = ompExtensionFile(stage)
  // Makes the folder, private to the user, and drops what an earlier start of the stage left.
  await clearMcpReadyFile(file)
  await clearMcpReadyFile(ompReadyFile(stage))
  await writeFile(file, OMP_EXTENSION_SOURCE, { mode: 0o600 })
  return file
}
