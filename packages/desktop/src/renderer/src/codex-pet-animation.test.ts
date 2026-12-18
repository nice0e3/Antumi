import { describe, expect, it } from 'vitest'
import { PetPose, type CodexPetGrid } from '@antumi/protocol'
import { CODEX_ANIMATIONS, codexAnimationFrame, resolveCodexAnimationPlan, resolveCodexLookFrame } from './codex-pet-animation'

const v1: CodexPetGrid = { columns: 8, rows: 9, frameWidth: 192, frameHeight: 208, spriteVersion: 1 }
const v2: CodexPetGrid = { ...v1, rows: 11, spriteVersion: 2 }
const defaults = { pose: 'idle' as const, walking: false, facing: 1 as const, lookX: 0, lookY: 0, reduced: false, grid: v1 }

describe('Codex Pet animation specification', () => {
  it('preserves every state row, frame count and duration', () => {
    expect(Object.values(CODEX_ANIMATIONS).map((state) => state.row)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    expect(Object.values(CODEX_ANIMATIONS).map((state) => state.durations)).toEqual([
      [280, 110, 110, 140, 140, 320], [120, 120, 120, 120, 120, 120, 120, 220], [120, 120, 120, 120, 120, 120, 120, 220],
      [140, 140, 140, 280], [140, 140, 140, 140, 280], [140, 140, 140, 140, 140, 140, 140, 240],
      [150, 150, 150, 150, 150, 260], [120, 120, 120, 120, 120, 220], [150, 150, 150, 150, 150, 280]
    ])
  })
  it('advances on duration boundaries and loops without timing drift', () => {
    for (const state of Object.keys(CODEX_ANIMATIONS)) {
      if (!(state in CODEX_ANIMATIONS)) continue
      const plan = resolveCodexAnimationPlan({ ...defaults, forcedState: parseState(state) })
      let elapsed = 0
      for (const [col, duration] of plan.durations.entries()) {
        expect(codexAnimationFrame(plan, elapsed)).toEqual({ row: plan.row, col, durMs: duration })
        expect(codexAnimationFrame(plan, elapsed + duration - 1).col).toBe(col)
        elapsed += duration
      }
      expect(codexAnimationFrame(plan, elapsed).col).toBe(0)
      expect(codexAnimationFrame(plan, elapsed * 1000 + 280).col).toBe(codexAnimationFrame(plan, 280).col)
    }
  })
  it('maps 16 clockwise gaze directions with north at zero', () => {
    for (let direction = 0; direction < 16; direction++) {
      const angle = direction * Math.PI / 8
      expect(resolveCodexLookFrame(Math.sin(angle), Math.cos(angle))).toEqual({ row: direction < 8 ? 9 : 10, col: direction % 8 })
    }
    expect(resolveCodexLookFrame(0.24, 0)).toBeNull()
    expect(resolveCodexLookFrame(0, 0.25)).toEqual({ row: 9, col: 0 })
    expect(resolveCodexLookFrame(0, -0.25)).toEqual({ row: 10, col: 0 })
    expect(resolveCodexLookFrame(NaN, 1)).toBeNull()
  })
  it('maps every Antumi pose and preserves static and slow poses', () => {
    const rows = [0, 6, 7, 8, 5, 3, 4, 0, 0, 4, 0, 1]
    for (const [index, pose] of PetPose.options.entries()) expect(resolveCodexAnimationPlan({ ...defaults, pose }).row).toBe(rows[index])
    expect(resolveCodexAnimationPlan({ ...defaults, pose: 'sit' }).speed).toBe(0.75)
    expect(resolveCodexAnimationPlan({ ...defaults, pose: 'nap' }).speed).toBe(0.45)
    expect(resolveCodexAnimationPlan({ ...defaults, pose: 'hang' }).staticFrame).toEqual({ row: 4, col: 2 })
    expect(resolveCodexAnimationPlan({ ...defaults, pose: 'peek' }).staticFrame).toEqual({ row: 0, col: 0 })
  })
  it('uses left artwork with a counter-flip and speeds up walking sprints', () => {
    expect(resolveCodexAnimationPlan({ ...defaults, walking: true, facing: -1 })).toMatchObject({ state: 'running-left', row: 2, counterFlip: true })
    expect(resolveCodexAnimationPlan({ ...defaults, walking: true })).toMatchObject({ state: 'running-right', row: 1, counterFlip: false })
    const sprint = resolveCodexAnimationPlan({ ...defaults, walking: true, pose: 'sprint' })
    expect(sprint.speed).toBe(1.35)
    expect(codexAnimationFrame(sprint, 0).durMs).toBeCloseTo(120 / 1.35)
  })
  it('only enables static gaze on V2 idle or peek when motion is allowed', () => {
    for (const pose of ['idle', 'peek'] as const) expect(resolveCodexAnimationPlan({ ...defaults, pose, grid: v2, lookX: 1 }).staticFrame).toEqual({ row: 9, col: 4 })
    expect(resolveCodexAnimationPlan({ ...defaults, grid: v2, lookX: 1, reduced: true }).staticFrame).toEqual({ row: 0, col: 0 })
    expect(resolveCodexAnimationPlan({ ...defaults, grid: v1, lookX: 1 }).staticFrame).toBeNull()
    expect(resolveCodexAnimationPlan({ ...defaults, grid: v2, lookX: 1, walking: true }).staticFrame).toBeNull()
    expect(resolveCodexAnimationPlan({ ...defaults, grid: { ...v2, rows: 10 }, lookX: 1 }).staticFrame).toBeNull()
  })
  it('clamps every animation, special pose and gaze to unusual valid grids', () => {
    for (const columns of [1, 2, 3, 8, 32]) for (const rows of [1, 3, 9, 11]) for (const pose of PetPose.options) {
      const grid = { ...v2, columns, rows }, plan = resolveCodexAnimationPlan({ ...defaults, grid, pose, lookY: 1 })
      for (let elapsed = 0; elapsed < 2500; elapsed += 37) {
        const frame = codexAnimationFrame(plan, elapsed)
        expect(frame.row).toBeGreaterThanOrEqual(0); expect(frame.row).toBeLessThan(rows)
        expect(frame.col).toBeGreaterThanOrEqual(0); expect(frame.col).toBeLessThan(columns)
      }
    }
  })
})

function parseState(value: string) {
  return Object.keys(CODEX_ANIMATIONS).find((key): key is keyof typeof CODEX_ANIMATIONS => key === value) ?? 'idle'
}
