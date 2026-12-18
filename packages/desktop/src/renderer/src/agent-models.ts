import { useCallback, useEffect, useRef, useState } from 'react'
import { accountsSupported, activeAccount, isAuthoritativeCatalog, type AgentKind, type ChatCatalog, type ChatModel, type ChatSettings, type ModelProvider } from '@antumi/protocol'
import { useCore } from './core-store'
import { catalogKey } from './model-provider-choice'

// A model and effort picked for an agent to start in; absent is its default.
export type ModelChoice = { model?: string; effort?: string }

// Configured per-agent default model for Antumi runs on the agent's own account; ignored on model
// provider routes so a native default never leaks onto a provider.
export function agentDefaultModelChoice(
  agent: AgentKind | null | undefined,
  providerId: string | null | undefined,
  agentDefaultModels: ChatSettings['agentDefaultModels'] | undefined,
  catalog?: ChatCatalog | null
): ModelChoice | undefined {
  if (!agent || providerId) return undefined
  const configured = agentDefaultModels?.[agent]
  if (configured && isAuthoritativeCatalog(catalog) && !catalog!.models.some((model) => model.id === configured.model)) return undefined
  return configured ? { model: configured.model, ...(configured.effort ? { effort: configured.effort } : {}) } : undefined
}

// Effective model and effort matching core's ConversationService.chatStage: an explicit model wins
// without inheriting the fallback's effort; an explicit effort alone overrides the fallback's effort
// while keeping the fallback's model.
export function resolveEffectiveModelChoice(explicit: ModelChoice, fallback?: ModelChoice): ModelChoice {
  if (explicit.model) return explicit
  if (!fallback?.model) return explicit
  return {
    model: fallback.model,
    ...(explicit.effort ? { effort: explicit.effort } : fallback.effort ? { effort: fallback.effort } : {})
  }
}

export type AgentCatalogState = {
  catalog: ChatCatalog | null | undefined
  refreshing: boolean
  // The last manual refresh found no models, so the list shown is the one from before it.
  refreshFailed: boolean
  refresh?: () => void
}

// The models an agent offers, or a model provider offers it: re-asked whenever the caller opens,
// switches agent/provider or reconnects while keeping the last known list visible. Native agents
// on cores with `chat-catalog-refresh` also expose a manual refresh that probes the CLI directly.
// A native agent answers null when its CLI could not be asked, so that keeps the list it had; a
// provider's null means it no longer serves the agent.
export function useAgentCatalogState(agent: AgentKind | null, enabled: boolean, provider: ModelProvider | null = null, selected?: string | null, pickedAccount?: string | null): AgentCatalogState {
  const rpc = useCore((s) => s.rpc)
  const [catalogs, setCatalogs] = useState<Record<string, ChatCatalog | null>>({})
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const refreshingRef = useRef(false)
  const seqRef = useRef(0)
  const providerId = selected === undefined ? provider?.id : selected
  const account = useCore((s) => agent && !providerId && s.accounts && accountsSupported(agent) ? pickedAccount ?? activeAccount(s.accounts, agent) : null)
  const key = agent ? selected && !provider ? `${agent}|${selected}` : catalogKey(agent, provider, account) : null
  const canRefresh = Boolean(enabled && agent && !providerId && rpc?.features.includes('chat-catalog-refresh'))

  const requestCatalog = useCallback((forceRefresh: boolean) => {
    if (!agent || !key || !rpc || !enabled) return
    if (forceRefresh && (!canRefresh || refreshingRef.current)) return
    const seq = ++seqRef.current
    setRefreshFailed(false)
    if (forceRefresh) {
      refreshingRef.current = true
      setRefreshing(true)
    }
    const settle = (catalog: ChatCatalog | null) => {
      if (seqRef.current !== seq) return
      setCatalogs((known) => (
        catalog === null && !providerId && known[key]
          ? { ...known, [key]: { ...known[key], source: 'cache', complete: false } }
          : { ...known, [key]: catalog }
      ))
      if (forceRefresh) {
        refreshingRef.current = false
        setRefreshing(false)
        setRefreshFailed(catalog === null)
      }
    }
    rpc.call('conversations.chatCatalog', {
      agent,
      ...(providerId ? { modelProvider: providerId } : account ? { account } : {}),
      ...(forceRefresh ? { refresh: true } : {})
    }).then(settle, () => settle(null))
  }, [agent, key, providerId, account, rpc, enabled, canRefresh])

  useEffect(() => {
    seqRef.current += 1
    refreshingRef.current = false
    setRefreshing(false)
    setRefreshFailed(false)
    if (!agent || !key || !rpc || !enabled) return
    requestCatalog(false)
    return () => {
      seqRef.current += 1
      refreshingRef.current = false
    }
  }, [agent, key, providerId, rpc, enabled, requestCatalog])

  const refresh = useCallback(() => { requestCatalog(true) }, [requestCatalog])
  return {
    catalog: key ? catalogs[key] : null,
    refreshing,
    refreshFailed,
    refresh: canRefresh ? refresh : undefined
  }
}

// The models an agent offers, or a model provider offers it: undefined while loading, null when none.
export function useAgentCatalog(agent: AgentKind | null, enabled: boolean, provider: ModelProvider | null = null, selected?: string | null, account?: string | null): ChatCatalog | null | undefined {
  return useAgentCatalogState(agent, enabled, provider, selected, account).catalog
}

export function useProviderCatalogState(agent: AgentKind | null, selected: string | null | undefined, enabled = true): AgentCatalogState {
  const provider = useCore((state) => state.modelProviders.find((each) => each.id === selected) ?? null)
  return useAgentCatalogState(agent, enabled, provider, selected ?? null)
}

export function useProviderCatalog(agent: AgentKind | null, selected: string | null | undefined, enabled = true) {
  return useProviderCatalogState(agent, selected, enabled).catalog
}

export type ResolvedModel = {
  defaultModel: ChatModel | undefined
  // The model it will run: the one picked, else the default.
  model: ChatModel | undefined
  // The one picked, when the catalog lists it; undefined is the default.
  modelId: string | undefined
  efforts: readonly string[]
  effort: string | undefined
}

// A choice as the catalog can take it: a model it lists, an effort that model takes.
export function resolveModel(catalog: ChatCatalog | null | undefined, choice: ModelChoice): ResolvedModel {
  const defaultModel = catalog?.models.find((each) => each.isDefault)
  const picked = catalog?.models.find((each) => each.id === choice.model)
  const model = picked ?? defaultModel
  const efforts = model?.efforts ?? []
  return {
    defaultModel,
    model,
    modelId: picked?.id,
    efforts,
    effort: choice.effort && efforts.includes(choice.effort) ? choice.effort : undefined
  }
}
