import { useId, useRef, useState } from 'react'
import type { PetMetadata, PluginContribution, PluginInfo } from '@antumi/protocol'
import { setSettingsOpen as openSettings, useCore, usePluginPagesSupported, type perform } from '../core-store'
import { getLocale, t } from '../i18n'
import { pluginOrigin } from '../plugin-installed-view'
import { flagReason, installedStatus, statusText } from '../plugin-market-view'
import { pluginRunsLines } from '../plugin-events-view'
import { usePluginLooks } from '../plugin-looks'
import type { PluginPalette } from '../plugin-palettes'
import type { MarkdownThemeChoice } from '../markdown-theme-packs'
import { pluginDescription, pluginName } from '../plugin-name'
import { hasPluginSettings, pluginSettingsParts } from '../plugin-settings-form'
import { settingsSectionOf } from '../source-settings-route'
import { ContextMenu, MenuItem, MenuRadioItem, MenuSubmenu, type MenuPoint } from './ContextMenu'
import { MoreIcon } from './icons'
import { PluginIconMark } from './PluginIconMark'
import { PluginAccessDetails } from './PluginAccessList'
import { rollbackAfterReview, updateAfterReview } from './PluginAccessConfirm'
import { PluginSettingsDialog } from './PluginSettingsDialog'
import { Toggle } from './SettingsControls'

// A pet shows under the name the library has for it; a skill needs none (its folder is its name).
function contributionName(plugin: PluginInfo, pets: readonly PetMetadata[], looks: { themes: readonly MarkdownThemeChoice[]; palettes: readonly PluginPalette[] }): (item: PluginContribution) => string | undefined {
  return (item) => {
    if (item.kind === 'markdownTheme') return looks.themes.find((theme) => theme.plugin?.id === plugin.id && theme.id === item.name)?.name
    if (item.kind === 'palette') return looks.palettes.find((palette) => palette.plugin === plugin.id && palette.path === item.name)?.name
    if (item.kind !== 'pet') return undefined
    const pet = pets.find((each) => each.plugin?.id === plugin.id && each.plugin.path === item.name)
    return pet ? pet.name[getLocale() === 'en' ? 'en' : 'zh'] : undefined
  }
}

type Run = (action: Parameters<typeof perform>[0], message: string, at?: { pluginId: string }) => Promise<void>

// One installed plugin: name, who it is from, what it is, its marks and access on the left; the
// menu of what can be done to it and the enable switch on the right. A problem or a flagged
// reason stays on the row, never in the menu.
export function PluginInstalledRow({ plugin, pets, busy, updating, status, marketOn, accessOn, devMode, updatable, run }: {
  plugin: PluginInfo
  pets: readonly PetMetadata[]
  busy: boolean
  updating: boolean
  status: string | null
  marketOn: boolean
  accessOn: boolean
  devMode: boolean
  // The plugin can be updated from where it came (not a dev plugin, not a bundled one without a listing).
  updatable: boolean
  run: Run
}) {
  const ids = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<MenuPoint | null>(null)
  const [versions, setVersions] = useState(false)
  const [removing, setRemoving] = useState(false)
  // Neither is preselected: deleting a plugin's data is the user's call, so they must make it.
  const [data, setData] = useState<'keep' | 'delete' | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsServed = useCore((state) => state.rpc?.features.includes('plugin-settings') ?? false)
  const settingsParts = pluginSettingsParts(plugin, { settings: settingsServed, pages: usePluginPagesSupported() })
  // Nothing left to set (its only part a page, and the plugin turned off): the dialog goes.
  if (settingsOpen && !hasPluginSettings(settingsParts)) setSettingsOpen(false)
  const eventsOn = useCore((state) => state.rpc?.features.includes('plugin-events') ?? false)
  const looks = usePluginLooks((state) => state)
  // Its sources core lists (none while it is off), each opening its row under 任务来源.
  const sources = useCore((state) => state.sources)?.filter((source) => plugin.sources.some((own) => own.id === source.provider)) ?? []
  const asksAboutData = plugin.hasData === true
  const promptContextOn = useCore((state) => state.rpc?.features.includes('plugin-prompt-context') ?? false)
  const mentionsOn = useCore((state) => state.rpc?.features.includes('plugin-mentions') ?? false)
  const runs = pluginRunsLines(plugin, { events: eventsOn, promptContext: promptContextOn, mentions: mentionsOn })
  const at = { pluginId: plugin.id }
  const name = pluginName(plugin)
  const description = pluginDescription(plugin)
  const origin = pluginOrigin(plugin)
  const scan = marketOn ? installedStatus(plugin) : null
  const flag = flagReason(plugin)
  const lost = plugin.skipped?.length ?? 0
  const update = plugin.update?.availability === 'available' ? plugin.update : null
  const repository = plugin.origin.kind === 'github' ? plugin.origin.repository : null
  const closeMenu = () => { setMenu(null); setVersions(false) }
  const more = plugin.versions.length > 1 && !plugin.dev

  const marks = <>
    {scan && <span className="plugin-tag" data-scanned={scan.kind === 'scanned' ? '' : undefined}>{statusText(scan)}</span>}
    {plugin.code !== undefined && <span className="plugin-tag">{plugin.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode')}</span>}
    {plugin.enabled && plugin.problem && <span className="plugin-tag" data-warn>{t('PluginSettings.failedToStart')}</span>}
    {flag && <span className="plugin-tag" data-warn>{t('PluginMarket.flaggedMark')}</span>}
    {update && <span className="plugin-tag" data-update>{t('PluginSettings.updateMark', { version: update.latestVersion ?? '' })}</span>}
    {settingsParts.fields && plugin.settingsMissing && <button type="button" className="plugin-tag plugin-tag-button" data-warn aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>{t('PluginSettingsForm.missingMark')}</button>}
    {lost > 0 && <span className="plugin-tag" data-warn>{t('PluginAccess.skippedCount', { count: lost })}</span>}
  </>

  return <div className="plugin-row">
    <div className="plugin-row-main">
      <span className="plugin-mark"><PluginIconMark icon={plugin.icon} /></span>
      <div className="plugin-row-text">
        <div className="plugin-row-title">
          <span id={`${ids}-name`} className="settings-row-label">{name}</span>
          <span className="plugin-row-byline">
            v{plugin.version}
            {plugin.dev && <> · <span className="plugin-tag">{t('PluginDev.mark')}</span></>}
            {' · '}
            <span data-tooltip={origin.full}>{origin.text}</span>
          </span>
        </div>
        {description && <p className="settings-row-description plugin-row-description">{description}</p>}
        <PluginAccessDetails marks={marks} access={plugin.access ?? (plugin.code === false ? { antumi: [], network: [], files: [], processes: [] } : undefined)} contributions={plugin.contributions} skipped={plugin.skipped} summarize={accessOn} known={contributionName(plugin, pets, looks)} runs={runs} />
        {flag && <p className="update-error" role="status">{t('PluginMarket.flagged', { reason: flag })}</p>}
        {plugin.update?.error && <p className="update-error" role="status">{t('Updates.checkFailed')} · {plugin.update.error}</p>}
        {plugin.problem && <p className="settings-status" role="status">{plugin.problem}</p>}
        {eventsOn && plugin.eventsPaused && <div className="plugin-paused" role="status">
          <span className="update-error">{t('PluginEvents.paused', { error: plugin.eventsPaused.error })}</span>
          <button type="button" className="button" disabled={busy} onClick={() => void run((connection) => connection.call('plugins.resumeEvents', { id: plugin.id }), t('PluginEvents.resumed'), at)}>{t('PluginEvents.resume')}</button>
        </div>}
        {promptContextOn && plugin.promptContextPaused && <div className="plugin-paused" role="status">
          <span className="update-error">{t('PluginPromptContext.paused', { error: plugin.promptContextPaused.error })}</span>
          <button type="button" className="button" disabled={busy} onClick={() => void run((connection) => connection.call('plugins.resumePromptContext', { id: plugin.id }), t('PluginPromptContext.resumed'), at)}>{t('PluginEvents.resume')}</button>
        </div>}
        {updating && <p className="plugin-updating" role="status"><span className="chat-spinner" aria-hidden="true" />{t('PluginSettings.checkingAndUpdating')}</p>}
        {status && <p className="settings-status plugin-update-status" role="status" data-ok>{status}</p>}
        {removing && <div className="plugin-row-confirm">
          {asksAboutData && <fieldset className="plugin-data-choice">
            <legend>{t('PluginUninstall.dataQuestion')}</legend>
            <label><input type="radio" name={`${ids}-data`} checked={data === 'keep'} disabled={busy} onChange={() => setData('keep')} />{t('PluginUninstall.keep')}<span className="plugin-data-hint">{t('PluginUninstall.keepHint')}</span></label>
            <label><input type="radio" name={`${ids}-data`} checked={data === 'delete'} disabled={busy} onChange={() => setData('delete')} />{t('PluginUninstall.delete')}<span className="plugin-data-hint">{t('PluginUninstall.deleteHint')}</span></label>
          </fieldset>}
          <div className="plugin-actions">
            {plugin.sources.length > 0 && <span className="settings-note">{t('PluginSettings.sourceSettingsCredentialsAndImportedTasksAreKept')}</span>}
            <button className="button" disabled={busy || (asksAboutData && data === null)} onClick={() => { void run((connection) => connection.call('plugins.uninstall', { id: plugin.id, ...(asksAboutData && data ? { deleteData: data === 'delete' } : {}) }), plugin.dev ? t('PluginDev.removed') : t('PluginSettings.pluginUninstalled')); setRemoving(false) }}>{t('PluginSettings.confirmUninstall')}</button>
            <button className="button ghost" disabled={busy} onClick={() => setRemoving(false)}>{t('ChatCommandSettings.cancel')}</button>
          </div>
        </div>}
      </div>
      <div className="plugin-row-controls">
        <button type="button" className="icon-button" ref={trigger} disabled={busy} aria-label={t('PluginSettings.moreActions', { name })} aria-haspopup="menu" aria-expanded={menu !== null} onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          setMenu(menu ? null : { x: box.right, y: box.bottom + 4 })
        }}><MoreIcon /></button>
        {menu && <ContextMenu at={menu} align="end" trigger={trigger.current} label={t('PluginSettings.moreActions', { name })} onClose={closeMenu}>
          {hasPluginSettings(settingsParts) && <MenuItem label={t('PluginSettingsForm.menu')} onSelect={() => { closeMenu(); setSettingsOpen(true) }} />}
          {sources.map((source) => <MenuItem key={source.provider} label={sources.length > 1 ? t('PluginSettings.sourceSettingsOf', { name: source.name }) : t('PluginSettings.sourceSettings')} onSelect={() => { closeMenu(); openSettings(true, settingsSectionOf(source.provider)) }} />)}
          {updatable && <MenuItem label={update ? t('PluginSettings.updateTo', { version: update.latestVersion ?? '' }) : t('PluginSettings.checkAndUpdate')} onSelect={() => { closeMenu(); void run((connection) => updateAfterReview(connection, plugin), t('PluginSettings.checkedAndAppliedAvailableUpdates'), at) }} />}
          {plugin.problem && !plugin.dev && <MenuItem label={t('PluginSettings.retryLoading')} onSelect={() => { closeMenu(); void run((connection) => connection.call('plugins.setEnabled', { id: plugin.id, enabled: true }), t('PluginSettings.pluginReloaded'), at) }} />}
          {plugin.dev && devMode && <MenuItem label={t('PluginDev.reload')} onSelect={() => { closeMenu(); void run((connection) => connection.call('plugins.reloadDev', { id: plugin.id }), t('PluginDev.reloaded'), at) }} />}
          {more && <MenuSubmenu label={t('PluginSettings.switchVersion')} value={plugin.version} open={versions} onOpen={() => setVersions(true)} onClose={() => setVersions(false)}>
            {plugin.versions.map((version) => <MenuRadioItem key={version} label={`v${version}`} checked={version === plugin.version} onSelect={() => {
              closeMenu()
              if (version !== plugin.version) void run((connection) => rollbackAfterReview(connection, plugin, version), t('PluginSettings.pluginVersionSwitched'), at)
            }} />)}
          </MenuSubmenu>}
          {repository && <MenuItem label={t('PluginSettings.openRepository')} onSelect={() => { closeMenu(); window.open(`https://github.com/${repository}`, '_blank', 'noreferrer') }} />}
          <MenuItem danger label={plugin.dev ? t('PluginDev.remove') : t('PluginSettings.uninstall')} onSelect={() => { closeMenu(); setData(null); setRemoving(true) }} />
        </ContextMenu>}
        <Toggle labelId={`${ids}-name`} checked={plugin.enabled} disabled={busy} onChange={(enabled) => { void run((connection) => connection.call('plugins.setEnabled', { id: plugin.id, enabled }), enabled ? t('PluginSettings.pluginEnabled') : t('PluginSettings.pluginDisabled'), at) }} />
      </div>
    </div>
    {settingsOpen && <PluginSettingsDialog plugin={plugin} parts={settingsParts} onClose={() => setSettingsOpen(false)} />}
  </div>
}
