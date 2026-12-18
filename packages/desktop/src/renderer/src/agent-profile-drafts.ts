import { usePreferences } from './preferences'
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { z } from 'zod'
import { AgentProfileFields, type AgentKind, type AgentProfile } from '@antumi/protocol'

// Empty names are valid drafts, but never valid saved profiles.
const DraftFields = AgentProfileFields.extend({ name: z.string().max(60) })
const STORAGE_KEY = 'antumi.agent-profile-drafts'
let memory: Record<string, z.infer<typeof DraftFields>> = {}
let loaded = false
let storageAvailable = true

function loadDrafts(): void {
  if (loaded) return
  loaded = true
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const record = z.record(z.string(), z.unknown()).safeParse(stored)
    if (record.success) {
      for (const [id, value] of Object.entries(record.data)) {
        const entry = DraftFields.safeParse(value)
        if (entry.success) memory[id] = entry.data
      }
    }
  } catch {
    storageAvailable = false
  }
}

export function readProfileDraft(key: string): AgentProfileFields | null {
  loadDrafts()
  return memory[key] ?? null
}

export function saveProfileDraft(key: string, fields: AgentProfileFields | null): boolean {
  loadDrafts()
  if (fields === null) {
    const { [key]: removed, ...rest } = memory
    memory = rest
  } else {
    memory = { ...memory, [key]: DraftFields.parse(fields) }
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(memory))
    storageAvailable = true
    return true
  } catch {
    storageAvailable = false
    return false
  }
}

export function profileFieldsEqual(a: AgentProfileFields, b: AgentProfileFields): boolean {
  return JSON.stringify(DraftFields.parse(a)) === JSON.stringify(DraftFields.parse(b))
}

export const profileCopyDraftKey = (sourceId: string): string => `copy:${sourceId}`
export const PROFILE_IMPORT_DRAFT_KEY = 'import'
export const PROFILE_DRAFTED_KEY = 'drafted'

export function useAgentProfileDraft(profile: AgentProfile | null, seed: AgentProfileFields | null, template: string | undefined, agent: AgentKind, copyFrom?: string | null, draftKey?: string) {
  const key = useRef(draftKey ?? (copyFrom ? profileCopyDraftKey(copyFrom) : profile?.id ?? `new:${template ?? seed?.name ?? 'blank'}`))
  const baseline = useRef<AgentProfileFields>(profile ?? seed ?? { name: '', agent, capability: 'readOnly', modelProvider: usePreferences.getState().defaultProviders[agent] ?? null })
  const stored = useRef(readProfileDraft(key.current))
  const [fields, updateFields] = useState<AgentProfileFields>(() => stored.current ?? baseline.current)
  const current = useRef(fields)
  const [persisted, setPersisted] = useState(storageAvailable)
  const setFields: Dispatch<SetStateAction<AgentProfileFields>> = useCallback((next) => {
    const value = typeof next === 'function' ? next(current.current) : next
    current.current = value
    setPersisted(saveProfileDraft(key.current, profileFieldsEqual(value, baseline.current) ? null : value))
    stored.current = readProfileDraft(key.current)
    updateFields(value)
  }, [])
  const commit = (saved: AgentProfileFields, profileId?: string) => {
    baseline.current = saved
    current.current = saved
    // A save can finish after this form closed and another form changed the draft.
    if (readProfileDraft(key.current) === stored.current) saveProfileDraft(key.current, null)
    stored.current = null
    if (profileId) key.current = profileId
    updateFields(saved)
  }
  // Normalizes initial defaults (such as dropping an unavailable imported model once its catalog
  // arrives) without marking an untouched form dirty or overwriting edits the user already made.
  const replaceBaseline = useCallback((updater: (current: AgentProfileFields) => AgentProfileFields) => {
    const previous = current.current
    const next = updater(previous)
    const nextBaseline = updater(baseline.current)
    if (profileFieldsEqual(next, previous) && profileFieldsEqual(nextBaseline, baseline.current)) return
    const rendered = next === previous ? { ...next } : next
    baseline.current = nextBaseline
    current.current = rendered
    const dirtyNow = !profileFieldsEqual(rendered, nextBaseline)
    if (dirtyNow || stored.current !== null) {
      setPersisted(saveProfileDraft(key.current, dirtyNow ? rendered : null))
      stored.current = readProfileDraft(key.current)
    }
    updateFields(rendered)
  }, [])
  return {
    fields, setFields, replaceBaseline, persisted,
    dirty: !profileFieldsEqual(fields, baseline.current),
    commit,
    reset: () => commit(baseline.current)
  }
}
