import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { Task, type TodoGroup } from '@antumi/protocol'
import { receiveTodos } from '../conversation-todos'
import { clearChatTodoReveal, revealChatTodo, selectConversation, useCore } from '../core-store'
import { TodoPanel } from './TodoPanel'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const groups: TodoGroup[] = [
  {
    id: 'group-1',
    title: '上线前检查',
    note: '发布前',
    createdAt: 100_000,
    updatedAt: 100_000,
    items: [
      { id: 'item-1', text: '核对回调白名单', owner: 'user', done: false, createdAt: 100_000, doneAt: null },
      { id: 'item-2', text: '回归登录流程', owner: 'agent', done: true, createdAt: 200_000, doneAt: 300_000 }
    ]
  }
]

beforeEach(() => {
  useCore.setState({ ...useCore.getInitialState() }, true)
  receiveTodos('conv-1', groups)
})

describe('TodoPanel', () => {
  it('renders clickable locate buttons for todo items and groups', () => {
    const html = renderToStaticMarkup(createElement(TodoPanel, { conversationId: 'conv-1' }))
    expect(html).toContain('class="todo-item-text todo-locate-button"')
    expect(html).toContain('title="定位到聊天位置"')
    expect(html).toContain('aria-label="定位到聊天位置"')
    expect(html).toContain('核对回调白名单')
    expect(html).toContain('回归登录流程')
  })

  it('tracks and clears chatTodoReveal requests by sequence number', () => {
    const target = {
      conversationId: 'conv-1',
      groupId: 'group-1',
      itemId: 'item-1',
      title: '上线前检查',
      text: '核对回调白名单',
      createdAt: 100_000
    }
    revealChatTodo(target)
    const first = useCore.getState().chatTodoReveal
    expect(first).toEqual({ ...target, seq: 1 })

    // Repeating the same todo increments seq so repeated clicks still scroll.
    revealChatTodo(target)
    const second = useCore.getState().chatTodoReveal
    expect(second).toEqual({ ...target, seq: 2 })

    // Clearing a stale seq leaves the newer request intact.
    clearChatTodoReveal(1)
    expect(useCore.getState().chatTodoReveal).toEqual(second)

    clearChatTodoReveal(2)
    expect(useCore.getState().chatTodoReveal).toBeNull()

    // Returning from a squad member view to the leader conversation that owns the inspector's to-dos.
    const leaderTask = Task.parse({
      id: 'task-1',
      title: '发布任务',
      details: '',
      status: 'running',
      repos: [],
      dependsOn: [],
      agent: 'claude',
      conversationId: 'conv-1',
      createdAt: 1,
      updatedAt: 1
    })
    useCore.setState({ section: 'tasks', selectedId: 'task-1', tasks: { 'task-1': leaderTask }, taskMemberConversationId: 'member-1' })
    revealChatTodo(target)
    expect(useCore.getState().taskMemberConversationId).toBeNull()

    // Switching to another conversation drops any pending locate request.
    selectConversation('conv-2')
    expect(useCore.getState().chatTodoReveal).toBeNull()
  })
})
