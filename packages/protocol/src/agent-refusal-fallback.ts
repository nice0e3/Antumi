// Content-policy refusal fallback (feature agent-refusal-fallback): when this agent's delegated or
// team work comes back refused on content-policy grounds, Antumi hands the same instruction to the
// agent named here instead of failing the work. Meant for a strong-model agent whose fallback is a
// local, unrestricted one. Self-fallback and unknown targets are rejected at save time in core.

type Fallback = { fallbackProfileId?: string | null | undefined }

// What a save keeps: the setting named, or the agent's where the writer does not know the field;
// null clears it.
export function savedFallbackProfile(existing: { fallbackProfileId?: string | null | undefined } | null, incoming: Fallback): string | null | undefined {
  if (incoming.fallbackProfileId !== undefined) return incoming.fallbackProfileId
  return existing ? existing.fallbackProfileId : undefined
}
