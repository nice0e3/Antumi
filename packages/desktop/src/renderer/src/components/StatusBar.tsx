import { localized, t, tr, useLocale } from '../i18n'
import { useEffect, useId, useRef, useState } from 'react'
import { openGuide, setAwakeMode, setSchedulesOpen, setSettingsOpen, setWorktreesOpen, toggleBrowserPanel, toggleGitPanel, toggleFilesPanel, togglePluginPanel, togglePortsPanel, toggleTerminalPanel, useAwakeSupported, useFilesScope, useBrowserSupported, useCore, useSchedulesOpen, useSchedulesSupported, useWorktreesSupported, type ConnectionState } from '../core-store'
import { ALL_TABS, useBrowserTabs } from '../browser-state'
import { formatBytes, worktreeRows, worktreeSummary } from '../worktree-groups'
import { useWorktrees } from '../worktree-store'
import { useShortcutLabel } from '../keyboard-shortcuts'
import { usePanelShortcut } from '../panel-shortcuts'
import { useCompactToolbar } from '../toolbar-layout'
import { BoltIcon, BookIcon, BugIcon, WorktreeIcon, ChatIcon, CheckIcon, ClockIcon, CloseIcon, CoffeeIcon, DanmakuIcon, FilesIcon, GearIcon, GitIcon, GlobeIcon, HelpIcon, MegaphoneIcon, PortsIcon, PulseIcon, TerminalIcon } from './icons'
import { pluginOwnerName } from '../plugin-owner-name'
import { PLUGIN_VIEWS_FEATURE, pluginViewEntries, viewMark } from '../plugin-view-surfaces'
import { pluginPanelKind } from '../utility-panel-order'
import { setPreference, usePreferences } from '../preferences'
import { usePorts } from '../port-state'
import { UsageBar } from './UsageBar'
import { ProviderQuotaAlert } from './ProviderQuotaAlert'
import { useFolderChanges } from './ConversationInspector'
import { openRuns } from '../schedules'
import { Popover } from './Popover'
import { UpdatesButton } from './UpdatesButton'
import { openSetup } from '../setup-controller'
import { ContextMenu, MenuItem, type MenuPoint } from './ContextMenu'
import { useOccludesBrowser } from '../browser-occlusion'
import wechatGroup from '../assets/wechat-group.png'
import { useSupportIssueUrl } from './ContactAuthor'
import { SponsorDialog } from './SponsorDialog'
import type { SshStartupProgress } from '../../../shared/backend-location'
import { watchSshStartup } from '../desktop-bridge'
import { SshConnectionStatus } from './SshConnectionStatus'

type ConnectionIssue = Exclude<ConnectionState, 'connected'>

const CONNECTION_LABEL: Record<ConnectionIssue, string> = localized(() => ({
  connecting: t('SettingsPage.connecting'),
  'waiting-for-core': t('SettingsPage.waitingForCoreToStart')
}))

const CONNECTION_HINT: Record<ConnectionIssue, string> = localized(() => ({
  connecting: t('StatusBar.connectingToAntumiCoreReconnectsAutomaticallyAfterDisconnection'),
  'waiting-for-core': t('StatusBar.noRunningAntumiCoreFoundStartPnpmDev')
}))

// Only interruptions need a status-bar indicator; healthy is the default.
function ConnectionStatus() {
  const connection = useCore((s) => s.connection)
  const failure = useCore((s) => s.connectionError)
  const [ssh, setSsh] = useState<SshStartupProgress | null>(null)
  const [connectedAttempt, setConnectedAttempt] = useState<number | null>(null)
  const attempt = ssh?.steps[0].at ?? null
  useEffect(() => watchSshStartup(setSsh), [])
  useEffect(() => {
    if (connection === 'connected') setConnectedAttempt(attempt)
  }, [attempt, connection])
  if (ssh && (connection !== 'connected' || ssh.failure?.fellBack)) {
    return <SshConnectionStatus progress={ssh} reconnecting={!ssh.failure?.fellBack && attempt === connectedAttempt} rpcError={failure} />
  }
  if (connection === 'connected') return null
  const hint = failure && connection === 'connecting' ? `${CONNECTION_HINT[connection]}\n${t('StatusBar.lastConnectionFailure', { value1: failure })}` : CONNECTION_HINT[connection]
  return (
    <span
      className="connection"
      data-state={connection}
      role="status"
      title={hint}
      aria-label={hint}
    >
      <span className="connection-dot" aria-hidden="true" />
      <span>{CONNECTION_LABEL[connection]}</span>
    </span>
  )
}

function SettingsButton() {
  const shortcut = useShortcutLabel('open-settings')
  const open = useCore((s) => s.settingsOpen)
  return (
    <button
      type="button"
      className="tool-button statusbar-settings"
      aria-label={t('StatusBar.settings')}
      aria-pressed={open}
      data-tooltip={[t('StatusBar.settings'), shortcut].filter(Boolean).join(' · ')}
      data-tooltip-side="top"
      onClick={() => setSettingsOpen(!open)}
    >
      <GearIcon />
    </button>
  )
}

function HelpButton() {
  const trigger = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<MenuPoint | null>(null)
  const select = (action: () => void) => { setAt(null); action() }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="tool-button statusbar-help"
        aria-label={t('StatusBar.help')}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        data-tooltip={t('StatusBar.help')}
        data-tooltip-side="top"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          setAt(at ? null : { x: box.left, y: box.top })
        }}
      >
        <HelpIcon />
      </button>
      {at && <ContextMenu at={at} above trigger={trigger.current} label={t('StatusBar.help')} onClose={() => setAt(null)}>
        <MenuItem icon={<BookIcon />} label={t('GuideView.guide')} onSelect={() => select(openGuide)} />
        <MenuItem icon={<PulseIcon />} label={t('SetupGuide.title')} onSelect={() => select(openSetup)} />
        <MenuItem icon={<BoltIcon />} label={t('KeyboardShortcuts.title')} onSelect={() => select(() => setSettingsOpen(true, 'keyboard-shortcuts'))} />
        <div className="menu-separator" role="separator" />
        {/* The icon its Settings section shows. */}
        <MenuItem icon={<MegaphoneIcon />} label={t('SupportSettings.title')} onSelect={() => select(() => setSettingsOpen(true, 'support'))} />
      </ContextMenu>}
    </>
  )
}

function WechatGroupDialog({ onClose }: { onClose: () => void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <dialog ref={dialog} className="modal feedback-community-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); onClose() }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="modal-body">
      <header className="modal-header"><h2 id={titleId}>{t('StatusBar.joinCommunity')}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={onClose}><CloseIcon /></button></header>
      <p id={descriptionId} className="feedback-community-description">{t('StatusBar.scanCommunityQr')}</p>
      <img className="feedback-community-qr" src={wechatGroup} alt={t('StatusBar.communityQr')} />
    </div>
  </dialog>
}

function SupportButton() {
  const issueUrl = useSupportIssueUrl()
  const trigger = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<MenuPoint | null>(null)
  const [communityOpen, setCommunityOpen] = useState(false)
  const [sponsorOpen, setSponsorOpen] = useState(false)
  const closeMenu = () => setAt(null)
  return (
    <>
      <span className="statusbar-divider" aria-hidden="true" />
      <button
        ref={trigger}
        type="button"
        className="tool-button statusbar-feedback"
        aria-label={t('SupportSettings.title')}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        data-tooltip={t('StatusBar.feedbackTooltip')}
        data-tooltip-side="top-end"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          setAt(at ? null : { x: box.right, y: box.top })
        }}
      >
        <MegaphoneIcon />
        <span className="statusbar-label">{t('SupportSettings.title')}</span>
      </button>
      {at && <ContextMenu at={at} align="end" above trigger={trigger.current} label={t('SupportSettings.title')} onClose={closeMenu}>
        <MenuItem icon={<ChatIcon />} label={t('StatusBar.joinCommunity')} onSelect={() => { closeMenu(); setCommunityOpen(true) }} />
        <a className="menu-item feedback-issue-link" role="menuitem" href={issueUrl} target="_blank" rel="noreferrer" onClick={closeMenu}>
          <span className="menu-item-icon"><BugIcon /></span><span className="menu-item-title">{t('StatusBar.submitGitHubIssue')}</span>
        </a>
        <MenuItem icon={<CoffeeIcon />} label={t('SupportSettings.sponsor')} onSelect={() => { closeMenu(); setSponsorOpen(true) }} />
      </ContextMenu>}
      {communityOpen && <WechatGroupDialog onClose={() => setCommunityOpen(false)} />}
      {sponsorOpen && <SponsorDialog onClose={() => setSponsorOpen(false)} />}
    </>
  )
}

// The browser panel, on a core that hosts one; keep the latest known tab count visible while the
// panel is closed, as terminals do.
function BrowserButton({ side }: { side?: TooltipSide }) {
  const shortcut = usePanelShortcut('toggle-browser')
  const supported = useBrowserSupported()
  const open = useCore((s) => s.browserPanelOpen || s.panelWindows.includes('browser'))
  const count = useBrowserTabs((s) => s[ALL_TABS]?.tabs.length ?? 0)
  if (!supported) return null
  return (
    <button
      type="button"
      className="tool-button utility-panel-button"
      aria-label={t('BrowserSidePanel.browser')}
      aria-pressed={open}
      data-active={count > 0}
      data-tooltip={[open ? t('BrowserSidePanel.hideBrowser') : t('BrowserSidePanel.browser'), shortcut].filter(Boolean).join(' ')}
      data-tooltip-side={side}
      onClick={toggleBrowserPanel}
    >
      <GlobeIcon />
      <span className="statusbar-label">{t('BrowserSidePanel.browser')}</span>
      {count > 0 && <span className="count">{count}</span>}
    </button>
  )
}

// A turn records many messages, each touching the conversation: counting waits for them to settle.
const CHANGES_SETTLE_MS = 2000

// The files the conversation the panel follows has changed and not committed, as its inspector
// lists them; 0 without one. What the panel is most often opened to look at.
function useUncommittedFiles(): number {
  const conversationId = useFilesScope()?.conversationId ?? null
  const updatedAt = useCore((s) => conversationId ? s.conversations[conversationId]?.updatedAt ?? 0 : 0)
  const [settled, setSettled] = useState(updatedAt)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(updatedAt), CHANGES_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [updatedAt])
  const changes = useFolderChanges(conversationId, settled, 0)
  return changes?.reduce((sum, folder) => sum + folder.files.length, 0) ?? 0
}

function FilesButton({ side }: { side?: TooltipSide }) {
  const shortcut = usePanelShortcut('toggle-files')
  const open = useCore((s) => s.filesPanelOpen || s.panelWindows.includes('files'))
  const count = useUncommittedFiles()
  return (
    <button
      type="button"
      className="tool-button utility-panel-button statusbar-files"
      aria-label={count > 0 ? t('StatusBar.filesWithUncommitted', { count }) : t('FilesPanel.files')}
      aria-pressed={open}
      data-active={open || count > 0}
      data-tooltip={[open ? t('FilesPanel.hideFiles') : t('FilesPanel.files'), count > 0 && `· ${t('StatusBar.uncommittedFiles', { count })}`, shortcut].filter(Boolean).join(' ')}
      data-tooltip-side={side}
      onClick={toggleFilesPanel}
    >
      <FilesIcon />
      <span className="statusbar-label">{t('FilesPanel.files')}</span>
      {count > 0 && <span className="count">{count}</span>}
    </button>
  )
}

// Git shares the dock and separate windows with the other tools.
function GitButton({ side }: { side?: TooltipSide }) {
  const shortcut = useShortcutLabel('toggle-git')
  const supported = useCore((s) => s.rpc?.features.includes('git-projects') ?? false)
  const open = useCore((s) => s.gitPanelOpen || s.panelWindows.includes('git'))
  if (!supported) return null
  return (
    <button
      type="button"
      className="tool-button utility-panel-button statusbar-git"
      aria-label="Git"
      aria-pressed={open}
      data-active={open}
      data-tooltip={[open ? t('GitPage.close') : 'Git', shortcut].filter(Boolean).join(' ')}
      data-tooltip-side={side}
      onClick={toggleGitPanel}
    >
      <GitIcon />
      <span className="statusbar-label">Git</span>
    </button>
  )
}

function TerminalButton({ side }: { side?: TooltipSide }) {
  const shortcut = usePanelShortcut('toggle-terminal')
  const open = useCore((s) => s.terminalPanelOpen || s.panelWindows.includes('terminal'))
  const count = useCore((s) => s.terminals.length)
  const running = useCore((s) => s.terminals.some((terminal) => !terminal.exited))
  return (
    <button
      type="button"
      className="tool-button utility-panel-button"
      aria-label={t('SettingsPage.terminal')}
      aria-pressed={open}
      data-active={running}
      data-tooltip={[open ? t('TerminalPanel.hideTerminal') : t('SettingsPage.terminal'), shortcut].filter(Boolean).join(' ')}
      data-tooltip-side={side}
      onClick={() => void toggleTerminalPanel()}
    >
      <TerminalIcon />
      <span className="statusbar-label">{t('SettingsPage.terminal')}</span>
      {count > 0 && <span className="count">{count}</span>}
    </button>
  )
}

function PortsButton({ side }: { side?: TooltipSide }) {
  const supported = useCore((s) => s.rpc?.features.includes('ports') ?? false)
  const open = useCore((s) => s.portsPanelOpen)
  const count = usePorts((s) => s.list.ports.length)
  if (!supported) return null
  return (
    <button
      type="button"
      className="tool-button utility-panel-button statusbar-ports"
      aria-label={t('PortsPanel.ports')}
      aria-pressed={open}
      data-active={count > 0}
      data-tooltip={open ? t('PortsPanel.hidePorts') : t('StatusBar.manageDevelopmentServicePorts')}
      data-tooltip-side={side}
      onClick={togglePortsPanel}
    >
      <PortsIcon />
      <span className="statusbar-label">{t('PortsPanel.ports')}</span>
      {count > 0 && <span className="count">{count}</span>}
    </button>
  )
}

// One switch per panel a plugin's view declares, after the built-in ones.
function PluginPanelButtons({ side }: { side?: TooltipSide }) {
  const supported = useCore((s) => s.rpc?.features.includes(PLUGIN_VIEWS_FEATURE) ?? false)
  const plugins = useCore((s) => s.plugins)
  const order = useCore((s) => s.utilityPanelOrder)
  const locale = useLocale((s) => s.locale)
  if (!supported) return null
  return <>{pluginViewEntries(plugins, 'panel', locale).map((entry) => {
    const open = order.includes(pluginPanelKind(entry.plugin, entry.view.id))
    const owner = pluginOwnerName(plugins, entry.plugin)
    return <button
      key={`${entry.plugin}/${entry.view.id}`}
      type="button"
      className="tool-button utility-panel-button statusbar-plugin-panel"
      aria-label={t('PluginView.panelOf', { title: entry.title, name: owner })}
      aria-pressed={open}
      data-tooltip={`${open ? t('PluginView.hidePanel', { title: entry.title }) : entry.title} · ${owner}`}
      data-tooltip-side={side}
      onClick={() => togglePluginPanel(entry.plugin, entry.view.id)}
    >
      <span className="statusbar-plugin-mark" aria-hidden="true">{viewMark(entry.title)}</span>
      <span className="statusbar-label">{entry.title}</span>
    </button>
  })}</>
}

// Over the status bar a tooltip opens upward; elsewhere, below.
type TooltipSide = 'top-end' | undefined

// The dock's panels, one switch each. Beside the menu collapsed to icons they sit in the title bar
// instead, under it rather than over the status bar.
export function UtilityPanelButtons({ side }: { side?: TooltipSide }) {
  return (
    <>
      <FilesButton side={side} />
      <GitButton side={side} />
      <BrowserButton side={side} />
      <TerminalButton side={side} />
      <PortsButton side={side} />
      <PluginPanelButtons side={side} />
    </>
  )
}

const AWAKE_LABEL = localized(() => ({ on: t('SettingsPage.always'), auto: t('SettingsPage.whileAgentsWorkOrSchedulesArePending'), off: t('BackdropPicker.close') } as const))

function AwakeButton() {
  const supported = useAwakeSupported()
  const status = useCore((s) => s.awake)
  const [open, setOpen] = useState(false)
  if (!supported || !status) return null
  const reasons = [
    status.workingAgents > 0 && t('StatusBar.agentsWorking', { value1: status.workingAgents }),
    (status.scheduledRuns ?? 0) > 0 && t('StatusBar.schedulesPending', { value1: status.scheduledRuns })
  ].filter(Boolean).join('，')
  // Lit while there is work the computer should stay up for, even with keeping awake off; the dot
  // says whether it actually is.
  const busy = status.active || status.workingAgents + (status.scheduledRuns ?? 0) > 0
  const detail = status.problem ?? (status.active ? t('StatusBar.keepingAwake', { value1: reasons ? ` · ${reasons}` : '' }) : t('StatusBar.keepAwake', { value1: AWAKE_LABEL[status.mode] }))
  return (
    <span className="menu-anchor statusbar-awake-anchor">
      <button
        type="button"
        className="tool-button statusbar-awake"
        aria-label={detail}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-active={busy}
        data-tooltip={detail}
        data-tooltip-side="top-end"
        onClick={() => setOpen((value) => !value)}
      >
        <CoffeeIcon />
        {status.active && <span className="awake-dot" aria-hidden="true" />}
      </button>
      {open && (
        <Popover label={t('SettingsPage.keepComputerAwake')} onClose={() => setOpen(false)}>
          <div className="menu-label">{t('SettingsPage.keepComputerAwake')}</div>
          {(['on', 'auto', 'off'] as const).map((mode) => (
            <button key={mode} type="button" className="menu-item" onClick={() => { void setAwakeMode(mode); setOpen(false) }}>
              <span>{AWAKE_LABEL[mode]}</span>
              <span className="menu-check">{status.mode === mode && <CheckIcon />}</span>
            </button>
          ))}
          {status.problem && <div className="menu-note">{status.problem}</div>}
        </Popover>
      )}
    </span>
  )
}

// How many worktrees Antumi has laid out and what they take, and how many could go: they are never
// removed of Antumi's own accord, so this is where the user sees them pile up.
function WorktreeButton() {
  const supported = useWorktreesSupported()
  const list = useWorktrees((s) => s.list)
  const tasks = useCore((s) => s.tasks)
  const open = useCore((s) => s.worktreesOpen)
  if (!supported || !list || list.length === 0) return null
  const { count, bytes, cleanable } = worktreeSummary(worktreeRows(list, tasks))
  return (
    <button
      type="button"
      className="tool-button statusbar-worktrees"
      aria-label={t('StatusBar.worktrees', { count, value2: bytes > 0 ? ` · ${formatBytes(bytes)}` : '' })}
      aria-pressed={open}
      data-tooltip={t('StatusBar.manageAntumiWorktrees')}
      data-tooltip-side="top-end"
      onClick={() => setWorktreesOpen(!open)}
    >
      <WorktreeIcon />
      <span className="statusbar-label">{tr('StatusBar.worktrees', { count: count, value2: bytes > 0 ? ` · ${formatBytes(bytes)}` : '' })}</span>
      {cleanable > 0 && <span className="statusbar-label statusbar-worktrees-cleanable">{tr('StatusBar.cleanable', { cleanable: cleanable })}</span>}
    </button>
  )
}

// What is scheduled to start later, and whether any of it failed: the way to the page that manages
// them. Shown while there is anything to show there.
function ScheduleButton() {
  const supported = useSchedulesSupported()
  // A routine's runs are the routine's, shown on its own page.
  const runs = useCore((s) => s.schedules).filter((run) => run.target.kind !== 'routine')
  const open = useSchedulesOpen()
  if (!supported || (runs.length === 0 && !open)) return null
  const waiting = openRuns(runs).length
  const failed = runs.filter((run) => run.status === 'failed').length
  return (
    <button
      type="button"
      className="tool-button statusbar-schedules"
      aria-label={t('StatusBar.manageScheduledTasksAndConversations')}
      aria-pressed={open}
      data-tooltip={t('StatusBar.manageScheduledTasksAndConversations')}
      data-tooltip-side="top-end"
      onClick={() => setSchedulesOpen(!open)}
    >
      <ClockIcon />
      <span className="statusbar-label">{waiting > 0 ? t('StatusBar.schedules', { waiting: waiting }) : t('OverviewView.schedules')}</span>
      {failed > 0 && <span className="statusbar-label statusbar-schedules-failed">{tr('StatusBar.failedToStart', { failed: failed })}</span>}
    </button>
  )
}

function DanmakuButton() {
  const danmaku = usePreferences((s) => s.danmaku)
  const [open, setOpen] = useState(false)
  const patch = (next: Partial<typeof danmaku>) => setPreference('danmaku', { ...usePreferences.getState().danmaku, ...next })
  const tooltip = danmaku.enabled
    ? (danmaku.paused ? t('Danmaku.statusPaused') : `${t('Danmaku.title')} · ${danmaku.tone === 'roast' ? t('Danmaku.toneRoast') : danmaku.tone === 'encourage' ? t('Danmaku.toneEncourage') : t('Danmaku.toneCustom')}`)
    : t('Danmaku.statusTooltip')
  return (
    <span className="menu-anchor statusbar-danmaku-anchor">
      <button
        type="button"
        className="tool-button statusbar-awake"
        aria-label={tooltip}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-active={danmaku.enabled && !danmaku.paused}
        data-tooltip={tooltip}
        data-tooltip-side="top-end"
        onClick={() => setOpen((value) => !value)}
      >
        <DanmakuIcon />
        {danmaku.enabled && !danmaku.paused && <span className="awake-dot" aria-hidden="true" />}
      </button>
      {open && (
        <Popover label={t('Danmaku.title')} onClose={() => setOpen(false)}>
          <div className="menu-label">{t('Danmaku.title')}</div>
          <button type="button" className="menu-item" onClick={() => { patch({ enabled: !danmaku.enabled, paused: false }); setOpen(false) }}>
            <span>{t('Danmaku.enable')}</span>
            <span className="menu-check">{danmaku.enabled && <CheckIcon />}</span>
          </button>
          {danmaku.enabled && (
            <button type="button" className="menu-item" onClick={() => { patch({ paused: !danmaku.paused }); setOpen(false) }}>
              <span>{danmaku.paused ? t('Danmaku.resume') : t('Danmaku.pause')}</span>
            </button>
          )}
          <div className="menu-separator" role="separator" />
          {([
            ['roast', t('Danmaku.toneRoast')],
            ['encourage', t('Danmaku.toneEncourage')],
            ['custom', t('Danmaku.toneCustom')]
          ] as const).map(([tone, label]) => (
            <button key={tone} type="button" className="menu-item" onClick={() => { patch({ tone, enabled: true, paused: false }); setOpen(false) }}>
              <span>{label}</span>
              <span className="menu-check">{danmaku.tone === tone && <CheckIcon />}</span>
            </button>
          ))}
          <div className="menu-separator" role="separator" />
          {([
            ['current', t('Danmaku.scopeCurrent')],
            ['global', t('Danmaku.scopeGlobal')]
          ] as const).map(([scope, label]) => (
            <button key={scope} type="button" className="menu-item" onClick={() => { patch({ scope }); setOpen(false) }}>
              <span>{label}</span>
              <span className="menu-check">{danmaku.scope === scope && <CheckIcon />}</span>
            </button>
          ))}
          <div className="menu-separator" role="separator" />
          <button type="button" className="menu-item" onClick={() => { setOpen(false); setSettingsOpen(true, 'danmaku') }}>
            <span>{t('Danmaku.openSettings')}</span>
          </button>
        </Popover>
      )}
    </span>
  )
}

export function StatusBar({ panelsInTitleBar }: { panelsInTitleBar: boolean }) {
  const bar = useCompactToolbar()
  return (
    <footer ref={bar} className="statusbar">
      <SettingsButton />
      <HelpButton />
      <ConnectionStatus />
      <UpdatesButton />
      <UsageBar />
      <ProviderQuotaAlert />
      <ScheduleButton />
      <WorktreeButton />
      {!panelsInTitleBar && <UtilityPanelButtons side="top-end" />}
      <DanmakuButton />
      <AwakeButton />
      <SupportButton />
    </footer>
  )
}
