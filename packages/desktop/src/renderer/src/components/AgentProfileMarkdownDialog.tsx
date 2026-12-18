import { useEffect, useId, useRef, useState } from 'react'
import { RpcError, type AgentProfileFields } from '@antumi/protocol'
import {
  MAX_BATCH_FILES,
  groupName,
  groupNameFromLink,
  isAgentCandidatePath,
  isGithubFolderLink,
  parseBatchRow,
  runLimited,
  type BatchRow
} from '../agent-markdown-batch'
import {
  MAX_AGENT_PROFILE_MARKDOWN_BYTES,
  parseAgentProfileMarkdown,
  type AgentProfileMarkdownWarning
} from '../agent-profile-markdown'
import { useOccludesBrowser } from '../browser-occlusion'
import { useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { usePreferences } from '../preferences'
import { t } from '../i18n'
import { reasonText } from '../labels'
import { CloseIcon, DocumentIcon, FolderIcon } from './icons'
import { AgentMarkdownBatch, type BatchImportResult, type BatchSource } from './AgentMarkdownBatch'

export type ImportedAgentMarkdown = {
  fields: AgentProfileFields
  sourceName: string | null
  warnings: readonly AgentProfileMarkdownWarning[]
}

export function AgentProfileMarkdownDialog({ onImported, onBatchImported, onClose }: {
  onImported: (result: ImportedAgentMarkdown) => void
  onBatchImported: (result: BatchImportResult) => void
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  // Cancels stale async File.text() callbacks if the user picks another file or edits manually.
  const readSeq = useRef(0)
  const titleId = useId()
  const descriptionId = useId()
  const inputId = useId()
  const installed = useInstalledAgents()
  const skillRepos = useCore((state) => state.skillRepos)
  const mcpServers = useCore((state) => state.mcpServers)
  const defaultProviders = usePreferences((state) => state.defaultProviders)
  const rpc = useCore((state) => state.rpc)
  const canFetch = rpc?.features.includes('agent-profile-markdown-url') ?? false

  const [text, setText] = useState('')
  const [filename, setFilename] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const [fetching, setFetching] = useState(false)
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null)
  const [batch, setBatch] = useState<BatchSource | null>(null)
  const canListFolder = rpc?.features.includes('agent-profile-markdown-folder') ?? false

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    // Focus after showModal(), which otherwise places focus on the header close button.
    textarea.current?.focus()
    // webkitdirectory is no JSX attribute.
    if (folder.current) folder.current.webkitdirectory = true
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

  const pickFile = (picked: File | undefined) => {
    if (!picked) return
    const seq = ++readSeq.current
    setFetching(false)
    if (picked.size > MAX_AGENT_PROFILE_MARKDOWN_BYTES) {
      setError(t('AgentMarkdown.tooLarge'))
      return
    }
    void picked.text().then((content) => {
      if (readSeq.current !== seq) return
      setText(content)
      setFilename(picked.name)
      setError(null)
    }).catch(() => {
      if (readSeq.current !== seq) return
      setError(t('AgentMarkdown.readFailed'))
    })
  }

  const parseOptions = () => ({ installed, skillRepos, mcpServers: mcpServers.map((server) => server.name), defaultProviders })

  // Texts to rows: the ones that are not agents are counted, not shown.
  const toBatch = (entries: readonly { id: string; text: string | null }[], truncated: boolean, name: string | null, seq: number) => {
    if (readSeq.current !== seq) return
    const options = parseOptions()
    const rows: BatchRow[] = []
    let notAgents = 0
    let unreadable = 0
    for (const entry of entries) {
      if (entry.text === null) { unreadable++; continue }
      const row = parseBatchRow(entry.id, entry.text, options)
      if (row) rows.push(row)
      else notAgents++
    }
    if (rows.length === 0) {
      setError(t('AgentMarkdown.noAgentsFound'))
      return
    }
    setBatch({ rows, notAgents, unreadable, truncated, groupName: name })
  }

  const readFiles = (picked: File[], folderName: string | null) => {
    const seq = ++readSeq.current
    setFetching(false)
    setError(null)
    const named = picked.map((item) => ({ item, path: item.webkitRelativePath || item.name })).filter((entry) => isAgentCandidatePath(entry.path))
    const kept = named.slice(0, MAX_BATCH_FILES)
    const texts: { id: string; text: string | null }[] = []
    void runLimited(kept, 8, async ({ item, path }, index) => {
      let content: string | null = null
      if (item.size <= MAX_AGENT_PROFILE_MARKDOWN_BYTES) content = await item.text().catch(() => null)
      texts[index] = { id: `${index}:${path}`, text: content }
    }).then(() => toBatch(texts, named.length > kept.length, folderName, seq))
  }

  // Not through perform: a link that fails is said in the dialog, not as the app's error.
  const fetchFolder = (link: string, seq: number) => {
    if (!rpc) return
    setFetching(true)
    setError(null)
    setReading({ done: 0, total: 0 })
    void rpc.call('agentProfiles.listMarkdown', { url: link }).then(async (listing) => {
      if (readSeq.current !== seq) return
      const files = listing.files.filter((entry) => isAgentCandidatePath(entry.path))
      setReading({ done: 0, total: files.length })
      const texts: { id: string; text: string | null }[] = []
      await runLimited(files, 4, async (entry, index) => {
        const text = await rpc.call('agentProfiles.fetchMarkdown', { url: entry.url }).then((fetched) => fetched.text, () => null)
        texts[index] = { id: `${index}:${entry.path}`, text }
      }, (done) => { if (readSeq.current === seq) setReading({ done, total: files.length }) })
      toBatch(texts, listing.truncated, groupNameFromLink(link), seq)
    }).catch(failed).finally(() => {
      if (readSeq.current === seq) { setFetching(false); setReading(null) }
    })
    function failed(failure: unknown) {
      if (readSeq.current !== seq) return
      setError(failure instanceof RpcError && failure.reason ? reasonText(failure.reason, failure.message) : failure instanceof Error ? failure.message : String(failure))
    }
  }

  const fetchUrl = () => {
    const link = url.trim()
    if (!rpc || !link || fetching) return
    const seq = ++readSeq.current
    if (canListFolder && isGithubFolderLink(link)) return fetchFolder(link, seq)
    setFetching(true)
    setError(null)
    void rpc.call('agentProfiles.fetchMarkdown', { url: link }).then((fetched) => {
      if (readSeq.current !== seq) return
      setText(fetched.text)
      setFilename(fetched.name)
    }).catch((failure: unknown) => {
      if (readSeq.current !== seq) return
      setError(failure instanceof RpcError && failure.reason ? reasonText(failure.reason, failure.message) : failure instanceof Error ? failure.message : String(failure))
    }).finally(() => {
      if (readSeq.current === seq) setFetching(false)
    })
  }

  const submit = () => {
    const parsed = parseAgentProfileMarkdown(text, {
      filename,
      installed,
      skillRepos,
      mcpServers: mcpServers.map((server) => server.name),
      defaultProviders
    })
    if (!parsed.ok) {
      setError(t(parsed.error === 'too-large' ? 'AgentMarkdown.tooLarge' : 'AgentMarkdown.empty'))
      return
    }
    readSeq.current++
    dialog.current?.close()
    onImported({ fields: parsed.fields, sourceName: parsed.sourceName, warnings: parsed.warnings })
  }

  return (
    <dialog
      ref={dialog}
      className="modal agent-markdown-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}
    >
      <div className="modal-body">
        <header className="modal-header">
          <h2 id={titleId}>{t('AgentMarkdown.importTitle')}</h2>
          <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button>
        </header>
        {batch ? <AgentMarkdownBatch source={batch} onBack={() => setBatch(null)} onFinished={(result) => { readSeq.current++; dialog.current?.close(); onBatchImported(result) }} onClose={close} /> : <>
        <div className="agent-markdown-body">
          <p id={descriptionId} className="agent-template-dialog-description muted">{t('AgentMarkdown.importHint')}</p>
          <div className="agent-markdown-file-row">
            <button type="button" className="button" onClick={() => file.current?.click()}><DocumentIcon />{t('AgentMarkdown.pickFile')}</button>
            <input
              ref={file}
              type="file"
              accept=".md,.markdown,text/markdown"
              multiple
              hidden
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (picked.length > 1) readFiles(picked, null)
                else pickFile(picked[0])
              }}
            />
            <button type="button" className="button" onClick={() => folder.current?.click()}><FolderIcon />{t('AgentMarkdown.pickFolder')}</button>
            <input
              ref={folder}
              type="file"
              hidden
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (picked.length > 0) readFiles(picked, groupName(picked[0]?.webkitRelativePath.split('/')[0] ?? ''))
              }}
            />
            {filename && <span className="agent-markdown-filename muted">{filename}</span>}
          </div>
          {canFetch && (
            <div className="agent-markdown-file-row agent-markdown-url-row">
              <input
                className="input"
                type="url"
                value={url}
                aria-label={t('AgentMarkdown.urlLabel')}
                placeholder={t('AgentMarkdown.urlPlaceholder')}
                spellCheck={false}
                onChange={(event) => setUrl(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); fetchUrl() } }}
              />
              <button type="button" className="button" disabled={!url.trim() || fetching} onClick={fetchUrl}>{reading && reading.total > 0 ? t('AgentMarkdown.reading', { done: reading.done, total: reading.total }) : fetching ? t('AgentMarkdown.fetching') : t('AgentMarkdown.fetch')}</button>
            </div>
          )}
          <div className="squad-field">
            <label htmlFor={inputId}>{t('AgentMarkdown.contentLabel')}</label>
            <textarea
              ref={textarea}
              id={inputId}
              className="input mono agent-markdown-textarea"
              rows={12}
              spellCheck={false}
              value={text}
              placeholder={t('AgentMarkdown.placeholder')}
              onPaste={(event) => {
                const target = event.currentTarget
                if (filename && target.selectionStart === 0 && target.selectionEnd === target.value.length) {
                  setFilename(null)
                }
              }}
              onChange={(event) => {
                readSeq.current++
                setFetching(false)
                const next = event.target.value
                setText(next)
                if (!next.trim()) setFilename(null)
                if (error) setError(null)
              }}
            />
          </div>
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer">
          <button type="button" className="button ghost" onClick={close}>{t('ChatCommandSettings.cancel')}</button>
          <button type="button" className="button primary" disabled={!text.trim() || Boolean(error)} onClick={submit}>{t('AgentMarkdown.importConfirm')}</button>
        </footer>
        </>}
      </div>
    </dialog>
  )
}
