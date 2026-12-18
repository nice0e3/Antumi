import { z } from 'zod'

export const PetMode = z.enum(['in-app', 'desktop', 'off'])
export type PetMode = z.infer<typeof PetMode>
export const PetEdge = z.enum(['left', 'right'])
export type PetEdge = z.infer<typeof PetEdge>
export const PetSavedPosition = z.object({
  x: z.number().finite(), y: z.number().finite(), displayId: z.number().int(),
  relX: z.number().min(0).max(1), relY: z.number().min(0).max(1)
})
export type PetSavedPosition = z.infer<typeof PetSavedPosition>
export const PetWindowConfig = z.object({
  mode: PetMode, size: z.number().int().min(60).max(192), rememberPosition: z.boolean(),
  savedPosition: PetSavedPosition.nullable(), edgeSnap: z.boolean(), miniEdge: PetEdge.nullable()
})
export type PetWindowConfig = z.infer<typeof PetWindowConfig>
export const PetOverlayKind = z.enum(['none', 'speech', 'hud', 'permission', 'menu'])
export type PetOverlayKind = z.infer<typeof PetOverlayKind>
export const PetOverlayRequest = z.object({
  kind: PetOverlayKind, width: z.number().finite().min(0).max(1200),
  height: z.number().finite().min(0).max(1200), peekExpanded: z.boolean().optional()
})
export type PetOverlayRequest = z.infer<typeof PetOverlayRequest>
export const PetDragEvent = z.object({
  phase: z.enum(['start', 'move', 'end']), screenX: z.number().finite(), screenY: z.number().finite()
})
export type PetDragEvent = z.infer<typeof PetDragEvent>
export const DesktopPetTarget = z.object({ kind: z.enum(['task', 'conversation']), id: z.string().min(1) })
export type DesktopPetTarget = z.infer<typeof DesktopPetTarget>
export const DesktopPetAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reveal') }),
  z.object({ kind: z.literal('open-target'), target: DesktopPetTarget }),
  z.object({ kind: z.literal('new-conversation'), projectPath: z.string().max(4096).optional() }),
  z.object({ kind: z.literal('pick-project-new-conversation') }),
  z.object({ kind: z.literal('open-settings'), section: z.literal('pet') })
])
export type DesktopPetAction = z.infer<typeof DesktopPetAction>
export const DesktopPetGeometry = z.object({
  windowWidth: z.number().int().positive(), windowHeight: z.number().int().positive(),
  petLeft: z.number().finite(), petTop: z.number().finite(), petSize: z.number().int().min(60).max(192),
  overlaySide: z.enum(['top', 'bottom']), overlayAlign: z.enum(['left', 'right', 'center']),
  miniEdge: PetEdge.nullable(), peekExpanded: z.boolean(), displayId: z.number().int(), position: PetSavedPosition
})
export type DesktopPetGeometry = z.infer<typeof DesktopPetGeometry>
