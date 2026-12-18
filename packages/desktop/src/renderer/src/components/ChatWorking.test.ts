import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { ChatWorking } from './ChatWorking'
import { StopBackground } from '../background-work'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>
const command = (id: string, changes: Partial<ToolItem> = {}): ToolItem => ({
  kind: 'tool', id, stageId: 's', revision: 1, at: Date.now() - 3 * 60_000, name: 'Bash', title: 'pnpm dev',
  description: `Run ${id}`, input: 'env -u X HOME=/tmp/demo pnpm dev > /tmp/out.log 2>&1', status: 'running', output: null, diffs: [], background: true, ...changes
})
const render = (background: ToolItem[], phase: 'waiting' | 'thinking' = 'waiting') =>
  renderToStaticMarkup(createElement(ChatWorking, { phase, tokens: null, background, since: Date.now(), onReveal: () => {} }))

describe('the working line\'s background work', () => {
  it('shows the phase without an elapsed time when the turn has no known start', () => {
    const html = renderToStaticMarkup(createElement(ChatWorking, {
      phase: 'working', tokens: null, background: [], since: null, onReveal: () => {}
    }))
    expect(html).toContain('处理中')
    expect(html).not.toContain('aria-hidden="true">0')
    expect(html).not.toContain('chat-working-dot')
  })

  it('names the one command running, with the command itself as its tooltip and how long it has run', () => {
    const html = render([command('server')])
    expect(html).toContain('后台运行中：')
    expect(html).toContain('>Run server</button>')
    expect(html).toContain('title="pnpm dev"')
    expect(html).toContain('已运行 3 分钟')
  })

  it('offers to stop the one running, where the agent lets the chat stop it', () => {
    const stoppable = (background: ToolItem[]) => renderToStaticMarkup(createElement(StopBackground.Provider, { value: async () => true },
      createElement(ChatWorking, { phase: 'waiting', tokens: null, background, since: Date.now(), onReveal: () => {} })))
    expect(stoppable([command('server', { stoppable: true })])).toContain('aria-label="停止 Run server">停止</button>')
    expect(stoppable([command('server')])).not.toContain('chat-background-stop')
    expect(render([command('server', { stoppable: true })])).not.toContain('chat-background-stop')
  })

  it('counts several, behind a way to list them', () => {
    const html = render([command('server'), command('desktop')])
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('2 个命令')
    expect(html).not.toContain('Run server')
  })

  it('warns once a limit the agent set is close, and stays quiet before', () => {
    expect(render([command('server', { backgroundLimitMs: 6 * 60_000 })])).toContain('分钟后到上限')
    expect(render([command('server', { backgroundLimitMs: 2 * 3_600_000 })])).not.toContain('到上限')
  })

  it('names background work beside the step while the turn itself runs', () => {
    const html = render([command('server')], 'thinking')
    expect(html).toContain('后台：')
    expect(html).toContain('Run server')
  })
})

// How fast a reply is being written is read off the samples the component takes while it runs, which a
// static markup render never takes (see output-speed.ts). What a render shows is the count and the time.
describe('the working line’s output count', () => {
  const at = (tokens: number | null, since: number | null, streamedTokens?: number | null) => renderToStaticMarkup(createElement(ChatWorking, {
    phase: 'thinking', tokens, streamedTokens, background: [], since, onReveal: () => {}
  }))

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows how long the turn has taken and how much it has written so far', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const html = at(480, 996_000)
    expect(html).toContain('chat-working-tick">480</span>')
    expect(html).toContain('4 秒')
  })

  it('counts the larger of what the agent reported and what the text on screen has come to', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    // The 1 920 letters on screen are 480 tokens, and the screen counts them all, thinking included.
    expect(at(25, 996_000, 480)).toContain('chat-working-tick">480</span>')
    // Where an agent reports more than the screen has shown, such as tool input it wrote and did not display,
    // what it reported is the larger, and that is what a turn is measured by.
    expect(at(900, 996_000, 480)).toContain('chat-working-tick">900</span>')
    // An agent that reports usage only when its turn ends has nothing to compare, and is measured on screen.
    expect(at(null, 996_000, 480)).toContain('chat-working-tick">480</span>')
  })

  it('says nothing about tokens while the turn has written none, or has no known start', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    expect(at(null, 996_000)).not.toContain('chat-working-tick')
    expect(at(0, 996_000)).not.toContain('chat-working-tick')
    expect(at(null, 996_000, null)).not.toContain('chat-working-tick')
    expect(at(0, 996_000, 0)).not.toContain('chat-working-tick')
    expect(at(480, null)).toContain('chat-working-tick">480</span>')
  })
})
