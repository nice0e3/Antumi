import { useState } from 'react'
import type { StageRuleSnapshot } from '@antumi/protocol'
import { deliveryLabel, precedenceLabel, scopeLabel, skipReasonLabel } from '../coding-rules-presentation'
import { t } from '../i18n'
import { ChevronRightIcon, RulesIcon } from './icons'
import './coding-rules.css'

// Layer 2 in-chat collapsible single-line row shown directly under each stage header when rules
// applied or hit budget limits. Compact greyscale rhythm matching Antumi's chat folds.
export function ChatStageRulesRow({
  snapshot,
  onOpenInspector
}: {
  snapshot: StageRuleSnapshot
  onOpenInspector: () => void
}) {
  const [open, setOpen] = useState(false)
  if (snapshot.applied.length === 0 && snapshot.skippedByBudget.length === 0) return null

  const summary = snapshot.applied.length > 0
    ? t('CodingRules.stageRowSummary', {
        count: snapshot.applied.length,
        delivery: deliveryLabel(snapshot.delivery),
        chars: snapshot.totalChars
      })
    : t('CodingRules.stageRowZeroApplied', { skipped: snapshot.skippedByBudget.length })

  return (
    <div className="chat-stage-rules">
      <button
        type="button"
        className="chat-stage-rules-toggle"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="chat-stage-rules-chevron" aria-hidden="true"><ChevronRightIcon /></span>
        <RulesIcon />
        <span>{summary}</span>
        {snapshot.applied.length > 0 && snapshot.skippedByBudget.length > 0 && (
          <span className="chat-stage-rules-warning">· {t('CodingRules.stageRowSkipped', { skipped: snapshot.skippedByBudget.length })}</span>
        )}
        {snapshot.stale && <span className="chat-rules-chip-stale">· {t('CodingRules.chipUpdated')}</span>}
      </button>

      {open && (
        <div className="chat-stage-rules-body">
          {snapshot.applied.length > 0 && (
            <ul className="chat-stage-rules-list">
              {snapshot.applied.map((rule) => (
                <li key={rule.id} className="chat-stage-rules-item">
                  <span className="chat-stage-rules-item-left">
                    <span className="chat-stage-rules-item-name">{rule.name}</span>
                    <span className="coding-rules-tag">{scopeLabel(rule.scope)}</span>
                    <span className="coding-rules-tag" data-tone={rule.precedence === 'override' ? 'override' : undefined}>
                      {precedenceLabel(rule.precedence)}
                    </span>
                  </span>
                  <span className="muted mono">{t('CodingRules.charsShort', { chars: rule.chars })}</span>
                </li>
              ))}
            </ul>
          )}

          {snapshot.skippedByBudget.length > 0 && (
            <ul className="chat-stage-rules-list">
              {snapshot.skippedByBudget.map((skipped) => (
                <li key={skipped.id} className="chat-stage-rules-item">
                  <span>{skipped.name}</span>
                  <span className="coding-rules-tag" data-tone="warning">{skipReasonLabel(skipped.reason)}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="chat-stage-rules-footer">
            <span>{deliveryLabel(snapshot.delivery)}</span>
            <button type="button" className="link-button" onClick={onOpenInspector}>
              {t('CodingRules.openInspector')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
