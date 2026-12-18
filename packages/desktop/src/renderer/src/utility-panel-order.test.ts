import { describe, expect, it } from 'vitest'
import { isPluginPanel, normalizeUtilityPanelOrder, openUtilityPanel, parsePluginPanelKind, pluginPanelKind, updateUtilityPanelOrder, utilityPanelName, visibleUtilityPanelOrder, type UtilityPanelsOpen } from './utility-panel-order'

const none: UtilityPanelsOpen = { browser: false, terminal: false, ports: false, files: false, git: false }

describe('utility panel order', () => {
  it('puts a newly opened panel below one already open', () => {
    const browserFirst = updateUtilityPanelOrder([], 'browser', true)
    expect(updateUtilityPanelOrder(browserFirst, 'terminal', true)).toEqual(['browser', 'terminal'])

    const terminalFirst = updateUtilityPanelOrder([], 'terminal', true)
    expect(updateUtilityPanelOrder(terminalFirst, 'browser', true)).toEqual(['terminal', 'browser'])
  })

  it('moves a closed and reopened panel to the bottom', () => {
    const closed = updateUtilityPanelOrder(['browser', 'terminal'], 'browser', false)
    expect(updateUtilityPanelOrder(closed, 'browser', true)).toEqual(['terminal', 'browser'])
  })

  it('repairs a missing order while respecting the panels that are visible', () => {
    expect(visibleUtilityPanelOrder([], { ...none, browser: true })).toEqual(['browser'])
    expect(visibleUtilityPanelOrder(['terminal'], { ...none, browser: true, terminal: true })).toEqual(['terminal', 'browser'])
    expect(visibleUtilityPanelOrder(['browser', 'terminal'], { ...none, terminal: true })).toEqual(['terminal'])
  })
})

describe('openUtilityPanel', () => {
  it('stacks any two of the three, the newer below', () => {
    expect(openUtilityPanel(['ports'], { ...none, ports: true }, 'terminal')).toEqual(['ports', 'terminal'])
    expect(openUtilityPanel(['browser'], { ...none, browser: true }, 'ports')).toEqual(['browser', 'ports'])
  })

  it('puts the top one away when a third opens', () => {
    const open = { ...none, browser: true, terminal: true }
    expect(openUtilityPanel(['browser', 'terminal'], open, 'ports')).toEqual(['terminal', 'ports'])
    expect(openUtilityPanel(['terminal', 'browser'], open, 'ports')).toEqual(['browser', 'ports'])
  })

  it('leaves a panel already open where it is', () => {
    expect(openUtilityPanel(['browser', 'terminal'], { ...none, browser: true, terminal: true }, 'browser')).toEqual(['browser', 'terminal'])
  })
})

const ci = pluginPanelKind('acme.ci', 'status')

describe('a plugin\'s panel in the dock', () => {
  it('is keyed by the plugin and the view, and reads back', () => {
    expect(ci).toBe('plugin:acme.ci:status')
    expect(parsePluginPanelKind(ci)).toEqual({ plugin: 'acme.ci', view: 'status' })
    expect(parsePluginPanelKind('terminal')).toBeNull()
    expect(parsePluginPanelKind('plugin:acme.ci')).toBeNull()
    expect(isPluginPanel(ci)).toBe(true)
    expect(isPluginPanel('git')).toBe(false)
  })

  it('is open while it is in the order, and joins the stack as a built-in panel does', () => {
    expect(visibleUtilityPanelOrder([ci, 'terminal'], { ...none, terminal: true })).toEqual([ci, 'terminal'])
    expect(visibleUtilityPanelOrder([ci], none)).toEqual([ci])
    expect(openUtilityPanel(['browser'], { ...none, browser: true }, ci)).toEqual(['browser', ci])
    expect(openUtilityPanel(['browser', 'terminal'], { ...none, browser: true, terminal: true }, ci)).toEqual(['terminal', ci])
    expect(openUtilityPanel([ci, 'terminal'], { ...none, terminal: true }, ci)).toEqual([ci, 'terminal'])
  })

  it('is named by its view\'s title, or by the view\'s id until the plugin list knows it', () => {
    expect(utilityPanelName(ci, () => 'CI status')).toBe('CI status')
    expect(utilityPanelName(ci)).toBe('status')
    expect(utilityPanelName('git')).toBe('Git')
  })
})

describe('an order saved by another version', () => {
  it('keeps what is a panel here, once, and no more than the dock holds', () => {
    expect(normalizeUtilityPanelOrder(['browser', 'terminal'])).toEqual(['browser', 'terminal'])
    expect(normalizeUtilityPanelOrder(['browser', 'hologram', 7, null, 'browser', ci])).toEqual(['browser', ci])
    expect(normalizeUtilityPanelOrder(['ports', 'files', ci])).toEqual(['files', ci])
  })

  it('reads anything else as empty', () => {
    expect(normalizeUtilityPanelOrder(undefined)).toEqual([])
    expect(normalizeUtilityPanelOrder('browser')).toEqual([])
    expect(normalizeUtilityPanelOrder({ 0: 'browser' })).toEqual([])
  })
})
