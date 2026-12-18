import { describe, expect, it } from 'vitest'
import type { ChatTodo } from '@antumi/protocol'
import { checklistDone, checklistShown, currentStep } from './agent-checklist'

const todo = (content: string, status: ChatTodo['status'], activeForm: string | null = null): ChatTodo => ({ content, status, activeForm })

describe('the agent\'s steps for the turn', () => {
  it('counts the steps done and names the one under way as the agent words it then', () => {
    const todos = [todo('读代码', 'completed'), todo('写测试', 'in_progress', '正在写测试'), todo('提交', 'pending')]
    expect(checklistDone(todos)).toBe(1)
    expect(currentStep(todos)).toBe('正在写测试')
    expect(currentStep([todo('写测试', 'in_progress')])).toBe('写测试')
    expect(currentStep([todo('提交', 'pending')])).toBeNull()
  })

  it('shows only while the turn runs and steps remain', () => {
    const open = [todo('a', 'completed'), todo('b', 'pending')]
    expect(checklistShown(open, true)).toBe(true)
    expect(checklistShown(open, false)).toBe(false)
    expect(checklistShown([todo('a', 'completed')], true)).toBe(false)
    expect(checklistShown([], true)).toBe(false)
  })
})
