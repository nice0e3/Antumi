import { composeMessage, createRpcClient, handoffMessage, RpcRequest, type ChatItem, type ConversationStage, type RpcConnection } from '@antumi/protocol'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { readTaskChatMarkdown, taskChatMarkdown } from './task-chat-markdown'

const conversationId = '11111111-1111-4111-8111-111111111111'
const first: ConversationStage = {
  id: '22222222-2222-4222-8222-222222222222', conversationId, agent: 'codex',
  startedAt: 0, endedAt: 10, exitCode: 0, sessionId: 'codex-session', providerSessionId: null, receivedSequence: 0
}
const second: ConversationStage = {
  ...first, id: '33333333-3333-4333-8333-333333333333', agent: 'claude', startedAt: 11, endedAt: null, sessionId: 'claude-session'
}

const item = (id: string, stage = first) => ({ id, stageId: stage.id, revision: 1, at: 1 })

describe('task chat Markdown', () => {
  it('exports commentary, plan body and replies in order with the original agents', () => {
    const history: ChatItem[] = [
      { ...item('brief'), kind: 'user', text: 'Plan the release', images: [] },
      { ...item('commentary'), kind: 'assistant', text: 'I’ll inspect the release notes.', streaming: false },
      { ...item('plan'), kind: 'approval', requestId: 'plan', tool: 'plan', title: 'Plan', detail: '1. Check the tag\n2. Write **notes**', toolItemId: null, decisions: ['allow'], resolution: 'allowed' },
      { ...item('reasoning'), kind: 'reasoning', text: 'private reasoning', streaming: false },
      { ...item('done'), kind: 'turn', state: 'completed', error: null, durationMs: null },
      { ...item('handoff', second), kind: 'user', text: handoffMessage('/private/handoff.md', 'Go ahead'), images: [] },
      { ...item('reply', second), kind: 'assistant', text: 'Starting the release.', streaming: false },
      { ...item('stopped', second), kind: 'turn', state: 'interrupted', error: null, durationMs: null }
    ]
    expect(taskChatMarkdown('Release notes', history, [first, second])).toBe([
      '# Release notes',
      '## #1 user · Codex\n\n> Plan the release',
      '## #2 assistant · Codex\n\n> I’ll inspect the release notes.',
      '## #3 计划 · Codex\n\n> 1. Check the tag\n> 2. Write **notes**',
      '## #4 user · Claude Code\n\n> Go ahead',
      '## #5 assistant · Claude Code · 回合未完成\n\n> Starting the release.\n'
    ].join('\n\n'))
  })

  it('keeps Markdown headings outside a partial reply with an open code fence', () => {
    const history: ChatItem[] = [
      { ...item('reply'), kind: 'assistant', streaming: false, text: ['```js', 'const x = 1'].join('\n') },
      { ...item('failed'), kind: 'turn', state: 'failed', error: 'provider failed', durationMs: null },
      { ...item('next', second), kind: 'user', text: 'Continue please.', images: [] }
    ]
    const markdown = taskChatMarkdown('Review', history, [first, second])
    const tree = unified().use(remarkParse).parse(markdown)
    expect(tree.children).toMatchObject([
      { type: 'heading', depth: 1 },
      { type: 'heading', children: [{ value: '#1 assistant · Codex · 回合未完成' }] },
      { type: 'blockquote', children: [{ type: 'code', lang: 'js', value: 'const x = 1' }] },
      { type: 'heading', children: [{ value: '#2 user · Claude Code · 回合未完成' }] },
      { type: 'blockquote', children: [{ type: 'paragraph', children: [{ value: 'Continue please.' }] }] }
    ])
  })

  it('preserves quote notes and image counts while hiding internal markers and undelivered sends', () => {
    const text = composeMessage([{ text: 'Keep this detail', note: 'See above', source: 'item-1' }], 'Which step?')
    const markdown = taskChatMarkdown('Review', [
      { ...item('undelivered'), kind: 'user', text: 'Never sent', images: [], delivery: 'undelivered' },
      { ...item('user'), kind: 'user', text, images: [{ id: 'a'.repeat(64), width: 10, height: 10 }] }
    ], [{ ...first, sessionId: null }])
    expect(markdown).toContain('> > Keep this detail')
    expect(markdown).toContain('See above')
    expect(markdown).toContain('Which step?')
    expect(markdown).toContain('（附了 1 张图片）')
    expect(markdown).not.toMatch(/item-1|Never sent|回合未完成/)
  })

  it('rejects empty chats and handoffs without a user note', () => {
    expect(() => taskChatMarkdown('Draft', [], [])).toThrow('可导出的消息')
    expect(() => taskChatMarkdown('Draft', [{ ...item('handoff'), kind: 'user', text: handoffMessage('/private/handoff.md'), images: [] }], [first])).toThrow('可导出的消息')
  })

  it('reads all pages, including a split stage, without subscribing to chat updates', async () => {
    const requests: ReturnType<typeof RpcRequest.parse>[] = []
    const prompt: ChatItem = { ...item('brief'), kind: 'user', text: 'First page', images: [] }
    const plan: ChatItem = { ...item('plan'), kind: 'approval', requestId: 'plan', tool: 'plan', title: 'Plan', detail: 'Earlier plan', toolItemId: null, decisions: ['allow'], resolution: 'allowed' }
    const reply: ChatItem = { ...item('reply', second), kind: 'assistant', text: 'Last page', streaming: true }
    const results = [
      { items: [reply], before: second.id },
      { items: [plan], before: null, resume: { stage: first.id, item: plan.id } },
      { items: [prompt], before: null },
      [first, second]
    ]
    const client = createRpcClient((frame) => {
      const request = RpcRequest.parse(JSON.parse(frame))
      requests.push(request)
      const result = results.shift()
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result })))
    })
    const rpc: RpcConnection = { ...client, features: ['chat-export', 'chat-page-resume'], close() {}, closed: Promise.resolve() }
    const markdown = await readTaskChatMarkdown(rpc, conversationId, 'Review')
    expect(requests.map(({ method, params }) => [method, params])).toEqual([
      ['conversations.chatItems', { id: conversationId, limit: 300 }],
      ['conversations.chatItems', { id: conversationId, limit: 300, before: second.id }],
      ['conversations.chatItems', { id: conversationId, limit: 300, before: first.id, beforeItem: plan.id }],
      ['conversations.stages', { id: conversationId }]
    ])
    expect(markdown).toMatch(/First page[\s\S]+Earlier plan[\s\S]+Last page/)
  })
})
