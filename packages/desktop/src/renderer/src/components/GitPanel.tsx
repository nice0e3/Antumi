import { SupportActions } from './ContactAuthor'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { RpcError, type GitProject } from '@antumi/protocol'
import { t } from '../i18n'
import { selectConversation, selectTask, setGitLocation, setGitMaximized, toggleGitPanel, useCore } from '../core-store'
import { canPickFolder, pickFolder } from '../desktop-bridge'
import { setPreference, usePreferences } from '../preferences'
import { ChatPicker } from './ChatPicker'
import { GitRepository } from './GitRepository'
import { useFocusCount } from './Inspector'
import { GitIcon, CloseIcon, FolderIcon, MaximizeIcon, RefreshIcon, RestoreIcon } from './icons'
import { PanelWindowButton } from './PanelWindowButton'
import { dockThisPanel, hideThisPanel } from '../panel-window-page'
import { ProjectIcon } from './ProjectIcon'
import { useGitMissing } from '../git-requirement'
import { projectName } from './ProjectPicker'

// The last project each path read as, shown while it is read again: reopening the panel or switching
// back to a project should not blank it.
const opened = new Map<string, GitProject>()

export function GitPanel({ windowed = false }: { windowed?: boolean }) {
  const rpc = useCore((s) => s.rpc)
  const location = useCore((s) => s.gitLocation)
  const maximized = useCore((s) => s.gitMaximized)
  const revision = useCore((s) => s.gitRevision)
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const lastProject = usePreferences((s) => s.gitLastProject)
  const focus = useFocusCount()
  const [recent, setRecent] = useState<string[]>([])
  const [data, setData] = useState<{ path: string; project: GitProject } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A folder that is no repo, or no git at all, is a state to show, not a failure to retry.
  const [notGit, setNotGit] = useState(false)
  const gitMissing = useGitMissing()
  const [retry, setRetry] = useState(0)
  const [path, setPath] = useState('')
  const request = useRef(0)
  const selected = location?.project || lastProject || recent[0] || ''
  const workspace = location?.workspace || selected
  const project = data?.path === selected ? data.project : opened.get(selected) ?? null
  useEffect(() => {
    let live = true
    void rpc?.call('projects.recent', {}).then((paths) => { if (live) setRecent(paths) }, () => {})
    return () => { live = false }
  }, [rpc, selected])
  useEffect(() => {
    const sequence = ++request.current
    setError(null)
    setNotGit(false)
    if (!selected || !rpc?.features.includes('git-projects')) return
    void rpc.call('git.openProject', { path: selected }).then((project) => {
      if (sequence !== request.current) return
      opened.set(selected, project)
      setData({ path: selected, project })
      const latest = useCore.getState().gitLocation
      if ((!latest || latest.project === selected && latest.workspace === selected) && project.directory !== selected) setGitLocation(selected, project.directory)
      setPreference('gitLastProject', selected)
    }, (failure: unknown) => {
      if (sequence !== request.current) return
      if (failure instanceof RpcError && failure.reason === 'repo-not-git') setNotGit(true)
      else setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { request.current++ }
  }, [rpc, selected, revision, focus, retry])
  const choose = (project: string) => { setGitLocation(project, project) }
  const browse = async () => {
    const folder = await pickFolder(selected || undefined)
    if (folder) choose(folder)
  }
  const submit = (event: FormEvent) => { event.preventDefault(); if (path.trim()) choose(path.trim()) }
  const entries = [...new Set([selected, ...recent].filter(Boolean))]
  const current = project?.workspaces.find((entry) => entry.path === workspace)
  const active = current && !current.missing ? current.path : undefined
  const owner = current?.taskId ? tasks[current.taskId] : undefined
  const chat = current?.conversationIds.map((id) => conversations[id]).find(Boolean)
  return <aside className="side-panel git-panel" aria-label="Git" data-maximized={maximized || undefined}>
    <header className="terminal-panel-header git-panel-header">
      <span className="git-panel-title"><GitIcon /> Git</span>
      <PanelWindowButton kind="git" windowed={windowed} />
      {!windowed && <button type="button" className="tool-button" aria-label={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')} data-tooltip={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')} onClick={() => setGitMaximized(!maximized)}>{maximized ? <RestoreIcon /> : <MaximizeIcon />}</button>}
      <button type="button" className="tool-button" aria-label={t('GitPage.close')} data-tooltip={t('GitPage.close')} onClick={windowed ? hideThisPanel : toggleGitPanel}><CloseIcon /></button>
    </header>
    {/* Project and workspace on one line, read as a path: antumi / dev. */}
    <div className="git-project-bar git-page-projects">
      {entries.length > 0 && <ChatPicker label={t('GitPage.project')} value={selected} placeholder={t('GitPage.project')} placement="below"
        options={entries.map((path) => ({ value: path, label: projectName(path), description: path, icon: <ProjectIcon path={path} /> }))} onChange={choose} />}
      {project && <>
        <span className="git-page-separator" aria-hidden="true">/</span>
        <ChatPicker label={t('GitPage.workspace')} value={active ?? ''} placeholder={t('GitPage.workspace')} placement="below"
          options={project.workspaces.map((entry) => ({ value: entry.path, label: `${entry.branch ?? t('GitInspector.detachedHead')}${entry.taskId ? ` · ${tasks[entry.taskId]?.title ?? t('GitInspector.task')}` : ''}`, description: `${entry.path}${entry.missing ? ` · ${t('GitPage.missing')}` : ''}${entry.planning ? ` · ${t('GitPage.readOnly')}` : ''}${entry.locked ? ` · ${t('GitPage.locked')}` : ''}`, disabled: entry.missing }))}
          onChange={(path) => setGitLocation(selected, path)} />
        {owner && <button className="button ghost" onClick={() => { selectTask(owner.id); if (windowed) dockThisPanel() }}>{t('SourceInboxView.openTask')}</button>}
        {!owner && chat && <button className="button ghost" onClick={() => { selectConversation(chat.id); if (windowed) dockThisPanel() }}>{t('WorktreeManager.openConversation')}</button>}
      </>}
      <span className="git-page-actions">
        {canPickFolder() ? <button className="button" onClick={() => void browse()}><FolderIcon />{t('GitPage.openProject')}</button>
          : <form className="git-path-form" onSubmit={submit}><input className="input mono" aria-label={t('ProjectPicker.projectPath')} placeholder={t('ProjectPicker.absoluteProjectPathEGIdeaprojectsApp')} value={path} onChange={(event) => setPath(event.target.value)} /><button className="button" disabled={!path.trim()}>{t('GitPage.openProject')}</button></form>}
        <button className="tool-button" aria-label={t('GitPage.refresh')} disabled={!selected} onClick={() => setRetry((value) => value + 1)}><RefreshIcon /></button>
      </span>
    </div>
    {project && !active && <p className="git-message" role="alert">{t('GitPage.workspaceGone')}</p>}
    {error && <p className="git-message" role="alert">{error}<SupportActions error={error} /> <button className="button" onClick={() => setRetry((value) => value + 1)}>{t('ChatContextMenu.retry')}</button></p>}
    {!rpc?.features.includes('git-projects') ? <p className="inspector-empty muted">{t('GitPage.unsupported')}</p>
      : !selected ? <div className="git-page-empty"><GitIcon /><strong>{t('GitPage.emptyTitle')}</strong><p>{t('GitPage.emptyDescription')}</p></div>
        : notGit ? <p className="git-message muted">{t(gitMissing ? 'gitRequirement.gitNotFound' : 'GitInspector.thisProjectIsNotInAGitRepository')}</p>
        : !project && !error ? <p className="git-message muted">{t('GitInspector.loadingProject')}</p>
          : active && !error && <div className="git-manager"><GitRepository key={active} target={{ kind: 'project', project: active }} refresh={retry} /></div>}
  </aside>
}
