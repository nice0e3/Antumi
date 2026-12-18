import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, handoffMessage, type ChatItem, type Conversation, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { useChat } from '../chat-state'
import { useInitialMessages } from '../initial-messages'
import { keepChatDelivery, useChatDeliveries } from '../chat-deliveries'
import { EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { ConversationChat } from './ConversationChat'
import { dismissConversationFailure, resetDismissedPetFailures } from '../pet-dismissed-failures'
import { readOnlySurface } from './chat-surface'
import { ManagedComposer } from './ManagedComposer'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})
vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const conversation: Conversation = {
  id: '11111111-1111-4111-8111-111111111111', title: '已重命名的排查', titleLocked: true, agent: 'claude',
  workspacePath: '/repo', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0,
  source: { provider: 'github', instance: 'default', name: 'GitHub', key: 'repo/#42', title: '清空重做后采集失败', url: 'https://example.test/issues/42' }
}
const message = (id: string, text: string): ChatItem => ({ kind: 'user', id, stageId: 'first', revision: 0, at: 1, text, images: [] })
const first = message('first', handoffMessage('/handoffs/issue.md', '看下是什么意思？'))
const next = message('next', '继续排查')
const render = (value = conversation) => renderToStaticMarkup(createElement(ConversationChat, { conversation: value }))

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  useChat.setState({ [conversation.id]: { items: [first, next], before: null } }, true)
  useInitialMessages.setState({}, true)
  useChatDeliveries.setState({}, true)
  resetDismissedPetFailures()
})

describe('a conversation locked down for a chat platform', () => {
  const channel = { channelId: '22222222-2222-4222-8222-222222222222', platform: 'feishu' as const, asker: 'ou_1', place: 'oc_1' }

  it('is read only: no composer, a note in its place', () => {
    const locked = { ...conversation, source: undefined, channel }
    const html = renderToStaticMarkup(createElement(ConversationChat, { conversation: locked, surface: readOnlySurface(locked) }))
    expect(html).toContain('继续排查')
    expect(html).toContain('这条对话属于聊天平台上的提问人，这里只能查看。')
    expect(html).not.toContain('chat-dock-composer')
  })

  it('keeps the composer once the agent is open there', () => {
    const open = { ...conversation, source: undefined, channel: { ...channel, open: true } }
    const html = render(open)
    expect(html).toContain('chat-dock-composer')
    expect(html).not.toContain('这里只能查看')
  })
})

describe('images in a member’s input', () => {
  const member = { ...conversation, parentConversationId: 'parent', agentCallId: 'call' }
  const draftKey = `managed:${member.id}`
  const image = { id: `${'a'.repeat(64)}.png`, width: 80, height: 60 }

  beforeEach(() => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['chat-images', 'managed-steer-images'], close() {}, closed: Promise.resolve() }
    useCore.setState({ rpc })
    saveComposerDraft(draftKey, EMPTY_DRAFT)
  })

  it('shows the image picker and makes an image-only draft sendable as a steer', () => {
    saveComposerDraft(draftKey, { ...EMPTY_DRAFT, images: [image] })
    const html = renderToStaticMarkup(createElement(ManagedComposer, { conversation: member, way: 'steer' }))
    expect(html).toContain('type="file"')
    expect(html).toContain('aria-label="删除图片"')
    expect(html).toContain('class="button ghost chat-steer-button">立刻插入</button>')
  })

  it('keeps a draft image visible when the member can only be redirected', () => {
    saveComposerDraft(draftKey, { ...EMPTY_DRAFT, text: '看这里', images: [image] })
    const html = renderToStaticMarkup(createElement(ManagedComposer, { conversation: member, way: 'redirect' }))
    expect(html).not.toContain('type="file"')
    expect(html).toContain('aria-label="删除图片"')
    expect(html).toContain('class="button ghost chat-steer-button" disabled="">打断并纠偏</button>')
  })
  it('keeps text steer available on a core without managed image confirmation', () => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['chat-images', 'managed-steer'], close() {}, closed: Promise.resolve() }
    useCore.setState({ rpc })
    saveComposerDraft(draftKey, { ...EMPTY_DRAFT, text: '继续' })
    const html = renderToStaticMarkup(createElement(ManagedComposer, { conversation: member, way: 'steer' }))
    expect(html).not.toContain('type="file"')
    expect(html).toContain('class="button ghost chat-steer-button">立刻插入</button>')
  })
})

it('offers edit-to-input among a message\'s icons in both free and task chat', () => {
  for (const taskId of [undefined, 'task']) {
    const html = render({ ...conversation, taskId })
    expect(html).toContain('aria-label="编辑后发送：放回输入框，改好作为新消息发出"')
    expect(html).not.toContain('>编辑后发送</button>')
  }
})

describe('outgoing messages', () => {
  const ref = '22222222-2222-4222-8222-222222222222'
  const outgoing = { ref, text: '立即发送的内容', images: [], stageId: 'pending', at: 2 }

  it('shows the local bubble with sending status before any server message', () => {
    keepChatDelivery(conversation.id, outgoing)
    const html = render()
    expect(html.match(/立即发送的内容/g)).toHaveLength(1)
    expect(html).toContain('发送中…')
  })

  it('shows failure and retry below one bubble even when core already recorded it', () => {
    keepChatDelivery(conversation.id, outgoing)
    useChatDeliveries.setState({ [conversation.id]: [{ ...outgoing, phase: 'failed', error: '网络断开' }] })
    useChat.setState({ [conversation.id]: { items: [first, message(`u:${ref}`, outgoing.text)], before: null } }, true)
    const html = render()
    expect(html.match(/立即发送的内容/g)).toHaveLength(1)
    expect(html).toContain('发送失败')
    expect(html).toContain('查看详情')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('网络断开')
    expect(html).toContain('重试')
    expect(html).toContain('编辑后发送')
    expect(html).not.toContain('support-actions')
    expect(html.indexOf('立即发送的内容')).toBeLessThan(html.indexOf('发送失败'))
  })
})

describe('recovering the first message after a reload', () => {
  it.each([undefined, 'undelivered', 'missing'] as const)('keeps recovery controls for %s delivery', (delivery) => {
    const ref = '33333333-3333-4333-8333-333333333333'
    useInitialMessages.setState({ [conversation.id]: { ref, text: '首条消息', at: 2, images: [], phase: 'failed', uncertain: delivery !== 'undelivered', error: '离线' } })
    const user = { ...message(`u:${ref}`, '首条消息'), delivery: delivery === 'undelivered' ? delivery : undefined }
    useChat.setState({ [conversation.id]: { items: delivery === 'missing' ? [] : [user], before: null } }, true)
    const html = render()
    expect(html.match(/首条消息/g)?.length).toBeGreaterThan(0)
    if (delivery === 'undelivered') expect(html).toContain('重试')
    else {
      expect(html).toContain('同步发送状态')
      expect(html).toContain('解除输入锁定')
    }
  })
})

it.each([true, false])('negotiates both task turn retry entries (supported=%s)', (supported) => {
  const taskConversation = { ...conversation, taskId: 'task' }
  const rpc: RpcConnection = { ...createRpcClient(() => {}), features: supported ? ['chat-turn-retry-receipt', 'task-turn-retry'] : ['chat-turn-retry-receipt'], close() {}, closed: Promise.resolve() }
  const notice = (id: string, userItemId: string): ChatItem => ({
    kind: 'notice', id, stageId: 'first', revision: 0, at: 2, level: 'error', text: id, action: { kind: 'retryTurn', userItemId }
  })
  useChat.setState({ [conversation.id]: { items: [first, notice('inline', first.id), notice('history', 'off-page')], before: null } })
  useCore.setState({ rpc, conversations: { [conversation.id]: taskConversation } })
  const html = render(taskConversation)
  expect(html.match(/重新连接并重试/g) ?? []).toHaveLength(supported ? 2 : 0)
  expect(html.match(/请在任务页的输入框发送新消息/g) ?? []).toHaveLength(supported ? 0 : 2)
})

describe('private chat errors', () => {
  const privateError = '内部项目 /repo/private：连接失败'
  const failures: ChatItem[] = [
    { kind: 'notice', id: 'notice', stageId: 'first', revision: 0, at: 2, level: 'error', text: privateError, action: { kind: 'retryTurn', userItemId: first.id } },
    { kind: 'notice', id: 'long-notice', stageId: 'first', revision: 0, at: 2, level: 'error', text: `${privateError}\n${'详细错误\n'.repeat(20)}` },
    { kind: 'turn', id: 'failed-turn', stageId: 'first', revision: 0, at: 2, state: 'failed', error: privateError, durationMs: null, usage: null }
  ]

  it.each(failures)('keeps $kind errors in the chat without author or issue actions', (item) => {
    useChat.setState({ [conversation.id]: { items: [first, item], before: null } }, true)
    const html = render()
    expect(html).toContain(privateError)
    expect(html).not.toContain('support-actions')
    expect(html).not.toContain('找作者')
    expect(html).not.toContain('GitHub Issue')
  })

  it('keeps retry available for a failed first message without a feedback link', () => {
    useChat.setState({}, true)
    useInitialMessages.setState({ [conversation.id]: { ref: 'pending', text: '私人消息', at: 1, images: [], phase: 'failed', error: privateError } }, true)
    const html = render()
    expect(html).toContain(privateError)
    expect(html).toContain('重试')
    expect(html).toContain('编辑后发送')
    expect(html).not.toContain('support-actions')
    expect(html).not.toContain('GitHub Issue')
  })
})

describe('investigation prompt reference', () => {
  it('links the original issue above the first instruction for any source', () => {
    const html = render()
    expect(html.match(/class="chat-investigation-reference"/g)).toHaveLength(1)
    expect(html).toContain('href="https://example.test/issues/42" target="_blank" rel="noreferrer"')
    expect(html).toContain('引用问题 · GitHub')
    expect(html).toContain('repo/#42')
    expect(html).toContain('清空重做后采集失败')
    expect(html.indexOf('清空重做后采集失败')).toBeLessThan(html.indexOf('看下是什么意思？'))
    expect(html).not.toContain('/handoffs/issue.md')
    expect(html).not.toContain('已重命名的排查')
  })

  it('does not label later messages when earlier history has not loaded', () => {
    useChat.setState({ [conversation.id]: { items: [next], before: 'older' } }, true)
    expect(render()).not.toContain('chat-investigation-reference')
    useChat.setState({ [conversation.id]: { items: [first, next], before: null } }, true)
    expect(render()).toContain('chat-investigation-reference')
  })

  it('keeps ordinary conversations unchanged and supports older issue metadata', () => {
    expect(render({ ...conversation, source: null })).not.toContain('chat-investigation-reference')
    const { title: _title, ...source } = conversation.source!
    expect(render({ ...conversation, title: '旧排查标题', source })).toContain('旧排查标题')
  })

  it('shows the same reference while the first message is still being delivered', () => {
    useChat.setState({}, true)
    useInitialMessages.setState({ [conversation.id]: { ref: 'pending', text: '看下是什么意思？', at: 1, images: [], phase: 'starting', error: null } }, true)
    const html = render()
    expect(html.match(/class="chat-investigation-reference"/g)).toHaveLength(1)
    expect(html.indexOf('清空重做后采集失败')).toBeLessThan(html.indexOf('看下是什么意思？'))
  })
})

describe('turn performance metrics (TTFB & TPS)', () => {
  it('renders TTFB and TPS inline for a single-request reply, its request list only for a narrow chat', () => {
    const items: ChatItem[] = [
      message('u:1', '你好'),
      { kind: 'assistant', id: 'a:1', stageId: 'first', revision: 0, at: 2, text: '你好！', streaming: false },
      {
        kind: 'turn', id: 'turn:1', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null, durationMs: 2000,
        usage: { input: 100, output: 84 },
        requests: [{ startedAt: 1000, firstTextAt: 1650, streamEndedAt: 2650, outputTokens: 84 }]
      }
    ]
    useChat.setState({ [conversation.id]: { items, before: null } }, true)
    const html = render()
    expect(html).toContain('首字耗时 650 ms')
    expect(html).toContain('输出速度 84.0 tokens/s')
    // The action bar's trigger shows only once styles.css folds the metrics for a narrow chat.
    expect(html).toContain('1 次请求')
    expect(html).toContain('data-collapsible="true"')
    expect(html).not.toContain('data-details')
  })

  it('leaves "完成" out of a reply’s action bar and keeps every metric in the request list, wording only a turn that went wrong', () => {
    const turn = (state: 'completed' | 'failed'): ChatItem => ({
      kind: 'turn', id: 'turn:t', stageId: 'first', revision: 0, at: 3, state, error: state === 'failed' ? '出错了' : null, durationMs: 92_000,
      usage: { input: 751_000, output: 6600 },
      requests: [
        { startedAt: 1000, firstTextAt: 1650, streamEndedAt: 2650, outputTokens: 84 },
        { startedAt: 3500, firstTextAt: 3920, streamEndedAt: 4920, outputTokens: 50 }
      ]
    })
    const done: ChatItem[] = [message('u:t', '你好'), { kind: 'assistant', id: 'a:t', stageId: 'first', revision: 0, at: 2, text: '你好！', streaming: false }, turn('completed')]
    useChat.setState({ [conversation.id]: { items: done, before: null } }, true)
    const html = render()
    expect(html).not.toContain('完成')
    expect(html).toContain('1 分 32 秒')
    expect(html).toContain('data-collapsible="true"')

    useChat.setState({ [conversation.id]: { items: [...done.slice(0, 2), turn('failed')], before: null } }, true)
    expect(render()).toContain('失败')
  })

  it('renders multi-request trigger in turn changes rollup and omits metrics in compact helper variant', () => {
    const items: ChatItem[] = [
      message('u:2', '修改文件'),
      {
        kind: 'tool', id: 't:1', stageId: 'first', revision: 0, at: 2, name: 'Edit', title: 'src/a.ts',
        input: null, status: 'done', output: 'ok', diffs: [{ path: '/repo/src/a.ts', change: 'update', patch: '@@ -1 +1 @@\n-old\n+new' }]
      },
      { kind: 'assistant', id: 'a:2', stageId: 'first', revision: 0, at: 3, text: '已修改。', streaming: false },
      {
        kind: 'turn', id: 'turn:2', stageId: 'first', revision: 0, at: 4, state: 'completed', error: null, durationMs: 5000,
        usage: { input: 500, output: 120 },
        requests: [
          { startedAt: 1000, firstTextAt: null, streamEndedAt: null, outputTokens: null },
          { startedAt: 3500, firstTextAt: 3920, streamEndedAt: 4920, outputTokens: 50 }
        ]
      }
    ]
    useChat.setState({ [conversation.id]: { items, before: null } }, true)
    const html = render()
    expect(html).toContain('首字耗时 420 ms')
    expect(html).toContain('正文输出速度 50.0 tokens/s · 1/2 次可测速')
    expect(html).toContain('2 次请求')

    const compactHtml = renderToStaticMarkup(createElement(ConversationChat, { conversation, variant: 'compact' }))
    expect(compactHtml).not.toContain('首字耗时')
    expect(compactHtml).not.toContain('输出速度')
  })

  it('hides the entire row on legacy turns without requests, and shows 暂无数据 only on supported metrics that were not computed', () => {
    const items: ChatItem[] = [
      message('u:legacy', '旧会话'),
      { kind: 'assistant', id: 'a:legacy', stageId: 'first', revision: 0, at: 2, text: '旧回复', streaming: false },
      { kind: 'turn', id: 'turn:legacy', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null, durationMs: 1200 }
    ]
    useChat.setState({ [conversation.id]: { items, before: null } }, true)
    const legacyHtml = render()
    expect(legacyHtml).not.toContain('首字耗时')
    expect(legacyHtml).not.toContain('输出速度')

    const partialItems: ChatItem[] = [
      message('u:notok', '无 token 统计'),
      { kind: 'assistant', id: 'a:notok', stageId: 'first', revision: 0, at: 5, text: '新回复', streaming: false },
      {
        kind: 'turn', id: 'turn:notok', stageId: 'first', revision: 0, at: 6, state: 'completed', error: null, durationMs: 1800,
        requests: [{ startedAt: 4000, firstTextAt: 5250, streamEndedAt: 5250, outputTokens: null }]
      }
    ]
    useChat.setState({ [conversation.id]: { items: partialItems, before: null } }, true)
    const partialHtml = render()
    expect(partialHtml).toContain('首字耗时 1.3 秒')
    expect(partialHtml).toContain('正文输出速度 暂无测速数据')
    expect(partialHtml).not.toContain('0.0 tokens/s')
  })

  it('says nothing about a turn’s average speed where no request recorded a writing time, however long it was open', () => {
    const items: ChatItem[] = [
      message('u:slow', '写个长回复'),
      {
        kind: 'turn', id: 'turn:slow', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null,
        durationMs: 759_000,
        usage: { input: 10_400_000, output: 46_000 },
        requests: Array.from({ length: 77 }, (_unused, index) => ({
          startedAt: index * 10_000, firstTextAt: null, streamEndedAt: null, outputTokens: null,
          tpsUnavailable: 'mixed-with-tools' as const
        }))
      }
    ]
    useChat.setState({ [conversation.id]: { items, before: null } }, true)
    const html = render()
    // Not 46 000 over the 759s the turn was open: waiting on a first token, running a tool and waiting on an
    // approval are all of that, and none of it is a request that recorded when it wrote.
    expect(html).not.toContain('平均输出速度')
    expect(html).toContain('正文输出速度 暂无测速数据')
    expect(html).toContain('0/77 次可测速')

    const compactHtml = renderToStaticMarkup(createElement(ConversationChat, { conversation, variant: 'compact' }))
    expect(compactHtml).not.toContain('平均输出速度')
  })

  it('averages a turn over the time its requests spent writing, thinking included, not over the time it was open', () => {
    const items: ChatItem[] = [
      message('u:writing', '写个长回复'),
      { kind: 'assistant', id: 'a:writing', stageId: 'first', revision: 0, at: 2, text: '回复', streaming: false },
      {
        kind: 'turn', id: 'turn:writing', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null,
        durationMs: 759_000,
        usage: { input: 900_000, output: 92 },
        requests: [{ startedAt: 1000, firstTextAt: 1650, streamEndedAt: 2650, outputTokens: 21, reportedOutputTokens: 92, generationMs: 1350 }]
      }
    ]
    useChat.setState({ [conversation.id]: { items, before: null } }, true)
    const html = render()
    // 92 tokens over the 1350ms the request spent writing, thought at 1300 and last word at 2650: the
    // 757s before that and after it were waiting on a first token, running a tool or waiting on an approval.
    expect(html).toContain('平均输出速度 68.1 tokens/s')
    // The text on its own was written faster than the thought before it, so the average is not that.
    expect(html).toContain('正文输出速度 21.0 tokens/s')

    const compactHtml = renderToStaticMarkup(createElement(ConversationChat, { conversation, variant: 'compact' }))
    expect(compactHtml).not.toContain('平均输出速度')
  })

  it('has no average speed from a usage total alone, without a request that recorded a writing time', () => {
    const unseparable: ChatItem[] = [
      message('u:total', '总量用量'),
      { kind: 'assistant', id: 'a:total', stageId: 'first', revision: 0, at: 2, text: '回复', streaming: false },
      {
        kind: 'turn', id: 'turn:total', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null, durationMs: 2000,
        usage: { total: 120 },
        requests: [{ startedAt: 1000, firstTextAt: 1650, streamEndedAt: 2650, outputTokens: 84 }]
      }
    ]
    useChat.setState({ [conversation.id]: { items: unseparable, before: null } }, true)
    // A total over the time a turn was open counts waiting on a first token, running a tool and waiting on an
    // approval as writing, so an average divides what a request said it wrote by the time it spent writing.
    expect(render()).not.toContain('平均输出速度')

    const undated: ChatItem[] = [
      message('u:undated', '无时长'),
      { kind: 'assistant', id: 'a:undated', stageId: 'first', revision: 0, at: 2, text: '回复', streaming: false },
      {
        kind: 'turn', id: 'turn:undated', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null, durationMs: null,
        usage: { input: 100, output: 50 },
        requests: [{ startedAt: 1000, firstTextAt: 1650, streamEndedAt: 2650, outputTokens: 84 }]
      }
    ]
    useChat.setState({ [conversation.id]: { items: undated, before: null } }, true)
    expect(render()).not.toContain('平均输出速度')
  })

  it('omits TTFB on TPS-only agents (Codex) and hides the entire row on agents without usage metrics (Cursor)', () => {
    const codexItems: ChatItem[] = [
      message('u:codex', '写个脚本'),
      { kind: 'assistant', id: 'a:codex', stageId: 'first', revision: 0, at: 2, text: '已完成。', streaming: false },
      {
        kind: 'turn', id: 'turn:codex', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null, durationMs: 2000,
        requests: [{ startedAt: null, firstTextAt: 1000, streamEndedAt: 2000, outputTokens: 60 }]
      }
    ]
    useChat.setState({ [conversation.id]: { items: codexItems, before: null } }, true)
    const codexHtml = render({ ...conversation, agent: 'codex' })
    expect(codexHtml).not.toContain('首字耗时')
    expect(codexHtml).toContain('输出速度 60.0 tokens/s')

    const cursorItems: ChatItem[] = [
      message('u:cursor', '你好'),
      { kind: 'assistant', id: 'a:cursor', stageId: 'first', revision: 0, at: 2, text: '你好！', streaming: false },
      {
        kind: 'turn', id: 'turn:cursor', stageId: 'first', revision: 0, at: 3, state: 'completed', error: null, durationMs: 1500,
        requests: [{ startedAt: null, firstTextAt: 1000, streamEndedAt: 2000, outputTokens: null }]
      }
    ]
    useChat.setState({ [conversation.id]: { items: cursorItems, before: null } }, true)
    const cursorHtml = render({ ...conversation, agent: 'cursor' })
    expect(cursorHtml).not.toContain('首字耗时')
    expect(cursorHtml).not.toContain('输出速度')
  })

  it('omits redundant empty 暂无数据 metrics on failed or interrupted turns without recorded metrics', () => {
    const items: ChatItem[] = [
      message('u:fail', '报错回合'),
      {
        kind: 'turn', id: 'turn:fail', stageId: 'first', revision: 0, at: 2, state: 'failed', error: 'API Error', durationMs: 300,
        requests: [{ startedAt: 1000, firstTextAt: null, streamEndedAt: null, outputTokens: null }]
      }
    ]
    useChat.setState({ [conversation.id]: { items, before: null } }, true)
    const html = render()
    expect(html).not.toContain('首字耗时')
    expect(html).not.toContain('输出速度')
  })
})

describe('unexpected exit recovery notice', () => {
  const crashed: Conversation = {
    ...conversation,
    source: undefined,
    agent: 'workbuddy',
    projectPaths: [],
    managedWorkspace: true,
    sessionId: null,
    lastExit: { code: 1, at: 500 }
  }

  it('offers restart, archive and dismiss actions on a crashed conversation and hides once dismissed', () => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['conversation-archive'], close() {}, closed: Promise.resolve() }
    useCore.setState({ rpc })

    const html = render(crashed)
    expect(html).toContain('chat-exit-notice')
    expect(html).toContain('Agent 异常退出（code 1）')
    expect(html).toContain('>重新启动</button>')
    expect(html).toContain('>归档</button>')
    expect(html).toContain('>忽略</button>')

    dismissConversationFailure(crashed)
    expect(render(crashed)).not.toContain('chat-exit-notice')

    // A later crash with a newer exit timestamp shows the notice again.
    expect(render({ ...crashed, lastExit: { code: 2, at: 900 } })).toContain('Agent 异常退出（code 2）')
  })

  it('stays hidden for normal exits, archived chats, compact helper views and locked channel chats', () => {
    const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['conversation-archive'], close() {}, closed: Promise.resolve() }
    useCore.setState({ rpc })

    expect(render({ ...crashed, lastExit: { code: 0, at: 500 } })).not.toContain('chat-exit-notice')
    expect(render({ ...crashed, archivedAt: 600 })).not.toContain('chat-exit-notice')
    expect(render({ ...crashed, discussionId: '33333333-3333-4333-8333-333333333333' })).not.toContain('chat-exit-notice')
    expect(renderToStaticMarkup(createElement(ConversationChat, { conversation: crashed, variant: 'compact' }))).not.toContain('chat-exit-notice')
    const locked = { ...crashed, channel: { channelId: '22222222-2222-4222-8222-222222222222', platform: 'feishu' as const, asker: 'ou_1', place: 'oc_1' } }
    expect(renderToStaticMarkup(createElement(ConversationChat, { conversation: locked, surface: readOnlySurface(locked) }))).not.toContain('chat-exit-notice')
  })
})
