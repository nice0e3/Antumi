import { Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { quietReplay } from './terminal-replay'

function written(term: Terminal, data: string) {
  return new Promise<void>((resolve) => term.write(data, resolve))
}

describe('quietReplay', () => {
  it('answers no query in the replay, and answers those after it', async () => {
    const term = new Terminal()
    const replies: string[] = []
    term.onData((data) => replies.push(data))
    const replay = quietReplay(term)
    await written(term, 'prompt % \x1b[c\x1b[>c\x1b[6n\x1b[?2004$p\x1b]11;?\x07\x1bP$qr\x1b\\done')
    replay.replayed()
    await written(term, '\x1b[c')
    expect(replies).toEqual(['\x1b[?1;2c'])
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('prompt % done')
    replay.dispose()
    term.dispose()
  })

  it('still applies a colour the replay sets', async () => {
    const term = new Terminal()
    let handled = false
    // Handlers registered later run first, so this one sees only what the replay lets through.
    term.parser.registerOscHandler(11, (data) => { handled = data === 'rgb:ff/00/00'; return true })
    const replay = quietReplay(term)
    await written(term, '\x1b]11;rgb:ff/00/00\x07')
    expect(handled).toBe(true)
    replay.dispose()
    term.dispose()
  })
})
