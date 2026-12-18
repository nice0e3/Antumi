import { coordinates, type AgentProfileFields } from '@antumi/protocol'

type Coordinated = Pick<AgentProfileFields, 'capability' | 'audience' | 'coordinator'>

const settled = (fields: Coordinated) => ({ capability: fields.capability ?? 'readOnly', audience: fields.audience ?? 'user', coordinator: fields.coordinator })

// Whether the form's agent only coordinates (agent-coordinator.ts), as core will read it.
export function coordinatesNow(fields: Coordinated): boolean {
  return coordinates(settled(fields))
}

// What a save makes it that it was not as last saved: coming to only coordinate is said once before
// it takes effect, as it changes what its conversations do and what it takes. Going back to
// working itself takes nothing away, and is not asked about.
export function newlyCoordinating(saved: Coordinated | null, next: Coordinated): boolean {
  return coordinatesNow(next) && !(saved && coordinatesNow(saved))
}
