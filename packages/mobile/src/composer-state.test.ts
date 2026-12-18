import { describe, expect, it } from 'vitest'
import { composerAction, composerShape, optionsEntry } from './composer-state'

const empty = { text: '', images: 0, files: 0, uploading: false }

describe('chat composer', () => {
  it('is a pill only while idle and empty', () => {
    expect(composerShape(empty, false)).toBe('pill')
    expect(composerShape({ ...empty, text: '   ' }, false)).toBe('pill')
    expect(composerShape(empty, true)).toBe('box')
    expect(composerShape({ ...empty, text: 'hi' }, false)).toBe('box')
    expect(composerShape({ ...empty, images: 1 }, false)).toBe('box')
    expect(composerShape({ ...empty, uploading: true }, false)).toBe('box')
  })

  it('offers stop only while busy with nothing written', () => {
    expect(composerAction(empty, true)).toBe('stop')
    expect(composerAction({ ...empty, files: 1 }, true)).toBe('send')
    expect(composerAction({ ...empty, text: 'next' }, true)).toBe('send')
    expect(composerAction(empty, false)).toBe('send')
  })

  it('always offers a way to the options where the chat has them', () => {
    for (const shape of ['pill', 'box'] as const) {
      for (const chips of [0, 1, 3]) expect(optionsEntry(shape, chips, true)).not.toBeNull()
    }
    expect(optionsEntry('pill', 2, true)).toBe('button')
    expect(optionsEntry('box', 2, true)).toBe('chips')
    // A chat never started, which offers only a handoff, reports no chips yet.
    expect(optionsEntry('box', 0, true)).toBe('chip')
    expect(optionsEntry('pill', 2, false)).toBeNull()
    expect(optionsEntry('box', 2, false)).toBeNull()
  })
})
