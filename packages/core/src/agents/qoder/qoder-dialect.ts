import { z } from 'zod'
import type { AcpDialect } from '../acp/acp-dialect'
import { QODER_VARIANTS, type QoderVariant } from './qoder-variant'

const MCP_PREFIX = 'mcp__'
const MCP_FALLBACK = /^(.+?)__(.+)$/
const McpInput = z.looseObject({ toolName: z.string().optional() })

function formatMcpTool(value: string | undefined, servers: readonly string[]): string | null {
  if (!value?.startsWith(MCP_PREFIX)) return null
  const rest = value.slice(MCP_PREFIX.length)
  for (const server of servers) {
    const prefix = `${server}__`
    if (rest.startsWith(prefix) && rest.length > prefix.length) return `${server}.${rest.slice(prefix.length)}`
  }
  const fallback = rest.match(MCP_FALLBACK)
  return fallback ? `${fallback[1]}.${fallback[2]}` : null
}

// Shared ACP dialect for both Qoder Global (`qoder --acp`) and Qoder CN (`qodercn --acp`).
// Both CLIs speak the same ACP protocol: four mappable modes (default / acceptEdits / auto / yolo),
// per-model reasoning_effort config options, elicitation/create form questions, and session/resume.
export function createQoderDialect(variant: Pick<QoderVariant, 'label' | 'idPrefix'>, mcpServers: readonly string[] = []): AcpDialect {
  const orderedServers = [...new Set(mcpServers)].sort((a, b) => b.length - a.length)
  return {
    name: variant.label,
    idPrefix: variant.idPrefix,
    preferResume: true,
    modes: { ask: 'default', acceptEdits: 'acceptEdits', auto: 'auto', bypass: 'yolo' },
    readOnlyMode: 'ask',
    // Qoder reports a missing or foreign session ID as "Invalid session identifier ...", which
    // triggers Antumi's handoff fallback instead of failing the resume permanently.
    isSessionLostError: (message) => /invalid session identifier/i.test(message),
    toolName: (rawInput, _name, title) => {
      const mcpRaw = formatMcpTool(McpInput.safeParse(rawInput).data?.toolName, orderedServers)
      if (mcpRaw) return mcpRaw
      const mcpTitle = formatMcpTool(title, orderedServers)
      if (mcpTitle) return mcpTitle
      if (title === 'Ask user') return 'AskUserQuestion'
      return null
    },
    formQuestions: true,
    formFieldDescriptions: true,
    startNote: (options) => options.extraDirs.length ? `此会话还包含以下项目，请按绝对路径访问；命令分别指定各项目的工作目录：\n${options.extraDirs.map((dir) => `- ${dir}`).join('\n')}` : null
  }
}

export const qoderDialect = createQoderDialect(QODER_VARIANTS.qoder)
export const qodercnDialect = createQoderDialect(QODER_VARIANTS.qodercn)
