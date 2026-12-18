import { afterEach, describe, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { pluginRunsLines, pluginRunsWhen, promptContextText, scheduleText } from './plugin-events-view'

afterEach(() => setLocale('zh-CN'))

describe('when a plugin runs', () => {
  it('says its events and schedules in words, events first', () => {
    expect(pluginRunsWhen({ events: ['task.statusChanged'], schedules: [{ id: 'sync', every: 30 }] })).toBe('任务状态变化时、每 30 分钟')
    setLocale('en')
    expect(pluginRunsWhen({ events: ['task.created', 'turn.ended'], schedules: [] })).toBe('when a task is created, when a turn ends')
  })

  it('says nothing for a plugin that never runs by itself', () => {
    expect(pluginRunsWhen({})).toBeNull()
  })

  it('reads an interval in the largest whole unit, and a cron as it is', () => {
    expect(scheduleText({ id: 'a', every: 5 })).toBe('每 5 分钟')
    expect(scheduleText({ id: 'a', every: 120 })).toBe('每 2 小时')
    expect(scheduleText({ id: 'a', every: 1440 })).toBe('每天')
    expect(scheduleText({ id: 'a', every: 2880 })).toBe('每 2 天')
    expect(scheduleText({ id: 'a', cron: '0 9 * * 1' })).toBe('按计划 0 9 * * 1')
    setLocale('en')
    expect(scheduleText({ id: 'a', every: 1 + 59 })).toBe('every hour')
    expect(scheduleText({ id: 'a', every: 45 })).toBe('every 45 minutes')
  })
})

describe('what a plugin adds to a message, in words', () => {
  const declaration = { label: 'Jira 工单', translations: { en: { label: 'Jira issue' } }, match: { keywords: ['PROJ-'], pattern: '\\bTK-\\d+' } }

  it('says what the message contains or matches', () => {
    expect(promptContextText(declaration)).toBe('发送包含「PROJ-」或匹配「\\bTK-\\d+」的消息时，会补充上下文（Jira 工单）')
    expect(promptContextText({ label: 'A', match: { pattern: 'x+' } })).toBe('发送匹配「x+」的消息时，会补充上下文（A）')
    expect(promptContextText({ label: 'A', match: { keywords: ['aa', 'bb', 'cc', 'dd', 'ee'] } })).toBe('发送包含「aa」「bb」「cc」「dd」等的消息时，会补充上下文（A）')
    setLocale('en')
    expect(promptContextText(declaration)).toBe('When you send a message containing “PROJ-” or matching “\\bTK-\\d+”, it adds context (Jira issue)')
  })

  it('is listed with the events and the @ sources, each only where core understands it', () => {
    const plugin = { events: ['turn.ended' as const], promptContext: declaration, mentions: [{ id: 'issues', label: '工单' }, { id: 'docs', label: '文档' }] }
    expect(pluginRunsLines(plugin)).toEqual(['一轮对话结束时', promptContextText(declaration), '可在输入框用 @ 引用：工单、文档'])
    expect(pluginRunsLines(plugin, { events: false, promptContext: false, mentions: true })).toEqual(['可在输入框用 @ 引用：工单、文档'])
    expect(pluginRunsLines(plugin, { events: true, promptContext: false, mentions: false })).toEqual(['一轮对话结束时'])
  })
})
