import type { PluginEventName, PluginInfo, PluginSchedule } from '@antumi/protocol'
import { getLocale, t, type MessageKey } from './i18n'

const EVENT_TEXT = {
  'task.created': 'PluginEvents.taskCreated',
  'task.deleted': 'PluginEvents.taskDeleted',
  'task.statusChanged': 'PluginEvents.taskStatusChanged',
  'conversation.created': 'PluginEvents.conversationCreated',
  'conversation.archived': 'PluginEvents.conversationArchived',
  'turn.ended': 'PluginEvents.turnEnded',
  'request.waiting': 'PluginEvents.requestWaiting',
  'pullRequest.changed': 'PluginEvents.pullRequestChanged',
  'source.itemArrived': 'PluginEvents.sourceItemArrived',
  'source.commentArrived': 'PluginEvents.sourceCommentArrived',
  'quota.alert': 'PluginEvents.quotaAlert',
  'plugin.installed': 'PluginEvents.installed',
  'plugin.updated': 'PluginEvents.updated',
  'plugin.uninstalling': 'PluginEvents.uninstalling'
} as const satisfies Record<PluginEventName, MessageKey>

export const eventText = (name: PluginEventName): string => t(EVENT_TEXT[name])

export function scheduleText(schedule: PluginSchedule): string {
  if ('cron' in schedule) return t('PluginEvents.cron', { expression: schedule.cron })
  const { every } = schedule
  if (every % 1440 === 0) return every === 1440 ? t('PluginEvents.everyDay') : t('PluginEvents.everyDays', { count: every / 1440 })
  if (every === 60) return t('PluginEvents.everyHour')
  if (every % 60 === 0) return t('PluginEvents.everyHours', { count: every / 60 })
  return t('PluginEvents.everyMinutes', { count: every })
}

const MAX_SHOWN_KEYWORDS = 4
const MAX_SHOWN_PATTERN = 40

// The messages a plugin adds context to, in words: what they contain or match.
export function promptContextText(declaration: NonNullable<PluginInfo['promptContext']>): string {
  const { keywords = [], pattern } = declaration.match
  const shown = keywords.slice(0, MAX_SHOWN_KEYWORDS).map((keyword) => t('PluginPromptContext.quoted', { text: keyword })).join('')
  const conditions = [
    keywords.length > 0 ? t('PluginPromptContext.keywords', { keywords: keywords.length > MAX_SHOWN_KEYWORDS ? `${shown}${t('PluginPromptContext.more')}` : shown }) : null,
    pattern !== undefined ? t('PluginPromptContext.pattern', { pattern: pattern.length > MAX_SHOWN_PATTERN ? `${pattern.slice(0, MAX_SHOWN_PATTERN)}…` : pattern }) : null
  ].filter((part) => part !== null).join(t('PluginPromptContext.or'))
  const label = (getLocale() === 'en' ? declaration.translations?.en.label : undefined) ?? declaration.label
  return t('PluginPromptContext.when', { condition: conditions, label })
}

// Which of a plugin's declarations the core in use understands: one it does not is not listed.
export type RunsFeatures = { events: boolean; promptContext: boolean; mentions: boolean }
const ALL_FEATURES: RunsFeatures = { events: true, promptContext: true, mentions: true }

// When the plugin runs on its own, or does something to a message, in plain words, one line each;
// none when it never does.
export function pluginRunsLines(plugin: Pick<PluginInfo, 'events' | 'schedules' | 'promptContext' | 'mentions'>, features: RunsFeatures = ALL_FEATURES): string[] {
  const mentions = features.mentions ? plugin.mentions ?? [] : []
  return [
    ...(features.events ? [...(plugin.events ?? []).map(eventText), ...(plugin.schedules ?? []).map(scheduleText)] : []),
    ...(features.promptContext && plugin.promptContext ? [promptContextText(plugin.promptContext)] : []),
    ...(mentions.length > 0 ? [t('PluginMention.sources', { labels: mentions.map((source) => (getLocale() === 'en' ? source.translations?.en.label : undefined) ?? source.label).join(t('PluginEvents.separator')) })] : [])
  ]
}

export function pluginRunsWhen(plugin: Pick<PluginInfo, 'events' | 'schedules' | 'promptContext' | 'mentions'>): string | null {
  const lines = pluginRunsLines(plugin)
  return lines.length > 0 ? lines.join(t('PluginEvents.separator')) : null
}
