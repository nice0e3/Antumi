import { z } from 'zod'
import { PetId } from '@antumi/protocol'
import { PetMode, PetEdge, PetSavedPosition } from '../../shared/desktop-pet'

export const PET_STYLES = ['clay', 'moss', 'zip'] as const
export type PetStyle = string
export const PetStylePreference = PetId.catch('clay')
export const PetLevelPreference = z.enum(['off', 'quiet', 'medium', 'lively']).catch('medium')
export const PetSizePreference = z.number().int().min(60).max(192).catch(80)

export const PetModePreference = PetMode.catch('in-app')
export const PetOpacityPreference = z.number().int().min(40).max(100).catch(100)
export const PetSavedPositionPreference = PetSavedPosition.nullable().catch(null)
export const PetMiniEdgePreference = PetEdge.nullable().catch(null)
