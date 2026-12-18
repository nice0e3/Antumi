import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgentProfile, DERIVED_COLOURS, DERIVED_MASCOTS, MASCOTS, PALETTE, agentAvatar, agentAvatarSvg, agentAvatarUri, rerolledAvatar } from '@antumi/protocol'
import { AgentAvatar, MascotAvatar, ProfileAvatar } from './AgentAvatar'

const profile = AgentProfile.parse({ id: '44444444-4444-4444-8444-444444444444', name: '审查员', agent: 'codex', archivedAt: null, createdAt: 0, updatedAt: 0 })
const ids = Array.from({ length: 400 }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)

describe('an agent\'s face', () => {
  it('is drawn from its id alone, the same each time and another for another agent', () => {
    expect(agentAvatar(profile.id)).toEqual(agentAvatar(profile.id))
    expect(agentAvatarUri(profile.id)).toMatch(/^data:image\/svg\+xml;/)
    expect(agentAvatarUri(profile.id)).toBe(agentAvatarUri(profile.id))
    // Every mascot in every colour, none tied to another.
    expect(new Set(ids.map((id) => JSON.stringify(agentAvatar(id)))).size).toBeGreaterThan(DERIVED_MASCOTS * DERIVED_COLOURS * 0.85)
  })

  it('derives faces only from the first mascots and colours, so ones added later never change an agent\'s face', () => {
    expect(DERIVED_MASCOTS).toBe(18)
    expect(DERIVED_COLOURS).toBe(8)
    const firsts = new Set(MASCOTS.slice(0, DERIVED_MASCOTS).map((each) => each.id))
    const colours = new Set<string>(PALETTE.slice(0, DERIVED_COLOURS).map((each) => each.id))
    for (const id of ids) {
      expect(firsts.has(agentAvatar(id).mascot)).toBe(true)
      expect(colours.has(agentAvatar(id).color)).toBe(true)
    }
    // Every one of them is reached.
    expect(new Set(ids.map((id) => agentAvatar(id).mascot)).size).toBe(DERIVED_MASCOTS)
  })

  it('keeps every mascot and colour id once, as profiles store them', () => {
    expect(new Set(MASCOTS.map((each) => each.id)).size).toBe(MASCOTS.length)
    expect(new Set(PALETTE.map((each) => each.id)).size).toBe(PALETTE.length)
  })

  it('has office workers after the clay mascots, each a round face whose backdrop follows the colour', () => {
    const people = MASCOTS.slice(DERIVED_MASCOTS)
    expect(people.map((each) => each.id)).toContain('engineer')
    expect(people.length).toBe(24)
    for (const person of people) {
      const coral = agentAvatarSvg(profile.id, { mascot: person.id, color: 'coral' })
      expect(coral).toContain('<clipPath id="pc"><circle')
      expect(agentAvatarSvg(profile.id, { mascot: person.id, color: 'sky' })).not.toBe(coral)
    }
    // Rerolling can land on one.
    expect(rerolledAvatar(profile.id, undefined, () => 0.99).mascot).toBe(MASCOTS.at(-1)?.id)
  })

  it('shows the face the user rerolled, and the one its id gives for ids this client does not know', () => {
    const picked = { mascot: 'frog', color: 'mint' }
    expect(agentAvatar(profile.id, picked)).toEqual(picked)
    expect(agentAvatarUri(profile.id, picked)).not.toBe(agentAvatarUri(profile.id, { mascot: 'frog', color: 'rose' }))
    expect(agentAvatar(profile.id, { mascot: 'from-a-later-client', color: 'mint' })).toEqual(agentAvatar(profile.id))
    expect(agentAvatar(profile.id, { mascot: 'frog', color: 'teal' })).toEqual(agentAvatar(profile.id))
  })

  it('rerolls to any other face, never the one it shows', () => {
    const seen = new Set<string>()
    for (let n = 0; n < 2000; n++) {
      const current = n % 2 ? { mascot: 'frog', color: 'mint' } : undefined
      const next = rerolledAvatar(profile.id, current)
      expect(next).not.toEqual(agentAvatar(profile.id, current))
      expect(agentAvatar(profile.id, next)).toEqual(next)
      seen.add(JSON.stringify(next))
    }
    // The ends of the range land on real faces too.
    for (const current of [undefined, { mascot: MASCOTS[0]!.id, color: PALETTE[0].id }, { mascot: MASCOTS.at(-1)!.id, color: PALETTE[PALETTE.length - 1]!.id }]) {
      for (const random of [() => 0, () => 0.999999, () => 1]) {
        const next = rerolledAvatar(profile.id, current, random)
        expect(next).not.toEqual(agentAvatar(profile.id, current))
        expect(agentAvatar(profile.id, next)).toEqual(next)
      }
    }
    expect(seen.size).toBeGreaterThan(MASCOTS.length * PALETTE.length / 2)
  })

  it('is an image, so one face\'s SVG ids never meet another\'s', () => {
    expect(renderToStaticMarkup(createElement(AgentAvatar, { id: profile.id }))).toBe(`<img class="agent-avatar" src="${agentAvatarUri(profile.id)}" alt="" draggable="false"/>`)
    const avatar = { mascot: 'ghost', color: 'lilac' }
    expect(renderToStaticMarkup(createElement(MascotAvatar, { id: profile.id, avatar }))).toContain(`src="${agentAvatarUri(profile.id, avatar)}"`)
    expect(decodeURIComponent(agentAvatarUri(profile.id, avatar))).toContain(agentAvatarSvg(profile.id, avatar))
  })

  it('leaves a direct call\'s stand-in profile, saved nowhere, its agent\'s logo', () => {
    expect(renderToStaticMarkup(createElement(ProfileAvatar, { profile }))).toMatch(/^<svg class="agent-mark agent-mark-codex"/)
  })
})
