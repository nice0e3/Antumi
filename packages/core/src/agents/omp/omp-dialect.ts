import { z } from 'zod'
import { AGENT_CALL_TOOLS, MANAGEMENT_TOOLS, PULL_REQUEST_TOOLS, RESERVED_MCP_SERVER_NAME, SQUAD_CALL_TOOLS } from '@antumi/protocol'
import type { AcpDialect } from '../acp/acp-dialect'
import { PLAN_NOTE } from '../../plan-replies'
import { ompMcpServers } from './omp-mcp'
import { OMP_MODE_COMMAND, OMP_MODES } from './omp-modes'

// Its tools whose ACP kind already names them (execute, edit, read, search).
const BUILT_IN_BY_KIND: ReadonlySet<string> = new Set(['bash', 'edit', 'write', 'read', 'grep', 'glob'])
// Antumi's tools named with the server's own prefix, which omp drops from what it calls them.
const PREFIXED: ReadonlySet<string> = new Set([...Object.values(AGENT_CALL_TOOLS), ...Object.values(SQUAD_CALL_TOOLS), ...Object.values(MANAGEMENT_TOOLS), ...Object.values(PULL_REQUEST_TOOLS)].filter((tool) => tool.startsWith(`${RESERVED_MCP_SERVER_NAME}_`)))
const ANTUMI = `mcp__${RESERVED_MCP_SERVER_NAME}_`

// What omp calls an MCP server's tool: mcp__<server>_<tool>, the tool's own <server>_ prefix
// dropped (its docs, approval-mode.md, User overrides).
export function ompMcpToolName(server: string, tool: string): string {
  return `mcp__${server}_${tool.startsWith(`${server}_`) ? tool.slice(server.length + 1) : tool}`
}

// Antumi's name for a tool omp names: its own as antumi.<tool>, as Codex and Cursor name them;
// null leaves a built-in tool to its kind.
function antumiToolName(name: string | undefined): string | null {
  if (!name || BUILT_IN_BY_KIND.has(name)) return null
  if (!name.startsWith(ANTUMI)) return name
  const rest = name.slice(ANTUMI.length)
  const prefixed = `${RESERVED_MCP_SERVER_NAME}_${rest}`
  return `${RESERVED_MCP_SERVER_NAME}.${PREFIXED.has(prefixed) ? prefixed : rest}`
}

// An approval as omp asks one, its own or Antumi's extension's (ctx.ui.select): a form whose one
// field picks among Approve, Approve <tool> for this session and Deny.
const Approval = z.looseObject({ mode: z.literal('form'), message: z.string().startsWith('Allow tool: '), requestedSchema: z.looseObject({ properties: z.record(z.string(), z.looseObject({ enum: z.array(z.string()) })) }) })
// A call's result: what it says as content (a command's call also shows the command it runs there
// first), and for a command the exit code where it did not exit cleanly and the time it took where
// it ran in the foreground.
const ToolResult = z.looseObject({ content: z.array(z.unknown()), details: z.looseObject({ exitCode: z.number().int().optional(), wallTimeMs: z.number().optional(), timedOut: z.unknown().optional(), async: z.unknown().optional() }) })
const TextBlock = z.looseObject({ type: z.literal('text'), text: z.string() })

// omp's ACP (`omp acp`), with Antumi's extension holding every mode (omp-extension.ts).
export const ompDialect: AcpDialect = {
  name: 'omp',
  idPrefix: 'omp',
  modes: Object.fromEntries(OMP_MODES.map((mode) => [mode, mode])),
  modeCommand: (mode) => `/${OMP_MODE_COMMAND} ${mode}`,
  replyPlan: { note: PLAN_NOTE },
  formQuestions: true,
  formFieldTitles: true,
  formOtherSuffix: '__other',
  noteAtLaunch: true,
  // Orca saw an older omp say so of a session its timed-out cancel closed; a missing one says not found.
  isSessionLostError: (message) => message.includes('Unsupported ACP session'),
  toolName: (_rawInput, name) => antumiToolName(name),
  toolOutput: (rawOutput) => {
    const output = ToolResult.safeParse(rawOutput).data
    if (!output) return undefined
    const { exitCode, wallTimeMs, timedOut, async } = output.details
    const text = output.content.flatMap((block) => TextBlock.safeParse(block).data?.text ?? []).join('\n')
    // What it says of the exit, which the card shows by itself.
    const said = text.replace(/^\(no output, exit code -?\d+\)$/, '').replace(/(\n*\[ended by [^\]\n]+\])?\n*\[exit code -?\d+\]$/, '').trimEnd()
    return { text: said, exitCode: exitCode ?? (wallTimeMs !== undefined && !timedOut && !async ? 0 : null) }
  },
  formApproval: (params) => {
    const form = Approval.safeParse(params).data
    const fields = form ? Object.entries(form.requestedSchema.properties) : []
    const [field, schema] = fields[0] ?? []
    if (!form || fields.length !== 1 || !field || !schema) return null
    const [first, ...details] = form.message.split('\n')
    const tool = first?.slice('Allow tool: '.length).trim() ?? ''
    const allow = schema.enum.find((value) => value === 'Approve')
    const deny = schema.enum.find((value) => value === 'Deny')
    if (!allow || !deny) return null
    const allowForSession = schema.enum.find((value) => value.startsWith('Approve ') && value.endsWith(' for this session'))
    const name = tool === 'bash' ? 'commandExecution' : tool === 'write' || tool === 'edit' ? 'fileChange' : antumiToolName(tool) ?? tool
    // Antumi's extension says a command as $ <command> and an edit by its files, one a line.
    const detail = details.join('\n').trim()
    const command = detail.startsWith('$ ') && !detail.includes('\n') ? detail.slice(2) : null
    const [file, ...more] = name === 'fileChange' && !detail.includes(':') ? detail.split('\n') : []
    const title = command ?? file ?? name
    return { tool: name, title, detail: command ? null : file ? more.join('\n') || null : detail || null, field, allow, deny, ...(allowForSession ? { allowForSession } : {}) }
  },
  promptError: (detail, { message }) => !detail ? message : /^No model selected\.|^No API key found for /.test(detail) ? 'omp 还没有可用的模型：在终端运行 omp，用 /login 登录模型服务商，或设置服务商的 API key' : detail,
  ownMcpServers: (cwd) => ompMcpServers(cwd)
}
