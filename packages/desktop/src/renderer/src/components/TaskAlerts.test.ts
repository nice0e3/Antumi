import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SourceFixInfo } from '@antumi/protocol'
import { TaskAlertTag } from './TaskAlerts'
import { SourceQuestionNotice } from './SourceQuestion'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

const fix = (patch: Partial<SourceFixInfo>): SourceFixInfo => ({ taskId: '20000000-0000-4000-8000-000000000001', state: 'waiting-user', urls: [], message: null, ...patch })
const question = { state: 'asked', askedAt: 1, deadline: 2, mentions: [{ id: 'u-1', name: 'Pat' }], url: 'https://example.test/c/1' }
const tag = (info?: SourceFixInfo | null) => renderToStaticMarkup(createElement(TaskAlertTag, { task: { status: 'running', awaitingInput: true }, fix: info }))

describe('the badge on a waiting task', () => {
  it('says a task by hand waits on the user’s reply', () => {
    expect(tag()).toContain('>等你回复<')
  })
  it('says a task stopped by reconcile needs the user to look and go on, not to reply', () => {
    const html = tag(fix({ stop: { cause: 'done', at: 1 } }))
    expect(html).toContain('>等你处理<')
    expect(html).not.toContain('等你回复')
  })
  it('says a task that asked on its issue awaits a reply, not that it waits on the user', () => {
    const html = tag(fix({ question }))
    expect(html).toContain('>等回复<')
    expect(html).not.toContain('等你回复')
  })
  it('shows nothing where nothing waits', () => {
    expect(renderToStaticMarkup(createElement(TaskAlertTag, { task: { status: 'running', awaitingInput: false }, fix: fix({ question }) }))).toBe('')
  })
  it.each(['done', 'abandoned'] as const)('hides stale waiting flags on a %s task', (status) => {
    expect(renderToStaticMarkup(createElement(TaskAlertTag, { task: { status, awaitingInput: true }, fix: fix({ question }) }))).toBe('')
  })
})

describe('the link to a question on the issue', () => {
  it('takes the same link style as the write-back records, not the browser’s', () => {
    const html = renderToStaticMarkup(createElement(SourceQuestionNotice, { question }))
    expect(html).toMatch(/<a class="link-button" href="https:\/\/example.test\/c\/1"[^>]*>查看提问<\/a>/)
  })
})
