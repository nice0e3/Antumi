import { describe, expect, it } from 'vitest'
import * as original from '../../protocol/src/agent-mascots'
import * as android from '../../mobile/src/components/agent-mascots'
import { DERIVED_COLOURS, DERIVED_MASCOTS, MASCOTS, PALETTE, agentAvatar, agentAvatarXml, sizedSvg } from '../entry/src/main/ets/model/agent-mascots'

// The HarmonyOS app draws the same faces as the desktop and the Android app: a copy, held to both.
const desktopXml = (id: string, avatar?: { mascot: string; color: string }) =>
  decodeURIComponent(original.agentAvatarUri(id, avatar).replace(/^data:image\/svg\+xml;charset=utf-8,/, ''))

const ids = ['2f1d3c4b-5a69-4788-9a1b-0c2d3e4f5a6b', '0d6a7f1e-1111-4222-8333-944455556666', 'a0000000-0000-4000-8000-000000000001',
  ...Array.from({ length: 40 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`)]

describe('agent faces', () => {
  it('has the desktop\'s mascots and colours, in order', () => {
    expect(MASCOTS.map((each) => each.id)).toEqual(original.MASCOTS.map((each) => each.id))
    expect(MASCOTS.map((each) => each.id)).toEqual(android.MASCOTS.map((each) => each.id))
    expect(PALETTE).toEqual([...original.PALETTE])
    expect([DERIVED_MASCOTS, DERIVED_COLOURS]).toEqual([android.DERIVED_MASCOTS, android.DERIVED_COLOURS])
  })

  it('draws every mascot in every colour as the desktop and the Android app do', () => {
    for (const mascot of MASCOTS) {
      for (const colour of PALETTE) {
        const avatar = { mascot: mascot.id, color: colour.id }
        const drawn = agentAvatarXml(ids[0], avatar)
        expect(drawn).toBe(desktopXml(ids[0], avatar))
        expect(drawn).toBe(android.agentAvatarXml(ids[0], avatar))
      }
    }
  })

  it('derives the same face from an id with none set', () => {
    for (const id of ids) {
      expect(agentAvatar(id, null)).toEqual(original.agentAvatar(id))
      expect(agentAvatarXml(id, null)).toBe(desktopXml(id))
    }
  })

  it('falls back to the derived face for a mascot or colour it does not know', () => {
    for (const avatar of [{ mascot: 'unicorn', color: 'coral' }, { mascot: 'mochi', color: 'plaid' }]) {
      expect(agentAvatarXml(ids[1], avatar)).toBe(agentAvatarXml(ids[1], null))
      expect(agentAvatarXml(ids[1], avatar)).toBe(desktopXml(ids[1], avatar))
    }
  })

  it('writes each face to its file with its size, the drawing unchanged', () => {
    for (const mascot of MASCOTS) {
      const drawn = agentAvatarXml(ids[0], { mascot: mascot.id, color: 'sky' })
      const sized = sizedSvg(drawn)
      expect(sized.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><defs>')).toBe(true)
      expect(sized.replace(' width="64" height="64"', '')).toBe(drawn)
    }
  })
})
