import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Task } from '@antumi/protocol'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { visibleConversationIds } from '../core-store'
import { mergeDesktopPetUnseen, type CompanionSummary } from '../pet-companion-state'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { PetEventToast } from './PetEventToast'
import { PetHud } from './PetHud'
import { PetSettings } from './PetSettings'
import { PetStatusBadge } from './PetStatusBadge'

const baseSummary = (patch: Partial<CompanionSummary> = {}): CompanionSummary => ({
  state: 'idle',
  mood: 'idle',
  attention: null,
  activeCount: 0,
  waitingCount: 0,
  failedCount: 0,
  unreadCount: 0,
  collaboratingCount: 0,
  activeTool: null,
  sessions: [],
  pendingQueue: [],
  ...patch
})

beforeEach(() => {
  setLocale('zh-CN')
  usePreferences.setState({ ...DEFAULT_PREFERENCES }, true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  setLocale('zh-CN')
})

describe('PetStatusBadge', () => {
  it('renders nothing when idle and not in DND', () => {
    const html = renderToStaticMarkup(createElement(PetStatusBadge, { summary: baseSummary(), dnd: false, reduced: false }))
    expect(html).toBe('')
  })

  it('shows warning count for awaiting approval and muted badge in DND', () => {
    const waitingHtml = renderToStaticMarkup(createElement(PetStatusBadge, {
      summary: baseSummary({ state: 'awaiting_approval', mood: 'waiting', waitingCount: 2 }),
      dnd: false,
      reduced: false
    }))
    expect(waitingHtml).toContain('data-tone="warning"')
    expect(waitingHtml).toContain('>2<')

    const dndHtml = renderToStaticMarkup(createElement(PetStatusBadge, {
      summary: baseSummary({ state: 'awaiting_approval', mood: 'waiting', waitingCount: 2 }),
      dnd: true,
      reduced: false
    }))
    expect(dndHtml).toContain('data-tone="muted"')
    expect(dndHtml).toContain('>2<')
  })

  it('shows multi-agent count when collaborating', () => {
    const html = renderToStaticMarkup(createElement(PetStatusBadge, {
      summary: baseSummary({ state: 'collaborating', mood: 'running', activeCount: 3, collaboratingCount: 3 }),
      dnd: false,
      reduced: true
    }))
    expect(html).toContain('data-tone="running"')
    expect(html).toContain('×3')
    expect(html).not.toContain('data-animated="true"')
  })
})

describe('PetHud', () => {
  it('renders active sessions, team badges, projects, and pending banner', () => {
    const summary = baseSummary({
      state: 'awaiting_approval',
      mood: 'waiting',
      activeCount: 2,
      waitingCount: 1,
      sessions: [
        {
          conversationId: 'c1',
          title: '重构认证模块',
          target: { kind: 'task', id: 't1' },
          agent: 'claude',
          agentName: '架构师',
          profileId: 'p1',
          projectPath: 'D:/repo/antumi',
          projectName: 'antumi',
          isTask: true,
          isSquad: true,
          squadName: '核心团队',
          state: 'awaiting_approval',
          activityText: '运行测试命令',
          toolName: 'Bash',
          pendingCount: 1,
          updatedAt: 100,
          unread: false
        }
      ],
      pendingQueue: [
        {
          conversationId: 'c1',
          title: '重构认证模块',
          target: { kind: 'task', id: 't1' },
          request: { requestId: 'r1', kind: 'approval', tool: 'Bash', title: 'pnpm test', decisions: ['allow', 'deny'], open: 1 }
        }
      ]
    })
    const html = renderToStaticMarkup(createElement(PetHud, {
      summary,
      mode: 'desktop',
      dnd: false,
      miniEdge: null,
      onOpenTarget: () => {},
      onOpenPermission: () => {},
      onOpenMain: () => {},
      onNewConversation: () => {},
      onToggleDnd: () => {},
      onToggleMini: () => {},
      onOpenSettings: () => {},
      onClose: () => {}
    }))
    expect(html).toContain('重构认证模块')
    expect(html).toContain('架构师')
    expect(html).toContain('antumi')
    expect(html).toContain('核心团队')
    expect(html).toContain('1 项请求等待处理')
    expect(html).toContain('打开主窗口')
  })

  it('renders localized empty state in English', () => {
    setLocale('en')
    const html = renderToStaticMarkup(createElement(PetHud, {
      summary: baseSummary(),
      mode: 'in-app',
      dnd: true,
      miniEdge: null,
      onOpenTarget: () => {},
      onOpenPermission: () => {},
      onOpenMain: () => {},
      onNewConversation: () => {},
      onToggleDnd: () => {},
      onOpenSettings: () => {},
      onClose: () => {}
    }))
    expect(html).toContain('No active Agent work right now')
    expect(html).toContain('Do not disturb')
    expect(html).not.toContain('Open Antumi')
  })

  it('shows failure count pill and a dismiss button on failed session rows', () => {
    const summary = baseSummary({
      state: 'failed',
      mood: 'failed',
      failedCount: 1,
      sessions: [
        {
          conversationId: 'c-fail',
          title: 'WorkBuddy 临时对话',
          target: { kind: 'conversation', id: 'c-fail' },
          agent: 'workbuddy',
          agentName: 'WorkBuddy',
          profileId: null,
          projectPath: null,
          projectName: null,
          isTask: false,
          isSquad: false,
          squadName: null,
          state: 'failed',
          activityText: null,
          toolName: null,
          pendingCount: 0,
          updatedAt: 100,
          unread: false,
          failureKeys: ['crash:c-fail:100:1']
        }
      ]
    })
    const html = renderToStaticMarkup(createElement(PetHud, {
      summary,
      mode: 'in-app',
      dnd: false,
      miniEdge: null,
      onOpenTarget: () => {},
      onDismissFailure: () => {},
      onOpenPermission: () => {},
      onOpenMain: () => {},
      onNewConversation: () => {},
      onToggleDnd: () => {},
      onOpenSettings: () => {},
      onClose: () => {}
    }))
    expect(html).toContain('1 异常')
    expect(html).toContain('执行失败')
    expect(html).toContain('class="pet-hud-row-dismiss"')
    expect(html).toContain('aria-label="忽略「WorkBuddy 临时对话」的异常提醒"')
  })
})

describe('PetEventToast', () => {
  it('renders event kind, title, and body', () => {
    const html = renderToStaticMarkup(createElement(PetEventToast, {
      event: {
        id: 'e1',
        dedupeKey: 'e1',
        kind: 'completed',
        title: '构建完成',
        body: 'Codex 已完成本轮工作',
        target: { kind: 'conversation', id: 'c1' },
        conversationId: 'c1',
        createdAt: 10
      },
      onOpen: () => {},
      onDismiss: () => {}
    }))
    expect(html).toContain('data-kind="completed"')
    expect(html).toContain('构建完成')
    expect(html).toContain('Codex 已完成本轮工作')
  })
})

describe('PetSettings', () => {
  it('renders all five sections and desktop-mode controls when desktop bridge is available', () => {
    vi.stubGlobal('window', { antumi: { desktopPetSync: () => Promise.resolve() } })
    const html = renderToStaticMarkup(createElement(PetSettings))
    expect(html).toContain('运行模式')
    expect(html).toContain('独立桌面')
    expect(html).toContain('外观')
    expect(html).toContain('透明度')
    expect(html).toContain('行为')
    expect(html).toContain('勿扰模式')
    expect(html).toContain('工作辅助')
    expect(html).toContain('工作状态面板（HUD）')
    expect(html).toContain('权限与请求气泡')
    expect(html).toContain('通知与提醒')
    expect(html).toContain('通知音效')
    expect(html).toContain('贴边迷你模式')
    expect(html).toContain('记住桌面位置')
  })

  it('hides desktop mode option when platform disables desktop pet (e.g. Wayland)', () => {
    vi.stubGlobal('window', { antumi: { desktopPetSync: () => Promise.resolve(), desktopPetSupported: false } })
    const html = renderToStaticMarkup(createElement(PetSettings))
    expect(html).toContain('应用内')
    expect(html).not.toContain('贴边迷你模式')
    expect(html).not.toContain('记住桌面位置')
  })
})

describe('mergeDesktopPetUnseen', () => {
  it('uses authoritative main-window unseen when main is alive and merges live Core unseen when main is closed', () => {
    expect(mergeDesktopPetUnseen(true, { a: true }, { b: true })).toEqual({ a: true })
    expect(mergeDesktopPetUnseen(false, { a: true }, { b: true })).toEqual({ a: true, b: true })
  })
})

describe('desktop pet appearance isolation', () => {
  it('does not query or clear custom wallpaper when running inside desktop-pet window', async () => {
    const wallpaperGet = vi.fn(async () => null)
    const setTheme = vi.fn(async () => {})
    const wallpaper = { ext: 'png' as const, version: 'v1-42', size: 42 }
    const styleProps = new Map<string, string>()
    const dataset: Record<string, string | undefined> = { window: 'desktop-pet' }
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      antumi: { wallpaperGet, wallpaperPick: async () => null, setTheme }
    })
    vi.stubGlobal('document', {
      documentElement: {
        dataset,
        style: {
          setProperty: (k: string, v: string) => styleProps.set(k, v),
          removeProperty: (k: string) => styleProps.delete(k)
        }
      }
    })
    usePreferences.setState({ ...DEFAULT_PREFERENCES, backdropMode: 'image', wallpaper }, true)
    vi.resetModules()
    const { startAppearance } = await import('../appearance')
    const { usePreferences: prefsAfter } = await import('../preferences')
    prefsAfter.setState({ ...DEFAULT_PREFERENCES, backdropMode: 'image', wallpaper }, true)
    startAppearance()
    await Promise.resolve()
    expect(wallpaperGet).not.toHaveBeenCalled()
    expect(prefsAfter.getState().wallpaper).toEqual(wallpaper)
    expect(dataset.backdrop).toBeUndefined()
  })
})

describe('pet companion CSS and visible conversation guards', () => {
  it('explicitly constrains dismiss icon SVG dimensions in pet CSS', () => {
    const stageCss = readFileSync(fileURLToPath(new URL('./pet-stage.css', import.meta.url)), 'utf8')
    expect(stageCss).toMatch(/\.pet-bubble-dismiss\s+svg\s*\{[^}]*width:\s*14px[^}]*height:\s*14px/)
    const companionCss = readFileSync(fileURLToPath(new URL('./pet-companion.css', import.meta.url)), 'utf8')
    expect(companionCss).toMatch(/\.pet-hud-row-dismiss\s+svg\s*\{[^}]*width:\s*12px[^}]*height:\s*12px/)
  })

  const conv = (id: string) => ({
    id, title: id, titleLocked: false, agent: 'claude' as const, workspacePath: '/w', projectPaths: [],
    managedWorkspace: true, sessionId: 's', createdAt: 1, updatedAt: 1, lastExit: null
  })
  const base = {
    section: 'conversations' as const,
    selectedConversationId: 'c1',
    selectedId: null,
    view: 'chat' as const,
    taskMemberConversationId: null,
    tasks: {},
    conversations: { c1: conv('c1'), c2: conv('c2'), m1: conv('m1') },
    settingsOpen: false,
    worktreesOpen: false,
    routinesOpen: false,
    overviewOpen: false,
    inboxOpen: false,
    conversationDraft: false
  }
  const taskState = {
    ...base,
    section: 'tasks' as const,
    selectedId: 't1',
    tasks: {
      t1: Task.parse({
        id: 't1', title: 'T', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude',
        conversationId: 'c1', createdAt: 1, updatedAt: 1
      })
    }
  }

  it('tracks visible conversations across single chat, split panes, task chat, and modal views', () => {
    expect([...visibleConversationIds(base)]).toEqual(['c1'])
    usePreferences.setState({ ...DEFAULT_PREFERENCES, splitPanes: ['c1', 'c2'] }, true)
    expect([...visibleConversationIds(base)].sort()).toEqual(['c1', 'c2'])
    expect([...visibleConversationIds({ ...base, settingsOpen: true })]).toEqual([])
    expect([...visibleConversationIds(taskState)]).toEqual(['c1'])
  })

  it('uses explicit split panes instead of saved preferences, including an empty override', () => {
    usePreferences.setState({ splitPanes: ['c1', 'm1'] })
    expect([...visibleConversationIds(base, ['c1', 'c2'])].sort()).toEqual(['c1', 'c2'])
    expect([...visibleConversationIds(base, [])]).toEqual(['c1'])
    expect([...visibleConversationIds(base)].sort()).toEqual(['c1', 'm1'])
  })

  it('shows only an inspected squad member and never falls back to the hidden leader while loading', () => {
    expect([...visibleConversationIds({ ...taskState, taskMemberConversationId: 'm1' })]).toEqual(['m1'])
    expect([...visibleConversationIds({ ...taskState, taskMemberConversationId: 'loading' })]).toEqual([])
    const ownedState = {
      ...taskState,
      tasks: { t1: { ...taskState.tasks.t1, conversationId: null } },
      conversations: { ...base.conversations, c1: { ...conv('c1'), taskId: 't1' } }
    }
    expect([...visibleConversationIds(ownedState)]).toEqual(['c1'])
    expect([...visibleConversationIds({ ...ownedState, taskMemberConversationId: 'm1' })]).toEqual(['m1'])
    expect([...visibleConversationIds({ ...ownedState, taskMemberConversationId: 'loading' })]).toEqual([])
  })

  it('limits draft hiding to conversations after switching to task chat', () => {
    expect([...visibleConversationIds({ ...base, conversationDraft: true }, ['c1', 'c2'])]).toEqual([])
    expect([...visibleConversationIds({ ...taskState, conversationDraft: true })]).toEqual(['c1'])
    for (const pane of ['settingsOpen', 'worktreesOpen', 'routinesOpen', 'overviewOpen', 'inboxOpen'] as const) {
      expect([...visibleConversationIds({ ...taskState, conversationDraft: true, [pane]: true })]).toEqual([])
    }
  })
})
