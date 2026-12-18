import type { ReactElement } from 'react'
import { useBackendLocation } from '../backend-location-state'
import { useReducedMotion } from '../reduced-motion'
import { t } from '../i18n'
import { PetSprite } from './PetSprite'
import './backend-location-overlay.css'

// Covers the page while the backend it shows moves elsewhere: the old one still answers
// underneath, but what it draws is about to be another place's, so the switch reads as immediate
// rather than as a page that stays usable until the new backend is ready. Only the Harmony shell
// moves the backend live; the desktop relaunches the app, so its page never outlives the switch.
// The scene — 软陶 on a swing strung from a bar between two trees, swinging toward the viewer and
// back — is the wait; under it, only the wait is named.

export function BackendLocationOverlay(): ReactElement | null {
  const switchingTo = useBackendLocation((s) => s.switchingTo)
  const reduced = useReducedMotion()
  if (switchingTo === null || window.antumi?.platform !== 'ohos') return null
  return (
    <div className="backend-location-overlay" role="status" aria-label={t('BackendLocation.switchingOverlay')}>
      <div className="backend-location-overlay-body">
        <div className="backend-location-overlay-scene" aria-hidden="true">
          <span className="backend-location-overlay-branch" />
          <span className="backend-location-overlay-tree backend-location-overlay-tree-left">
            <span className="backend-location-overlay-crown" />
            <span className="backend-location-overlay-canopy" />
            <span className="backend-location-overlay-trunk" />
          </span>
          <span className="backend-location-overlay-tree backend-location-overlay-tree-right">
            <span className="backend-location-overlay-crown" />
            <span className="backend-location-overlay-canopy" />
            <span className="backend-location-overlay-trunk" />
          </span>
          <span className="backend-location-overlay-ground" />
          <span className="backend-location-overlay-swing">
            <span className="backend-location-overlay-rope backend-location-overlay-rope-left" />
            <span className="backend-location-overlay-rope backend-location-overlay-rope-right" />
            <span className="backend-location-overlay-seat" />
            <PetSprite pose="sit" walking={false} lookX={0} lookY={0} reduced={reduced} size={72} />
          </span>
        </div>
        <div className="backend-location-overlay-title">{t('BackendLocation.switchingOverlay')}</div>
      </div>
    </div>
  )
}
