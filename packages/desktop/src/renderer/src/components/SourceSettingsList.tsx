import { useEffect, useId, useRef, useState } from 'react'
import { DEFAULT_INSTANCE, type SourceDescriptor } from '@antumi/protocol'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { inboxKey } from '../source-inboxes'
import { sourceOfSettingsSection } from '../source-settings-route'
import { ChevronDownIcon } from './icons'
import { SourceMark } from './SourceMark'
import { StatusDot, type RowStatus } from './RowStatus'
import { SettingsGroup } from './SettingsControls'
import { SourceSettingsSection } from './SourceSettingsSection'

// A source's state in a few words: set up, signed in, syncing, and whether its last sync failed.
export function sourceRowStatus(source: SourceDescriptor, syncFailed: boolean): RowStatus {
  const instance = source.instances.find((entry) => entry.instance === DEFAULT_INSTANCE)
  const settings = instance?.settings ?? {}
  const setUp = source.settings.every((field) => !field.required || (settings[field.key] ?? '') !== '')
  if (!instance || !setUp) return { text: t('SourceSettingsList.notSetUp'), level: 'muted' }
  const { credential } = instance
  if (!credential.configured) return { text: t('InstalledAgentsSettings.notSignedIn'), level: 'muted' }
  if (syncFailed) return { text: t('SourceSettingsList.syncFailed'), level: 'warning' }
  if (!instance.enabled) return { text: t('SourceSettingsList.notSyncing'), level: 'muted' }
  if (credential.source === 'env') return { text: t('SourceSettingsSection.signedInFromEnvironmentVariables'), level: 'ok' }
  return { text: credential.account ? t('SourceLoginDialog.signedIn', { value1: credential.account }) : t('SourceSettingsList.signedIn'), level: 'ok' }
}

function SourceRow({ source, open, mounted, target, onToggle }: { source: SourceDescriptor; open: boolean; mounted: boolean; target: boolean; onToggle: () => void }) {
  const bodyId = useId()
  const row = useRef<HTMLDivElement>(null)
  const syncFailed = useCore((s) => Boolean(s.inboxes[inboxKey({ provider: source.provider, instance: DEFAULT_INSTANCE })]?.problem))
  const status = sourceRowStatus(source, syncFailed)
  const instances = source.instances.length
  const label = t('SourceSettingsList.sourceSettings', { name: source.name })
  // Opened from a link or a search: the row is brought into view once, when the page opens on it.
  useEffect(() => { if (target) row.current?.scrollIntoView({ block: 'start' }) }, [])
  return (
    <div ref={row} className="agent-item source-item" data-open={open || undefined}>
      <div className="agent-item-main" onClick={(event) => { if (!(event.target instanceof Element) || !event.target.closest('button, a, input, label')) onToggle() }}>
        <span className="agent-row-icon" aria-hidden="true"><SourceMark provider={source.provider} /></span>
        <div className="agent-item-text">
          <div className="agent-row-head">
            <span className="settings-row-label">{source.name}</span>
          </div>
          <StatusDot status={status} meta={instances > 1 && <span className="source-item-instances">· {t('SourceSettingsList.instances', { count: instances })}</span>} />
        </div>
        <div className="agent-item-actions">
          <button
            type="button"
            className="icon-button agent-item-disclosure"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={label}
            title={label}
            onClick={onToggle}
          >
            <ChevronDownIcon />
          </button>
        </div>
      </div>
      {/* Mounted when first opened, then kept, so closing a row keeps what was typed in it. */}
      <div id={bodyId} className="agent-item-body" hidden={!open}>
        {mounted && <SourceSettingsSection source={source} />}
      </div>
    </div>
  )
}

// Every task source on one page, a row each that opens in place. selectedId is the page's own id,
// or a source's (settingsSectionOf) when a link or a search led here: that row starts open.
export function SourceSettingsList({ selectedId }: { selectedId: string }) {
  const sources = useCore((s) => s.sources) ?? []
  const target = sourceOfSettingsSection(selectedId)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(target ? [target] : []))
  const [mounted, setMounted] = useState<ReadonlySet<string>>(open)
  const toggle = (provider: string) => {
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(provider)) next.add(provider)
      return next
    })
    setMounted((current) => current.has(provider) ? current : new Set([...current, provider]))
  }
  return (
    <SettingsGroup>
      {sources.map((source) => (
        <SourceRow
          key={source.provider}
          source={source}
          open={open.has(source.provider)}
          mounted={mounted.has(source.provider)}
          target={source.provider === target}
          onToggle={() => toggle(source.provider)}
        />
      ))}
    </SettingsGroup>
  )
}
