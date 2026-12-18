import { describe, expect, it } from 'vitest'
// Parsing of the real `uitest dumpLayout` output the auto-minimize chain clicks through; the
// lines below were captured on the device, so the patterns are tested against the truth.
import {
  HISHELL_WINDOW_ROOT,
  MINIMIZE_BUTTON,
  hishellWindowIn,
  minimizeCenterFor
} from '../../entry/src/main/ets/host/HishellLayout'

// The terminal's window root: names the bundle, then (keys alphabetical) the window id.
const ROOT_71 =
  '"bundleName":"com.huawei.hmos.hishell","checkable":"false","checked":"false",' +
  '"clickable":"false","clip":"false","description":"","displayId":"0","enabled":"true",' +
  '"focused":"true","hashcode":"71:0","hierarchy":"ROOT71","hint":"","hitTestBehavior":' +
  '"HitTestMode.Default","hostWindowId":"71"'

// The title-bar minimize button of the same window, and of a second one (an IDE) on screen.
const BUTTON_71 =
  '"bounds":"[2443,698][2508,763]","checkable":"false","checked":"false","clickable":"true",' +
  '"clip":"false","description":"","displayId":"0","enabled":"true","focused":"false",' +
  '"hashcode":"71:108","hierarchy":"ROOT71,0,2,0,0,0,2","hint":"","hitTestBehavior":' +
  '"HitTestMode.Default","hostWindowId":"71","id":"EnhanceMinimizeBtn"'
const BUTTON_82 =
  '"bounds":"[1639,77][1684,123]","checkable":"false","checked":"false","clickable":"true",' +
  '"clip":"false","description":"","displayId":"0","enabled":"true","focused":"false",' +
  '"hashcode":"82:62","hierarchy":"ROOT82,0,2,0,0,0,2","hint":"","hitTestBehavior":' +
  '"HitTestMode.Default","hostWindowId":"82","id":"EnhanceMinimizeBtn"'

// Icons that also name the bundle without being its window: the dock's and the taskbar's.
const DOCK_ICON =
  '"bounds":"[577,1881][641,1945]","checkable":"false","checked":"false","clickable":"true",' +
  '"clip":"false","description":"","displayId":"0","enabled":"true","focused":"false",' +
  '"hashcode":"21:14","hierarchy":"ROOT21,0,0,0,3,1","hint":"","hitTestBehavior":' +
  '"HitTestMode.Default","hostWindowId":"21",' +
  '"id":"Container_SmartDock_AppIcon_Container_com.huawei.hmos.hishell_EntryAbility_0"'
const TASKBAR_ICON =
  '"bounds":"[937,2169][989,2217]","checkable":"false","checked":"false","clickable":"true",' +
  '"clip":"false","description":"","displayId":"0","enabled":"true","focused":"false",' +
  '"hashcode":"56:89","hierarchy":"ROOT56,0,1,2,0","hint":"","hitTestBehavior":' +
  '"HitTestMode.Default","hostWindowId":"56",' +
  '"id":"ResidentLayoutForPC_AppItem_com.huawei.hmos.hishellEntryAbilityentry0"'

const DUMP = [BUTTON_82, ROOT_71, BUTTON_71, DOCK_ICON, TASKBAR_ICON].join('\n')

describe('hishellWindowIn', () => {
  it('finds the visible terminal window in a real dump', () => {
    expect(hishellWindowIn(DUMP)).toBe(71)
  })

  it('sees no window once the terminal is minimized out of the dump', () => {
    expect(hishellWindowIn([BUTTON_82, DOCK_ICON, TASKBAR_ICON].join('\n'))).toBe(null)
    expect(hishellWindowIn('')).toBe(null)
  })

  it('does not mistake the dock or taskbar icon for a window', () => {
    expect(hishellWindowIn([DOCK_ICON, TASKBAR_ICON].join('\n'))).toBe(null)
  })

  it('reads the id from the root line alone, not across lines', () => {
    // A greedy match spanning the output could run on from the root line into the next window's
    // button line and read that window's id; matching line by line cannot.
    expect(hishellWindowIn([ROOT_71, BUTTON_82].join('\n'))).toBe(71)
  })
})

describe('minimizeCenterFor', () => {
  it('centers the terminal window minimize button', () => {
    expect(minimizeCenterFor(DUMP, 71)).toEqual({ x: 2475, y: 730 })
  })

  it('centers the other window button when asked for it', () => {
    expect(minimizeCenterFor(DUMP, 82)).toEqual({ x: 1661, y: 100 })
  })

  it('answers null for a window the dump does not show a button for', () => {
    expect(minimizeCenterFor([BUTTON_82, DOCK_ICON].join('\n'), 71)).toBe(null)
  })
})

describe('grep patterns', () => {
  it('the root pattern matches the real root line only', () => {
    expect(new RegExp(HISHELL_WINDOW_ROOT).test(ROOT_71)).toBe(true)
    expect(new RegExp(HISHELL_WINDOW_ROOT).test(BUTTON_71)).toBe(false)
    expect(new RegExp(HISHELL_WINDOW_ROOT).test(DOCK_ICON)).toBe(false)
    expect(new RegExp(HISHELL_WINDOW_ROOT).test(TASKBAR_ICON)).toBe(false)
  })

  it('the button pattern matches either window minimize button', () => {
    expect(new RegExp(MINIMIZE_BUTTON).test(BUTTON_71)).toBe(true)
    expect(new RegExp(MINIMIZE_BUTTON).test(BUTTON_82)).toBe(true)
    expect(new RegExp(MINIMIZE_BUTTON).test(ROOT_71)).toBe(false)
  })
})
