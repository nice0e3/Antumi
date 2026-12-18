import { z } from 'zod'
import { antigravityProviderError, antigravityToolFailureError, RESERVED_MCP_SERVER_NAME } from '@antumi/protocol'
import type { AcpDialect } from '../acp/acp-dialect'
import { AntigravityTodos } from './antigravity-todos'

const text = z.string().optional()
const Command = z.looseObject({ CommandLine: text, command_line: text, commandLine: text, Cwd: text, working_dir: text, workingDir: text, cwd: text, toolSummary: text })
const File = z.looseObject({ Path: text, path: text, AbsolutePath: text, absolute_path: text, TargetFile: text, targetFile: text, target_file: text, file_path: text, filePath: text })
const fileKeys = new Set(Object.keys(File.shape))
const Mcp = z.looseObject({ ServerName: text, ToolName: text, Arguments: z.unknown().optional() })
const Subagent = z.looseObject({ Role: text, TypeName: text, Prompt: text })
const Output = z.looseObject({ output: text, combinedOutput: text, formatted_output: text, stderr: text, exitCode: z.number().nullish(), exit_code: z.number().nullish() })

export function normalizeAntigravityPath(filePath: string): string {
  const windows = filePath.match(/^\/([A-Za-z]:[\\/].*)$/)
  return windows?.[1] ? windows[1].replaceAll('/', '\\') : filePath
}

function commandInput(rawInput: unknown) {
  const input = Command.safeParse(rawInput).data
  const command = input?.CommandLine ?? input?.command_line ?? input?.commandLine
  const cwd = input?.Cwd ?? input?.working_dir ?? input?.workingDir ?? input?.cwd
  return command === undefined ? undefined : { command, ...(cwd ? { cwd } : {}) }
}

function filePathOf(rawInput: unknown, locations?: { path: string }[]) {
  const input = File.safeParse(rawInput).data
  const filePath = input?.Path ?? input?.path ?? input?.AbsolutePath ?? input?.absolute_path ?? input?.TargetFile ?? input?.targetFile ?? input?.target_file ?? input?.file_path ?? input?.filePath ?? locations?.[0]?.path
  return filePath === undefined ? undefined : normalizeAntigravityPath(filePath)
}

function fileInput(rawInput: unknown, locations?: { path: string }[]) {
  const input = File.safeParse(rawInput).data
  const path = filePathOf(rawInput, locations)
  return path === undefined ? undefined : { path, ...Object.fromEntries(Object.entries(input ?? {}).filter(([key]) => !fileKeys.has(key))) }
}

function toolOutput(rawOutput: unknown, context?: { name: string }) {
  if (context?.name !== 'commandExecution') return undefined
  if (!rawOutput || typeof rawOutput !== 'object' || Array.isArray(rawOutput)) return undefined
  if (!('exit_code' in rawOutput || 'exitCode' in rawOutput || 'combinedOutput' in rawOutput || 'formatted_output' in rawOutput)) return undefined
  const result = Output.safeParse(rawOutput).data
  return result ? { text: result.output || result.combinedOutput || result.formatted_output || result.stderr || '', exitCode: result.exitCode ?? result.exit_code ?? null } : undefined
}

const toolDescription: AcpDialect['toolDescription'] = (rawInput, context) => context.name === 'commandExecution' ? Command.safeParse(rawInput).data?.toolSummary?.trim() || null : null
const previousTitle = (context: { title?: string; previousTitle?: string }) => context.previousTitle && /^(?:Run(?:ning)?\b|MCP Tool\b|File\s+[\\/])/i.test(context.title ?? '') ? context.previousTitle : null

const fileTool = (name: string | undefined, kind?: string) => name === 'read' || name === 'fileChange' || ['read', 'edit', 'delete', 'move'].includes(kind ?? '')
const antumiPrefix = `mcp_${RESERVED_MCP_SERVER_NAME}_`
// The chat names, counts and draws these kinds itself; any other kind leaves a named tool its name.
const namedKinds = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch'])

// Google's Antigravity ACP server: standard ACP with its models and thinking levels in the session
// config. Sign-in is its Google login, which opens the browser the first time.
// agy_acp_server 1.4.1 rejects concurrent prompts: Concurrent receive_steps() calls are not supported.
export const antigravityDialect: AcpDialect = {
  name: 'Antigravity',
  idPrefix: 'antigravity',
  modes: { ask: 'default', acceptEdits: 'auto_edit', bypass: 'yolo' },
  readOnlyMode: 'ask',
  authMethod: 'oauth-personal',
  outputIncludesThought: true,
  normalizePath: normalizeAntigravityPath,
  // Keep command and file cards readable across managed-acp's input and title wrappers.
  toolInput: (rawInput, context) => rawInput === undefined ? undefined : commandInput(rawInput) ?? fileInput(rawInput, context.locations) ?? rawInput,
  toolTitle: (rawInput, context) => (context.name === 'commandExecution' ? commandInput(rawInput)?.command : fileTool(context.name, context.kind) ? filePathOf(rawInput, context.locations) : null) ?? previousTitle(context),
  toolDescription,
  toolOutput,
  providerError: (text) => antigravityProviderError(text, 'zh-CN', 'managed-acp'),
  toolRuntimeError: (rawOutput) => antigravityToolFailureError(rawOutput, 'zh-CN', 'managed-acp'),
  // Its session takes no additional directories.
  startNote: (options) => options.extraDirs.length ? `此会话还包含以下项目，请按绝对路径访问；命令分别指定各项目的工作目录：\n${options.extraDirs.map((dir) => `- ${dir}`).join('\n')}` : null
}

export const antigravityAgyCliDialect: AcpDialect = {
  name: 'Antigravity',
  idPrefix: 'antigravity',
  modes: { ask: 'default', acceptEdits: 'accept-edits', auto: 'auto', plan: 'plan' },
  readOnlyMode: 'ask',
  processBypass: true,
  steer: { method: 'session/prompt', key: 'prompt', mode: 'takeover', outcome: () => null },
  preferResume: true,
  authMethod: 'oauth-personal',
  outputIncludesThought: true,
  isSessionLostError: (message) => /conversation not found|invalid session|session.*not found|does not exist|failed to read session/i.test(message),
  createTodos: () => new AntigravityTodos(),
  formQuestions: true,
  formFieldTitles: true,
  normalizePath: normalizeAntigravityPath,
  toolName: (rawInput, name, _title, _toolCallId, context) => {
    const previous = context?.previous
    if (name === 'call_mcp_tool') {
      const input = Mcp.safeParse(rawInput).data
      const server = input?.ServerName?.trim()
      const tool = input?.ToolName?.trim()
      return server && tool ? `${server}.${tool}` : previous ?? 'call_mcp_tool'
    }
    if (!name || (previous && !context?.kind)) return previous ?? null
    if (name.startsWith(antumiPrefix)) return `${RESERVED_MCP_SERVER_NAME}.${name.slice(antumiPrefix.length)}`
    if (name === 'invoke_subagent') return 'Task'
    if (name === 'ask_question') return 'AskUserQuestion'
    if (name === 'search_web') return 'webSearch'
    return namedKinds.has(context?.kind ?? '') || ['read_file', 'edit_file', 'write_file', 'run_command'].includes(name) ? null : name
  },
  toolInput: (rawInput, context) => {
    if (rawInput === undefined) return undefined
    if (context.name === 'call_mcp_tool') {
      const args = Mcp.safeParse(rawInput).data?.Arguments
      if (args !== undefined) {
        const input = z.looseObject({ path: text }).safeParse(args).data
        return input?.path ? { ...input, path: normalizeAntigravityPath(input.path) } : args
      }
    }
    if (context.name === 'invoke_subagent') {
      const input = Subagent.safeParse(rawInput).data
      if (input && (input.Role !== undefined || input.TypeName !== undefined || input.Prompt !== undefined)) return {
        ...(input.Role === undefined ? {} : { description: input.Role }),
        ...(input.TypeName === undefined ? {} : { subagent_type: input.TypeName }),
        ...(input.Prompt === undefined ? {} : { prompt: input.Prompt })
      }
    }
    if (context.name === 'run_command' || context.kind === 'execute') {
      const command = commandInput(rawInput)
      const summary = Command.safeParse(rawInput).data?.toolSummary
      if (command) return { ...command, ...(summary ? { description: summary } : {}) }
    }
    if (fileTool(undefined, context.kind) || ['read_file', 'edit_file', 'write_file'].includes(context.name ?? '')) return fileInput(rawInput, context.locations) ?? rawInput
    return rawInput
  },
  toolTitle: (rawInput, context) => {
    if (context.name === 'commandExecution') return commandInput(rawInput)?.command ?? previousTitle(context)
    if (context.name === 'Task') {
      const input = Subagent.safeParse(rawInput).data
      return input?.Role ?? input?.TypeName ?? previousTitle(context)
    }
    if (context.name === 'webSearch') return z.looseObject({ query: text }).safeParse(rawInput).data?.query ?? previousTitle(context)
    if (context.name === 'AskUserQuestion') return z.looseObject({ questions: z.array(z.looseObject({ question: z.string() })) }).safeParse(rawInput).data?.questions[0]?.question ?? previousTitle(context)
    if (context.name === `${RESERVED_MCP_SERVER_NAME}.show_preview`) {
      const args = context.rawName === 'call_mcp_tool' ? Mcp.safeParse(rawInput).data?.Arguments : rawInput
      const input = z.looseObject({ path: text, title: text }).safeParse(args).data
      return input?.path ? normalizeAntigravityPath(input.path) : input?.title ?? previousTitle(context)
    }
    return (fileTool(context.name, context.kind) ? filePathOf(rawInput, context.locations) : null) ?? previousTitle(context)
  },
  toolDescription,
  toolOutput,
  providerError: (text) => antigravityProviderError(text, 'zh-CN', 'agy-cli'),
  toolRuntimeError: (rawOutput) => antigravityToolFailureError(rawOutput, 'zh-CN', 'agy-cli'),
  startNote: antigravityDialect.startNote
}

export const antigravityProviderDialect: AcpDialect = {
  ...antigravityAgyCliDialect,
  modes: { ask: 'default', acceptEdits: 'accept-edits', plan: 'plan' },
  authMethod: 'gemini-api-key'
}

export const dialectForBackend = (backend?: string | null): AcpDialect => backend === 'agy-cli' ? antigravityAgyCliDialect : antigravityDialect
