// Animation table adapted from the MIT-licensed Petdex (petdex-core) animation specification.
import type { CodexPetGrid, PetPose } from '@antumi/protocol'

export const CODEX_ANIMATIONS = {
  idle: { row: 0, durations: [280, 110, 110, 140, 140, 320] },
  'running-right': { row: 1, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  'running-left': { row: 2, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  waving: { row: 3, durations: [140, 140, 140, 280] },
  jumping: { row: 4, durations: [140, 140, 140, 140, 280] },
  failed: { row: 5, durations: [140, 140, 140, 140, 140, 140, 140, 240] },
  waiting: { row: 6, durations: [150, 150, 150, 150, 150, 260] },
  running: { row: 7, durations: [120, 120, 120, 120, 120, 220] },
  review: { row: 8, durations: [150, 150, 150, 150, 150, 280] }
} as const
export type CodexAnimationState = keyof typeof CODEX_ANIMATIONS
export type CodexLookFrame = { row: 9 | 10; col: number }
export type CodexAnimationPlan = {
  state: CodexAnimationState; row: number; durations: readonly number[]; speed: number; counterFlip: boolean
  staticFrame: { row: number; col: number } | null
}

export function resolveCodexLookFrame(lookX: number, lookY: number): CodexLookFrame | null {
  if (!Number.isFinite(lookX) || !Number.isFinite(lookY) || Math.hypot(lookX, lookY) < 0.25) return null
  // Antumi gaze uses lookY > 0 for up (North = 0 rad) and lookX > 0 for forward/right (East = pi/2).
  const angle = (Math.atan2(lookX, lookY) + 2 * Math.PI) % (2 * Math.PI)
  const direction = Math.round(angle / (Math.PI / 8)) % 16
  return { row: direction < 8 ? 9 : 10, col: direction % 8 }
}

export function resolveCodexAnimationPlan({ pose, walking, facing = 1, lookX, lookY, reduced, grid, forcedState }: {
  pose: PetPose; walking: boolean; facing?: 1 | -1; lookX: number; lookY: number; reduced: boolean; grid: CodexPetGrid; forcedState?: CodexAnimationState
}): CodexAnimationPlan {
  const states: Record<PetPose, CodexAnimationState> = {
    idle: 'idle', waiting: 'waiting', running: 'running', review: 'review', failed: 'failed', waving: 'waving', jumping: 'jumping',
    sit: 'idle', nap: 'idle', hang: 'jumping', peek: 'idle', sprint: 'running-right'
  }
  const state = forcedState ?? (walking ? facing === -1 ? 'running-left' : 'running-right' : states[pose])
  const animation = CODEX_ANIMATIONS[state]
  const row = Math.max(0, Math.min(grid.rows - 1, animation.row)), lastColumn = Math.max(0, grid.columns - 1)
  const speed = walking ? pose === 'sprint' ? 1.35 : 1 : pose === 'sit' ? 0.75 : pose === 'nap' ? 0.45 : 1
  const gaze = !forcedState && !walking && !reduced && (pose === 'idle' || pose === 'peek') && grid.spriteVersion === 2 && grid.rows >= 11 ? resolveCodexLookFrame(lookX, lookY) : null
  const staticFrame = gaze ?? (!forcedState && !walking && pose === 'hang' ? { row, col: 2 } : reduced || (!forcedState && !walking && pose === 'peek') ? { row, col: 0 } : null)
  return {
    state, row, durations: animation.durations.slice(0, Math.max(1, grid.columns)), speed, counterFlip: walking && facing === -1,
    staticFrame: staticFrame ? { row: Math.max(0, Math.min(grid.rows - 1, staticFrame.row)), col: Math.min(lastColumn, staticFrame.col) } : null
  }
}

export function codexAnimationFrame(plan: CodexAnimationPlan, elapsedMs: number): { row: number; col: number; durMs: number } {
  if (plan.staticFrame) return { ...plan.staticFrame, durMs: Infinity }
  const cycle = plan.durations.reduce((sum, duration) => sum + duration, 0)
  let time = Math.max(0, elapsedMs * plan.speed) % cycle
  for (const [col, duration] of plan.durations.entries()) {
    if (time < duration) return { row: plan.row, col, durMs: (duration - time) / plan.speed }
    time -= duration
  }
  return { row: plan.row, col: 0, durMs: (plan.durations[0] ?? 280) / plan.speed }
}
