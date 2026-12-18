import { describe, expect, it } from 'vitest'
import { BODY_ROOM, dockFolded, type DockRoom } from './dock-fold'

// An iPhone with its keyboard up: 545 pt left above it, the card's body roomy.
const room = (extra: Partial<DockRoom> = {}): DockRoom => ({
  keyboard: 330, window: 874, fontScale: 1, typing: false, whole: false, body: 150, content: 150, folded: false, ...extra
})

describe('the request card folding', () => {
  it('stays open with the keyboard up and room enough', () => {
    expect(dockFolded(room())).toBe(false)
  })

  it('folds when a long draft squeezes the body below the title and two command lines', () => {
    expect(dockFolded(room({ body: 36, content: 150 }))).toBe(true)
  })

  it('stays open when the body is squeezed a little but still shows enough', () => {
    expect(dockFolded(room({ body: BODY_ROOM + 10, content: 150 }))).toBe(false)
  })

  it('folds a short request once any of it is cut off', () => {
    expect(dockFolded(room({ body: 60, content: 80 }))).toBe(true)
    expect(dockFolded(room({ body: 80, content: 80 }))).toBe(false)
    expect(dockFolded(room({ body: 79.5, content: 80 }))).toBe(false)
  })

  it('folds an approval as soon as any of its body is cut off, however much still shows', () => {
    expect(dockFolded(room({ whole: true, body: BODY_ROOM + 10, content: 150 }))).toBe(true)
    expect(dockFolded(room({ whole: true, body: 150, content: 150 }))).toBe(false)
    // Its command unfolded is taller than the body ever is: read with the keyboard away.
    expect(dockFolded(room({ whole: true, body: 300, content: 420 }))).toBe(true)
    expect(dockFolded(room({ whole: true, keyboard: 0, body: 300, content: 420 }))).toBe(false)
  })

  it('needs more room with larger text', () => {
    expect(dockFolded(room({ body: BODY_ROOM + 10, content: 200, fontScale: 1.35 }))).toBe(true)
  })

  it('folds on a short window above the keyboard before anything is measured', () => {
    expect(dockFolded(room({ window: 640, keyboard: 280, body: null, content: null }))).toBe(true)
    expect(dockFolded(room({ body: null, content: null }))).toBe(false)
  })

  it('stays folded while the keyboard is up, however much room comes back', () => {
    expect(dockFolded(room({ folded: true }))).toBe(true)
  })

  it('opens once the keyboard goes, or while it floats', () => {
    expect(dockFolded(room({ keyboard: 0, folded: true, body: 10 }))).toBe(false)
    expect(dockFolded(room({ keyboard: 0, window: 640, body: 10 }))).toBe(false)
  })

  it('never folds under the fingers of someone typing in the card', () => {
    expect(dockFolded(room({ typing: true, body: 10 }))).toBe(false)
    expect(dockFolded(room({ typing: true, folded: true }))).toBe(false)
    expect(dockFolded(room({ typing: true, window: 640, keyboard: 280 }))).toBe(false)
  })
})
