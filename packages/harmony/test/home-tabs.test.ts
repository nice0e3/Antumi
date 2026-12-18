import { describe, expect, it } from 'vitest'
import { HOME_TABS, backGoesHome, homeTabOf, needsYouShown, tabCount } from '../entry/src/main/ets/model/home-tabs'

// The home page's tabs, as the Android app's home-tabs.ts and tab bar have them.
describe('the HarmonyOS home tabs', () => {
  it('has 会话, 任务, 智能体 and 我的 in Android\'s order', () => {
    expect(HOME_TABS).toEqual(['conversations', 'tasks', 'agents', 'me'])
    expect(homeTabOf('agents')).toBe('agents')
    expect(homeTabOf('someday')).toBe('conversations')
    expect(tabCount('agents', 3, 1)).toBe(0)
    expect(homeTabOf('me')).toBe('me')
  })

  it('counts what waits on 会话 and what is back for review on 任务', () => {
    expect(tabCount('conversations', 3, 1)).toBe(3)
    expect(tabCount('tasks', 3, 1)).toBe(1)
    expect(tabCount('me', 3, 1)).toBe(0)
  })

  it('floats the needs-you bar on every tab while something waits, on 会话 once its section is out of sight', () => {
    expect(needsYouShown('tasks', 2, false)).toBe(true)
    expect(needsYouShown('me', 0, true)).toBe(false)
    expect(needsYouShown('conversations', 2, false)).toBe(false)
    expect(needsYouShown('conversations', 2, true)).toBe(true)
  })

  it('takes back to 会话 from another tab, and leaves the app from 会话 or a pushed page', () => {
    expect(backGoesHome('tasks', 0, false)).toBe(true)
    expect(backGoesHome('conversations', 0, false)).toBe(false)
    expect(backGoesHome('me', 1, false)).toBe(false)
    expect(backGoesHome('me', 0, true)).toBe(false)
  })
})
