import { describe, expect, it } from 'vitest'
import { PET_STYLES, PetLevelPreference, PetSizePreference, PetStylePreference, PetModePreference, PetOpacityPreference, PetSavedPositionPreference, PetMiniEdgePreference } from './pet-preferences'

describe('pet preferences', () => {
  it('keeps all three styles and falls back safely for old or unknown preferences', () => {
    for (const style of PET_STYLES) expect(PetStylePreference.parse(style)).toBe(style)
    expect(PetStylePreference.parse(undefined)).toBe('clay')
    expect(PetStylePreference.parse('new-pet')).toBe('new-pet')
    expect(PetStylePreference.parse('../bad')).toBe('clay')
    expect(PetLevelPreference.parse('off')).toBe('off')
    expect(PetLevelPreference.parse(undefined)).toBe('medium')
  })
  it('rejects unusable sizes without breaking the other preferences', () => {
    for (const size of [60, 64, 80, 120, 192]) expect(PetSizePreference.parse(size)).toBe(size)
    for (const size of [0, -1, 59, 193, 300, 60.5, '120', undefined]) expect(PetSizePreference.parse(size)).toBe(80)
  })
})

it('validates mode, opacity, mini edge and saved positions independently', () => {
  for (const mode of ['in-app', 'desktop', 'off']) expect(PetModePreference.parse(mode)).toBe(mode)
  for (const invalid of ['bad', undefined, 0]) expect(PetModePreference.parse(invalid)).toBe('in-app')
  for (const opacity of [40, 70, 100]) expect(PetOpacityPreference.parse(opacity)).toBe(opacity)
  for (const invalid of [39, 101, 50.5, '80', null]) expect(PetOpacityPreference.parse(invalid)).toBe(100)
  for (const edge of ['left', 'right', null]) expect(PetMiniEdgePreference.parse(edge)).toBe(edge)
  expect(PetMiniEdgePreference.parse('top')).toBeNull()
  const position = { x: -1500, y: 100, displayId: 2, relX: 0, relY: 1 }
  expect(PetSavedPositionPreference.parse(position)).toEqual(position)
  for (const patch of [{ x: NaN }, { y: Infinity }, { displayId: 2.5 }, { relX: -0.1 }, { relY: 1.1 }]) expect(PetSavedPositionPreference.parse({ ...position, ...patch })).toBeNull()
  expect(PetSavedPositionPreference.parse(undefined)).toBeNull()
})
