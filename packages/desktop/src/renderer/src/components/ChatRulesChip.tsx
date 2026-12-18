import type { Conversation } from '@antumi/protocol'
import { useCodingRulesEnabled, useConversationRuleSnapshots } from '../core-store'
import { deliveryLabel, summarizeConversationRules } from '../coding-rules-presentation'
import { t } from '../i18n'
import { RulesIcon } from './icons'
import './coding-rules.css'

// Layer 1 header chip: stays completely unmounted when unified coding rules are disabled.
export function ChatRulesChip({ conversation, onOpen }: { conversation: Conversation; onOpen: () => void }) {
  const enabled = useCodingRulesEnabled()
  const snapshots = useConversationRuleSnapshots(enabled ? conversation.id : null)
  if (!enabled) return null

  const summary = summarizeConversationRules(snapshots, Boolean(conversation.codingRulesDisabled))
  if (!summary.visible) return null

  const parts: string[] = []
  if (summary.kind === 'disabled') {
    parts.push(t('CodingRules.chipTooltipOff'))
  } else if (summary.appliedCount > 0 && summary.delivery) {
    parts.push(t('CodingRules.chipTooltipApplied', { count: summary.appliedCount, delivery: deliveryLabel(summary.delivery) }))
    if (summary.skippedCount > 0) parts.push(t('CodingRules.chipTooltipSkipped', { skipped: summary.skippedCount }))
    if (summary.stale) parts.push(t('CodingRules.chipTooltipStale'))
  } else if (summary.skippedCount > 0) {
    parts.push(t('CodingRules.chipTooltipSkipped', { skipped: summary.skippedCount }))
  } else {
    parts.push(t('CodingRules.chipTooltipNone'))
  }
  const tooltip = parts.join(' ')

  return (
    <button
      type="button"
      className="chat-rules-chip"
      data-tone={summary.kind === 'warning' ? 'warning' : summary.kind === 'disabled' ? 'disabled' : undefined}
      title={tooltip}
      aria-label={tooltip}
      onClick={onOpen}
    >
      <RulesIcon />
      <span>
        {summary.kind === 'disabled'
          ? t('CodingRules.chipOff')
          : summary.appliedCount > 0
            ? t('CodingRules.chipLabel', { count: summary.appliedCount })
            : t('CodingRules.chipNone')}
      </span>
      {summary.stale && <span className="chat-rules-chip-stale">· {t('CodingRules.chipUpdated')}</span>}
    </button>
  )
}
