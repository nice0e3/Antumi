import { useEffect, useState } from 'react'
import { AGENT_KINDS, type Conversation, type StageRuleSnapshot } from '@antumi/protocol'
import { openCodingRulesSettings, useCodingRulesEnabled, useConversationRuleSnapshots } from '../core-store'
import { deliveryLabel, precedenceLabel, scopeLabel, skipReasonLabel } from '../coding-rules-presentation'
import { showChatFile } from '../file-actions'
import { t } from '../i18n'
import { agentLabel, chatDayAndTime, dayAndTime } from '../labels'
import './coding-rules.css'

function stageAgentName(agent: string): string {
  const known = AGENT_KINDS.find((each) => each === agent)
  return known ? agentLabel(known) : agent
}

// Layer 3 Inspector panel showing frozen per-stage rule snapshots, unmatched reasons, and
// discovered read-only native rule files (AGENTS.md / CLAUDE.md / etc.).
export function RulesInspector({ conversation }: { conversation: Conversation }) {
  const enabled = useCodingRulesEnabled()
  const snapshots = useConversationRuleSnapshots(enabled ? conversation.id : null)
  const stages = snapshots?.stages ?? []
  const [pickedStageId, setPickedStageId] = useState<string | null>(null)

  // Reset stage selection whenever switching conversations so we always start on the newest stage.
  useEffect(() => {
    setPickedStageId(null)
  }, [conversation.id])

  const activeStage: StageRuleSnapshot | null =
    (pickedStageId ? stages.find((each) => each.stageId === pickedStageId) : null)
    ?? stages.at(-1)
    ?? null

  const openNativeProjectFile = (filePath: string) => {
    void showChatFile(
      { conversationId: conversation.id, roots: conversation.projectPaths },
      { path: filePath, line: null }
    )
  }

  return (
    <div className="rules-inspector">
      <div className="rules-inspector-head">
        {stages.length > 1 ? (
          <label className="rules-inspector-stage-picker">
            <span className="muted">{t('CodingRules.inspectorStage')}</span>
            <select
              className="input"
              value={activeStage?.stageId ?? ''}
              onChange={(event) => setPickedStageId(event.target.value || null)}
            >
              {[...stages].reverse().map((stage, index) => (
                <option key={stage.stageId} value={stage.stageId}>
                  #{stages.length - index} · {stageAgentName(stage.agent)} · {chatDayAndTime(stage.builtAt)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="muted">
            {activeStage ? `${stageAgentName(activeStage.agent)} · ${dayAndTime(activeStage.builtAt)}` : t('CodingRules.title')}
          </span>
        )}
        <button type="button" className="link-button" onClick={openCodingRulesSettings}>
          {t('CodingRules.inspectorManage')}
        </button>
      </div>

      {conversation.codingRulesDisabled && (
        <div className="rules-inspector-banner" role="status">
          {t('CodingRules.inspectorOptedOut')}
        </div>
      )}

      {activeStage ? (
        <>
          <div className="rules-inspector-meta">
            {t('CodingRules.inspectorChannelMeta', {
              delivery: deliveryLabel(activeStage.delivery),
              chars: activeStage.totalChars,
              budget: activeStage.budgetChars
            })}
          </div>

          {activeStage.stale && (
            <div className="rules-inspector-banner" role="status">
              {t('CodingRules.inspectorStaleBanner')}
            </div>
          )}

          <section className="rules-inspector-section">
            <h4 className="rules-inspector-section-title">
              {t('CodingRules.inspectorAppliedSection', { count: activeStage.applied.length })}
            </h4>
            {activeStage.applied.length === 0 ? (
              <p className="muted">{t('CodingRules.previewEmpty')}</p>
            ) : (
              activeStage.applied.map((rule) => (
                <details key={rule.id} className="rules-inspector-rule">
                  <summary>
                    <span className="rules-inspector-rule-title">
                      <strong>{rule.name}</strong>
                      <span className="coding-rules-tag">{scopeLabel(rule.scope)}</span>
                      <span className="coding-rules-tag" data-tone={rule.precedence === 'override' ? 'override' : undefined}>
                        {precedenceLabel(rule.precedence)}
                      </span>
                    </span>
                    <span className="muted mono">{t('CodingRules.charsShort', { chars: rule.chars })}</span>
                  </summary>
                  <pre className="rules-inspector-rule-body">{rule.content}</pre>
                </details>
              ))
            )}
          </section>

          {activeStage.skippedByBudget.length > 0 && (
            <section className="rules-inspector-section">
              <h4 className="rules-inspector-section-title">
                {t('CodingRules.inspectorSkippedSection', { count: activeStage.skippedByBudget.length })}
              </h4>
              <ul className="coding-rules-preview-list">
                {activeStage.skippedByBudget.map((skipped) => (
                  <li key={skipped.id} className="coding-rules-preview-item">
                    <span>{skipped.name}</span>
                    <span className="coding-rules-tag" data-tone="warning">{skipReasonLabel(skipped.reason)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {activeStage.unmatched.length > 0 && (
            <details className="coding-rules-disclosure">
              <summary>{t('CodingRules.inspectorUnmatchedSection', { count: activeStage.unmatched.length })}</summary>
              <ul className="coding-rules-preview-list" style={{ marginTop: 8 }}>
                {activeStage.unmatched.map((item) => (
                  <li key={item.id} className="coding-rules-preview-item">
                    <span>{item.name}</span>
                    <span className="muted">{skipReasonLabel(item.reason)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      ) : !conversation.codingRulesDisabled ? (
        <p className="inspector-empty muted">{t('CodingRules.inspectorNoSnapshot')}</p>
      ) : null}

      <section className="rules-inspector-section">
        <h4 className="rules-inspector-section-title">{t('CodingRules.nativeTitle')}</h4>
        <p className="coding-rules-field-hint">{t('CodingRules.nativeHint')}</p>
        {!snapshots || snapshots.nativeFiles.length === 0 ? (
          <p className="muted">{t('CodingRules.nativeEmpty')}</p>
        ) : (
          <ul className="rules-inspector-native-list">
            {snapshots.nativeFiles.map((file) => (
              <li key={`${file.scope}:${file.path}`} className="rules-inspector-native-item">
                <div className="rules-inspector-native-main">
                  <span className="rules-inspector-native-path" title={file.path}>{file.displayPath}</span>
                  {file.agents.length > 0 && (
                    <span className="rules-inspector-native-agents">
                      {file.agents.length === AGENT_KINDS.length ? (
                        <span className="coding-rules-tag">{t('CodingRules.agentsAllShort')}</span>
                      ) : (
                        file.agents.map((kind) => (
                          <span key={kind} className="coding-rules-tag">{agentLabel(kind)}</span>
                        ))
                      )}
                    </span>
                  )}
                </div>
                <span className="chat-stage-rules-item-left">
                  <span className="coding-rules-tag">
                    {file.scope === 'project' ? t('CodingRules.nativeProject') : t('CodingRules.nativeGlobal')}
                  </span>
                  {file.scope === 'project' && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => openNativeProjectFile(file.path)}
                    >
                      {t('CodingRules.openFile')}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
