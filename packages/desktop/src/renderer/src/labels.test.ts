import { describe, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { agoText, chatDayAndTime, messageTime, reasonText } from './labels'

it('preserves skill validation and conflict details from core', () => {
  expect(reasonText('skills-name-conflict', 'review · Claude Code：repo-a、repo-b')).toContain('repo-a、repo-b')
  expect(reasonText('skills-none-found', 'skills/tdd：缺少 description')).toContain('缺少 description')
})

it('keeps the source plugin explanation when settings are refused', () => {
  expect(reasonText('source-invalid-settings', '空间地址应以 https:// 开头')).toContain('空间地址应以 https:// 开头')
  expect(reasonText('source-bad-query', 'JQL 有误')).toContain('JQL 有误')
  expect(reasonText('source-auth-failed', 'token secret detail')).not.toContain('secret')
})

it('says a refused memory entry in the user\'s words, with core\'s limits', () => {
  const forAgent = '已有 20 条记忆在等用户确认，先不要再记，等用户处理后再保存'
  expect(reasonText('memory-too-long', forAgent)).toBe('一条记忆最多 400 字。写成一句话，或拆成几条。')
  expect(reasonText('memory-pending-full', forAgent)).toBe('已有 20 条记忆待确认，先处理它们。')
  expect(['memory-full', 'memory-secret', 'memory-off', 'memory-not-found', 'memory-forget-held'].map((reason) => reasonText(reason, forAgent))).not.toContain(forAgent)
  // Git failing on the project's folder: said without the path and git's words core wrote for the agent.
  const unreadable = 'Git 现在读不出 /work/shop-web 属于哪个仓库（fatal: detected dubious ownership），这个项目的记忆暂时不能保存'
  expect(reasonText('memory-project-unreadable', unreadable)).toBe('Git 现在读不出这个项目所在的仓库，这个项目的记忆暂时不能保存。')
  setLocale('en')
  expect(reasonText('memory-project-unreadable', unreadable)).toBe('Git cannot read this project’s repository right now, so entries for this project cannot be saved.')
  setLocale('zh-CN')
})

describe('messageTime', () => {
  const now = new Date(2026, 9, 3, 10, 30).getTime()

  it('says only the time for a message from today, however early', () => {
    expect(messageTime(new Date(2026, 9, 3, 0, 5).getTime(), now)).toBe('00:05')
    expect(messageTime(new Date(2026, 9, 3, 9, 41).getTime(), now)).toBe('09:41')
  })

  it('adds the day for one from before today, and the year for one from an earlier year', () => {
    expect(messageTime(new Date(2026, 9, 2, 23, 59).getTime(), now)).toBe('10月2日 23:59')
    expect(messageTime(new Date(2026, 0, 15, 8, 0).getTime(), now)).toBe('1月15日 08:00')
    expect(messageTime(new Date(2025, 11, 31, 18, 20).getTime(), now)).toBe('2025年12月31日 18:20')
  })
})

describe('chatDayAndTime', () => {
  const now = new Date(2026, 9, 3, 10, 30).getTime()

  it('always says the day, and the year only for an earlier one', () => {
    expect(chatDayAndTime(new Date(2026, 9, 3, 9, 41).getTime(), now)).toBe('10月3日 09:41')
    expect(chatDayAndTime(new Date(2025, 7, 29, 10, 42).getTime(), now)).toBe('2025年8月29日 10:42')
  })
})

describe('agoText', () => {
  const now = new Date(2026, 9, 14, 15, 30).getTime()
  const at = (...parts: [number, number, number, number, number]) => new Date(...parts).getTime()

  it('counts minutes, then hours within today', () => {
    expect(agoText(now - 20_000, now)).toBe('刚刚')
    expect(agoText(at(2026, 9, 14, 15, 27), now)).toBe('3 分钟前')
    expect(agoText(at(2026, 9, 14, 13, 10), now)).toBe('2 小时前')
    expect(agoText(at(2026, 9, 14, 0, 5), now)).toBe('15 小时前')
  })

  it('counts days and weeks by the calendar, then gives the day', () => {
    expect(agoText(at(2026, 9, 13, 23, 50), now)).toBe('昨天')
    expect(agoText(at(2026, 9, 10, 9, 0), now)).toBe('4 天前')
    expect(agoText(at(2026, 8, 29, 11, 57), now)).toBe('2 周前')
    expect(agoText(at(2026, 7, 2, 8, 0), now)).toBe('8月2日')
    expect(agoText(at(2025, 11, 31, 8, 0), now)).toBe('2025年12月31日')
  })
})

it('translates group chat config rejection reasons in Chinese and English', () => {
  const reasons = [
    'discussion-preset-not-found',
    'discussion-preset-name-taken',
    'discussion-preset-chair-invalid',
    'discussion-preset-invalid',
    'discussion-presets-unavailable'
  ]
  setLocale('zh-CN')
  for (const reason of reasons) {
    expect(reasonText(reason, 'fallback')).not.toBe('fallback')
  }
  setLocale('en')
  for (const reason of reasons) {
    expect(reasonText(reason, 'fallback')).not.toBe('fallback')
  }
  setLocale('zh-CN')
})

it('says in the user\'s language that a switch waits for the previous gateway', () => {
  setLocale('zh-CN')
  expect(reasonText('provider-route-busy', '上一个网关还在跑')).toBe('上一个服务商的网关还没退出，请稍后再试')
  setLocale('en')
  // core's own words are Chinese, so an English interface must not fall back to them.
  const english = reasonText('provider-route-busy', '上一个服务商的网关还没退出，请稍后再试')
  expect(english).toBe('The previous provider’s gateway is still shutting down. Try again in a moment.')
  expect(english).not.toMatch(/[一-龥]/u)
  setLocale('zh-CN')
})

it('uses consistent English and Chinese labels for Agents group chat configs tab and page title', async () => {
  const { t } = await import('./i18n')
  setLocale('en')
  expect(t('AgentProfiles.discussions')).toBe('Group chat configs')
  expect(t('AgentProfiles.discussions')).toBe(t('DiscussionPresets.title'))
  setLocale('zh-CN')
  expect(t('AgentProfiles.discussions')).toBe('群聊配置')
  expect(t('AgentProfiles.discussions')).toBe(t('DiscussionPresets.title'))
})
