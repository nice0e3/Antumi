import { z } from 'zod'
import type { ChatContextUse } from '@antumi/protocol'
import { readOnlyCommand } from '../../command-rules'
import type { AcpDialect } from '../acp/acp-dialect'

const AT_MCP = /^@([^/\s]+)\/(.+)$/
const DOUBLE_MCP = /^mcp__(.+?)__(.+)$/
const SINGLE_MCP = /^mcp_(.+)$/

const McpInput = z.looseObject({
  serverName: z.string().optional(),
  toolName: z.string().optional()
})

const KiroModelMeta = z.looseObject({
  kiro: z.looseObject({
    rateMultiplier: z.number().positive().optional(),
    contextWindow: z.number().int().positive().optional()
  }).optional()
})

const TokenBucket = z.looseObject({ tokens: z.number().int().nonnegative() }).optional()
const KiroContextUpdate = z.looseObject({
  _meta: z.looseObject({
    kiro: z.looseObject({
      kind: z.literal('context_usage'),
      breakdown: z.looseObject({
        contextFiles: TokenBucket,
        tools: TokenBucket,
        memory: TokenBucket,
        kiroResponses: TokenBucket,
        yourPrompts: TokenBucket,
        sessionFiles: TokenBucket
      }).optional()
    })
  })
})

// Clear credit/quota exhaustion phrases only — transient rate limits and account suspensions are
// not treated as quota resets.
const OUT_OF_CREDITS = new RegExp([
  String.raw`exceeded your current quota`,
  String.raw`\binsufficient_quota\b`,
  String.raw`\bquota (?:exhausted|exceeded)\b`,
  String.raw`\b(?:no available|insufficient|out of) credits?\b`,
  String.raw`\bcredits? (?:exhausted|limit(?: reached| exceeded)?)\b`,
  String.raw`\bmonthly (?:credit |usage )?limit(?: reached| exceeded)?\b`,
  '额度已?用[尽完]',
  '额度不足'
].join('|'), 'i')

function formatMcpName(value: string | undefined, servers: readonly string[]): string | null {
  if (!value) return null
  const at = value.match(AT_MCP)
  if (at) return `${at[1]}.${at[2]}`
  if (value.startsWith('mcp__')) {
    const rest = value.slice('mcp__'.length)
    for (const server of servers) {
      const prefix = `${server}__`
      if (rest.startsWith(prefix) && rest.length > prefix.length) return `${server}.${rest.slice(prefix.length)}`
    }
    const fallback = value.match(DOUBLE_MCP)
    return fallback ? `${fallback[1]}.${fallback[2]}` : null
  }
  const single = value.match(SINGLE_MCP)
  if (single) {
    const rest = single[1]!
    for (const server of servers) {
      const prefix = `${server}_`
      if (rest.startsWith(prefix) && rest.length > prefix.length) return `${server}.${rest.slice(prefix.length)}`
    }
  }
  return null
}

export function kiroModelMeta(meta: unknown): { costRate: string | null; contextWindow: number | null } {
  const kiro = KiroModelMeta.safeParse(meta).data?.kiro
  const rate = kiro?.rateMultiplier
  return {
    costRate: rate !== undefined && Number.isFinite(rate) ? `x${rate}` : null,
    contextWindow: kiro?.contextWindow ?? null
  }
}

export function kiroContextUsage(update: unknown): ChatContextUse | null {
  const breakdown = KiroContextUpdate.safeParse(update).data?._meta.kiro.breakdown
  if (!breakdown) return null
  const buckets = [
    breakdown.contextFiles,
    breakdown.tools,
    breakdown.memory,
    breakdown.kiroResponses,
    breakdown.yourPrompts,
    breakdown.sessionFiles
  ].filter((bucket) => bucket !== undefined)
  if (!buckets.length) return null
  const used = buckets.reduce((sum, bucket) => sum + bucket.tokens, 0)
  return { used, window: null }
}

const KiroConsent = z.looseObject({
  _meta: z.looseObject({
    kiro: z.looseObject({
      consent: z.looseObject({
        capability: z.string().optional(),
        resource: z.string().optional(),
        triggeringResource: z.string().optional()
      }).optional()
    }).optional()
  }).optional()
})

export function kiroUsageLimit(message: string): { resetsAt: number | null } | null {
  return OUT_OF_CREDITS.test(message) ? { resetsAt: null } : null
}

// Kiro V3 permission requests can omit toolCall.kind/rawInput and carry host-resolved capability
// metadata under _meta.kiro.consent. On read-only stages, automatically refuse file writes and any
// shell command that cannot be proven read-only.
export function kiroReadOnlyRefusal(params: unknown, context: { name: string; kind?: string; command: string | null }): { detail: string; title?: string } | null {
  const consent = KiroConsent.safeParse(params).data?._meta?.kiro?.consent
  if (consent?.capability === 'fs_write') {
    const target = consent.triggeringResource?.trim() || consent.resource?.trim()
    return {
      detail: target ? `只读模式，Antumi 已拒绝修改 ${target}` : '只读模式，Antumi 已拒绝修改文件',
      ...(target ? { title: target } : {})
    }
  }
  if (consent?.capability === 'shell' || context.kind === 'execute' || context.name === 'commandExecution') {
    const commandText = consent?.triggeringResource?.trim() || consent?.resource?.trim() || context.command?.trim() || null
    if (!commandText || !readOnlyCommand(commandText)) {
      return {
        detail: '只读模式，Antumi 已拒绝执行非只读命令',
        ...(commandText ? { title: commandText } : {})
      }
    }
  }
  return null
}

// Kiro CLI V3 (`kiro-cli acp --agent-engine=v3`):
// - Tool approval is governed by the `autopilot` config option (`off` = Supervised, `on` = Autopilot),
//   separate from workflow modes (`vibe`, `spec`, `plan`, ...).
// - `session/load` requires `_meta.kiro.requireExisting: true` so missing sessions fail with
//   "Session '...' not found" instead of silently creating an empty session.
// - `additionalDirectories` is honored on `session/new` and `session/load` even though `initialize`
//   omits `sessionCapabilities.additionalDirectories`.
export function createKiroDialect(mcpServers: readonly string[] = []): AcpDialect {
  const orderedServers = [...new Set(mcpServers)].sort((a, b) => b.length - a.length)
  return {
    name: 'Kiro CLI',
    idPrefix: 'kiro',
    permissionConfigId: 'autopilot',
    modes: { ask: 'off', acceptEdits: 'on' },
    readOnlyMode: 'ask',
    readOnlyRefusal: kiroReadOnlyRefusal,
    loadMeta: { kiro: { requireExisting: true } },
    asyncLoadModels: true,
    additionalDirectories: true,
    isSessionLostError: (message) => /session\b.*(?:not found|does not exist)|invalid session|unknown session/i.test(message),
    usageLimit: kiroUsageLimit,
    modelMeta: kiroModelMeta,
    contextUsage: kiroContextUsage,
    toolName: (rawInput, name, title) => {
      const parsed = McpInput.safeParse(rawInput).data
      if (parsed?.serverName && parsed.toolName) return `${parsed.serverName}.${parsed.toolName}`
      const fromInput = formatMcpName(parsed?.toolName, orderedServers)
      if (fromInput) return fromInput
      const fromName = formatMcpName(name, orderedServers)
      if (fromName) return fromName
      const fromTitle = formatMcpName(title, orderedServers)
      if (fromTitle) return fromTitle
      return null
    },
    formQuestions: true,
    startNote: (options) => options.extraDirs.length ? `此会话还包含以下项目，请按绝对路径访问；命令分别指定各项目的工作目录：\n${options.extraDirs.map((dir) => `- ${dir}`).join('\n')}` : null
  }
}

export const kiroDialect = createKiroDialect()
