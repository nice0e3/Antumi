import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentKind, AgentProfile, CodingRulesPreview } from '@antumi/protocol'
import {
  openCodingRulesSettings,
  previewCodingRules,
  useCodingRulesEnabled,
  useCore,
  watchCodingRules
} from '../core-store'
import { deliveryLabel, precedenceLabel, scopeLabel } from '../coding-rules-presentation'
import { t } from '../i18n'
import { Popover } from './Popover'
import { RulesIcon } from './icons'
import './coding-rules.css'

export type DraftCodingRulesSelection = {
  disabled: boolean
  // null = default automatic matching; string[] = explicit per-conversation rule IDs
  ruleIds: string[] | null
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const setA = new Set(a)
  return b.every((id) => setA.has(id))
}

// Compact draft-page chip for previewing, toggling individual rules, or opting out per conversation.
// Returns null with zero RPCs when unified coding rules are turned off.
export function DraftRulesControl({
  agent,
  projectPaths,
  profile,
  disabled,
  selection,
  onChange
}: {
  agent: AgentKind | null
  projectPaths: readonly string[]
  profile: AgentProfile | null
  disabled: boolean
  selection: DraftCodingRulesSelection
  onChange: (next: DraftCodingRulesSelection) => void
}) {
  const enabled = useCodingRulesEnabled()
  const rules = useCore((s) => s.codingRules)
  const [open, setOpen] = useState(false)
  const [baselinePreview, setBaselinePreview] = useState<CodingRulesPreview | null>(null)
  const [customPreview, setCustomPreview] = useState<CodingRulesPreview | null>(null)
  const close = useCallback(() => setOpen(false), [])
  const profileOptedOut = profile?.inheritCodingRules === false
  const workMode = profile?.capability === 'readOnly' ? 'readOnly' : 'develop'
  const projectKey = projectPaths.join('\0')
  const ruleIdsKey = selection.ruleIds ? selection.ruleIds.join('\0') : null

  useEffect(() => {
    if (enabled) watchCodingRules()
  }, [enabled])

  useEffect(() => {
    if (!enabled || !agent || profileOptedOut) {
      setBaselinePreview(null)
      return
    }
    let active = true
    void previewCodingRules({ agent, projectPaths: [...projectPaths], workMode }).then((result) => {
      if (active) setBaselinePreview(result)
    })
    return () => { active = false }
  }, [enabled, agent, projectKey, workMode, profileOptedOut, rules])

  useEffect(() => {
    if (!enabled || !agent || profileOptedOut || selection.ruleIds === null) {
      setCustomPreview(null)
      return
    }
    let active = true
    void previewCodingRules({
      agent,
      projectPaths: [...projectPaths],
      workMode,
      selectedRuleIds: selection.ruleIds
    }).then((result) => {
      if (active) setCustomPreview(result)
    })
    return () => { active = false }
  }, [enabled, agent, projectKey, workMode, profileOptedOut, ruleIdsKey, rules])

  const defaultMatchedIds = useMemo(() => {
    if (!baselinePreview) return []
    return [
      ...baselinePreview.applied.map((each) => each.id),
      ...baselinePreview.skippedByBudget.map((each) => each.id)
    ]
  }, [baselinePreview])

  if (!enabled || !agent) return null

  const activePreview = selection.ruleIds !== null ? (customPreview ?? baselinePreview) : baselinePreview
  const checkedSet = new Set(selection.ruleIds ?? defaultMatchedIds)
  const skippedByBudgetSet = new Set((activePreview?.skippedByBudget ?? []).map((each) => each.id))

  const primaryIds = new Set<string>([...defaultMatchedIds, ...(selection.ruleIds ?? [])])
  const primaryRules = rules.filter((rule) => primaryIds.has(rule.id))
  // Fallback entries from preview if rules list hasn't synced yet.
  const previewFallbacks = primaryRules.length === 0 && baselinePreview
    ? [...baselinePreview.applied, ...baselinePreview.skippedByBudget].map((item) => ({
        id: item.id,
        name: item.name,
        scope: item.scope,
        precedence: 'precedence' in item ? item.precedence : ('supplement' as const),
        chars: 'chars' in item ? item.chars : null
      }))
    : null
  const extraRules = rules.filter((rule) => !primaryIds.has(rule.id))

  const isCustomized = selection.ruleIds !== null
  const noneSelected = !selection.disabled && selection.ruleIds !== null && selection.ruleIds.length === 0
  const skipped = profileOptedOut || selection.disabled || noneSelected
  const appliedCount = activePreview?.applied.length ?? 0
  const hasSkippedByBudget = (activePreview?.skippedByBudget.length ?? 0) > 0
  const label = skipped
    ? t('CodingRules.chipOff')
    : appliedCount > 0
      ? t('CodingRules.chipLabel', { count: appliedCount })
      : t('CodingRules.chipNone')

  const toggleRule = (id: string, checked: boolean) => {
    const next = new Set(checkedSet)
    if (checked) next.add(id)
    else next.delete(id)
    const nextList = [...next]
    if (sameIdSet(nextList, defaultMatchedIds)) {
      onChange({ disabled: false, ruleIds: null })
    } else {
      onChange({ disabled: false, ruleIds: nextList })
    }
  }

  const toggleAllEnabled = (checked: boolean) => {
    if (!checked) {
      onChange({ ...selection, disabled: true })
    } else if (selection.ruleIds !== null && selection.ruleIds.length === 0) {
      onChange({ disabled: false, ruleIds: null })
    } else {
      onChange({ ...selection, disabled: false })
    }
  }

  const selectAllMatched = () => {
    const merged = [...new Set([...defaultMatchedIds, ...(selection.ruleIds ?? [])])]
    if (sameIdSet(merged, defaultMatchedIds)) onChange({ disabled: false, ruleIds: null })
    else onChange({ disabled: false, ruleIds: merged })
  }

  const someDefaultUnchecked = defaultMatchedIds.some((id) => !checkedSet.has(id))

  return (
    <span className="menu-anchor">
      <button
        type="button"
        className="chat-rules-chip"
        data-tone={skipped ? 'disabled' : hasSkippedByBudget ? 'warning' : undefined}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <RulesIcon />
        <span>{label}</span>
      </button>
      {open && (
        <Popover label={t('CodingRules.draftPopoverTitle')} onClose={close}>
          <div className="draft-rules-popover">
            <div className="draft-rules-popover-head">
              <strong>{t('CodingRules.draftPopoverTitle')}</strong>
              <button type="button" className="link-button" onClick={() => { close(); openCodingRulesSettings() }}>
                {t('CodingRules.inspectorManage')}
              </button>
            </div>

            {profileOptedOut ? (
              <p className="muted">{t('CodingRules.draftProfileOptOut')}</p>
            ) : (
              <>
                <div className="draft-rules-toggle-row">
                  <label className="draft-rules-toggle">
                    <input
                      type="checkbox"
                      checked={!selection.disabled}
                      onChange={(event) => toggleAllEnabled(event.target.checked)}
                    />
                    <span>{t('CodingRules.draftToggleLabel')}</span>
                  </label>
                  {!selection.disabled && (someDefaultUnchecked || isCustomized) && (
                    <span className="draft-rules-actions">
                      {someDefaultUnchecked && (
                        <button type="button" className="link-button" onClick={selectAllMatched}>
                          {t('CodingRules.draftSelectAll')}
                        </button>
                      )}
                      {isCustomized && (
                        <button type="button" className="link-button" onClick={() => onChange({ disabled: false, ruleIds: null })}>
                          {t('CodingRules.draftResetDefault')}
                        </button>
                      )}
                    </span>
                  )}
                </div>

                {selection.disabled ? (
                  <p className="muted">{t('CodingRules.draftSkippedNote')}</p>
                ) : (
                  <>
                    {noneSelected ? (
                      <p className="muted">{t('CodingRules.draftNoneSelected')}</p>
                    ) : activePreview ? (
                      <p className="muted">
                        {t('CodingRules.previewSummary', {
                          applied: activePreview.applied.length,
                          chars: activePreview.totalChars,
                          budget: activePreview.budgetChars,
                          delivery: deliveryLabel(activePreview.delivery)
                        })}
                      </p>
                    ) : null}

                    {primaryRules.length > 0 ? (
                      <ul className="draft-rules-list">
                        {primaryRules.map((rule) => (
                          <li key={rule.id}>
                            <label className="draft-rules-item">
                              <span className="draft-rules-item-label">
                                <input
                                  type="checkbox"
                                  checked={checkedSet.has(rule.id)}
                                  onChange={(event) => toggleRule(rule.id, event.target.checked)}
                                />
                                <span title={rule.name}>{rule.name}</span>
                              </span>
                              <span className="chat-stage-rules-item-left">
                                {skippedByBudgetSet.has(rule.id) && (
                                  <span className="coding-rules-tag" data-tone="warning">{t('CodingRules.skipBudgetExceeded')}</span>
                                )}
                                <span className="coding-rules-tag">{scopeLabel(rule.scope)}</span>
                                <span className="coding-rules-tag" data-tone={rule.precedence === 'override' ? 'override' : undefined}>
                                  {precedenceLabel(rule.precedence)}
                                </span>
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    ) : previewFallbacks && previewFallbacks.length > 0 ? (
                      <ul className="draft-rules-list">
                        {previewFallbacks.map((item) => (
                          <li key={item.id}>
                            <label className="draft-rules-item">
                              <span className="draft-rules-item-label">
                                <input
                                  type="checkbox"
                                  checked={checkedSet.has(item.id)}
                                  onChange={(event) => toggleRule(item.id, event.target.checked)}
                                />
                                <span title={item.name}>{item.name}</span>
                              </span>
                              <span className="chat-stage-rules-item-left">
                                <span className="coding-rules-tag">{scopeLabel(item.scope)}</span>
                                <span className="coding-rules-tag" data-tone={item.precedence === 'override' ? 'override' : undefined}>
                                  {precedenceLabel(item.precedence)}
                                </span>
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">{t('CodingRules.previewEmpty')}</p>
                    )}

                    {extraRules.length > 0 && (
                      <details className="draft-rules-more">
                        <summary>{t('CodingRules.draftMoreRules', { count: extraRules.length })}</summary>
                        <ul className="draft-rules-list" style={{ marginTop: 6 }}>
                          {extraRules.map((rule) => (
                            <li key={rule.id}>
                              <label className="draft-rules-item">
                                <span className="draft-rules-item-label">
                                  <input
                                    type="checkbox"
                                    checked={checkedSet.has(rule.id)}
                                    onChange={(event) => toggleRule(rule.id, event.target.checked)}
                                  />
                                  <span title={rule.name}>{rule.name}</span>
                                </span>
                                <span className="chat-stage-rules-item-left">
                                  <span className="coding-rules-tag">{scopeLabel(rule.scope)}</span>
                                  {!rule.enabled && (
                                    <span className="coding-rules-tag">{t('CodingRules.disabledTag')}</span>
                                  )}
                                </span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    <p className="coding-rules-field-hint">{t('CodingRules.draftCustomHint')}</p>
                  </>
                )}
              </>
            )}
          </div>
        </Popover>
      )}
    </span>
  )
}
