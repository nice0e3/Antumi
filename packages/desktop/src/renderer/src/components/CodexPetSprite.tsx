import { useEffect, useMemo, useRef } from 'react'
import type { CodexPetGrid, PetPose } from '@antumi/protocol'
import { useBackgroundRest } from '../background-rest'
import { codexAnimationFrame, resolveCodexAnimationPlan, type CodexAnimationState } from '../codex-pet-animation'

export type CodexPetSpriteProps = {
  spritesheet: string; grid: CodexPetGrid; pose: PetPose; walking: boolean; facing?: 1 | -1
  lookX: number; lookY: number; reduced: boolean; paused?: boolean; size: number; forcedState?: CodexAnimationState; className?: string
}

export function CodexPetSprite({ spritesheet, grid, pose, walking, facing = 1, lookX, lookY, reduced, paused = false, size, forcedState, className }: CodexPetSpriteProps) {
  const image = useRef<HTMLSpanElement>(null), resting = useBackgroundRest((state) => state.resting)
  const plan = useMemo(() => resolveCodexAnimationPlan({ pose, walking, facing, lookX, lookY, reduced, grid, forcedState }), [pose, walking, facing, lookX, lookY, reduced, grid, forcedState])
  const position = (row: number, col: number) => `${grid.columns > 1 ? col / (grid.columns - 1) * 100 : 0}% ${grid.rows > 1 ? row / (grid.rows - 1) * 100 : 0}%`
  // Gaze updates must not restart a walking or V1 animation.
  useEffect(() => {
    if (image.current && plan.staticFrame) image.current.style.backgroundPosition = `${grid.columns > 1 ? plan.staticFrame.col / (grid.columns - 1) * 100 : 0}% ${grid.rows > 1 ? plan.staticFrame.row / (grid.rows - 1) * 100 : 0}%`
    if (paused || resting || reduced || plan.staticFrame) return
    const start = performance.now(); let timer: ReturnType<typeof setTimeout>
    const advance = () => {
      const frame = codexAnimationFrame(plan, performance.now() - start)
      if (image.current) image.current.style.backgroundPosition = `${grid.columns > 1 ? frame.col / (grid.columns - 1) * 100 : 0}% ${grid.rows > 1 ? frame.row / (grid.rows - 1) * 100 : 0}%`
      timer = setTimeout(advance, Math.max(1, Math.ceil(frame.durMs)))
    }
    advance()
    return () => clearTimeout(timer)
  }, [plan.state, plan.row, plan.speed, plan.staticFrame?.row, plan.staticFrame?.col, grid.columns, grid.rows, paused, resting, reduced, spritesheet])
  const first = codexAnimationFrame(plan, 0), ratio = grid.frameWidth / grid.frameHeight, height = Math.min(size, size / ratio)
  return <span className={className} aria-hidden="true" data-codex-state={plan.state} style={{ display: 'inline-flex', width: size, height: size, alignItems: 'flex-end', justifyContent: 'center', flexShrink: 0 }}>
    <span ref={image} style={{ display: 'block', width: height * ratio, height, backgroundImage: `url(${spritesheet})`, backgroundRepeat: 'no-repeat', backgroundSize: `${grid.columns * 100}% ${grid.rows * 100}%`, backgroundPosition: position(first.row, first.col), transform: plan.counterFlip ? 'scaleX(-1)' : undefined }} />
  </span>
}
