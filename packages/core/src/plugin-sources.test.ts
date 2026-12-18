import { describe, expect, it, vi } from 'vitest'
import { PluginManifest, PLUGIN_LIST_LIMIT, PLUGIN_SOURCE_COMMENTS_LIMIT, PLUGIN_SOURCE_MARKDOWN_LIMIT, type SourceInbox, type SourceIssue, type Task } from '@antumi/protocol'
import { PluginHost } from './plugin-host'
import { pluginSourceDetail, pluginSourceInbox, pluginSourceMethods } from './plugin-sources'

const manifest = PluginManifest.parse({
  id: 'acme.board', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' },
  contributes: { sources: [], pages: [{ id: 'p', label: 'P', entry: 'page/index.html' }] }, access: { antumi: [{ scope: 'sources:read' }] }
})
const issue = (key: string): SourceIssue => ({ key, title: `Issue ${key}`, url: `https://jira.example.test/${key}`, status: 'Open', statusCategory: 'todo', type: 'Bug', priority: null, updatedAt: 1, conversationId: null, investigationTaskId: 'task-9' })
const inbox = (items: SourceIssue[]): SourceInbox => ({
  provider: 'jira', instance: 'work', active: true, items, dismissed: [issue('GONE-1')], refreshedAt: 5, refreshing: false,
  problem: { code: 'auth-failed', message: 'token abc123 was refused by https://jira.example.test' }
})
const task = (patch: Partial<Task>): Task => ({
  id: 't', title: 'T', slug: null, details: '', status: 'pending', repos: [], dependsOn: [], agent: null, derivedFrom: null, abandonReason: null, attempts: [],
  source: { provider: 'jira', instance: 'work', name: 'Jira', key: 'APP-1', url: 'https://jira.example.test/APP-1' },
  sourceSnapshot: null, images: [], awaitingInput: false, conversationId: null, plan: null, launch: {}, createdAt: 1, updatedAt: 1, ...patch
})
const comment = (index: number) => ({ id: `c${index}`, author: 'ann', createdAt: index, updatedAt: null, url: `https://jira.example.test/c${index}`, markdown: 'x'.repeat(index === 0 ? 5000 : 10), truncated: false, authorId: 'ann-1' })

describe('plugin sources', () => {
  it('gives the inbox without dismissed issues, capped, with only the code of a failure', () => {
    const many = Array.from({ length: PLUGIN_LIST_LIMIT + 1 }, (_, index) => issue(`APP-${index}`))
    const mapped = pluginSourceInbox(inbox(many), 'Jira')
    expect(mapped).toMatchObject({ provider: 'jira', instance: 'work', name: 'Jira', active: true, refreshedAt: 5, problem: 'auth-failed', truncated: true })
    expect(mapped.items).toHaveLength(PLUGIN_LIST_LIMIT)
    expect(mapped.items[0]).toEqual({ provider: 'jira', instance: 'work', key: 'APP-0', title: 'Issue APP-0', url: 'https://jira.example.test/APP-0', status: 'Open', statusCategory: 'todo', type: 'Bug', priority: null, updatedAt: 1, conversationId: null, taskId: 'task-9' })
    expect(JSON.stringify(mapped)).not.toMatch(/GONE-1|abc123/)
  })

  it('gives an issue\'s stored text and its newest comments, capped', () => {
    const detail = pluginSourceDetail({ markdown: 'm'.repeat(PLUGIN_SOURCE_MARKDOWN_LIMIT + 1), fetchedAt: 3, images: [],
      commentState: { comments: Array.from({ length: PLUGIN_SOURCE_COMMENTS_LIMIT + 1 }, (_, index) => comment(index)), checkpoint: { createdAt: 0, ids: [] } } })
    expect(detail).toMatchObject({ truncated: true, fetchedAt: 3 })
    expect(detail.comments).toHaveLength(PLUGIN_SOURCE_COMMENTS_LIMIT)
    expect(detail.comments[0]?.id).toBe('c1')
    expect(detail.comments[0]).not.toHaveProperty('authorId')
  })

  it('reads what was synced and never asks the tracker', async () => {
    // The source service as it stands, with the calls that would reach the tracker beside it.
    const service = {
      inbox: vi.fn((_provider: string, _instance: string) => inbox([issue('APP-1')])),
      refresh: vi.fn(), issue: vi.fn(), issueComments: vi.fn(), credentialsFor: vi.fn()
    }
    const tasks = [task({ id: 'old', updatedAt: 1, sourceSnapshot: { markdown: 'old text', fetchedAt: 1, images: [] } }), task({ id: 'new', updatedAt: 2, sourceSnapshot: { markdown: 'new text', fetchedAt: 2, images: [] } })]
    const host = new PluginHost()
    host.register(pluginSourceMethods({ list: () => [{ provider: 'jira', name: 'Jira', instances: [{ instance: 'work' }] }], inbox: (provider, instance) => service.inbox(provider, instance), tasks: () => tasks }))
    const call = (method: string, params: unknown) => host.call({ manifest, signal: AbortSignal.timeout(5000) }, method, params)
    expect(await call('sources.inbox', {})).toMatchObject({ result: { inboxes: [{ provider: 'jira', items: [{ key: 'APP-1' }] }] } })
    expect(await call('sources.inbox', { provider: 'linear' })).toEqual({ result: { inboxes: [] } })
    expect(await call('sources.item', { provider: 'jira', instance: 'work', key: 'APP-1' })).toMatchObject({ result: { item: { key: 'APP-1' }, detail: { markdown: 'new text' } } })
    expect(await call('sources.item', { provider: 'jira', instance: 'work', key: 'NOPE-1' })).toMatchObject({ error: { code: 'not-found' } })
    expect(service.refresh).not.toHaveBeenCalled()
    expect(service.issue).not.toHaveBeenCalled()
    expect(service.issueComments).not.toHaveBeenCalled()
    expect(service.credentialsFor).not.toHaveBeenCalled()
  })
})

