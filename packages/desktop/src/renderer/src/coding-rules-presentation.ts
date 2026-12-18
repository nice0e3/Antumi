import {
  MAX_ALWAYS_RULE_CHARS,
  RECOMMENDED_ALWAYS_RULE_CHARS,
  type CodingRule,
  type CodingRulePrecedence,
  type CodingRuleScope,
  type CodingRuleSkipReason,
  type CodingRuleWorkMode,
  type ConversationRuleSnapshots,
  type ConversationStage,
  type InstructionDelivery,
  type StageRuleSnapshot
} from '@antumi/protocol'
import { t } from './i18n'

export function deliveryLabel(delivery: InstructionDelivery): string {
  switch (delivery) {
    case 'system-append': return t('CodingRules.deliverySystemAppend')
    case 'developer-instructions': return t('CodingRules.deliveryDeveloperInstructions')
    case 'first-message': return t('CodingRules.deliveryFirstMessage')
  }
}

export function skipReasonLabel(reason: CodingRuleSkipReason): string {
  switch (reason) {
    case 'disabled': return t('CodingRules.skipDisabled')
    case 'scope-mismatch': return t('CodingRules.skipProjectMismatch')
    case 'agent-mismatch': return t('CodingRules.skipAgentMismatch')
    case 'mode-mismatch': return t('CodingRules.skipWorkModeMismatch')
    case 'trigger-not-always': return t('CodingRules.skipTriggerNotAlways')
    case 'budget-exceeded': return t('CodingRules.skipBudgetExceeded')
    case 'feature-off': return t('CodingRules.skipFeatureOff')
    case 'conversation-opt-out': return t('CodingRules.skipConversationOptOut')
    case 'conversation-deselected': return t('CodingRules.skipConversationDeselected')
    case 'profile-opt-out': return t('CodingRules.skipProfileOptOut')
    case 'unsupported-session': return t('CodingRules.skipUnsupportedSession')
  }
}

export function scopeLabel(scope: CodingRuleScope): string {
  return scope === 'global' ? t('CodingRules.scopeGlobal') : t('CodingRules.scopeProject')
}

export function workModeLabel(mode: CodingRuleWorkMode): string {
  switch (mode) {
    case 'all': return t('CodingRules.workModeAll')
    case 'develop': return t('CodingRules.workModeDevelop')
    case 'readOnly': return t('CodingRules.workModeReadOnly')
  }
}

export function precedenceLabel(precedence: CodingRulePrecedence): string {
  return precedence === 'override'
    ? t('CodingRules.precedenceOverride')
    : t('CodingRules.precedenceSupplement')
}

export type RulesBudgetStatus = {
  enabledCount: number
  totalChars: number
  level: 'ok' | 'recommended' | 'exceeded'
}

// Summarizes total enabled always-on rule volume so users see context footprint before starting chats.
export function rulesBudgetStatus(rules: readonly CodingRule[]): RulesBudgetStatus {
  let enabledCount = 0
  let totalChars = 0
  for (const rule of rules) {
    if (!rule.enabled || rule.trigger !== 'always') continue
    enabledCount += 1
    totalChars += rule.content.length
  }
  const level = totalChars > MAX_ALWAYS_RULE_CHARS
    ? 'exceeded'
    : totalChars > RECOMMENDED_ALWAYS_RULE_CHARS
      ? 'recommended'
      : 'ok'
  return { enabledCount, totalChars, level }
}

export type ConversationRulesSummary = {
  visible: boolean
  kind: 'disabled' | 'applied' | 'warning' | 'empty'
  appliedCount: number
  skippedCount: number
  nativeCount: number
  stale: boolean
  delivery: InstructionDelivery | null
  latestStage: StageRuleSnapshot | null
}

// Single source of truth for Layer 1 header chips and inspector tab visibility.
export function summarizeConversationRules(
  snapshots: ConversationRuleSnapshots | null | undefined,
  optedOut: boolean
): ConversationRulesSummary {
  const latestStage = snapshots?.stages.at(-1) ?? null
  const nativeCount = snapshots?.nativeFiles.length ?? 0
  if (optedOut) {
    return {
      visible: true,
      kind: 'disabled',
      appliedCount: 0,
      skippedCount: 0,
      nativeCount,
      stale: false,
      delivery: null,
      latestStage
    }
  }
  if (!snapshots) {
    return {
      visible: false,
      kind: 'empty',
      appliedCount: 0,
      skippedCount: 0,
      nativeCount: 0,
      stale: false,
      delivery: null,
      latestStage: null
    }
  }
  if (!latestStage) {
    return {
      visible: nativeCount > 0,
      kind: 'empty',
      appliedCount: 0,
      skippedCount: 0,
      nativeCount,
      stale: false,
      delivery: null,
      latestStage: null
    }
  }
  const appliedCount = latestStage.applied.length
  const skippedCount = latestStage.skippedByBudget.length
  const stale = Boolean(latestStage.stale)
  if (skippedCount > 0) {
    return {
      visible: true,
      kind: 'warning',
      appliedCount,
      skippedCount,
      nativeCount,
      stale,
      delivery: latestStage.delivery,
      latestStage
    }
  }
  if (appliedCount > 0) {
    return {
      visible: true,
      kind: 'applied',
      appliedCount,
      skippedCount: 0,
      nativeCount,
      stale,
      delivery: latestStage.delivery,
      latestStage
    }
  }
  return {
    visible: nativeCount > 0 || latestStage.unmatched.length > 0,
    kind: 'empty',
    appliedCount: 0,
    skippedCount: 0,
    nativeCount,
    stale,
    delivery: latestStage.delivery,
    latestStage
  }
}

// Maps each visible timeline stage divider to the snapshot that represents its run: normally the
// divider's own stage, or the newest snapshot among contiguous restarted stages when the divider's
// first stage ran before coding rules were turned on.
export function stageSnapshotForDivider(
  dividerStageId: string,
  stages: readonly ConversationStage[],
  snapshots: readonly StageRuleSnapshot[],
  redoneAt: readonly number[] = []
): StageRuleSnapshot | null {
  if (snapshots.length === 0) return null
  const byStage = new Map(snapshots.map((each) => [each.stageId, each]))
  const direct = byStage.get(dividerStageId)
  if (direct) return direct
  const startIndex = stages.findIndex((each) => each.id === dividerStageId)
  if (startIndex < 0) return null
  let previous = stages[startIndex]!
  let fallback: StageRuleSnapshot | null = null
  for (let index = startIndex + 1; index < stages.length; index++) {
    const next = stages[index]!
    const redone = redoneAt.some((at) => previous.startedAt <= at && at <= next.startedAt)
    const restarted = !redone && previous.agent === next.agent && Boolean(previous.planOnly) === Boolean(next.planOnly)
    if (!restarted) break
    const candidate = byStage.get(next.id)
    if (candidate) fallback = candidate
    previous = next
  }
  return fallback
}
