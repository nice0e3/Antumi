import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const values = new Map<string, string>()
beforeEach(() => {
  vi.resetModules()
  values.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value)
  })
})
afterEach(() => vi.unstubAllGlobals())

const fields = { name: 'Researcher', agent: 'codex', instructions: 'Keep this draft' } as const

describe('agent profile drafts', () => {
  it('retains independent profiles and incomplete new drafts across renderer reloads', async () => {
    const first = await import('./agent-profile-drafts')
    first.saveProfileDraft('profile-a', fields)
    first.saveProfileDraft('new:blank', { ...fields, name: '' })
    vi.resetModules()
    const reloaded = await import('./agent-profile-drafts')
    expect(reloaded.readProfileDraft('profile-a')).toMatchObject(fields)
    expect(reloaded.readProfileDraft('new:blank')).toMatchObject({ name: '', instructions: fields.instructions })
    expect(reloaded.readProfileDraft('profile-b')).toBeNull()
  })

  it('clears only the saved or discarded draft and keeps other work', async () => {
    const drafts = await import('./agent-profile-drafts')
    drafts.saveProfileDraft('a', fields)
    drafts.saveProfileDraft('b', { ...fields, name: 'Other' })
    drafts.saveProfileDraft('a', null)
    vi.resetModules()
    const reloaded = await import('./agent-profile-drafts')
    expect(reloaded.readProfileDraft('a')).toBeNull()
    expect(reloaded.readProfileDraft('b')?.name).toBe('Other')
  })

  it('ignores malformed entries without losing valid drafts', async () => {
    values.set('antumi.agent-profile-drafts', JSON.stringify({ invalid: { name: 1 }, valid: fields }))
    const drafts = await import('./agent-profile-drafts')
    expect(drafts.readProfileDraft('invalid')).toBeNull()
    expect(drafts.readProfileDraft('valid')).toMatchObject(fields)
  })

  it('retains work in memory and reports blocked persistence', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw Error('blocked') }, setItem: () => { throw Error('blocked') } })
    const drafts = await import('./agent-profile-drafts')
    expect(drafts.saveProfileDraft('a', fields)).toBe(false)
    expect(drafts.readProfileDraft('a')).toMatchObject(fields)
  })

  it('does not replace a newer memory draft with stale disk data when writes fail', async () => {
    values.set('antumi.agent-profile-drafts', JSON.stringify({ a: fields }))
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: () => { throw Error('quota exceeded') }
    })
    const drafts = await import('./agent-profile-drafts')
    expect(drafts.readProfileDraft('a')).toMatchObject(fields)
    expect(drafts.saveProfileDraft('a', { ...fields, instructions: 'New unsaved work' })).toBe(false)
    expect(drafts.readProfileDraft('a')?.instructions).toBe('New unsaved work')
    drafts.saveProfileDraft('a', null)
    expect(drafts.readProfileDraft('a')).toBeNull()
  })

  it('compares configuration with canonical defaults, ignoring server metadata', async () => {
    const drafts = await import('./agent-profile-drafts')
    const saved = { ...fields, audience: 'user', callableSquads: [], updatedAt: 123 } as const
    expect(drafts.profileFieldsEqual(fields, { ...saved, callableSquads: [] })).toBe(true)
    expect(drafts.profileFieldsEqual(fields, { ...fields, instructions: 'Changed' })).toBe(false)
  })

  it('normalizes baseline and current without dirtying clean forms, and re-renders when only baseline changes', async () => {
    const slots = new Map<number, unknown>()
    let cursor = 0
    let renders = 0
    const react = await vi.importActual<typeof import('react')>('react')
    vi.doMock('react', () => ({
      ...react,
      useCallback: (fn: unknown) => fn,
      useRef: (initial: unknown) => {
        const index = cursor++
        if (!slots.has(index)) slots.set(index, { current: initial })
        return slots.get(index)
      },
      useState: (initial: unknown) => {
        const index = cursor++
        if (!slots.has(index)) slots.set(index, typeof initial === 'function' ? initial() : initial)
        const set = (next: unknown) => {
          const prev = slots.get(index)
          const value = typeof next === 'function' ? next(prev) : next
          if (!Object.is(prev, value)) {
            slots.set(index, value)
            renders++
          }
        }
        return [slots.get(index), set]
      }
    }))
    try {
      const drafts = await import('./agent-profile-drafts')
      const seed = { ...fields, model: 'unavailable-model', effort: 'high' }
      const render = () => {
        cursor = 0
        return drafts.useAgentProfileDraft(null, seed, undefined, 'codex', null, drafts.PROFILE_IMPORT_DRAFT_KEY)
      }

      // Clean form: dropping an unavailable model keeps dirty false and writes no draft.
      let state = render()
      state.replaceBaseline((current) => (current.model ? { ...current, model: null, effort: null } : current))
      state = render()
      expect(state.fields.model).toBeNull()
      expect(state.dirty).toBe(false)
      expect(drafts.readProfileDraft(drafts.PROFILE_IMPORT_DRAFT_KEY)).toBeNull()

      // Remount with a stored draft that already cleared model: updating only baseline must still
      // trigger a state update so dirty flips back to false and clears the stored draft.
      slots.clear()
      renders = 0
      drafts.saveProfileDraft(drafts.PROFILE_IMPORT_DRAFT_KEY, { ...fields, model: null, effort: null })
      state = render()
      expect(state.dirty).toBe(true)
      const before = renders
      state.replaceBaseline((current) => (current.model ? { ...current, model: null, effort: null } : current))
      expect(renders).toBeGreaterThan(before)
      state = render()
      expect(state.dirty).toBe(false)
      expect(drafts.readProfileDraft(drafts.PROFILE_IMPORT_DRAFT_KEY)).toBeNull()

      // User edits made before normalization are preserved, and reset restores the normalized baseline.
      slots.clear()
      state = render()
      state.setFields((current) => ({ ...current, name: 'Edited' }))
      state = render()
      state.replaceBaseline((current) => (current.model ? { ...current, model: null, effort: null } : current))
      state = render()
      expect(state.fields).toMatchObject({ name: 'Edited', model: null, effort: null })
      expect(state.dirty).toBe(true)
      expect(drafts.readProfileDraft(drafts.PROFILE_IMPORT_DRAFT_KEY)).toMatchObject({ name: 'Edited', model: null, effort: null })
      state.reset()
      state = render()
      expect(state.fields).toMatchObject({ name: 'Researcher', model: null, effort: null })
      expect(state.dirty).toBe(false)
    } finally {
      vi.doUnmock('react')
    }
  })
})
