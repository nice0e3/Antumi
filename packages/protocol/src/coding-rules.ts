import { z } from 'zod'
import { AgentKind, isAgentKind } from './agent'
import { agentDescriptor } from './agents'

// Unified cross-agent coding rules: pure schemas, matching, budgeting, rendering and stripping
// shared by core and every client.
export const MAX_CODING_RULES = 100
export const MAX_CODING_RULE_NAME_CHARS = 80
export const MAX_CODING_RULE_DESCRIPTION_CHARS = 240
export const MAX_CODING_RULE_CONTENT_CHARS = 12_000
// Soft advisory threshold for always-on rules; above this the UI recommends trimming.
export const RECOMMENDED_ALWAYS_RULE_CHARS = 4_000
// Hard cap reserved for always-on coding rules inside core's 24,000-char start instruction budget.
export const MAX_ALWAYS_RULE_CHARS = 10_000
// Minimum budget kept for saved agent memory when a conversation runs with memory enabled.
export const MEMORY_RESERVE_CHARS = 2_000

export const CODING_RULES_OPEN = '<antumi_rules>'
export const CODING_RULES_CLOSE = '</antumi_rules>'

export const CodingRuleScope = z.enum(['global', 'project'])
export type CodingRuleScope = z.infer<typeof CodingRuleScope>

export const CodingRuleWorkMode = z.enum(['all', 'develop', 'readOnly'])
export type CodingRuleWorkMode = z.infer<typeof CodingRuleWorkMode>

export const CodingRulePrecedence = z.enum(['supplement', 'override'])
export type CodingRulePrecedence = z.infer<typeof CodingRulePrecedence>

// Phase 1 injects 'always'; 'agentRequested' and 'manual' are reserved for Phase 2 on-demand delivery.
export const CodingRuleTrigger = z.enum(['always', 'agentRequested', 'manual'])
export type CodingRuleTrigger = z.infer<typeof CodingRuleTrigger>

export const InstructionDelivery = z.enum(['system-append', 'developer-instructions', 'first-message'])
export type InstructionDelivery = z.infer<typeof InstructionDelivery>

// Tolerate unknown future agent kinds when an older client reads rules saved by a newer core.
const KnownAgentKinds = z.array(z.string()).max(100).transform((list) => list.filter(isAgentKind)).pipe(z.array(AgentKind))

export const CodingRuleFields = z.object({
  name: z.string().trim().min(1).max(MAX_CODING_RULE_NAME_CHARS),
  description: z.string().trim().max(MAX_CODING_RULE_DESCRIPTION_CHARS).default(''),
  content: z.string().trim().min(1).max(MAX_CODING_RULE_CONTENT_CHARS),
  scope: CodingRuleScope.default('global'),
  projectPath: z.string().trim().min(1).max(4096).nullable().default(null),
  // null applies to every agent (including future agents); a non-empty list restricts to those agents.
  agents: KnownAgentKinds.nullable().default(null),
  workMode: CodingRuleWorkMode.default('all'),
  precedence: CodingRulePrecedence.default('supplement'),
  trigger: CodingRuleTrigger.default('always'),
  enabled: z.boolean().default(true)
})
export type CodingRuleFields = z.input<typeof CodingRuleFields>

export const CodingRule = CodingRuleFields.extend({
  id: z.string().uuid(),
  sortOrder: z.number().int().nonnegative(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type CodingRule = z.infer<typeof CodingRule>

export const CodingRuleSkipReason = z.enum([
  'disabled',
  'scope-mismatch',
  'agent-mismatch',
  'mode-mismatch',
  'trigger-not-always',
  'budget-exceeded',
  'feature-off',
  'conversation-opt-out',
  'conversation-deselected',
  'profile-opt-out',
  'unsupported-session'
])
export type CodingRuleSkipReason = z.infer<typeof CodingRuleSkipReason>

export const AppliedCodingRule = z.object({
  id: z.string().uuid(),
  name: z.string(),
  scope: CodingRuleScope,
  projectPath: z.string().nullable(),
  precedence: CodingRulePrecedence,
  trigger: CodingRuleTrigger,
  deliveryStatus: z.enum(['injected', 'fetched', 'attached']).default('injected'),
  chars: z.number().int().nonnegative(),
  content: z.string(),
  ruleUpdatedAt: z.number()
})
export type AppliedCodingRule = z.infer<typeof AppliedCodingRule>

export const UnmatchedCodingRule = z.object({
  id: z.string().uuid(),
  name: z.string(),
  scope: CodingRuleScope,
  projectPath: z.string().nullable(),
  reason: CodingRuleSkipReason
})
export type UnmatchedCodingRule = z.infer<typeof UnmatchedCodingRule>

export const NativeRuleFile = z.object({
  path: z.string(),
  displayPath: z.string(),
  scope: z.enum(['project', 'user']),
  kind: z.string(),
  agents: KnownAgentKinds,
  bytes: z.number().int().nonnegative().nullable()
})
export type NativeRuleFile = z.infer<typeof NativeRuleFile>

// Frozen per-stage snapshot: single source of truth for the header chip, timeline row and inspector.
export const StageRuleSnapshot = z.object({
  conversationId: z.string().uuid(),
  stageId: z.string().uuid(),
  agent: AgentKind,
  delivery: InstructionDelivery,
  builtAt: z.number(),
  totalChars: z.number().int().nonnegative(),
  budgetChars: z.number().int().nonnegative(),
  applied: z.array(AppliedCodingRule),
  skippedByBudget: z.array(UnmatchedCodingRule),
  unmatched: z.array(UnmatchedCodingRule),
  stale: z.boolean().optional()
})
export type StageRuleSnapshot = z.infer<typeof StageRuleSnapshot>

export const CodingRulesPreview = z.object({
  delivery: InstructionDelivery,
  totalChars: z.number().int().nonnegative(),
  budgetChars: z.number().int().nonnegative(),
  applied: z.array(AppliedCodingRule),
  skippedByBudget: z.array(UnmatchedCodingRule),
  unmatched: z.array(UnmatchedCodingRule),
  nativeFiles: z.array(NativeRuleFile),
  rendered: z.string().nullable()
})
export type CodingRulesPreview = z.infer<typeof CodingRulesPreview>

export const ConversationRuleSnapshots = z.object({
  stages: z.array(StageRuleSnapshot),
  nativeFiles: z.array(NativeRuleFile)
})
export type ConversationRuleSnapshots = z.infer<typeof ConversationRuleSnapshots>

// How Antumi delivers start-up instructions to this agent.
export function agentInstructionDelivery(kind: AgentKind): InstructionDelivery {
  return agentDescriptor(kind).instructionDelivery ?? 'first-message'
}

// Cross-platform comparison key for project paths (case-insensitive Windows drive paths).
export function normalizeRuleProjectKey(folder: string): string {
  const trimmed = folder.trim().replace(/[\\/]+$/, '')
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed.toLowerCase()}/`
  const forward = trimmed.replaceAll('\\', '/')
  return /^[A-Za-z]:\//.test(forward) ? forward.toLowerCase() : forward
}

// Strips C0 control chars (keeping newline/tab) and Unicode bidi overrides, and escapes closing
// fence tags so rule text cannot prematurely break out of <antumi_rules>.
const INVISIBLE_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g
const CLOSING_FENCE = /<\/(antumi_rules)\b/gi

export function sanitizeCodingRuleContent(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE_CONTROL, '')
    .replace(CLOSING_FENCE, '<\\/$1')
    .trim()
}

export type CodingRuleEvaluationContext = {
  agent: AgentKind
  projectPaths: readonly string[]
  workMode: 'develop' | 'readOnly'
  budgetChars?: number
  // Explicit per-conversation rule selection; null/undefined uses normal automatic matching.
  selectedRuleIds?: readonly string[] | null
}

export type CodingRuleEvaluation = {
  applied: AppliedCodingRule[]
  skippedByBudget: UnmatchedCodingRule[]
  unmatched: UnmatchedCodingRule[]
  totalChars: number
  budgetChars: number
  rendered: string | null
}

function compareRuleOrder(a: Pick<CodingRule, 'sortOrder' | 'createdAt' | 'id'>, b: Pick<CodingRule, 'sortOrder' | 'createdAt' | 'id'>): number {
  return a.sortOrder - b.sortOrder || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

// Priority packing order: override before supplement, global before project (more static prefix
// first for prompt cache stability), then the user's explicit sort order.
function comparePackOrder(a: CodingRule, b: CodingRule): number {
  const prec = (a.precedence === 'override' ? 0 : 1) - (b.precedence === 'override' ? 0 : 1)
  if (prec !== 0) return prec
  const scope = (a.scope === 'global' ? 0 : 1) - (b.scope === 'global' ? 0 : 1)
  if (scope !== 0) return scope
  return compareRuleOrder(a, b)
}

const FENCE_HEADER = '以下是用户在 Antumi 平台配置的统一编码规则，请在开发、规划、工具调用和代码审查中共同遵循（不可突破安全与权限红线；若用户在本轮对话中明确提出例外，以用户本轮要求为准）。'
const OVERRIDE_HEADER = '[高优先级规则 — 如与全局默认习惯或通用规则文件冲突，必须优先遵循以下规则]'
const SUPPLEMENT_HEADER = '[补充规则 — 与当前项目仓库的 AGENTS.md / CLAUDE.md 共存；若与具体项目仓库规则冲突，以项目仓库规则为准]'

function formatRuleEntry(rule: Pick<AppliedCodingRule, 'name' | 'scope' | 'content'>): string {
  const scopeLabel = rule.scope === 'global' ? '全局' : '项目'
  return `## 规则：${sanitizeCodingRuleContent(rule.name)}（${scopeLabel}）\n${sanitizeCodingRuleContent(rule.content)}`
}

export function renderCodingRulesNote(applied: readonly Pick<AppliedCodingRule, 'name' | 'scope' | 'precedence' | 'content'>[]): string | null {
  if (applied.length === 0) return null
  const overrides = applied.filter((rule) => rule.precedence === 'override')
  const supplements = applied.filter((rule) => rule.precedence !== 'override')
  const sections = [FENCE_HEADER]
  if (overrides.length > 0) {
    sections.push([OVERRIDE_HEADER, ...overrides.map(formatRuleEntry)].join('\n\n'))
  }
  if (supplements.length > 0) {
    sections.push([SUPPLEMENT_HEADER, ...supplements.map(formatRuleEntry)].join('\n\n'))
  }
  return `${CODING_RULES_OPEN}\n${sections.join('\n\n')}\n${CODING_RULES_CLOSE}`
}

export function codingRulesBudget(fixedInstructionChars: number, hasMemory: boolean, maxTotalChars = 24_000): number {
  const reserve = hasMemory ? MEMORY_RESERVE_CHARS : 0
  const room = Math.max(0, maxTotalChars - fixedInstructionChars - reserve - 2)
  return Math.min(MAX_ALWAYS_RULE_CHARS, room)
}

export function evaluateCodingRules(rules: readonly CodingRule[], context: CodingRuleEvaluationContext): CodingRuleEvaluation {
  const budgetChars = Math.max(0, context.budgetChars ?? MAX_ALWAYS_RULE_CHARS)
  const projects = new Set(context.projectPaths.map(normalizeRuleProjectKey))
  const ordered = [...rules].sort(compareRuleOrder)
  const candidates: CodingRule[] = []
  const unmatched: UnmatchedCodingRule[] = []

  const explicitSelection = context.selectedRuleIds != null ? new Set(context.selectedRuleIds) : null

  for (const rule of ordered) {
    const base = { id: rule.id, name: rule.name, scope: rule.scope, projectPath: rule.projectPath }
    if (explicitSelection !== null) {
      if (!explicitSelection.has(rule.id)) {
        unmatched.push({ ...base, reason: 'conversation-deselected' })
        continue
      }
      candidates.push(rule)
      continue
    }
    if (!rule.enabled) {
      unmatched.push({ ...base, reason: 'disabled' })
      continue
    }
    if (rule.trigger !== 'always') {
      unmatched.push({ ...base, reason: 'trigger-not-always' })
      continue
    }
    if (rule.scope === 'project') {
      if (!rule.projectPath || !projects.has(normalizeRuleProjectKey(rule.projectPath))) {
        unmatched.push({ ...base, reason: 'scope-mismatch' })
        continue
      }
    }
    if (rule.agents !== null && rule.agents.length > 0 && !rule.agents.includes(context.agent)) {
      unmatched.push({ ...base, reason: 'agent-mismatch' })
      continue
    }
    if (rule.workMode !== 'all' && rule.workMode !== context.workMode) {
      unmatched.push({ ...base, reason: 'mode-mismatch' })
      continue
    }
    candidates.push(rule)
  }

  candidates.sort(comparePackOrder)

  const applied: AppliedCodingRule[] = []
  const skippedByBudget: UnmatchedCodingRule[] = []
  let rendered: string | null = null

  for (const rule of candidates) {
    const clean = sanitizeCodingRuleContent(rule.content)
    if (!clean) continue
    const entry: AppliedCodingRule = {
      id: rule.id,
      name: rule.name,
      scope: rule.scope,
      projectPath: rule.projectPath,
      precedence: rule.precedence,
      trigger: rule.trigger,
      deliveryStatus: 'injected',
      chars: clean.length,
      content: clean,
      ruleUpdatedAt: rule.updatedAt
    }
    const trial = renderCodingRulesNote([...applied, entry])
    if (trial !== null && trial.length <= budgetChars) {
      applied.push(entry)
      rendered = trial
    } else {
      skippedByBudget.push({ id: rule.id, name: rule.name, scope: rule.scope, projectPath: rule.projectPath, reason: 'budget-exceeded' })
    }
  }

  return {
    applied,
    skippedByBudget,
    unmatched,
    totalChars: rendered ? rendered.length : 0,
    budgetChars,
    rendered
  }
}

// Whether a frozen stage snapshot differs from what the current rule set would inject now.
export function isCodingRuleSnapshotStale(
  snapshot: Pick<StageRuleSnapshot, 'applied' | 'budgetChars'>,
  currentRules: readonly CodingRule[],
  context: Omit<CodingRuleEvaluationContext, 'budgetChars'>
): boolean {
  const fresh = evaluateCodingRules(currentRules, { ...context, budgetChars: snapshot.budgetChars })
  if (fresh.applied.length !== snapshot.applied.length) return true
  return fresh.applied.some((entry, index) => {
    const prior = snapshot.applied[index]
    return !prior
      || prior.id !== entry.id
      || prior.name !== entry.name
      || prior.scope !== entry.scope
      || prior.precedence !== entry.precedence
      || prior.content !== entry.content
  })
}

// Strips a leading <antumi_rules>...</antumi_rules> block from an ACP/ZCode first-turn message
// during transcript import without touching any text written by the user.
export function stripLeadingCodingRulesNote(text: string): string {
  const prefix = `${CODING_RULES_OPEN}\n`
  if (!text.startsWith(prefix)) return text
  const closeToken = `\n${CODING_RULES_CLOSE}`
  const end = text.indexOf(closeToken, prefix.length)
  if (end < 0) return text
  const after = end + closeToken.length
  if (after === text.length) return ''
  if (text.startsWith('\n\n', after)) return text.slice(after + 2)
  return text
}
