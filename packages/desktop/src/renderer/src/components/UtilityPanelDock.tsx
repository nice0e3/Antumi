import { t } from '../i18n'
import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useCore } from '../core-store'
import { useLocale } from '../i18n'
import { findPanelEntry } from '../plugin-view-surfaces'
import { isPluginPanel, utilityPanelName, visibleUtilityPanelOrder, type UtilityPanelKind, type UtilityPanelsOpen } from '../utility-panel-order'
import { PluginViewPanel } from './PluginViewPanel'
import { BrowserSidePanel } from './BrowserSidePanel'
import { PanelSeparator } from './PanelSeparator'
import {
  DEFAULT_UTILITY_PANEL_RATIO,
  DEFAULT_STACKED_PANEL_RATIO,
  MAX_STACKED_PANEL_RATIO,
  MIN_STACKED_PANEL_RATIO,
  clampStackedPanelRatio,
  stackedPanelRatioAtPointer
} from './side-panel-size'
import { TerminalPanel } from './TerminalPanel'
import { PortsPanel } from './PortsPanel'
import { FilesPanel } from './FilesPanel'
import { GitPanel } from './GitPanel'

// A panel's name for a label: a plugin's is its view's title.
function usePanelName(): (panel: UtilityPanelKind) => string {
  const plugins = useCore((s) => s.plugins)
  const locale = useLocale((s) => s.locale)
  return (panel) => utilityPanelName(panel, () => findPanelEntry(plugins, panel, locale)?.title ?? null)
}

function StackedPanelSeparator({ ratio, upperPanel, lowerPanel, onRatioChange }: {
  ratio: number
  upperPanel: UtilityPanelKind
  lowerPanel: UtilityPanelKind
  onRatioChange: (ratio: number) => void
}) {
  const separator = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const name = usePanelName()

  useEffect(() => {
    if (!dragging) return
    document.body.classList.add('stacked-panel-resizing')
    return () => document.body.classList.remove('stacked-panel-resizing')
  }, [dragging])

  const resizeAtPointer = (event: PointerEvent<HTMLDivElement>) => {
    const element = separator.current
    const container = element?.parentElement
    if (!element || !container) return
    const bounds = container.getBoundingClientRect()
    onRatioChange(stackedPanelRatioAtPointer(event.clientY, bounds.top, bounds.height, element.offsetHeight))
  }
  const stopDragging = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDragging(false)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (direction === 0) return
    event.preventDefault()
    onRatioChange(clampStackedPanelRatio(ratio + direction * 0.02))
  }

  return (
    <div
      ref={separator}
      className="stacked-panel-separator"
      data-dragging={dragging || undefined}
      role="separator"
      aria-label={t('UtilityPanelDock.resizeAnd', { value1: name(upperPanel), value2: name(lowerPanel) })}
      aria-orientation="horizontal"
      aria-valuemin={MIN_STACKED_PANEL_RATIO * 100}
      aria-valuemax={MAX_STACKED_PANEL_RATIO * 100}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuetext={t('UtilityPanelDock.uses', { value1: name(upperPanel), value2: Math.round(ratio * 100) })}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(true)
        resizeAtPointer(event)
      }}
      onPointerMove={(event) => dragging && resizeAtPointer(event)}
      onPointerUp={stopDragging}
      onPointerCancel={stopDragging}
      onLostPointerCapture={() => setDragging(false)}
    />
  )
}

// Tools share one right-hand dock, two at most, the one opened first above.
// A maximized one shows alone.
export function UtilityPanelDock({ open, maximized, order }: {
  open: UtilityPanelsOpen
  maximized?: UtilityPanelKind
  order: readonly UtilityPanelKind[]
}) {
  const name = usePanelName()
  const [widthRatio, setWidthRatio] = useState(DEFAULT_UTILITY_PANEL_RATIO)
  const [upperRatio, setUpperRatio] = useState(DEFAULT_STACKED_PANEL_RATIO)
  const visibleOrder = visibleUtilityPanelOrder(order, open).filter((panel) => !maximized || panel === maximized)
  const [upperPanel = 'browser', lowerPanel = 'terminal'] = visibleOrder
  const stacked = visibleOrder.length > 1
  const rows = stacked
    ? `${upperRatio}fr var(--stacked-panel-separator-size) ${1 - upperRatio}fr`
    : 'minmax(0, 1fr)'

  return (
    <>
      {!maximized && (
        <PanelSeparator
          panelName={stacked ? t('UtilityPanelDock.andToolbar', { value1: name(upperPanel), value2: name(lowerPanel) }) : t('UtilityPanelDock.panel', { value1: name(upperPanel) })}
          ratio={widthRatio}
          onRatioChange={setWidthRatio}
        />
      )}
      <section
        className="utility-panel-dock"
        aria-label={t('UtilityPanelDock.toolbar')}
        data-maximized={maximized || undefined}
        data-stacked={stacked || undefined}
        style={{
          flexBasis: maximized ? undefined : `calc((100% - var(--side-panel-separator-size)) * ${widthRatio})`,
          gridTemplateRows: rows
        }}
      >
        {visibleOrder.map((panel, index) => (
          <Fragment key={panel}>
            {index > 0 && (
              <StackedPanelSeparator
                ratio={upperRatio}
                upperPanel={upperPanel}
                lowerPanel={lowerPanel}
                onRatioChange={setUpperRatio}
              />
            )}
            {isPluginPanel(panel) ? <PluginViewPanel kind={panel} /> : panel === 'browser' ? <BrowserSidePanel /> : panel === 'terminal' ? <TerminalPanel /> : panel === 'files' ? <FilesPanel /> : panel === 'git' ? <GitPanel /> : <PortsPanel />}
          </Fragment>
        ))}
      </section>
    </>
  )
}
