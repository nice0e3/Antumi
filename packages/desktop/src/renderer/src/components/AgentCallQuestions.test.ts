import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { CallerQuestion, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { AgentCallQuestions } from './AgentCallQuestions'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})
vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const asking = { id: '33333333-3333-4333-8333-333333333333', parentId: '11111111-1111-4111-8111-111111111111', state: 'awaiting', attempt: 1,
  questions: [CallerQuestion.parse({ id: '22222222-2222-4222-8222-222222222222', attempt: 1, text: '审阅报告最多写几条？', options: ['3 条', '5 条'], askedAt: 1 })] }

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['agent-call-questions'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ rpc })
})

describe('an open question of a member', () => {
  it('has one control named 回答, the one that sends, beside its question, options and answer box', () => {
    const html = renderToStaticMarkup(createElement(AgentCallQuestions, { call: asking, name: '审阅员' }))
    for (const text of ['审阅员 在问', '审阅报告最多写几条？', '3 条', '5 条', '<textarea']) expect(html).toContain(text)
    // The answer box is labelled for a screen reader, but not with the sending button's name.
    expect(html.match(/>回答</g)).toHaveLength(1)
    expect(html.match(/type="submit"/g)).toHaveLength(1)
    expect(html).toContain('回答的内容')
  })
})
