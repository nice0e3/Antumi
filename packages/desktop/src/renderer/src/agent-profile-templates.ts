import { AGENT_KINDS, agentDescriptor, agentSupportsReadOnly, quickModel, type AgentKind, type AgentProfileFields, type ChatCatalog } from '@antumi/protocol'
import { localized, t } from './i18n'
import { providerSmallModel } from './model-provider-choice'

// The kind of work a template is for, as the dialog's tabs group them.
export const AGENT_PROFILE_TEMPLATE_SCENES = ['develop', 'writing', 'daily', 'pipeline'] as const
export type AgentProfileTemplateScene = (typeof AGENT_PROFILE_TEMPLATE_SCENES)[number]

export type AgentProfileTemplate = {
  id: 'explorer' | 'reviewer' | 'debugger' | 'tester' | 'planner' | 'researcher' | 'polisher' | 'weekly' | 'prSummary' | 'pipelineLead' | 'pipelineJoiner' | 'pipelineManager' | 'pipelineWorker' | 'pipelineFallback' | 'pipelinePlanner' | 'pipelineAssembler' | 'pipelineReviewer'
  scene: AgentProfileTemplateScene
  name: string
  // One line for its card; description is what other agents read when delegating.
  summary: string
  description: string
  instructions: string
  capability: 'readOnly' | 'develop'
  model: 'quick' | 'balanced' | 'strong'
}

export const AGENT_PROFILE_TEMPLATES: readonly AgentProfileTemplate[] = localized(() => [
  { id: 'explorer', scene: 'develop', name: t('AgentTemplates.explorerName'), summary: t('AgentTemplates.explorerSummary'), description: t('AgentTemplates.explorerDescription'), instructions: t('AgentTemplates.explorerInstructions'), capability: 'readOnly', model: 'quick' },
  { id: 'reviewer', scene: 'develop', name: t('AgentTemplates.reviewerName'), summary: t('AgentTemplates.reviewerSummary'), description: t('AgentTemplates.reviewerDescription'), instructions: t('AgentTemplates.reviewerInstructions'), capability: 'readOnly', model: 'strong' },
  { id: 'debugger', scene: 'develop', name: t('AgentTemplates.debuggerName'), summary: t('AgentTemplates.debuggerSummary'), description: t('AgentTemplates.debuggerDescription'), instructions: t('AgentTemplates.debuggerInstructions'), capability: 'readOnly', model: 'strong' },
  { id: 'tester', scene: 'develop', name: t('AgentTemplates.testerName'), summary: t('AgentTemplates.testerSummary'), description: t('AgentTemplates.testerDescription'), instructions: t('AgentTemplates.testerInstructions'), capability: 'develop', model: 'balanced' },
  { id: 'planner', scene: 'develop', name: t('AgentTemplates.plannerName'), summary: t('AgentTemplates.plannerSummary'), description: t('AgentTemplates.plannerDescription'), instructions: t('AgentTemplates.plannerInstructions'), capability: 'readOnly', model: 'strong' },
  { id: 'researcher', scene: 'writing', name: t('AgentTemplates.researcherName'), summary: t('AgentTemplates.researcherSummary'), description: t('AgentTemplates.researcherDescription'), instructions: t('AgentTemplates.researcherInstructions'), capability: 'readOnly', model: 'balanced' },
  { id: 'polisher', scene: 'writing', name: t('AgentTemplates.polisherName'), summary: t('AgentTemplates.polisherSummary'), description: t('AgentTemplates.polisherDescription'), instructions: t('AgentTemplates.polisherInstructions'), capability: 'develop', model: 'balanced' },
  { id: 'weekly', scene: 'daily', name: t('AgentTemplates.weeklyName'), summary: t('AgentTemplates.weeklySummary'), description: t('AgentTemplates.weeklyDescription'), instructions: t('AgentTemplates.weeklyInstructions'), capability: 'readOnly', model: 'quick' },
  { id: 'prSummary', scene: 'daily', name: t('AgentTemplates.prSummaryName'), summary: t('AgentTemplates.prSummarySummary'), description: t('AgentTemplates.prSummaryDescription'), instructions: t('AgentTemplates.prSummaryInstructions'), capability: 'readOnly', model: 'balanced' },
  { id: 'pipelineLead', scene: 'pipeline', name: t('AgentTemplates.pipelineLeadName'), summary: t('AgentTemplates.pipelineLeadSummary'), description: t('AgentTemplates.pipelineLeadDescription'), instructions: t('AgentTemplates.pipelineLeadInstructions'), capability: 'readOnly', model: 'balanced' },
  { id: 'pipelineJoiner', scene: 'pipeline', name: t('AgentTemplates.pipelineJoinerName'), summary: t('AgentTemplates.pipelineJoinerSummary'), description: t('AgentTemplates.pipelineJoinerDescription'), instructions: t('AgentTemplates.pipelineJoinerInstructions'), capability: 'develop', model: 'balanced' },
  { id: 'pipelineManager', scene: 'pipeline', name: t('AgentTemplates.pipelineManagerName'), summary: t('AgentTemplates.pipelineManagerSummary'), description: t('AgentTemplates.pipelineManagerDescription'), instructions: t('AgentTemplates.pipelineManagerInstructions'), capability: 'readOnly', model: 'strong' },
  { id: 'pipelineWorker', scene: 'pipeline', name: t('AgentTemplates.pipelineWorkerName'), summary: t('AgentTemplates.pipelineWorkerSummary'), description: t('AgentTemplates.pipelineWorkerDescription'), instructions: t('AgentTemplates.pipelineWorkerInstructions'), capability: 'develop', model: 'strong' },
  { id: 'pipelineFallback', scene: 'pipeline', name: t('AgentTemplates.pipelineFallbackName'), summary: t('AgentTemplates.pipelineFallbackSummary'), description: t('AgentTemplates.pipelineFallbackDescription'), instructions: t('AgentTemplates.pipelineFallbackInstructions'), capability: 'develop', model: 'balanced' },
  { id: 'pipelinePlanner', scene: 'pipeline', name: t('AgentTemplates.pipelinePlannerName'), summary: t('AgentTemplates.pipelinePlannerSummary'), description: t('AgentTemplates.pipelinePlannerDescription'), instructions: t('AgentTemplates.pipelinePlannerInstructions'), capability: 'readOnly', model: 'balanced' },
  { id: 'pipelineAssembler', scene: 'pipeline', name: t('AgentTemplates.pipelineAssemblerName'), summary: t('AgentTemplates.pipelineAssemblerSummary'), description: t('AgentTemplates.pipelineAssemblerDescription'), instructions: t('AgentTemplates.pipelineAssemblerInstructions'), capability: 'readOnly', model: 'balanced' },
  { id: 'pipelineReviewer', scene: 'pipeline', name: t('AgentTemplates.pipelineReviewerName'), summary: t('AgentTemplates.pipelineReviewerSummary'), description: t('AgentTemplates.pipelineReviewerDescription'), instructions: t('AgentTemplates.pipelineReviewerInstructions'), capability: 'readOnly', model: 'strong' }
])

export type AgentProfileTemplateTab = 'all' | AgentProfileTemplateScene

export function templatesIn(tab: AgentProfileTemplateTab, templates: readonly AgentProfileTemplate[] = AGENT_PROFILE_TEMPLATES): AgentProfileTemplate[] {
  return templates.filter((template) => tab === 'all' || template.scene === tab)
}

// The agent a new profile starts on: the first one here that can do its work, read-only by default.
export function startingAgent(installed: readonly AgentKind[], capability: 'readOnly' | 'develop' = 'readOnly'): AgentKind {
  return installed.find((kind) => capability !== 'readOnly' || agentSupportsReadOnly(kind)) ?? installed[0] ?? AGENT_KINDS[0]
}

// Templates stay presentation data until the user saves an independent copy.
export function agentProfileTemplateSeed(template: AgentProfileTemplate, installed: readonly AgentKind[]): AgentProfileFields {
  return {
    name: template.name,
    description: template.description,
    instructions: [template.instructions, t('AgentTemplates.contextInstructions'), ...(template.capability === 'readOnly' ? [t('AgentTemplates.readOnlyInstructions')] : []), t('AgentTemplates.outputInstructions')].join('\n\n'),
    agent: startingAgent(installed, template.capability), capability: template.capability, model: null, effort: null, modelProvider: null,
    skills: [], mcpServers: [], callableProfiles: [],
  }
}

// Only choose real catalog entries. Effort is independent of the model's size or price.
export function agentProfileTemplateModel(template: AgentProfileTemplate, agent: AgentKind, catalog: ChatCatalog | null, smallModel?: string | null, onProvider = false): { model: string | null; effort: string | null } {
  const quick = providerSmallModel(catalog, smallModel) ?? (onProvider ? null : quickModel(agentDescriptor(agent).quickModels, catalog))
  const chosen = catalog?.models.find((item) => item.id === (template.model === 'quick' ? quick : null)) ?? catalog?.models.find((item) => item.isDefault) ?? catalog?.models[0]
  const effort = template.model === 'quick' ? 'low' : template.model === 'strong' ? 'high' : 'medium'
  return { model: chosen?.id ?? null, effort: chosen?.efforts.includes(effort) ? effort : null }
}
