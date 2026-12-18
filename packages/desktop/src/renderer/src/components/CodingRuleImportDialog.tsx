import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  MAX_CODING_RULES,
  type CodingRule,
  type CodingRuleScope
} from '@antumi/protocol'
import {
  CODING_RULE_IMPORT_ACCEPT,
  importCodingRulesFromFile,
  importCodingRulesFromText,
  type CodingRuleImportError,
  type CodingRuleImportFormat,
  type CodingRuleImportWarning,
  type ImportedCodingRule
} from '../coding-rule-import'
import { useOccludesBrowser } from '../browser-occlusion'
import { saveCodingRule } from '../core-store'
import { precedenceLabel } from '../coding-rules-presentation'
import { t } from '../i18n'
import { projectName } from './ProjectPicker'
import { Segmented } from './SettingsControls'
import { CloseIcon, DocumentIcon } from './icons'
import './coding-rules.css'

export function importFormatLabel(format: CodingRuleImportFormat): string {
  switch (format) {
    case 'markdown': return t('CodingRules.importFormatMarkdown')
    case 'mdc': return t('CodingRules.importFormatMdc')
    case 'text': return t('CodingRules.importFormatText')
    case 'json': return t('CodingRules.importFormatJson')
    case 'yaml': return t('CodingRules.importFormatYaml')
    case 'html': return t('CodingRules.importFormatHtml')
    case 'docx': return t('CodingRules.importFormatDocx')
  }
}

export function importErrorText(error: CodingRuleImportError): string {
  switch (error) {
    case 'empty': return t('CodingRules.importErrorEmpty')
    case 'too-large': return t('CodingRules.importErrorTooLarge')
    case 'docx-too-large': return t('CodingRules.importErrorDocxTooLarge')
    case 'unsupported-pdf': return t('CodingRules.importErrorPdf')
    case 'unsupported-legacy-doc': return t('CodingRules.importErrorLegacyDoc')
    case 'binary': return t('CodingRules.importErrorBinary')
    case 'invalid-docx': return t('CodingRules.importErrorInvalidDocx')
  }
}

export function importWarningText(warning: CodingRuleImportWarning): string {
  switch (warning.kind) {
    case 'truncated': {
      const field = warning.field === 'name'
        ? t('CodingRules.fieldName')
        : warning.field === 'description'
          ? t('CodingRules.fieldDescription')
          : t('CodingRules.fieldContent')
      return t('CodingRules.importWarnTruncated', { field, limit: warning.limit })
    }
    case 'unmatched-agents':
      return t('CodingRules.importWarnUnmatchedAgents', { names: warning.names.join(', ') })
    case 'globs-ignored':
      return t('CodingRules.importWarnGlobsIgnored', { globs: warning.globs })
    case 'encoding-fallback':
      return t('CodingRules.importWarnEncodingFallback', { encoding: warning.encoding.toUpperCase() })
    case 'converted':
      return t('CodingRules.importWarnConverted', { format: importFormatLabel(warning.format) })
    case 'project-path-cleared':
      return t('CodingRules.importWarnProjectPathCleared')
    case 'fallback-raw':
      return t('CodingRules.importWarnFallbackRaw', { format: importFormatLabel(warning.format) })
  }
}

type StagedRule = { key: string; rule: ImportedCodingRule; selected: boolean }

const CUSTOM_PROJECT = '__custom__'

export function CodingRuleImportDialog({
  existingRules,
  projects,
  onReviewSingle,
  onImported,
  onClose
}: {
  existingRules: readonly CodingRule[]
  projects: readonly string[]
  onReviewSingle: (rule: ImportedCodingRule) => void
  onImported: () => void
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // Cancels stale async File.arrayBuffer() parses if files change or the dialog closes.
  const readSeq = useRef(0)
  const titleId = useId()
  const descriptionId = useId()
  const pasteId = useId()
  const scopeId = useId()

  const [dragging, setDragging] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [staged, setStaged] = useState<StagedRule[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [targetScope, setTargetScope] = useState<CodingRuleScope>('global')
  const [customProjectMode, setCustomProjectMode] = useState(projects.length === 0)
  const [projectPath, setProjectPath] = useState(projects[0] ?? '')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => {
      readSeq.current++
      element?.close()
    }
  }, [])

  const close = () => {
    readSeq.current++
    dialog.current?.close()
    onClose()
  }

  const processFiles = async (fileList: FileList | readonly File[]) => {
    const picked = Array.from(fileList)
    if (picked.length === 0) return
    const seq = ++readSeq.current
    const nextRules: StagedRule[] = []
    const nextErrors: string[] = []
    for (const item of picked) {
      try {
        const result = await importCodingRulesFromFile(item)
        if (readSeq.current !== seq) return
        if (result.ok) {
          result.rules.forEach((rule, index) => {
            nextRules.push({ key: `${seq}:${item.name}:${index}`, rule, selected: true })
          })
        } else {
          nextErrors.push(`${item.name}: ${importErrorText(result.error)}`)
        }
      } catch {
        if (readSeq.current !== seq) return
        nextErrors.push(`${item.name}: ${t('CodingRules.importErrorReadFailed')}`)
      }
    }
    if (readSeq.current !== seq) return
    setPasteText('')
    setStaged(nextRules)
    setErrors(nextErrors)
  }

  const onPasteChange = (next: string) => {
    readSeq.current++
    setPasteText(next)
    if (!next.trim()) {
      setStaged([])
      setErrors([])
      return
    }
    const result = importCodingRulesFromText(next, null)
    if (result.ok) {
      setStaged(result.rules.map((rule, index) => ({ key: `paste:${index}`, rule, selected: true })))
      setErrors([])
    } else {
      setStaged([])
      setErrors([importErrorText(result.error)])
    }
  }

  const handleDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    if (event.dataTransfer.files.length > 0) {
      void processFiles(event.dataTransfer.files)
    }
  }

  const existingNames = useMemo(
    () => new Set(existingRules.map((rule) => rule.name.trim().toLocaleLowerCase())),
    [existingRules]
  )
  const selected = staged.filter((entry) => entry.selected)
  const remaining = Math.max(0, MAX_CODING_RULES - existingRules.length)
  const overCapacity = selected.length > remaining
  const resolvedProject = targetScope === 'project' ? (projectPath.trim() || null) : null
  const canSaveDirectly = selected.length > 0 && !overCapacity && !saving && (targetScope === 'global' || Boolean(resolvedProject))

  const saveSelected = async () => {
    if (!canSaveDirectly) return
    setSaving(true)
    let savedAny = false
    for (const entry of selected) {
      const saved = await saveCodingRule({
        name: entry.rule.name,
        description: entry.rule.description,
        content: entry.rule.content,
        scope: targetScope,
        projectPath: resolvedProject,
        agents: entry.rule.agents,
        workMode: entry.rule.workMode,
        precedence: entry.rule.precedence,
        trigger: 'always',
        enabled: entry.rule.enabled
      })
      if (saved) savedAny = true
      else break
    }
    setSaving(false)
    if (savedAny) {
      readSeq.current++
      dialog.current?.close()
      onImported()
    }
  }

  const reviewSingle = () => {
    const first = selected[0]?.rule
    if (!first) return
    readSeq.current++
    dialog.current?.close()
    onReviewSingle(first)
  }

  return (
    <dialog
      ref={dialog}
      className="modal coding-rule-import-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}
    >
      <div className="modal-body">
        <header className="modal-header">
          <h2 id={titleId}>{t('CodingRules.importDialogTitle')}</h2>
          <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={close}>
            <CloseIcon />
          </button>
        </header>

        <div className="coding-rule-import-body">
          <p id={descriptionId} className="coding-rules-field-hint">{t('CodingRules.importDialogHint')}</p>

          <div
            className="coding-rule-dropzone"
            data-dragging={dragging || undefined}
            onDragOver={(event) => { event.preventDefault(); if (!dragging) setDragging(true) }}
            onDragLeave={(event) => {
              if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
                setDragging(false)
              }
            }}
            onDrop={handleDrop}
          >
            <DocumentIcon />
            <div className="coding-rule-dropzone-copy">
              <strong>{t('CodingRules.importDropPrompt')}</strong>
              <span className="coding-rules-field-hint">{t('CodingRules.importDropHint')}</span>
            </div>
            <div className="coding-rules-row-actions">
              <button type="button" className="button" disabled={saving} onClick={() => fileInput.current?.click()}>
                {t('CodingRules.importDocument')}
              </button>
              {staged.length > 0 && (
                <button
                  type="button"
                  className="button ghost"
                  disabled={saving}
                  onClick={() => { readSeq.current++; setStaged([]); setErrors([]); setPasteText('') }}
                >
                  {t('CodingRules.importClearFiles')}
                </button>
              )}
            </div>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={CODING_RULE_IMPORT_ACCEPT}
              hidden
              onChange={(event) => {
                const picked = event.target.files
                if (picked && picked.length > 0) void processFiles(picked)
                event.target.value = ''
              }}
            />
          </div>

          <div className="coding-rules-field">
            <label htmlFor={pasteId} className="coding-rules-field-label">{t('CodingRules.importPasteLabel')}</label>
            <textarea
              id={pasteId}
              className="input coding-rule-import-textarea"
              rows={5}
              spellCheck={false}
              disabled={saving}
              value={pasteText}
              placeholder={t('CodingRules.importPastePlaceholder')}
              onChange={(event) => onPasteChange(event.target.value)}
            />
          </div>

          {errors.length > 0 && (
            <div className="coding-rule-import-errors" role="alert">
              {errors.map((message, index) => <p key={index} className="modal-error">{message}</p>)}
            </div>
          )}

          {staged.length > 0 && (
            <div className="coding-rule-import-preview">
              <div className="coding-rules-field-head">
                <span className="coding-rules-field-label">
                  {t('CodingRules.importPreviewHeading', { selected: selected.length, total: staged.length })}
                </span>
              </div>

              <ul className="coding-rule-import-list">
                {staged.map((entry) => {
                  const duplicate = existingNames.has(entry.rule.name.trim().toLocaleLowerCase())
                  return (
                    <li key={entry.key} className="coding-rule-import-item">
                      <label className="coding-rule-import-item-head">
                        <input
                          type="checkbox"
                          checked={entry.selected}
                          disabled={saving}
                          onChange={(event) => setStaged((current) =>
                            current.map((each) => each.key === entry.key ? { ...each, selected: event.target.checked } : each)
                          )}
                        />
                        <strong>{entry.rule.name}</strong>
                        <span className="coding-rules-tag">{importFormatLabel(entry.rule.format)}</span>
                        <span className="coding-rules-tag" data-tone={entry.rule.precedence === 'override' ? 'override' : undefined}>
                          {precedenceLabel(entry.rule.precedence)}
                        </span>
                        <span className="coding-rules-tag mono">{t('CodingRules.charsShort', { chars: entry.rule.content.length })}</span>
                        {duplicate && <span className="coding-rules-tag" data-tone="warning">{t('CodingRules.importDuplicateTag')}</span>}
                      </label>
                      {entry.rule.sourceName && <p className="coding-rules-field-hint mono">{entry.rule.sourceName}</p>}
                      {entry.rule.warnings.length > 0 && (
                        <ul className="coding-rule-import-warnings">
                          {entry.rule.warnings.map((warning, index) => <li key={index}>{importWarningText(warning)}</li>)}
                        </ul>
                      )}
                    </li>
                  )
                })}
              </ul>

              <div className="coding-rules-form-grid">
                <div className="coding-rules-field">
                  <span id={scopeId} className="coding-rules-field-label">{t('CodingRules.importTargetScope')}</span>
                  <Segmented
                    labelId={scopeId}
                    value={targetScope}
                    options={[
                      { value: 'global' as const, label: t('CodingRules.scopeGlobal') },
                      { value: 'project' as const, label: t('CodingRules.scopeProject') }
                    ]}
                    onChange={(next) => {
                      setTargetScope(next)
                      if (next === 'project' && !projectPath && projects[0]) {
                        setProjectPath(projects[0])
                        setCustomProjectMode(false)
                      }
                    }}
                  />
                </div>

                {targetScope === 'project' && (
                  <div className="coding-rules-field">
                    <span className="coding-rules-field-label">{t('CodingRules.fieldProject')}</span>
                    {projects.length > 0 && (
                      <select
                        className="input"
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
                  </div>
                )}
              </div>

              {overCapacity && (
                <p className="modal-error" role="alert">
                  {t('CodingRules.importCountLimit', { existing: existingRules.length, remaining, max: MAX_CODING_RULES })}
                </p>
              )}
            </div>
          )}
        </div>

        <footer className="modal-footer">
          <button type="button" className="button ghost" disabled={saving} onClick={close}>
            {t('ChatCommandSettings.cancel')}
          </button>
          {selected.length === 1 && (
            <button type="button" className="button" disabled={saving} onClick={reviewSingle}>
              {t('CodingRules.importReviewInForm')}
            </button>
          )}
          <button type="button" className="button primary" disabled={!canSaveDirectly} onClick={() => void saveSelected()}>
            {saving ? t('CodingRules.importSaving') : t('CodingRules.importSaveSelected', { count: selected.length })}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
