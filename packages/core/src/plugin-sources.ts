import {
  PLUGIN_LIST_LIMIT, PLUGIN_SOURCE_COMMENT_LIMIT, PLUGIN_SOURCE_COMMENTS_LIMIT, PLUGIN_SOURCE_MARKDOWN_LIMIT,
  type PluginSourceDetail, type PluginSourceInbox, type PluginSourceItem, type SourceInbox, type SourceIssue, type SourceSnapshot, type Task
} from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'
import { clip, notFound } from './plugin-refusal'

// The one place an inbox issue becomes what a plugin reads.
export function pluginSourceItem(provider: string, instance: string, issue: SourceIssue): PluginSourceItem {
  return {
    provider, instance, key: issue.key, title: issue.title, url: issue.url,
    status: issue.status, statusCategory: issue.statusCategory, type: issue.type, priority: issue.priority, updatedAt: issue.updatedAt,
    conversationId: issue.conversationId ?? null, taskId: issue.investigationTaskId ?? null
  }
}

// What the user's sign-in already synced: the issues waiting, none the user dismissed. problem is
// the code of the last refresh's failure, never what the tracker said.
export function pluginSourceInbox(inbox: SourceInbox, name: string): PluginSourceInbox {
  return {
    provider: inbox.provider, instance: inbox.instance, name, active: inbox.active,
    refreshedAt: inbox.refreshedAt, problem: inbox.problem?.code ?? null,
    items: inbox.items.slice(0, PLUGIN_LIST_LIMIT).map((issue) => pluginSourceItem(inbox.provider, inbox.instance, issue)),
    truncated: inbox.items.length > PLUGIN_LIST_LIMIT
  }
}

// The issue as stored with a task made from it, newest comments last.
export function pluginSourceDetail(snapshot: SourceSnapshot): PluginSourceDetail {
  const { text, truncated } = clip(snapshot.markdown, PLUGIN_SOURCE_MARKDOWN_LIMIT)
  const comments = snapshot.commentState?.comments ?? []
  return {
    markdown: text, truncated, fetchedAt: snapshot.fetchedAt,
    comments: comments.slice(-PLUGIN_SOURCE_COMMENTS_LIMIT).map((comment) => {
      const body = clip(comment.markdown, PLUGIN_SOURCE_COMMENT_LIMIT)
      return { id: comment.id, author: comment.author, createdAt: comment.createdAt, url: comment.url, markdown: body.text, truncated: body.truncated || comment.truncated }
    })
  }
}

// Read from what core holds: nothing here asks a tracker, nor touches a source's credential.
export type PluginSourceDeps = {
  list(): readonly { provider: string; name: string; instances: readonly { instance: string }[] }[]
  inbox(provider: string, instance: string): SourceInbox
  tasks(): readonly Task[]
}

export function pluginSourceMethods(deps: PluginSourceDeps): PluginHostHandlers {
  const inboxes = (provider?: string, instance?: string) => deps.list()
    .filter((source) => provider === undefined || source.provider === provider)
    .flatMap((source) => source.instances
      .filter((entry) => instance === undefined || entry.instance === instance)
      .map((entry) => ({ name: source.name, inbox: deps.inbox(source.provider, entry.instance) })))
  return {
    'sources.inbox': async ({ provider, instance }) => ({ inboxes: inboxes(provider, instance).map(({ inbox, name }) => pluginSourceInbox(inbox, name)) }),
    'sources.item': async ({ provider, instance, key }) => {
      const issue = inboxes(provider, instance)[0]?.inbox.items.find((each) => each.key === key)
      const task = deps.tasks()
        .filter((each) => each.source?.provider === provider && each.source.instance === instance && each.source.key === key && each.sourceSnapshot)
        .reduce<Task | null>((newest, each) => (!newest || each.updatedAt > newest.updatedAt ? each : newest), null)
      if (!issue && !task) throw notFound(`事项 ${key}`)
      return {
        item: issue ? pluginSourceItem(provider, instance, issue) : null,
        detail: task?.sourceSnapshot ? pluginSourceDetail(task.sourceSnapshot) : null
      }
    }
  }
}
