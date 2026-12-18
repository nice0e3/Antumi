import { describe, expect, it } from 'vitest'
import { ChatItem } from '@antumi/protocol'
import { backgroundLabel, backgroundStoppable, backgroundWork, bareCommand, canStop, stillStopping } from './background-work'

const tool = (id: string, extra: Record<string, unknown>) => {
  const item = ChatItem.parse({ kind: 'tool', id, stageId: 's', revision: 1, at: 1, name: 'Bash', title: 'sleep 600', input: null, status: 'running', output: null, ...extra })
  if (item.kind !== 'tool') throw new Error('not a tool')
  return item
}

describe('background work on the phone', () => {
  const command = tool('c', { background: true, stoppable: true, description: '  等构建跑完  ' })
  const subagent = tool('a', { name: 'Task', title: '查一下依赖' })
  const foreground = tool('f', {})
  const finished = tool('d', { background: true, status: 'done' })

  it('lists running background commands and subagents, oldest first', () => {
    const items = [command, foreground, finished, subagent, ChatItem.parse({ kind: 'assistant', id: 'x', stageId: 's', revision: 1, at: 1, text: 'hi', streaming: false })]
    expect(backgroundWork(items).map((each) => each.id)).toEqual(['c', 'a'])
  })

  it('stops only what the computer marks stoppable, while it runs, from an operating phone it offers that to', () => {
    expect(canStop(command)).toBe(true)
    expect(canStop(subagent)).toBe(false)
    expect(canStop({ ...command, status: 'done' })).toBe(false)
    expect(backgroundStoppable(['mobile-background'], true)).toBe(true)
    expect(backgroundStoppable(['mobile-background'], false)).toBe(false)
    expect(backgroundStoppable([], true)).toBe(false)
  })

  it('names the work as the agent said it, else by its title', () => {
    expect(backgroundLabel(command)).toBe('等构建跑完')
    expect(backgroundLabel(subagent)).toBe('查一下依赖')
    expect(bareCommand('env -u CI FOO=1 npm run dev > /tmp/dev.log 2>&1 &')).toBe('npm run dev')
  })

  it('keeps a stop waiting only while its work still runs', () => {
    expect([...stillStopping(new Set(['c', 'gone']), [command])]).toEqual(['c'])
  })
})
