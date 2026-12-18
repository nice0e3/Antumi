import { z } from 'zod'

export const CloseBehavior = z.enum(['tray', 'quit', 'ask'])
export type CloseBehavior = z.infer<typeof CloseBehavior>
export const DEFAULT_CLOSE_BEHAVIOR: CloseBehavior = 'ask'
export const CloseBehaviorState = z.object({ supported: z.boolean(), behavior: CloseBehavior })
export type CloseBehaviorState = z.infer<typeof CloseBehaviorState>
export const CloseConfirmAction = z.enum(['tray', 'quit', 'cancel'])
export type CloseConfirmAction = z.infer<typeof CloseConfirmAction>
export const CloseConfirmResponse = z.object({ action: CloseConfirmAction, remember: z.boolean() })
export type CloseConfirmResponse = z.infer<typeof CloseConfirmResponse>

export function supportsSystemTray(platform: NodeJS.Platform): boolean {
  return platform === 'win32' || platform === 'linux'
}
