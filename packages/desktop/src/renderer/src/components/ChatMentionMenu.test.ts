import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentGroup, AgentProfile, createRpcClient, type Conversation, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import type { MentionedText } from '../chat-mentions'
import { useChatMentionMenu } from './ChatMentionMenu'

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
  id: '11111111-1111-4111-8111-111111111111', title: 'Main', titleLocked: false, agent: 'claude',
  workspacePath: '/repo', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0
}

const frontGroup = AgentGroup.parse({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', name: '前端', createdAt: 1, updatedAt: 1 })
const backGroup = AgentGroup.parse({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', name: '后端', createdAt: 1, updatedAt: 1 })
const emptyGroup = AgentGroup.parse({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', name: '空分组', createdAt: 1, updatedAt: 1 })

const profile = (id: string, name: string, groupId: string | null, description = ''): AgentProfile => AgentProfile.parse({
  id, name, description, agent: 'claude', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1, groupId
})

const frontReviewer = profile('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', '审查员', frontGroup.id, '前端代码审查')
const frontUi = profile('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', '组件专家', frontGroup.id, '设计系统与样式')
const backReviewer = profile('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3', '审查员', backGroup.id, '接口与数据库审查')
const ungroupedHelper = profile('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4', '通用助手', null, '日常问答')
const orphanedHelper = profile('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5', '旧组助手', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9', '原分组已删除')

function setupCore(agentGroups: AgentGroup[], profiles: AgentProfile[]) {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['agent-profiles', 'agent-groups'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({
    ...useCore.getInitialState(),
    rpc,
    conversations: { [conversation.id]: conversation },
    agentGroups,
    agentProfiles: Object.fromEntries(profiles.map((item) => [item.id, item]))
  }, true)
}

function renderMentionMenu(text: string, onPickValue?: (next: MentionedText) => void) {
  const captured: { onKeyDown: ReturnType<typeof useChatMentionMenu>['onKeyDown'] | null } = { onKeyDown: null }
  function Harness() {
    const { menu, onKeyDown } = useChatMentionMenu({
      conversationId: conversation.id,
      value: { text, mentions: [] },
      setText() {},
      setValue(next) { onPickValue?.(next) },
      roots: [],
      cwd: null,
      agent: 'claude'
    })
    captured.onKeyDown = onKeyDown
    return createElement('div', null, menu)
  }
  const html = renderToStaticMarkup(createElement(Harness))
  return { html, onKeyDown: captured.onKeyDown }
}

beforeEach(() => {
  setLocale('zh-CN')
})

describe('ChatMentionMenu agent grouping', () => {
  it('leaves the menu flat with no group filter or headings when no agent groups exist', () => {
    setupCore([], [frontReviewer, backReviewer, ungroupedHelper])
    const { html } = renderMentionMenu('@')
    expect(html).toContain('chat-mention-menu')
    expect(html).not.toContain('chat-mention-groups')
    expect(html).not.toContain('chat-mention-section')
    expect(html).not.toContain('chat-mention-option-badge')
    expect(html).not.toContain('data-grouped="true"')
    expect(html).toContain('通用助手')
  })

  it('shows group filter chips, sorted group headings with ungrouped last, and row badges when multiple groups exist', () => {
    setupCore([frontGroup, emptyGroup, backGroup], [frontReviewer, ungroupedHelper, orphanedHelper, backReviewer, frontUi])
    const { html } = renderMentionMenu('@')
    expect(html).toContain('chat-mention-groups')
    expect(html).toContain('data-grouped="true"')
    // Empty groups are omitted; named groups are sorted by Chinese pinyin and ungrouped sits last.
    expect(html).not.toContain('空分组')
    const backIdx = html.indexOf('aria-label="后端"')
    const frontIdx = html.indexOf('aria-label="前端"')
    const ungroupedIdx = html.indexOf('aria-label="未分组"')
    expect(backIdx).toBeGreaterThan(-1)
    expect(frontIdx).toBeGreaterThan(backIdx)
    expect(ungroupedIdx).toBeGreaterThan(frontIdx)
    // Stale/deleted groupId falls back safely into Ungrouped.
    const orphanedIdx = html.indexOf('旧组助手')
    expect(orphanedIdx).toBeGreaterThan(ungroupedIdx)
    // Filter chips and section headings carry full group name titles when truncated.
    expect(html).toContain('class="chat-mention-group-chip" title="全部"')
    expect(html).toContain('class="chat-mention-group-chip" title="前端"')
    expect(html).toContain('class="menu-label chat-mention-section-heading" title="前端"')
    expect(html).toContain('class="menu-label chat-mention-section-heading" title="未分组"')
    // Mixed multi-group display adds group badges and group-prefixed titles to disambiguate duplicate names.
    expect(html).toContain('class="chat-mention-option-badge">前端</span>')
    expect(html).toContain('class="chat-mention-option-badge">后端</span>')
    expect(html).toContain('class="chat-mention-option-badge">未分组</span>')
    expect(html).toContain('title="前端 · 审查员\n前端代码审查"')
    expect(html).toContain('title="后端 · 审查员\n接口与数据库审查"')
    expect(html).toContain('title="未分组 · 旧组助手\n原分组已删除"')
  })

  it('filters by group-agent queries with hyphen, slash, or space and distinguishes duplicate agent names', () => {
    setupCore([frontGroup, backGroup], [frontReviewer, frontUi, backReviewer])

    const byName = renderMentionMenu('@审查').html
    expect(byName).toContain('前端代码审查')
    expect(byName).toContain('接口与数据库审查')
    expect(byName.match(/chat-mention-option-badge/g)).toHaveLength(2)

    for (const query of ['@前端-审查', '@前端/审查', '@前端 审查']) {
      const { html } = renderMentionMenu(query)
      expect(html).toContain('前端代码审查')
      expect(html).not.toContain('接口与数据库审查')
      expect(html).not.toContain('组件专家')
      // Single matching group keeps its section heading without redundant per-row badge.
      expect(html).toContain('aria-label="前端"')
      expect(html).not.toContain('chat-mention-option-badge')
    }

    const byGroupSpace = renderMentionMenu('@前端 ').html
    expect(byGroupSpace).toContain('前端代码审查')
    expect(byGroupSpace).toContain('组件专家')
    expect(byGroupSpace).not.toContain('接口与数据库审查')
  })

  it('omits the group filter bar when only one group has callable agents while keeping its heading', () => {
    setupCore([frontGroup, backGroup], [frontReviewer, frontUi])
    const { html } = renderMentionMenu('@')
    expect(html).not.toContain('chat-mention-groups')
    expect(html).toContain('aria-label="前端"')
    expect(html).not.toContain('chat-mention-option-badge')
  })

  it('ignores IME composition keys and selects the highlighted grouped agent on Enter', () => {
    setupCore([frontGroup, backGroup], [frontReviewer, backReviewer])
    let picked: MentionedText | null = null
    const { onKeyDown } = renderMentionMenu('@后端 审查', (next) => { picked = next })
    expect(onKeyDown).not.toBeNull()
    if (!onKeyDown) throw new Error('missing onKeyDown')

    const fakeEvent = (patch: { key: string; isComposing?: boolean; keyCode?: number }) => {
      let prevented = false
      const event = {
        key: patch.key,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: patch.isComposing ?? false, keyCode: patch.keyCode ?? 13 },
        preventDefault() { prevented = true }
      }
      return {
        run: () => onKeyDown(event),
        prevented: () => prevented
      }
    }

    const composing = fakeEvent({ key: 'Enter', isComposing: true })
    expect(composing.run()).toBe(false)
    expect(composing.prevented()).toBe(false)
    expect(picked).toBeNull()

    const imeKeyCode = fakeEvent({ key: 'Enter', keyCode: 229 })
    expect(imeKeyCode.run()).toBe(false)
    expect(imeKeyCode.prevented()).toBe(false)
    expect(picked).toBeNull()

    const enter = fakeEvent({ key: 'Enter' })
    expect(enter.run()).toBe(true)
    expect(enter.prevented()).toBe(true)
    expect(picked).toEqual({
      text: '审查员 ',
      mentions: [{ start: 0, end: 3, target: { kind: 'agent', id: backReviewer.id, name: '审查员' } }]
    })
  })
})
