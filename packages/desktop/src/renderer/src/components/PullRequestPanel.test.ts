import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { PullRequestLink, Task } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { pullRequestBlockerText, pullRequestProblemText } from '../labels'
import { PullRequestPanel } from './PullRequestPanel'

vi.mock('zustand', async (original) => {
  const actual = await original<typeof import('zustand')>()
  return { ...actual, create: <T>() => (initializer: StateCreator<T>) => {
    const store = actual.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const task = Task.parse({ id: '11111111-1111-4111-8111-111111111111', title: 'Add CNB', details: '', agent: 'claude', status: 'review', repos: [], dependsOn: [], createdAt: 1, updatedAt: 1 })
const link = PullRequestLink.parse({
  taskId: task.id, repoPath: '/project', repo: { host: 'cnb', owner: 'team/sub', name: 'app' },
  number: 3, url: 'https://cnb.cool/team/sub/app/-/pulls/3', headBranch: 'antumi/test', base: 'main', problem: null, fetchedAt: null, refreshing: false,
  status: { state: 'open', draft: false, title: 'Add CNB', headSha: 'a'.repeat(40), base: 'main', mergeable: 'mergeable', checks: [], reviews: [], comments: [], mergedAt: null, updatedAt: 0 }
})

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  setLocale('zh-CN')
})

it('offers a CNB browser action instead of an unsupported merge method', () => {
  useCore.setState({ pullRequests: { [task.id]: [link] } })
  const html = renderToStaticMarkup(createElement(PullRequestPanel, { task }))
  expect(html).toContain('在 CNB 合并')
  expect(html).not.toContain('pr-merge-method')
  expect(html).toContain('https://cnb.cool/team/sub/app/-/pulls/3')
})

it('keeps the in-app merge choices for existing GitHub repositories', () => {
  useCore.setState({ pullRequests: { [task.id]: [{ ...link, repo: { ...link.repo, host: 'github' } }] } })
  const html = renderToStaticMarkup(createElement(PullRequestPanel, { task }))
  expect(html).toContain('pr-merge-method')
  expect(html).toContain('value="rebase"')
  expect(html).not.toContain('在 CNB 合并')
})

it('explains the CNB plugin and extra permissions, with localized error labels', () => {
  const text = pullRequestBlockerText({ blocker: 'auth', repo: link.repo, base: null, baseFallback: null })
  expect(text).toContain('CNB 插件')
  expect(text).toContain('repo-basic-info:r')
  expect(text).toContain('repo-pr:rw')
  setLocale('en')
  expect(pullRequestProblemText({ code: 'auth-failed', message: 'internal detail' }, 'cnb')).toBe('CNB rejected the credential; sign in again')
  setLocale('zh-CN')
})
