import { useEffect, useId, useRef, useState } from 'react'
import type { AgentProfileDraft } from '@antumi/protocol'
import { AGENT_PROFILE_TEMPLATES, AGENT_PROFILE_TEMPLATE_SCENES, startingAgent, templatesIn, type AgentProfileTemplate, type AgentProfileTemplateTab } from '../agent-profile-templates'
import { draftAskers, requestAgentProfileDraft, type DraftFailure } from '../agent-profile-drafting'
import { useOccludesBrowser } from '../browser-occlusion'
import { openConversationDraft, useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { usePreferences } from '../preferences'
import { t } from '../i18n'
import { BookIcon, BugIcon, ClockIcon, CloseIcon, CodeIcon, DocumentIcon, FileChangesIcon, GlobeIcon, ListIcon, MergeIcon, PenLineIcon, PlusIcon, PulseIcon, RotateRightIcon, SearchIcon, ShieldCheckIcon, SparkIcon, WarningIcon } from './icons'
import { Segmented } from './SettingsControls'
import { Spinner } from './Spinner'

const ICONS = { explorer: <SearchIcon />, reviewer: <FileChangesIcon />, debugger: <BugIcon />, tester: <PulseIcon />, planner: <BookIcon />, researcher: <GlobeIcon />, polisher: <PenLineIcon />, weekly: <ClockIcon />, prSummary: <MergeIcon />, pipelineLead: <ListIcon />, pipelineJoiner: <SparkIcon />, pipelineManager: <BookIcon />, pipelineWorker: <CodeIcon />, pipelineFallback: <RotateRightIcon />, pipelinePlanner: <ListIcon />, pipelineAssembler: <MergeIcon />, pipelineReviewer: <ShieldCheckIcon /> }
const SCENE_LABEL = { all: 'AgentTemplates.sceneAll', develop: 'AgentTemplates.sceneDevelop', writing: 'AgentTemplates.sceneWriting', daily: 'AgentTemplates.sceneDaily', pipeline: 'AgentTemplates.scenePipeline' } as const

type Drafting = { state: 'idle' } | { state: 'asking' } | { state: 'failed'; failure: DraftFailure }

// description: what the user wrote in the box, kept by the page so going back to change the
// starting point finds it again.
export function AgentProfileTemplatesDialog({ description, onDescriptionChange, onDrafted, onPick, onBlank, onImportMarkdown, onClose }: {
  description: string
  onDescriptionChange: (text: string) => void
  onDrafted: (draft: AgentProfileDraft, description: string) => void
  onPick: (template: AgentProfileTemplate) => void
  onBlank: () => void
  onImportMarkdown?: () => void
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const describeId = useId()
  const templatesId = useId()
  const rpc = useCore((state) => state.rpc)
  const draftSupported = useCore((state) => state.rpc?.features.includes('agent-profile-draft') ?? false)
  const installed = useInstalledAgents()
  const quickModels = usePreferences((state) => state.quickModels)
  const [drafting, setDrafting] = useState<Drafting>({ state: 'idle' })
  const [tab, setTab] = useState<AgentProfileTemplateTab>('all')
  // A draft arriving after the dialog closed is dropped: the user has moved on.
  const open = useRef(true)
  useEffect(() => {
    const element = dialog.current
    open.current = true
    element?.showModal()
    return () => { open.current = false; element?.close() }
  }, [])
  // Close before mounting the editor so its name field can receive focus outside the modal.
  const choose = (action: () => void) => { open.current = false; dialog.current?.close(); action() }
  const dismiss = () => choose(onClose)
  const asking = drafting.state === 'asking'
  const text = description.trim()
  const generate = async () => {
    if (!rpc || !text || asking) return
    setDrafting({ state: 'asking' })
    // The agent a blank form starts on asks first, as the one the user would get anyway.
    const outcome = await requestAgentProfileDraft(rpc, text, draftAskers({ agent: startingAgent(installed), modelProvider: null }, installed, quickModels))
    if (!open.current) return
    if ('draft' in outcome) choose(() => onDrafted(outcome.draft, text))
    else setDrafting({ state: 'failed', failure: outcome.failure })
  }
  const shown = templatesIn(tab)
  const tabs = (['all', ...AGENT_PROFILE_TEMPLATE_SCENES] as const).map((value) => ({ value, label: t(SCENE_LABEL[value], { count: templatesIn(value).length }) }))
  return <dialog ref={dialog} className="modal agent-template-dialog" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); dismiss() }}
    onClick={(event) => { if (event.target === event.currentTarget) dismiss() }}>
    <div className="modal-body">
      <header className="modal-header"><h2 id={titleId}>{t('AgentProfiles.create')}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={dismiss}><CloseIcon /></button></header>
      {draftSupported ? <section className="agent-draft-box" aria-busy={asking}>
        <label htmlFor={describeId}>{t('AgentDraft.label')}</label>
        <textarea id={describeId} className="input" rows={2} maxLength={2000} autoFocus readOnly={asking} placeholder={t('AgentDraft.placeholder')} value={description}
          onChange={(event) => onDescriptionChange(event.target.value)}
          onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void generate() } }} />
        {drafting.state === 'failed' && <div className="agent-draft-error" role="alert">
          <WarningIcon />
          <span title={drafting.failure.unsupported ? undefined : drafting.failure.detail}>{drafting.failure.unsupported ? t('AgentDraft.unsupported') : t('AgentDraft.failed', { detail: drafting.failure.detail })}</span>
          {!drafting.failure.unsupported && <button type="button" className="button" onClick={() => void generate()}>{t('AgentDraft.retry')}</button>}
          <button type="button" className="button ghost" onClick={() => choose(onBlank)}>{t('AgentDraft.blankInstead')}</button>
        </div>}
        <div className="agent-draft-foot">
          <p role="status">{t(asking ? 'AgentDraft.generatingNote' : 'AgentDraft.note')}</p>
          <button type="button" className="button primary" disabled={!text || asking || !rpc} onClick={() => void generate()}>{asking ? <><Spinner />{t('AgentDraft.generating')}</> : <><SparkIcon />{t('AgentDraft.generate')}</>}</button>
        </div>
      </section>
        : <p className="agent-template-dialog-description muted">{t('AgentTemplates.chooseHint')}<button type="button" className="link-button" onClick={() => choose(() => { onClose(); openConversationDraft() })}>{t('AgentsPageHeader.openNewConversation')}</button></p>}
      <section className="agent-profile-templates" aria-labelledby={templatesId} inert={asking} data-busy={asking || undefined}>
        <div className="agent-template-head">
          <h3 id={templatesId}>{t(draftSupported ? 'AgentTemplates.orTemplate' : 'AgentTemplates.fromTemplateHeading')}</h3>
          <Segmented labelId={templatesId} value={tab} options={tabs} onChange={setTab} />
        </div>
        <ul className="agent-template-grid">
          {shown.map((template) => <li key={template.id}>
            <button type="button" className="agent-template-card" title={template.description} onClick={() => choose(() => onPick(template))}>
              <span className="agent-template-card-top"><span className="agent-template-icon" aria-hidden="true">{ICONS[template.id]}</span><span className="agent-template-name">{template.name}</span><span className="agent-template-tag">{t(template.capability === 'readOnly' ? 'ProfileEditor.readOnly' : 'ProfileEditor.develops')}</span></span>
              <span className="agent-template-summary">{template.summary}</span>
            </button>
          </li>)}
        </ul>
      </section>
      <footer className="agent-template-footer" inert={asking}>
        <button type="button" className="button ghost" onClick={() => choose(onBlank)}><PlusIcon />{t('AgentTemplates.blank')}</button>
        {onImportMarkdown && <button type="button" className="button ghost" onClick={() => choose(onImportMarkdown)}><DocumentIcon />{t('AgentMarkdown.importButton')}</button>}
        <span className="agent-template-count">{t('AgentTemplates.count', { count: AGENT_PROFILE_TEMPLATES.length })}</span>
      </footer>
    </div>
  </dialog>
}
