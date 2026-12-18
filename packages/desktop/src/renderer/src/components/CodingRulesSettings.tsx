import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react'
import {
  AGENT_KINDS,
  CodingRuleFields,
  MAX_ALWAYS_RULE_CHARS,
  MAX_CODING_RULE_CONTENT_CHARS,
  RECOMMENDED_ALWAYS_RULE_CHARS,
  type AgentKind,
  type CodingRule,
  type CodingRulePrecedence,
  type CodingRulesPreview,
  type CodingRuleScope,
  type CodingRuleWorkMode,
  type NativeRuleFile
} from '@antumi/protocol'
import {
  deleteCodingRule,
  perform,
  previewCodingRules,
  readNativeCodingRuleFile,
  reorderCodingRules,
  saveCodingRule,
  setChatSettings,
  showError,
  useCodingRulesEnabled,
  useCore,
  watchCodingRules
} from '../core-store'
import {
  CODING_RULE_IMPORT_ACCEPT,
  importCodingRulesFromFile,
  importCodingRulesFromText,
  type CodingRuleImportWarning,
  type ImportedCodingRule
} from '../coding-rule-import'
import {
  deliveryLabel,
  precedenceLabel,
  rulesBudgetStatus,
  scopeLabel,
  skipReasonLabel,
  workModeLabel
} from '../coding-rules-presentation'
import { askConfirm } from '../confirm-dialog'
import { canTrashNativeRuleFile, trashNativeRuleFile } from '../desktop-bridge'
import type { NativeRuleTrashReason } from '../../../shared/native-rule-trash'
import { t, tr } from '../i18n'
import { useInstalledAgents } from '../installed-agents'
import { isShortcut, useShortcutLabel } from '../keyboard-shortcuts'
import { agentLabel } from '../labels'
import {
  CodingRuleImportDialog,
  importErrorText,
  importWarningText
} from './CodingRuleImportDialog'
import { projectName } from './ProjectPicker'
import { Segmented, SettingsGroup, SettingsRow, Toggle } from './SettingsControls'
import { SettingsEmptyState } from './SettingsEmptyState'
import { ArrowDownIcon, ArrowUpIcon, DocumentIcon, PencilIcon, RulesIcon, SearchIcon } from './icons'
import './coding-rules.css'

type ImportedNotice = {
  source: string
  warnings: readonly CodingRuleImportWarning[]
}

type RuleDraft = {
  id?: string
  name: string
  description: string
  content: string
  scope: CodingRuleScope
  projectPath: string | null
  agents: string[] | null
  workMode: CodingRuleWorkMode
  precedence: CodingRulePrecedence
  enabled: boolean
  imported?: ImportedNotice | null
}

const NEW_DRAFT: RuleDraft = {
  name: '',
  description: '',
  content: '',
  scope: 'global',
  projectPath: null,
  agents: null,
  workMode: 'all',
  precedence: 'supplement',
  enabled: true,
  imported: null
}

const CUSTOM_PROJECT = '__custom__'

function draftFromRule(rule: CodingRule): RuleDraft {
  return {
    id: rule.id,
    name: rule.name,
    description: rule.description,
    content: rule.content,
    scope: rule.scope,
    projectPath: rule.projectPath,
    agents: rule.agents ? [...rule.agents] : null,
    workMode: rule.workMode,
    precedence: rule.precedence,
    enabled: rule.enabled,
    imported: null
  }
}

function draftFromImported(rule: ImportedCodingRule, projectPath: string | null = null): RuleDraft {
  return {
    name: rule.name,
    description: rule.description,
    content: rule.content,
    scope: projectPath ? 'project' : rule.scope,
    projectPath,
    agents: rule.agents ? [...rule.agents] : null,
    workMode: rule.workMode,
    precedence: rule.precedence,
    enabled: rule.enabled,
    imported: {
      source: rule.sourceName ?? t('CodingRules.importPasteLabel'),
      warnings: rule.warnings
    }
  }
}

function knownAgentLabel(kind: string): string {
  const known = AGENT_KINDS.find((each) => each === kind)
  return known ? agentLabel(known) : kind
}

function RuleForm({ draft, projects, onDone }: { draft: RuleDraft; projects: readonly string[]; onDone: () => void }) {
  const submitKey = useShortcutLabel('submit-form')
  const fileInput = useRef<HTMLInputElement>(null)
  const importSeq = useRef(0)
  const [name, setName] = useState(draft.name)
  const [description, setDescription] = useState(draft.description)
  const [content, setContent] = useState(draft.content)
  const [scope, setScope] = useState<CodingRuleScope>(draft.scope)
  const knownProject = draft.projectPath !== null && projects.includes(draft.projectPath)
  const [customProjectMode, setCustomProjectMode] = useState(draft.scope === 'project' && draft.projectPath !== null && !knownProject)
  const [projectPath, setProjectPath] = useState(draft.projectPath ?? (projects[0] ?? ''))
  const [allAgents, setAllAgents] = useState(draft.agents === null)
  const [selectedAgents, setSelectedAgents] = useState<string[]>(draft.agents ?? [])
  const [workMode, setWorkMode] = useState<CodingRuleWorkMode>(draft.workMode)
  const [precedence, setPrecedence] = useState<CodingRulePrecedence>(draft.precedence)
  const [enabled, setEnabled] = useState(draft.enabled)
  const [imported, setImported] = useState<ImportedNotice | null>(draft.imported ?? null)
  const [importError, setImportError] = useState<string | null>(null)
  const [draggingFile, setDraggingFile] = useState(false)
  const [saving, setSaving] = useState(false)
  const enabledId = useId()
  const scopeId = useId()
  const workModeId = useId()
  const precedenceId = useId()
  const agentsId = useId()

  useEffect(() => () => { importSeq.current++ }, [])

  const applyImportedFile = async (file: File) => {
    const seq = ++importSeq.current
    setImportError(null)
    let result
    try {
      result = await importCodingRulesFromFile(file)
    } catch {
      if (importSeq.current === seq) setImportError(t('CodingRules.importErrorReadFailed'))
      return
    }
    if (importSeq.current !== seq) return
    if (!result.ok) {
      setImportError(importErrorText(result.error))
      return
    }
    const first = result.rules[0]
    if (!first) return
    if ((name.trim() || content.trim()) && !await askConfirm({
      message: t('CodingRules.importReplaceConfirm'),
      confirm: t('CodingRules.importDocument')
    })) {
      return
    }
    if (importSeq.current !== seq) return
    setName(first.name)
    if (first.description) setDescription(first.description)
    setContent(first.content)
    setPrecedence(first.precedence)
    setWorkMode(first.workMode)
    if (first.agents) {
      setAllAgents(false)
      setSelectedAgents([...first.agents])
    } else {
      setAllAgents(true)
      setSelectedAgents([])
    }
    setImported({ source: first.sourceName ?? file.name, warnings: first.warnings })
  }

  const handleContentDrop = (event: DragEvent) => {
    const dropped = event.dataTransfer.files[0]
    if (!dropped) return
    event.preventDefault()
    setDraggingFile(false)
    void applyImportedFile(dropped)
  }

  const trimmedProject = scope === 'project' ? (projectPath.trim() || null) : null
  const fields = {
    name: name.trim(),
    description: description.trim(),
    content: content.trim(),
    scope,
    projectPath: trimmedProject,
    agents: allAgents ? null : selectedAgents,
    workMode,
    precedence,
    trigger: 'always' as const,
    enabled
  }
  const agentsValid = allAgents || selectedAgents.length > 0
  const valid = agentsValid && CodingRuleFields.safeParse(fields).success

  const toggleAgent = (agent: AgentKind, checked: boolean) => {
    setSelectedAgents((current) => checked
      ? (current.includes(agent) ? current : [...current, agent])
      : current.filter((each) => each !== agent))
  }

  const save = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!valid || saving) return
    setSaving(true)
    const saved = await saveCodingRule({ ...(draft.id ? { id: draft.id } : {}), ...fields })
    setSaving(false)
    if (saved) onDone()
  }

  return (
    <form className="coding-rules-form" onSubmit={(event) => void save(event)}>
      <div className="coding-rules-form-toolbar">
        <span className="coding-rules-field-hint">{t('CodingRules.importDropHint')}</span>
        <button type="button" className="button" disabled={saving} onClick={() => fileInput.current?.click()}>
          <DocumentIcon />{t('CodingRules.importDocument')}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={CODING_RULE_IMPORT_ACCEPT}
          hidden
          onChange={(event) => {
            const picked = event.target.files?.[0]
            event.target.value = ''
            if (picked) void applyImportedFile(picked)
          }}
        />
      </div>

      {importError && <p className="modal-error" role="alert">{importError}</p>}

      {imported && (
        <div className="coding-rules-import-banner" role="status">
          <strong>{t('CodingRules.importLoadedFrom', { source: imported.source })}</strong>
          {imported.warnings.length > 0 && (
            <ul className="coding-rule-import-warnings">
              {imported.warnings.map((warning, index) => <li key={index}>{importWarningText(warning)}</li>)}
            </ul>
          )}
        </div>
      )}

      <label className="coding-rules-field">
        <span className="coding-rules-field-label">{t('CodingRules.fieldName')}</span>
        <input
          className="input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('CodingRules.fieldNamePlaceholder')}
          maxLength={80}
          autoFocus
        />
      </label>

      <label className="coding-rules-field">
        <span className="coding-rules-field-label">{t('CodingRules.fieldDescription')}</span>
        <input
          className="input"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t('CodingRules.fieldDescriptionPlaceholder')}
          maxLength={240}
        />
      </label>

      <div className="coding-rules-form-grid">
        <div className="coding-rules-field">
          <span id={scopeId} className="coding-rules-field-label">{t('CodingRules.fieldScope')}</span>
          <Segmented
            labelId={scopeId}
            value={scope}
            options={[
              { value: 'global' as const, label: t('CodingRules.scopeGlobal') },
              { value: 'project' as const, label: t('CodingRules.scopeProject') }
            ]}
            onChange={(next) => {
              setScope(next)
              if (next === 'project' && !projectPath && projects[0]) {
                setProjectPath(projects[0])
                setCustomProjectMode(false)
              }
            }}
          />
        </div>

        <div className="coding-rules-field">
          <span id={workModeId} className="coding-rules-field-label">{t('CodingRules.fieldWorkMode')}</span>
          <Segmented
            labelId={workModeId}
            value={workMode}
            options={[
              { value: 'all' as const, label: t('CodingRules.workModeAll') },
              { value: 'develop' as const, label: t('CodingRules.workModeDevelop') },
              { value: 'readOnly' as const, label: t('CodingRules.workModeReadOnly') }
            ]}
            onChange={setWorkMode}
          />
        </div>
      </div>

      {scope === 'project' && (
        <div className="coding-rules-field">
          <span className="coding-rules-field-label">{t('CodingRules.fieldProject')}</span>
          {projects.length > 0 && (
            <select
              className="input"
              aria-label={t('CodingRules.fieldProject')}
              value={customProjectMode ? CUSTOM_PROJECT : projectPath}
              onChange={(event) => {
                if (event.target.value === CUSTOM_PROJECT) {
                  setCustomProjectMode(true)
                } else {
                  setCustomProjectMode(false)
                  setProjectPath(event.target.value)
                }
              }}
            >
              {projects.map((folder) => (
                <option key={folder} value={folder}>{projectName(folder)} — {folder}</option>
              ))}
              <option value={CUSTOM_PROJECT}>{t('CodingRules.fieldProjectCustom')}</option>
            </select>
          )}
          {(customProjectMode || projects.length === 0) && (
            <input
              className="input mono"
              value={projectPath}
              onChange={(event) => setProjectPath(event.target.value)}
              placeholder={t('CodingRules.fieldProjectPlaceholder')}
              spellCheck={false}
            />
          )}
          <span className="coding-rules-field-hint">{t('CodingRules.fieldProjectHint')}</span>
        </div>
      )}

      <div className="coding-rules-field">
        <span id={precedenceId} className="coding-rules-field-label">{t('CodingRules.fieldPrecedence')}</span>
        <Segmented
          labelId={precedenceId}
          value={precedence}
          options={[
            { value: 'supplement' as const, label: t('CodingRules.precedenceSupplement') },
            { value: 'override' as const, label: t('CodingRules.precedenceOverride') }
          ]}
          onChange={setPrecedence}
        />
        <span className="coding-rules-field-hint">
          {precedence === 'override' ? t('CodingRules.precedenceOverrideHint') : t('CodingRules.precedenceSupplementHint')}
        </span>
      </div>

      <div className="coding-rules-field">
        <span id={agentsId} className="coding-rules-field-label">{t('CodingRules.fieldAgents')}</span>
        <Segmented
          labelId={agentsId}
          value={allAgents ? 'all' : 'specific'}
          options={[
            { value: 'all' as const, label: t('CodingRules.agentsAll') },
            { value: 'specific' as const, label: t('CodingRules.agentsSpecific') }
          ]}
          onChange={(mode) => setAllAgents(mode === 'all')}
        />
        {!allAgents && (
          <div className="coding-rules-agent-grid">
            {AGENT_KINDS.map((kind) => (
              <label key={kind} className="coding-rules-agent-check">
                <input
                  type="checkbox"
                  checked={selectedAgents.includes(kind)}
                  onChange={(event) => toggleAgent(kind, event.target.checked)}
                />
                <span>{agentLabel(kind)}</span>
              </label>
            ))}
          </div>
        )}
        <span className="coding-rules-field-hint">{t('CodingRules.fieldAgentsHint')}</span>
      </div>

      <label
        className="coding-rules-field coding-rules-content-drop"
        data-dragging={draggingFile || undefined}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            if (!draggingFile) setDraggingFile(true)
          }
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            setDraggingFile(false)
          }
        }}
        onDrop={handleContentDrop}
      >
        <span className="coding-rules-field-head">
          <span className="coding-rules-field-label">{t('CodingRules.fieldContent')}</span>
          <span className="muted mono">{t('CodingRules.charsCount', { chars: content.trim().length, max: MAX_CODING_RULE_CONTENT_CHARS })}</span>
        </span>
        <textarea
          className="input coding-rules-content-input"
          spellCheck={false}
          value={content}
          onChange={(event) => setContent(event.target.value)}
          onKeyDown={(event) => {
            if (!event.repeat && isShortcut('submit-form', event.nativeEvent)) {
              event.preventDefault()
              void save()
            }
          }}
          placeholder={draggingFile ? t('CodingRules.importDropToFill') : t('CodingRules.fieldContentPlaceholder')}
          maxLength={MAX_CODING_RULE_CONTENT_CHARS}
          rows={8}
        />
      </label>

      <div className="coding-rules-field-head">
        <span id={enabledId} className="coding-rules-field-label">{t('CodingRules.fieldEnabled')}</span>
        <Toggle labelId={enabledId} checked={enabled} onChange={setEnabled} />
      </div>

      <div className="chat-command-actions">
        <button type="button" className="button ghost" onClick={onDone}>{t('ChatCommandSettings.cancel')}</button>
        <button type="submit" className="button primary" disabled={!valid || saving}>
          {tr('ChatCommandSettings.save', { value1: submitKey && <kbd>{submitKey}</kbd> })}
        </button>
      </div>
    </form>
  )
}

function RuleRow({
  rule,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onToggle,
  onEdit
}: {
  rule: CodingRule
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onToggle: (next: boolean) => void
  onEdit: () => void
}) {
  const [removing, setRemoving] = useState(false)
  const toggleId = useId()
  const agentTag = rule.agents === null
    ? t('CodingRules.agentsAllShort')
    : rule.agents.length === 1
      ? knownAgentLabel(rule.agents[0]!)
      : t('CodingRules.agentsCount', { count: rule.agents.length })

  return (
    <li className="coding-rules-row" data-disabled={!rule.enabled || undefined}>
      <div className="coding-rules-row-main">
        <div className="coding-rules-row-copy">
          <div className="coding-rules-row-title">
            <strong id={toggleId}>{rule.name}</strong>
            <span className="coding-rules-tag" title={rule.projectPath ?? undefined}>
              {rule.scope === 'project' && rule.projectPath ? projectName(rule.projectPath) : scopeLabel(rule.scope)}
            </span>
            <span className="coding-rules-tag" data-tone={rule.precedence === 'override' ? 'override' : undefined}>
              {precedenceLabel(rule.precedence)}
            </span>
            <span className="coding-rules-tag">{agentTag}</span>
            {rule.workMode !== 'all' && <span className="coding-rules-tag">{workModeLabel(rule.workMode)}</span>}
            <span className="coding-rules-tag mono">{t('CodingRules.charsShort', { chars: rule.content.length })}</span>
            {!rule.enabled && <span className="coding-rules-tag">{t('CodingRules.disabledTag')}</span>}
          </div>
          {rule.description && <p className="coding-rules-row-desc">{rule.description}</p>}
          <p className="coding-rules-row-snippet">{rule.content}</p>
        </div>
        <div className="coding-rules-row-actions">
          {(canMoveUp || canMoveDown) && (
            <>
              <button
                type="button"
                className="coding-rules-order-btn"
                aria-label={t('CodingRules.moveUp')}
                data-tooltip={t('CodingRules.moveUp')}
                disabled={!canMoveUp}
                onClick={onMoveUp}
              >
                <ArrowUpIcon />
              </button>
              <button
                type="button"
                className="coding-rules-order-btn"
                aria-label={t('CodingRules.moveDown')}
                data-tooltip={t('CodingRules.moveDown')}
                disabled={!canMoveDown}
                onClick={onMoveDown}
              >
                <ArrowDownIcon />
              </button>
            </>
          )}
          <Toggle labelId={toggleId} checked={rule.enabled} onChange={onToggle} />
          <button type="button" className="button" onClick={onEdit}>{t('chatTools.edit')}</button>
          <button type="button" className="button ghost" onClick={() => setRemoving(true)}>{t('ChatCommandSettings.delete')}</button>
        </div>
      </div>
      {removing && (
        <div className="account-remove-confirm">
          <p>{t('CodingRules.deleteNamed', { name: rule.name })}</p>
          <button type="button" className="button" onClick={() => void deleteCodingRule(rule.id)}>{t('McpSettingsSection.confirmDeletion')}</button>
          <button type="button" className="button ghost" onClick={() => setRemoving(false)}>{t('ChatCommandSettings.cancel')}</button>
        </div>
      )}
    </li>
  )
}

function trashNativeErrorText(reason: NativeRuleTrashReason, detail?: string): string {
  switch (reason) {
    case 'remote-backend': return t('CodingRules.trashNativeRemoteUnsupported')
    case 'not-found': return t('CodingRules.trashNativeNotFound')
    case 'core-unavailable': return t('CodingRules.trashNativeCoreUnavailable')
    case 'trash-failed':
      return detail
        ? t('CodingRules.trashNativeFailed', { detail })
        : t('CodingRules.trashNativeFailedGeneric')
    case 'invalid-sender':
    case 'invalid-request':
      return t('CodingRules.trashNativeFailedGeneric')
  }
}

function RulePreviewSection({
  rules,
  projects,
  initialProjectPath,
  onImportNative
}: {
  rules: readonly CodingRule[]
  projects: readonly string[]
  initialProjectPath: string | null
  onImportNative: (file: NativeRuleFile, selectedProject: string | null) => Promise<void>
}) {
  const installed = useInstalledAgents()
  const [projectPath, setProjectPath] = useState(initialProjectPath ?? '')
  const [agent, setAgent] = useState<AgentKind>(() => installed[0] ?? 'claude')
  const [workMode, setWorkMode] = useState<'develop' | 'readOnly'>('develop')
  const [nativeScopeFilter, setNativeScopeFilter] = useState<'all' | 'current'>('all')
  const [preview, setPreview] = useState<CodingRulesPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [importingPath, setImportingPath] = useState<string | null>(null)
  const [trashingPath, setTrashingPath] = useState<string | null>(null)
  const [nativeRefreshKey, setNativeRefreshKey] = useState(0)
  const [trashedNotice, setTrashedNotice] = useState<string | null>(null)
  const previewWorkModeId = useId()
  const nativeFilterId = useId()
  const canTrashNative = canTrashNativeRuleFile()

  const projectOptions = useMemo(() => {
    const all = new Set<string>(projects)
    if (initialProjectPath) all.add(initialProjectPath)
    for (const rule of rules) if (rule.projectPath) all.add(rule.projectPath)
    return [...all]
  }, [initialProjectPath, projects, rules])

  const agentOptions = useMemo(() => {
    const ordered: AgentKind[] = [...installed]
    for (const kind of AGENT_KINDS) if (!ordered.includes(kind)) ordered.push(kind)
    return ordered
  }, [installed])

  useEffect(() => {
    setTrashedNotice(null)
  }, [projectPath])

  useEffect(() => {
    let active = true
    setLoading(true)
    void previewCodingRules({
      agent,
      projectPaths: projectPath ? [projectPath] : [],
      workMode,
      allNativeFiles: true
    }).then((result) => {
      if (!active) return
      setPreview(result)
      setLoading(false)
    })
    return () => { active = false }
  }, [agent, projectPath, workMode, rules, nativeRefreshKey])

  const allNative = preview?.nativeFiles ?? []
  const currentNative = allNative.filter((file) => file.agents.includes(agent))
  const shownNative = nativeScopeFilter === 'current' ? currentNative : allNative
  const nativeActionBusy = importingPath !== null || trashingPath !== null

  const importNative = async (file: NativeRuleFile) => {
    if (nativeActionBusy) return
    setImportingPath(file.path)
    try {
      await onImportNative(file, projectPath || null)
    } finally {
      setImportingPath(null)
    }
  }

  const trashNative = async (file: NativeRuleFile) => {
    if (nativeActionBusy) return
    const confirmed = await askConfirm({
      title: t('CodingRules.trashNativeConfirmTitle'),
      message: t(
        file.scope === 'project'
          ? 'CodingRules.trashNativeConfirmProject'
          : 'CodingRules.trashNativeConfirmUser',
        { path: file.path }
      ),
      confirm: t('CodingRules.trashNativeConfirmButton'),
      danger: true
    })
    if (!confirmed) return
    setTrashingPath(file.path)
    try {
      const result = await trashNativeRuleFile({
        path: file.path,
        projectPaths: projectPath ? [projectPath] : []
      })
      if (result.ok) {
        setTrashedNotice(t('CodingRules.trashNativeSuccess', { path: result.displayPath }))
        setNativeRefreshKey((count) => count + 1)
      } else {
        showError(trashNativeErrorText(result.reason, result.detail))
      }
    } finally {
      setTrashingPath(null)
    }
  }

  return (
    <SettingsGroup title={t('CodingRules.previewTitle')} icon={<SearchIcon />}>
      <div className="coding-rules-preview">
        <p className="coding-rules-field-hint">{t('CodingRules.previewHint')}</p>
        <div className="coding-rules-preview-controls">
          <label className="coding-rules-field">
            <span className="coding-rules-field-label">{t('CodingRules.fieldProject')}</span>
            <select className="input" value={projectPath} onChange={(event) => setProjectPath(event.target.value)}>
              <option value="">{t('CodingRules.previewNoProject')}</option>
              {projectOptions.map((folder) => (
                <option key={folder} value={folder}>{projectName(folder)} — {folder}</option>
              ))}
            </select>
          </label>
          <label className="coding-rules-field">
            <span className="coding-rules-field-label">{t('CodingRules.fieldAgents')}</span>
            <select className="input" value={agent} onChange={(event) => {
              const found = AGENT_KINDS.find((each) => each === event.target.value)
              if (found) setAgent(found)
            }}>
              {agentOptions.map((kind) => (
                <option key={kind} value={kind}>{agentLabel(kind)}</option>
              ))}
            </select>
          </label>
          <div className="coding-rules-field">
            <span id={previewWorkModeId} className="coding-rules-field-label">{t('CodingRules.fieldWorkMode')}</span>
            <Segmented
              labelId={previewWorkModeId}
              value={workMode}
              options={[
                { value: 'develop' as const, label: t('CodingRules.workModeDevelop') },
                { value: 'readOnly' as const, label: t('CodingRules.workModeReadOnly') }
              ]}
              onChange={setWorkMode}
            />
          </div>
        </div>

        {loading && !preview ? (
          <p className="muted">{t('CodingRules.previewLoading')}</p>
        ) : preview ? (
          <>
            <div className="coding-rules-preview-summary">
              <span>
                {t('CodingRules.previewSummary', {
                  applied: preview.applied.length,
                  chars: preview.totalChars,
                  budget: preview.budgetChars,
                  delivery: deliveryLabel(preview.delivery)
                })}
              </span>
              {preview.skippedByBudget.length > 0 && (
                <span className="coding-rules-tag" data-tone="warning">
                  {t('CodingRules.stageRowSkipped', { skipped: preview.skippedByBudget.length })}
                </span>
              )}
            </div>

            {preview.applied.length === 0 ? (
              <p className="muted">{t('CodingRules.previewEmpty')}</p>
            ) : (
              <ul className="coding-rules-preview-list">
                {preview.applied.map((rule) => (
                  <li key={rule.id} className="coding-rules-preview-item">
                    <span>
                      <strong>{rule.name}</strong>{' '}
                      <span className="coding-rules-tag">{scopeLabel(rule.scope)}</span>{' '}
                      <span className="coding-rules-tag" data-tone={rule.precedence === 'override' ? 'override' : undefined}>
                        {precedenceLabel(rule.precedence)}
                      </span>
                    </span>
                    <span className="muted mono">{t('CodingRules.charsShort', { chars: rule.chars })}</span>
                  </li>
                ))}
              </ul>
            )}

            {preview.skippedByBudget.length > 0 && (
              <ul className="coding-rules-preview-list">
                {preview.skippedByBudget.map((item) => (
                  <li key={item.id} className="coding-rules-preview-item">
                    <span>{item.name}</span>
                    <span className="coding-rules-tag" data-tone="warning">{skipReasonLabel(item.reason)}</span>
                  </li>
                ))}
              </ul>
            )}

            {preview.unmatched.length > 0 && (
              <details className="coding-rules-disclosure">
                <summary>{t('CodingRules.previewUnmatched', { count: preview.unmatched.length })}</summary>
                <ul className="coding-rules-preview-list" style={{ marginTop: 8 }}>
                  {preview.unmatched.map((item) => (
                    <li key={item.id} className="coding-rules-preview-item">
                      <span>{item.name}</span>
                      <span className="muted">{skipReasonLabel(item.reason)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {preview.rendered && (
              <details className="coding-rules-disclosure">
                <summary>{t('CodingRules.previewRendered')}</summary>
                <pre className="coding-rules-preview-pre">{preview.rendered}</pre>
              </details>
            )}

            <details className="coding-rules-disclosure" open>
              <summary>{t('CodingRules.nativeTitle')}（{allNative.length}）</summary>
              <div className="coding-rules-native-header">
                <p className="coding-rules-field-hint" style={{ margin: 0 }}>{t('CodingRules.nativeHint')}</p>
                {allNative.length > 0 && (
                  <>
                    <span id={nativeFilterId} className="sr-only">{t('CodingRules.nativeTitle')}</span>
                    <Segmented
                      labelId={nativeFilterId}
                      value={nativeScopeFilter}
                      options={[
                        { value: 'all' as const, label: t('CodingRules.nativeFilterAll', { count: allNative.length }) },
                        { value: 'current' as const, label: t('CodingRules.nativeFilterCurrent', { count: currentNative.length }) }
                      ]}
                      onChange={setNativeScopeFilter}
                    />
                  </>
                )}
              </div>
              {trashedNotice && (
                <p className="coding-rules-native-notice" role="status">{trashedNotice}</p>
              )}
              {shownNative.length === 0 ? (
                <p className="muted" style={{ marginTop: 8 }}>{t('CodingRules.nativeEmpty')}</p>
              ) : (
                <ul className="rules-inspector-native-list" style={{ marginTop: 8 }}>
                  {shownNative.map((file) => {
                    const readBySelected = file.agents.includes(agent)
                    return (
                      <li key={`${file.scope}:${file.path}`} className="rules-inspector-native-item">
                        <div className="rules-inspector-native-main">
                          <span className="rules-inspector-native-path" title={file.path}>{file.displayPath}</span>
                          <span className="rules-inspector-native-agents">
                            {file.agents.length === AGENT_KINDS.length ? (
                              <span className="coding-rules-tag">{t('CodingRules.agentsAllShort')}</span>
                            ) : (
                              file.agents.map((kind) => (
                                <span key={kind} className="coding-rules-tag" data-tone={kind === agent ? 'override' : undefined}>
                                  {agentLabel(kind)}
                                </span>
                              ))
                            )}
                            {nativeScopeFilter === 'all' && readBySelected && file.agents.length === AGENT_KINDS.length && (
                              <span className="coding-rules-tag" data-tone="override">{t('CodingRules.nativeReadByCurrent')}</span>
                            )}
                          </span>
                        </div>
                        <span className="coding-rules-native-actions">
                          <span className="coding-rules-tag">
                            {file.scope === 'project' ? t('CodingRules.nativeProject') : t('CodingRules.nativeGlobal')}
                          </span>
                          <button
                            type="button"
                            className="link-button"
                            disabled={nativeActionBusy}
                            onClick={() => void importNative(file)}
                          >
                            {t('CodingRules.importFromNative')}
                          </button>
                          {canTrashNative && (
                            <button
                              type="button"
                              className="link-button coding-rules-trash-link"
                              disabled={nativeActionBusy}
                              onClick={() => void trashNative(file)}
                            >
                              {trashingPath === file.path ? t('CodingRules.trashingNative') : t('CodingRules.trashNative')}
                            </button>
                          )}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </details>
          </>
        ) : null}
      </div>
    </SettingsGroup>
  )
}

export function CodingRulesSettings({ initialProjectPath = null }: { initialProjectPath?: string | null }) {
  const connected = useCore((s) => s.connection === 'connected')
  const enabled = useCodingRulesEnabled()
  const rules = useCore((s) => s.codingRules)
  const [draft, setDraft] = useState<RuleDraft | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [projects, setProjects] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [scopeFilter, setScopeFilter] = useState<'all' | CodingRuleScope>('all')
  const [projectFilter, setProjectFilter] = useState(initialProjectPath)
  const [togglingMaster, setTogglingMaster] = useState(false)
  const scopeFilterId = useId()

  useEffect(() => {
    if (!connected) return
    watchCodingRules()
    void perform((rpc) => rpc.call('projects.recent', {})).then((recent) => setProjects(recent ?? []))
  }, [connected])

  const setMaster = async (next: boolean) => {
    if (togglingMaster) return
    setTogglingMaster(true)
    await setChatSettings({ codingRulesEnabled: next })
    setTogglingMaster(false)
  }

  const budget = useMemo(() => rulesBudgetStatus(rules), [rules])
  const needle = query.trim().toLocaleLowerCase()
  const filtered = rules.filter((rule) => {
    if (projectFilter && rule.projectPath !== projectFilter) return false
    if (scopeFilter !== 'all' && rule.scope !== scopeFilter) return false
    if (!needle) return true
    return [rule.name, rule.description, rule.content, rule.projectPath]
      .some((value) => value?.toLocaleLowerCase().includes(needle))
  })
  const canReorder = !projectFilter && scopeFilter === 'all' && needle === '' && rules.length > 1
  const newRule = () => setDraft(projectFilter ? { ...NEW_DRAFT, scope: 'project', projectPath: projectFilter } : NEW_DRAFT)

  const clearFilters = () => {
    setQuery('')
    setScopeFilter('all')
    setProjectFilter(null)
  }

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= rules.length) return
    const next = [...rules]
    const [moved] = next.splice(index, 1)
    if (!moved) return
    next.splice(target, 0, moved)
    void reorderCodingRules(next.map((each) => each.id))
  }

  const toggleRule = (rule: CodingRule, next: boolean) => {
    void saveCodingRule({
      id: rule.id,
      name: rule.name,
      description: rule.description,
      content: rule.content,
      scope: rule.scope,
      projectPath: rule.projectPath,
      agents: rule.agents,
      workMode: rule.workMode,
      precedence: rule.precedence,
      trigger: rule.trigger,
      enabled: next
    })
  }

  const importNativeFile = async (file: NativeRuleFile, selectedProject: string | null) => {
    const read = await readNativeCodingRuleFile(file.path, selectedProject ? [selectedProject] : [])
    if (!read) return
    const parsed = importCodingRulesFromText(read.content, read.displayPath)
    if (!parsed.ok) {
      showError(importErrorText(parsed.error))
      return
    }
    if (parsed.rules.length === 0) return
    setDraft(draftFromImported(parsed.rules[0]!, file.scope === 'project' ? selectedProject : null))
  }

  if (!connected) return <p className="settings-empty">{t('ChatCommandSettings.connectToAntumiCoreToView')}</p>

  if (draft) {
    return (
      <SettingsGroup title={draft.id ? t('CodingRules.editRule') : t('CodingRules.newRule')} icon={<PencilIcon />}>
        <RuleForm key={draft.id ?? `new:${draft.imported?.source ?? ''}`} draft={draft} projects={projects} onDone={() => setDraft(null)} />
      </SettingsGroup>
    )
  }

  return (
    <div className="coding-rules-settings">
      <SettingsGroup>
        <SettingsRow
          label={t('CodingRules.masterToggle')}
          description={t('CodingRules.masterToggleDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={enabled} disabled={togglingMaster} onChange={(next) => void setMaster(next)} />
          )}
        />
      </SettingsGroup>

      {!enabled ? (
        <SettingsEmptyState
          icon={<RulesIcon />}
          title={t('CodingRules.disabledTitle')}
          actions={
            <button type="button" className="button primary" disabled={togglingMaster} onClick={() => void setMaster(true)}>
              {t('CodingRules.turnOn')}
            </button>
          }
        >
          {t('CodingRules.disabledHint')}
          {rules.length > 0 && ` ${t('CodingRules.disabledSavedCount', { count: rules.length })}`}
        </SettingsEmptyState>
      ) : (
        <>
          <div className="coding-rules-budget" data-level={budget.level}>
            <div className="coding-rules-budget-head">
              <span>{t('CodingRules.budgetSummary', { count: budget.enabledCount, chars: budget.totalChars, max: MAX_ALWAYS_RULE_CHARS })}</span>
              <span className="mono">{Math.min(100, Math.round((budget.totalChars / MAX_ALWAYS_RULE_CHARS) * 100))}%</span>
            </div>
            <div className="coding-rules-budget-bar" aria-hidden="true">
              <div
                className="coding-rules-budget-fill"
                style={{ width: `${Math.min(100, Math.round((budget.totalChars / MAX_ALWAYS_RULE_CHARS) * 100))}%` }}
              />
            </div>
            {budget.level === 'recommended' && (
              <p className="coding-rules-budget-warn">{t('CodingRules.budgetRecommendedWarning', { recommended: RECOMMENDED_ALWAYS_RULE_CHARS })}</p>
            )}
            {budget.level === 'exceeded' && (
              <p className="coding-rules-budget-warn">{t('CodingRules.budgetExceededWarning', { max: MAX_ALWAYS_RULE_CHARS })}</p>
            )}
          </div>

          {projectFilter && (
            <div className="settings-list-toolbar">
              <span className="mono">{projectFilter}</span>
              <button type="button" className="button ghost" onClick={clearFilters}>{t('CodingRules.scopeAll')}</button>
            </div>
          )}
          {rules.length === 0 ? (
            <SettingsEmptyState
              icon={<RulesIcon />}
              title={t('CodingRules.emptyTitle')}
              actions={
                <>
                  <button type="button" className="button primary" onClick={newRule}>
                    {t('CodingRules.newRule')}
                  </button>
                  <button type="button" className="button" onClick={() => setImportOpen(true)}>
                    <DocumentIcon />{t('CodingRules.importRules')}
                  </button>
                </>
              }
            >
              {t('CodingRules.emptyHint')}
            </SettingsEmptyState>
          ) : (
            <>
              <div className="settings-list-toolbar">
                <input
                  className="input"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('CodingRules.filter')}
                  aria-label={t('CodingRules.filter')}
                />
                <div className="coding-rules-scope-bar">
                  <span id={scopeFilterId} className="sr-only">{t('CodingRules.fieldScope')}</span>
                  <Segmented
                    labelId={scopeFilterId}
                    value={scopeFilter}
                    options={[
                      { value: 'all' as const, label: t('CodingRules.scopeAll') },
                      { value: 'global' as const, label: t('CodingRules.scopeGlobal') },
                      { value: 'project' as const, label: t('CodingRules.scopeProject') }
                    ]}
                    onChange={setScopeFilter}
                  />
                  <button type="button" className="button" onClick={() => setImportOpen(true)}>
                    <DocumentIcon />{t('CodingRules.importRules')}
                  </button>
                  <button type="button" className="button primary" onClick={newRule}>
                    {t('CodingRules.newRule')}
                  </button>
                </div>
              </div>
              <p className="settings-list-count" role="status">
                {t('CodingRules.count', { count: filtered.length, total: rules.length })}
              </p>
              <ul className="settings-project-list coding-rules-list">
                {filtered.map((rule, index) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    canMoveUp={canReorder && index > 0}
                    canMoveDown={canReorder && index < filtered.length - 1}
                    onMoveUp={() => move(index, -1)}
                    onMoveDown={() => move(index, 1)}
                    onToggle={(next) => toggleRule(rule, next)}
                    onEdit={() => setDraft(draftFromRule(rule))}
                  />
                ))}
              </ul>
              {filtered.length === 0 && (
                <div className="settings-filter-empty">
                  <p>{t('CodingRules.noMatches')}</p>
                  <button type="button" className="button ghost" onClick={clearFilters}>
                    {t('SidebarSearch.clear')}
                  </button>
                </div>
              )}
            </>
          )}

          <RulePreviewSection rules={rules} projects={projects} initialProjectPath={projectFilter} onImportNative={importNativeFile} />
        </>
      )}

      {importOpen && (
        <CodingRuleImportDialog
          existingRules={rules}
          projects={projects}
          onReviewSingle={(importedRule) => {
            setImportOpen(false)
            setDraft(draftFromImported(importedRule))
          }}
          onImported={() => setImportOpen(false)}
          onClose={() => setImportOpen(false)}
        />
      )}
    </div>
  )
}
