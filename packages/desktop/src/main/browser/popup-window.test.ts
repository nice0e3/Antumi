import { describe, expect, it } from 'vitest'
import { opensAsPopup, popupBounds, popupWindowOptions } from './popup-window'

const workArea = { x: 0, y: 0, width: 1440, height: 900 }

describe('what a page opens', () => {
  it('takes a window that asked for a size or a new window, and a tab for a link', () => {
    expect(opensAsPopup({ disposition: 'new-window', features: '' })).toBe(true)
    expect(opensAsPopup({ disposition: 'foreground-tab', features: 'width=500,height=600' })).toBe(true)
    expect(opensAsPopup({ disposition: 'foreground-tab', features: '' })).toBe(false)
    expect(opensAsPopup({ disposition: 'background-tab', features: '' })).toBe(false)
  })
})

describe('where a popup goes', () => {
  it('uses the size and place the page asked for', () => {
    expect(popupBounds('width=500,height=600,left=120,top=80', null, workArea)).toEqual({ x: 120, y: 80, width: 500, height: 600 })
  })

  it('centres on the window that opened it when the page asked for no place', () => {
    const parent = { x: 200, y: 100, width: 1000, height: 700 }
    expect(popupBounds('width=500,height=600', parent, workArea)).toEqual({ x: 450, y: 150, width: 500, height: 600 })
  })

  it('gives a page that asked for no size a sign-in sized window, and keeps it on the display', () => {
    const parent = { x: 600, y: 300, width: 1000, height: 700 }
    const bounds = popupBounds('', parent, workArea)
    expect(bounds.width).toBe(520)
    expect(bounds.height).toBe(640)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.width)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.height)
    expect(popupBounds('width=100,height=100', null, workArea)).toMatchObject({ width: 320, height: 320 })
  })
})

describe('the window a popup gets', () => {
  it('stays in the tab session and in the app, whatever the page asked for', () => {
    const options = popupWindowOptions({
      inherited: { title: 'Sign in', webPreferences: { partition: 'persist:other', nodeIntegration: true } },
      features: 'width=500,height=600',
      parent: { x: 0, y: 0, width: 1440, height: 900 },
      workArea,
      partition: 'persist:antumi-browser'
    })
    expect(options).toMatchObject({ title: 'Sign in', width: 500, height: 600, x: 470, y: 150, show: false })
    expect(options.webPreferences).toMatchObject({ partition: 'persist:antumi-browser', sandbox: true, contextIsolation: true, nodeIntegration: false })
  })
})
