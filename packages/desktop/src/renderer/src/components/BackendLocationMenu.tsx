import { useRef, useState } from 'react'
import type { BackendLocation } from '../../../shared/backend-location'
import { serverLabel } from '../backend-location-labels'
import { sameLocation, switchBackendLocation, useBackendLocation } from '../backend-location-state'
import { setSettingsOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { PickerItem } from './ChatPicker'
import { ContextMenu, type MenuPoint } from './ContextMenu'
import { backendLocationOptions, confirmSwitch, locationOfOption } from './BackendLocationSettings'
import { ChevronDownIcon, CloudIcon, LaptopIcon } from './icons'
import './backend-location-menu.css'

// The runtime location at the top of the main menu: the places the user already kept, one click
// away, instead of a trip through Settings every time. Choosing one goes through the same
// confirmation and restart as the settings row; this only shortens the way there.
export function BackendLocationMenu({ compact = false }: { compact?: boolean }) {
  const state = useBackendLocation((s) => s.state)
  const [at, setAt] = useState<MenuPoint | null>(null)
  const [menuWidth, setMenuWidth] = useState<number | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  if (!state || (!state.wsl && !state.ssh)) return null

  const choices = backendLocationOptions(state).flatMap((option) => {
    const location = locationOfOption(state, option.value)
    return location ? [{ option, location }] : []
  })
  // Staying on this machine with nowhere else kept: the menu would only list what is already on.
  if (state.chosen.kind === 'local' && choices.length <= 1) return null
  const label = state.chosen.kind === 'ssh'
    ? serverLabel(state, state.chosen.host)
    : state.chosen.kind === 'local' ? t('BackendLocation.local') : t('BackendLocation.wsl', { distro: state.chosen.distro })
  const open = () => {
    const box = button.current?.getBoundingClientRect()
    if (!box) return
    // As wide as the bar that opened it, so the two read as one column rather than a narrow card.
    setMenuWidth(compact ? null : box.width)
    setAt({ x: box.left, y: box.bottom + 4 })
  }
  const choose = async (location: BackendLocation) => {
    setAt(null)
    if (!await confirmSwitch(location, state)) return
    const outcome = await switchBackendLocation(location)
    if (outcome === 'refused') useCore.setState({ error: t('BackendLocation.switchFailed') })
    // A switch that did not land leaves the page where it was; the settings page says what went
    // wrong, so go there rather than leaving the problem out of sight.
    else if (outcome === 'failed') setSettingsOpen(true, 'backend-location')
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="inbox-entry backend-location-menu"
        data-compact={compact || undefined}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={`${t('BackendLocation.choose')}：${label}`}
        title={`${t('BackendLocation.choose')}：${label}`}
        onClick={() => (at ? setAt(null) : open())}
      >
        {state.chosen.kind === 'local' ? <LaptopIcon /> : <CloudIcon />}
        {!compact && (
          <>
            <span className="backend-location-menu-label">{label}</span>
            <ChevronDownIcon />
          </>
        )}
      </button>
      {!compact && <div className="backend-location-menu-divider" role="separator" />}
      {at && (
        <ContextMenu at={at} align="start" above={false} trigger={button.current} width={menuWidth ?? undefined} label={t('BackendLocation.choose')} onClose={() => setAt(null)}>
          <div className="backend-location-menu-head-title">{t('BackendLocation.choose')}</div>
          {choices.map(({ option, location }) => {
            const current = sameLocation(location, state.chosen)
            return (
              <PickerItem
                key={option.value}
                option={{ ...option, disabled: option.disabled || current }}
                checked={current}
                onSelect={() => void choose(location)}
              />
            )
          })}
          <div className="menu-separator" role="separator" />
          <button type="button" role="menuitem" className="menu-item" onClick={() => { setAt(null); setSettingsOpen(true, 'backend-location') }}>
            <span className="chat-picker-item-text">
              <span className="chat-picker-item-label">{t('BackendLocation.manageServers')}</span>
            </span>
          </button>
        </ContextMenu>
      )}
    </>
  )
}
