import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AGENT_KINDS,
  agentReadiness,
  MAX_DANMAKU_HOURLY_REQUESTS,
  MIN_DANMAKU_HOURLY_REQUESTS,
  type AgentKind,
  type DanmakuStatus
} from '@antumi/protocol'
import { useProviderCatalog } from '../agent-models'
import { loadDanmakuStatus, useCore, useDanmakuSupported } from '../core-store'
import type { DanmakuPreferences, DanmakuSource } from '../danmaku-preferences'
import { t, useLocale } from '../i18n'
import { detectedAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { dollars } from '../model-cost-format'
import { usePreferences } from '../preferences'
import { tokens } from '../stat-format'
import { ChatPicker, type PickerOption } from './ChatPicker'
import type { DanmakuPatch } from './DanmakuSettings'
import { AgentIcon } from './icons'
import { Segmented, SettingsGroup, SettingsRow, Stepper } from './SettingsControls'

function usageText(usage: DanmakuStatus['usage'] | null): string {
  if (!usage || (usage.requests === 0 && usage.failedRequests === 0)) return t('Danmaku.tokenUsageEmpty')
  if (usage.requests === 0) return t('Danmaku.tokenUsageFailedOnly', { failed: usage.failedRequests })
  if (usage.measuredRequests === 0) return t('Danmaku.tokenUsageUnmeasured', { requests: usage.requests, todayRequests: usage.todayRequests })
  return t('Danmaku.tokenUsageSummary', {
    total: tokens(usage.totalTokens),
    input: tokens(usage.inputTokens),
    output: tokens(usage.outputTokens),
    requests: usage.requests,
    today: tokens(usage.todayTokens),
    todayRequests: usage.todayRequests
  })
}

// Whether a model writes lines, which one, how often it may, and what it has cost.
export function DanmakuAiSettings({ prefs, patch }: { prefs: DanmakuPreferences; patch: DanmakuPatch }) {
  const locale = useLocale((s) => s.locale)
  const aiSupported = useDanmakuSupported()
  const modelProviders = useCore((s) => s.modelProviders)
  const environment = useCore((s) => s.environment)
  const disabledAgents = usePreferences((s) => s.disabledAgents)
  const activeConversationId = useCore((s) =>
    s.selectedConversationId ?? (s.selectedId ? s.tasks[s.selectedId]?.conversationId ?? null : null)
  )
  const [status, setStatus] = useState<DanmakuStatus | null>(null)
  const [statusBusy, setStatusBusy] = useState(false)

  // Without the picked model: the route then names the one "automatic" would use.
  const refreshStatus = useCallback(async () => {
    if (!aiSupported) return
    setStatusBusy(true)
    const current = usePreferences.getState().danmaku
    const info = await loadDanmakuStatus({
      ...(current.providerId ? { providerId: current.providerId } : {}),
      ...(current.agent ? { agent: current.agent } : {}),
      ...(!current.providerId && !current.agent && activeConversationId ? { conversationId: activeConversationId } : {})
    })
    if (info) setStatus(info)
    setStatusBusy(false)
  }, [activeConversationId, aiSupported])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus, prefs.providerId, prefs.agent, modelProviders, environment])

  const selectedProvider = useMemo(
    () => (prefs.providerId ? modelProviders.find((item) => item.id === prefs.providerId) ?? null : null),
    [modelProviders, prefs.providerId]
  )
  const catalogAgent = prefs.agent ?? selectedProvider?.agents[0] ?? null
  const modelCatalog = useProviderCatalog(catalogAgent, prefs.providerId, Boolean(prefs.agent || prefs.providerId))

  const routeOptions = useMemo<PickerOption[]>(() => {
    const installed = environment ? detectedAgents(environment) : null
    const offered: AgentKind[] = (status?.agents ?? []).filter((agent) =>
      !disabledAgents.includes(agent) && (!installed || installed.includes(agent)))
    // The one picked stays listed while status loads or after it stopped being offered.
    if (prefs.agent && !offered.includes(prefs.agent)) offered.push(prefs.agent)
    const list: PickerOption[] = [{ value: 'auto', label: t('Danmaku.routeAuto') }]
    for (const provider of modelProviders) {
      const smallLabel = provider.models.find((entry) => entry.id === provider.smallModel)?.label ?? provider.smallModel
      list.push({ value: `provider:${provider.id}`, label: t('Danmaku.providerOption', { name: provider.name }), description: smallLabel })
    }
    const agents = offered.map((agent) => {
      const readiness = agentReadiness(agent, environment, disabledAgents, modelProviders)
      return { agent, ready: readiness.state === 'ready' || readiness.state === 'authorize-on-use' || readiness.state === 'unknown-auth' }
    })
    agents.sort((a, b) => Number(b.ready) - Number(a.ready))
    for (const { agent, ready } of agents) {
      list.push({
        value: `agent:${agent}`,
        label: agentLabel(agent),
        description: ready ? t('Danmaku.routeAgentReady') : t('Danmaku.routeAgentNeedsSignIn'),
        icon: <AgentIcon agent={agent} />
      })
    }
    return list
  }, [disabledAgents, environment, modelProviders, prefs.agent, status, locale])

  const route = status?.route ?? null
  const autoModel = route ? route.modelLabel ?? route.model : null

  const modelOptions = useMemo<PickerOption[]>(() => {
    if (!prefs.agent && !selectedProvider) return []
    const seen = new Set<string>()
    const list: PickerOption[] = [{ value: '', label: t('Danmaku.routeModelAuto', { model: autoModel ?? t('ChatPicker.defaultModel') }) }]
    for (const entry of modelCatalog?.models ?? []) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      list.push({ value: entry.id, label: entry.label || entry.id, description: entry.description ?? undefined })
    }
    for (const entry of selectedProvider?.models ?? []) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      list.push({ value: entry.id, label: entry.label ?? entry.id })
    }
    if (prefs.model && !seen.has(prefs.model)) list.push({ value: prefs.model, label: prefs.model })
    return list
  }, [autoModel, locale, modelCatalog, prefs.agent, prefs.model, selectedProvider])

  const routeValue = prefs.providerId ? `provider:${prefs.providerId}` : prefs.agent ? `agent:${prefs.agent}` : 'auto'

  const onRouteChange = (value: string) => {
    if (value === 'auto') {
      patch({ providerId: null, agent: null, model: '' })
    } else if (value.startsWith('provider:')) {
      patch({ providerId: value.slice('provider:'.length), agent: null, model: '' })
    } else if (value.startsWith('agent:')) {
      const agent = AGENT_KINDS.find((kind) => kind === value.slice('agent:'.length)) ?? null
      patch({ agent, providerId: null, model: '' })
    }
  }

  const routeTarget = route ? route.providerName ?? agentLabel(route.agent) : null
  const routeModel = prefs.model ? modelOptions.find((option) => option.value === prefs.model)?.label ?? prefs.model : autoModel
  const routeBadgeText = route && routeTarget
    ? routeModel
      ? t(routeValue === 'auto' ? 'Danmaku.routeMatchedAuto' : 'Danmaku.routeMatchedSelected', { target: routeTarget, model: routeModel })
      : t('Danmaku.routeMatchedAutoDefault', { target: routeTarget })
    : status !== null
      ? t('Danmaku.routeMatchedUnavailable')
      : null

  const usage = status?.usage ?? null
  const lastModelName = usage?.lastModelLabel ?? usage?.lastModel ?? null
  const lastModelLabel = lastModelName
    ? (usage?.lastAgent ? `${agentLabel(usage.lastAgent)} · ${lastModelName}` : lastModelName)
    : null

  return (
    <SettingsGroup title={t('Danmaku.aiGroup')}>
      <SettingsRow
        label={t('Danmaku.source')}
        description={!aiSupported ? t('Danmaku.aiUnavailable') : t('Danmaku.sourceDescription')}
        control={(labelId) => (
          <Segmented<DanmakuSource>
            labelId={labelId}
            value={aiSupported ? prefs.source : 'local'}
            options={[
              { value: 'local', label: t('Danmaku.sourceLocal') },
              { value: 'hybrid', label: t('Danmaku.sourceHybrid') },
              { value: 'ai', label: t('Danmaku.sourceAi') }
            ]}
            onChange={(source) => patch({ source })}
          />
        )}
      />
      {aiSupported && prefs.source !== 'local' && (
        <>
          <SettingsRow
            label={t('Danmaku.route')}
            description={
              <>
                <span>{t('Danmaku.routeDescription')}</span>
                {routeBadgeText && (
                  <div>
                    <span className="danmaku-route-resolved" data-missing={!route ? 'true' : undefined}>
                      {route && <AgentIcon agent={route.agent} />}
                      <span className="danmaku-route-resolved-text">{routeBadgeText}</span>
                    </span>
                  </div>
                )}
              </>
            }
            control={(labelId) => (
              <span className="danmaku-route-controls">
                <ChatPicker
                  id={labelId}
                  label={t('Danmaku.route')}
                  value={routeValue}
                  placeholder={t('Danmaku.routeAuto')}
                  options={routeOptions}
                  placement="below"
                  align="end"
                  onChange={onRouteChange}
                />
                {modelOptions.length > 0 && (
                  <ChatPicker
                    label={t('Danmaku.routeModelLabel')}
                    value={prefs.model}
                    placeholder={modelOptions[0]?.label ?? t('ChatPicker.defaultModel')}
                    options={modelOptions}
                    search={modelOptions.length > 1 ? { label: t('ChatPicker.searchModels'), empty: t('ChatPicker.noMatchingModels') } : undefined}
                    placement="below"
                    align="end"
                    onChange={(model) => patch({ model })}
                  />
                )}
              </span>
            )}
          />
          <SettingsRow
            label={t('Danmaku.hourlyLimit')}
            description={t('Danmaku.hourlyLimitDescription', { used: usage?.hourRequests ?? 0, limit: prefs.hourlyAiLimit })}
            control={(labelId) => (
              <Stepper
                labelId={labelId}
                value={prefs.hourlyAiLimit}
                min={MIN_DANMAKU_HOURLY_REQUESTS}
                max={MAX_DANMAKU_HOURLY_REQUESTS}
                step={5}
                unit="/h"
                onChange={(hourlyAiLimit) => patch({ hourlyAiLimit })}
              />
            )}
          />
        </>
      )}
      {aiSupported && (
        <SettingsRow
          label={t('Danmaku.tokenUsage')}
          description={
            <>
              <span>{usageText(usage)}</span>
              {usage && (usage.costUsd !== null || lastModelLabel || (usage.requests > 0 && usage.failedRequests > 0)) && (
                <div className="danmaku-usage-meta">
                  {usage.requests > 0 && usage.failedRequests > 0 && (
                    <span>{t('Danmaku.tokenUsageFailedCount', { failed: usage.failedRequests })}</span>
                  )}
                  {usage.costUsd !== null && <span>{t('Danmaku.tokenUsageCost', { cost: dollars(usage.costUsd) })}</span>}
                  {lastModelLabel && <span>{t('Danmaku.tokenUsageLastModel', { model: lastModelLabel })}</span>}
                </div>
              )}
            </>
          }
          control={() => (
            <span className="danmaku-corpus-actions">
              <span className="danmaku-usage-badge">{t('Danmaku.tokenUsageBadge', { tokens: tokens(usage?.totalTokens ?? 0) })}</span>
              <button type="button" className="button ghost" disabled={statusBusy} onClick={() => void refreshStatus()}>
                {t('Danmaku.corpusRefresh')}
              </button>
            </span>
          )}
        />
      )}
    </SettingsGroup>
  )
}
