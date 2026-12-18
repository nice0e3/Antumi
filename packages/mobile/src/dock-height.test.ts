import { describe, expect, it } from 'vitest'
import { dockMaxHeight } from './dock-height'

describe('the docks above the composer', () => {
  it('allows a single dock less than half the window with the keyboard away', () => {
    expect(dockMaxHeight(874, 0, false)).toBe(393)
  })

  it('divides the same allowance when reviews and questions are both visible', () => {
    expect(dockMaxHeight(874, 0, true)).toBe(196)
    expect(dockMaxHeight(874, 200, true)).toBe(131)
  })

  it('uses the space above a tall keyboard to keep both docks within the visible area', () => {
    expect(dockMaxHeight(720, 400, false)).toBe(144)
    expect(dockMaxHeight(720, 400, true)).toBe(72)
  })
})
