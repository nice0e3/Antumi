import { AGENT_KINDS, agentReadiness, providerEndpoint, type AgentKind, type DanmakuResolvedRoute, type DanmakuStatusParams, type Environment, type ModelProvider } from '@antumi/protocol'
import { adapterOf } from './agents'
import type { QuickProvider } from './quick-request'
import { Rejection } from './rejection'

// Who writes a batch of danmaku: an agent on its own account, or a model provider through an agent
// it serves. model: the agent's model as picked, else its own choice (QuickRequests.modelFor).
export type DanmakuRoute = {
  agent: AgentKind
  source: DanmakuResolvedRoute['source']
  model?: string
  provider?: { request: QuickProvider; id: string; name: string; label: string | null }
}

export type DanmakuRouteDeps = {
  environment(): Pick<Environment, 'checks' | 'detectedAgents'> | null
  disabledAgents(): readonly AgentKind[]
  providers(): readonly ModelProvider[]
  // How the agent's small jobs reach the provider, as for a conversation on it; throws where the
  // provider takes none (ConversationService.quickProviderFor).
  providerFor(providerId: string, agent: AgentKind): QuickProvider | undefined
  // Throws once the conversation is gone.
  conversation(id: string): { agent: AgentKind; modelProvider?: string | null }
  // Where its small jobs go; throws where they go nowhere (ConversationService.quickProvider).
  conversationProvider(id: string): QuickProvider | undefined
  // The model the user picked for the agent's small jobs.
  smallJobModel(agent: AgentKind): string | undefined
}

type RouteParams = DanmakuStatusParams & { snapshots?: ReadonlyArray<{ agent?: AgentKind }> }

// An agent with a one-off command may write whenever it is signed in; one that answers over its chat
// driver only when the user picks it, as such a run costs a full agent start.
export class DanmakuRoutes {
  constructor(private readonly deps: DanmakuRouteDeps) {}

  // The agents the user may pick to write.
  agents(): AgentKind[] {
    const disabled = this.deps.disabledAgents()
    return AGENT_KINDS.filter((agent) => !disabled.includes(agent) && (adapterOf(agent).quick || adapterOf(agent).driverQuick))
  }

  resolve(params: RouteParams): DanmakuRoute {
    if (params.providerId) return this.onProvider(params.providerId, params.model, 'provider', params.agent)
    if (params.agent) {
      const adapter = adapterOf(params.agent)
      if (!adapter.quick && !adapter.driverQuick) throw new Rejection('quick-unsupported', `${params.agent} takes no one-off requests`)
      return { agent: params.agent, source: 'agent', model: params.model ?? this.deps.smallJobModel(params.agent) }
    }
    return (params.conversationId ? this.forConversation(params.conversationId) : null) ?? this.auto(params.snapshots ?? [])
  }

  // As the conversation's own small jobs go, where that is a provider or a signed-in agent with a
  // one-off command; else null, and auto decides.
  private forConversation(id: string): DanmakuRoute | null {
    let conversation: { agent: AgentKind; modelProvider?: string | null }
    let request: QuickProvider | undefined
    try {
      conversation = this.deps.conversation(id)
      request = this.deps.conversationProvider(id)
    } catch {
      return null
    }
    const provider = request && this.deps.providers().find((each) => each.id === conversation.modelProvider)
    if (request && provider) return { agent: conversation.agent, source: 'conversation', provider: this.described(provider, request) }
    return this.signedInWithCommand(conversation.agent) ? { agent: conversation.agent, source: 'conversation', model: this.deps.smallJobModel(conversation.agent) } : null
  }

  // Signed-in agents with a one-off command, those whose work is shown first; then providers.
  private auto(snapshots: ReadonlyArray<{ agent?: AgentKind }>): DanmakuRoute {
    const shown = new Set(snapshots.flatMap((snapshot) => (snapshot.agent ? [snapshot.agent] : [])))
    const ready = AGENT_KINDS.filter((agent) => this.signedInWithCommand(agent))
    const agent = ready.find((each) => shown.has(each)) ?? ready[0]
    if (agent) return { agent, source: 'auto', model: this.deps.smallJobModel(agent) }
    for (const provider of this.deps.providers()) {
      if (!provider.hasKey) continue
      try {
        return this.onProvider(provider.id, undefined, 'auto')
      } catch {
        // Takes no small jobs, or serves no agent: the next.
      }
    }
    throw new Rejection('quick-unsupported', '没有可用的 Agent 或服务商来写弹幕')
  }

  // Through the agent asked for when the provider serves it, else the first it serves: what tells
  // how its endpoint is reached.
  private onProvider(id: string, model: string | undefined, source: DanmakuRoute['source'], hint?: AgentKind): DanmakuRoute {
    const provider = this.deps.providers().find((each) => each.id === id && each.hasKey)
    if (!provider) throw new Rejection('model-provider-unavailable', '服务商不存在或没有 API Key')
    const agent = [...(hint ? [hint] : []), ...provider.agents].find((each) => providerEndpoint(provider, each))
    if (!agent) throw new Rejection('model-provider-agent-unsupported', `服务商「${provider.name}」不服务任何 Agent`)
    const request = this.deps.providerFor(id, agent)
    if (!request) throw new Rejection('model-provider-small-jobs-off', `服务商「${provider.name}」设置了小任务走 Agent 自己的账号`)
    return { agent, source, provider: this.described(provider, model ? { ...request, model } : request) }
  }

  private described(provider: ModelProvider, request: QuickProvider): NonNullable<DanmakuRoute['provider']> {
    return { request, id: provider.id, name: provider.name, label: provider.models.find((each) => each.id === request.model)?.label ?? null }
  }

  private signedInWithCommand(agent: AgentKind): boolean {
    if (!adapterOf(agent).quick) return false
    const readiness = agentReadiness(agent, this.deps.environment(), this.deps.disabledAgents(), this.deps.providers())
    return readiness.state === 'ready' && readiness.via === 'account'
  }
}
