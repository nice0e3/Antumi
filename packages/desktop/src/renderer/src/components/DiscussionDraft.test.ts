import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { Discussion, DiscussionPreset, MAX_DISCUSSION_TEXT, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { openConversationDraft, openDiscussionDraftPreset, useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { applyPresetChoiceToDraft, DiscussionDraft } from './DiscussionDraft'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  const create = <T>(initializer?: StateCreator<T>) => {
    const wrap = (init: StateCreator<T>) => {
      const store = zustand.create(init)
      return Object.assign((selector?: (state: T) => unknown) => selector ? selector(store.getState()) : store.getState(), store)
    }
    return initializer ? wrap(initializer) : wrap
  }
  return { ...zustand, create }
})

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const preset = DiscussionPreset.parse({
  id: id(1),
  name: '代码深度评审',
  description: '覆盖安全与架构',
  members: [
    { agent: 'claude', model: 'claude-sonnet', effort: 'high', name: 'Security', role: 'Check security boundaries' },
    { agent: 'codex', model: 'gpt-5', effort: 'medium', name: 'Architect', role: 'Check design quality' }
  ],
  chair: 1,
  format: 'review',
  maxRounds: 4,
  anonymous: true,
  requirements: 'Focus on regressions and edge cases.',
  createdAt: 1,
  updatedAt: 2
})

const send = vi.fn()
const connection = (features: readonly string[]): RpcConnection => ({ ...createRpcClient(send), features, close() {}, closed: Promise.resolve() })

beforeEach(() => {
  send.mockClear()
  useCore.setState({
    ...useCore.getInitialState(),
    connection: 'connected',
    rpc: connection(['discussion-formats', 'discussion-requirements', 'discussion-model-providers', 'discussion-presets']),
    discussionPresets: [preset]
  }, true)
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  setLocale('zh-CN')
})

describe('DiscussionDraft topic length', () => {
  it.each([true, false])('keeps an oversized carried topic and blocks starting (attachments supported: %s)', (supported) => {
    const text = '文'.repeat(MAX_DISCUSSION_TEXT + 1)
    useCore.setState({
      rpc: connection(supported ? ['discussion-attachments'] : []),
      conversationDraftCarry: { text, projects: [], agent: null, model: null }
    })

    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset }))
    expect(html).toContain(text)
    expect(html).toContain('主题最多 20,000 字符')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toMatch(/class="button primary discussion-draft-start"[^>]* disabled=""/)
    expect(html.includes('全文转为附件')).toBe(supported)
  })

  it('allows starting at the protocol limit after trimming', () => {
    useCore.setState({
      conversationDraftCarry: { text: ` ${'文'.repeat(MAX_DISCUSSION_TEXT)}\n`, projects: [], agent: null, model: null }
    })

    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset }))
    expect(html).not.toContain('aria-invalid')
    expect(html).not.toMatch(/class="button primary discussion-draft-start"[^>]* disabled=""/)
  })
})

describe('DiscussionDraft preset selection and prefill', () => {
  it('shows saved preset selector and manage link when supported, and prefills members/format without touching saved presets or topic/projects', () => {
    useCore.setState({
      conversationDraftCarry: { text: '检查这次 PR 的状态迁移', projects: ['/repo/antumi'], agent: null, model: null },
      conversationDraftProjects: { paths: ['/repo/antumi'] }
    })

    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset }))
    expect(html).toContain('群聊配置')
    expect(html).toContain('管理配置')
    expect(html).toContain(`已按「${preset.name}」预填成员、讨论方式与规则`)
    expect(html).toContain('不会改动已保存的配置')
    expect(html).toContain('代码深度评审')
    expect(html).toContain('Security')
    expect(html).toContain('Check security boundaries')
    expect(html).toContain('Architect')
    expect(html).toContain('最多修订 4 次')
    expect(html).toContain('匿名互评：开')
    expect(html).toContain('讨论要求：自定义')
    // The preset's author is its second member, the first reviews; the flow draws the same.
    expect(html).toMatch(/Security<\/span><span class="discussion-draft-badge">评审</)
    expect(html).toMatch(/Architect<\/span><span class="discussion-draft-badge" data-lead="true">作者</)
    expect(html).toContain('设为作者')
    expect(html).toContain('修订，最多 4 次')
    expect(html).toContain('检查这次 PR 的状态迁移')
    expect(html).toContain('antumi')
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps blank/history draft flow intact and hides preset controls when core lacks discussion-presets', () => {
    const history = Discussion.parse({
      id: id(2),
      title: '历史评审',
      topic: '旧议题',
      projectPaths: ['/repo/legacy'],
      members: [
        { id: id(21), agent: 'claude', model: null, effort: null, conversationId: id(31), name: 'A', role: 'Role A' },
        { id: id(22), agent: 'codex', model: null, effort: null, conversationId: id(32), name: 'B', role: 'Role B' }
      ],
      chairId: id(21),
      format: 'roundtable',
      maxRounds: 2,
      anonymous: false,
      state: 'done',
      step: null,
      round: 2,
      lastRound: 2,
      pinnedAt: null,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1
    })

    useCore.setState({ rpc: connection(['discussion-formats']), discussionPresets: [preset] })
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: history, preset }))
    expect(html).not.toContain('管理配置')
    expect(html).not.toContain(`已按「${preset.name}」`)
    expect(html).toContain('沿用群聊「历史评审」的成员、项目和设置')
  })

  it('starts fresh without leaking projects from an earlier draft when opened via openDiscussionDraftPreset', () => {
    openConversationDraft(['/repo/leaked-project'])
    expect(useCore.getState().conversationDraftProjects).toEqual({ paths: ['/repo/leaked-project'] })

    openDiscussionDraftPreset(preset)
    const launched = useCore.getState().discussionDraftPreset?.preset ?? null
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset: launched }))
    expect(html).toContain(preset.name)
    expect(html).not.toContain('leaked-project')
  })

  it('preserves user topic and projectPaths when switching presets within the same draft', () => {
    const secondPreset = DiscussionPreset.parse({
      id: id(3),
      name: '快速研究小组',
      description: '多模型研究',
      members: [
        { agent: 'claude', name: 'Reviewer', role: 'Lead review' },
        { agent: 'codex', name: 'reviewer', role: 'Second check' }
      ],
      chair: 0,
      format: 'research',
      maxRounds: 1,
      anonymous: false,
      requirements: 'Summarize evidence.',
      createdAt: 3,
      updatedAt: 4
    })

    const initial = {
      topic: '检查数据库迁移兼容性',
      projectPaths: ['/repo/core', '/repo/desktop'],
      appliedPreset: preset,
      choice: 'review' as const,
      members: preset.members.map((member, index) => ({
        key: `m-${index}`,
        agent: member.agent,
        model: member.model,
        effort: member.effort,
        name: member.name,
        role: member.role
      })),
      chair: 1,
      roundsPicked: 4,
      anonymous: true,
      requirements: preset.requirements
    }

    const switched = applyPresetChoiceToDraft(
      initial,
      secondPreset.id,
      [preset, secondPreset],
      'roundtable',
      ['roundtable', 'review', 'research']
    )
    expect(switched.nextShownFormat).toBe('research')
    expect(switched.next.topic).toBe(initial.topic)
    expect(switched.next.projectPaths).toEqual(initial.projectPaths)
    expect(switched.next.appliedPreset?.id).toBe(secondPreset.id)
    expect(switched.next.choice).toBe('research')
    expect(switched.next.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
    expect(switched.next.chair).toBe(0)
    expect(switched.next.anonymous).toBe(false)
    expect(switched.next.requirements).toBe('Summarize evidence.')

    const cleared = applyPresetChoiceToDraft(
      switched.next,
      '',
      [preset, secondPreset],
      'roundtable',
      ['roundtable', 'review', 'research']
    )
    expect(cleared.next.appliedPreset).toBeNull()
    expect(cleared.next.topic).toBe(initial.topic)
    expect(cleared.next.projectPaths).toEqual(initial.projectPaths)
    expect(cleared.next.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
  })

  it('reapplies a preset with Reviewer and reviewer without flagging a name clash', () => {
    const casedPreset = DiscussionPreset.parse({
      id: id(4),
      name: 'Case Sensitive Reapply',
      members: [
        { agent: 'claude', name: 'Reviewer', role: 'Lead' },
        { agent: 'codex', name: 'reviewer', role: 'Peer' }
      ],
      chair: 1,
      anonymous: true,
      createdAt: 5,
      updatedAt: 6
    })
    useCore.setState({ discussionPresets: [casedPreset] })
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset: casedPreset }))
    expect(html).toContain('discussion-draft-card-label">Reviewer<')
    expect(html).toContain('discussion-draft-card-label">reviewer<')
    expect(html).not.toContain('discussion-draft-error')
  })

  it('preserves duplicate names on prefill and blocks starting with the conflict', () => {
    const sameNamePreset: DiscussionPreset = {
      ...preset,
      members: preset.members.map((member) => ({ ...member, name: 'Reviewer' }))
    }
    useCore.setState({
      discussionPresets: [sameNamePreset],
      conversationDraftCarry: { text: 'Review the migration', projects: ['/repo/antumi'], agent: null, model: null }
    })

    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset: sameNamePreset }))
    expect(html.match(/discussion-draft-card-label">Reviewer</g)).toHaveLength(2)
    expect(html).toContain('有两个成员都叫「Reviewer」')
    expect(html).toMatch(/class="button primary discussion-draft-start"[^>]* disabled=""/)
  })

  it('shows the formats as cards and draws a free chat with no chair to set', () => {
    useCore.setState({
      rpc: connection(['discussion-formats', 'discussion-free']),
      conversationDraftCarry: { text: '随便聊聊', projects: [], agent: 'claude', model: null, format: 'free' }
    })
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset: null }))
    expect(html).toContain('role="radiogroup"')
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>.*?自由模式/)
    expect(html).toContain('随机顺序依次回答，没话说可跳过')
    expect(html).not.toContain('discussion-draft-badge')
    expect(html).not.toContain('设为主持')
    expect(html).not.toContain('最多 3 轮')
    expect(html).toContain('开始群聊')
  })

  it('tags the chair of a round table carried over from another group chat', () => {
    const history = Discussion.parse({
      id: id(5),
      title: '缓存放哪',
      topic: '缓存放 core 还是 desktop？',
      projectPaths: [],
      members: [
        { id: id(51), agent: 'claude', model: null, effort: null, conversationId: id(61), name: 'A', role: '' },
        { id: id(52), agent: 'codex', model: null, effort: null, conversationId: id(62), name: 'B', role: '' }
      ],
      chairId: id(52),
      format: 'roundtable',
      maxRounds: 2,
      anonymous: false,
      state: 'done',
      step: null,
      round: 2,
      lastRound: 2,
      pinnedAt: null,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1
    })
    useCore.setState({ rpc: connection(['discussion-formats']) })
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: history }))
    expect(html).toMatch(/>B<\/span><span class="discussion-draft-badge" data-lead="true">主持</)
    expect(html.match(/discussion-draft-badge/g)).toHaveLength(1)
    expect(html.match(/设为主持/g)).toHaveLength(1)
    expect(html).toContain('互相回应 ×1 轮')
    expect(html).toContain('最多 2 轮')
    expect(html).toContain('匿名互评：关')
  })
})
