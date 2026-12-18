import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Conversation, type ChatItem } from '@antumi/protocol'
import { ChatApprovalCard, ChatQuestionCard, ChatRequestLine } from './ChatRequestCards'

const saved = vi.hoisted(() => ({ agentProfiles: {} as Record<string, { id: string; name: string }> }))
vi.mock('../core-store', () => ({ perform: vi.fn(), useCore: (select: (state: typeof saved) => unknown) => select(saved) }))
vi.mock('../appearance', () => ({ isDarkTheme: () => false, onThemeChange: () => () => {} }))

type ApprovalItem = Extract<ChatItem, { kind: 'approval' }>
type ToolItem = Extract<ChatItem, { kind: 'tool' }>

const command = 'cd ~/.codex && rg -n session src | head -20'
const approval: ApprovalItem = {
  id: 'a:1', stageId: 'stage', revision: 1, at: 0, kind: 'approval', requestId: '1', tool: 'commandExecution',
  title: command, detail: '子 Agent 的请求：Not in allowlist: rg', toolItemId: 'tool:inner', decisions: ['allow', 'deny'], resolution: null
}
const render = (tool?: ToolItem) => renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item: approval, tool }))

describe('approval card', () => {
  it('shows a subagent command in full, since no call in the chat holds it', () => {
    const html = render()
    expect(html).toContain('子 Agent 的请求：Not in allowlist: rg')
    expect(html).toContain(`<pre>${command.replace('&&', '&amp;&amp;')}</pre>`)
  })
  it('names a call to Antumi\'s tools as the timeline does, not by the agent\'s title for it', () => {
    const input = JSON.stringify({ agent: 'claude', instruction: '计算 1+2', ref: 'calc-1-plus-2' })
    const item: ApprovalItem = { ...approval, tool: 'antumi.antumi_agent_dispatch', title: 'antumi-antumi_agent_dispatch: antumi_agent_dispatch', detail: null, toolItemId: 'tool:call' }
    const tool: ToolItem = { id: 'tool:call', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'antumi.antumi_agent_dispatch', title: 'antumi: antumi_agent_dispatch', input, status: 'running', output: null, diffs: [] }
    for (const html of [renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool })), renderToStaticMarkup(createElement(ChatRequestLine, { item, tool }))]) {
      expect(html).toContain('calc-1-plus-2')
      expect(html).not.toContain('antumi-antumi_agent_dispatch')
    }
  })
  it('names the saved agent a delegation asks to go to, not its id', () => {
    const id = 'fb17b355-1111-4111-8111-111111111111'
    saved.agentProfiles = { [id]: { id, name: '审阅员' } }
    try {
      const item: ApprovalItem = { ...approval, tool: 'antumi.antumi_agent_dispatch', title: 'antumi: antumi_agent_dispatch', detail: null, toolItemId: 'tool:call' }
      const tool: ToolItem = { id: 'tool:call', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'antumi.antumi_agent_dispatch', title: 'x', input: JSON.stringify({ profileId: id, instruction: '审阅' }), status: 'running', output: null, diffs: [] }
      expect(renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool }))).toContain('审阅员')
      const line = renderToStaticMarkup(createElement(ChatRequestLine, { item, tool }))
      expect(line).toContain('审阅员')
      expect(line).not.toContain(id)
    } finally { saved.agentProfiles = {} }
  })
  it('knows a call to Antumi\'s tools by the call where the request names only an MCP call', () => {
    const input = JSON.stringify({ agent: 'claude', instruction: '计算 1+2', ref: 'calc-1-plus-2' })
    // As Codex asks before any MCP call: the kind for its tool, the raw name for its title.
    const item: ApprovalItem = { ...approval, tool: 'mcpToolCall', title: 'antumi.antumi_agent_dispatch', detail: 'agent: claude\ninstruction: 计算 1+2', toolItemId: 'tool:call' }
    const tool: ToolItem = { id: 'tool:call', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'antumi.antumi_agent_dispatch', title: 'calc-1-plus-2', input, status: 'running', output: null, diffs: [] }
    const card = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool }))
    const line = renderToStaticMarkup(createElement(ChatRequestLine, { item, tool }))
    for (const html of [card, line]) {
      expect(html).toContain('委派智能体')
      expect(html).not.toContain('antumi.antumi_agent_dispatch')
      expect(html).not.toContain('MCP 工具')
    }
    expect(line).toContain('calc-1-plus-2')
  })
  it('keeps another MCP server\'s call as the request names it', () => {
    const item: ApprovalItem = { ...approval, tool: 'mcpToolCall', title: 'github.create_issue', detail: null, toolItemId: 'tool:call' }
    const tool: ToolItem = { id: 'tool:call', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'github.create_issue', title: 'github.create_issue', input: '{}', status: 'running', output: null, diffs: [] }
    const line = renderToStaticMarkup(createElement(ChatRequestLine, { item, tool }))
    expect(line).toContain('MCP 工具')
    expect(line).toContain('github.create_issue')
  })
  it('offers to allow a site always, and says so once answered that way', () => {
    const site = { kind: 'host' as const, values: ['www.zhihu.com'], behavior: 'allow' as const }
    const item: ApprovalItem = {
      ...approval, tool: 'browser_host', title: 'www.zhihu.com', detail: 'https://www.zhihu.com/search?q=agents', toolItemId: null, decisions: ['allow', 'allowForSession', 'deny'],
      choices: [
        { id: 'allow', decision: 'allow', grants: [] },
        { id: 'allowForSession', decision: 'allowForSession', grants: [{ ...site, scope: 'run' }] },
        { id: 'allowAlways', decision: 'allowForSession', grants: [{ ...site, scope: 'user' }] },
        { id: 'deny', decision: 'deny', grants: [] }
      ]
    }
    const card = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool: undefined }))
    expect(card).toContain('允许一次')
    expect(card).toContain('本会话允许')
    expect(card).toContain('始终允许这个网站')
    expect(renderToStaticMarkup(createElement(ChatRequestLine, { item: { ...item, resolution: 'allowedForSession', chosen: 'allowAlways' }, tool: undefined }))).toContain('所有会话都不再询问这个网站')
    expect(renderToStaticMarkup(createElement(ChatRequestLine, { item: { ...item, resolution: 'allowedForSession', chosen: 'allowForSession' }, tool: undefined }))).toContain('本会话不再询问')
  })
  it('takes the command from the call when the chat has it', () => {
    const tool: ToolItem = { id: 'tool:inner', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'commandExecution', title: 'rg', input: 'rg -n session', status: 'running', output: null, diffs: [] }
    expect(render(tool)).toContain('<pre>rg -n session</pre>')
  })
  it('collapses a long document write by default, hides raw JSON from the title, and keeps approval controls visible', () => {
    const body = ['# Architecture', 'Line 2', 'Line 3', 'Line 4', 'Line 5', 'Line 6', 'Keep literal \\n here'].join('\n')
    const raw = JSON.stringify({ file_path: 'docs/guide.md', content: body })
    const item: ApprovalItem = { ...approval, tool: 'fileChange', title: 'docs/guide.md', detail: raw, toolItemId: 'tool:doc' }
    const tool: ToolItem = { id: 'tool:doc', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'fileChange', title: 'docs/guide.md', input: raw, status: 'running', output: null, diffs: [] }
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool }))
    expect(html).toContain('data-document="true"')
    expect(html).toContain('docs/guide.md')
    expect(html).toContain(`7 行 · ${body.length} 字`)
    expect(html).toContain('展开正文')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('# Architecture')
    expect(html).not.toContain('&quot;file_path&quot;')
    expect(html).toContain('chat-approve-options')
    expect(html).toContain('chat-approve-footer')
  })
  it('shows decoded newlines and preserves literal \\n for a short document write', () => {
    const raw = JSON.stringify({ filePath: 'notes/short.md', content: 'Line 1\nUse \\n literally' })
    const item: ApprovalItem = { ...approval, tool: 'Write', title: 'notes/short.md', detail: raw, toolItemId: 'tool:short' }
    const tool: ToolItem = { id: 'tool:short', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'Write', title: 'notes/short.md', input: raw, status: 'running', output: null, diffs: [] }
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool }))
    expect(html).toContain('<pre class="chat-approve-document-body">Line 1\nUse \\n literally</pre>')
    expect(html).not.toContain('展开正文')
    expect(html).not.toContain('&quot;filePath&quot;')
  })
  it('shows a short edit as a diff, so the text it replaces is seen too', () => {
    const raw = JSON.stringify({ path: 'notes/a.md', oldText: 'old line', newText: 'new line' })
    const item: ApprovalItem = { ...approval, tool: 'edit', title: 'notes/a.md', detail: raw, toolItemId: 'tool:edit' }
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool: undefined }))
    expect(html).toContain('data-diff')
    expect(html).toContain('-old line')
    expect(html).toContain('+new line')
  })
  it('keeps clipped write arguments out of the title and says only the start is shown', () => {
    const content = Array.from({ length: 3000 }, (_, line) => `line ${line}`).join('\n')
    const json = JSON.stringify({ file_path: 'docs/long.md', content })
    const raw = `${json.slice(0, 20_000)}\n…（已截断，共 ${json.length} 字）`
    const item: ApprovalItem = { ...approval, tool: 'write', title: 'docs/long.md', detail: raw, toolItemId: 'tool:long' }
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool: undefined }))
    expect(html).toContain('过长，只显示前')
    expect(html).not.toContain('&quot;file_path&quot;')
    expect(html).toContain('aria-expanded="false"')
  })
  it('falls back to ChatToolInput when tool arguments are not a recognized document write', () => {
    const raw = JSON.stringify({ query: 'approval card', limit: 10 })
    const item: ApprovalItem = { ...approval, tool: 'mcpToolCall', title: 'docs.search', detail: null, toolItemId: 'tool:other' }
    const tool: ToolItem = { id: 'tool:other', stageId: 'stage', revision: 1, at: 0, kind: 'tool', name: 'docs.search', title: 'docs.search', input: raw, status: 'running', output: null, diffs: [] }
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool }))
    expect(html).toContain('chat-tool-io')
    expect(html).not.toContain('chat-approve-document')
  })
})

it('offers only one-time approval for the helper, without suggesting a permission mode switch', () => {
  const item: ApprovalItem = { ...approval, decisions: ['allow', 'allowForSession', 'deny'], choices: [
    { id: 'once', decision: 'allow', label: '允许一次', grants: [] },
    { id: 'session', decision: 'allowForSession', label: '本会话都允许', grants: [] },
    { id: 'rule', decision: 'allow', label: '保存规则', grants: [{ kind: 'rules', scope: 'local', behavior: 'allow', values: ['rm'] }] },
    { id: 'deny', decision: 'deny', grants: [] }
  ] }
  const html = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'helper', item, tool: undefined, singleApproval: true }))
  expect(html).toContain('允许一次')
  expect(html).not.toContain('本会话都允许')
  expect(html).not.toContain('保存规则')
  expect(html).not.toContain('换个权限模式')
})

it('keeps skipping available without advertising Escape in a popup that uses it to collapse', () => {
  const item: Extract<ChatItem, { kind: 'question' }> = {
    id: 'q:1', stageId: 'stage', revision: 1, at: 0, kind: 'question', requestId: 'question',
    questions: [{ id: 'q', header: '', question: 'Which option?', options: [{ label: 'First', description: null }], multiSelect: false }],
    answers: null, resolution: null
  }
  const main = renderToStaticMarkup(createElement(ChatQuestionCard, { conversationId: 'conversation', item }))
  const popup = renderToStaticMarkup(createElement(ChatQuestionCard, { conversationId: 'conversation', item, escapeToSkip: false }))
  expect(main).toContain('<kbd>Esc</kbd>')
  expect(popup).not.toContain('<kbd>Esc</kbd>')
  expect(popup).toContain('不回答')
})

it.each([false, 'choice__other'] as const)('keeps the form controls within the supported answer types (%s)', (freeTextField) => {
  const item: Extract<ChatItem, { kind: 'question' }> = {
    id: 'q:1', stageId: 'stage', revision: 1, at: 0, kind: 'question', requestId: 'question',
    questions: [{ id: 'choice', header: '', question: 'Which option?', options: [{ label: 'First', description: null }], multiSelect: false, freeTextField }],
    answers: null, resolution: null
  }
  const html = renderToStaticMarkup(createElement(ChatQuestionCard, { conversationId: 'conversation', item }))
  expect(html).not.toContain('补充说明')
  expect(html).not.toContain('直接回复')
  expect(html.includes('其他，自己填写')).toBe(Boolean(freeTextField))
  expect(html).toContain('不回答')
  const receipt = renderToStaticMarkup(createElement(ChatRequestLine, { item: { ...item, answers: { choice__other: ['First'] }, resolution: 'answered' } }))
  expect(receipt.includes('data-typed="true"')).toBe(Boolean(freeTextField))
})

it('tells a delegated member\'s card where its mode is set, not to switch one it has no picker for', () => {
  const item: ApprovalItem = { ...approval, choices: [{ id: 'once', decision: 'allow', grants: [] }, { id: 'deny', decision: 'deny', grants: [] }] }
  const own = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: 'conversation', item, tool: undefined }))
  expect(own).toContain('换个权限模式')
  const member = Conversation.parse({
    id: '11111111-1111-4111-8111-111111111111', title: 'm', titleLocked: false, agent: 'codex', projectPaths: ['/p'], workspacePath: '/p', managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0,
    parentConversationId: '22222222-2222-4222-8222-222222222222', agentCallId: '33333333-3333-4333-8333-333333333333', chatOptions: { permissionMode: 'acceptEdits', model: null, effort: null }
  })
  const html = renderToStaticMarkup(createElement(ChatApprovalCard, { conversationId: member.id, item, tool: undefined, conversation: member }))
  expect(html).not.toContain('换个权限模式')
  expect(html).toContain('在委派时定下')
})
