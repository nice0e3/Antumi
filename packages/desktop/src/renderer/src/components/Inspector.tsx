import { localized, t, tr } from '../i18n'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { RpcError, type ChangedFile, type Commit, type FileDiff, type FolderChanges, type RepoChanges, type RpcConnection } from '@antumi/protocol'
import { revealChatEdit, useCore } from '../core-store'
import type { ChatEdit } from '../inspector-file'
import { changedFileTree, type ChangedFileNode } from '../changed-file-tree'
import { setPreference, usePreferences, type Preferences } from '../preferences'
import { useSplitDiff } from '../diff-layout'
import type { BranchTarget } from './BranchStatus'
import { CommentableDiff, DiffCommentConversation } from './DiffComments'
import { DiffLines } from './DiffLines'
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, BranchIcon, CheckIcon, ChevronRightIcon, CloseIcon, CodeIcon, DocumentIcon, FileChangesIcon, HandoffIcon, InboxIcon, ListIcon, MergeIcon, RefreshIcon, RulesIcon, SparkIcon, SquadIcon, TreeIcon } from './icons'
import { PanelSeparator } from './PanelSeparator'
import { ownsDiffNavigation, typingTarget, type DiffFileNavigation } from '../diff-file-navigation'
import { isShortcut, useShortcutHint } from '../keyboard-shortcuts'
import { modalOverlayOpen } from '../panel-shortcuts'

// The pieces both inspectors are built from: a task's, beside its terminal, and a conversation's.

const KIND: Record<ChangedFile['kind'], { mark: string; text: string }> = localized(() => ({
  added: { mark: 'A', text: t('Inspector.added') },
  modified: { mark: 'M', text: t('Inspector.modified') },
  deleted: { mark: 'D', text: t('ChatCommandSettings.delete') },
  renamed: { mark: 'R', text: t('ConversationActions.rename') },
  untracked: { mark: 'U', text: t('Inspector.newFileNotYetTrackedByGit') }
}))

// Bumps whenever the window regains focus: the user may have changed files meanwhile.
export function useFocusCount(): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    // Switching windows back and forth fires focus in bursts; read again once they settle.
    let timer: ReturnType<typeof setTimeout> | undefined
    const onFocus = () => { clearTimeout(timer); timer = setTimeout(() => setCount((current) => current + 1), 250) }
    window.addEventListener('focus', onFocus)
    return () => { clearTimeout(timer); window.removeEventListener('focus', onFocus) }
  }, [])
  return count
}

const REFRESH_SETTLE_MS = 250

// Same-tick callers (ChangesChip and an open inspector reacting to the same update or focus
// event) share one RPC; clearing on the next microtask ensures later edits always read fresh state.
type TaskChangesClient = { call(method: 'tasks.changes', params: { id: string }): Promise<RepoChanges[]> }
type FolderChangesClient = { call(method: 'conversations.changes', params: { id: string }): Promise<FolderChanges[]> }
const batchedTasks = new WeakMap<object, Map<string, Promise<RepoChanges[]>>>()
const batchedFolders = new WeakMap<object, Map<string, Promise<FolderChanges[]>>>()

function batchChanges<T>(
  store: WeakMap<object, Map<string, Promise<T>>>,
  rpc: object,
  id: string,
  load: () => Promise<T>
): Promise<T> {
  let pending = store.get(rpc)
  if (!pending) {
    pending = new Map()
    store.set(rpc, pending)
  }
  const existing = pending.get(id)
  if (existing) return existing
  const promise = load()
  pending.set(id, promise)
  queueMicrotask(() => {
    if (pending.get(id) === promise) pending.delete(id)
  })
  return promise
}

export function fetchTaskChanges(rpc: TaskChangesClient, id: string): Promise<RepoChanges[]> {
  return batchChanges(batchedTasks, rpc, id, () => rpc.call('tasks.changes', { id }))
}

export function fetchFolderChanges(rpc: FolderChangesClient, id: string): Promise<FolderChanges[]> {
  return batchChanges(batchedFolders, rpc, id, () => rpc.call('conversations.changes', { id }))
}

// The files a task's worktrees or a conversation's projects have changed, whichever the target is;
// read again as updatedAt and refresh move, and when the window regains focus.
export function useChangedFiles(target: BranchTarget | null, updatedAt: number, refresh: number): ChangedFile[] | null {
  const gitRevision = useCore((state) => state.gitRevision)
  const rpc = useCore((state) => state.rpc)
  const focusCount = useFocusCount()
  const key = target ? `${target.kind}:${target.id}` : null
  const [files, setFiles] = useState<{ key: string; files: ChangedFile[] } | null>(null)
  const last = useRef<{ rpc: RpcConnection | null; key: string | null; updatedAt: number; focusCount: number; gitRevision: number } | null>(null)
  useEffect(() => {
    if (!rpc || !target || !key) return
    const prev = last.current
    const refreshOnly = prev !== null && prev.rpc === rpc && prev.key === key && prev.updatedAt === updatedAt && prev.focusCount === focusCount && prev.gitRevision === gitRevision
    last.current = { rpc, key, updatedAt, focusCount, gitRevision }
    let current = true
    const run = () => {
      const read = target.kind === 'task'
        ? fetchTaskChanges(rpc, target.id).then((repos) => repos.flatMap((repo) => repo.files))
        : fetchFolderChanges(rpc, target.id).then((folders) => folders.flatMap((folder) => folder.files))
      void read.catch(() => []).then((found) => {
        if (current) setFiles({ key, files: found })
      })
    }
    if (!refreshOnly) {
      run()
      return () => { current = false }
    }
    const timer = setTimeout(run, REFRESH_SETTLE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [rpc, key, updatedAt, focusCount, refresh, gitRevision])
  return files?.key === key ? files.files : null
}

export type InspectorTab = 'changes' | 'branch' | 'pullRequest' | 'source' | 'plan' | 'todos' | 'rules' | 'wire' | 'squad' | 'helper' | 'delegation'

const TAB_LABEL: Record<InspectorTab, string> = localized(() => ({ changes: t('Inspector.changes'), branch: t('GitInspector.branches_1030'), pullRequest: t('PullRequest.tab'), source: t('SourceUpdates.tab'), plan: t('chatTools.plan'), todos: t('chatTools.toDos'), rules: t('CodingRules.inspectorTab'), wire: t('Inspector.rawData'), squad: t('ChatPlan.squad'), helper: t('HelperPanel.helper'), delegation: t('AgentProfiles.calls') }))
const TAB_ICON: Record<InspectorTab, () => ReactNode> = { changes: FileChangesIcon, branch: BranchIcon, pullRequest: MergeIcon, source: InboxIcon, plan: DocumentIcon, todos: CheckIcon, rules: RulesIcon, wire: CodeIcon, squad: SquadIcon, helper: SparkIcon, delegation: HandoffIcon }
export const GIT_TABS: readonly InspectorTab[] = ['changes', 'branch']

export function InspectorPanel({ label, pullRequestsOnGitLab = false, ratio, onRatioChange, tabs = GIT_TABS, tab, onTab, fileCount, todoCount = 0, ruleCount = 0, sourceCount = 0, sourceUnread = 0, helperAwaiting = false, onRefresh, onClose, maximized = false, owner, children }: {
  maximized?: boolean
  // The task's pull requests are GitLab's, so the tab says MR.
  pullRequestsOnGitLab?: boolean
  // Above the tabs, whose it is where that is not plain: a split's column.
  owner?: ReactNode
  label: string
  ratio: number
  onRatioChange: (ratio: number) => void
  tabs?: readonly InspectorTab[]
  tab: InspectorTab
  onTab: (tab: InspectorTab) => void
  fileCount: number
  // To-dos not done yet, counted on their tab.
  helperAwaiting?: boolean
  todoCount?: number
  ruleCount?: number
  sourceCount?: number
  sourceUnread?: number
  onRefresh: () => void
  onClose: () => void
  children: ReactNode
}) {
  return (
    <>
      {!maximized && <PanelSeparator panelName={t('ConversationView.inspector')} ratio={ratio} onRatioChange={onRatioChange} />}
      <aside
        className="side-panel inspector-panel"
        data-maximized={maximized || undefined}
        aria-label={label}
        style={{ flexBasis: maximized ? '100%' : `calc((100% - var(--side-panel-separator-size)) * ${ratio})` }}
      >
        {owner && <div className="inspector-owner">{owner}</div>}
        <header className="inspector-header">
          <div className="inspector-tabs" role="tablist" aria-label={t('ConversationView.inspector')}>
            {tabs.map((each) => {
              const Icon = TAB_ICON[each]
              const tabLabel = each === 'pullRequest' && pullRequestsOnGitLab ? t('PullRequest.tabMr') : TAB_LABEL[each]
              return (
                <button key={each} type="button" role="tab" aria-label={tabLabel} data-tooltip={tabLabel} aria-selected={tab === each} onClick={() => onTab(each)}>
                  <Icon />
                  <span className="inspector-tab-label">{tabLabel}</span>
                  {each === 'helper' && helperAwaiting && <span className="helper-attention-dot" role="img" aria-label={t('ConversationView.helperNeedsYourResponse')} />}{each === 'changes' && fileCount > 0 && <span className="count">{fileCount}</span>}
                  {each === 'todos' && todoCount > 0 && <span className="count">{todoCount}</span>}
                  {each === 'rules' && ruleCount > 0 && <span className="count">{ruleCount}</span>}
                  {each === 'source' && sourceCount > 0 && <span className="count">{sourceCount}</span>}
                  {each === 'source' && sourceUnread > 0 && <span className="source-updates-unread" role="img" aria-label={t('SourceUpdates.newComments', { count: sourceUnread })} />}
                </button>
              )
            })}
          </div>
          {tab !== 'helper' && tab !== 'delegation' && tab !== 'plan' && tab !== 'wire' && tab !== 'todos' && tab !== 'source' && (
            <button type="button" className="tool-button inspector-refresh" aria-label={t('BrowserPanel.reload')} data-tooltip={t('BrowserPanel.reload')} onClick={onRefresh}>
              <RefreshIcon />
            </button>
          )}
          <button type="button" className="tool-button" aria-label={t('ConversationView.collapseInspector')} data-tooltip={t('ChatPlan.collapse')} onClick={onClose}>
            <CloseIcon />
          </button>
        </header>
        <div className="inspector-body" role="tabpanel">
          {children}
        </div>
      </aside>
    </>
  )
}

// A row of the inspector: what it counts, the count as a pill, and anything else to say.
export function InspectorRow({ label, count, children }: { label: string; count?: string | number; children?: ReactNode }) {
  return (
    <div className="inspector-row">
      <span className="inspector-row-label">{label}</span>
      {count !== undefined && <span className="inspector-pill">{count}</span>}
      {children}
    </div>
  )
}

// The commits, folded behind a row with their count; at most 50 are read.
export function CommitList({ commits, label }: { commits: readonly Commit[]; label: string }) {
  const count = commits.length >= 50 ? '50+' : commits.length
  if (commits.length === 0) return <InspectorRow label={label} count={0} />
  return (
    <details className="inspector-fold inspector-commits">
      <summary className="inspector-row">
        <span className="chat-tool-chevron" aria-hidden="true"><ChevronRightIcon /></span>
        <span className="inspector-row-label">{label}</span>
        <span className="inspector-pill">{count}</span>
      </summary>
      <ul>
        {commits.map((commit) => (
          <li key={commit.sha}>
            <span className="mono">{commit.sha}</span> {commit.subject}
          </li>
        ))}
      </ul>
    </details>
  )
}

// The files changed, open under a row with how many and how much, which folds them away; `empty`
// reads when there are none.
export function ChangedFiles({ label, files, empty, onOpen }: { label: string; files: readonly ChangedFile[]; empty: string; onOpen: (file: string) => void }) {
  const view = usePreferences((p) => p.changedFilesView)
  if (files.length === 0) {
    return (
      <>
        <InspectorRow label={label} count={0} />
        <p className="inspector-row-empty">{empty}</p>
      </>
    )
  }
  const toggle = view === 'tree' ? t('Inspector.showAsList') : t('Inspector.showAsTree')
  return (
    <details className="inspector-fold" open>
      <summary className="inspector-row">
        <span className="chat-tool-chevron" aria-hidden="true"><ChevronRightIcon /></span>
        <span className="inspector-row-label">{label}</span>
        <span className="inspector-pill">{tr('Inspector.files', { value1: files.length })}</span>
        <LineCounts className="inspector-row-counts" {...changeLineTotals(files)} />
        <button
          type="button"
          className="tool-button inspector-row-action"
          aria-label={toggle}
          data-tooltip={toggle}
          onClick={(event) => {
            // Inside the summary: switch the view without folding the list.
            event.preventDefault()
            setPreference('changedFilesView', view === 'tree' ? 'list' : 'tree')
          }}
        >
          {view === 'tree' ? <ListIcon /> : <TreeIcon />}
        </button>
      </summary>
      {view === 'tree' ? <FileTree nodes={changedFileTree(files)} onOpen={onOpen} /> : <FileList files={files} onOpen={onOpen} />}
    </details>
  )
}

// Lines added and removed, in the colours the chat's change summary uses.
function LineCounts({ className, added, removed }: { className: string; added: number; removed: number }) {
  return (
    <span className={`${className} mono`}>
      <span className="chat-diff-added">+{added}</span> <span className="chat-diff-removed">−{removed}</span>
    </span>
  )
}

export function changeLineTotals(files: readonly ChangedFile[]): { added: number; removed: number } {
  const added = files.reduce((sum, file) => sum + (file.additions ?? 0), 0)
  const removed = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
  return { added, removed }
}

export function FileList({ files, onOpen }: { files: readonly ChangedFile[]; onOpen: (file: string) => void }) {
  return (
    <ul className="changed-files">
      {files.map((file) => <li key={file.path}><FileRow file={file} withFolder onOpen={onOpen} /></li>)}
    </ul>
  )
}

// The files under folders that fold, each named alone since its folder is above it.
function FileTree({ nodes, onOpen }: { nodes: readonly ChangedFileNode[]; onOpen: (file: string) => void }) {
  return (
    <ul className="changed-files">
      {nodes.map((node) => node.kind === 'file'
        ? <li key={node.file.path}><FileRow file={node.file} withFolder={false} onOpen={onOpen} /></li>
        : (
          <li key={node.path}>
            <details className="changed-folder" open>
              <summary title={node.path}>
                <span className="chat-tool-chevron" aria-hidden="true"><ChevronRightIcon /></span>
                <span className="changed-folder-name">{node.name}</span>
              </summary>
              <FileTree nodes={node.children} onOpen={onOpen} />
            </details>
          </li>
        ))}
    </ul>
  )
}

function FileRow({ file, withFolder, onOpen }: { file: ChangedFile; withFolder: boolean; onOpen: (file: string) => void }) {
  const slash = file.path.lastIndexOf('/')
  return (
    <button
      type="button"
      className="changed-file"
      data-kind={file.kind}
      title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
      onClick={() => onOpen(file.path)}
    >
      <span className="change-kind" data-kind={file.kind} aria-label={KIND[file.kind].text}>{KIND[file.kind].mark}</span>
      <span className="changed-file-name">
        {file.path.slice(slash + 1)}
        {withFolder && slash > 0 && <span className="muted"> {file.path.slice(0, slash)}</span>}
      </span>
      {file.additions === null || file.deletions === null
        ? <span className="changed-file-counts mono">{file.kind === 'untracked' ? t('Inspector.newFile') : t('Inspector.binary')}</span>
        : <LineCounts className="changed-file-counts" added={file.additions} removed={file.deletions} />}
    </button>
  )
}

const DIFF_LAYOUTS: readonly Preferences['diffLayout'][] = ['auto', 'unified', 'split']
const DIFF_LAYOUT_LABEL: Record<Preferences['diffLayout'], string> = localized(() => ({ auto: t('Inspector.diffLayoutAuto'), unified: t('Inspector.diffLayoutUnified'), split: t('Inspector.diffLayoutSplit') }))

// `load` is asked again whenever `loadKey` changes; a stale answer never replaces a newer one.
// commentKey names the diff for comments on its lines, where the inspector has a chat to send them
// to; it outlasts a reload, as loadKey does not.
// edit is the turn that changed the file, offered once git no longer has it changed.
export function FileDiffView({ file, loadKey, commentKey, load, onBack, edit, navigation }: {
  file: string
  loadKey: string
  commentKey?: string
  load: () => Promise<FileDiff>
  onBack: () => void
  edit?: ChatEdit | null
  navigation?: DiffFileNavigation | null
}) {
  const conversationId = useContext(DiffCommentConversation)
  const [result, setResult] = useState<{ key: string; diff: FileDiff | null; gone: boolean } | null>(null)
  useEffect(() => {
    let current = true
    void load().then(
      (diff) => current && setResult({ key: loadKey, diff, gone: false }),
      (error: unknown) => current && setResult({ key: loadKey, diff: null, gone: error instanceof RpcError && error.reason === 'file-not-changed' })
    )
    return () => {
      current = false
    }
  }, [loadKey])
  const shown = result?.key === loadKey ? result : null
  const box = useRef<HTMLDivElement>(null)
  const diffTarget = commentKey ?? file
  const previousTarget = useRef(diffTarget)
  useEffect(() => {
    if (previousTarget.current === diffTarget) return
    previousTarget.current = diffTarget
    const element = box.current
    if (!element) return
    const parent = element.parentElement
    if (parent?.classList.contains('inspector-body')) {
      parent.scrollTop = 0
      return
    }
    const details = element.closest('.git-details')
    if (details) {
      const delta = element.getBoundingClientRect().top - details.getBoundingClientRect().top
      if (delta < 0) details.scrollTop += delta
    }
  }, [diffTarget])
  const navigationRef = useRef(navigation)
  navigationRef.current = navigation
  const hasNavigation = Boolean(navigation && navigation.total > 1)
  useEffect(() => {
    if (!hasNavigation) return
    const onKeyDown = (event: KeyboardEvent) => {
      const current = navigationRef.current
      if (!current || current.total <= 1) return
      const step = isShortcut('previous-diff-file', event) ? current.onPrevious : isShortcut('next-diff-file', event) ? current.onNext : undefined
      if (step === undefined || modalOverlayOpen() || typingTarget(event.target, document.activeElement)
        || !ownsDiffNavigation(box.current, event.target, document.activeElement)) return
      event.preventDefault()
      event.stopPropagation()
      step?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hasNavigation])
  const previousHint = useShortcutHint('previous-diff-file', t('Inspector.previousFile'))
  const nextHint = useShortcutHint('next-diff-file', t('Inspector.nextFile'))
  const split = useSplitDiff(box)
  const layout = usePreferences((p) => p.diffLayout)
  return (
    <div className="file-diff" data-diff-nav={hasNavigation || undefined} ref={box}>
      <div className="file-diff-header">
        <button type="button" className="tool-button" aria-label={t('Inspector.backToFileList')} data-tooltip={t('Inspector.backToFileList')} onClick={onBack}>
          <ArrowLeftIcon />
        </button>
        <span className="mono file-diff-path" title={file}>{file}</span>
        <div className="file-diff-controls">
          {navigation && navigation.total > 1 && (
            <div className="file-diff-nav" role="group" aria-label={t('Inspector.fileNavigation')}>
              <button
                type="button"
                className="tool-button"
                aria-label={t('Inspector.previousFile')}
                data-tooltip={previousHint}
                data-tooltip-align="start"
                disabled={!navigation.onPrevious}
                onClick={() => navigation.onPrevious?.()}
              >
                <ArrowUpIcon />
              </button>
              <span className="file-diff-count" aria-live="polite">{navigation.index + 1} / {navigation.total}</span>
              <button
                type="button"
                className="tool-button"
                aria-label={t('Inspector.nextFile')}
                data-tooltip={nextHint}
                disabled={!navigation.onNext}
                onClick={() => navigation.onNext?.()}
              >
                <ArrowDownIcon />
              </button>
            </div>
          )}
          <div className="segmented diff-layout-toggle" role="radiogroup" aria-label={t('Inspector.diffLayout')}>
            {DIFF_LAYOUTS.map((value) => (
              <button key={value} type="button" role="radio" aria-checked={layout === value} title={value === 'auto' ? t('Inspector.diffLayoutAutoHint') : undefined} onClick={() => setPreference('diffLayout', value)}>
                {DIFF_LAYOUT_LABEL[value]}
              </button>
            ))}
          </div>
        </div>
      </div>
      {!shown ? (
        <p className="inspector-empty muted">{t('Inspector.loadingDiff')}</p>
      ) : !shown.diff ? (
        <div className="inspector-empty muted">
          <p>{shown.gone ? t('Inspector.thisFileIsNoLongerChangedItMay') : t('Inspector.failedToReadDiff')}</p>
          {shown.gone && edit && <button type="button" className="button" onClick={() => revealChatEdit(edit)}>{t('Inspector.viewThisTurnSEdits')}</button>}
        </div>
      ) : (
        <>
          {conversationId && commentKey
            ? <CommentableDiff patch={shown.diff.diff} path={file} conversationId={conversationId} diffKey={commentKey} split={split} />
            : <DiffLines patch={shown.diff.diff} path={file} split={split} />}
          {shown.diff.truncated && <p className="inspector-empty muted">{t('Inspector.diffTruncatedToTheFirst256kb')}</p>}
        </>
      )}
    </div>
  )
}
