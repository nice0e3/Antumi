import type { BrowserWindowConstructorOptions, HandlerDetails, Rectangle } from 'electron'

// Windows a page opens for itself: a sign-in, a payment, anything calling window.open with a size
// (or asking for a new window outright). Chrome gives those a window; a tab of ours would lose the
// window.opener the flow answers on, and window.open would come back null. A named target such as
// `<a target="docs">` is a tab in Chrome, so a name alone does not make one. No more than a few at a
// time, so a page cannot fill the screen with them.
export const POPUPS_PER_TAB = 4

export function opensAsPopup(details: Pick<HandlerDetails, 'disposition' | 'features'>): boolean {
  if (details.disposition === 'new-window') return true
  return /(?:^|,)\s*(?:width|height)\s*=/i.test(details.features)
}

// A popup smaller than this is no window at all.
const MIN_POPUP = 320
// What a page asking for no size gets, about what Chrome draws for a sign-in.
const DEFAULT_POPUP = { width: 520, height: 640 }

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

function requested(features: string): Map<string, number> {
  const sizes = new Map<string, number>()
  for (const part of features.split(',')) {
    const [rawName, rawValue] = part.split('=')
    const name = rawName?.trim().toLowerCase()
    const value = Number.parseInt(rawValue?.trim() ?? '', 10)
    if (name && Number.isFinite(value)) sizes.set(name, value)
  }
  return sizes
}

// Where a popup of a page's asking goes: its size and place when the display has room, centred on
// the window the page came from when it asked for neither.
export function popupBounds(features: string, parent: Rectangle | null, workArea: Rectangle): Rectangle {
  const asked = requested(features)
  const width = clamp(asked.get('width') ?? DEFAULT_POPUP.width, MIN_POPUP, workArea.width)
  const height = clamp(asked.get('height') ?? DEFAULT_POPUP.height, MIN_POPUP, workArea.height)
  const anchor = parent ?? workArea
  const left = asked.get('left') ?? asked.get('screenx') ?? anchor.x + Math.round((anchor.width - width) / 2)
  const top = asked.get('top') ?? asked.get('screeny') ?? anchor.y + Math.round((anchor.height - height) / 2)
  return {
    x: clamp(left, workArea.x, workArea.x + workArea.width - width),
    y: clamp(top, workArea.y, workArea.y + workArea.height - height),
    width,
    height
  }
}

// A window of its own on the session of the tab that opened it, so a login there is a login on the
// site. It comes up once it has something to paint.
export function popupWindowOptions(input: {
  inherited: BrowserWindowConstructorOptions
  features: string
  parent: Rectangle | null
  workArea: Rectangle
  partition: string
}): BrowserWindowConstructorOptions {
  return {
    ...input.inherited,
    ...popupBounds(input.features, input.parent, input.workArea),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      ...input.inherited.webPreferences,
      partition: input.partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  }
}
